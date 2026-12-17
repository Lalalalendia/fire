// Course fixtures: OFZ and mortgage v0.9, module 8.
// HTTP tests on a locally started release image or synthetic PostgreSQL cabinet.
// Never use a production account or a public origin.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin = process.env.FIRE_TEST_ORIGIN || "http://127.0.0.1:8080";
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname));
const money = amount => ({amount:String(amount), currency:"RUB"});
const day = (year, month, dayOfMonth) =>
    new Date(Date.UTC(year, month - 1, dayOfMonth)).toISOString().slice(0, 10);
const event = (date, direction, amount, label) => ({date, direction, amount:money(amount), label});
const flow = (date, coupon, principal = 0) => ({
    date, coupon_per_unit:money(coupon), redemption_per_unit:money(principal),
});
function cents(value) {
    assert.equal(value.currency, "RUB");
    const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value.amount));
    assert.ok(m, JSON.stringify(value));
    return (m[1] ? -1n : 1n) * (BigInt(m[2]) * 100n + BigInt((m[3] || "").padEnd(2, "0")));
}
function equalMoney(actual, expectedCents, label) {
    assert.equal(cents(actual), BigInt(expectedCents), label);
}
async function request(path, status, body, cookie) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        headers.Origin = origin;
    }
    const response = await fetch(new URL(path, origin), {
        method:body === undefined ? "GET" : "POST", headers,
        body:body === undefined ? undefined : JSON.stringify(body),
        signal:AbortSignal.timeout(30_000),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + " " + JSON.stringify(data).slice(0, 500));
    assert.equal(response.headers.get("cache-control"), "no-store", path);
    if (status >= 400) assert.ok(data.error, path);
    return {data, cookie:response.headers.get("set-cookie")?.split(";")[0]};
}
const post = (path, body, status = 200) => request(path, status, body).then(x => x.data);
const bond = (input, status = 200) => post("/api/v1/tools/bond", input, status);
const compare = (input, status = 200) => post("/api/v1/compare", input, status);
const ladder = input => post("/api/v1/tools/ladder", input).then(x => x.calendar);
const variant = (result, strategy) => {
    const item = result.variants.find(x => x.strategy === strategy);
    assert.ok(item, strategy);
    return item;
};
const baseBond = {
    settlement:"2027-01-01", nominal:money(1000), quantity:105,
    clean_price_percent:"95", commission:money(10), accrued_coupon_per_unit:money(0),
    flows:[flow("2027-07-01",50), flow("2028-01-01",50), flow("2028-07-01",50),
        flow("2029-01-01",50,1000)], projected_coupon:false,
};
const income = Array.from({length:24}, (_, i) =>
    event(day(2027, i + 2, 0), "in", "35973.03", "Course monthly budget"));
const comparisonInput = {
    start:"2027-01-01", horizon:"2029-01-01",
    opening:money(100000), reserve:money(0), allocation:money(99760),
    loan:{principal:money(6000000), annual_percent:"6", months:360,
        first_payment:"2027-02-01", kind:"annuity"},
    deposit_maturity:"2029-01-01", deposit_annual_percent:"0",
    cash_events:income, bond:baseBond,
};
const baseLadder = (opening, firstCoupon, reserve = 0) => ({
    start:"2027-01-01", horizon:"2027-12-31", opening:[money(opening)], reserves:[money(reserve)],
    bonds:[{settlement:"2027-01-01", nominal:money(1000), quantity:400,
        clean_price_percent:"100", commission:money(0), accrued_coupon_per_unit:money(0),
        flows:[flow(firstCoupon,30), flow("2027-06-29",30), flow("2027-09-29",30),
            flow("2027-12-30",30), flow("2028-01-01",0,1000)]}],
    cash_events:Array.from({length:12}, (_, i) =>
        event(day(2027,i+2,0), "out", 4000, "Course mandatory payment")),
});
const cases = [];
async function check(id, fn) {
    try {
        await fn();
        cases.push({id,status:"PASS"});
        console.log(id + " PASS");
    } catch (error) {
        cases.push({id,status:"FAIL"});
        console.error(id + " FAIL", error);
    }
}
if (process.argv.includes("--cabinet")) {
    await check("FIRE-16", async () => {
        const root = "/api/v1/cabinet";
        const login = "ofz-course-" + randomUUID().slice(0,12);
        const session = await request(root + "/register", 201,
            {login,password:"synthetic course fixture only"});
        assert.ok(session.cookie);
        const get = path => request(root + path,200,undefined,session.cookie).then(x => x.data);
        const before = await get("/export");
        const saved = (await request(root + "/comparisons",200,
            {label:"OFZ course module 8",input:comparisonInput},session.cookie)).data;
        const reloaded = await get("/comparisons/" + saved.id);
        assert.deepEqual(reloaded.result,saved.result);
        // POST returns id/result; GET returns the stored, normalized input.
        assert.equal(reloaded.input.start,comparisonInput.start);
        assert.equal(reloaded.input.horizon,comparisonInput.horizon);
        equalMoney(reloaded.input.allocation,9976000);
        assert.deepEqual(reloaded.input.bond,baseBond);
        assert.deepEqual(reloaded.input.cash_events,income);
        assert.deepEqual(await compare(reloaded.input),reloaded.result);
        assert.ok(reloaded.input.bond);
        equalMoney(variant(reloaded.result,"bond").forecast.closing.RUB,12624000,"saved result");
        const after = await get("/export");
        assert.ok(Array.isArray(before.operations));
        assert.deepEqual(after.operations,before.operations);
        assert.deepEqual(after.accounts,before.accounts);
        assert.deepEqual(after.plans,before.plans);
        assert.equal(after.comparisons.length,before.comparisons.length+1);
    });
} else {
    let compared;
    const comparison = () => compared ??= compare(comparisonInput);
    await check("FIRE-01", async () => {
        const rows = variant(await comparison(),"baseline").loan_schedule;
        assert.equal(rows.length,360);
        equalMoney(rows[0].payment,3597303,"annuity");
        equalMoney(rows[0].interest,3000000,"first interest");
        equalMoney(rows[0].remaining,599402697,"first debt");
        equalMoney(rows[1].remaining,598802407,"second debt");
        equalMoney(rows.at(-1).remaining,0,"final debt");
        assert.equal(rows.reduce((sum,row) => sum+cents(row.principal),0n),600000000n);
    });
    await check("FIRE-02", async () => {
        const r = await bond(baseBond);
        equalMoney(r.purchase_cost,9976000);
        equalMoney(r.coupon_total,2100000);
        equalMoney(r.redemption_total,10500000);
        equalMoney(r.remaining_nominal,0);
        equalMoney(r.gross_profit,2624000);
        assert.ok(Math.abs(Number(r.annual_yield_percent)-13.311239)<=0.000001);
        assert.equal(r.cash_events.length,6);
        assert.equal(r.cash_events[0].direction,"out");
        equalMoney(r.cash_events[0].amount,9976000);
    });
    await check("FIRE-03", async () => {
        const r = await bond({...baseBond,flows:baseBond.flows.slice(0,3)});
        equalMoney(r.coupon_total,1575000);
        equalMoney(r.remaining_nominal,10500000);
        equalMoney(r.redemption_total,0);
        equalMoney(r.gross_profit,-8401000);
        assert.equal(r.annual_yield_percent,null);
        await bond({...baseBond,flows:[flow("2027-07-01",50,1001)]},422);
    });
    await check("FIRE-04", async () => {
        const r = await bond({...baseBond,quantity:122,clean_price_percent:"78",
            accrued_coupon_per_unit:money(34),commission:money(0),
            projected_coupon:true,flows:Array.from({length:7},(_,i) =>
                flow(day(2027,7+6*i,1),"35.15",i===6?1000:0))});
        equalMoney(r.purchase_cost,9930800);
        equalMoney(r.accrued_coupon,414800);
        equalMoney(r.coupon_total,3001810);
        equalMoney(r.redemption_total,12200000);
        equalMoney(r.gross_profit,5271010);
        assert.equal(r.projected_coupon,true);
    });
    await check("FIRE-05", async () => {
        const r = await comparison();
        // Expected cents are from the independent monthly integer-cent oracle:
        // interest = round(principal * 6 / 1200), fixed payment, final payment capped.
        const fixtures = [
            ["baseline",3597303,584809417,10000000,-574809417],
            ["reduce_term",3597303,573564872,24000,-573540872],
            ["reduce_payment",3537492,575085981,1459464,-573626517],
            ["bond",3597303,584809417,12624000,-572185417],
        ];
        for (const [mode, payment, debt, cash, net] of fixtures) {
            const v = variant(r,mode);
            equalMoney(v.loan_schedule[0].payment,payment,mode);
            equalMoney(v.outstanding_debt,debt,mode);
            equalMoney(v.forecast.closing.RUB,cash,mode);
            equalMoney(v.net_worth,net,mode);
            equalMoney(v.accrued_loan_interest,0,mode);
            assert.deepEqual(v.forecast.first_shortfall,{});
            assert.equal(v.conditional,false);
        }
        assert.equal(cents(variant(r,"bond").net_worth)-
            cents(variant(r,"reduce_term").net_worth),1355455n);
        await compare({...comparisonInput,allocation:money(100000)},422);
    });
    await check("FIRE-06", async () => {
        const horizon = "2028-07-01";
        const error = await compare({...comparisonInput,horizon,
            cash_events:income.filter(x=>x.date<=horizon)},422);
        assert.match(error.error,/горизонт.*погашение облигаций/);
        const partial = {...baseBond,flows:baseBond.flows.slice(0,3)};
        await compare({...comparisonInput,bond:partial},422);
    });
    await check("FIRE-07", async () => {
        const r = await ladder(baseLadder(408000,"2027-03-30"));
        equalMoney(r.minimum.RUB,0);
        equalMoney(r.closing.RUB,800000);
        assert.deepEqual(r.first_shortfall,{});
        assert.ok(r.days.every(x=>x.date<="2027-12-31"));
    });
    await check("FIRE-08", async () => {
        const r = await ladder(baseLadder(408000,"2027-03-31"));
        equalMoney(r.minimum.RUB,-400000);
        equalMoney(r.closing.RUB,800000);
        assert.equal(r.first_shortfall.RUB,"2027-03-31");
        const d = r.days.find(x=>x.date==="2027-03-31");
        assert.deepEqual(d.events.map(x=>x.direction),["out","in"]);
        equalMoney(d.lowest,-400000);
        equalMoney(d.closing,800000);
        const sufficient = await ladder(baseLadder(412000,"2027-03-31"));
        assert.deepEqual(sufficient.first_shortfall,{});
    });
    await check("FIRE-09", async () => {
        const r = await ladder(baseLadder(408000,"2027-04-30"));
        equalMoney(r.minimum.RUB,-800000);
        equalMoney(r.closing.RUB,800000);
        assert.equal(r.first_shortfall.RUB,"2027-03-31");
        const sufficient = await ladder(baseLadder(416000,"2027-04-30"));
        equalMoney(sufficient.minimum.RUB,0);
        assert.deepEqual(sufficient.first_shortfall,{});
    });
    await check("FIRE-10", async () => {
        const r = await ladder(baseLadder(413000,"2027-03-30",5000));
        equalMoney(r.minimum.RUB,500000);
        assert.deepEqual(r.first_below_reserve,{});
        const below = await ladder(baseLadder("412999.99","2027-03-30",5000));
        equalMoney(below.minimum.RUB,499999);
        assert.deepEqual(below.first_shortfall,{});
        assert.equal(below.first_below_reserve.RUB,"2027-02-28");
    });
    const zero = {...comparisonInput,horizon:"2027-04-01",opening:money("1000.01"),
        allocation:money(0),loan:{...comparisonInput.loan,principal:money("1000.01"),
            annual_percent:"0",months:3},deposit_maturity:"2027-04-01",cash_events:[],bond:undefined};
    await check("FIRE-11", async () => {
        const rows = variant(await compare(zero),"baseline").loan_schedule;
        assert.deepEqual(rows.map(x=>cents(x.payment)),[33334n,33334n,33333n]);
        assert.ok(rows.every(x=>cents(x.interest)===0n));
        equalMoney(rows.at(-1).remaining,0);
    });
    await check("FIRE-12", async () => {
        const r = await compare({...comparisonInput,allocation:money(0),bond:undefined});
        const base = variant(r,"baseline");
        for (const mode of ["reduce_term","reduce_payment","deposit"]) {
            const v = variant(r,mode);
            assert.deepEqual(v.loan_schedule,base.loan_schedule);
            assert.equal(cents(v.net_worth),cents(base.net_worth));
            assert.equal(cents(v.forecast.closing.RUB),cents(base.forecast.closing.RUB));
        }
    });
    // Do not count unimplemented combined dynamic workflows as passing.
    for (const id of ["FIRE-13","FIRE-14","FIRE-15"]) {
        cases.push({id,status:"BLOCKED",reason:"Integrated recurring OFZ/loan strategy not exposed by guest compare"});
        console.log(id + " BLOCKED (not an executed acceptance case)");
    }
}
console.log("OFZ_COURSE_ACCEPTANCE " + JSON.stringify(cases));
assert.ok(cases.every(c => c.status !== "FAIL"), "Course acceptance failure");
