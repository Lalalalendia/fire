import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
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
const register=()=>call("/register",201,{body:{login:"reconcile-"+randomUUID().slice(0,12),password:"cash reconciliation fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const get=async path=>(await call(path,200,{cookie})).data;
const post=async(path,body)=>(await call(path,200,{cookie,body})).data;
const me=(await get("/people"))[0].id;
const a=(await post("/people",{label:"Участник А"})).id,b=(await post("/people",{label:"Участник Б"})).id;
const object=async(kind,label)=>{
    const id=randomUUID();await post("/objects",{id,kind,label});return id;
};

const money=(amount,currency="RUB")=>({amount:String(amount),currency});
const today=new Date().toISOString().slice(0,10),date=delta=>{
    const d=new Date(today+"T00:00:00Z");
    d.setUTCDate(d.getUTCDate()+delta);
    return d.toISOString().slice(0,10);
};
const opening=date(-10),receiptDate=date(-5),secondDate=date(-4),refundDate=date(-3);
const bank=await object("loan","Банк"),successor=await object("loan","Новый банк"),otherBank=await object("loan","Другой кредит");
const card=await object("cash","Счёт заёмщика"),outsideCard=await object("cash","Счёт вне ситуации");
const account=(await post("/objects/"+card+"/cash",{revision:1,action:"create",currency:"RUB",
    opening_balance:{date:opening,amount:"400000"}})).account_id;
const outside=(await post("/objects/"+outsideCard+"/cash",{revision:1,action:"create",currency:"RUB"})).account_id;
const participantAccount=(await post("/accounts",{kind:"cash",label:"Участник",currency:"RUB",person_id:a})).id;
const expense=(await post("/accounts",{kind:"expense",label:"Расходы",currency:"RUB"})).id;
const income=(await post("/accounts",{kind:"income",label:"Поступления",currency:"RUB"})).id;
const usd=(await post("/accounts",{kind:"cash",label:"Доллары",currency:"USD"})).id;
const usdIncome=(await post("/accounts",{kind:"income",label:"USD доход",currency:"USD"})).id;
const op=async(label,happened_on,entries)=>{
    const id=randomUUID();
    await post("/operations",{id,happened_on,label,entries:entries.map(([account_id,amount])=>({account_id,amount:String(amount)}))});
    return id;
};
const bankFact=await op("Оплата банку",opening,[[account,-300000],[expense,300000]]);
const firstFact=await op("Взнос А",receiptDate,[[account,50000],[income,-50000]]);
// A real manual object movement can subsequently be corrected in place.
const source=await object("income","Поступления участников");
const secondFact=randomUUID();
await post("/objects/"+source+"/movements",{id:secondFact,account_id:account,date:secondDate,label:"Взнос Б",
    amount:"20000",kind:"actual",occurrences:1});
const refundFact=await op("Возврат Б",refundDate,[[account,-5000],[expense,5000]]);
const feeFact=await op("Комиссия",today,[[account,-1000],[expense,1000]]);
// Exact date/amount alone is not enough. These do not represent the
// borrower's external RUB receipt.
const wrongOwner=await op("Чужой денежный счёт",receiptDate,[[participantAccount,50000],[income,-50000]]);
const wrongCurrency=await op("Другая валюта",receiptDate,[[usd,50000],[usdIncome,-50000]]);
const transfer=await op("Перемещение между счетами",receiptDate,[[account,50000],[outside,-50000]]);
await op("Обратное перемещение",receiptDate,[[account,-50000],[outside,50000]]);
const dist=randomUUID(),url="/distributed-loans/"+dist;
const terms={owner:{owner_id:me,loan:{principal:money(2000000),
    shares:[{participant_id:a,principal:money(1000000)},{participant_id:b,principal:money(1000000)}],
    annual_percent:"0",balance_on:opening,as_of:today,day_count:"actual_365_fixed",
    payments:[{date:opening,bank_principal:money(300000),bank_interest:money(0),
        allocations:[{participant_id:a,principal:money(150000),interest:money(0)},
            {participant_id:b,principal:money(150000),interest:money(0)}]}]},
    advances:[{bank_payment_index:0,participant_id:a,principal:money(150000),interest:money(0)},
        {bank_payment_index:0,participant_id:b,principal:money(150000),interest:money(0)}],
    reimbursements:[{date:receiptDate,participant_id:a,principal:money(50000),interest:money(0)}]},
    movements:[{id:"receipt-a",participant_id:a,date:receiptDate,amount:money(50000),kind:"receipt"},
        {id:"receipt-b",participant_id:b,date:secondDate,amount:money(20000),kind:"receipt"},
        {id:"refund-b",participant_id:b,date:refundDate,amount:money(5000),kind:"refund"}]};
await post("/distributed-loans",{id:dist,bank_object_id:bank,label:"Распределённый кредит",terms});
const another=randomUUID(),anotherUrl="/distributed-loans/"+another;
await post("/distributed-loans",{id:another,bank_object_id:otherBank,label:"Другой расчёт",terms});
const list=(revision=1,path=url)=>get(path+"/cash-matches?revision="+revision);
const candidates=(event_key,revision=1,path=url)=>get(path+"/cash-candidates?"+new URLSearchParams({revision,event_key}));
const payload=(event_key,operation_id,account_id=account,revision=1)=>({event_key,operation_id,account_id,revision});
const confirm=(event_key,operation_id,account_id=account,revision=1)=>post(url+"/cash-matches",payload(event_key,operation_id,account_id,revision));
await call(url+"/cash-matches?revision=1",401);
await call(url+"/cash-matches?revision=1",404,{cookie:other});
await call(url+"/cash-candidates?revision=1&event_key=bank%3A0",404,{cookie:other});
await call(url+"/cash-matches?revision=999",404,{cookie});
await call(url+"/cash-matches?revision=1&offset=99",422,{cookie});
await call(url+"/cash-matches",404,{cookie:other,body:payload("bank:0",bankFact)});
const initial=await list();
assert.equal(initial.total,4);
assert.equal(initial.matched,0);
assert.deepEqual(new Set(initial.rows.map(row=>row.event.key)),new Set(["bank:0","cash:receipt-a","cash:receipt-b","cash:refund-b"]));
assert.equal(Number(initial.rows.find(row=>row.event.key==="bank:0").event.amount.amount),-300000);
assert.deepEqual((await candidates("cash:receipt-a")).rows.map(row=>row.operation_id),[firstFact]);
for(const request of [payload("cash:receipt-a",wrongOwner,participantAccount),
    payload("cash:receipt-a",wrongCurrency,usd),payload("cash:receipt-a",transfer),
    payload("cash:receipt-a",bankFact),payload("cash:receipt-a",secondFact)])
    await call(url+"/cash-matches",422,{cookie,body:request});
await call(url+"/cash-matches",404,{cookie,body:payload("reimbursement:0",firstFact)});
const before=(await get("/export"));
const original=await confirm("bank:0",bankFact);
assert.deepEqual(await confirm("bank:0",bankFact),original);
assert.equal((await list()).matched,1);
assert.deepEqual((await candidates("bank:0",1,anotherUrl)).rows,[]);
await call(anotherUrl+"/cash-matches",409,{cookie,body:payload("bank:0",bankFact)});
await confirm("cash:receipt-a",firstFact);
await confirm("cash:receipt-b",secondFact);
await confirm("cash:refund-b",refundFact);
assert.equal((await list()).matched,4);
for(const key of ["objects","operations","entries","distributed_loans","distributed_loan_revisions","people"])
    assert.deepEqual((await get("/export"))[key],before[key],key+" changed by matching");

// An exact old-revision link stays evidence but is not silently carried
// to the new financial revision.
await post(url+"/refinance",{revision:1,new_bank_object_id:successor,source_ref:"Подтверждённое закрытие",confirmed:true,
    request:{refinance_on:today,horizon:date(30),quoted_payoff:money(1700000),new_annual_percent:"0",
        new_day_count:"actual_365_fixed",owner_cash_fee:money(1000)}});
assert.equal((await list(1)).matched,4);
assert.equal((await list(2)).total,5);
assert.equal((await list(2)).matched,0);
await call(url+"/cash-matches",409,{cookie,body:payload("bank:0",bankFact)});
for(const [key,fact] of [["bank:0",bankFact],["cash:receipt-a",firstFact],["cash:receipt-b",secondFact],
    ["cash:refund-b",refundFact],["fee:0",feeFact]])await confirm(key,fact,account,2);
assert.equal((await list(2)).matched,5);

const situation=randomUUID(),path="/situations/"+situation;
const member=(kind,id,valid_from=opening)=>({kind,id,valid_from,valid_until:null});
const definition={label:"Сверенная ситуация",starts_on:opening,members:[
    member("object",card,today),member("object",bank),member("object",successor,today),
    member("distributed_loan",dist),member("person",a),member("person",b)]};
await post("/situations",{id:situation,definition});
const balance=(revision=1,extra="")=>get(path+"/balance?revision="+revision+"&on="+today+extra);
const liquidity=()=>get(path+"/liquidity?revision=1&as_of="+today+"&from="+opening+"&through="+date(10));
const warnings=r=>new Set(r.warnings.map(x=>x.code));
let report=await balance();
assert.equal(report.complete,true,JSON.stringify(report.warnings));
assert.equal(report.cash_reconciliation[0].events,5);
assert.equal(report.cash_reconciliation[0].matched,5);
assert.equal(report.cash_reconciliation[0].in_scope,5);
const rub=report.totals.find(t=>t.currency==="RUB");
assert.equal(Number(rub.cash),164000);
assert.equal(Number(rub.held_liability),15000);
assert.equal(Number(rub.net),399000);
let cash=await liquidity();
assert.equal(Number(cash.projection.currencies[0].expected.opening.amount),164000);
assert.equal(Number(cash.projection.currencies[0].expected.reserve.amount),15000);
assert.equal(cash.cash_reconciliation[0].in_scope,5);
assert.equal(cash.actual.reduce((sum,row)=>sum+Number(row.net),0),164000);
const person=await balance(1,"&person_id="+a);
assert.ok(warnings(person).has("participant_cash_not_reconciled"));

// Scope is separate from evidence: removing the cash card cannot
// silently make an external account part of the situation's cash.
await post(path,{revision:1,definition:{...definition,members:definition.members.filter(row=>row.id!==card)}});
report=await balance(2);
assert.equal(report.cash_reconciliation[0].matched,5);
assert.equal(report.cash_reconciliation[0].in_scope,0);
assert.ok(warnings(report).has("distributed_cash_outside_scope"));
assert.ok(warnings(report).has("held_cash_unreconciled"));

// A journal correction invalidates the association without deleting
// evidence. Revoke and attach the corrected, explicitly recorded event.
const matched=(await list(2)).rows.find(row=>row.event.key==="cash:receipt-b").match;
await post("/objects/"+source+"/movements/"+secondFact+"/corrections",{revision:1,account_id:account,
    date:secondDate,label:"Исправленный взнос Б",amount:"19999"});
assert.equal((await list(2)).matched,4);
assert.equal((await list(2)).rows.find(row=>row.event.key==="cash:receipt-b").status,"invalid");
assert.ok(warnings(await balance()).has("distributed_cash_unreconciled"));
await call(url+"/cash-matches/"+matched.id+"/revoke",404,{cookie:other,body:{revision:2}});
await post(url+"/cash-matches/"+matched.id+"/revoke",{revision:2});
await post(url+"/cash-matches/"+matched.id+"/revoke",{revision:2});
assert.equal((await list(2)).rows.find(row=>row.event.key==="cash:receipt-b").status,"unmatched");
await post("/objects/"+source+"/movements/"+secondFact+"/corrections",{revision:2,account_id:account,
    date:secondDate,label:"Подтверждённая сумма взноса Б",amount:"20000"});
await confirm("cash:receipt-b",secondFact,account,2);
assert.equal((await list(2)).matched,5);
assert.equal(Number((await balance()).totals.find(row=>row.currency==="RUB").cash),164000);
const timeline=await get(path+"/timeline?"+new URLSearchParams({revision:1,from:opening,through:today}));
const feeEvent=timeline.rows.find(row=>row.kind==="refinance");
assert.equal(feeEvent.data.journal_match.operation_id,feeFact);
assert.equal(feeEvent.data.journal_match.valid,true);
assert.equal(timeline.rows.find(row=>row.source_id===feeFact&&row.kind==="ledger_operation")
    .data.distributed_cash_matches[0].event_key,"fee:0");
const exported=(await get("/export")).distributed_cash_matches;
assert.equal(exported.length,10);
assert.equal(exported.filter(row=>row.revoked_at!==null).length,1);
assert.deepEqual((await call("/export",200,{cookie:other})).data.distributed_cash_matches,[]);
console.log("Cash reconciliation: external events only, exact signed legs, reservation, revision boundaries, scope, journal correction, revoke and export PASS");
