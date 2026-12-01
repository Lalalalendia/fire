import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie,guest=false}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch((guest?origin:root)+path,{method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"dated-"+randomUUID().slice(0,12),password:"dated loan fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const cash=(await call("/accounts",200,{cookie,body:{label:"Деньги",kind:"cash",currency:"RUB"}})).data.id;
const expense=(await call("/accounts",200,{cookie,body:{label:"Погашение",kind:"expense",currency:"RUB"}})).data.id;
const money=amount=>({amount:String(amount),currency:"RUB"});
const cents=value=>Math.round(Number(value)*100);
const baseTerms={principal:money(36500),annual_percent:"10",issued_on:"2024-01-30",
    first_payment:"2024-02-29",months:4,kind:"equal_principal",day_count:"actual_365_fixed",as_of:"2024-02-29"};
const terms={...baseTerms,prepayments:[{date:"2024-02-29",amount:money(30000),mode:"reduce_term"},
    {date:"2024-02-29",amount:money(500),mode:"reduce_payment"}]};
const settings={type:"dated_loan",balance_on:terms.issued_on,terms};
const label="Датированная ипотека",id=randomUUID(),path="/objects/"+id;
await call("/objects",200,{cookie,body:{id,kind:"mortgage",label}});
const save=(revision,settings,status=200)=>call(path,status,{cookie,body:{revision,label,archived:false,settings}});
await save(1,{...settings,balance_on:"2024-01-31"},422);
await save(1,settings);
const loaded=(await call(path,200,{cookie})).data;
const result=loaded.result;
const guest=(await call("/api/v1/tools/loan-schedule",200,{guest:true,body:terms})).data;
assert.equal(result.calculation_model,guest.calculation_version);
assert.deepEqual(result.payments,guest.payments);
assert.deepEqual(result.prepayments,guest.prepayments);
assert.deepEqual(result.interest,guest.total_interest);
assert.equal(cents(result.total.amount),3680000);
assert.equal(cents(result.outstanding_principal.amount),0);
assert.equal(cents(result.prepayments[0].excess.amount),262500);
assert.equal(cents(result.prepayments[1].excess.amount),50000);
await call(path+"/schedule",200,{cookie,body:{revision:2,account_id:cash,starts_on:"2024-02-01"}});
let plans=(await call("/plans",200,{cookie})).data;
assert.equal(plans.length,1);
assert.equal(plans[0].due_on,"2024-02-29");
assert.equal(cents(plans[0].amount),-3680000);
const first=plans[0].id;
const summary=(await call("/summary?date=2024-02-29",200,{cookie})).data;
assert.equal(cents(summary.details.find(d=>d.id===id).value.amount),3650000);
const op=randomUUID();
await call("/operations",200,{cookie,body:{id:op,happened_on:"2024-02-29",label:"Часть платежа",
    entries:[{account_id:cash,amount:"-100"},{account_id:expense,amount:"100"}]}});
await call("/plans/"+first+"/match",200,{cookie,body:{operation_id:op,amount:"100"}});
await save(3,{...settings,terms:{...terms,prepayments:[]}},422);
plans=(await call("/plans",200,{cookie})).data;
assert.equal(plans.length,1);assert.equal(plans[0].id,first);
await call(path,404,{cookie:other});
const second=randomUUID(),secondLabel="Кредит со сменой ставки";
const advanced={...baseTerms,rate_changes:[{effective_on:"2024-02-15",annual_percent:"12"}],
    calendar:{convention:"following",accrual_cutoff:"debit_date",day_changes:[{effective_on:"2024-03-01",day:31}]},
    prepayments:[{date:"2024-02-09",amount:money(10100),mode:"reduce_payment"}]};
await call("/objects",200,{cookie,body:{id:second,kind:"loan",label:secondLabel}});
await call("/objects/"+second,200,{cookie,body:{revision:1,label:secondLabel,archived:false,
    settings:{type:"dated_loan",balance_on:advanced.issued_on,terms:advanced}}});
const expected=(await call("/api/v1/tools/loan-schedule",200,{guest:true,body:advanced})).data;
const actual=(await call("/objects/"+second,200,{cookie})).data.result;
assert.deepEqual(actual.payments,expected.payments);
assert.deepEqual(actual.prepayments,expected.prepayments);
await call("/objects/"+second+"/schedule",200,{cookie,body:{revision:2,account_id:cash,starts_on:"2024-02-01"}});
const expectedDays=new Map();
function add(date,value){expectedDays.set(date,(expectedDays.get(date)??0)-value);}
for(const p of expected.payments)add(p.date,cents(p.payment.amount));
for(const p of expected.prepayments){
    const used=cents(p.amount.amount)-cents(p.excess.amount);
    if(used)add(p.date,used);
}
const actualDays=new Map((await call("/plans",200,{cookie})).data.filter(p=>p.label===secondLabel).map(p=>[p.due_on,cents(p.amount)]));
assert.deepEqual([...actualDays].sort(),[...expectedDays].sort());
const saved=(await call("/export",200,{cookie})).data;
assert.ok(saved.objects.some(o=>o.id===id&&o.settings.type==="dated_loan"));
console.log("Dated loans: saved contract terms, identical guest/object schedules, rates and calendar, same-day prepayments, excess budget, protected facts and isolation passed.");
