import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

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

const money = amount => ({amount:String(amount), currency:"RUB"});
const inputs = {start:"2026-12-01", horizon:"2027-01-31", opening:money(100000), reserve:money(1000),
    allocation:money(10000), loan:{principal:money(300000), annual_percent:"10", months:36,
        first_payment:"2026-12-31"}, deposit_maturity:"2027-02-01", deposit_annual_percent:"12"};
const saved = (await call("/comparisons", 200, {cookie:c, body:{label:"Сравнение", input:inputs}})).result;
const reloaded = (await call("/comparisons/" + saved.id, 200, {cookie:c})).result;
assert.deepEqual(saved.result, reloaded.result);
await call("/comparisons/" + saved.id, 404, {cookie:other.cookie});
const data = (await call("/export", 200, {cookie:c})).result;
assert.equal(data.operations.length, 2);
assert.equal(data.plan_matches.length, 1);
assert.equal(data.comparisons.length, 1);
assert.equal((await call("/export", 200, {cookie:other.cookie})).result.operations.length, 0);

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
