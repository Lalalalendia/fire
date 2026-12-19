// Small exhaustive integer-cent oracle, independent of production search and cashflow.
import assert from "node:assert/strict";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const m=cents=>({amount:(cents/100).toFixed(2),currency:"RUB"});
const cents=money=>Math.round(Number(money.amount)*100);
async function post(path,input){
  const res=await fetch(origin+"/api/v1/tools/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal:AbortSignal.timeout(30000)});
  const data=await res.json();assert.equal(res.status,200,path+" "+JSON.stringify(data).slice(0,500));return data;
}
const start="2024-01-01",dates=["2024-02-01","2024-03-01","2024-04-01","2024-05-01"],due=10000;
const loan={principal:m(due*4),annual_percent:"0",issued_on:start,first_payment:dates[0],payment_day:1,months:4,kind:"annuity",day_count:"actual_365_fixed"};
const issue=(id,couponDates,cp,withholding,lot)=>({instrument:id,definition:{name:id,nominal:m(100000),nominal_on:start,maturity:"2024-06-01",lot_size:lot,
  terms:{kind:"manual",payments:[...couponDates.map(date=>({date,coupon_per_unit:m(cp),redemption_per_unit:m(0)})),
    {date:"2024-06-01",coupon_per_unit:m(0),redemption_per_unit:m(100000)}]}},
  withholding:{kind:"explicit",per_payment:Object.fromEntries([...couponDates.map(date=>[date,m(withholding)]),["2024-06-01",m(0)]])}});
const beforeDates=["2024-01-20","2024-02-20","2024-03-20","2024-04-20"],lateDates=dates;
let cases=0;
for(const cash of [0,10000])for(const reserve of [0,2500])for(const percent of [5000,10000])
for(const goal of ["coupon_total","timely","both"])for(const late of [false,true]){
  const aDates=late?lateDates:beforeDates,bDates=lateDates;
  const a=issue("a",aDates,800,100,2),b=issue("b",bDates,600,50,1);
  const holding=1,lotA=2,lotB=1;
  const target=due*percent/10000,goalTotal=target*4;
  const budget=1000000,maxA=30,maxB=15;
  const cost=n=>n===0?0:n*(2*91000+80000)+127+63;
  const cap=Array.from({length:Math.min(maxA,maxB)+1},(_,i)=>i).filter(i=>cost(i)<=budget).at(-1);
  function evaluate(n){
    let balance=cash,coupon=0,lowest=balance,first=balance<reserve?start:null;
    const all=[...new Set([...dates,...aDates,...bDates])].sort();
    for(const date of all){
      if(dates.includes(date)){balance-=target;lowest=Math.min(lowest,balance);if(balance<reserve&&!first)first=date;}
      const incoming=(aDates.includes(date)?700*(holding+lotA*n):0)+(bDates.includes(date)?550*lotB*n:0);
      coupon+=incoming;balance+=incoming;
    }
    const couponGap=Math.max(0,goalTotal-coupon),gap=Math.max(0,reserve-lowest);
    return {coupon,couponGap,gap,first,met:(goal==="timely"||couponGap===0)&&(goal==="coupon_total"||gap===0)};
  }
  let needed=null;
  for(let n=0;n<=1000;n++){if(evaluate(n).met){needed=n;break;}}
  const chosen=needed===null?cap:Math.min(needed,cap);
  const r=await post("bond-coverage",{loan,horizon_months:4,coverage_bps:percent,goal,opening_cash:m(cash),reserve:m(reserve),
    holdings:[{instrument:"a",currency:"RUB",quantity:String(holding)}],issues:[a,b],purchase_budget:m(budget),
    basket:[{instrument:"a",lots_per_step:1,max_lots:maxA,price:{clean_per_unit:m(90000),accrued_per_unit:m(1000),commission:m(127)}},
      {instrument:"b",lots_per_step:1,max_lots:maxB,price:{clean_per_unit:m(80000),accrued_per_unit:m(0),commission:m(63)}}]});
  assert.equal(r.required_steps,needed);assert.equal(r.available_steps,cap);assert.equal(r.selected_steps,chosen);
  const expected=evaluate(chosen);
  assert.equal(cents(r.after.net_coupon),expected.coupon);assert.equal(cents(r.after.coupon_gap),expected.couponGap);
  assert.equal(cents(r.after.additional_cash_required),expected.gap);assert.equal(r.after.first_deficit,expected.first);
  assert.equal(r.after.goal_met,expected.met);assert.equal(cents(r.purchase_cost),cost(chosen));
  if(needed!==null&&needed>0)assert.equal(evaluate(needed-1).met,false);
  cases++;
}
// Independent minimum funding for fixed holdings; check one cent less fails.
// No sale assumptions and all coupons arrive after each mandatory debit.
let targets=0;
for(const cash of [0,5000,10000])for(const reserve of [0,2500])for(const budget of [0,6000,10000,14000])for(const month of [1,3]){
  const qty=2,a=issue("a",lateDates,800,100,1);
  function ready(initial,monthly){
    let b=cash+initial-reserve;if(b<0)return false;
    for(let i=0;i<month;i++){b+=budget+monthly-due;if(b<0)return false;b+=700*qty;}
    return b>=due*(4-month);
  }
  const r=await post("bond-target",{loan,target_month:month,opening_cash:m(cash),reserve:m(reserve),monthly_budget:m(budget),
    holdings:[{instrument:"a",currency:"RUB",quantity:String(qty)}],issues:[a]});
  const initial=cents(r.initial.additional_initial_cash);
  assert.equal(ready(initial,0),true);
  if(initial>0)assert.equal(ready(initial-1,0),false);
  if(cash<reserve)assert.equal(r.monthly,null);
  else{
    const monthly=cents(r.monthly.additional_monthly_cash);
    assert.equal(ready(0,monthly),true);
    if(monthly>0)assert.equal(ready(0,monthly-1),false);
  }
  targets++;
}
console.log("BOND-06 independent oracle PASS: "+cases+" exhaustive basket cases, "+targets+" one-cent target minimality cases.");
