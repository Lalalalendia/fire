import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const day=delta=>new Date(Date.now()+delta*86400000).toISOString().slice(0,10);
const money=amount=>({amount:String(amount),currency:"RUB"});
const register=()=>({login:"plans-"+randomUUID().slice(0,12),password:"synthetic ledger fixture password"});

async function request(path,body,cookie,status=200) {
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==null){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const r=await fetch(root+path,{method:body===null?"GET":"POST",headers,body:body===null?undefined:JSON.stringify(body)});
    const data=await r.json();assert.equal(r.status,status,path+" "+JSON.stringify(data));
    return {data,cookie:r.headers.get("set-cookie")?.split(";")[0]};
}

for(const width of [375,1440]){
    const b=await browser(width,900), run=(f,...a)=>b.evaluate("("+f.toString()+")("+a.map(v=>JSON.stringify(v)).join(",")+")");
    const login=register();
    const {cookie}=await request("/register",login,null,201);
    const api=(path,body=null,status=200)=>request(path,body,cookie,status).then(r=>r.data);
    const cash=(await api("/accounts",{kind:"cash",label:"Тестовый денежный счёт",currency:"RUB"})).id;
    const expense=(await api("/accounts",{kind:"expense",label:"Тестовая категория",currency:"RUB"})).id;
    const anotherRub=(await api("/accounts",{kind:"cash",label:"Второй рублёвый счёт",currency:"RUB"})).id;
    const usd=(await api("/accounts",{kind:"cash",label:"Доллары для проверки",currency:"USD"})).id;
    const fxId=randomUUID();
    await api("/fx/exchange",{id:fxId,happened_on:day(0),pay_from:cash,receive_to:usd,paid:"100",received:"1",fee:"2"});
    const fxRate=(await api("/fx/manual",{base:"USD",quote:"RUB",starts_on:day(-1),ends_on:day(1),rate:"100"})).id;
    async function mortgage(label,months,amount){
        const id=randomUUID(), first=day(14);
        await api("/objects",{id,kind:"mortgage",label});
        await api("/objects/"+id,{revision:1,label,archived:false,settings:{type:"dated_loan",balance_on:day(0),terms:{
            principal:money(amount),annual_percent:"0",issued_on:day(0),first_payment:first,payment_day:Number(first.slice(-2)),
            months,day_count:"actual_365_fixed",kind:"annuity",
        }}});
        await api("/objects/"+id+"/schedule",{revision:2,account_id:cash,starts_on:day(0)});
        return id;
    }
    const selected=await mortgage("Проверочная ипотека А",240,240000), second=await mortgage("Проверочная ипотека Б",120,240000);
    const manual=async(label,due_on,occurrences=1)=>(await api("/plans",{label,due_on,account_id:cash,amount:"-7.00",occurrences})).ids;
    const [overdue]=await manual("Просроченная ручная оплата",day(-7));
    const [future]=await manual("Будущий ряд",day(65),120);
    const [settled]=await manual("Закрытая оплата",day(-5));
    const firstPost=randomUUID();
    await api("/operations",{id:firstPost,happened_on:day(-5),label:"Закрыто на 7 ₽",entries:[
        {account_id:cash,amount:"-7.00"},{account_id:expense,amount:"7.00"}]});
    await api("/plans/"+settled+"/match",{operation_id:firstPost,amount:"7.00"});
    const fact=randomUUID();
    await api("/operations",{id:fact,happened_on:day(0),label:"Оплачена часть ипотеки",entries:[
        {account_id:cash,amount:"-25.00"},{account_id:expense,amount:"25.00"}]});

    const defaultList=(await api("/plans/view")).plans;
    assert.ok(defaultList.some(p=>p.id===overdue));
    assert.ok(defaultList.every(p=>p.id!==future&&p.id!==settled));
    assert.deepEqual((await api("/plans/view?plan="+settled)).plans.map(p=>p.id),[settled]);
    const foreign=(await request("/register",register(),null,201)).cookie;
    assert.deepEqual((await request("/plans/view?object="+selected,null,foreign)).data,{plans:[],next:null,object_label:null});
    await api("/plans/view?after_on="+day(0),null,422);
    const collected=new Set();
    let after="",data;
    do{
        data=await api("/plans/view?object="+selected+"&all=true"+after);
        assert.equal(data.object_label,"Проверочная ипотека А");
        assert.ok(data.plans.length<=50);
        for(const p of data.plans){assert.equal(p.label,"Проверочная ипотека А");assert.ok(!collected.has(p.id));collected.add(p.id);}
        after=data.next?"&after_on="+data.next.due_on+"&after_id="+data.next.id:"";
    }while(data.next);
    assert.equal(collected.size,240);

    try{
        await b.navigate(origin+"/cabinet/objects/"+selected,"document.querySelector('#object-access')?.getClientRects().length");
        await run(login=>{
            const f=document.querySelector("#object-access");
            f.elements.mode.value="login";f.elements.login.value=login.login;f.elements.password.value=login.password;f.requestSubmit();
        },login);
        await b.wait("Boolean(document.querySelector('[data-product-section=schedule]')) || Boolean(document.querySelector('#schedule-form')?.closest('section'))","Mortgage opened");
        await b.wait("Boolean(Array.from(document.querySelectorAll('button')).find(b=>/Календарь платежей/.test(b.textContent)))","Mortgage calendar tile");
        await run(()=>Array.from(document.querySelectorAll("button")).find(b=>/Календарь платежей/.test(b.textContent)).click());
        assert.equal(await b.evaluate("document.querySelector('#schedule-ledger-link').getAttribute('href')"),"/cabinet/ledger?object="+selected+"#plan-heading");
        await run(()=>document.querySelector("#schedule-ledger-link").click());
        await b.wait("document.activeElement?.id.startsWith('plan-')&&document.querySelector('#plan-scope')?.textContent.includes('Проверочная ипотека А')","Only selected mortgage, focus on first payment");
        assert.equal(await b.evaluate("document.querySelectorAll('.plan-match').length"),0);
        assert.match(await b.evaluate("document.querySelector('#plan-rows').textContent"),/Проверочная ипотека А/);
        assert.doesNotMatch(await b.evaluate("document.querySelector('#plan-rows').textContent"),/ипотека Б|Просроченная ручная/);
        const first=await b.evaluate("document.querySelector('#plan-rows tr').id");
        await run(id=>document.getElementById(id).querySelector("button").click(),first);
        await b.wait("document.querySelectorAll('.plan-match').length===1","Plan candidates loaded");
        assert.equal(await b.evaluate("document.querySelector('.plan-match input[name=amount]').value"),"25.00");
        assert.doesNotMatch(await b.evaluate("document.querySelector('.plan-match select').textContent"),/Обмен валюты/);
        await b.capture(join(folder,width+"-journal-mortgage-payment.png"),"#journal-plans");
        await run(()=>document.querySelector(".plan-match").requestSubmit());
        await b.wait("document.querySelector('#cabinet-status').textContent.includes('Операция связана с планом')","Partial settlement saved");
        assert.equal((await api("/plans/view?plan="+first.slice(5))).plans[0].remaining,"975.00");
        await run(()=>{
            const field=document.querySelector("#plan-view");field.value="all";field.dispatchEvent(new Event("change",{bubbles:true}));
        });
        await b.wait("document.querySelectorAll('#plan-rows tr').length===50 && !document.querySelector('#plan-more').hidden","Full schedule first page");
        await run(()=>document.querySelector("#plan-more").click());
        await b.wait("document.querySelectorAll('#plan-rows tr').length===100","Next page appended");
        assert.equal(await b.evaluate("new Set([...document.querySelectorAll('#plan-rows tr')].map(r=>r.id)).size"),100);
        assert.equal(await b.evaluate("document.querySelectorAll('.plan-match').length"),0);
        assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
        await run(()=>document.querySelector("#plan-show-all-objects").click());
        await b.wait("document.querySelector('#plan-rows').textContent.includes('Просроченная ручная оплата')","Back to all upcoming payments");
        assert.match(await b.evaluate("document.querySelector('#plan-rows').textContent"),/ипотека Б/);
        await run(cash=>{
            const f=document.querySelector("#exchange-form");
            f.closest("details").open=true;
            f.elements.pay_from.value=cash;
            f.elements.pay_from.dispatchEvent(new Event("change",{bubbles:true}));
        },cash);
        assert.deepEqual(await b.evaluate("Array.from(document.querySelector('#exchange-form select[name=receive_to]').options).map(o=>o.value)"),["",usd]);
        assert.notEqual(anotherRub,usd);
        await run(()=>{
            const f=document.querySelector("#valuation-form");
            f.elements.currency.value="USD";
            f.requestSubmit();
        });
        await b.wait("document.querySelector('#capital-rows').textContent.includes('Нет курса RUB → USD')","Missing rate names the required direction");
        await run(()=>{
            const f=document.querySelector("#valuation-form");
            f.elements.currency.value="RUB";
            f.requestSubmit();
        });
        await b.wait("Boolean(document.querySelector('#capital-rows button'))","Manual rate reset offered");
        await run(()=>document.querySelector("#capital-rows button").click());
        assert.match(await b.evaluate("document.activeElement.parentElement.textContent"),new RegExp("USD → RUB с "+day(-1)+" по "+day(1)));
        assert.equal((await api("/fx?currency=RUB&date="+day(0))).balances.find(x=>x.currency==="USD").provenance.id,fxRate);
        await run(()=>document.activeElement.click());
        assert.equal((await api("/fx?currency=RUB&date="+day(0))).balances.find(x=>x.currency==="USD").provenance.id,fxRate);
        await run(()=>{
            const buttons=document.querySelectorAll("#capital-rows button");
            buttons[0].click();
            buttons[2].click();
        });
        await b.wait("document.querySelector('#capital-rows').textContent.includes('Нет курса USD → RUB')","Confirmed interval reset");
        await run(id=>document.querySelector('[data-reverse-operation="'+id+'"]').click(),fxId);
        await b.wait("document.querySelector('#operation-reverse').open","FX cancellation confirmation");
        await run(()=>document.querySelector("#operation-reverse-submit").click());
        await b.wait("document.querySelector('#operation-list-status').textContent.includes('Операция отменена')","Exchange reversed through journal");
        const balances=(await api("/accounts"));
        assert.equal(balances.find(x=>x.id===usd).balance,"0.00");
        assert.equal(balances.find(x=>x.id===cash).balance,"-32.00");
        assert.deepEqual(b.errors,[]);
        assert.equal((await api("/plans/view?object="+second)).object_label,"Проверочная ипотека Б");
        console.log(width+"px ledger: short default, mortgage context, partial settlement, pagination, return and responsive layout passed.");
    }finally{await b.close();}
}
