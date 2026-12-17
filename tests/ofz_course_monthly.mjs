// Independent course oracle for the conditional monthly model, over real HTTP.
import assert from "node:assert/strict";
const origin = process.env.FIRE_TEST_ORIGIN || "http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const money = amount => ({amount:String(amount),currency:"RUB"});
const cents = m => {
    assert.equal(m.currency,"RUB");
    const a = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(m.amount));
    assert.ok(a, JSON.stringify(m));
    return (a[1]?-1n:1n)*(BigInt(a[2])*100n+BigInt((a[3]||"").padEnd(2,"0")));
};
const base = {
    principal:money(6000000),loan_annual_percent:"6",loan_months:360,horizon_months:360,
    extra_budget:money(15000),portfolio_annual_percent:"12",mixed_share_bps:5000,
    opening_reserve:money(0),liquidation_haircut_bps:0,allow_forced_sale:false,changes:[],
};
async function calculate(input,status=200) {
    const response=await fetch(origin+"/api/v1/tools/monthly-strategies",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),
        signal:AbortSignal.timeout(30000),
    });
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data).slice(0,500));
    if(status!==200)assert.ok(data.error);
    return data;
}
const kinds=["prepay","invest","accumulate_and_close","mixed"];
function reconcile(input,result) {
    assert.deepEqual(result.paths.map(p=>p.strategy),kinds);
    for(const p of result.paths){
        let debt=cents(input.principal),portfolio=0n,reserve=cents(input.opening_reserve);
        for(const [index,x] of p.rows.entries()){
            assert.equal(x.month,index+1);
            const c=key=>cents(x[key]);
            assert.equal(c("budget")+c("reserve_draw")+c("sale_net"),
                c("scheduled_paid")+c("extra_payment")+c("portfolio_contribution")+c("payoff_from_portfolio"));
            assert.equal(portfolio+c("portfolio_return")+c("portfolio_contribution")-c("sale_gross"),c("portfolio"));
            assert.equal(reserve-c("reserve_draw"),c("reserve"));
            assert.equal(debt+c("loan_interest")-c("scheduled_paid")-c("extra_payment")-c("payoff_from_portfolio"),c("debt")+c("unpaid_interest"));
            assert.equal(c("net_worth"),c("portfolio")+c("reserve")-c("debt")-c("unpaid_interest"));
            assert.equal(c("liquidation_net_worth"),c("liquidation_value")+c("reserve")-c("debt")-c("unpaid_interest"));
            assert.ok(c("sale_gross")>=c("sale_net"));
            assert.ok(c("debt")>=0n&&c("portfolio")>=0n&&c("reserve")>=0n);
            if(debt===0n)assert.equal(c("loan_interest"),0n);
            debt=c("debt");portfolio=c("portfolio");reserve=c("reserve");
        }
        assert.equal(p.rows.length,p.first_shortfall??input.horizon_months);
    }
}
const r=await calculate(base);
reconcile(base,r);
assert.equal(cents(r.scheduled_payment),3597303n);
assert.deepEqual(r.paths.map(p=>p.closed_month),[179,360,147,159]);
// Separate integer-cent oracle: use the contractual fixed monthly payment,
// rational loan interest and an integer effective-return multiplier.
const scale=100000000000000n;
const multiplier=BigInt(Math.round(Math.pow(1.12,1/12)*Number(scale)));
const roundDiv=(n,d)=>(n+d/2n)/d;
function monthlyCentOracle(share,autoClose){
    let debt=600000000n,portfolio=0n;
    const payment=3597303n,budget=5097303n;
    return Array.from({length:360},(_,i)=>{
        portfolio=roundDiv(portfolio*multiplier,scale);
        const interest=roundDiv(debt*6n,1200n);
        const total=debt+interest;
        const due=i===359?total:total<payment?total:payment;
        debt=total-due;
        const free=budget-due;
        const planned=roundDiv(free*share,10000n);
        const extra=debt<planned?debt:planned;
        debt-=extra;
        portfolio+=free-extra;
        if(autoClose&&debt>0n&&portfolio>=debt){portfolio-=debt;debt=0n;}
        return [debt,portfolio];
    });
}
for(const [i,[share,autoClose]] of [[10000n,false],[0n,false],[0n,true],[5000n,true]].entries()){
    const expected=monthlyCentOracle(share,autoClose);
    for(const [j,row] of r.paths[i].rows.entries()){
        assert.equal(cents(row.debt),expected[j][0],"independent debt cents at month "+(j+1));
        assert.equal(cents(row.portfolio),expected[j][1],"independent portfolio cents at month "+(j+1));
    }
}
const oracle=[24576616.56,45780199.32,35136416.06,30603507.81];
// Course oracle retains full precision; engine rounds each monthly cash flow to cents.
for(let i=0;i<4;i++)assert.ok(Math.abs(Number(r.paths[i].rows.at(-1).portfolio.amount)-oracle[i])<100);
const five=r.paths[1].rows[59],early=r.paths[0].rows[59];
assert.ok(Math.abs(Number(five.net_worth.amount)-Number(early.net_worth.amount)-158568.61)<2);
for(const [rate,month] of [["4",194],["8",167]]){
    const input={...base,portfolio_annual_percent:rate};
    const out=await calculate(input);
    reconcile(input,out);
    assert.equal(out.paths[0].closed_month,179);
    assert.equal(out.paths[2].closed_month,month);
}
console.log("FIRE-13A PASS conditional four-strategy oracle and conservation");

// One-ruble boundary: no closing from a portfolio with insufficient net proceeds.
const small={...base,principal:money(800000),loan_annual_percent:"0",loan_months:2,
    horizon_months:2,extra_budget:money(399999),portfolio_annual_percent:"0"};
const insufficient=await calculate(small);
reconcile(small,insufficient);
assert.equal(insufficient.paths[2].closed_month,2);
assert.equal(cents(insufficient.paths[2].rows[0].payoff_from_portfolio),0n);
const exact={...small,extra_budget:money(400000)};
const exactResult=await calculate(exact);
reconcile(exact,exactResult);
assert.equal(exactResult.paths[2].closed_month,1);
assert.equal(cents(exactResult.paths[2].rows[0].payoff_from_portfolio),40000000n);
const haircut={...small,extra_budget:money(420000),liquidation_haircut_bps:500};
const hair=await calculate(haircut);
reconcile(haircut,hair);
assert.equal(cents(hair.paths[2].rows[0].liquidation_value),39900000n);
assert.equal(cents(hair.paths[2].rows[0].payoff_from_portfolio),0n);
console.log("FIRE-14A PASS conditional net liquidation boundary");

// 1,200 principal / 12 months; budget 200; reserve 25.
// Invest 100 in month 1. Month 2 loses all budget, pays 25 from reserve
// and 75 from a 100 gross position at 25% haircut. Month 3 has no
// reserve or portfolio and must stop; no invented future payments.
const stress={...base,principal:money(1200),loan_annual_percent:"0",loan_months:12,
    horizon_months:12,extra_budget:money(100),portfolio_annual_percent:"0",
    opening_reserve:money(25),allow_forced_sale:true,
    changes:[{month:2,budget:money(0),annual_percent:"0",haircut_bps:2500},
        {month:3,budget:money(0)}]};
const stressed=await calculate(stress);
reconcile(stress,stressed);
const invest=stressed.paths[1];
assert.equal(invest.first_reserve_draw,2);
assert.equal(invest.first_shortfall,3);
assert.equal(cents(invest.rows[1].sale_gross),10000n);
assert.equal(cents(invest.rows[1].sale_net),7500n);
assert.equal(cents(invest.rows[1].scheduled_paid),10000n);
assert.equal(cents(invest.rows[2].shortfall),10000n);
assert.equal(stressed.paths[0].first_shortfall,2);
const noSale=await calculate({...stress,allow_forced_sale:false});
assert.equal(noSale.paths[1].first_shortfall,2);
const negative={...base,portfolio_annual_percent:"-10",horizon_months:12,
    changes:[{month:2,annual_percent:"-20"},{month:3,budget:money("35973.03")}]};
const neg=await calculate(negative);
reconcile(negative,neg);
assert.ok(cents(neg.paths[1].rows[1].portfolio_return)<0n);
assert.equal(cents(neg.paths[1].rows[2].portfolio_contribution),0n);
console.log("FIRE-15A PASS budget, rate, haircut, reserve, shortfall and stop semantics");
for(const invalid of [
    {...base,loan_months:0},{...base,horizon_months:601},{...base,mixed_share_bps:10001},
    {...base,portfolio_annual_percent:"-100"},{...base,liquidation_haircut_bps:10001},
    {...base,opening_reserve:{amount:"0",currency:"USD"}},
    {...base,changes:[{month:1,budget:money(1)},{month:1,budget:money(2)}]},
    {...base,changes:[{month:361,budget:money(1)}]},
])await calculate(invalid,422);
const html=await (await fetch(origin+"/tools")).text();
assert.match(html,/value="monthly-strategies"/);
console.log("Monthly conditional strategies: API, validation and tool navigation passed.");
