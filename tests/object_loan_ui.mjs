import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const html = `<!doctype html><html lang="ru"><meta charset="utf-8">
<body data-result="pending">
<section id="result"></section>
<section id="object-valuation" hidden>
<h2 id="valuation-title"></h2><p id="valuation-note"></p>
<form id="object-valuation-form">
<label>Дата<input name="valued_on" type="date" required></label>
<label>Сумма<input name="amount" required></label>
<label>Валюта<select name="currency"><option>RUB</option><option>USD</option></select></label>
<button type="submit">Сохранить</button>
</form>
<div id="object-valuation-history"></div>
</section>
<details id="loan-editor"><summary>Условия</summary>
<form id="object-form"><div id="object-fields" class="grid"></div></form></details>
<script type="module">
import { renderFields, readSettings, renderResult } from "/object-settings.js";
import { showAssetValuation } from "/object-assets.js";
import { renderCardPreview, formatMoney } from "/object-cards.js";
const check=(condition,message)=>{if(!condition)throw Error(message);};
const form=document.querySelector("#object-form"), fields=document.querySelector("#object-fields");
const editor=document.querySelector("#loan-editor");
const money=amount=>({amount,currency:"RUB"});
const read=object=>readSettings(object,Object.fromEntries(new FormData(form)));
const set=(name,value)=>{form.elements.namedItem(name).value=value;};
const event=(input,value)=>{
  input.value=value;
  input.dispatchEvent(new Event("input",{bubbles:true}));
};
try {
  const fresh={kind:"mortgage",settings:null};
  editor.open=true;
  renderFields(fields,fresh);
  check(!fields.querySelector(".loan-advanced").open,"Advanced fields start collapsed");
  check(!form.elements.principal.value,"No fabricated loan amount");
  check(form.elements.loan_origin.value==="original","Original contract is default");
  const help=name=>document.getElementById(form.elements[name].getAttribute("aria-describedby"))?.textContent??"";
  const accessibleName=name=>document.getElementById(form.elements[name].getAttribute("aria-labelledby"))?.textContent??"";
  check(help("loan_origin").includes("историю изменений"),"Original origin explained before input");
  check(help("principal").includes("выданная банком"),"Original principal described");
  check(accessibleName("principal")==="Первоначальная сумма кредита","Name separate from description");
  event(form.elements.loan_origin,"statement");
  form.elements.loan_origin.dispatchEvent(new Event("change",{bubbles:true}));
  check(form.elements.principal.parentElement.textContent.includes("Основной долг по выписке"),"Statement labels");
  check(accessibleName("principal")==="Основной долг по выписке","Statement accessible name");
  check(help("principal").includes("без ранее начисленных процентов"),"Principal excludes interest");
  check(help("loan_origin").includes("повторно не вносите"),"Historical events not duplicated");
  check(help("months").includes("Оставшийся срок"),"Remaining term described");
  check(help("first_payment").includes("после даты начала учёта"),"First payment described");
  check(!form.elements.principal.value&&!form.elements.months.value,"Mode switch does not fabricate inputs");
  event(form.elements.loan_origin,"original");
  form.elements.loan_origin.dispatchEvent(new Event("change",{bubbles:true}));
  check(form.elements.principal.parentElement.textContent.includes("Первоначальная сумма кредита"),"Original contract labels");
  set("principal","3000000");set("annual_percent","12");set("months","20");
  set("term_unit","years");set("balance_on","2026-01-01");set("first_payment","2026-02-01");
  const extra=fields.querySelector("#loan-prepayments");
  extra.querySelector("button").click();
  const inputs=extra.querySelector(".event-editor").querySelectorAll("input,select");
  event(inputs[0],"2026-06-01");event(inputs[1],"100000");event(inputs[2],"платёж");event(inputs[3],"recorded");
  extra.querySelector(":scope > div > button").click();
  const second=extra.querySelectorAll(".event-editor")[1].querySelectorAll("input,select");
  event(second[0],"2027-06-01");event(second[1],"20000");event(second[2],"срок");
  check(form.checkValidity(),"All required fields are filled");
  const settings=read(fresh);
  check(settings.terms.months===240,"Years converted to months");
  check(settings.loan_origin==="original","Original origin persisted");
  check(settings.terms.prepayments.length===2,"Extra payments saved");
  check(settings.terms.prepayments[0].status==="recorded","Recorded status");
  check(settings.terms.prepayments[1].status==="planned","Planned status");
  check(settings.terms.prepayments[0].mode==="reduce_payment","Extra payment mode");
  check(settings.terms.prepayments[0].amount.amount==="100000","Extra payment amount");
  settings.terms.rate_changes=[{effective_on:"2027-01-01",annual_percent:"10.5"}];
  settings.terms.calendar.day_changes=[{effective_on:"2028-01-01",day:15}];
  settings.terms.calendar.holidays=["2027-01-01"];
  settings.terms.day_count="actual_365_fixed";
  const saved={kind:"mortgage",settings};
  renderFields(fields,saved);
  const reopened=read(saved);
  check(JSON.stringify(reopened)===JSON.stringify(settings),"Saved dated terms round trip");
  extra.remove(); // The old detached element cannot change the active form.
  const currentExtra=fields.querySelector("#loan-prepayments");
  currentExtra.querySelector(".event-editor button").click();
  check(read(saved).terms.prepayments.length===1,"Extra payment removed");
  check(read(saved).terms.prepayments[0].status==="planned","Other event preserved");
  const monthly={kind:"loan",settings:{type:"loan",balance_on:"2026-01-01",terms:{
    principal:money("100000"),annual_percent:"12",first_payment:"2026-02-01",months:18,kind:"annuity"
  }}};
  renderFields(fields,monthly);
  check(fields.querySelector("#loan-prepayments").hidden,"Legacy model hides extra editor");
  check(JSON.stringify(read(monthly))===JSON.stringify(monthly.settings),"Legacy terms preserved");
  renderFields(fields,saved);
  editor.open=false;
  const result={type:"loan",calculation_model:"dated-loan-v4",as_of:"2026-01-01",
    outstanding_principal:money("3000000"),accrued_interest:money("0"),
    total:money("4000000"),interest:money("1000000"),prepayments:[],
    payments:[{date:"2099-01-01",scheduled_on:"2099-01-01",accrual_through:"2099-01-01",
      payment:money("100000"),principal:money("90000"),interest:money("10000"),remaining:money("2910000")}]};
  result.history={as_of:"2026-01-01",estimated_principal:money("3100000"),estimated_interest:money("0"),
    recorded_interest_savings:money("1000"),forecast_interest_savings:money("2000"),
    baseline_interest:money("1002000"),forecast_future_interest:money("1000000"),
    forecast_payoff_on:"2098-01-01",overdue_count:1,event_statuses:[],
    baseline_balances:[["2026-01-01",money("3100000")],["2099-01-01",money("0")]],
    forecast_balances:[["2026-01-01",money("3100000")],["2026-06-01",money("2999999.99")],
      ["2026-06-01",money("2999000.01")],["2098-01-01",money("0")]]};
  const overview=document.querySelector("#result");
  renderResult(overview,result,saved);
  check(overview.querySelector(".loan-curve")?.querySelectorAll("path").length===2,"Both balance curves drawn");
  const chart=overview.querySelector(".loan-chart");
  check(chart.querySelectorAll(".loan-chart-axis span").length===3,"Amount axis");
  check(chart.querySelector(".loan-chart-currency").textContent==="RUB","Currency displayed");
  check(chart.textContent.includes("01.01.2098")&&chart.textContent.includes("01.01.2099"),"Payoff dates compared");
  check(chart.textContent.includes("365 календ. дн. раньше"),"Calendar difference");
  const chartDate=chart.querySelector("#loan-chart-date");
  const chartValues=()=>[...chart.querySelectorAll(".loan-chart-values strong")].map(e=>e.textContent);
  const beforeChart=JSON.stringify(result);
  check(chartDate.min==="2026-01-01"&&chartDate.max==="2099-01-01","Date limits");
  event(chartDate,"2026-06-01");
  check(chartValues()[0]===formatMoney(money("3100000")),"Baseline exact amount");
  check(chartValues()[1]===formatMoney(money("2999000.01")),"Last settlement on same day wins");
  event(chartDate,"2098-07-01");
  check(chartValues()[1]===formatMoney(money("0")),"After payoff stays zero");
  event(chartDate,"");
  check(chartValues().every(v=>v==="Не определено"),"No date does not fabricate a balance");
  check(JSON.stringify(result)===beforeChart,"Date exploration does not modify model");
  check(overview.textContent.includes("внесённые взносы"),"History estimate labelled");
  check(overview.textContent.includes("Неподтверждённых взносов в прошлом: 1"),"Overdue plan warning");
  check(overview.querySelector(".loan-metrics"),"Loan summary rendered");
  check([...overview.querySelectorAll("details")].every(d=>!d.open),"Schedules collapsed");
  overview.querySelector('a[href="#loan-prepayments"]').click();
  check(editor.open,"Extra payment action opens settings");
  // A partial curve must never imply a zero balance or a payoff date.
  renderResult(overview,{...result,history:{...result.history,
    baseline_balances:[["2026-01-01",money("0.01")],["2026-01-02",money("0.01")]],
    forecast_balances:[["2026-01-01",money("0.01")],["2026-01-03",money("0")]],
    forecast_payoff_on:"2026-01-03"}},saved);
  const partialChart=overview.querySelector(".loan-chart");
  event(partialChart.querySelector("input"),"2026-01-03");
  check(partialChart.querySelector(".loan-chart-values strong").textContent==="Не определено","Unfinished series not extended");
  check(partialChart.querySelector(".loan-chart-legend strong").textContent==="Не определена","No invented payoff date");
  check(new Set([...partialChart.querySelectorAll(".loan-chart-axis span")].map(e=>e.textContent)).size===3,"Readable cent-scale ticks");
  // Saving the existing valuation form performs a read-only comparison afterwards.
  const valuationPath="/objects/loan-id/valuations", rows=[];
  const calls=[];
  const mockApi=async(path,body)=>{
    calls.push({path,body});
    if(path===valuationPath){
      if(body){rows.unshift(body);return body;}
      return rows;
    }
    if(path===valuationPath+"/2026-02-28/reconciliation")return {
      reported_principal:money("1001.01"),estimated_principal:money("1001.00"),
      difference:money("0.01"),matches:false,unconfirmed_count:1
    };
    throw Error("Unexpected API request: "+path);
  };
  const notices=[];
  await showAssetValuation({...saved,id:"loan-id"},mockApi,(message,error)=>notices.push({message,error}));
  const valuation=document.querySelector("#object-valuation-form");
  check(valuation.elements.currency.disabled,"Contract currency locked");
  check(valuation.elements.amount.parentElement.textContent.includes("Основной долг"),"Principal-only input");
  check(valuation.elements.valued_on.min==="2026-01-01","Original loan minimum is its issue date");
  valuation.elements.valued_on.value="2024-02-29";
  check(valuation.elements.valued_on.validity.rangeUnderflow,"Pre-issue statement is invalid in the browser");
  valuation.elements.valued_on.value="2026-02-28";
  valuation.elements.amount.value="1001,01";
  await valuation.onsubmit(new Event("submit",{cancelable:true}));
  check(calls.filter(c=>c.body).length===1,"One saved statement, no ledger mutation");
  check(calls.find(c=>c.body).body.value.currency==="RUB","Disabled currency still sent");
  const valuationHistory=document.querySelector("#object-valuation-history");
  check(valuationHistory.textContent.includes("Есть расхождение"),"Mismatch rendered");
  check(valuationHistory.textContent.includes("0,01 ₽"),"Exact difference displayed");
  check(valuationHistory.textContent.includes("Не учтены неподтверждённые досрочные платежи: 1"),"Pending payment warning");
  check(notices.some(n=>n.message==="Остаток сохранён."&&!n.error),"Save confirmed independently");
  await showAssetValuation({id:"loan-id",kind:"property"},mockApi,()=>{});
  check(!valuation.elements.currency.disabled,"Other asset currency still selectable");
  check(valuation.elements.amount.parentElement.textContent==="Сумма","Other asset label restored");
  // Stored-object cards show server values without converting money to JS Number.
  const card=document.createElement("div");document.body.append(card);
  const basePreview={as_of:"2026-12-01",portfolio_linked:false,valuation:null,initial:null,monthly_actuals:[],next_event:null};
  renderCardPreview(card,{kind:"loan",configured:false,preview:basePreview});
  check(card.textContent.includes("Не указана"),"Unknown debt must not become zero");
  check(!card.textContent.includes("0,00"),"No invented zero balance");
  const actual={date:"2026-11-30",value:money("1000000000000.01")};
  const contract={date:"2025-01-01",value:money("2000000")};
  const plan={date:"2026-11-29",direction:"out",value:money("130.01")};
  renderCardPreview(card,{kind:"mortgage",configured:true,preview:{...basePreview,valuation:actual,initial:contract,next_event:plan}});
  check(card.textContent.includes("Сохранённый остаток долга"),"Statement labelled");
  check(card.textContent.includes(formatMoney(actual.value)),"Exact saved balance");
  check(!card.textContent.includes(formatMoney(contract.value)),"Do not call original sum current debt");
  check(card.textContent.includes("Просроченный платёж"),"Past outstanding plan warning");
  check(card.textContent.includes(formatMoney(plan.value)),"Unmatched remainder displayed");
  renderCardPreview(card,{kind:"mortgage",configured:true,preview:{...basePreview,initial:contract}});
  check(card.textContent.includes("не текущий остаток"),"Initial contract value distinguished");
  renderCardPreview(card,{kind:"income",preview:{...basePreview,monthly_actuals:[{currency:"RUB",income:"1234.56",expense:"100",net:"1134.56"},{currency:"USD",income:"20.01",expense:"0",net:"20.01"}]}});
  check(card.querySelectorAll(".object-card-fact").length===2,"Currency totals not merged");
  check(card.textContent.includes("Доходы за месяц · факт"),"Actual-only monthly data");
  renderCardPreview(card,{kind:"portfolio",configured:true,preview:{...basePreview,portfolio_linked:true}},
    [{value:money("12.34"),valued_on:"2026-11-30",partial:true}]);
  check(card.textContent.includes("неполная оценка"),"Partial marks flagged");
  check(card.textContent.includes("без вычета маржи"),"Not mistaken for net portfolio value");
  renderCardPreview(card,{kind:"loan",archived:true,preview:basePreview});
  check(card.hidden&&!card.children.length,"Archived card has no active preview");
  const deposit={kind:"deposit",settings:{type:"deposit",terms:{principal:money("10000"),annual_percent:"36.5",
    start:"2026-11-26",maturity:"2026-12-06",payment:"monthly_payout",day_count:"actual_365_fixed"}}};
  editor.open=true;renderFields(fields,deposit);
  check(!fields.querySelector("details").open,"Deposit accrual rules collapsed");
  check(JSON.stringify(read(deposit))===JSON.stringify(deposit.settings),"Deposit conditions preserved");
  check(help("payment").includes("не увеличивается"),"Payout described");
  form.elements.payment.value="monthly_capitalization";
  form.elements.payment.dispatchEvent(new Event("change",{bubbles:true}));
  check(help("payment").includes("на них тоже"),"Compounding described");
  form.elements.payment.value="at_maturity";
  form.elements.payment.dispatchEvent(new Event("change",{bubbles:true}));
  check(help("payment").includes("в конце срока"),"Maturity payout described");
  form.elements.payment.value="monthly_payout";
  form.elements.payment.dispatchEvent(new Event("change",{bubbles:true}));
  check(JSON.stringify(read(deposit))===JSON.stringify(deposit.settings),"Explanation has no side effects on terms");
  renderResult(overview,{type:"deposit",as_of:"2026-12-01",current:{locked_value:money("10050"),interest_earned:money("50")},
    value:{interest_earned:money("100"),payouts:[["2026-12-06",money("100")],["2026-12-06",money("10000")]]},
    next_payout:["2026-12-06",money("10100")]},deposit);
  check(overview.textContent.includes("Обзор вклада"),"Deposit overview");
  check(overview.textContent.includes("не подтверждает фактический остаток"),"Forecast caveat");
  check(overview.textContent.includes(formatMoney(money("10100"))),"Same-day payout total");
  check([...overview.querySelectorAll("details")].every(d=>!d.open),"Deposit schedule collapsed");
  document.body.dataset.result="passed";
} catch(error) {
  document.body.dataset.result="failed";
  document.body.append(String(error.stack??error));
}
</script></body></html>`;

const assets = new Set([
  "/object-settings.js", "/loan-tools.js", "/object-assets.js", "/object-cards.js",
  "/object-loan-chart.js", "/calculator-ui.js", "/bond-ui-common.js", "/cabinet-date.js",
]);
const server = createServer(async (request, response) => {
  try {
    if (request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
    } else if (assets.has(request.url)) {
      const file = new URL("../crates/fire-web/static" + request.url, import.meta.url);
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      response.end(await readFile(file));
    } else {
      response.writeHead(404);
      response.end();
    }
  } catch {
    response.destroy();
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const profile = await mkdtemp(join(tmpdir(), "fire-loan-ui-"));
try {
  const { stdout } = await promisify(execFile)(process.env.CHROME_BIN || "google-chrome", [
    "--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + profile,
    "--window-size=375,800", "--virtual-time-budget=5000", "--dump-dom",
    "http://127.0.0.1:" + server.address().port + "/",
  ], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
  assert.match(stdout, /<body data-result="passed">/, stdout);
  console.log("Loan editor browser: basic terms, extra payment controls, saved dates/rates, legacy settings and overview passed.");
} finally {
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
