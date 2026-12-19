import assert from "node:assert/strict";
import {verifyStaticCache} from "./static_cache.mjs";

const origin = process.env.FIRE_TEST_ORIGIN || "http://127.0.0.1:8080";
const money = amount => ({amount:String(amount), currency:"RUB"});

async function request(path, status, options = {}) {
    const response = await fetch(new URL(path, origin), {
        ...options,
        signal: AbortSignal.timeout(30_000),
    });
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get("cache-control"), "no-store", path);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
    return response;
}

for (const path of ["/health", "/ready"]) {
    assert.equal((await request(path, 200)).status, 200);
}
const build = await (await request("/api/v1/version", 200)).json();
assert.match(build.version, /^\d+\.\d+\.\d+$/);
assert.equal(build.label, "FIRE v" + build.version + " · " + (build.commit ? build.commit.slice(0,8) : "без SHA"));
if (process.env.FIRE_EXPECTED_COMMIT) assert.equal(build.commit, process.env.FIRE_EXPECTED_COMMIT);
for (const path of ["/", "/tools"]) {
    const response = await request(path, 200);
    assert.match(response.headers.get("content-type") || "", /text\/html/);
    const html = await response.text();
    assert.match(html, /FIRE/);
    const footer = html.match(/<footer class="build-info"[^>]*>([^<]+)<\/footer>/);
    assert.ok(footer, path);
    assert.equal(footer[1], build.label);
    assert.equal((html.match(/class="build-info"/g)||[]).length, 1, path);
    assert.match(html, /rel="icon" type="image\/svg\+xml" href="\/assets\/[a-f0-9]{64}\/favicon\.svg"/, path);
    const header = html.match(/<header class="topbar">[\s\S]*?<\/header>/)?.[0];
    assert.ok(header, path);
    assert.ok(!header.includes("/cabinet"), "Guest mode must not advertise unavailable routes");
    assert.deepEqual([...header.matchAll(/<a href="([^"]+)"/g)].map(m=>m[1]), ["/", "/tools"]);
    assert.equal((header.match(/aria-current="page"/g)||[]).length, 1);
}
for (const path of ["/styles.css", "/app.js", "/tools.js", "/loan-tools.js"]) {
    assert.ok((await (await request(path, 200)).text()).length > 100, path);
}

const icon = await request("/favicon.svg", 200);
assert.equal(icon.headers.get("content-type"), "image/svg+xml");
assert.match(await icon.text(), /<svg[\s>]/);
await verifyStaticCache(origin,false);
await import("./ofz_course_dated.mjs");

// Existing deterministic deposit fixture, exercised over the actual release HTTP API.
const input = {
    start:"2020-01-01", horizon:"2020-02-01",
    opening:money(150000), reserve:money(1000), allocation:money(100000),
    loan:{principal:money(300000), annual_percent:"10", months:36,
        first_payment:"2020-02-01"},
    deposit_maturity:"2020-02-01", deposit_annual_percent:"4",
    deposit_day_count:"actual_by_calendar_year",
};
async function compare(body, status) {
    return (await request("/api/v1/compare", status, {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify(body),
    })).json();
}
const result = await compare(input, 200);
assert.ok(result.calculation_version);
assert.deepEqual(result.variants.map(item => item.strategy),
    ["baseline", "reduce_term", "reduce_payment", "deposit"]);
const [baseline, term, payment, deposit] = result.variants;
assert.ok(term.loan_schedule.length < baseline.loan_schedule.length);
assert.equal(payment.loan_schedule.length, baseline.loan_schedule.length);
assert.equal(term.loan_schedule[0].payment.amount, baseline.loan_schedule[0].payment.amount);
assert.ok(Number(payment.loan_schedule[0].payment.amount) <
    Number(baseline.loan_schedule[0].payment.amount));
for (const variant of result.variants) {
    assert.equal(Number(variant.loan_schedule.at(-1).remaining.amount), 0);
}
assert.equal(deposit.deposit_interest.amount, "338.80");
assert.ok((await compare({...input, allocation:money(-1)}, 422)).error);
assert.match((await compare({...input, allocation:money(1200000)}, 422)).error, /свободные деньги/);
assert.match((await compare({...input, opening:money(400000), allocation:money(300001)}, 422)).error, /остаток кредита/);
assert.ok((await compare({...input, allocation:{amount:"100000", currency:"USD"}}, 422)).error);

const payoff = {
    principal:money(100000), annual_percent:"12", balance_on:"2024-02-20",
    payoff_on:"2024-02-29", day_count:"actual_by_calendar_year",
    payments:[{date:"2024-02-25", amount:money(1000)}],
};
async function settle(body, status) {
    return (await request("/api/v1/tools/loan-payoff", status, {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body),
    })).json();
}
const settlement = await settle(payoff, 200);
assert.equal(settlement.payments[0].paid_interest.amount, "163.93");
assert.equal(settlement.payments[0].paid_principal.amount, "836.07");
assert.equal(settlement.interest.amount, "130.05");
assert.equal(settlement.total.amount, "99293.98");
assert.ok((await settle({...payoff, payoff_on:"2024-02-24"}, 422)).error);

const scheduleInput = {
    principal:money(120000), annual_percent:"12", issued_on:"2023-12-30", first_payment:"2024-01-31",
    months:4, kind:"annuity", day_count:"actual_by_calendar_year", as_of:"2024-02-15",
};
async function schedule(body, status) {
    return (await request("/api/v1/tools/loan-schedule", status, {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body),
    })).json();
}
const scheduled = await schedule(scheduleInput, 200);
assert.deepEqual(scheduled.payments.map(row=>row.date), ["2024-01-31","2024-02-29","2024-03-31","2024-04-30"]);
assert.equal(scheduled.payments[0].payment.amount, "30758.79");
assert.equal(scheduled.payments.at(-1).remaining.amount, "0.00");
assert.equal(scheduled.outstanding_principal.amount, "90500.33");
assert.equal(scheduled.accrued_interest.amount, "445.08");
assert.ok((await schedule({...scheduleInput, payment_day:32}, 422)).error);
const shifted = await schedule({
    principal:money(36500), annual_percent:"10", issued_on:"2024-03-29", first_payment:"2024-03-31",
    months:2, kind:"equal_principal", day_count:"actual_365_fixed", as_of:"2024-04-02",
    calendar:{convention:"following", holidays:["2024-04-01","2024-04-02"], accrual_cutoff:"scheduled_date",
        day_changes:[{effective_on:"2024-04-05",day:25}]},
}, 200);
assert.deepEqual(shifted.payments.map(row=>[row.scheduled_on,row.date,row.accrual_through]), [
    ["2024-03-31","2024-04-03","2024-03-31"],
    ["2024-04-25","2024-04-25","2024-04-25"],
]);
assert.equal(Number(shifted.outstanding_principal.amount),36500);
assert.equal(Number(shifted.accrued_interest.amount),30);
const variable = await schedule({
    ...scheduleInput, rate_changes:[{effective_on:"2024-02-10",annual_percent:"18"},
        {effective_on:"2024-02-29",annual_percent:"6"}],
}, 200);
assert.deepEqual(variable.payments[0], scheduled.payments[0]);
assert.equal(variable.payments[1].interest.amount, "1127.55");
assert.equal(variable.payments[1].payment.amount, "30695.92");
assert.equal(variable.accrued_interest.amount, "534.10");
const prepaymentInput = {
    principal:money(36500), annual_percent:"10", issued_on:"2024-01-30", first_payment:"2024-02-29",
    months:4, kind:"equal_principal", day_count:"actual_365_fixed", as_of:"2024-02-09",
};
for (const [mode, length, principal] of [["reduce_term",3,"9125"],["reduce_payment",4,"6625"]]) {
    const recalculated = await schedule({
        ...prepaymentInput, prepayments:[{date:"2024-02-09",amount:money(10100),mode}],
    }, 200);
    assert.equal(recalculated.payments.length, length);
    assert.equal(Number(recalculated.payments[0].principal.amount), Number(principal));
    assert.equal(recalculated.payments[0].interest.amount, "145.21");
    assert.equal(Number(recalculated.prepayments[0].paid_principal.amount), 10000);
    assert.equal(Number(recalculated.prepayments[0].paid_interest.amount), 100);
    assert.equal(Number(recalculated.outstanding_principal.amount), 26500);
    assert.equal(Number(recalculated.accrued_interest.amount), 0);
}
assert.ok((await schedule({
    ...prepaymentInput, prepayments:[{date:"2024-01-01", amount:money(100), mode:"reduce_term"}],
}, 422)).error);
const sameDay = await schedule({
    ...prepaymentInput, as_of:"2024-02-29", prepayments:[
        {date:"2024-02-29", amount:money(30000), mode:"reduce_term"},
        {date:"2024-02-29", amount:money(500), mode:"reduce_payment"},
    ],
}, 200);
assert.equal(sameDay.payments.length, 1);
assert.equal(Number(sameDay.payments[0].interest.amount), 300);
assert.equal(Number(sameDay.prepayments[0].paid_principal.amount), 27375);
assert.equal(Number(sameDay.prepayments[0].paid_interest.amount), 0);
assert.equal(Number(sameDay.prepayments[0].excess.amount), 2625);
assert.equal(Number(sameDay.prepayments[1].excess.amount), 500);
assert.equal(Number(sameDay.outstanding_principal.amount), 0);
const overlap = await schedule({
    ...prepaymentInput, first_payment:"2024-03-31",
    calendar:{convention:"following",accrual_cutoff:"scheduled_date"},
    prepayments:[{date:"2024-03-31", amount:money(100), mode:"reduce_term"}],
}, 422);
assert.match(overlap.error, /между окончанием начисления и списанием/);
const payoffWithRates = await settle({
    ...payoff, rate_changes:[{effective_on:"2024-02-29",annual_percent:"0"}],
}, 200);
assert.equal(payoffWithRates.total.amount, "99261.47");
console.log("FIRE preview: pages, assets, health, loan strategies, schedule and payoff, leap-year deposit and invalid inputs passed.");

// A partial bond schedule remains useful as cash flow, but cannot report YTM.
const bondInput = {
    settlement:"2026-01-01", nominal:money(1000), quantity:2,
    clean_price_percent:"98", commission:money(10), accrued_coupon_per_unit:money(15),
    flows:[{date:"2027-01-01", coupon_per_unit:money(75), redemption_per_unit:money(400)}],
};
async function bond(body, status) {
    return (await request("/api/v1/tools/bond", status, {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify(body),
    })).json();
}
const partialBond = await bond(bondInput, 200);
assert.equal(Number(partialBond.purchase_cost.amount), 2000);
assert.equal(Number(partialBond.remaining_nominal.amount), 1200);
assert.equal(Number(partialBond.gross_profit.amount), -1050);
assert.equal(partialBond.annual_yield_percent, null);
assert.equal(partialBond.cash_events.length, 3);
const completeBond = await bond({
    ...bondInput, flows:[{...bondInput.flows[0], redemption_per_unit:money(1000)}],
}, 200);
assert.equal(Number(completeBond.remaining_nominal.amount), 0);
assert.equal(Number(completeBond.gross_profit.amount), 150);
assert.equal(Number(completeBond.annual_yield_percent), 7.5);
assert.ok((await bond({...bondInput, quantity:1000000, nominal:money(1000000000)}, 422)).error);

await import("./ofz_course_monthly.mjs");
