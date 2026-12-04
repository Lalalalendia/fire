import {createMovementContext} from "./ledger-movement.js";
import {createSessionActivity} from "./session-controls.js";

const root = "/api/v1/cabinet";
const access = document.querySelector("#access");
const workspace = document.querySelector("#workspace");
const status = document.querySelector("#cabinet-status");
const operation = document.querySelector("#operation-form");
const credit = operation.elements.credit;
const debit = operation.elements.debit;
const planForm = document.querySelector("#plan-form");
const calendarForm = document.querySelector("#calendar-form");
const valuationForm = document.querySelector("#valuation-form");
const rateForm = document.querySelector("#rate-form");
const exchangeForm = document.querySelector("#exchange-form");
let pendingExchange;
const goalForm = document.querySelector("#goal-form");
const importForm = document.querySelector("#import-form");
const applyImport = document.querySelector("#apply-import");
let previewed;
let pendingOperation;
let openedPlan;

const names = {cash:"Деньги", asset:"Актив", debt:"Долг", income:"Доходы", expense:"Расходы", equity:"Начальные остатки"};
const date = new Intl.DateTimeFormat("sv", {dateStyle:"short", timeZone:"UTC"});
const row = columns => {
  const element = document.createElement("tr");
  for (const column of columns) {
    const cell = document.createElement("td");
    if (column instanceof HTMLElement) cell.append(column);
    else cell.textContent = column;
    element.append(cell);
  }
  return element;
};

function report(message = "", error = false) {
  status.textContent = message;
  status.toggleAttribute("data-error", error);
}

async function api(path, body) {
  const options = body === undefined ? undefined : {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body),
  };
  const response = await fetch(root + path, options);
  if (response.status === 401) {
    const error = new Error("Проверьте данные для входа.");
    error.unauthorized = true;
    throw error;
  }
  if (response.status === 204) return;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? "Не удалось выполнить операцию.");
  return data;
}

function hideCode() {
  document.querySelector("#recovery-code").value = "";
  document.querySelector("#recovery-result").hidden = true;
}
function showCode(code) {
  document.querySelector("#recovery-code").value = code;
  document.querySelector("#recovery-result").hidden = false;
}

function choices(select, accounts) {
  const previous = select.value;
  select.replaceChildren(new Option("Выбрать счёт", ""), ...accounts.map(a =>
    new Option(a.label + " · " + a.currency, a.id)));
  if (accounts.some(a => a.id === previous)) select.value = previous;
}

const movementContext=createMovementContext({form:operation,workspace,access,status,choices,report});
const activity=createSessionActivity(()=>{refresh().catch(error=>report(error.message,true));});

async function refresh() {
  try {
    const [accounts, operations, comparisons, plans, goals, portfolios, reminders] = await Promise.all([
      api("/accounts"), api("/operations"), api("/comparisons"), api("/plans"), api("/goals"), api("/portfolios"), api("/reminders"),
    ]);
    access.hidden = true;
    workspace.hidden = false;
    activity.activate();
    document.querySelector("#account-rows").replaceChildren(...accounts.map(a => row([
      a.label, names[a.kind], a.currency, a.balance,
    ])));
    choices(credit, accounts);
    choices(debit, accounts);
    const cashAccounts = accounts.filter(account => account.kind === "cash");
    choices(planForm.elements.account_id, cashAccounts);
    choices(exchangeForm.elements.pay_from, cashAccounts);
    choices(exchangeForm.elements.receive_to, cashAccounts);
    renderPlans(plans, operations);
    followUps(plans);
    showReminders(reminders);
    document.querySelector("#goal-rows").replaceChildren(...goals.map(goal=>row([
      goal.label, goal.starts_on+" — "+goal.ends_on, goal.earned+" "+goal.currency, goal.target+" "+goal.currency,
    ])));
    await Promise.all([showCalendar(Object.fromEntries(new FormData(calendarForm))), showValuation()]);
    document.querySelector("#operation-rows").replaceChildren(...operations.map(o => row([
      o.happened_on, o.label, o.entries.map(e => e.label + " " + e.amount + " " + e.currency).join(" · "),
    ])));
    document.querySelector("#portfolio-rows").replaceChildren(...portfolios.map(portfolio=>{
      const link=document.createElement("a");
      link.href="/tools?portfolio="+encodeURIComponent(portfolio.id);
      link.textContent="Открыть портфель";
      return row([portfolio.label,portfolio.updated_at.slice(0,10),link]);
    }));
    document.querySelector("#comparison-rows").replaceChildren(...comparisons.map(c => {
      const link = document.createElement("a");
      link.textContent = "Открыть сравнение";
      link.href = "/?saved=" + encodeURIComponent(c.id);
      return row([c.label, c.calculation_version, link]);
    }));
    const anchor = location.hash.slice(1);
    if (anchor.startsWith("plan-") && anchor !== openedPlan) {
      const target = document.getElementById(anchor) ?? document.getElementById("plan-heading");
      target.tabIndex = -1;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"start"});
      openedPlan = anchor;
    }
    movementContext.apply(accounts);
  } catch (error) {
    if (!error.unauthorized) throw error;
    activity.stop();
    workspace.hidden = true;
    access.hidden = false;
    pendingOperation = undefined;
    pendingExchange = undefined;
    movementContext.clear();
    operation.elements.happened_on.value = date.format(new Date());
    clearImport();
    hideCode();
  }
}

function handleSubmit(form, action) {
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    report();
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (error) {
      report(error.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

access.elements.mode.addEventListener("change", () => {
  const mode = access.elements.mode.value;
  const recovery = mode === "recover";
  document.querySelector("#recovery-input").hidden = !recovery;
  access.elements.recovery_code.required = recovery;
  access.elements.password.autocomplete = mode === "login" ? "current-password" : "new-password";
});
handleSubmit(access, async ({mode, ...fields}) => {
  activity.stop();
  const result = await api("/" + mode, fields);
  access.reset();
  access.elements.mode.dispatchEvent(new Event("change"));
  await refresh();
  if (result.recovery_code) showCode(result.recovery_code);
});
handleSubmit(document.querySelector("#account-form"), async fields => {
  await api("/accounts", fields);
  document.querySelector("#account-form").reset();
  await refresh();
  report("Счёт добавлен.");
});
handleSubmit(operation, async fields => {
  const amount = fields.amount.trim().replace(/\s/g,"").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(amount) || !/[1-9]/.test(amount) || fields.credit === fields.debit) {
    throw new Error("Укажите положительную сумму и два разных счёта.");
  }
  movementContext.validate(fields);
  const input = {
    label:fields.label, happened_on:fields.happened_on,
    entries:[{account_id:fields.credit, amount:"-" + amount},{account_id:fields.debit, amount}],
  };
  const key = JSON.stringify(input);
  if (pendingOperation?.key !== key) pendingOperation = {key, id:crypto.randomUUID()};
  await api("/operations", {id:pendingOperation.id, ...input});
  pendingOperation = undefined;
  operation.reset();
  operation.elements.happened_on.value = date.format(new Date());
  try {
    await refresh();
    report("Операция записана.");
  } catch {
    report("Операция записана. Обновите страницу для получения нового остатка; не записывайте её повторно.");
  }
});

document.querySelector("#logout").addEventListener("click", async () => {
  activity.stop();
  try { await api("/logout", {}); await refresh(); report(); }
  catch (error) { if(!workspace.hidden)activity.activate();report(error.message, true); }
});
document.querySelector("#hide-code").addEventListener("click", hideCode);
function normalizedAmount(value) {
  const clean = value.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) throw new Error("Укажите сумму с точностью до двух знаков.");
  return clean;
}

function renderPlans(plans, operations) {
  document.querySelector("#plan-rows").replaceChildren(...plans.map(plan => {
    const candidates = operations.filter(o => !o.reversed && o.entries.some(e => e.account_id === plan.account_id
      && (e.amount.startsWith("-") === plan.amount.startsWith("-"))));
    let match = "Исполнено";
    if (Number(plan.remaining) > 0) {
      match = candidates.length ? makeMatchForm(plan, candidates) : "Проведите операцию по этому счёту";
    }
    const item = row([plan.due_on + " · " + plan.label + " · " + plan.amount + " " + plan.currency,
      plan.remaining + " " + plan.currency, match]);
    item.id = "plan-" + plan.id;
    return item;
  }));
}

function makeMatchForm(plan, candidates) {
  const edit = document.createElement("form");
  edit.className = "plan-match";
  const selector = document.createElement("select");
  selector.name = "operation_id";
  selector.setAttribute("aria-label", "Фактическая операция");
  selector.replaceChildren(...candidates.map(o => new Option(o.label + " · " + o.happened_on, o.id)));
  const amount = document.createElement("input");
  amount.name = "amount";
  amount.setAttribute("aria-label", "Сумма исполнения");
  amount.inputMode = "decimal";
  amount.value = plan.remaining;
  amount.required = true;
  const button = document.createElement("button");
  button.type = "submit";
  button.className = "secondary";
  button.textContent = "Связать";
  edit.append(selector, amount, button);
  handleSubmit(edit, async fields => {
    await api("/plans/" + encodeURIComponent(plan.id) + "/match", {...fields, amount:normalizedAmount(fields.amount)});
    await refresh();
    report("Операция связана с планом.");
  });
  return edit;
}

async function showCalendar(fields) {
  const {forecast} = await api("/calendar?" + new URLSearchParams(fields));
  document.querySelector("#calendar-rows").replaceChildren(...forecast.days.map(day =>
    row([day.date, day.currency, day.lowest.amount, day.closing.amount])));
}

handleSubmit(planForm, async ({direction, ...fields}) => {
  const amount = normalizedAmount(fields.amount);
  await api("/plans", {...fields, occurrences:Number(fields.occurrences), amount:direction === "out" ? "-" + amount : amount});
  planForm.elements.label.value = "";
  planForm.elements.amount.value = "";
  await refresh();
  report("План добавлен.");
});
handleSubmit(calendarForm, showCalendar);

async function showValuation() {
  const values = valuationForm.elements;
  const query = new URLSearchParams({date:values.date.value, currency:values.currency.value,
    allow_older:String(values.allow_older.checked)});
  const result = await api("/fx?" + query);
  const number = new Intl.NumberFormat("ru", {style:"currency", currency:result.currency});
  document.querySelector("#capital-total").textContent = result.complete
    ? "Капитал на выбранную дату — " + number.format(result.total)
    : "Для части остатков не хватает курса. Оценённая сумма — " + number.format(result.valued_subtotal);
  document.querySelector("#capital-rows").replaceChildren(...result.balances.map(balance => {
    const source = document.createElement("span");
    const provenance = balance.provenance;
    if (provenance?.source === "manual") {
      source.append(balance.rate + " · личный курс ");
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "secondary";
      reset.textContent = "Сбросить";
      reset.addEventListener("click", async () => {
        reset.disabled = true;
        try { await api("/fx/manual/" + provenance.id + "/reset", {}); await showValuation(); }
        catch (error) { report(error.message, true); reset.disabled = false; }
      });
      source.append(reset);
    } else if (provenance?.source === "cbr") {
      const rateText = new Intl.NumberFormat("ru",{maximumFractionDigits:8}).format(balance.rate);
      source.textContent = rateText + " · Банк России, " + provenance.effective_on;
    } else {
      source.textContent = provenance ? "Та же валюта" : "Нет курса";
    }
    return row([balance.currency, balance.amount, balance.converted ?? "—", source]);
  }));
}

handleSubmit(valuationForm, showValuation);
handleSubmit(rateForm, async fields => {
  const rate = fields.rate.trim().replace(/\s/g,"").replace(",", ".");
  await api("/fx/manual", {...fields, rate});
  rateForm.elements.rate.value = "";
  await showValuation();
  report("Личный курс сохранён.");
});
document.querySelector("#load-cbr").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api("/fx/cbr", {date:valuationForm.elements.date.value});
    await showValuation();
    report("Загружены курсы на " + result.effective_on + ".");
  } catch (error) { report(error.message, true); }
  finally {button.disabled = false;}
});
handleSubmit(exchangeForm, async fields => {
  const request = {...fields, paid:normalizedAmount(fields.paid), received:normalizedAmount(fields.received), fee:normalizedAmount(fields.fee)};
  const key = JSON.stringify(request);
  if (pendingExchange?.key !== key) pendingExchange = {key, id:crypto.randomUUID()};
  await api("/fx/exchange", {id:pendingExchange.id, ...request});
  pendingExchange = undefined;
  exchangeForm.reset();
  exchangeForm.elements.happened_on.value = date.format(new Date());
  await refresh();
  report("Обмен записан.");
});
function showReminders(reminders) {
  document.querySelector("#reminders").replaceChildren(...reminders.map(item=>{
    const row=document.createElement("li");
    const label=document.createElement("span");
    label.textContent=(item.kind==="overdue"?"Просрочено: ":"К оплате: ")
      +item.label+" · "+item.due_on+" · "+item.remaining+" "+item.currency;
    const button=document.createElement("button");
    button.type="button";
    button.className="secondary";
    button.textContent="Прочитано";
    button.addEventListener("click",async()=>{
      button.disabled=true;
      try {
        await api("/reminders/"+encodeURIComponent(item.id)+"/"+item.kind,{});
        row.remove();
      } catch(error) {report(error.message,true);button.disabled=false;}
    });
    row.append(label,button);
    return row;
  }));
}

function followUps(plans) {
  const max = date.format(Date.now()+7*86400000);
  const transfers = plans.filter(plan=>plan.amount.startsWith("-") && Number(plan.remaining)>0 && plan.due_on<=max);
  const text = transfers.length
    ? "Ближайшие и просроченные платежи — " + transfers.length + "."
    : "Платежи на ближайшие семь дней не запланированы.";
  document.querySelector("#agenda-status").textContent=text;
}

handleSubmit(goalForm, async fields=>{
  await api("/goals",{...fields,target:normalizedAmount(fields.target)});
  goalForm.elements.label.value="";
  goalForm.elements.target.value="";
  await refresh();
  report("Цель добавлена.");
});

function clearImport() {
  previewed=undefined;
  applyImport.hidden=true;
  document.querySelector("#import-rows").replaceChildren();
}
importForm.addEventListener("input",clearImport);
document.querySelector("#import-file").addEventListener("change", async event=>{
  const file=event.target.files[0];
  if (!file) return;
  if (file.size>48*1024) {report("Файл CSV должен быть меньше 48 КиБ.",true);return;}
  importForm.elements.csv.value=await file.text();
  clearImport();
});
handleSubmit(importForm, async fields=>{
  const result=await api("/import",{...fields,commit:false});
  previewed=fields;
  document.querySelector("#import-rows").replaceChildren(...result.operations.map(o=>row([o.date,o.label,o.from,o.to,o.amount])));
  applyImport.hidden=false;
});
applyImport.addEventListener("click",async()=>{
  if (!previewed) return;
  applyImport.disabled=true;
  try {
    const result=await api("/import",{...previewed,commit:true});
    clearImport();
    await refresh();
    report("Обработано операций — "+result.count+".");
  } catch(error) {report(error.message,true);}
  finally {applyImport.disabled=false;}
});
const today = date.format(new Date());
operation.elements.happened_on.value = today;
planForm.elements.due_on.value = today;
calendarForm.elements.as_of.value = today;
valuationForm.elements.date.value = today;
rateForm.elements.starts_on.value = today;
rateForm.elements.ends_on.value = today;
goalForm.elements.starts_on.value = today;
goalForm.elements.ends_on.value = date.format(Date.now()+30*86400000);
exchangeForm.elements.happened_on.value = today;
calendarForm.elements.through.value = date.format(Date.now() + 90 * 86400000);
refresh().catch(error => report(error.message, true));
