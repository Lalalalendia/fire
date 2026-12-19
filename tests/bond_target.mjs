import assert from "node:assert/strict";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const m=amount=>({amount:String(amount),currency:"RUB"});
const cents=money=>Math.round(Number(money.amount)*100);
async function solve(input,status=200){
  const res=await fetch(origin+"/api/v1/tools/bond-target",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal:AbortSignal.timeout(30000)});
  const data=await res.json();assert.equal(res.status,status,JSON.stringify(data).slice(0,1000));return data;
}
const loan={principal:m(10000),annual_percent:"0",issued_on:"2027-01-01",first_payment:"2027-02-01",payment_day:1,
  months:10,kind:"annuity",day_count:"actual_365_fixed"};
const base={loan,target_month:3,opening_cash:m(500),reserve:m(500),monthly_budget:m(1000),holdings:[],issues:[]};
const bare=await solve(base);
assert.equal(bare.target_date,"2027-04-01");
assert.equal(cents(bare.payoff),700000);
assert.equal(cents(bare.initial.additional_initial_cash),700000);
assert.equal(cents(bare.monthly.additional_monthly_cash),233334);
assert.equal(bare.initial.verified,true);assert.equal(bare.monthly.verified,true);
assert.equal(bare.baseline_ready,false);
const funded=await solve({...base,monthly_budget:m(3333.34)});
assert.equal(funded.baseline_ready,true);assert.equal(cents(funded.initial.additional_initial_cash),0);
const missingReserve=await solve({...base,opening_cash:m(200)});
assert.equal(cents(missingReserve.opening_reserve_gap),30000);
assert.equal(cents(missingReserve.initial.additional_initial_cash),730000);
assert.equal(missingReserve.monthly,null);
const flow=(date,coupon,redemption=0)=>({date,coupon_per_unit:m(coupon),redemption_per_unit:m(redemption)});
const issue={instrument:"bond:fixture",definition:{name:"Test",nominal:m(1000),nominal_on:loan.issued_on,maturity:"2027-07-01",lot_size:2,
  terms:{kind:"manual",payments:[flow("2027-02-01",50),flow("2027-03-01",50),flow("2027-07-01",0,1000)]}},
  withholding:{kind:"before_tax"},quotes:[{month:3,clean_per_unit:m(900),accrued_per_unit:m(10),buy_fee_per_lot:m(0),sale_cost_per_lot:m(20),buy_limit_lots:100,sell_limit_lots:1}]};
const held={...base,monthly_budget:m(0),holdings:[{instrument:issue.instrument,currency:"RUB",quantity:"3"}],issues:[issue]};
const result=await solve(held);
assert.equal(result.first_deficit,"2027-02-01");
assert.equal(cents(result.executable_sale),180000);
assert.equal(cents(result.market_value),273000);
assert.equal(cents(result.conditional_cash_at_target),-270000);
assert.equal(cents(result.initial.additional_initial_cash),790000);
assert.equal(cents(result.monthly.additional_monthly_cash),263334);
assert.equal(result.initial.verified,true);assert.equal(result.monthly.verified,true);
const absent=await solve({...held,issues:[{...issue,quotes:[]}]});
assert.equal(absent.market_value,null);assert.equal(cents(absent.executable_sale),0);
assert.equal(cents(absent.initial.additional_initial_cash),970000);
await solve({...base,target_month:11},422);
// Cash is sufficient at target but same-day redemption cannot fund the earlier debit.
const late={...issue,definition:{...issue.definition,maturity:"2027-02-01",terms:{kind:"manual",payments:[flow("2027-02-01",0,1000)]}},quotes:[]};
const timing=await solve({...held,target_month:1,loan:{...loan,principal:m(2000),months:2},issues:[late]});
assert.equal(timing.first_deficit,"2027-02-01");
assert.equal(cents(timing.conditional_payoff_gap),0);
assert.equal(cents(timing.initial.additional_initial_cash),100000);
console.log("BOND-05 target: exact initial/monthly funding, target liquidation, odd lots, reserve, no automatic reinvestment, same-day debit.");
