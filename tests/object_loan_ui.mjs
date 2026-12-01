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
<details id="loan-editor"><summary>Условия</summary>
<form id="object-form"><div id="object-fields" class="grid"></div></form></details>
<script type="module">
import { renderFields, readSettings, renderResult } from "/object-settings.js";
const check=(condition,message)=>{if(!condition)throw Error(message);};
const form=document.querySelector("form"), fields=document.querySelector("#object-fields");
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
  set("principal","3000000");set("annual_percent","12");set("months","20");
  set("term_unit","years");set("balance_on","2026-01-01");set("first_payment","2026-02-01");
  const extra=fields.querySelector("#loan-prepayments");
  extra.querySelector("button").click();
  const inputs=extra.querySelector(".event-editor").querySelectorAll("input,select");
  event(inputs[0],"2026-06-01");event(inputs[1],"100000");event(inputs[2],"платёж");
  check(form.checkValidity(),"All required fields are filled");
  const settings=read(fresh);
  check(settings.terms.months===240,"Years converted to months");
  check(settings.terms.prepayments.length===1,"Extra payment saved");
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
  check(read(saved).terms.prepayments.length===0,"Extra payment removed");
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
  const overview=document.querySelector("#result");
  renderResult(overview,result,saved);
  check(overview.querySelector(".loan-metrics"),"Loan summary rendered");
  check([...overview.querySelectorAll("details")].every(d=>!d.open),"Schedules collapsed");
  overview.querySelector('a[href="#loan-prepayments"]').click();
  check(editor.open,"Extra payment action opens settings");
  document.body.dataset.result="passed";
} catch(error) {
  document.body.dataset.result="failed";
  document.body.append(String(error.stack??error));
}
</script></body></html>`;

const assets = new Set(["/object-settings.js", "/loan-tools.js"]);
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
