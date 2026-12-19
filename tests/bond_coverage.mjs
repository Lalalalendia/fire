import assert from "node:assert/strict";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const m=amount=>({amount:String(amount),currency:"RUB"});
const value=money=>Number(money.amount);
async function solve(input,status=200){
  const res=await fetch(origin+"/api/v1/tools/bond-coverage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal:AbortSignal.timeout(30000)});
  const data=await res.json();assert.equal(res.status,status,JSON.stringify(data).slice(0,1000));return data;
}
const loan={principal:m(2000),annual_percent:"0",issued_on:"2027-01-01",first_payment:"2027-02-01",payment_day:1,
  months:2,kind:"annuity",day_count:"actual_365_fixed"};
const flow=(date,coupon,redemption=0)=>({date,coupon_per_unit:m(coupon),redemption_per_unit:m(redemption)});
const issue=(id,payments,lot_size=2)=>({instrument:id,definition:{name:id,nominal:m(1000),nominal_on:loan.issued_on,maturity:"2027-03-01",
  lot_size,terms:{kind:"manual",payments}},withholding:{kind:"before_tax"},quotes:[]});
const a=issue("bond:A",[flow("2027-01-20",50),flow("2027-02-20",50),flow("2027-03-01",0,1000)]);
const price={clean_per_unit:m(900),accrued_per_unit:m(10),commission:m(5)};
const basket=[{instrument:a.instrument,lots_per_step:1,max_lots:100,price}];
const base={loan,horizon_months:2,coverage_bps:10000,goal:"both",opening_cash:m(0),reserve:m(0),holdings:[],issues:[a],basket};
const result=await solve(base);
assert.equal(result.status,"goal_met");assert.equal(result.required_steps,10);assert.equal(result.selected_steps,10);
assert.equal(result.purchases[0].quantity,20);assert.equal(value(result.purchase_cost),18205);
assert.equal(value(result.before.additional_cash_required),2000);
assert.equal(value(result.after.net_coupon),2000);
assert.equal(result.after.timing_met,true);assert.equal(result.direct_full_cash_verified,true);
const constrained=await solve({...base,purchase_budget:m(18204)});
assert.equal(constrained.selected_steps,9);assert.equal(constrained.status,"limited");
assert.equal(value(constrained.after.coupon_gap),200);assert.equal(value(constrained.after.additional_cash_required),200);
assert.equal(value(constrained.budget_remaining),1819);
const partial=await solve({...base,coverage_bps:5000});
assert.equal(partial.required_steps,5);assert.equal(partial.purchases[0].quantity,10);
const unpriced=await solve({...base,basket:[{...basket[0],price:null}]});
assert.equal(unpriced.required_steps,10);assert.equal(unpriced.purchase_cost,null);
const unknown=await solve({...base,purchase_budget:m(20000),basket:[{...basket[0],price:null}]});
assert.equal(unknown.selected_steps,0);assert.equal(unknown.status,"unknown_price_for_budget");
const late=issue(a.instrument,[flow("2027-02-01",50),flow("2027-03-01",50,1000)]);
const annual=await solve({...base,goal:"coupon_total",issues:[late]});
assert.equal(annual.required_steps,10);assert.equal(annual.after.coupon_total_met,true);
assert.equal(annual.after.timing_met,false);assert.equal(annual.after.first_deficit,"2027-02-01");
const impossible=await solve({...base,issues:[late]});
assert.equal(impossible.required_steps,null);assert.equal(impossible.impossible_date,"2027-02-01");
const cash=await solve({...base,issues:[late],goal:"timely",opening_cash:m(1100),reserve:m(100)});
assert.equal(cash.required_steps,10);assert.equal(cash.after.timing_met,true);
const already=await solve({...base,holdings:[{instrument:a.instrument,currency:"RUB",quantity:"20"}]});
assert.equal(already.selected_steps,0);assert.equal(already.status,"already_met");
const b=issue("bond:B",[flow("2027-02-15",100),flow("2027-03-01",0,1000)],1);
const mixed=await solve({...base,issues:[a,b],basket:[...basket,{instrument:b.instrument,lots_per_step:1,max_lots:20,price}]});
assert.equal(mixed.required_steps,10); // First payment is binding; second issue arrives too late for it.
assert.equal(mixed.purchases[1].quantity,10);
const taxed=await solve({...base,issues:[{...a,withholding:{kind:"explicit",per_payment:{"2027-01-20":m(10),"2027-02-20":m(10),"2027-03-01":m(0)}}}]});
assert.equal(taxed.required_steps,13);assert.equal(taxed.purchases[0].quantity,26);
await solve({...base,issues:[{...a,definition:{...a.definition,terms:{kind:"manual",payments:[flow("2027-01-20",50),{...flow("2027-02-20",50),coupon_per_unit:null},flow("2027-03-01",0,1000)]}}}]},422);
console.log("BOND-05 fixed basket: exact lots, budget, coupon and timing distinction, reserve, withholding, multiple issues, direct cash verification.");
