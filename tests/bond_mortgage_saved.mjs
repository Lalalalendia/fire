import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root=origin+"/api/v1/cabinet";
const m=amount=>({amount:String(amount),currency:"RUB"});
async function call(path,status,{body,cookie}={}){
  const headers={};if(cookie)headers.Cookie=cookie;
  if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
  const r=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const data=await r.json();assert.equal(r.status,status,path+" "+JSON.stringify(data).slice(0,800));
  return {data,cookie:r.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"mortgage-bond-"+randomUUID().slice(0,10),password:"saved mortgage fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const get=async(path,status=200)=>(await call(path,status,{cookie})).data;
const post=async(path,body,status=200)=>(await call(path,status,{cookie,body})).data;
const day="2024-01-01",loanId=randomUUID(),portfolioId=randomUUID(),issueId=randomUUID();
const terms={principal:m(10000),annual_percent:"0",issued_on:day,first_payment:"2024-02-01",payment_day:1,months:4,day_count:"actual_365_fixed",kind:"annuity"};
await post("/objects",{id:loanId,kind:"mortgage",label:"Ипотека"});
await post("/objects/"+loanId,{revision:1,label:"Ипотека",archived:false,settings:{type:"dated_loan",balance_on:day,terms}});
const definition={name:"Частный выпуск",nominal:m(1000),nominal_on:day,maturity:"2024-04-01",lot_size:2,
  terms:{kind:"manual",payments:[{date:"2024-02-01",coupon_per_unit:m(50),redemption_per_unit:m(0)},
    {date:"2024-03-01",coupon_per_unit:m(50),redemption_per_unit:m(250)},
    {date:"2024-04-01",coupon_per_unit:m(50),redemption_per_unit:m(750)}]}};
const issue=await post("/bonds",{id:issueId,definition});
const trade={date:day,account:"Брокер",instrument:issue.instrument,kind:"opening_unknown",quantity:"3",price:m(0),fee:m(0)};
await post("/portfolios",{id:portfolioId,label:"Портфель",input:{as_of:"2024-02-02",trades:[trade,{...trade,date:"2024-02-02",kind:"buy",quantity:"4",price:m(900)}],marks:[]}});
const path="/portfolios/"+portfolioId+"/bond-mortgage",query=path+"?loan="+loanId;
await call("/bond-mortgage-loans",401);assert.equal((await get("/bond-mortgage-loans"))[0].id,loanId);
await call(query,404,{cookie:other});
let snap=await get(query);
assert.equal(snap.source.as_of,day);assert.equal(Number(snap.source.holdings[0].quantity),3);
assert.equal(snap.source.unbound_accounts.length,1);
const inputs={loan:loanId,token:snap.token,horizon_months:4,extra_budget:m(0),reserve:m(0),mixed_share_bps:5000,include_cash:true,
  issues:[{instrument:issue.instrument,quotes:[],withholding:{kind:"before_tax"}}]};
await post(path,inputs,422);
const excluded=await post(path,{...inputs,include_cash:false});
assert.equal(Number(excluded.included_cash.amount),0);
const cash=await post("/accounts",{kind:"cash",label:"Брокерские деньги",currency:"RUB"});
const equity=await post("/accounts",{kind:"equity",label:"Начальный капитал",currency:"RUB"});
await post("/operations",{id:randomUUID(),happened_on:"2023-12-31",label:"Остаток",entries:[{account_id:cash.id,amount:"1000"},{account_id:equity.id,amount:"-1000"}]});
await post("/operations",{id:randomUUID(),happened_on:"2024-01-02",label:"Позднее пополнение",entries:[{account_id:cash.id,amount:"500"},{account_id:equity.id,amount:"-500"}]});
await post("/portfolios/"+portfolioId+"/cash-account",{revision:1,broker_account:"Брокер",currency:"RUB",cash_account_id:cash.id});
await post(path,inputs,409);
snap=await get(query);
assert.equal(Number(snap.source.cash_accounts[0].balance.amount),1000);
const before=await get("/export");
const out=await post(path,{...inputs,token:snap.token,reserve:m(100)});
assert.equal(Number(out.included_cash.amount),1000);
assert.equal(Number(out.result.paths[1].rows[0].cash.amount),1050);
assert.equal(Number(out.result.paths[1].rows[0].reserve.amount),100);
assert.equal(Number(out.result.paths[1].rows[0].holdings[0].units),3);
assert.deepEqual(await get("/export"),before);
await call(path,404,{cookie:other,body:{...inputs,token:snap.token}});
await post(path,{...inputs,token:snap.token,reserve:m(1001)},422);
await post("/bonds",{id:issueId,revision:1,definition:{...definition,name:"Новая версия"}});
await post(path,{...inputs,token:snap.token},409);
console.log("BOND-04 saved snapshot: same date, exact cash/reserve, owner isolation, stale revisions, no ledger changes.");

// Reuse an existing contract, including a recorded extra payment. Missing or
// late reconciliation must not be interpreted as a paid installment.
const historyDate="2024-02-02";
const existingLoan=await get("/objects/"+loanId);
const historyTerms={...terms,prepayments:[{date:"2024-01-15",amount:m(500),mode:"reduce_term",status:"recorded"}]};
await post("/objects/"+loanId,{revision:existingLoan.revision,label:"Ипотека",archived:false,
  settings:{type:"dated_loan",loan_origin:"original",balance_on:day,terms:historyTerms}});
const historyQuery=query+"&as_of="+historyDate;
await get(historyQuery,422);
const paymentCash=await post("/accounts",{kind:"cash",label:"Оплата ипотеки",currency:"RUB"});
const expense=await post("/accounts",{kind:"expense",label:"Расход ипотеки",currency:"RUB"});
await post("/operations",{id:randomUUID(),happened_on:day,label:"Пополнение",entries:[{account_id:paymentCash.id,amount:"10000"},{account_id:equity.id,amount:"-10000"}]});
const revision=(await get("/objects/"+loanId)).revision;
await post("/objects/"+loanId+"/schedule",{revision,account_id:paymentCash.id,starts_on:day});
await get(historyQuery,422);
const past=(await get("/plans")).filter(p=>p.label==="Ипотека"&&p.due_on<=historyDate);
assert.equal(past.length,2);
for(const plan of past){
  const operation_id=randomUUID();
  await post("/operations",{id:operation_id,happened_on:plan.due_on,label:"Оплата",entries:[
    {account_id:paymentCash.id,amount:String(plan.amount)},{account_id:expense.id,amount:String(-Number(plan.amount))}]});
  await post("/plans/"+plan.id+"/match",{operation_id,amount:String(-Number(plan.amount))});
}
const continued=await get(historyQuery);
assert.equal(continued.source.verified_payment_dates,2);
assert.equal(Number(continued.source.opening_principal.amount),7000);
assert.equal(Number(continued.source.holdings[0].quantity),7);
assert.equal(Number(continued.source.cash_accounts[0].balance.amount),1500);
const beforeHistory=await get("/export");
const resumed=await post(path,{...inputs,as_of:historyDate,token:continued.token,horizon_months:3});
assert.equal(Number(resumed.result.opening_principal.amount),7000);
assert.equal(resumed.result.paths[1].rows[0].date,"2024-03-01");
assert.equal(Number(resumed.result.paths[1].rows[0].debt.amount),4500);
assert.equal(Number(resumed.result.paths[1].rows[2].debt.amount),0);
assert.deepEqual(await get("/export"),beforeHistory);
console.log("BOND-04 saved historical mortgage: missing reconciliation rejected, recorded extra and past payments replayed without rewriting the contract.");
