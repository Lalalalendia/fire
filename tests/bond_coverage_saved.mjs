import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root=origin+"/api/v1/cabinet";
const m=amount=>({amount:String(amount),currency:"RUB"});
async function call(path,status,{body,cookie}={}){
  const headers={};if(cookie)headers.Cookie=cookie;
  if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
  const res=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const data=await res.json();assert.equal(res.status,status,path+" "+JSON.stringify(data).slice(0,1000));
  return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"coverage-"+randomUUID().slice(0,12),password:"saved coverage fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const get=async(path,status=200)=>(await call(path,status,{cookie})).data;
const post=async(path,body,status=200)=>(await call(path,status,{cookie,body})).data;
const as_of="2024-01-01",loanId=randomUUID(),id=randomUUID(),aId=randomUUID(),bId=randomUUID();
await post("/objects",{id:loanId,kind:"mortgage",label:"Ипотека"});
const terms={principal:m(2000),annual_percent:"0",issued_on:as_of,first_payment:"2024-02-01",payment_day:1,months:2,kind:"annuity",day_count:"actual_365_fixed"};
await post("/objects/"+loanId,{revision:1,label:"Ипотека",archived:false,settings:{type:"dated_loan",balance_on:as_of,terms}});
const flow=(date,coupon,redemption=0)=>({date,coupon_per_unit:m(coupon),redemption_per_unit:m(redemption)});
const definition={name:"A",nominal:m(1000),nominal_on:as_of,maturity:"2024-03-01",lot_size:1,
  terms:{kind:"manual",payments:[flow("2024-01-20",50),flow("2024-02-20",50),flow("2024-03-01",0,1000)]}};
const a=await post("/bonds",{id:aId,definition});
const b=await post("/bonds",{id:bId,definition:{...definition,name:"B"}});
await post("/portfolios",{id,label:"Портфель",input:{as_of,trades:[{date:as_of,account:"Брокер",instrument:a.instrument,kind:"opening_unknown",quantity:"2",price:m(0),fee:m(0)}],marks:[]}});
const source="/portfolios/"+id+"/bond-mortgage?loan="+loanId+"&candidates="+bId;
const path="/portfolios/"+id+"/bond-coverage";
const snap=await get(source);
assert.equal(snap.source.definitions.length,2);
assert.equal(snap.source.holdings.length,1);
assert.deepEqual(snap.source.candidate_ids,[bId]);
const price=clean=>({clean_per_unit:m(clean),accrued_per_unit:m(0),commission:m(0)});
const input={loan:loanId,as_of,token:snap.token,candidates:[bId],horizon_months:2,coverage_bps:10000,goal:"both",
  reserve:m(0),include_cash:false,compare_singles:true,issues:[a,b].map(row=>({instrument:row.instrument,quotes:[],withholding:{kind:"before_tax"}})),
  basket:[{instrument:a.instrument,lots_per_step:1,max_lots:100,price:price(900)},
          {instrument:b.instrument,lots_per_step:1,max_lots:100,price:price(800)}],purchase_budget:m(20000)};
await post(path,{...input,include_cash:true},422);
const before=await get("/export");
const out=(await post(path,input)).result;
assert.equal(out.primary.status,"goal_met");
assert.equal(out.primary.selected_steps,9);
assert.equal(Number(out.primary.purchase_cost.amount),15300);
assert.equal(out.alternatives.length,2);
assert.equal(out.cheapest_known,b.instrument);
assert.equal(Number(out.alternatives[1].result.purchase_cost.amount),14400);
assert.equal(out.primary.direct_full_cash_verified,true);
assert.deepEqual(await get("/export"),before);
const limited=(await post(path,{...input,purchase_budget:m(14400)})).result;
assert.equal(limited.primary.after.goal_met,false);
assert.equal(limited.alternatives[1].result.goal_met,true);
// The cheapest issue is capped at 12 lots. A 1:2 mix achieves the goal
// at exactly 15000; 1:1 and either single issue cannot meet the same budget.
const ratioInput={...input,compare_ratios:true,purchase_budget:m(15000),
  basket:[input.basket[0],{...input.basket[1],max_lots:12}]};
const ratio=(await post(path,ratioInput)).result;
assert.equal(ratio.primary.after.goal_met,false);
assert.ok(ratio.alternatives.every(a=>a.result?.goal_met===false));
assert.equal(ratio.cheapest_known,"ratio:1:2");
assert.equal(ratio.ratio_alternatives.length,6);
const winner=ratio.ratio_alternatives.find(a=>a.key===ratio.cheapest_known);
assert.equal(winner.result.goal_met,true);
assert.equal(Number(winner.result.purchase_cost.amount),15000);
assert.equal(winner.result.direct_full_cash_verified,true);
assert.deepEqual(winner.result.purchases.map(p=>[p.instrument,p.lots]),[[a.instrument,6],[b.instrument,12]]);
const repeat=(await post(path,ratioInput)).result;
assert.deepEqual(repeat,ratio);
assert.deepEqual(await get("/export"),before);
const targetPath=path.replace(/bond-coverage$/,"bond-target");
const targetInput={loan:loanId,as_of,token:snap.token,candidates:[bId],target_month:1,monthly_budget:m(1000),
  reserve:m(0),include_cash:false,issues:input.issues};
const target=(await post(targetPath,targetInput)).result;
assert.equal(target.target_date,"2024-02-01");
assert.equal(Number(target.payoff.amount),1000);
assert.equal(Number(target.initial.additional_initial_cash.amount),900);
assert.equal(Number(target.monthly.additional_monthly_cash.amount),900);
assert.equal(target.initial.verified,true);
assert.equal(target.monthly.verified,true);
await post(targetPath,{...targetInput,candidates:[]},409);
await call(targetPath,404,{cookie:other,body:targetInput});
assert.deepEqual(await get("/export"),before);
await post(path,{...input,candidates:[]},409);
await call(path,404,{cookie:other,body:input});
await get(source.replace(bId,randomUUID()),404);
await post("/bonds",{id:bId,revision:1,definition:{...definition,name:"B v2"}});
await post(path,input,409);
await post(targetPath,targetInput,409);
await post("/bonds",{id:bId,revision:2,archived:true,definition:{...definition,name:"B v2"}});
await get(source,422);
console.log("BOND-05 saved coverage: unowned and stale sources rejected, external candidate, fixed basket vs singles, exact budget and no mutations.");
