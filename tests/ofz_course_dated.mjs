// Independent cash and unit conservation checks for dated OFZ strategies.
import assert from "node:assert/strict";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const money=amount=>({amount:String(amount),currency:"RUB"});
const cents=m=>{
    assert.equal(m.currency,"RUB");
    const a=/^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(m.amount));
    assert.ok(a,JSON.stringify(m));
    return (a[1]?-1n:1n)*(BigInt(a[2])*100n+BigInt((a[3]||"").padEnd(2,"0")));
};
const quote=(month,clean,accrued=0,buyFee=0,saleCost=0,buy=10000,sell=10000)=>({
    month,clean_per_unit:money(clean),accrued_per_unit:money(accrued),
    buy_fee_per_lot:money(buyFee),sale_cost_per_lot:money(saleCost),
    buy_limit_lots:buy,sell_limit_lots:sell,
});
const flow=(date,coupon,redemption=0,tax=0)=>({
    date,coupon_per_unit:money(coupon),redemption_per_unit:money(redemption),
    withholding_per_unit:money(tax),
});
const base={start:"2027-01-01",principal:money(0),annual_percent:"0",
    loan_months:12,horizon_months:4,extra_budget:money(1000),reserve:money(0),
    mixed_share_bps:5000,issues:[],budget_changes:[]};
async function calculate(input,status=200){
    const r=await fetch(origin+"/api/v1/tools/ofz-strategies",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),
        signal:AbortSignal.timeout(30000)});
    const data=await r.json();
    assert.equal(r.status,status,JSON.stringify(data).slice(0,500));
    if(status!==200)assert.ok(data.error);
    return data;
}
function reconcile(input,out){
    assert.deepEqual(out.paths.map(p=>p.strategy),["prepay","invest","accumulate_and_close","mixed"]);
    for(const p of out.paths){
        let cash=0n,debt=cents(input.principal),reserve=cents(input.reserve);
        const units=new Map(input.issues.map(i=>[i.id,0]));
        for(const [index,row] of p.rows.entries()){
            const c=key=>cents(row[key]);
            assert.equal(row.month,index+1);
            let receipts=0n,buys=0n,sales=0n;
            // Forced sales precede same-day receipts, buys follow all receipts.
            for(const t of row.trades.filter(x=>x.sale)){
                const issue=input.issues.find(i=>i.id===t.issue);
                assert.equal(cents(t.cash_amount),cents(t.clean)+cents(t.accrued)-cents(t.expenses));
                sales+=cents(t.cash_amount);
                // Receipts' actual units are checked separately at precise fixtures.
                units.set(t.issue,units.get(t.issue)-t.lots*issue.lot_size);
            }
            for(const r of row.receipts){
                receipts+=cents(r.coupon)+cents(r.redemption)-cents(r.withholding);
                const issue=input.issues.find(i=>i.id===r.issue);
                if(r.date===issue.flows.at(-1).date)units.set(r.issue,0);
            }
            for(const t of row.trades.filter(x=>!x.sale)){
                const issue=input.issues.find(i=>i.id===t.issue);
                assert.equal(cents(t.cash_amount),cents(t.clean)+cents(t.accrued)+cents(t.expenses));
                buys+=cents(t.cash_amount);
                units.set(t.issue,units.get(t.issue)+t.lots*issue.lot_size);
            }
            assert.equal(cash+c("budget")+c("reserve_draw")+receipts+sales-buys-
                c("paid")-c("extra_payment")-c("coupon_prepayment")-c("payoff"),c("cash"));
            assert.equal(debt+c("interest")-c("paid")-c("extra_payment")-
                c("coupon_prepayment")-c("payoff"),c("debt")+c("unpaid_interest"));
            assert.equal(reserve-c("reserve_draw"),c("reserve"));
            for(const [id,n] of units)assert.equal(row.holdings.find(h=>h.issue===id)?.units??0,n);
            if(row.market_value!==null)assert.equal(c("net_worth"),c("market_value")+c("cash")+c("reserve")-c("debt")-c("unpaid_interest"));
            else assert.equal(row.net_worth,null);
            assert.ok(c("cash")>=0n&&c("debt")>=0n&&c("reserve")>=0n);
            cash=c("cash");debt=c("debt");reserve=c("reserve");
        }
        assert.equal(p.rows.length,p.first_shortfall??input.horizon_months);
    }
}
const issue={id:"synthetic-A",nominal:money(1000),lot_size:2,
    flows:[flow("2027-03-01",50,0,5),flow("2027-04-01",0,200),flow("2027-05-01",40,800,4)],
    quotes:[quote(1,450,10,5),quote(2,450,10,5),quote(3,340,0,5)]};
const withBonds={...base,issues:[issue]};
const r=await calculate(withBonds);
reconcile(withBonds,r);
for(const p of r.paths){
    assert.deepEqual(p.rows.map(x=>cents(x.cash)),[7500n,24000n,67000n,835800n]);
    assert.deepEqual(p.rows.map(x=>x.holdings[0]?.units??0),[2,4,8,0]);
    assert.equal(p.rows[1].receipts[0].units,2);
    assert.equal(p.rows[2].receipts[0].units,4);
    assert.equal(p.rows[3].receipts[0].units,8);
    assert.equal(cents(p.rows[0].trades[0].accrued),2000n);
    assert.equal(cents(p.rows[0].trades[0].expenses),500n);
    assert.equal(cents(p.rows[2].holdings[0].remaining_nominal),640000n);
}
console.log("OFZ-01 PASS lots, NKD, fees, withholding, amortization, reinvestment and maturity");
const ordinary={id:"synthetic-B",nominal:money(100),lot_size:1,
    flows:[flow("2028-01-01",0,100)],
    quotes:[quote(1,100),quote(2,125,0,0,"0.25",0,4)]};
const boundary={...base,principal:money(1200),extra_budget:money(450),horizon_months:2,issues:[ordinary]};
const insufficient=await calculate(boundary);
reconcile(boundary,insufficient);
const x=insufficient.paths[2].rows[1];
assert.equal(cents(x.debt),100000n);
assert.equal(cents(x.liquidation_available),99900n);
assert.equal(cents(x.payoff),0n);
assert.equal(x.trades.length,0);
const exact={...boundary,issues:[{...ordinary,quotes:[quote(1,100),quote(2,125,0,0,0,0,4)]}]};
const closed=await calculate(exact);
reconcile(exact,closed);
assert.equal(closed.paths[2].closed_month,2);
assert.equal(cents(closed.paths[2].rows[1].payoff),100000n);
assert.equal(closed.paths[2].rows[1].trades[0].lots,4);
assert.equal(cents(closed.paths[2].rows[1].cash),0n);
const limited={...exact,issues:[{...ordinary,quotes:[quote(1,100),quote(2,125,0,0,0,0,3)]}]};
const limit=await calculate(limited);
assert.equal(limit.paths[2].closed_month,null);
assert.equal(cents(limit.paths[2].rows[1].liquidation_available),87500n);
const missing={...boundary,issues:[{...ordinary,quotes:[quote(1,100)]}]};
const m=await calculate(missing);
reconcile(missing,m);
assert.equal(m.paths[2].rows[1].market_value,null);
assert.equal(cents(m.paths[2].rows[1].liquidation_available),50000n);
console.log("OFZ-02 PASS exact payoff boundary, missing mark and sale-volume limit");
const stressed={...base,principal:money(1200),extra_budget:money(100),
    horizon_months:3,reserve:money(25),allow_forced_sale:true,
    budget_changes:[{month:2,budget:money(0)},{month:3,budget:money(0)}],
    issues:[{...ordinary,quotes:[quote(1,100),quote(2,100,0,0,25,0,1)]}]};
const s=await calculate(stressed);
reconcile(stressed,s);
assert.equal(s.paths[0].first_shortfall,2);
assert.equal(s.paths[1].first_shortfall,3);
assert.equal(cents(s.paths[1].rows[1].reserve_draw),2500n);
assert.equal(cents(s.paths[1].rows[1].trades[0].cash_amount),7500n);
assert.equal(cents(s.paths[1].rows[2].shortfall),10000n);
const sameDay={...stressed,issues:[{...stressed.issues[0],
    flows:[flow("2027-03-01",100),flow("2028-01-01",0,100)]}]};
const sd=await calculate(sameDay);
reconcile(sameDay,sd);
assert.equal(sd.paths[1].first_shortfall,2);
assert.equal(cents(sd.paths[1].rows[1].shortfall),7500n);
assert.equal(sd.paths[1].rows[1].receipts.length,0);
assert.equal(sd.paths[1].rows[1].trades.length,0);
assert.equal(sd.paths[1].rows[1].market_value,null);
assert.equal(sd.paths[1].rows[1].net_worth,null);
console.log("OFZ-03 PASS income shock, reserve, forced sale, same-day ordering and stop");
const mixed={...base,principal:money(12000),extra_budget:money(300),
    mixed_share_bps:0,mixed_coupons_to_loan:true,horizon_months:2,
    issues:[{...ordinary,flows:[flow("2027-03-01",20,0,2),flow("2028-01-01",0,100)],
        quotes:[quote(1,100),quote(2,100)]}]};
const c=await calculate(mixed);
reconcile(mixed,c);
assert.equal(cents(c.paths[3].rows[1].coupon_prepayment),5400n);
assert.equal(cents(c.paths[1].rows[1].coupon_prepayment),0n);
console.log("OFZ-04 PASS mixed net coupon policy without double counting");
for(const invalid of [
    {...base,horizon_months:601},
    {...base,principal:{amount:"100",currency:"USD"}},
    {...withBonds,issues:[{...issue,flows:issue.flows.slice(0,2)}]},
    {...withBonds,issues:[{...issue,quotes:[issue.quotes[0],issue.quotes[0]]}]},
    {...withBonds,issues:[{...issue,quotes:[quote(4,1000)]}]},
    {...withBonds,issues:[issue,issue]},
])await calculate(invalid,422);
console.log("OFZ-05 PASS input validation");
