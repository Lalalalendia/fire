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
// A contract's history is distinct from its conditional forecast and cash ledger.
const historyId=randomUUID(),historyPath="/objects/"+historyId,historyLabel="Ипотека с историей";
await call("/objects",200,{cookie,body:{id:historyId,kind:"mortgage",label:historyLabel}});
const historyTerms={...baseTerms,prepayments:[
    {date:"2024-02-20",amount:money(1000),mode:"reduce_payment",status:"planned"},
    {date:"2024-02-09",amount:money(10100),mode:"reduce_payment",status:"recorded"},
]};
const historySettings={type:"dated_loan",loan_origin:"original",balance_on:historyTerms.issued_on,terms:historyTerms};
const saveHistory=(revision,settings,status=200)=>call(historyPath,status,{cookie,body:{
    revision,label:historyLabel,archived:false,settings
}});
const operationsBefore=(await call("/export",200,{cookie})).data.operations;
await saveHistory(1,historySettings);
const historyObject=(await call(historyPath,200,{cookie})).data;
assert.equal(historyObject.settings.loan_origin,"original");
assert.deepEqual(historyObject.settings.terms.prepayments,historyTerms.prepayments);
const projected=(await call("/api/v1/tools/loan-schedule",200,{guest:true,body:historyTerms})).data;
const recorded=(await call("/api/v1/tools/loan-schedule",200,{guest:true,body:{
    ...historyTerms,prepayments:historyTerms.prepayments.filter(p=>p.status==="recorded")
}})).data;
const baseline=(await call("/api/v1/tools/loan-schedule",200,{guest:true,body:{...historyTerms,prepayments:[]}})).data;
const {history}=historyObject.result;
assert.deepEqual(historyObject.result.payments,projected.payments);
assert.deepEqual(history.estimated_principal,recorded.outstanding_principal);
assert.deepEqual(history.estimated_interest,recorded.accrued_interest);
assert.ok(cents(history.estimated_principal.amount)>cents(projected.outstanding_principal.amount));
assert.deepEqual(history.event_statuses,["recorded","planned"]);
assert.equal(history.recorded_count,1);
assert.equal(history.planned_count,1);
assert.equal(history.overdue_count,1);
assert.deepEqual(history.baseline_interest,baseline.total_interest);
assert.equal(cents(history.recorded_interest_savings.amount),cents(baseline.total_interest.amount)-cents(recorded.total_interest.amount));
assert.equal(cents(history.forecast_interest_savings.amount),cents(baseline.total_interest.amount)-cents(projected.total_interest.amount));
for(const curve of [history.baseline_balances,history.forecast_balances]){
    assert.equal(curve[0][0],historyTerms.issued_on);
    assert.deepEqual(curve[0][1],historyTerms.principal);
    assert.equal(cents(curve.at(-1)[1].amount),0);
    assert.deepEqual(curve.map(row=>row[0]),curve.map(row=>row[0]).sort());
}
const factSummary=(await call("/summary?date=2024-02-29",200,{cookie})).data;
assert.equal(cents(factSummary.details.find(d=>d.id===historyId).value.amount),3650000);
await call(historyPath+"/schedule",200,{cookie,body:{revision:2,account_id:cash,starts_on:"2024-03-01"}});
const historyPlans=async()=>(await call("/plans",200,{cookie})).data.filter(p=>p.label===historyLabel);
const previousPlans=await historyPlans();
assert.ok(previousPlans.length>0&&previousPlans.every(p=>p.due_on>="2024-03-01"));
// A statement is an independently saved balance, not an instruction to rewrite history.
const snapshotDate="2024-02-29",snapshotPath=historyPath+"/valuations";
const comparePath=snapshotPath+"/"+snapshotDate+"/reconciliation";
const recordSnapshot=(date,value,status=200)=>call(snapshotPath,status,{cookie,body:{valued_on:date,value}});
await call(comparePath,404,{cookie});
await recordSnapshot(snapshotDate,recorded.outstanding_principal);
let comparison=(await call(comparePath,200,{cookie})).data;
assert.equal(comparison.matches,true);
assert.equal(cents(comparison.difference.amount),0);
assert.deepEqual(comparison.estimated_principal,recorded.outstanding_principal);
assert.equal(comparison.unconfirmed_count,1);
assert.notEqual(cents(comparison.estimated_principal.amount),cents(projected.outstanding_principal.amount));
const actualCents=cents(recorded.outstanding_principal.amount)+1;
await recordSnapshot(snapshotDate,money((actualCents/100).toFixed(2)));
comparison=(await call(comparePath,200,{cookie})).data;
assert.equal(comparison.matches,false);
assert.equal(cents(comparison.difference.amount),1);
await recordSnapshot(snapshotDate,money(((actualCents-2)/100).toFixed(2)));
assert.equal(cents((await call(comparePath,200,{cookie})).data.difference.amount),-1);
await recordSnapshot(snapshotDate,{amount:"1",currency:"USD"},422);
// An impossible pre-issuance amount is rejected before recording (QA-40).
await recordSnapshot("2024-01-29",money(36500),422);
await call(snapshotPath+"/2024-01-29/reconciliation",404,{cookie});
await call(comparePath,404,{cookie:other});
assert.deepEqual(await historyPlans(),previousPlans);
assert.deepEqual((await call("/export",200,{cookie})).data.operations,operationsBefore);
assert.deepEqual((await call(historyPath,200,{cookie})).data.settings,historySettings);
const actualSummary=(await call("/summary?date="+snapshotDate,200,{cookie})).data;
assert.equal(cents(actualSummary.details.find(d=>d.id===historyId).value.amount),actualCents-2);

const confirmedSettings={...historySettings,terms:{...historyTerms,prepayments:historyTerms.prepayments.map(p=>({...p,status:"recorded"}))}};
await saveHistory(3,confirmedSettings);
const confirmed=(await call(historyPath,200,{cookie})).data;
assert.equal(confirmed.result.history.planned_count,0);
assert.deepEqual(confirmed.result.history.estimated_principal,projected.outstanding_principal);
comparison=(await call(comparePath,200,{cookie})).data;
assert.deepEqual(comparison.estimated_principal,projected.outstanding_principal);
assert.equal(comparison.unconfirmed_count,0);
assert.equal(cents(comparison.reported_principal.amount),actualCents-2);
assert.deepEqual(await historyPlans(),previousPlans);
assert.deepEqual((await call("/export",200,{cookie})).data.operations,operationsBefore);
await saveHistory(4,{...confirmedSettings,loan_origin:"unknown"},422);
await saveHistory(4,{...confirmedSettings,terms:{...historyTerms,prepayments:[
    {...historyTerms.prepayments[0],status:"unknown"}
]}},422);
await saveHistory(4,{type:"dated_loan",loan_origin:"original",balance_on:"2099-01-01",terms:{
    ...baseTerms,issued_on:"2099-01-01",first_payment:"2099-02-01",as_of:"2099-02-01",
    prepayments:[{date:"2099-02-02",amount:money(100),mode:"reduce_term",status:"recorded"}]
}},422);

// The existing monthly model supports the same principal-only comparison.
const monthlyId=randomUUID(),monthlyPath="/objects/"+monthlyId;
await call("/objects",200,{cookie,body:{id:monthlyId,kind:"loan",label:"Месячный кредит"}});
await call(monthlyPath,200,{cookie,body:{revision:1,label:"Месячный кредит",archived:false,
    settings:{type:"loan",balance_on:"2024-01-30",terms:{
        principal:money(12000),annual_percent:"0",first_payment:"2024-02-29",months:12,kind:"annuity"
    }}}});
await call(monthlyPath+"/valuations",200,{cookie,body:{valued_on:"2024-03-01",value:money(11000)}});
const monthlyCheck=(await call(monthlyPath+"/valuations/2024-03-01/reconciliation",200,{cookie})).data;
assert.equal(monthlyCheck.matches,true);
assert.equal(monthlyCheck.calculation_model,"monthly_rate");
assert.equal(monthlyCheck.unconfirmed_count,0);

const saved=(await call("/export",200,{cookie})).data;
assert.ok(saved.objects.some(o=>o.id===id&&o.settings.type==="dated_loan"));
console.log("Dated loans: saved contract terms, identical guest/object schedules, rates and calendar, same-day prepayments, excess budget, protected facts and isolation passed.");

// Regression for the reported mortgage: calendar-day interest can exceed
// one equal installment; the remaining interest is separate from principal.
{
    const id=randomUUID(),path="/objects/"+id,label="Ипотека 1,5 млн · 21% · 30 лет";
    const terms={principal:money(1500000),annual_percent:"21",issued_on:"2026-12-18",
        first_payment:"2027-01-18",months:360,kind:"annuity",day_count:"actual_by_calendar_year",as_of:"2027-01-18"};
    const guest=(await call("/api/v1/tools/loan-schedule",200,{guest:true,body:terms})).data;
    assert.equal(guest.calculation_version,"dated-loan-v5");
    assert.equal(guest.payments.length,360);
    assert.equal(cents(guest.payments[0].payment.amount),2629375);
    assert.equal(cents(guest.payments[0].remaining_interest.amount),45967);
    assert.equal(cents(guest.payments[0].remaining.amount),150000000);
    assert.equal(cents(guest.payments.at(-1).remaining.amount),0);
    assert.equal(cents(guest.total_interest.amount),796555797);
    assert.equal(cents(guest.accrued_interest.amount),45967);
    const original=(await call("/export",200,{cookie})).data;
    await call("/objects",200,{cookie,body:{id,kind:"mortgage",label,mortgage_purpose:"purchase"}});
    await call(path,200,{cookie,body:{revision:1,label,archived:false,
        settings:{type:"dated_loan",balance_on:terms.issued_on,terms}}});
    const actual=(await call(path,200,{cookie})).data.result;
    assert.deepEqual(actual.payments,guest.payments);
    assert.deepEqual(actual.interest,guest.total_interest);
    const after=(await call("/export",200,{cookie})).data;
    assert.deepEqual(after.operations,original.operations);
    assert.deepEqual(after.entries,original.entries);
    console.log("Long high-rate annuity: 360 calendar-day installments, separate carried interest, exact payoff and cabinet/guest parity PASS");
}
