import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {verifyStaticCache} from "./static_cache.mjs";

const origin = process.env.FIRE_TEST_ORIGIN || "http://127.0.0.1:8080";
const root = origin + "/api/v1/cabinet";
const testLogin = "test-" + randomUUID().slice(0, 12);
const password = "test fixture password only";
const date = new Date().toISOString().slice(0, 10);

async function call(path, status, {body, cookie, requestOrigin = origin} = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        headers.Origin = requestOrigin;
    }
    const response = await fetch(root + path, {method: body === undefined ? "GET" : "POST", headers,
        body: body === undefined ? undefined : JSON.stringify(body)});
    const result = await response.json().catch(() => undefined);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return {result, cookie: response.headers.get("set-cookie")?.split(";")[0]};
}

await verifyStaticCache(origin,true);
await call("/accounts", 401);
await call("/register", 403, {body:{login:testLogin, password}, requestOrigin:"https://different.example"});
const registered = await call("/register", 201, {body:{login:testLogin, password}});
const login = await call("/login", 200, {body:{login:testLogin, password}});
const other = await call("/register", 201, {body:{login:testLogin + "-2", password}});
const c = login.cookie;
const add = (kind, label) => call("/accounts", 200, {cookie:c, body:{kind, label, currency:"RUB"}});
const cash = (await add("cash", "Денежный счёт")).result.id;
const equity = (await add("equity", "Начальный остаток")).result.id;
const book = {id:randomUUID(), happened_on:date, label:"Начальный остаток",
    entries:[{account_id:cash, amount:"500"}, {account_id:equity, amount:"-500"}]};
await call("/operations", 200, {cookie:c, body:book});
await call("/operations", 200, {cookie:c, body:book});
await call("/operations", 409, {cookie:c, body:{...book, label:"Изменённый повтор"}});
await call("/operations", 422, {cookie:c, body:{...book, id:randomUUID(), entries:[book.entries[0], {...book.entries[1], amount:"-490"}]}});
await call("/operations", 404, {cookie:other.cookie, body:book});

const expense = (await add("expense", "Расходы")).result.id;
const payment = {id:randomUUID(), happened_on:date, label:"Частичная оплата",
    entries:[{account_id:cash, amount:"-30"}, {account_id:expense, amount:"30"}]};
await call("/operations", 200, {cookie:c, body:payment});
const plan = await call("/plans", 200, {cookie:c, body:{account_id:cash, label:"К оплате", due_on:date, amount:"-100"}});
const planId = plan.result.ids[0];
await call("/plans/" + planId + "/match", 422, {cookie:c, body:{operation_id:payment.id, amount:"31"}});
await call("/plans/" + planId + "/match", 200, {cookie:c, body:{operation_id:payment.id, amount:"30"}});
await call("/plans/" + planId + "/match", 200, {cookie:c, body:{operation_id:payment.id, amount:"30"}});
await call("/plans/" + planId + "/match", 404, {cookie:other.cookie, body:{operation_id:payment.id, amount:"30"}});
const forecast = (await call("/calendar?as_of=" + date + "&through=" + date, 200, {cookie:c})).result.forecast;
assert.equal(Number(forecast.closing.RUB.amount), 400);
const accounts = (await call("/accounts", 200, {cookie:c})).result;
assert.equal(accounts.find(a => a.id === cash).balance, "470.00");
assert.equal((await call("/accounts", 200, {cookie:other.cookie})).result.length, 0);
const notices=(await call("/reminders",200,{cookie:c})).result;
assert.equal(notices[0].id,planId);
assert.equal(notices[0].remaining,"70.00");
const noticePath="/reminders/"+planId+"/upcoming";
await call(noticePath,404,{cookie:other.cookie,body:{}});
await call(noticePath,200,{cookie:c,body:{}});
await call(noticePath,200,{cookie:c,body:{}});
assert.deepEqual((await call("/reminders",200,{cookie:c})).result,[]);


const money = amount => ({amount:String(amount), currency:"RUB"});
const inputs = {start:"2020-01-01", horizon:"2020-02-01", opening:money(150000), reserve:money(1000),
    allocation:money(100000), loan:{principal:money(300000), annual_percent:"10", months:36,
        first_payment:"2020-02-01"}, deposit_maturity:"2020-02-01", deposit_annual_percent:"4",
    deposit_day_count:"actual_by_calendar_year"};
const saved = (await call("/comparisons", 200, {cookie:c, body:{label:"Сравнение", input:inputs}})).result;
const reloaded = (await call("/comparisons/" + saved.id, 200, {cookie:c})).result;
assert.deepEqual(saved.result, reloaded.result);
assert.equal(reloaded.input.deposit_day_count, "actual_by_calendar_year");
assert.equal(reloaded.result.variants.find(item => item.strategy === "deposit").deposit_interest.amount, "338.80");
await call("/comparisons/" + saved.id, 404, {cookie:other.cookie});
const data = (await call("/export", 200, {cookie:c})).result;
assert.equal(data.operations.length, 2);
assert.equal(data.plan_matches.length, 1);
assert.equal(data.comparisons.length, 1);
assert.equal((await call("/export", 200, {cookie:other.cookie})).result.operations.length, 0);

const usd = (await call("/accounts", 200, {cookie:c, body:{kind:"cash", label:"Доллары", currency:"USD"}})).result.id;
const fxMovement = {id:randomUUID(), happened_on:date, pay_from:cash, receive_to:usd, paid:"90", received:"1", fee:"2"};
await call("/fx/exchange", 200, {cookie:c, body:fxMovement});
await call("/fx/exchange", 200, {cookie:c, body:fxMovement});
await call("/fx/exchange", 409, {cookie:c, body:{...fxMovement, paid:"89"}});
const fxQuery = "/fx?currency=RUB&date=" + date;
const valuation = async () => (await call(fxQuery, 200, {cookie:c})).result;
let value = await valuation();
assert.equal(value.complete, false);
assert.equal(Number(value.valued_subtotal), 378);
const preferred = {base:"USD", quote:"RUB", starts_on:date, ends_on:date, rate:"93.50"};
const rangeRate = {...preferred, starts_on:"1900-01-01", ends_on:"2200-01-01", rate:"80"};
const personal = await call("/fx/manual", 200, {cookie:c, body:preferred});
await call("/fx/manual", 200, {cookie:c, body:rangeRate});
await call("/fx/manual/" + personal.result.id + "/reset", 404, {cookie:other.cookie, body:{}});
value = await valuation();
assert.equal(Number(value.total), 471.50);
assert.equal(value.balances.find(b => b.currency === "USD").provenance.id, personal.result.id);
await call("/fx/manual/" + personal.result.id + "/reset", 200, {cookie:c, body:{}});
assert.equal(Number((await valuation()).total), 458);
const fxHistory = (await call("/export", 200, {cookie:c})).result.exchange_operations;
assert.equal(fxHistory.length, 1);
assert.equal(fxHistory[0].paid_amount, "90.00");
assert.equal(fxHistory[0].fee, "2.00");
const fxPlan = (await call("/plans",200,{cookie:c,body:{account_id:cash,label:"Комиссия по кредиту",due_on:date,amount:"-5.00"}})).result.ids[0];
assert.ok((await call("/plans/"+fxPlan+"/candidates",200,{cookie:c})).result.candidates.every(x=>x.id!==fxMovement.id));
await call("/plans/"+fxPlan+"/match",422,{cookie:c,body:{operation_id:fxMovement.id,amount:"5.00"}});
assert.ok((await call("/plans/view?plan="+fxPlan,200,{cookie:c})).result.plans.some(p=>p.remaining==="5.00"));
if (process.env.FIRE_TEST_CBR_DATE) {
    const response = await call("/fx/cbr", 200, {cookie:c, body:{date:process.env.FIRE_TEST_CBR_DATE}});
    assert.equal(response.result.source, "cbr");
    assert.ok(response.result.currencies >= 3);
    const official = (await call("/fx?currency=BYN&date=" + date + "&allow_older=true", 200, {cookie:c})).result;
    assert.equal(official.complete, true);
    assert.ok(official.balances.find(b => b.currency === "USD").provenance.ids.length >= 2);
    console.log("Historical CBR XML fetched and cross-valuation verified.");
}

await add("income","Доход от работы");
await call("/goals", 200, {cookie:c, body:{label:"Заработок",currency:"RUB",starts_on:date,ends_on:date,target:"1000"}});
const bankImport={source:"test account export", currency:"RUB",
    csv:"id;date;label;from;to;amount\nrow1;"+date+";Работа;Доход от работы;Денежный счёт;130,50"};
const preview=await call("/import",200,{cookie:c,body:{...bankImport,commit:false}});
assert.equal(preview.result.count,1);
assert.equal(preview.result.new_count,1);
assert.equal(preview.result.existing_count,0);
assert.equal(preview.result.operations[0].status,"new");
assert.match(preview.result.preview_token,/^[a-f0-9]{64}$/);
assert.equal(Number((await call("/goals",200,{cookie:c})).result[0].earned),0);
const beforeImport=(await call("/export",200,{cookie:c})).result;
const token=preview.result.preview_token;
const confirmed={...bankImport,preview_token:token,commit:true};
await call("/import",422,{cookie:c,body:{...confirmed,csv:bankImport.csv.replace("130,50","131,50")}});
assert.deepEqual((await call("/export",200,{cookie:c})).result,beforeImport);
const applied=(await call("/import",200,{cookie:c,body:confirmed})).result;
assert.equal(applied.new_count,1);
assert.equal(applied.existing_count,0);
const repeated=(await call("/import",200,{cookie:c,body:confirmed})).result;
assert.equal(repeated.new_count,0);
assert.equal(repeated.existing_count,1);
assert.equal(repeated.operations[0].status,"existing");
assert.equal(repeated.preview_token,token);
const previewAgain=(await call("/import",200,{cookie:c,body:{...bankImport,commit:false}})).result;
assert.equal(previewAgain.preview_token,token);
assert.equal(previewAgain.existing_count,1);
// Mix a new row with a conflicting repeated source ID: all tentative writes must roll back.
const afterImport=(await call("/export",200,{cookie:c})).result;
const changed=bankImport.csv.replace("130,50","131,50").split("\n");
await call("/import",409,{cookie:c,body:{...bankImport,
    csv:[changed[0],"row2;"+date+";Новая;Доход от работы;Денежный счёт;12,34",changed[1]].join("\n"),commit:true}});
assert.deepEqual((await call("/export",200,{cookie:c})).result,afterImport);
// The original API remains compatible; stable source IDs still prevent double posting.
const legacy=(await call("/import",200,{cookie:c,body:{...bankImport,commit:true}})).result;
assert.equal(legacy.existing_count,1);
await call("/import",422,{cookie:c,body:{...bankImport,csv:bankImport.csv+"\n"+"x".repeat(48*1024),commit:false}});
assert.equal(Number((await call("/goals",200,{cookie:c})).result[0].earned),130.50);
assert.deepEqual((await call("/goals",200,{cookie:other.cookie})).result,[]);
const portfolioInput={as_of:date,
    trades:[{date,account:"Test broker",instrument:"TEST",kind:"buy",quantity:"2",price:money(80),fee:money(10)}],
    marks:[{date,instrument:"TEST",price:money(90)}]};
const portfolio={label:"Тестовый портфель", id:randomUUID(), input:portfolioInput};
await call("/portfolios",200,{cookie:c,body:portfolio});
await call("/portfolios",200,{cookie:c,body:portfolio});
const portfolioPath="/portfolios/"+portfolio.id;
const savedPortfolio=(await call(portfolioPath,200,{cookie:c})).result;
assert.equal(Number(savedPortfolio.result.positions[0].unrealized.amount),10);
await call(portfolioPath,404,{cookie:other.cookie});
const updatedPortfolio={...portfolio,label:"Обновлённый портфель",revision:1};
await call("/portfolios",200,{cookie:c,body:updatedPortfolio});
await call("/portfolios",200,{cookie:c,body:updatedPortfolio});
await call("/portfolios",409,{cookie:c,body:{...updatedPortfolio,label:"Устаревшая форма"}});
assert.equal((await call(portfolioPath,200,{cookie:c})).result.revision,2);
assert.equal((await call("/export",200,{cookie:c})).result.portfolios.length,1);
assert.equal((await call("/portfolios",200,{cookie:other.cookie})).result.length,0);
// FX cancellation negates all original legs (both cash balances, clearing, and fee).
const balances = async () => {
    const snapshot=(await call("/export",200,{cookie:c})).result;
    const amounts=Object.fromEntries(snapshot.accounts.map(a=>[a.id,0]));
    for(const entry of snapshot.entries) amounts[entry.account_id]+=Math.round(Number(entry.amount)*100);
    return amounts;
};
const beforeFxReversal = await balances();
const journal = async () => (await call("/operations",200,{cookie:c})).result;
const initialFx = (await journal()).find(o=>o.id===fxMovement.id);
assert.equal(initialFx.entries.length,5);
assert.equal(initialFx.can_reverse,true);
const fxReverse = "/operations/"+fxMovement.id+"/reverse";
await call(fxReverse,404,{cookie:other.cookie,body:{confirm:true}});
await call(fxReverse,422,{cookie:c,body:{confirm:false}});
const reversals = await Promise.all(Array.from({length:2},()=>call(fxReverse,200,{cookie:c,body:{confirm:true}})));
assert.equal(reversals[0].result.reversal_operation_id,reversals[1].result.reversal_operation_id);
const reversalId=reversals[0].result.reversal_operation_id;
const fxJournal=await journal();
assert.equal(fxJournal.find(o=>o.id===fxMovement.id).reversed,true);
const compensation=fxJournal.find(o=>o.id===reversalId);
assert.equal(compensation.is_compensation,true);
assert.equal(compensation.happened_on,initialFx.happened_on);
assert.equal(compensation.entries.length,5);
const afterFxReversal=await balances();
for(const e of initialFx.entries){
    assert.equal(Number(compensation.entries.find(item=>item.account_id===e.account_id).amount),-Number(e.amount));
    assert.equal(afterFxReversal[e.account_id],beforeFxReversal[e.account_id]-Math.round(Number(e.amount)*100));
}
assert.deepEqual((await call("/export",200,{cookie:c})).result.exchange_operations,fxHistory);
await call("/operations/"+reversalId+"/reverse",422,{cookie:c,body:{confirm:true}});
await call("/operations/"+payment.id+"/reverse",422,{cookie:c,body:{confirm:true}});
const feeFree={...fxMovement,id:randomUUID(),fee:"0"};
await call("/fx/exchange",200,{cookie:c,body:feeFree});
const feeFreeReversal=await call("/operations/"+feeFree.id+"/reverse",200,{cookie:c,body:{confirm:true}});
assert.equal((await journal()).find(o=>o.id===feeFreeReversal.result.reversal_operation_id).entries.length,4);
assert.deepEqual(await balances(),afterFxReversal);

const recovery = {login:testLogin, recovery_code:registered.result.recovery_code, password:password + " rotated"};
const recovered = await call("/recover", 200, {body:recovery});
assert.notEqual(recovered.result.recovery_code, registered.result.recovery_code);
await call("/recover", 401, {body:recovery});
await call("/accounts", 401, {cookie:c});
await call("/accounts", 401, {cookie:registered.cookie});
await call("/accounts", 200, {cookie:recovered.cookie});
await call("/logout", 204, {cookie:recovered.cookie, body:{}});
await call("/accounts", 401, {cookie:recovered.cookie});
console.log("Cabinet: authentication, cross-account isolation, ledger, reconciliation, saved comparison, export and recovery passed.");
