const form = document.querySelector("#strategy-form");
const events = document.querySelector("#events");
const status = document.querySelector("#status");
const resultBody = document.querySelector("#result-body");
const cards = document.querySelector("#strategy-cards");
const chart = document.querySelector("#chart");
const textDate = new Intl.DateTimeFormat("ru", {dateStyle: "medium", timeZone: "UTC"});
const axisDate = new Intl.DateTimeFormat("ru", {day: "numeric", month: "short", timeZone: "UTC"});
const names = {baseline: "По графику", reduce_term: "Сократить срок", reduce_payment: "Снизить платёж", deposit: "Открыть вклад", bond: "Купить облигации"};

let current;
let pickedBond;
let selected = "baseline";
let requestRevision = 0;

const date = value => new Date(value + "T00:00:00Z");
const moneyText = (money, digits = 2) => new Intl.NumberFormat("ru", {
  style: "currency", currency: money.currency, maximumFractionDigits: digits,
}).format(money.amount);
const text = (tag, value, className) => {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
};

function eventEditor(values = {}) {
  const node = document.querySelector("#event-template").content.firstElementChild.cloneNode(true);
  for (const [field, value] of Object.entries(values)) node.querySelector('[data-field="' + field + '"]').value = value;
  node.querySelector("[data-remove]").addEventListener("click", () => { node.remove(); markChanged(); });
  events.append(node);
}

function showBond(bond) {
  pickedBond=bond;
  document.querySelector("#bond-comparison").hidden=!bond;
}
document.querySelector("#remove-bond").addEventListener("click",()=>{showBond(undefined);markChanged();});

function sample() {
  showBond(undefined);
  const values = {
    opening: "100000", currency: "RUB", allocation: "70000", reserve: "20000",
    start: "2026-12-01", horizon: "2027-03-31", principal: "360000", loanRate: "15",
    firstPayment: "2026-12-31", months: "36", loanKind: "annuity", depositRate: "12",
    depositMaturity: "2026-12-31", depositPayment: "at_maturity", depositDayCount: "actual_365_fixed",
  };
  for (const [name, value] of Object.entries(values)) form.elements[name].value = value;
  events.replaceChildren();
  eventEditor({date: "2026-12-11", direction: "out", amount: "60000", label: "Обязательный платёж"});
  eventEditor({date: "2027-01-15", direction: "in", amount: "80000", label: "Поступление"});
  markChanged();
}

function markChanged() {
  requestRevision += 1;
  status.removeAttribute("data-error");
  status.textContent = current ? "Параметры изменились. Запустите новый расчёт." : "";
}

function readInput() {
  const fields = new FormData(form);
  const decimal = value => value.trim().replace(/\s/g, "").replace(",", ".");
  const currency = fields.get("currency");
  const money = value => ({amount: decimal(value), currency});
  return {
    start: fields.get("start"), horizon: fields.get("horizon"),
    opening: money(fields.get("opening")), reserve: money(fields.get("reserve")),
    allocation: money(fields.get("allocation")),
    loan: {
      principal: money(fields.get("principal")), annual_percent: decimal(fields.get("loanRate")),
      first_payment: fields.get("firstPayment"), months: Number(fields.get("months")), kind: fields.get("loanKind"),
    },
    bond: pickedBond,
    deposit_annual_percent: decimal(fields.get("depositRate")),
    deposit_maturity: fields.get("depositMaturity"), deposit_payment: fields.get("depositPayment"),
    deposit_day_count: fields.get("depositDayCount"),
    cash_events: Array.from(events.children, node => {
      const field = name => node.querySelector('[data-field="' + name + '"]').value;
      return {date: field("date"), amount: money(field("amount")), label: field("label").trim(), direction: field("direction")};
    }),
  };
}

form.addEventListener("input", markChanged);
document.querySelector("#add-event").addEventListener("click", () => {
  eventEditor({date: form.elements.start.value});
  events.lastElementChild.querySelector("input").focus();
  markChanged();
});
document.querySelector("#sample").addEventListener("click", sample);
form.addEventListener("submit", async event => {
  event.preventDefault();
  const revision = ++requestRevision;
  const input = readInput();
  const submit = form.querySelector(".primary");
  submit.disabled = true;
  status.removeAttribute("data-error");
  status.textContent = "Считаем варианты…";
  try {
    const response = await fetch("/api/v1/compare", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(input),
    });
    const data = await response.json();
    if (revision !== requestRevision) return;
    if (!response.ok) throw new Error(data.error ?? "Не удалось выполнить расчёт.");
    showComparison(input, data);
  } catch (error) {
    if (revision !== requestRevision) return;
    status.dataset.error = "";
    status.textContent = error instanceof Error ? error.message : "Не удалось выполнить расчёт.";
  } finally {
    submit.disabled = false;
  }
});

function showComparison(input, data) {
  current = {input, data};
  if (!data.variants.some(item=>item.strategy===selected)) selected="baseline";
  document.querySelector("#allocation-status").textContent="";
  document.querySelector("#allocation-rows").replaceChildren();
  status.textContent = "";
  resultBody.hidden = false;
  document.querySelector("#result-period").textContent = textDate.format(date(input.start)) + " — " + textDate.format(date(input.horizon));
  showResult();
}

function showResult() {
  const {input, data} = current;
  const currency = input.opening.currency;
  const variant = data.variants.find(item => item.strategy === selected);
  const cardNodes = data.variants.map(item => {
    const button = text("button", "", "strategy");
    button.type = "button";
    button.setAttribute("aria-pressed", String(item.strategy === selected));
    button.dataset.strategy = item.strategy;
    const value = text("span", moneyText(item.net_worth));
    value.prepend(text("small", item.conditional ? "Капитал при покрытии дефицита" : "Капитал на горизонте", item.conditional ? "gap" : ""));
    button.append(text("strong", names[item.strategy]), value);
    button.addEventListener("click", () => {
      selected = item.strategy;
      showResult();
      cards.querySelector('[data-strategy="' + selected + '"]').focus({preventScroll: true});
    });
    return button;
  });
  cards.replaceChildren(...cardNodes);
  const gap = variant.forecast.first_shortfall[currency];
  const conditional = document.querySelector("#conditional");
  conditional.hidden = !gap;
  if (gap) {
    conditional.textContent = "Первый дефицит — " + textDate.format(date(gap))
      + ". Прогноз капитала предполагает, что все запланированные платежи будут профинансированы.";
  }

  const accruedInterest = variant.accrued_loan_interest;
  document.querySelector("#legacy-interest").hidden = accruedInterest !== undefined;
  const reserveDate = variant.forecast.first_below_reserve[currency];
  const figures = [
    ["Деньги на горизонте", moneyText(variant.forecast.closing[currency])],
    ["Минимум за период", moneyText(variant.forecast.minimum[currency])],
    ["Основной долг на горизонте", moneyText(variant.outstanding_debt)],
    ["Проценты в платежах", moneyText(variant.loan_interest)],
  ];
  if (accruedInterest) {
    figures.push(["Начисленные к дате проценты по кредиту", moneyText(accruedInterest)]);
  }
  if (selected === "deposit") figures.push(["База дней вклада",
    input.deposit_day_count === "actual_by_calendar_year" ? "365/366 по году" : "365 (фикс.)"]);
  figures.push(
    ["Проценты по вкладу", moneyText(variant.deposit_interest)],
    ["Первый день ниже резерва", reserveDate ? textDate.format(date(reserveDate)) : "В пределах резерва"],
  );
  document.querySelector("#strategy-details").replaceChildren(...figures.map(([label, amount]) => {
    const group = text("div", "");
    group.append(text("span", label), text("strong", amount));
    return group;
  }));
  const loanRows = document.querySelector("#loan-rows");
  loanRows.replaceChildren(...variant.loan_schedule.map(row => tableRow([
    textDate.format(date(row.date)), moneyText(row.payment), moneyText(row.principal), moneyText(row.interest), moneyText(row.remaining),
  ])));
  if (!loanRows.childNodes.length) {
    const empty = tableRow(["Будущих платежей по этому кредиту нет"]);
    empty.firstElementChild.colSpan = 5;
    loanRows.append(empty);
  }
  document.querySelector("#flow-rows").replaceChildren(...variant.forecast.days.map(day => {
    const actualEvents = day.events.filter(event => event.label !== "Дата начала расчёта" || Number(event.amount.amount) !== 0);
    const labels = actualEvents.map(event => event.label);
    const amounts = actualEvents.map(event => {
      const sign = event.direction === "in" ? "+" : "−";
      return sign + moneyText(event.amount);
    });
    return tableRow([textDate.format(date(day.date)), labels.join("\n") || "Начальный остаток", amounts.join("\n") || "—", moneyText(day.closing)], 1);
  }));
  drawChart();
}

function tableRow(columns, labelIndex) {
  const row = document.createElement("tr");
  columns.forEach((value, index) => {
    const cell = text("td", "", index === labelIndex ? "" : "data");
    for (const [lineIndex, line] of value.split("\n").entries()) {
      if (lineIndex) cell.append(document.createElement("br"));
      cell.append(document.createTextNode(line));
    }
    row.append(cell);
  });
  return row;
}

function drawChart() {
  if (!current) return;
  const {input, data} = current;
  const variant = data.variants.find(item => item.strategy === selected);
  const width = chart.clientWidth;
  const height = chart.clientHeight;
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  chart.width = width * ratio;
  chart.height = height * ratio;
  const context = chart.getContext("2d");
  context.scale(ratio, ratio);
  const {currency} = input.opening;
  const opening = Number(input.opening.amount);
  const reserve = Number(input.reserve.amount);
  const start = date(input.start).getTime();
  const end = date(input.horizon).getTime();
  const points = variant.forecast.days.flatMap(day => [
    [date(day.date).getTime(), Number(day.opening.amount)],
    [date(day.date).getTime(), Number(day.lowest.amount)],
    [date(day.date).getTime(), Number(day.closing.amount)],
  ]);
  points.unshift([start, opening]);
  points.push([end, Number(variant.forecast.closing[currency].amount)]);
  const values = points.map(point => point[1]);
  const min = Math.min(0, ...values);
  const max = Math.max(1, reserve, ...values);
  const scale = max - min;
  const plot = {left: Math.min(92, width * .26), top: 10, right: width - 18, bottom: height - 31};
  const x = t => plot.left + (t - start) / Math.max(1, end - start) * (plot.right - plot.left);
  const y = v => plot.top + (max - v) / scale * (plot.bottom - plot.top);
  const line = (from, to, color, weight = 1, dash = []) => {
    context.beginPath();
    context.setLineDash(dash);
    context.strokeStyle = color;
    context.lineWidth = weight;
    context.moveTo(...from);
    context.lineTo(...to);
    context.stroke();
  };
  context.font = "11px system-ui";
  context.fillStyle = "#506266";
  context.textAlign = "right";
  context.textBaseline = "middle";
  const axisAmount = new Intl.NumberFormat("ru", {notation: "compact", maximumFractionDigits: 1});
  for (let step = 0; step < 5; step++) {
    const level = min + step * scale / 4;
    line([plot.left, y(level)], [plot.right, y(level)], "#d7dfdc");
    context.fillText(axisAmount.format(level), plot.left - 7, y(level));
  }
  context.textAlign = "center";
  const ticks = end === start ? 1 : (width < 460 ? 3 : 5);
  for (let step = 0; step < ticks; step++) {
    const tick = start + step * (end - start) / Math.max(ticks - 1, 1);
    const align = step === 0 ? "left" : step === ticks - 1 ? "right" : "center";
    context.textAlign = align;
    context.fillText(axisDate.format(tick), x(tick), plot.bottom + 15);
  }
  line([plot.left, y(0)], [plot.right, y(0)], "#899997");
  line([plot.left, y(reserve)], [plot.right, y(reserve)], "#a4693e", 1.4, [4, 4]);
  for (let index = 1; index < points.length; index++) {
    const [fromDate, fromAmount] = points[index - 1];
    const [toDate, toAmount] = points[index];
    line([x(fromDate), y(fromAmount)], [x(toDate), y(toAmount)], "#06674e", 2.3);
  }
  chart.setAttribute("aria-label", names[variant.strategy] + ". Минимум: " + moneyText(variant.forecast.minimum[currency]));
}

new ResizeObserver(drawChart).observe(chart);
const saved = new URLSearchParams(location.search).get("saved");
if (saved) {
  fetch("/api/v1/cabinet/comparisons/" + encodeURIComponent(saved)).then(async response => {
    if (!response.ok) throw new Error("Сохранённый расчёт недоступен. Проверьте вход в кабинет.");
    const {input, result, label} = await response.json();
    applySavedInputs(input);
    showComparison(input, result);
    status.textContent = label;
  }).catch(error => {
    sample();
    status.dataset.error = "";
    status.textContent = error.message;
  });
} else {
  sample();
  const params=new URLSearchParams(location.search);
  if (params.has("bond")) {
    try {
      const value=sessionStorage.getItem("fire-bond");
      sessionStorage.removeItem("fire-bond");
      if (!value) throw new Error("Missing bond");
      const {input,cost}=JSON.parse(value);
      showBond(input);
      form.elements.currency.value=cost.currency;
      form.elements.allocation.value=cost.amount;
      form.elements.start.value=input.settlement;
      const last=input.flows.map(flow=>flow.date).sort().at(-1);
      if (last>form.elements.horizon.value) form.elements.horizon.value=last;
      status.textContent="Облигации добавлены. Проверьте остаток, даты кредита и горизонт.";
    } catch { status.textContent="Не удалось загрузить облигацию."; }
  } else if (params.has("flows")) {
    try {
      const value = sessionStorage.getItem("fire-cash-events");
      sessionStorage.removeItem("fire-cash-events");
      const flows = value ? JSON.parse(value) : [];
      if (flows.length > 512) throw new Error("Too many cash events");
      if (flows.length) {
        events.replaceChildren();
        form.elements.currency.value = flows[0].amount.currency;
        for (const event of flows) {
          eventEditor({date:event.date, direction:event.direction, label:event.label, amount:event.amount.amount});
        }
        status.textContent = "Денежные потоки добавлены. Проверьте свои остатки, даты и горизонт расчёта.";
      }
    } catch {
      status.textContent = "Не удалось загрузить денежные потоки.";
    }
  } else {
    form.requestSubmit();
  }
}

function applySavedInputs(input) {
  showBond(input.bond);
  const values = {
    opening:input.opening.amount, currency:input.opening.currency, allocation:input.allocation.amount,
    reserve:input.reserve.amount, start:input.start, horizon:input.horizon,
    principal:input.loan.principal.amount, loanRate:input.loan.annual_percent,
    firstPayment:input.loan.first_payment, months:input.loan.months, loanKind:input.loan.kind,
    depositRate:input.deposit_annual_percent, depositMaturity:input.deposit_maturity,
    depositPayment:input.deposit_payment ?? "at_maturity",
    depositDayCount:input.deposit_day_count ?? "actual_365_fixed",
  };
  for (const [name,value] of Object.entries(values)) form.elements[name].value = value;
  events.replaceChildren();
  for (const event of input.cash_events) eventEditor({date:event.date, direction:event.direction, label:event.label, amount:event.amount.amount});
}

fetch("/api/v1/cabinet/accounts", {method:"HEAD"}).then(response => {
  document.querySelector("#cabinet-nav").hidden = !(response.ok || response.status === 401);
  document.querySelector("#save-comparison").hidden = !response.ok;
}).catch(() => {});

document.querySelector("#save-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!current) return;
  const form = event.target;
  const button = form.querySelector("button");
  const saveStatus = document.querySelector("#save-status");
  button.disabled = true;
  try {
    const response = await fetch("/api/v1/cabinet/comparisons", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({input:current.input, label:form.elements.label.value}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Не удалось сохранить расчёт.");
    saveStatus.textContent = "Расчёт сохранён в кабинете.";
  } catch (error) {
    saveStatus.textContent = error.message;
  } finally { button.disabled = false; }
});


document.querySelector("#allocation-form").addEventListener("submit",async event=>{
  event.preventDefault();
  if (!current) return;
  const snapshot=current;
  const form=event.target;
  const info=document.querySelector("#allocation-status");
  const button=form.querySelector("button");
  const amounts=form.elements.amounts.value.split(";").map(value=>value.trim().replace(/\s/g,"").replace(",",".")).filter(Boolean);
  const allocations=amounts.map(amount=>({amount,currency:snapshot.input.opening.currency}));
  info.textContent="Считаем варианты по последнему расчёту…";
  button.disabled=true;
  try {
    const response=await fetch("/api/v1/tools/allocations",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({comparison:snapshot.input,allocations})});
    const candidates=await response.json();
    if (snapshot!==current) return;
    if (!response.ok) throw new Error(candidates.error??"Не удалось рассчитать суммы.");
    document.querySelector("#allocation-rows").replaceChildren(...candidates.map(candidate=>tableRow([
      names[candidate.strategy],moneyText(candidate.allocation),moneyText(candidate.net_worth),
      candidate.first_shortfall??"—",candidate.first_below_reserve??"—",
    ],0)));
    info.textContent="Выше варианты без дефицита, затем варианты с сохранением резерва.";
  } catch(error) {
    if (snapshot===current) info.textContent=error.message;
  } finally {button.disabled=false;}
});
