import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    if(status===200)assert.equal(res.headers.get("cache-control"),"no-store");
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const login="stress-sit-"+randomUUID().slice(0,12),password="stress situation fixture password";
const register=login=>call("/register",201,{body:{login,password}});
const cookie=(await register(login)).cookie,other=(await register(login+"-other")).cookie;
const get=async path=>(await call(path,200,{cookie})).data;
const post=async(path,body)=>(await call(path,200,{cookie,body})).data;
const today=new Date().toISOString().slice(0,10);
const date=delta=>{
    const d=new Date(today+"T00:00:00Z");
    d.setUTCDate(d.getUTCDate()+delta);
    return d.toISOString().slice(0,10);
};
async function account(label,amount){
    const id=randomUUID();
    await post("/objects",{id,kind:"cash",label});
    const result=await post("/objects/"+id+"/cash",{revision:1,action:"create",currency:"RUB",
        opening_balance:{date:today,amount:String(amount)}});
    return {id,cash:result.account_id};
}
const a=await account("Основной счёт",100),b=await account("Резервный счёт",1000);
async function plan(day,amount,label){
    return (await post("/plans",{account_id:a.cash,due_on:date(day),amount:String(amount),label})).ids[0];
}
const receipt=await plan(1,300,"Взнос участника");
const expense=await plan(2,-250,"Банковский платёж");
await plan(3,100,"Прочее поступление");
await plan(3,-100,"Прочий расход");
const sit=randomUUID(),url="/situations/"+sit,preview=url+"/scenario-preview";
await post("/situations",{id:sit,definition:{label:"Стресс-тестовый проект",starts_on:today,
    members:[a.id,b.id].map(id=>({kind:"object",id,valid_from:today,valid_until:null}))}});
const base={revision:1,as_of:today,through:date(3),changes:[]};
const initial=await post(preview,base);
const severe={label:"Просрочка и рост расходов",receipt_plan_ids:[receipt],expense_plan_ids:[expense],
    receipt_cut_bps:5000,receipt_delay_days:3,expense_increase_bps:2000};
const partial={...severe,label:"Частичная оплата",receipt_delay_days:0,expense_increase_bps:0};
const request={...base,baseline_token:initial.scenario.baseline_token,stress_cases:[severe,partial]};
const before=await get("/export");
const result=await post(preview,request),[first,second]=result.scenario.stress_cases;
const cents=value=>Math.round(Number(value.amount)*100);
const effect=first.cash_effects[0],row=first.projection.accounts.find(r=>r.id===a.cash).result.expected;
assert.equal(cents(effect.lost_receipts),15000);
assert.equal(cents(effect.deferred_receipts),15000);
assert.equal(cents(effect.extra_expenses),5000);
assert.equal(cents(effect.closing_cash_delta),-35000);
assert.equal(cents(row.closing),-20000);
assert.equal(row.first_shortfall,date(2));
assert.equal(cents(first.projection.currencies[0].expected.closing),80000);
assert.equal(first.projection.currencies[0].expected.first_shortfall,null);
assert.equal(cents(second.projection.accounts.find(r=>r.id===a.cash).result.expected.closing),0);
assert.deepEqual(result.scenario.alternative,initial.scenario.alternative);
assert.deepEqual(await get("/export"),before);
await call(preview,409,{cookie,body:{...request,baseline_token:null}});
await call(preview,404,{cookie:other,body:request});
for(const invalid of [{...severe,receipt_plan_ids:[expense]},
    {...severe,receipt_plan_ids:[receipt,receipt]},
    {...severe,receipt_plan_ids:[randomUUID()]},{...severe,receipt_cut_bps:10001}])
    await call(preview,422,{cookie,body:{...request,stress_cases:[invalid]}});
const saved=await post(url+"/scenarios",{id:randomUUID(),scenario_revision:0,label:"Стресс-варианты",request});
assert.deepEqual(saved.result,result);
assert.deepEqual((await get(url+"/scenarios/"+saved.id)).result,result);

const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const idle="document.querySelector('#cabinet-view-situations')?.getAttribute('aria-busy')!=='true'";
    const wait=(expression,description)=>b.wait(expression+" && "+idle,description);
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements.namedItem(name);field.value=value;
            field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        if(!form.checkValidity())throw Error("Invalid form: "+selector);
        form.querySelector('button[type="submit"]').click();
    },selector,values);
    try{
        await b.navigate(origin+"/cabinet#situations","Boolean(document.querySelector('#object-access')?.getClientRects().length)");
        await submit("#object-access",{mode:"login",login,password});
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Стресс-тестовый проект')","Logged in");
        await run(()=>[...document.querySelectorAll("#cabinet-view-situations section")].find(el=>
            el.querySelector("h3")?.textContent==="Стресс-тестовый проект").querySelector("button").click());
        await wait("Boolean(document.querySelector('#situation-tiles')?.getClientRects().length)","Situation workspace");
        await run(()=>document.querySelector('[data-situation-tile="analytics"]').click());
        await wait("Boolean(document.querySelector('#situation-liquidity-filter')?.getClientRects().length)","Situation open");
        await submit("#situation-liquidity-filter",{as_of:today,from:today,through:date(3),person_id:""});
        await wait("document.querySelector('#situation-liquidity-result').textContent.includes('Подготовить стресс-тест')","Liquidity");
        await run(()=>[...document.querySelectorAll("#situation-liquidity-result button")].find(el=>
            el.textContent==="Подготовить стресс-тест ликвидности").click());
        await wait("Boolean(document.querySelector('#situation-stress-form')?.getClientRects().length)","Stress controls");
        await run((receipt,expense)=>{
            for(const check of document.querySelectorAll("#situation-stress-form [data-stress-direction]"))
                check.checked=[receipt,expense].includes(check.value);
        },receipt,expense);
        await submit("#situation-stress-form",{cut:"50",delay:"3",increase:"20"});
        await wait("document.querySelector('#situation-stress-result').textContent.includes('Стресс-результат')","Stress projection");
        assert.ok(await run(()=>document.querySelector("#situation-stress-result").textContent.includes("-200,00")));
        assert.equal(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true);
        assert.deepEqual(b.errors,[]);
        await b.capture(join(folder,width+"-liquidity-stress.png"),"#situation-stress-result");
    }finally{await b.close();}
}
console.log("Stress scenarios: exact losses vs delayed receipts, additional expenses, account-specific deficit, unchanged facts, saved versions, 375/1440 browser PASS");
