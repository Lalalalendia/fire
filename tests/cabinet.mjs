import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin = process.env.FIRE_TEST_ORIGIN || "http://127.0.0.1:8080";
const root = origin + "/api/v1/cabinet";
const testLogin = "test-" + randomUUID().slice(0, 12);
const password = "test fixture password only";
const date = new Date().toISOString().slice(0, 10);

async function call(path, status, {body, cookie, requestOrigin = origin, method = body === undefined ? "GET" : "POST"} = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        headers.Origin = requestOrigin;
    }
    const response = await fetch(root + path, {method, headers,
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
const notices=(await call("/reminders",200,{cookie:c})).result;
assert.equal(notices[0].id,planId);
assert.equal(notices[0].remaining,"70.00");
const noticePath="/reminders/"+planId+"/upcoming";
await call(noticePath,404,{cookie:other.cookie,body:{}});
await call(noticePath,200,{cookie:c,body:{}});
await call(noticePath,200,{cookie:c,body:{}});
assert.deepEqual((await call("/reminders",200,{cookie:c})).result,[]);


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
assert.equal(Number((await call("/goals",200,{cookie:c})).result[0].earned),0);
await call("/import",200,{cookie:c,body:{...bankImport,commit:true}});
await call("/import",200,{cookie:c,body:{...bankImport,commit:true}});
await call("/import",409,{cookie:c,body:{...bankImport,csv:bankImport.csv.replace("130,50","131,50"),commit:true}});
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

const asset = (await add("asset", "Брокерские активы")).result.id;
const brokerageBook = {id:randomUUID(), happened_on:date, label:"Покупка бумаг с комиссией",
    entries:[{account_id:cash, amount:"-170"}, {account_id:asset, amount:"170"}]};
const unmatchedBook = {...brokerageBook, id:randomUUID(), label:"Покупка без комиссии",
    entries:[{account_id:cash, amount:"-160"}, {account_id:asset, amount:"160"}]};
await call("/operations",200,{cookie:c,body:brokerageBook});
await call("/operations",200,{cookie:c,body:unmatchedBook});
const yesterdayBook = {...brokerageBook, id:randomUUID(), happened_on:new Date(Date.now()-86400000).toISOString().slice(0,10)};
await call("/operations",200,{cookie:c,body:yesterdayBook});
const foreignAsset = (await call("/accounts",200,{cookie:c,body:{kind:"asset",label:"Активы USD",currency:"USD"}})).result.id;
const foreignBook = {...brokerageBook, id:randomUUID(),
    entries:[{account_id:usd,amount:"-170"},{account_id:foreignAsset,amount:"170"}]};
await call("/operations",200,{cookie:c,body:foreignBook});

const secondPortfolio = {...portfolio, id:randomUUID()};
await call("/portfolios",200,{cookie:c,body:secondPortfolio});
const reconciliation = portfolioPath + "/ledger";
const candidatePath = reconciliation + "/0";
const competingPath = "/portfolios/" + secondPortfolio.id + "/ledger/0";
await call(reconciliation,404,{cookie:other.cookie});
const expectedCash = (await call(reconciliation,200,{cookie:c})).result;
assert.equal(Number(expectedCash.trades[0].cash_change.amount),-170);
assert.equal(expectedCash.trades[0].linked,null);
assert.deepEqual((await call(candidatePath+"?revision=2",200,{cookie:c})).result.map(entry=>entry.operation_id),[brokerageBook.id]);
await call(candidatePath+"?revision=1",409,{cookie:c});
const link = {revision:2, operation_id:brokerageBook.id, cash_account_id:cash};
await call(candidatePath,404,{cookie:c,body:{...link,operation_id:unmatchedBook.id}});
await call(candidatePath,404,{cookie:c,body:{...link,operation_id:yesterdayBook.id}});
await call(candidatePath,404,{cookie:c,body:{...link,operation_id:foreignBook.id,cash_account_id:usd}});
await call(candidatePath,404,{cookie:c,body:{...link,cash_account_id:asset}});
await call(candidatePath,403,{cookie:c,body:link,requestOrigin:"https://different.example"});
const simultaneousReplay=await Promise.all([
    call(candidatePath,200,{cookie:c,body:link}),
    call(candidatePath,200,{cookie:c,body:link}),
]);
const linked = simultaneousReplay[0].result;
assert.equal(linked.link_id,simultaneousReplay[1].result.link_id);
assert.equal(linked.operation_label,brokerageBook.label);
assert.deepEqual((await call(competingPath+"?revision=1",200,{cookie:c})).result,[]);
await call(competingPath,409,{cookie:c,body:{...link,revision:1}});
const correctedInput={...portfolioInput,trades:[{...portfolioInput.trades[0],fee:money(9)}]};
await call("/portfolios",422,{cookie:c,body:{...portfolio,input:correctedInput,revision:2}});
const adjustedMarks={...portfolioInput,marks:[{...portfolioInput.marks[0],price:money(91)}]};
await call("/portfolios",200,{cookie:c,body:{...portfolio,input:adjustedMarks,revision:2}});
assert.equal((await call(reconciliation,200,{cookie:c})).result.trades[0].linked.link_id,linked.link_id);

const unlink = {revision:3,link_id:linked.link_id};
await call(candidatePath,204,{cookie:c,body:unlink,method:"DELETE"});
const relinked=(await call(candidatePath,200,{cookie:c,body:{...link,revision:3}})).result;
assert.notEqual(relinked.link_id,linked.link_id);
await call(candidatePath,204,{cookie:c,body:unlink,method:"DELETE"});
const afterReconciliation=(await call("/export",200,{cookie:c})).result;
assert.deepEqual(afterReconciliation.portfolio_ledger_links.map(entry=>entry.link_id),[relinked.link_id]);
assert.equal(afterReconciliation.operations.filter(entry=>entry.id===brokerageBook.id).length,1);
assert.deepEqual((await call("/export",200,{cookie:other.cookie})).result.portfolio_ledger_links,[]);

const recovery = {login:testLogin, recovery_code:registered.result.recovery_code, password:password + " rotated"};
const recovered = await call("/recover", 200, {body:recovery});
assert.notEqual(recovered.result.recovery_code, registered.result.recovery_code);
await call("/recover", 401, {body:recovery});
await call("/accounts", 401, {cookie:c});
await call("/accounts", 401, {cookie:registered.cookie});
await call("/accounts", 200, {cookie:recovered.cookie});
await call("/logout", 204, {cookie:recovered.cookie, body:{}});
await call("/accounts", 401, {cookie:recovered.cookie});
console.log("Cabinet: authentication, cross-account isolation, ledger, reconciliation, saved comparison, portfolio reconciliation, export and recovery passed.");
