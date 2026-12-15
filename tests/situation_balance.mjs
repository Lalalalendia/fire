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
const register=()=>call("/register",201,{body:{login:"balance-"+randomUUID().slice(0,12),password:"situation balance password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const get=async path=>(await call(path,200,{cookie})).data;
const post=async(path,body)=>(await call(path,200,{cookie,body})).data;
const me=(await get("/people"))[0].id;
const a=(await post("/people",{label:"Участник А"})).id,b=(await post("/people",{label:"Участник Б"})).id;
const object=async(kind,label)=>{
    const id=randomUUID();await post("/objects",{id,kind,label});return id;
};
const property=await object("property","Недвижимость"),portfolio=await object("portfolio","Портфель");
const bank=await object("mortgage","Кредит под залог"),successor=await object("loan","Новый договор");
const funding=await object("income","Пополнение портфеля"),cashObject=await object("cash","Брокерский счёт");
const unknown=await object("property","Нет оценки");
const money=(amount,currency="RUB")=>({amount:String(amount),currency});
const opening="2026-01-01",settlement="2026-01-11",today=new Date().toISOString().slice(0,10);
const account=(await post("/accounts",{kind:"cash",label:"Брокер",currency:"RUB"})).id;
await post("/objects/"+funding+"/movements",{id:randomUUID(),account_id:account,date:opening,label:"Пополнение",amount:"5000000",kind:"actual",occurrences:1});
const portfolioId=(await post("/objects/"+portfolio+"/portfolio",{portfolio_id:null})).portfolio_id;
const input={as_of:settlement,trades:[{date:opening,account:"Брокер",instrument:"ABC",kind:"buy",quantity:"1",
    price:money(5000000),fee:money(0)}],marks:[{date:opening,instrument:"ABC",price:money(5000000)},
    {date:settlement,instrument:"ABC",price:money(5000000)}]};
await post("/portfolios",{id:portfolioId,revision:1,label:"Портфель",input});
await post("/portfolios/"+portfolioId+"/ledger/0/posting",{id:randomUUID(),revision:(await get("/portfolios/"+portfolioId)).revision,cash_account_id:account});
await post("/objects/"+cashObject+"/cash",{revision:1,action:"connect",account_id:account});
const margin=(await post("/objects/"+portfolio+"/margins",{broker_account:"Брокер",currency:"RUB"})).id;
for(const date of [opening,settlement]){
    await post("/objects/"+property+"/valuations",{valued_on:date,value:money(8000000)});
    await post("/objects/"+margin+"/valuations",{valued_on:date,value:money(1000000)});
}
await post("/objects/"+bank+"/valuations",{valued_on:opening,value:money(2000000)});
const dist=randomUUID(),distPath="/distributed-loans/"+dist;
const terms={owner:{owner_id:me,loan:{principal:money(2000000),
    shares:[{participant_id:a,principal:money(1000000)},{participant_id:b,principal:money(1000000)}],
    annual_percent:"21",rate_changes:[],balance_on:opening,as_of:opening,
    day_count:"actual_365_fixed",payments:[]},advances:[],reimbursements:[]},movements:[]};
await post("/distributed-loans",{id:dist,bank_object_id:bank,label:"Выданные деньги",terms});
const base="/situations",id=randomUUID(),path=base+"/"+id,balance=path+"/balance";
const member=(kind,id,valid_from=opening,valid_until=null)=>({kind,id,valid_from,valid_until});
const definition={label:"Ситуация 12 млн",starts_on:opening,members:[
    member("object",portfolio),member("object",property),member("object",margin),member("object",bank),
    member("distributed_loan",dist),member("person",a),member("person",b),member("object",funding),
    member("object",cashObject,today),member("object",successor,settlement)
]};
await post(base,{id,definition});
const query=(extra={})=>new URLSearchParams({revision:"1",on:opening,...extra});
const report=async(extra={})=>get(balance+"?"+query(extra));
const total=(r,key)=>Number(r.totals.find(t=>t.currency==="RUB")[key]);
const codes=r=>new Set(r.warnings.map(x=>x.code));
await call(balance+"?"+query(),401);
await call(balance+"?"+query(),404,{cookie:other});
await call(balance+"?"+query({revision:"99"}),404,{cookie});
await call(balance+"?"+query({on:"2025-12-31"}),422,{cookie});
await call(balance+"?"+query({on:"2099-01-01"}),422,{cookie});
await call(balance+"?"+query({person_id:randomUUID()}),404,{cookie});
const exportBefore=await get("/export");
let first=await report();
assert.equal(first.basis,"personal_legal_net");
assert.equal(first.person_id,me);
assert.equal(total(first,"cash"),0);
assert.equal(total(first,"assets"),13000000);
assert.equal(total(first,"receivables"),2000000);
assert.equal(total(first,"bank_debt"),3000000);
assert.equal(total(first,"economic_bank_debt"),1000000);
assert.equal(total(first,"net"),12000000);
assert.equal(first.complete,true,JSON.stringify(first.warnings));
assert.equal(first.excluded.filter(x=>x.code==="bank_contract_deduplicated").length,1);
let personA=await report({person_id:a});
assert.equal(total(personA,"bank_debt"),0);
assert.equal(total(personA,"economic_bank_debt"),1000000);
assert.equal(total(personA,"personal_debt"),1000000);
assert.equal(total(personA,"net"),-1000000);
assert.deepEqual(await get("/export"),exportBefore,"read-only balance");

// CFIN reuses the canonical distributed balance, not the bank alias.
const fundingPath=path+"/funding-groups",fundingId=randomUUID();
const exposure=(kind,id)=>({kind,id});
const fundingRequest={id:fundingId,group_revision:0,situation_revision:1,label:"Маржа и распределённый кредит",
    members:[],exposures:[exposure("object",margin),exposure("distributed_loan",dist)]};
await call(fundingPath,422,{cookie,body:{...fundingRequest,exposures:[exposure("object",bank)]}});
await call(fundingPath,422,{cookie,body:{...fundingRequest,exposures:[exposure("object",property)]}});
await call(fundingPath,422,{cookie,body:{...fundingRequest,exposures:[exposure("object",margin),exposure("object",margin)]}});
await call(fundingPath,404,{cookie:other,body:fundingRequest});
const exposureGroup=await post(fundingPath,fundingRequest);
assert.equal(exposureGroup.exposures.length,2);
assert.equal(exposureGroup.members.length,0);
const fundingPreview=fundingPath+"/"+fundingId+"/preview";
const exposureFacts=await get("/export");
const exposureResult=await post(fundingPreview,{revision:1,as_of:opening});
const debtTotal=(r,key)=>Number(r.debt_exposure_totals.find(t=>t.currency==="RUB")[key].amount);
assert.equal(exposureResult.baseline.contracts.length,0);
assert.equal(exposureResult.baseline.totals.length,0);
assert.equal(exposureResult.baseline.basis,"no_dated_contracts");
assert.equal(exposureResult.debt_exposure_complete,true);
assert.equal(debtTotal(exposureResult,"bank_debt_subtotal"),3000000);
assert.equal(debtTotal(exposureResult,"economic_bank_debt"),1000000);
assert.equal(debtTotal(exposureResult,"nominal_receivables"),2000000);
assert.equal(exposureFacts.financial_funding_group_exposures.length,2);
assert.deepEqual(await get("/export"),exposureFacts);
await call(fundingPreview,404,{cookie:other,body:{revision:1,as_of:opening}});
await call(fundingPreview,422,{cookie,body:{revision:1,as_of:"2099-01-01"}});
const staleExposure=await post(fundingPreview,{revision:1,as_of:settlement});
assert.equal(staleExposure.debt_exposure_complete,false);
assert.equal(staleExposure.exposures.find(row=>row.id===dist).same_date,false);
assert.equal(debtTotal(staleExposure,"bank_debt_subtotal"),1000000);

const newTerms=structuredClone(terms);
newTerms.owner.loan.as_of=settlement;
newTerms.owner.loan.payments=[{date:opening,bank_principal:money(300000),bank_interest:money(0),
    allocations:[{participant_id:a,principal:money(150000),interest:money(0)},
        {participant_id:b,principal:money(150000),interest:money(0)}]}];
newTerms.owner.advances=[{bank_payment_index:0,participant_id:a,principal:money(150000),interest:money(0)},
    {bank_payment_index:0,participant_id:b,principal:money(150000),interest:money(0)}];
newTerms.owner.reimbursements=[{date:"2026-01-06",participant_id:a,principal:money(50000),interest:money(0)}];
newTerms.movements=[{id:"receipt-a",participant_id:a,date:"2026-01-06",amount:money(50000),kind:"receipt"},
    {id:"receipt-b",participant_id:b,date:"2026-01-09",amount:money(12345),kind:"receipt"}];
await post(distPath,{revision:1,label:"Выданные деньги",terms:newTerms});
let paid=await report({on:settlement});
assert.equal(total(paid,"bank_debt"),2709780.82);
assert.equal(total(paid,"receivables"),1959780.82);
assert.equal(total(paid,"held_liability"),12345);
assert.equal(total(paid,"cash"),0);
assert.equal(total(paid,"net"),12237655);
assert.ok(codes(paid).has("held_cash_unreconciled"));
assert.ok(codes(paid).has("distributed_cash_unreconciled"));
assert.equal(paid.complete,false);
const paidExposure=await post(fundingPreview,{revision:1,as_of:settlement});
assert.equal(debtTotal(paidExposure,"bank_debt_subtotal"),2709780.82);
assert.equal(debtTotal(paidExposure,"nominal_receivables"),1959780.82);
assert.equal(debtTotal(paidExposure,"held_liability"),12345);
assert.equal(paidExposure.debt_exposure_complete,false);
assert.ok(paidExposure.exposures.find(row=>row.id===dist).warnings.some(w=>w.code==="held_cash_unreconciled"));
personA=await report({on:settlement,person_id:a});
assert.equal(total(personA,"personal_debt"),954890.41);
assert.equal(total(personA,"bank_debt"),0);
assert.equal(total(personA,"economic_bank_debt"),854890.41);
const personB=await report({on:settlement,person_id:b});
assert.equal(total(personB,"personal_debt"),1004890.41);
assert.equal(total(personB,"receivables"),12345);
assert.equal(total(personB,"net"),-992545.41);

// A contradictory same-date valuation is evidence, not another debt.
await post("/objects/"+bank+"/valuations",{valued_on:settlement,value:money(1700001)});
paid=await report({on:settlement});
assert.ok(codes(paid).has("bank_valuation_disagrees"));
assert.equal(total(paid,"bank_debt"),2709780.82);
await post("/objects/"+bank+"/valuations",{valued_on:settlement,value:money(0)});
await post(distPath+"/refinance",{revision:2,new_bank_object_id:successor,
    source_ref:"Закрытие банка",confirmed:true,request:{refinance_on:settlement,horizon:"2026-01-21",
        quoted_payoff:money("1709780.82"),new_annual_percent:"12",new_day_count:"actual_365_fixed",owner_cash_fee:money(1000)}});
const refinanced=await report({on:settlement});
assert.equal(total(refinanced,"bank_debt"),2709780.82);
assert.equal(total(refinanced,"receivables"),1959780.82);
assert.equal(refinanced.excluded.filter(x=>x.code==="bank_contract_deduplicated").length,2);
assert.equal(refinanced.lines.filter(x=>x.source.id===dist&&x.component==="bank_debt").length,1);
assert.ok(!codes(refinanced).has("bank_valuation_disagrees"));
const refinancedExposure=await post(fundingPreview,{revision:1,as_of:settlement});
assert.equal(debtTotal(refinancedExposure,"bank_debt_subtotal"),2709780.82);
assert.equal(refinancedExposure.exposures.find(row=>row.id===dist).lines.filter(row=>row.component==="bank_debt").length,1);
const past=await report({on:opening});
assert.equal(total(past,"bank_debt"),2700000);
assert.equal(total(past,"receivables"),2000000);
assert.equal(past.excluded.filter(x=>x.code==="bank_contract_deduplicated").length,1);

const current=await report({on:today});
assert.equal(current.lines.filter(x=>x.source.id===account&&x.component==="cash").length,1);
assert.ok(current.excluded.some(x=>x.code==="cash_account_deduplicated"));
if(today>settlement)assert.ok(codes(current).has("stale_distributed_balance"));
assert.equal(total(current,"bank_debt"),2709780.82);

await post(path,{revision:1,definition:{...definition,members:definition.members.filter(x=>x.id!==dist&&x.id!==margin).concat(member("object",unknown))}});
const partial=await report({revision:"2",on:settlement});
assert.ok(codes(partial).has("distributed_loan_not_in_scope"));
assert.ok(codes(partial).has("margin_debt_not_in_scope"));
assert.ok(codes(partial).has("missing_valuation"));
assert.equal(partial.complete,false);
assert.equal(total(partial,"receivables"),0);
const previous=await report({on:settlement});
assert.equal(previous.current_revision,2);
assert.equal(total(previous,"bank_debt"),2709780.82);
console.log("Situation balance: 12m nominal capital, exact legal/participant debt, advances, held cash, refinancing, account deduplication, missing data and read-only isolation PASS");
