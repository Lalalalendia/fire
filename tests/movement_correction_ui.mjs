// Real object and calendar correction paths share the existing revision API.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const api=(path,body)=>run(async(path,body)=>{
        const res=await fetch("/api/v1/cabinet"+path,body===null?undefined:{
            method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
        });
        if(!res.ok)throw Error(path+" HTTP "+res.status+" "+await res.text());
        return res.json();
    },path,body??null);
    const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        for(const [name,value] of Object.entries(values))form.elements[name].value=value;
        form.requestSubmit();
    },selector,values);
    const day=new Date().toISOString().slice(0,10),object=randomUUID(),original=randomUUID(),matched=randomUUID();
    const path="/objects/"+object+"/movements",range="?from="+day+"&through="+day;
    const selector="#object-movement-form",calendar="#calendar-actual-editor";
    const ready="document.querySelector('#object-movement-rows').textContent.includes('Неверная сумма')";
    const rowAction=(id,text,table="#object-movement-rows")=>run((id,text,table)=>{
        const row=[...document.querySelectorAll(table+" tr")].find(row=>row.textContent.includes(id));
        if(!row)throw Error("No matching row");
        const button=[...row.querySelectorAll("button")].find(button=>button.textContent===text);
        if(!button)throw Error("No action "+text);
        button.click();
    },id,text,table);
    const localError=form=>b.wait("Boolean(document.querySelector("+JSON.stringify(form+" [data-movement-feedback][data-error]")+")?.textContent)","Local correction error");
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login:"correction-"+randomUUID().slice(0,12),password:"correction fixture password"});
        const cash=(await api("/accounts",{kind:"cash",label:"Текущий",currency:"RUB"})).id;
        await api("/objects",{id:object,kind:"income",label:"Доход"});
        const movement={account_id:cash,date:day,kind:"actual"};
        await api(path,{...movement,id:original,label:"Неверная сумма",amount:"100.01"});
        await api(path,{...movement,id:matched,label:"Связанная оплата",amount:"50.00"});
        const plan=(await api(path,{...movement,id:randomUUID(),label:"Связанный план",kind:"planned",amount:"80.00"})).ids[0];
        await api("/plans/"+plan+"/match",{operation_id:matched,amount:"50.00"});
        const before=await api("/export");
        await b.navigate(origin+"/cabinet/objects/"+object+"#product-movements",ready+" && Boolean(document.querySelector('#object-movement-form')?.getClientRects().length)");
        const protectedActions=await run(()=>[...document.querySelectorAll("#object-movement-rows tr")]
            .filter(row=>/Связанная оплата|Связанный план/.test(row.textContent))
            .map(row=>[row.textContent,row.querySelectorAll("button").length]));
        assert.equal(protectedActions.length,2);
        assert.ok(protectedActions.every(([text,n])=>text.includes("Связанная запись")&&n===0));
        await rowAction("Неверная сумма","Исправить");
        assert.equal(await b.evaluate("document.querySelector('#object-movement-form [data-correction-original]').textContent"),day.split("-").reverse().join(".")+" · Неверная сумма · 100,01 ₽ · Текущий");
        assert.deepEqual(await api("/export"),before);
        await click("#object-movement-cancel");
        assert.equal(await b.evaluate("document.querySelector('#object-movement-form [data-correction-context]').hidden"),true);
        assert.deepEqual(await api("/export"),before);
        await rowAction("Неверная сумма","Исправить");
        await submit(selector,{amount:"0"});
        await localError(selector);
        assert.equal(await b.evaluate("document.querySelector('#object-movement-form [name=amount]').value"),"0");
        assert.deepEqual(await api("/export"),before);
        await run(()=>{
            const field=document.querySelector('#object-movement-form [name=amount]');
            field.value="123,45";field.dispatchEvent(new Event("input",{bubbles:true}));
        });
        assert.equal(await b.evaluate("document.querySelector('#object-movement-form [data-movement-feedback]').textContent"),"");
        assert.deepEqual(await api("/export"),before);
        await submit(selector,{amount:"0"});
        await localError(selector);
        assert.deepEqual(await api("/export"),before);
        await run(()=>{
            const field=document.querySelector('#object-movement-form [name=amount]');
            field.value="123,45";field.dispatchEvent(new Event("input",{bubbles:true}));
        });
        assert.equal(await b.evaluate("document.querySelector('#object-movement-form [data-movement-feedback]').textContent"),"");
        await b.capture(join(folder,width+"-movement-correction.png"),selector);
        await submit(selector,{label:"Исправленная сумма"});
        await b.wait("document.querySelector('#objects-status').textContent.includes('Исправление сохранено.')","Saved correction");
        const rows=(await api(path+range)).rows;
        assert.equal(rows.find(r=>r.id===original).revision,2);
        assert.equal(rows.find(r=>r.id===original).amount,"123.45");
        assert.equal((await api("/export")).operations.length,before.operations.length);
        const revisions=await api(path+"/"+original+"/corrections");
        assert.equal(revisions.length,1);assert.equal(revisions[0].previous.amount,"100.01");
        await b.navigate(origin+"/cabinet","!document.querySelector('#object-workspace').hidden");
        await click('#cabinet-views [data-view="calendar"]');
        await click("#calendar-actual > summary");
        await b.wait("document.querySelector('#calendar-actual-rows').textContent.includes('Исправленная сумма')","Calendar history loaded");
        await rowAction("Исправленная сумма","Исправить","#calendar-actual-rows");
        await b.wait("!document.querySelector('#calendar-actual-editor').hidden","Calendar correction open");
        assert.match(await b.evaluate("document.querySelector('#calendar-actual-editor [data-correction-original]').textContent"),/123,45 ₽/);
        await submit(calendar,{amount:"-1"});
        await localError(calendar);
        const saved=await api("/export");
        await run(()=>{
            const field=document.querySelector('#calendar-actual-editor [name=amount]');
            field.value="125,01";field.dispatchEvent(new Event("input",{bubbles:true}));
        });
        assert.equal(await b.evaluate("document.querySelector('#calendar-actual-editor [data-movement-feedback]').textContent"),"");
        assert.deepEqual(await api("/export"),saved);
        await b.capture(join(folder,width+"-calendar-correction.png"),calendar);
        await click("#calendar-actual-cancel");
        assert.deepEqual(await api("/export"),saved);
        await rowAction("Исправленная сумма","Исправить","#calendar-actual-rows");
        await b.wait("!document.querySelector('#calendar-actual-editor').hidden","Calendar correction reopened");
        await submit(calendar,{amount:"125,01"});
        await b.wait("document.querySelector('#objects-status').textContent.includes('Исправление сохранено.')","Calendar correction saved");
        assert.equal((await api(path+range)).rows.find(r=>r.id===original).amount,"125.01");
        assert.equal((await api(path+"/"+original+"/corrections")).length,2);
        assert.equal((await api("/export")).operations.length,before.operations.length);
        assert.equal((await api("/accounts")).find(a=>a.id===cash).balance,"175.01");
        assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}
console.log("Movement correction: original values, protected rows, cancel, local validation, revisions, unchanged operation count and responsive UI passed.");
