const root = "/api/v1/cabinet";
const access = document.querySelector("#access");
const workspace = document.querySelector("#workspace");
const status = document.querySelector("#cabinet-status");
const operation = document.querySelector("#operation-form");
const credit = operation.elements.credit;
const debit = operation.elements.debit;
const planForm = document.querySelector("#plan-form");
const calendarForm = document.querySelector("#calendar-form");
let pendingOperation;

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

async function refresh() {
  try {
    const [accounts, operations, comparisons, plans] = await Promise.all([
      api("/accounts"), api("/operations"), api("/comparisons"), api("/plans"),
    ]);
    access.hidden = true;
    workspace.hidden = false;
    document.querySelector("#account-rows").replaceChildren(...accounts.map(a => row([
      a.label, names[a.kind], a.currency, a.balance,
    ])));
    choices(credit, accounts);
    choices(debit, accounts);
    choices(planForm.elements.account_id, accounts.filter(account => account.kind === "cash"));
    renderPlans(plans, operations);
    await showCalendar(Object.fromEntries(new FormData(calendarForm)));
    document.querySelector("#operation-rows").replaceChildren(...operations.map(o => row([
      o.happened_on, o.label, o.entries.map(e => e.label + " " + e.amount + " " + e.currency).join(" · "),
    ])));
    document.querySelector("#comparison-rows").replaceChildren(...comparisons.map(c => {
      const link = document.createElement("a");
      link.textContent = "Открыть сравнение";
      link.href = "/?saved=" + encodeURIComponent(c.id);
      return row([c.label, c.calculation_version, link]);
    }));
  } catch (error) {
    if (!error.unauthorized) throw error;
    workspace.hidden = true;
    access.hidden = false;
    pendingOperation = undefined;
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
  if (!/^\d+(\.\d{1,2})?$/.test(amount) || fields.credit === fields.debit) {
    throw new Error("Укажите положительную сумму и два разных счёта.");
  }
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
  await refresh();
  report("Операция записана.");
});

document.querySelector("#logout").addEventListener("click", async () => {
  try { await api("/logout", {}); await refresh(); report(); }
  catch (error) { report(error.message, true); }
});
document.querySelector("#hide-code").addEventListener("click", hideCode);
function normalizedAmount(value) {
  const clean = value.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) throw new Error("Укажите сумму с точностью до двух знаков.");
  return clean;
}

function renderPlans(plans, operations) {
  document.querySelector("#plan-rows").replaceChildren(...plans.map(plan => {
    const candidates = operations.filter(o => o.entries.some(e => e.account_id === plan.account_id
      && (e.amount.startsWith("-") === plan.amount.startsWith("-"))));
    let match = "Исполнено";
    if (Number(plan.remaining) > 0) {
      match = candidates.length ? makeMatchForm(plan, candidates) : "Проведите операцию по этому счёту";
    }
    return row([plan.due_on + " · " + plan.label + " · " + plan.amount + " " + plan.currency,
      plan.remaining + " " + plan.currency, match]);
  }));
}

function makeMatchForm(plan, candidates) {
  const edit = document.createElement("form");
  edit.className = "plan-match";
  const selector = document.createElement("select");
  selector.name = "operation_id";
  selector.setAttribute("aria-label", "Фактическая операция");
  selector.replaceChildren(...candidates.map(o => new Option(o.happened_on + " · " + o.label, o.id)));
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
const today = date.format(new Date());
operation.elements.happened_on.value = today;
planForm.elements.due_on.value = today;
calendarForm.elements.as_of.value = today;
calendarForm.elements.through.value = date.format(Date.now() + 90 * 86400000);
refresh().catch(error => report(error.message, true));
