// Combined release gate: both engines on the same HTTP server, independent cent ledger.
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
async function calc(tool,input){
    const res=await fetch(origin+"/api/v1/tools/"+tool,{method:"POST",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(input),
        signal:AbortSignal.timeout(30000)});
    assert.equal(res.headers.get("cache-control"),"no-store");
    const result=await res.json();
    assert.equal(res.status,200,JSON.stringify(result).slice(0,400));
    return result;
}
const monthly={principal:money(6000000),loan_annual_percent:"6",loan_months:360,
    horizon_months:360,extra_budget:money(15000),portfolio_annual_percent:"0",
    mixed_share_bps:5000,opening_reserve:money(0),liquidation_haircut_bps:0,
    allow_forced_sale:false,changes:[]};
const dated={start:"2027-01-01",principal:monthly.principal,annual_percent:"6",
    loan_months:360,horizon_months:360,extra_budget:monthly.extra_budget,
    reserve:money(0),mixed_share_bps:5000,issues:[],budget_changes:[]};
const [a,b]=await Promise.all([calc("monthly-strategies",monthly),calc("ofz-strategies",dated)]);
assert.equal(cents(a.scheduled_payment),3597303n);
assert.equal(cents(b.scheduled_payment),3597303n);
assert.equal(cents(a.normal_budget),5097303n);
assert.equal(cents(b.normal_budget),5097303n);
const round=(n,d)=>(n+d/2n)/d;
const min=(a,b)=>a<b?a:b;
let checked=0;
for(const [k,[share,autoClose]] of [[10000n,false],[0n,false],[0n,true],[5000n,true]].entries()){
    const x=a.paths[k],y=b.paths[k];
    assert.equal(x.strategy,y.strategy);
    assert.equal(x.rows.length,360);
    assert.equal(y.rows.length,360);
    let debt=600000000n,cash=0n,closed=null;
    for(let i=0;i<360;i++){
        const interest=round(debt*6n,1200n);
        const obligation=debt+interest;
        const payment=i===359?obligation:min(obligation,3597303n);
        const free=5097303n-payment;
        debt=obligation-payment;
        const extra=min(debt,round(free*share,10000n));
        debt-=extra;
        cash+=free-extra;
        if(autoClose&&debt>0n&&cash>=debt){cash-=debt;debt=0n;}
        if(debt===0n&&closed===null)closed=i+1;
        const m=x.rows[i],d=y.rows[i];
        assert.equal(cents(m.debt),debt);
        assert.equal(cents(d.debt),debt);
        assert.equal(cents(m.portfolio),cash);
        assert.equal(cents(d.cash),cash);
        assert.equal(cents(d.market_value),0n);
        assert.equal(cents(m.net_worth),cash-debt);
        assert.equal(cents(d.net_worth),cash-debt);
        assert.equal(cents(m.budget),5097303n);
        assert.equal(cents(d.budget),5097303n);
        assert.equal(cents(m.shortfall),0n);
        assert.equal(cents(d.shortfall),0n);
        checked++;
    }
    assert.equal(x.closed_month,closed);
    assert.equal(y.closed_month,closed);
}
console.log("INTEGRATED-01 PASS "+checked+" exact monthly rows in both engines");

// A live loan, one explicit fixed-coupon issue, whole lots,
// repeated purchases, dated payout and reinvestment, then full redemption.
// Independent integer-cent oracle assumes no early closing in 24 months.
// This is a synthetic issue, not a quoted OFZ or a return prediction.
const quote=month=>({month,clean_per_unit:money(950),accrued_per_unit:money(10),
    buy_fee_per_lot:money(2),sale_cost_per_lot:money(3),buy_limit_lots:10000,sell_limit_lots:10000});
const coupons=[6,12,18,24];
const issue={id:"COURSE-FIXED",nominal:money(1000),lot_size:5,
    flows:coupons.map(m=>({date:new Date(Date.UTC(2027,m,1)).toISOString().slice(0,10),
        coupon_per_unit:money(50),redemption_per_unit:money(m===24?1000:0),withholding_per_unit:money(5)})),
    quotes:Array.from({length:23},(_,i)=>quote(i+1))};
const scenario={...dated,horizon_months:24,issues:[issue]};
const r=await calc("ofz-strategies",scenario);
for(const [k,share] of [10000n,0n,0n,5000n].entries()){
    let debt=600000000n,cash=0n,lots=0n;
    for(const row of r.paths[k].rows){
        const m=row.month;
        const interest=round(debt*6n,1200n);
        const scheduled=3597303n;
        debt+=interest-scheduled;
        const extra=round(1500000n*share,10000n);
        debt-=extra;
        cash+=1500000n-extra;
        if(coupons.includes(m)){
            cash+=lots*5n*4500n;
            if(m===24){cash+=lots*5n*100000n;lots=0n;}
        }
        if(m<24){
            const cost=480200n; // 5*(950+10) + 2, in cents
            const buy=cash/cost;
            lots+=buy;cash-=buy*cost;
        }
        assert.equal(cents(row.debt),debt);
        assert.equal(cents(row.cash),cash);
        assert.equal(BigInt(row.holdings[0]?.units??0),lots*5n);
        assert.equal(cents(row.payoff),0n);
        assert.equal(cents(row.market_value),lots*480000n);
        assert.equal(cents(row.net_worth),cash+lots*480000n-debt);
    }
    assert.equal(r.paths[k].rows.length,24);
    assert.equal(r.paths[k].closed_month,null);
}
console.log("INTEGRATED-02 PASS 96 dated mortgage/OFZ rows, exact independent coupon and lot ledger");
const page=await(await fetch(origin+"/tools")).text();
assert.match(page,/value="monthly-strategies"/);
assert.match(page,/value="ofz-strategies"/);
console.log("INTEGRATED-03 PASS both tools in same release");
