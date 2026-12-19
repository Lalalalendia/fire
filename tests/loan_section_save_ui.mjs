import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const money=amount=>({currency:"RUB",amount:String(amount)});
for(const width of [375,1440]){
    const b=await browser(width,900), run=(f,...a)=>b.evaluate("("+f.toString()+")("+a.map(v=>JSON.stringify(v)).join(",")+")");
    const api=(path,body=null,status=200)=>run(async(path,body,status)=>{
        const r=await fetch("/api/v1/cabinet"+path,body===null?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        const result=await r.json();if(r.status!==status)throw Error(path+" "+r.status+" "+JSON.stringify(result));return result;
    },path,body,status);
    const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
    const open=key=>click('[data-product-tile="'+key+'"]');
    const on=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
    const save=async()=>{
        await run(()=>document.querySelector("#object-form").requestSubmit());
        await b.wait("document.querySelector('#objects-status').textContent.includes('Объект сохранён')","Saved loan section");
    };
    const rate=value=>run(value=>{const f=document.querySelector('[name=annual_percent]');f.value=value;f.dispatchEvent(new Event("input",{bubbles:true}));},value);
    const add=(date,amount)=>run((date,amount)=>{
        document.querySelector('[data-add-event="prepayments"]').click();
        const fields=[...document.querySelectorAll('#loan-prepayments .event-editor')].at(-1).querySelectorAll('input');
        fields[0].value=date;fields[1].value=amount;fields[1].dispatchEvent(new Event('input',{bubbles:true}));
    },date,amount);
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login:"sections-"+randomUUID().slice(0,12),password:"synthetic sections fixture password"},201);
        const mortgage=randomUUID(), label="Ипотека для проверки вкладок", first=on(15), issued=on(0);
        const terms={principal:money(2000000),annual_percent:"6",issued_on:issued,first_payment:first,payment_day:Number(first.slice(-2)),
            months:240,day_count:"actual_365_fixed",kind:"annuity"};
        await api("/objects",{id:mortgage,kind:"mortgage",label});
        await api("/objects/"+mortgage,{revision:1,label,archived:false,settings:{type:"dated_loan",balance_on:issued,terms}});
        const cash=(await api("/accounts",{kind:"cash",label:"Тестовый денежный счёт",currency:"RUB"})).id;
        await api("/objects/"+mortgage+"/schedule",{revision:2,account_id:cash,starts_on:issued});
        const object=()=>api("/objects/"+mortgage);
        const before=await object(), exports=await api("/export");
        await b.navigate(origin+"/cabinet/objects/"+mortgage,"Boolean(document.querySelector('[data-product-tile=terms]'))");
        await open("terms");
        await rate("6.25");
        assert.equal(await b.evaluate("document.querySelector('#save-object').textContent"),"Сохранить условия");
        await open("prepayments");
        assert.equal(await b.evaluate("document.querySelector('#save-object').textContent"),"Сохранить досрочные взносы");
        await add(on(5),"12345");
        await save();
        const afterPrepay=await object();
        assert.equal(afterPrepay.settings.terms.annual_percent,before.settings.terms.annual_percent);
        assert.equal(Number(afterPrepay.settings.terms.prepayments[0].amount.amount),12345);
        assert.deepEqual(afterPrepay.schedule_binding,before.schedule_binding);
        await open("terms");
        assert.equal(await b.evaluate("document.querySelector('[name=annual_percent]').value"),"6.25","Unsaved rate still present");
        await open("prepayments");
        // Even a missing date in the other panel must not block saving the rate.
        await add("","10");
        await open("terms");
        await save();
        const afterTerms=await object();
        assert.equal(Number(afterTerms.settings.terms.annual_percent),6.25);
        assert.deepEqual(afterTerms.settings.terms.prepayments,afterPrepay.settings.terms.prepayments);
        assert.deepEqual(afterTerms.schedule_binding,before.schedule_binding);
        await open("prepayments");
        assert.equal(await b.evaluate("document.querySelectorAll('#loan-prepayments .event-editor').length"),2,"Unsubmitted additional row restored");
        assert.equal(await b.evaluate("[...document.querySelectorAll('#loan-prepayments .event-editor')].at(-1).querySelectorAll('input')[1].value"),"10");
        await open("result");
        assert.ok(await b.evaluate("document.querySelector('#product-overview').textContent.includes('досрочный взнос по прогнозу')"));
        assert.ok(await b.evaluate("document.querySelector('#object-result .loan-metrics').textContent.includes('досрочный взнос')"));
        await open("movements");
        assert.ok(await b.evaluate("document.querySelector('#object-movement-totals').textContent.includes('Дополнительных расходов за период нет')"));
        assert.equal(await b.evaluate("document.querySelectorAll('#object-movement-rows tr').length"),0,"Regular payments do not appear in fees");
        await open("schedule");
        assert.equal(await b.evaluate("document.querySelector('#schedule-form button[type=submit]').textContent"),"Обновить настройки графика");
        const afterExports=await api("/export");
        assert.deepEqual(afterExports.operations,exports.operations);
        assert.deepEqual(afterExports.entries,exports.entries);
        assert.deepEqual(b.errors,[]);
        console.log(width+"px mortgage: isolated saves in both directions, retained draft, preserved schedule, no ledger writes.");
    }finally{await b.close();}
}
