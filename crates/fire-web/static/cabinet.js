import {createJournalOperations} from "./journal-operations.js";
import {createLedgerPlans} from "./ledger-plans.js";
import {ledgerLabel} from "./bond-ui-common.js";
import {createMovementContext} from "./ledger-movement.js";
import {createSessionActivity} from "./session-controls.js";
import {createStatementImport} from "./statement-import.js";
import {createStatementReview} from "./statement-review.js";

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
let pendingOperation;
let operationAccounts = [];
const newCategory = "new-category";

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
    error.status = 401;
    throw error;
  }
  if (response.status === 204) return;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error=new Error(data.error ?? "Не удалось выполнить операцию.");
    error.status=response.status;
    throw error;
  }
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
    new Option(ledgerLabel(a.label) + " · " + a.currency, a.id)));
  if (accounts.some(a => a.id === previous)) select.value = previous;
}

function updateOperationChoices() {
  const contextual = workspace.classList.contains("movement-context");
  const mode = operation.elements.kind;
  mode.disabled = contextual;
  mode.parentElement.hidden = contextual;
  const help = document.querySelector("#operation-kind-help");
  const category = operation.elements.category_label;
  const categoryMode = !contextual && ["expense", "income"].includes(mode.value);
  const cashSource = mode.value === "expense";
  const cash = cashSource ? credit : debit;
  const counterpart = cashSource ? debit : credit;
  if (!contextual) {
    const first = mode.value === "income" ? debit.parentElement : credit.parentElement;
    const second = mode.value === "income" ? credit.parentElement : debit.parentElement;
    if (first.nextElementSibling !== second) second.before(first);
    credit.parentElement.firstChild.textContent = mode.value === "income" ? "Категория дохода" : "Списать со счёта";
    debit.parentElement.firstChild.textContent = mode.value === "expense" ? "Категория расхода" : "Зачислить на счёт";
    if (mode.value === "advanced") {
      choices(credit, operationAccounts);
      choices(debit, operationAccounts);
    } else {
      const cashAccounts = operationAccounts.filter(a => a.kind === "cash");
      if (categoryMode) {
        choices(cash, cashAccounts);
        const selected = cashAccounts.find(a => a.id === cash.value);
        const previous = counterpart.value;
        choices(counterpart, selected ? operationAccounts.filter(a => a.kind === mode.value && a.currency === selected.currency) : []);
        counterpart.options[0].textContent = selected ? "Выбрать категорию" : "Сначала выберите денежный счёт";
        if (selected) {
          counterpart.append(new Option("Создать категорию…", newCategory));
          if (previous === newCategory) counterpart.value = newCategory;
        }
      } else {
        choices(credit, cashAccounts);
        const selected = cashAccounts.find(a => a.id === credit.value);
        choices(debit, selected ? cashAccounts.filter(a => a.id !== selected.id && a.currency === selected.currency) : []);
      }
    }
  }
  const adding = categoryMode && counterpart.value === newCategory;
  category.parentElement.hidden = !adding;
  category.disabled = !adding;
  category.required = adding;
  help.hidden = !categoryMode;
  help.textContent = adding ? "При записи операции FIRE сначала добавит эту категорию."
    : "Выберите денежный счёт и существующую категорию или создайте новую.";
}

operation.elements.kind.addEventListener("change", updateOperationChoices);
credit.addEventListener("change", updateOperationChoices);
debit.addEventListener("change", updateOperationChoices);

async function operationCategory(fields) {
  const source = fields.kind === "expense" ? "credit" : "debit";
  const target = source === "credit" ? "debit" : "credit";
  if (fields[target] !== newCategory) return;
  const account = operationAccounts.find(a => a.id === fields[source] && a.kind === "cash");
  const label = fields.category_label?.trim();
  if (!account || !label || !["expense", "income"].includes(fields.kind)) {
    throw new Error("Выберите счёт и укажите название категории.");
  }
  const known = (await api("/accounts")).find(a =>
    a.kind === fields.kind && a.currency === account.currency && a.label.toLowerCase() === label.toLowerCase());
  const category = known ?? await api("/accounts", {kind:fields.kind, label, currency:account.currency});
  fields[target] = category.id;
}

const statementImport=createStatementImport({api,row,refresh});
const statementReview=createStatementReview({api,choices,refresh});
const movementContext=createMovementContext({form:operation,workspace,access,status,choices,report});
const journalOperations=createJournalOperations({api,row,refresh});
const journalPlans=createLedgerPlans({api,row,refresh,report,handleSubmit,normalizedAmount});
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
      ledgerLabel(a.label), names[a.kind], a.currency, a.balance,
    ])));
    operationAccounts = accounts;
    if (workspace.classList.contains("movement-context")) {
      choices(credit, accounts);
      choices(debit, accounts);
    }
    const cashAccounts = accounts.filter(account => account.kind === "cash");
    choices(planForm.elements.account_id, cashAccounts);
    choices(exchangeForm.elements.pay_from, cashAccounts);
    choices(exchangeForm.elements.receive_to, cashAccounts);
    const planRequest=journalPlans.load(operations);
    followUps(plans);
    showReminders(reminders);
    document.querySelector("#goal-rows").replaceChildren(...goals.map(goal=>row([
      goal.label, goal.starts_on+" — "+goal.ends_on, goal.earned+" "+goal.currency, goal.target+" "+goal.currency,
    ])));
    journalOperations.replace(operations);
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
    movementContext.apply(accounts);
    updateOperationChoices();
    statementImport.applyAccounts(accounts);
    statementReview.applyAccounts(accounts);
    const results = await Promise.allSettled([
      showCalendar(Object.fromEntries(new FormData(calendarForm))),showValuation(),planRequest,
    ]);
    const failure = results.slice(1).find(result => result.status === "rejected");
    if (failure?.reason?.unauthorized || results[0].reason?.unauthorized)
      throw failure?.reason?.unauthorized ? failure.reason : results[0].reason;
    if (failure) report(failure.reason.message, true);
  } catch (error) {
    if (!error.unauthorized) throw error;
    activity.stop();
    workspace.hidden = true;
    access.hidden = false;
    pendingOperation = undefined;
    pendingExchange = undefined;
    operationAccounts = [];
    journalPlans.clear();
    journalOperations.clear();
    movementContext.clear();
    updateOperationChoices();
    operation.elements.happened_on.value = date.format(new Date());
    statementImport.reset();
    statementReview.reset();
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
  if (fields.credit === newCategory || fields.debit === newCategory) {
    if (!fields.label.trim()) throw new Error("Укажите название операции.");
    if (fields.happened_on > date.format(new Date())) throw new Error("Для фактической операции укажите прошедшую или сегодняшнюю дату.");
    if (Number(amount) > 1_000_000_000_000) throw new Error("Сумма операции превышает допустимый предел.");
    await operationCategory(fields);
  }
  const input = {
    label:fields.label, happened_on:fields.happened_on,
    entries:[{account_id:fields.credit, amount:"-" + amount},{account_id:fields.debit, amount}],
  };
  const key = JSON.stringify(input);
  if (pendingOperation?.key !== key) pendingOperation = {key, id:crypto.randomUUID()};
  await api("/operations", {id:pendingOperation.id, ...input});
  pendingOperation = undefined;
  const kind = operation.elements.kind.value;
  operation.reset();
  operation.elements.kind.value = kind;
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

async function showCalendar(fields) {
  const note = document.querySelector("#calendar-status");
  try {
    const {forecast} = await api("/calendar?" + new URLSearchParams(fields));
    document.querySelector("#calendar-rows").replaceChildren(...forecast.days.map(day =>
      row([day.date, day.currency, day.lowest.amount, day.closing.amount])));
    note.textContent = "";
  } catch (error) {
    document.querySelector("#calendar-rows").replaceChildren();
    note.textContent = "Календарь недоступен: " + error.message;
    if (error.unauthorized) throw error;
  }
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
