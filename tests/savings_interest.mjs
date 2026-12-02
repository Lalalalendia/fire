import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
async function call(path,status,{body,cookie}={}){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch(origin+"/api/v1/cabinet"+path,{method:body===undefined?"GET":"POST",
        headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,path+" "+JSON.stringify(data).slice(0,500));
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=async()=>(await call("/register",201,{body:{login:"interest-"+randomUUID().slice(0,12),password:"synthetic interest test password"}})).cookie;
const cookie=await register(),other=await register();
const send=async(path,body,status=200,session=cookie)=>(await call(path,status,{body,cookie:session})).data;
const get=async(path,status=200,session=cookie)=>(await call(path,status,{cookie:session})).data;
const add=async(kind,label,currency="RUB",person_id)=>(await send("/accounts",{kind,label,currency,person_id})).id;
const account=await add("cash","Накопления"),source=await add("cash","Текущий счёт");
const income=await add("income","Банковские проценты"),equity=await add("equity","Начальные средства");
const another=(await send("/people",{label:"Другой владелец"})).id;
const alien=await add("cash","Чужой денежный счёт","RUB",another);
const usd=await add("cash","USD","USD"),usdIncome=await add("income","USD income","USD");
async function operation(date,entries){
    const id=randomUUID();
    await send("/operations",{id,happened_on:date,label:"По выписке",entries:entries.map(([account_id,amount])=>({account_id,amount}))});
    return id;
}
await operation("2024-01-30",[[account,"36500.00"],[source,"36500.00"],[equity,"-73000.00"]]);
const first=await operation("2024-01-31",[[account,"9.99"],[income,"-9.99"]]);
const transfer=await operation("2024-02-02",[[account,"5.00"],[source,"-5.00"]]);
const notIncome=await operation("2024-02-02",[[account,"1.00"],[equity,"-1.00"]]);
const external=await operation("2024-02-02",[[source,"10.00"],[income,"-10.00"]]);
const wrongOwner=await operation("2024-02-02",[[alien,"10.00"],[income,"-10.00"]]);
const wrongCurrency=await operation("2024-02-02",[[usd,"10.00"],[usdIncome,"-10.00"]]);
const late=await operation("2024-03-02",[[account,"0.01"],[income,"-0.01"]]);
const incomeObject=randomUUID();
await send("/objects",{id:incomeObject,kind:"income",label:"Поступления"});
const manual=randomUUID();
await send("/objects/"+incomeObject+"/movements",{id:manual,account_id:account,date:"2024-03-03",label:"Доплата процентов",amount:"0.01",kind:"actual"});
const terms={balance_on:"2024-01-30",annual_percent:"10",day_count:"actual_365_fixed",payment:"monthly_capitalization",
    rate_changes:[{effective_on:"2024-02-01",annual_percent:"0"}]};
async function savings(label,account_id,payment){
    const id=randomUUID();
    await send("/objects",{id,kind:"savings",label});
    const path="/objects/"+id+"/daily-savings";
    await send(path,{revision:1,account_id,terms:{...terms,payment}});
    return {id,path,interest:path+"/interest"};
}
const s=await savings("Дневной остаток",account,"monthly_capitalization");
const period="2024-01-31";
const candidatePath=s.interest+"?period_end="+period;
const before=await get("/export");
const noReceipt=(await get(s.path)).reconciliation[0];
assert.equal(noReceipt.status,"unconfirmed");
assert.equal(noReceipt.expected.amount,"10.00");
assert.equal(noReceipt.difference,null);
const candidates=(await get(candidatePath)).available;
assert.deepEqual(new Set(candidates.map(x=>x.operation_id)),new Set([first,late,manual]));
assert.deepEqual((await get(candidatePath+"&received_on=2024-01-31")).available.map(x=>x.operation_id),[first]);
await get(candidatePath,404,other);
await get(s.interest+"?period_end=2024-01-30",422);
const request=(operation_id,account_id=account,period_end=period)=>({operation_id,account_id,period_end});
await send(s.interest,request(first),404,other);
await send(s.interest,request(randomUUID()),404);
for(const invalid of [request(transfer),request(notIncome),request(external,source),request(first,account,"2024-02-29"),request(first,account,"2024-01-30")]){
    await send(s.interest,invalid,422);
}
await send(s.interest,request(first));
await send(s.interest,request(first));
let month=(await get(s.path)).reconciliation[0];
assert.equal(month.status,"under");
assert.equal(month.paid.amount,"9.99");
assert.equal(month.difference.amount,"-0.01");
assert.equal(month.receipts.length,1);
assert.ok(!(await get(candidatePath)).available.some(x=>x.operation_id===first));
await send(s.interest,request(late));
await send(s.interest,request(late,account,"2024-02-29"),409);
month=(await get(s.path)).reconciliation[0];
assert.equal(month.status,"matched");
assert.equal(month.paid.amount,"10.00");
assert.equal(month.difference.amount,"0.00");
await send(s.interest,request(manual));
month=(await get(s.path)).reconciliation[0];
assert.equal(month.status,"over");
assert.equal(month.paid.amount,"10.01");
assert.equal(month.difference.amount,"0.01");
const movementPath="/objects/"+incomeObject+"/movements";
const rows=await get(movementPath+"?from=2024-03-01&through=2024-03-31");
const row=rows.rows.find(x=>x.id===manual);
assert.equal(row.editable,false);
const correction={revision:row.revision,account_id:account,date:"2024-03-03",label:"Уточнение",amount:"0.02"};
await send(movementPath+"/"+manual+"/corrections",correction,422);
await send(movementPath+"/actual/"+manual+"/remove",{},422);
const after=await get("/export");
assert.deepEqual(after.operations,before.operations);
assert.deepEqual(after.entries,before.entries);
assert.equal(after.savings_interest_links.length,3);
const changedTerms={...terms,balance_on:"2024-01-31"};
await send(s.path,{revision:2,account_id:account,terms:changedTerms},422);
await send(s.interest+"/"+manual+"/remove",{});
await send(s.interest+"/"+manual+"/remove",{});
await send(movementPath+"/"+manual+"/corrections",correction);
await send(s.interest,request(manual));
assert.equal((await get(s.path)).reconciliation[0].difference.amount,"0.02");
await send(s.interest+"/"+manual+"/remove",{});
const payout=await savings("Внешняя выплата",source,"monthly_payout");
const payCandidates=(await get(payout.interest+"?period_end="+period)).available;
assert.ok(payCandidates.some(x=>x.operation_id===external));
assert.ok(!payCandidates.some(x=>[first,late,wrongOwner,wrongCurrency].includes(x.operation_id)));
await send(payout.interest,request(wrongOwner,alien),422);
await send(payout.interest,request(wrongCurrency,usd),422);
await send(payout.interest,request(first),409);
await send(payout.interest,request(external,source));
assert.equal((await get(payout.path)).reconciliation[0].status,"matched");
await send(payout.interest+"/"+first+"/remove",{},404);
const saved=await get("/objects/"+s.id);
await send("/objects/"+s.id,{revision:saved.revision,label:saved.label,archived:true,settings:saved.settings});
assert.equal((await get(s.path)).reconciliation[0].status,"matched");
assert.deepEqual((await get(candidatePath)).available,[]);
await send(s.interest+"/"+first+"/remove",{},409);
assert.deepEqual((await get("/export",200,other)).savings_interest_links,[]);
console.log("Savings interest: explicit receipts, partial/late/excess payments, journal protection, correction, payout, archive and isolation passed.");
