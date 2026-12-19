import {cabinetDay} from "./cabinet-date.js";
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
const repeatedWrites = new Map();
let refreshSeq = 0, calendarSeq = 0, valuationSeq = 0;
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
  let data;
  try { data = await response.json(); } catch {
    if (response.ok) throw Error("Сервер не подтвердил результат. Повторите с теми же данными.");
  }
  if (!response.ok) {
    const error=new Error(data?.error ?? "Не удалось выполнить операцию.");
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

function accountLabel(a, accounts=operationAccounts) {
  const name=ledgerLabel(a.label);
  return accounts.some(other=>other.id!==a.id && other.currency===a.currency && ledgerLabel(other.label)===name)
    ? name+" · № "+a.id.slice(0,8) : name;
}

async function saveOnce(path, fields) {
  const key=path+JSON.stringify(fields);
  if(!repeatedWrites.has(key)) repeatedWrites.set(key,crypto.randomUUID());
  try {
    const data=await api(path,{...fields,request_id:repeatedWrites.get(key)});
    if(!(path==="/plans" ? Array.isArray(data?.ids)&&data.ids.length : typeof data?.id==="string"))
      throw Error("Сервер не подтвердил результат.");
    repeatedWrites.delete(key);
    return data;
  } catch(error) {
    if(!error.status || error.status>=500 || [408,429].includes(error.status))
      throw Error("Запись не подтверждена. Повторите с теми же данными: дубля не будет.");
    throw error;
  }
}

function choices(select, accounts) {
  const previous = select.value;
  select.replaceChildren(new Option("Выбрать счёт", ""), ...accounts.map(a =>
    new Option(accountLabel(a) + " · " + a.currency, a.id)));
  if (accounts.some(a => a.id === previous)) select.value = previous;
}

function updateExchangeChoices() {
  const {pay_from, receive_to} = exchangeForm.elements;
  const source = operationAccounts.find(account => account.id === pay_from.value && account.kind === "cash");
  const eligible = source ? operationAccounts.filter(account =>
    account.kind === "cash" && account.currency !== source.currency) : [];
  choices(receive_to, eligible);
  receive_to.disabled = eligible.length === 0;
  document.querySelector("#exchange-destination-help").textContent =
    !source ? "Сначала выберите счёт списания."
      : eligible.length ? "Зачислить можно только на счёт в другой валюте."
        : "Нет денежного счёта в другой валюте.";
}
exchangeForm.elements.pay_from.addEventListener("change", updateExchangeChoices);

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
  const category = known ?? await saveOnce("/accounts", {kind:fields.kind, label, currency:account.currency});
  fields[target] = category.id;
}

const statementImport=createStatementImport({api,row,refresh});
const statementReview=createStatementReview({api,choices,refresh});
const movementContext=createMovementContext({form:operation,workspace,access,status,choices,report});
const journalOperations=createJournalOperations({api,row,refresh});
const journalPlans=createLedgerPlans({api,row,refresh,report,handleSubmit,normalizedAmount});
const activity=createSessionActivity(()=>{refresh().catch(error=>report(error.message,true));});

async function refresh() {
  const seq=++refreshSeq;
  const loadStatus=document.querySelector("#journal-load-status");
  try {
    const accounts = await api("/accounts");
    if (seq!==refreshSeq) return;
    access.hidden = true;
    workspace.hidden = false;
    activity.activate();
    operationAccounts = accounts;
    document.querySelector("#account-rows").replaceChildren(...accounts.map(a => row([
      accountLabel(a), names[a.kind], a.currency, a.balance,
    ])));
    const cashAccounts = accounts.filter(account => account.kind === "cash");
    choices(planForm.elements.account_id, cashAccounts);
    choices(exchangeForm.elements.pay_from, cashAccounts);
    updateExchangeChoices();
    movementContext.apply(accounts);
    updateOperationChoices();
    statementImport.applyAccounts(accounts);
    statementReview.applyAccounts(accounts);

    const list = (path, id, render) => async () => {
      const items=await api(path);
      if(seq===refreshSeq) document.querySelector(id).replaceChildren(...items.map(render));
    };
    const tasks = [
      ["операции", async()=>{const entries=await api("/operations");if(seq===refreshSeq)journalOperations.replace(entries);}, ()=>journalOperations.clear()],
      ["платежи", ()=>journalPlans.load()],
      ["ближайшие платежи", async()=>{const {count}=await api("/plans/agenda");if(seq===refreshSeq)followUps(count);},
        ()=>{document.querySelector("#agenda-status").textContent="Не удалось загрузить количество ближайших платежей.";}],
      ["напоминания", async()=>{const reminders=await api("/reminders");if(seq===refreshSeq)showReminders(reminders);}, ()=>showReminders([])],
      ["цели", list("/goals","#goal-rows",goal=>row([goal.label,goal.starts_on+" — "+goal.ends_on,goal.earned+" "+goal.currency,goal.target+" "+goal.currency]))],
      ["портфели", list("/portfolios","#portfolio-rows",portfolio=>{
        const link=document.createElement("a");
        link.href="/tools?portfolio="+encodeURIComponent(portfolio.id);
        link.textContent="Открыть портфель";
        return row([portfolio.label,portfolio.updated_at.slice(0,10),link]);
      })],
      ["сравнения", list("/comparisons","#comparison-rows",item=>{
        const link=document.createElement("a");
        link.href="/?saved="+encodeURIComponent(item.id);
        link.textContent="Открыть сравнение";
        return row([item.label,item.calculation_version,link]);
      })],
      ["календарь", ()=>showCalendar(Object.fromEntries(new FormData(calendarForm)))],
      ["оценка капитала", showValuation],
    ];
    const errors=[];
    await Promise.all(tasks.map(async ([name, load, clear])=>{
      try { await load(); }
      catch(error) {
        if(seq!==refreshSeq) return;
        if(error.unauthorized) throw error;
        clear?.();
        errors.push(name);
        loadStatus.textContent="Не удалось загрузить: "+errors.join(", ")+". Остальные разделы доступны.";
        loadStatus.hidden=false;
      }
    }));
    if(seq===refreshSeq && errors.length===0) loadStatus.hidden=true;
  } catch (error) {
    if (seq!==refreshSeq) return;
    if (!error.unauthorized) throw error;
    clearWorkspace();
  }
}

function clearWorkspace() {
  ++refreshSeq; ++calendarSeq; ++valuationSeq;
  activity.stop();
  workspace.hidden = true;
  access.hidden = false;
  pendingOperation = undefined;
  pendingExchange = undefined;
  repeatedWrites.clear();
  operationAccounts = [];
  for(const id of ["account-rows","goal-rows","portfolio-rows","comparison-rows","calendar-rows","capital-rows","reminders",
    "agenda-status","calendar-status","capital-total","journal-load-status"])
    document.getElementById(id).replaceChildren();
  document.querySelector("#journal-load-status").hidden=true;
  journalPlans.clear();
  journalOperations.clear();
  movementContext.clear();
  updateOperationChoices();
  operation.elements.happened_on.value = cabinetDay();
  statementImport.reset();
  statementReview.reset();
  hideCode();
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
  hideCode();
  activity.stop();
  const result = await api("/" + mode, fields);
  access.reset();
  access.elements.mode.dispatchEvent(new Event("change"));
  if (result.recovery_code) showCode(result.recovery_code);
  await refresh();
});
const accountForm=document.querySelector("#account-form");
const accountName=accountForm.elements.label;
accountName.addEventListener("input",()=>{
  accountName.setCustomValidity([...accountName.value.trim()].length>120?"Укажите не больше 120 символов.":"");
});
handleSubmit(accountForm, async fields => {
  await saveOnce("/accounts", fields);
  accountForm.reset();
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
    if (fields.happened_on > cabinetDay()) throw new Error("Для фактической операции укажите прошедшую или сегодняшнюю дату.");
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
  operation.elements.happened_on.value = cabinetDay();
  try {
    await refresh();
    report("Операция записана.");
  } catch {
    report("Операция записана. Обновите страницу для получения нового остатка; не записывайте её повторно.");
  }
});

document.querySelector("#logout").addEventListener("click", async () => {
  activity.stop();
  try { await api("/logout", {}); clearWorkspace(); report(); }
  catch (error) { if(!workspace.hidden)activity.activate();report(error.message, true); }
});
document.querySelector("#hide-code").addEventListener("click", hideCode);
function normalizedAmount(value) {
  const clean = value.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) throw new Error("Укажите сумму с точностью до двух знаков.");
  return clean;
}

async function showCalendar(fields) {
  const seq=++calendarSeq;
  const note = document.querySelector("#calendar-status");
  try {
    if (fields.as_of > cabinetDay()) throw Error("Дата фактического остатка не может быть в будущем.");
    const {forecast} = await api("/calendar?" + new URLSearchParams(fields));
    if(seq!==calendarSeq)return;
    document.querySelector("#calendar-rows").replaceChildren(...forecast.days.map(day =>
      row([day.date, day.currency, day.lowest.amount, day.closing.amount])));
    note.textContent = "";
  } catch (error) {
    if(seq!==calendarSeq)return;
    document.querySelector("#calendar-rows").replaceChildren();
    note.textContent = "Календарь недоступен: " + error.message;
    if (error.unauthorized) throw error;
  }
}

handleSubmit(planForm, async ({direction, ...fields}) => {
  const amount = normalizedAmount(fields.amount);
  await saveOnce("/plans", {...fields, occurrences:Number(fields.occurrences), amount:direction === "out" ? "-" + amount : amount});
  planForm.elements.label.value = "";
  planForm.elements.amount.value = "";
  await refresh();
  report("План добавлен.");
});
handleSubmit(calendarForm, showCalendar);
calendarForm.addEventListener("input",()=>{
  ++calendarSeq;
  document.querySelector("#calendar-rows").replaceChildren();
  document.querySelector("#calendar-status").textContent=calendarForm.elements.as_of.value>cabinetDay()
    ? "Дата фактического остатка не может быть в будущем." : "Период изменился. Обновите прогноз.";
});

async function showValuation() {
  const seq=++valuationSeq;
  const values = valuationForm.elements;
  const query = new URLSearchParams({date:values.date.value, currency:values.currency.value,
    allow_older:String(values.allow_older.checked)});
  const total = document.querySelector("#capital-total");
  const rows = document.querySelector("#capital-rows");
  if(values.date.value>cabinetDay()){
    total.textContent="Дата оценки капитала не может быть в будущем.";
    rows.replaceChildren();
    return;
  }
  let result;
  try { result=await api("/fx?" + query); }
  catch(error) {
    if(seq!==valuationSeq)return;
    total.textContent="Не удалось загрузить оценку: "+error.message;
    rows.replaceChildren();
    throw error;
  }
  if(seq!==valuationSeq)return;
  const number = new Intl.NumberFormat("ru", {style:"currency", currency:result.currency});
  document.querySelector("#capital-total").textContent = result.complete
    ? "Капитал на выбранную дату — " + number.format(result.total)
    : "Для части остатков не хватает курса. Оценённая сумма — " + number.format(result.valued_subtotal);
  document.querySelector("#capital-rows").replaceChildren(...result.balances.map(balance => {
    const source = document.createElement("span");
    const provenance = balance.provenance;
    if (provenance?.source === "manual") {
      const pair = balance.currency + " → " + result.currency;
      const interval = provenance.starts_on === provenance.ends_on
        ? "на " + provenance.starts_on
        : "с " + provenance.starts_on + " по " + provenance.ends_on;
      source.append(balance.rate + " · личный курс " + pair + " " + interval + " ");
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "secondary";
      reset.textContent = "Сбросить";
      const confirmation = document.createElement("span");
      confirmation.hidden = true;
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "secondary";
      cancel.textContent = "Не сбрасывать";
      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "secondary";
      apply.textContent = "Подтвердить сброс";
      reset.addEventListener("click", () => {
        reset.hidden = true;
        confirmation.hidden = false;
        cancel.focus();
      });
      cancel.addEventListener("click", () => {
        confirmation.hidden = true;
        reset.hidden = false;
        reset.focus();
      });
      apply.addEventListener("click", async () => {
        apply.disabled = cancel.disabled = true;
        try { await api("/fx/manual/" + provenance.id + "/reset", {}); await showValuation(); }
        catch (error) { report(error.message, true); apply.disabled = cancel.disabled = false; }
      });
      confirmation.append("Сбросить курс " + pair + " " + interval + "? ", cancel, apply);
      source.append(reset, confirmation);
    } else if (provenance?.source === "cbr") {
      const rateText = new Intl.NumberFormat("ru",{maximumFractionDigits:8}).format(balance.rate);
      source.textContent = rateText + " · Банк России, " + provenance.effective_on;
    } else {
      source.textContent = provenance ? "Та же валюта"
        : "Нет курса " + balance.currency + " → " + result.currency
          + ". Задайте его в этом направлении: обратный личный курс не применяется.";
    }
    return row([balance.currency, balance.amount, balance.converted ?? "—", source]);
  }));
}

handleSubmit(valuationForm, showValuation);
valuationForm.addEventListener("input",()=>{
  ++valuationSeq;
  document.querySelector("#capital-rows").replaceChildren();
  document.querySelector("#capital-total").textContent=valuationForm.elements.date.value>cabinetDay()
    ? "Дата оценки капитала не может быть в будущем." : "Параметры изменились. Обновите оценку.";
});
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
  if (!fields.receive_to) throw Error("Выберите счёт зачисления в другой валюте.");
  const request = {...fields, paid:normalizedAmount(fields.paid), received:normalizedAmount(fields.received), fee:normalizedAmount(fields.fee)};
  const key = JSON.stringify(request);
  if (pendingExchange?.key !== key) pendingExchange = {key, id:crypto.randomUUID()};
  await api("/fx/exchange", {id:pendingExchange.id, ...request});
  pendingExchange = undefined;
  exchangeForm.reset();
  exchangeForm.elements.happened_on.value = cabinetDay();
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

function followUps(count) {
  document.querySelector("#agenda-status").textContent=count
    ? "Ближайшие и просроченные платежи — " + count + "."
    : "Платежи на ближайшие семь дней не запланированы.";
}

handleSubmit(goalForm, async fields=>{
  await saveOnce("/goals",{...fields,target:normalizedAmount(fields.target)});
  goalForm.elements.label.value="";
  goalForm.elements.target.value="";
  await refresh();
  report("Цель добавлена.");
});

const today = cabinetDay();
operation.elements.happened_on.value = today;
planForm.elements.due_on.value = today;
calendarForm.elements.as_of.value = calendarForm.elements.as_of.max = today;
valuationForm.elements.date.value = valuationForm.elements.date.max = today;
operation.elements.happened_on.max = exchangeForm.elements.happened_on.max = today;
rateForm.elements.starts_on.value = today;
rateForm.elements.ends_on.value = today;
goalForm.elements.starts_on.value = today;
goalForm.elements.ends_on.value = cabinetDay(30);
exchangeForm.elements.happened_on.value = today;
updateExchangeChoices();
calendarForm.elements.through.value = cabinetDay(90);
refresh().catch(error => report(error.message, true));
