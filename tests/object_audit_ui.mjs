import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const b=await browser(390,900);
const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
const visible=id=>"Boolean(document.getElementById("+JSON.stringify(id)+")?.getClientRects().length)";
const DAY=86400000,today=new Date().toISOString().slice(0,10),yesterday=new Date(Date.parse(today)-DAY).toISOString().slice(0,10);
const accountLabel="Реальный счёт fixture", id=randomUUID(),login="audit-object-"+id.slice(0,12);
const submit=(form,fields)=>run((id,fields)=>{
    const f=document.getElementById(id);
    for(const [name,value] of Object.entries(fields)){
        f.elements[name].value=value;f.elements[name].dispatchEvent(new Event("change",{bubbles:true}));
    }
    assertForm(f);
    f.requestSubmit();
    function assertForm(form){if(!form.checkValidity())throw Error("Invalid form: "+id);}
},form,fields);
const selectView=async name=>{
    await b.trustedClick('#cabinet-views [data-view="'+name+'"]');
    await b.wait(visible("cabinet-view-"+name),"Visible "+name);
};
const totals=()=>b.evaluate("document.querySelector('#object-capital-totals').textContent.replace(/\\s/g,'')");
try{
    await b.navigate(origin+"/cabinet");
    const ids=await run(async(id,login,today,yesterday,accountLabel)=>{
        const root="/api/v1/cabinet";
        const api=async(path,body)=>{
            const r=await fetch(root+path,body===undefined?undefined:{method:"POST",
                headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
            if(!r.ok)throw Error(path+" "+r.status+" "+await r.text());
            return r.json();
        };
        await api("/register",{login,password:"synthetic calendar and summary regression password"});
        const me=(await api("/people"))[0].id;
        const other=(await api("/people",{label:"Другой человек"})).id;
        const cash=(await api("/accounts",{kind:"cash",label:accountLabel,currency:"RUB",person_id:me})).id;
        const equity=(await api("/accounts",{kind:"equity",label:"Начальный остаток",currency:"RUB"})).id;
        await api("/objects",{id,kind:"expense",label:"Тестовый расход"});
        const post=(id,date,label,amount)=>api("/operations",{id,happened_on:date,label,
            entries:[{account_id:cash,amount:String(amount)},{account_id:equity,amount:String(-amount)}]});
        await post(crypto.randomUUID(),yesterday,"Баланс на предыдущий день",1000);
        await post(crypto.randomUUID(),today,"Основное поступление",2499);
        // Keep batches small enough to exercise ordinary authenticated writes.
        for(let i=0;i<201;i+=6)await Promise.all(Array.from({length:Math.min(6,201-i)},(_,n)=>
            post(crypto.randomUUID(),today,"Аудит операции "+(i+n),1)));
        return {me,other,cash};
    },id,login,today,yesterday,accountLabel);
    await b.navigate(origin+"/");
    await b.initScript(`(()=>{
        const RealDate=Date, now=Date.parse(${JSON.stringify(today+"T00:05:00Z")});
        window.Date=class extends RealDate{
            constructor(...args){super(...(args.length?args:[now]));}
            static now(){return now;}
        };
        const realFormat=Intl.DateTimeFormat;
        Intl.DateTimeFormat=function(locales,options){
            return new realFormat(locales,{timeZone:"America/Los_Angeles",...options});
        };
        const realFetch=window.fetch.bind(window);
        const summary=window.qaSummary={mode:null,held:false};
        window.fetch=async (input,init)=>{
            const url=new URL(typeof input==="string"?input:input.url,location.origin);
            if(url.pathname==="/api/v1/cabinet/summary"&&url.searchParams.get("date")===${JSON.stringify(yesterday)}){
                if(summary.mode==="fail")return new Response(null,{status:502});
                if(summary.mode==="hold"){
                    const response=await realFetch(input,init);
                    await new Promise(resolve=>{summary.release=resolve;summary.held=true;});
                    return response;
                }
            }
            return realFetch(input,init);
        };
    })()`);
    await b.navigate(origin+"/cabinet",visible("object-workspace"));
    assert.equal(await b.evaluate("new Intl.DateTimeFormat('sv',{dateStyle:'short'}).format(new Date())"),yesterday);
    await selectView("summary");
    assert.ok((await totals()).includes("3700,00"));
    await b.evaluate("window.qaSummary.mode='hold'");
    await submit("object-summary-form",{date:yesterday});
    await b.wait("window.qaSummary.held","Previous date's response held");
    await submit("object-summary-form",{date:today});
    await b.wait("document.getElementById('object-summary-status').textContent.includes("+JSON.stringify(today)+")","Latest report applied");
    await b.evaluate("window.qaSummary.release()");
    await b.evaluate("new Promise(resolve=>setTimeout(resolve,150))");
    assert.ok((await totals()).includes("3700,00"));
    await b.evaluate("window.qaSummary.mode='fail'");
    await submit("object-summary-form",{date:yesterday});
    await b.wait("document.getElementById('object-summary-status').hasAttribute('data-error')","Request failure is announced");
    assert.equal(await totals(),"","Do not show another date's figures below failed filters");
    await b.evaluate("window.qaSummary.mode=null");
    await submit("object-summary-form",{date:yesterday});
    await b.wait("document.getElementById('object-summary-status').textContent.includes("+JSON.stringify(yesterday)+")","Successful retry");
    assert.ok((await totals()).includes("1000,00"));
    assert.equal(await b.evaluate("document.getElementById('object-summary-status').hasAttribute('data-error')"),false);

    await selectView("calendar");
    assert.deepEqual(await run(()=>[
        document.querySelector('#object-calendar-form input[name=as_of]').value,
        document.querySelector('#calendar-actual-period input[name=through]').value,
        document.querySelector('#calendar-actual-editor input[name=date]').max
    ]),[today,today,today],"Choose and limit dates on the same UTC day despite local midnight");
    await b.trustedClick("#calendar-actual > summary");
    await submit("calendar-actual-period",{from:today,through:today});
    const count="document.querySelector('#calendar-actual-rows').children.length";
    await b.wait(count+"===200","First page of day's operation history");
    await b.trustedClick("#calendar-actual-more");
    await b.wait(count+"===202","Last two operations of the same day");
    assert.equal(await b.evaluate("document.getElementById('calendar-actual-more').hidden"),true);
    assert.equal(await run(()=>new Set([...document.querySelectorAll('#calendar-actual-rows tr')].map(r=>r.cells[1].textContent)).size),202);
    await b.trustedClick("#calendar-actual-add");
    await b.wait(visible("calendar-actual-editor"),"Quick entry editor");
    await run((account,person)=>{
        const entry=document.getElementById("calendar-actual-editor").elements;
        entry.direction.value="out";entry.amount.value="159,99";entry.label.value="Черновик расхода";entry.account_id.value=account;
        document.querySelector("#object-calendar-form [name=person_id]").value=person;
        document.querySelector("#object-calendar-form [name=person_id]").dispatchEvent(new Event("change",{bubbles:true}));
    },ids.cash,ids.other);
    await b.wait(count+"===0 && document.getElementById('calendar-actual-status').textContent.includes('нет')","Switched person shows their empty operation history");
    assert.ok(await b.evaluate(visible("calendar-actual-editor")));
    assert.match(await b.evaluate("document.getElementById('calendar-actual-draft-note').textContent"),/Черновик/);
    assert.deepEqual(await run(()=>{
        const f=document.getElementById("calendar-actual-editor").elements;
        return [f.amount.value,f.label.value,f.account_id.value];
    }),["159,99","Черновик расхода",ids.cash]);
    await b.navigate(origin+"/cabinet/objects/"+id+"#product-movements",visible("object-movements"));
    assert.equal(await b.evaluate("document.querySelector('#object-movements thead th:last-child').textContent"),"Действия");
    assert.deepEqual(b.errors,[]);
    console.log("QA-06/07/08/14/21/23/28: raced and failed summary, UTC midnight, accessible headers, all 202 same-day rows, preserved draft PASS.");
}finally{await b.close();}
