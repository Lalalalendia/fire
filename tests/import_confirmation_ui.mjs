// Real browser/PostgreSQL. Preview is read-only and lost commit receipts are recoverable.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const today=new Date().toISOString().slice(0,10);
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const api=(path,body)=>run(async(path,body)=>{
        const res=await fetch("/api/v1/cabinet"+path,body===null?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        if(!res.ok)throw Error(path+" HTTP "+res.status);
        return res.json();
    },path,body??null);
    const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
    const status=message=>b.wait("document.querySelector('#import-status').textContent.includes("+JSON.stringify(message)+")",message);
    const fields=values=>run(values=>{
        const f=document.querySelector("#import-form");
        for(const [name,value] of Object.entries(values)){
            f.elements[name].value=value;f.elements[name].dispatchEvent(new Event("input",{bubbles:true}));
        }
    },values);
    const csv="id;date;label;from;to;amount\none;"+today+";Зарплата;Доход;Карта;123,45\ntwo;"+today+";Перевод;Карта;Копилка;20,01";
    try{
        await b.navigate(origin+"/cabinet","!document.querySelector('#object-access').hidden");
        await api("/register",{login:"import-"+randomUUID().slice(0,12),password:"synthetic import receipt password"});
        const cash=(await api("/accounts",{kind:"cash",label:"Карта",currency:"RUB"})).id;
        const savings=(await api("/accounts",{kind:"cash",label:"Копилка",currency:"RUB"})).id;
        await api("/accounts",{kind:"income",label:"Доход",currency:"RUB"});
        await b.initScript("("+function(){
            const original=window.fetch.bind(window);
            const state=window.__import={requests:[],held:null,holdNext:true,loseNext:true};
            window.fetch=async(input,init)=>{
                const path=new URL(typeof input==="string"?input:input.url,location.origin).pathname;
                if(path!=="/api/v1/cabinet/import"||init?.method!=="POST")return original(input,init);
                const body=JSON.parse(init.body);state.requests.push(body);
                const response=await original(input,init);
                if(!body.commit&&state.holdNext){
                    state.holdNext=false;
                    await new Promise(resolve=>state.held=resolve);
                }
                if(body.commit&&response.ok&&state.loseNext){
                    state.loseNext=false;await response.text();
                    return new Response('{"committed":true,',{status:200,headers:{"Content-Type":"application/json"}});
                }
                return response;
            };
        }.toString()+")()");
        await b.navigate(origin+"/cabinet/ledger","!document.querySelector('#workspace').hidden");
        await click("#import-panel > summary");
        const before=await api("/export");
        await fields({source:"Тестовый банк",currency:"RUB"});
        await run(csv=>{
            const transfer=new DataTransfer();
            transfer.items.add(new File([csv],"statement.csv",{type:"text/csv"}));
            const input=document.querySelector("#import-file");
            input.files=transfer.files;
            input.dispatchEvent(new Event("input",{bubbles:true}));
            input.dispatchEvent(new Event("change",{bubbles:true}));
        },csv);
        await status("Файл прочитан.");
        assert.equal(await b.evaluate("document.querySelector('#import-form').elements.csv.value"),csv);
        await click("#import-form button[type=submit]");
        await b.wait("Boolean(window.__import.held)","Preview response held");
        await fields({source:"Банк — другой источник"});
        await run(()=>window.__import.held());
        await b.wait("document.querySelector('#apply-import').hidden && !document.querySelector('#import-form button[type=submit]').disabled","Old preview invalidated");
        await fields({source:"Тестовый банк"});
        await click("#import-form button[type=submit]");
        await status("Новых операций: 2");
        assert.deepEqual(await api("/export"),before);
        assert.equal(await b.evaluate("document.querySelectorAll('#import-rows tr').length"),2);
        await b.capture(join(folder,width+"-import-preview.png"),"#import-panel");
        await click("#apply-import");
        await status("Импорт не подтверждён");
        assert.equal((await api("/export")).operations.length,before.operations.length+2);
        const committedBatches=await api("/import/batches");
        assert.equal(committedBatches.length,1);assert.equal(committedBatches[0].count,2);
        assert.equal(await b.evaluate("document.querySelector('#import-form').elements.source.disabled"),true);
        assert.equal(await b.evaluate("window.__import.requests.filter(x=>x.commit).length"),1);
        await b.capture(join(folder,width+"-import-uncertain.png"),"#import-status");
        await click("#apply-import");
        await status("Добавлено: 0. Уже в журнале: 2.");
        assert.deepEqual(await api("/import/batches"),committedBatches,"Lost receipt does not create another history batch");
        const commits=await b.evaluate("window.__import.requests.filter(x=>x.commit)");
        assert.equal(commits.length,2);assert.deepEqual(commits[0],commits[1]);
        assert.equal((await api("/export")).operations.length,before.operations.length+2);
        const accounts=await api("/accounts");
        assert.equal(accounts.find(a=>a.id===cash).balance,"103.44");
        assert.equal(accounts.find(a=>a.id===savings).balance,"20.01");
        await click("#import-form button[type=submit]");
        await status("Уже в журнале: 2");
        assert.equal(await b.evaluate("document.querySelectorAll('#import-rows tr').length"),2);
        assert.match(await b.evaluate("document.querySelector('#import-rows').textContent"),/Уже в журнале/);
        await b.capture(join(folder,width+"-import-existing.png"),"#import-panel");
        assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
        await click("#logout");
        await b.wait("!document.querySelector('#access').hidden && document.querySelector('#workspace').hidden","Logout");
        assert.equal(await b.evaluate("document.querySelector('#import-form').elements.source.value"),"");
        assert.equal(await b.evaluate("document.querySelector('#import-rows').children.length"),0);
        assert.ok(!(await b.evaluate("document.querySelector('#import-form').elements.csv.value")).includes("Зарплата"));
        assert.deepEqual(b.errors,[]);
        console.log(width+"px import confirmation: stale preview, read-only, two exact postings including transfer, lost receipt, same token retry, existing rows and logout passed.");
    }finally{await b.close();}
}
