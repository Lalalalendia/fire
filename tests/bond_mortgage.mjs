import assert from "node:assert/strict";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const m=amount=>({amount:String(amount),currency:"RUB"});
const cents=money=>Math.round(Number(money.amount)*100);
async function post(path,input,status=200){
  const r=await fetch(origin+"/api/v1/tools/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal:AbortSignal.timeout(30000)});
  const data=await r.json();assert.equal(r.status,status,JSON.stringify(data).slice(0,1000));return data;
}
const loan={principal:m(10000),annual_percent:"0",issued_on:"2027-01-01",first_payment:"2027-02-01",
  payment_day:1,months:4,day_count:"actual_365_fixed",kind:"annuity"};
const definition={name:"Частный выпуск",nominal:m(1000),nominal_on:loan.issued_on,maturity:"2027-04-01",lot_size:2,
  terms:{kind:"manual",payments:[{date:"2027-02-01",coupon_per_unit:m(50),redemption_per_unit:m(0)},
    {date:"2027-03-01",coupon_per_unit:m(50),redemption_per_unit:m(250)},
    {date:"2027-04-01",coupon_per_unit:m(50),redemption_per_unit:m(750)}]}};
const issue={instrument:"bond:fixture",definition,quotes:[],withholding:{kind:"before_tax"}};
const base={loan,horizon_months:4,extra_budget:m(0),opening_cash:m(1000),reserve:m(0),mixed_share_bps:5000,
  holdings:[{instrument:issue.instrument,currency:"RUB",quantity:"1"},{instrument:issue.instrument,currency:"RUB",quantity:"2"}],issues:[issue]};
const result=await post("bond-mortgage",base);
assert.equal(result.calculation_version,"bond-mortgage-dated-v1");
assert.deepEqual(result.paths.map(p=>p.strategy),["prepay","invest","accumulate_and_close","mixed"]);
const invest=result.paths[1];
assert.equal(cents(invest.rows[0].due),250000);
assert.equal(cents(invest.rows[0].cash),115000);
assert.equal(invest.rows[0].holdings[0].units,3);
assert.equal(invest.rows[0].market_value,null);
assert.equal(invest.rows[0].net_worth,null);
assert.equal(cents(invest.rows[1].receipts[0].redemption),75000);
assert.equal(cents(invest.rows[1].holdings[0].remaining_nominal),225000);
assert.equal(cents(invest.rows[2].receipts[0].redemption),225000);
assert.equal(invest.rows[2].holdings.length,0);
assert.equal(cents(invest.rows[3].cash),445000);
assert.equal(cents(invest.rows[3].debt),0);
// Same-day coupon cannot prevent an earlier mandatory payment shortfall.
const short=await post("bond-mortgage",{...base,opening_cash:m(0),budget_changes:[{month:1,budget:m(2400)}]});
assert.equal(short.paths[1].first_shortfall,1);
assert.equal(cents(short.paths[1].rows[0].shortfall),10000);
// No bonds or discretionary cash: dated payments must agree with the loan API.
const variable={...loan,principal:m(123456),annual_percent:"13",issued_on:"2028-01-31",first_payment:"2028-02-29",payment_day:31,
  months:6,rate_changes:[{effective_on:"2028-04-10",annual_percent:"9"}],day_count:"actual_by_calendar_year"};
const expected=await post("loan-schedule",variable);
const pure=await post("bond-mortgage",{...base,loan:variable,horizon_months:6,opening_cash:m(0),holdings:[],issues:[],
  budget_changes:expected.payments.map((p,i)=>({month:i+1,budget:p.payment}))});
for(const p of pure.paths){
  assert.equal(p.rows.length,6);
  for(const [i,row] of p.rows.entries()){
    const ref=expected.payments[i];
    assert.equal(row.date,ref.date);
    assert.equal(cents(row.due),cents(ref.payment));
    assert.equal(cents(row.interest),cents(ref.interest));
    assert.equal(cents(row.debt),cents(ref.remaining));
  }
}
await post("bond-mortgage",{...base,holdings:[{...base.holdings[0],quantity:"1.5"}]},422);
await post("bond-mortgage",{...base,issues:[{...issue,definition:{...definition,terms:{kind:"manual",payments:[]}}}]},422);
await post("bond-mortgage",{...base,issues:[{...issue,withholding:{kind:"explicit",per_payment:{}}}]},422);
console.log("BOND-04 dated mortgage: opening cash/odd lots, receipts, same-day shortfall, independent dated loan, explicit missing data.");

// Existing odd holdings are valued per security; only full lots may be sold.
const quote={month:1,clean_per_unit:m(900),accrued_per_unit:m(0),buy_fee_per_lot:m(0),sale_cost_per_lot:m(0),buy_limit_lots:0,sell_limit_lots:1};
const quoted=await post("bond-mortgage",{...base,issues:[{...issue,quotes:[quote]}]});
assert.equal(cents(quoted.paths[1].rows[0].market_value),270000);
assert.equal(cents(quoted.paths[1].rows[0].liquidation_available),295000);
const taxes=await post("bond-mortgage",{...base,issues:[{...issue,withholding:{kind:"explicit",per_payment:{"2027-02-01":m(5),"2027-03-01":m(5),"2027-04-01":m(5)}}}]});
assert.equal(cents(taxes.paths[1].rows[0].cash),113500);
assert.equal(cents(taxes.paths[1].rows[3].cash),440500);

// Continue a dated contract between installments without recasting its original payment.
const history={...variable,as_of:"2028-04-15",
  prepayments:[{date:"2028-03-15",amount:m(5000),mode:"reduce_payment"}]};
const schedule=await post("loan-schedule",history);
const future=schedule.payments.filter(p=>p.date>history.as_of);
const resumed=await post("bond-mortgage",{...base,loan:history,horizon_months:future.length,opening_cash:m(0),holdings:[],issues:[],
  budget_changes:future.map((p,i)=>({month:i+1,budget:p.payment}))});
assert.equal(cents(resumed.opening_principal),cents(schedule.outstanding_principal));
assert.equal(cents(resumed.opening_accrued_interest),cents(schedule.accrued_interest));
for(const p of resumed.paths){
  assert.equal(p.rows.length,future.length);
  for(const [i,row] of p.rows.entries()){
    assert.equal(row.date,future[i].date);
    assert.equal(cents(row.due),cents(future[i].payment));
    assert.equal(cents(row.interest),cents(future[i].interest));
    assert.equal(cents(row.debt),cents(future[i].remaining));
  }
}
await post("bond-mortgage",{...base,loan:{...history,prepayments:[{date:"2028-05-01",amount:m(500),mode:"reduce_term"}]},holdings:[],issues:[]},422);
console.log("BOND-04 historical loan replay: exact continuation after recorded prepayment, rate change and mid-period start.");
