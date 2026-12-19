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
let saveUncertain = false,saveBusy=false,comparisonDirty=true;
const saveForm=document.querySelector("#save-form");
const saveButton=saveForm.querySelector("button");
const saveStatus=document.querySelector("#save-status");

function refreshSaveAvailability(){
  saveButton.disabled=!current||comparisonDirty||saveBusy||saveUncertain;
  if(saveBusy||saveUncertain)return;
  if(current&&comparisonDirty){
    saveStatus.removeAttribute("data-error");
    saveStatus.dataset.stale="";
    saveStatus.textContent="Параметры изменились. Пересчитайте, чтобы сохранить новые значения.";
  }else if(saveStatus.hasAttribute("data-stale")){
    saveStatus.removeAttribute("data-stale");
    saveStatus.textContent="";
  }
}

// Only explicitly non-mutating calculations may be repeated after an ambiguous failure.
class ApiFailure extends Error {
  constructor(message, {retryable=false, uncertain=false}={}) {
    super(message);
    this.retryable=retryable;
    this.uncertain=uncertain;
  }
}
const interrupted=()=>new ApiFailure("Связь с сервером прервалась. Проверьте подключение и повторите расчёт.",
  {retryable:true,uncertain:true});
const incomplete=()=>new ApiFailure("Получен неполный или некорректный ответ сервера. Повторите расчёт.",
  {retryable:true,uncertain:true});
async function requestJson(path,options,validate,{retry=false,active=()=>true,onRetry=()=>{}}={}) {
  for(let attempt=0;;attempt++){
    try{
      let response;
      try{response=await fetch(path,{...options,signal:AbortSignal.timeout(20000)});}
      catch{throw interrupted();}
      if(!response.ok){
        if([408,502,503,504].includes(response.status))
          throw new ApiFailure("Сервер временно недоступен. Повторите расчёт.",{retryable:true,uncertain:true});
        if(response.status>=500)
          throw new ApiFailure("Сервер не смог обработать запрос. Попробуйте позже.",{uncertain:true});
        let data;
        try{data=await response.json();}catch{}
        throw new ApiFailure(response.status===401?"Войдите в личный кабинет повторно.":
          response.status===403?"Нет доступа к этому действию.":
          response.status===429?"Слишком много запросов. Попробуйте позже.":
          typeof data?.error==="string"&&data.error.trim()?data.error:"Проверьте параметры запроса.");
      }
      if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type")??""))
        throw incomplete();
      let data;
      try{data=await response.json();}
      catch{throw incomplete();}
      if(!validate(data))throw incomplete();
      return data;
    }catch(error){
      if(attempt===0&&retry&&error instanceof ApiFailure&&error.retryable&&active()){
        onRetry();
        continue;
      }
      throw error;
    }
  }
}
const objectValue=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const moneyValue=(value,currency)=>objectValue(value)&&value.currency===currency&&
  (typeof value.amount==="number"||typeof value.amount==="string"&&value.amount.trim()!=="")&&
  Number.isFinite(Number(value.amount));
const dateValue=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value+"T00:00:00Z"));
function validComparison(data,currency){
  if(!Array.isArray(data?.variants))return false;
  const strategies=data.variants.map(item=>item?.strategy);
  return new Set(strategies).size===strategies.length&&
    ["baseline","reduce_term","reduce_payment","deposit"].every(name=>strategies.includes(name))&&
    data.variants.every(item=>{
      if(!Object.hasOwn(names,item.strategy)||
          !["net_worth","outstanding_debt","loan_interest","deposit_interest"].every(key=>moneyValue(item[key],currency))||
          item.accrued_loan_interest!==undefined&&!moneyValue(item.accrued_loan_interest,currency)||
          !Array.isArray(item.loan_schedule)||!item.loan_schedule.every(row=>dateValue(row?.date)&&
            ["payment","principal","interest","remaining"].every(key=>moneyValue(row[key],currency))))return false;
      const f=item.forecast;
      return objectValue(f)&&moneyValue(f.closing?.[currency],currency)&&moneyValue(f.minimum?.[currency],currency)&&
        ["first_shortfall","first_below_reserve"].every(key=>objectValue(f[key])&&
          (f[key][currency]==null||dateValue(f[key][currency])))&&
        Array.isArray(f.days)&&f.days.every(day=>dateValue(day?.date)&&
          ["opening","lowest","closing"].every(key=>moneyValue(day[key],currency))&&
          Array.isArray(day.events)&&day.events.every(event=>typeof event?.label==="string"&&
            ["in","out"].includes(event.direction)&&moneyValue(event.amount,currency)));
    });
}
const friendly=(error,fallback)=>error instanceof ApiFailure?error.message:fallback;
const jsonPost=body=>({method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});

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
const transferNotice=document.querySelector("#transfer-notice");
const demoValues={
  opening:"100000",currency:"RUB",allocation:"70000",reserve:"20000",
  start:"2026-12-01",horizon:"2027-03-31",principal:"360000",loanRate:"15",
  firstPayment:"2026-12-31",months:"36",loanKind:"annuity",depositRate:"12",
  depositMaturity:"2026-12-31",depositPayment:"at_maturity",depositDayCount:"actual_365_fixed",
};
function fillFields(values) {
  for(const [name,value] of Object.entries(values))form.elements[name].value=value;
}
function setTransferNotice(message="") {
  transferNotice.hidden=!message;
  transferNotice.textContent=message;
}
function dismissTransfer() {
  const url=new URL(location.href);
  if(!url.searchParams.has("bond")&&!url.searchParams.has("flows"))return;
  url.searchParams.delete("bond");url.searchParams.delete("flows");
  history.replaceState(null,"",url);
  setTransferNotice();
}
document.querySelector("#remove-bond").addEventListener("click",()=>{
  showBond(undefined);dismissTransfer();markChanged();
});

function sample() {
  dismissTransfer();
  showBond(undefined);
  fillFields(demoValues);
  events.replaceChildren();
  eventEditor({date: "2026-12-11", direction: "out", amount: "60000", label: "Обязательный платёж"});
  eventEditor({date: "2027-01-15", direction: "in", amount: "80000", label: "Поступление"});
  markChanged();
}

function markChanged() {
  requestRevision += 1;
  comparisonDirty=true;
  refreshSaveAvailability();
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
    const data=await requestJson("/api/v1/compare",jsonPost(input),
      data=>validComparison(data,input.opening.currency),{
        retry:true,active:()=>revision===requestRevision,
        onRetry:()=>{status.textContent="Ответ прервался. Повторяем расчёт…";}
      });
    if (revision !== requestRevision) return;
    showComparison(input, data);
  } catch (error) {
    if (revision !== requestRevision) return;
    status.dataset.error = "";
    status.textContent=friendly(error,"Не удалось отобразить расчёт. Повторите попытку.")+
      (current?" Показан предыдущий расчёт, не новые параметры.":"");
  } finally {
    submit.disabled = false;
  }
});

function showComparison(input, data) {
  current = {input, data};
  comparisonDirty=false;
  refreshSaveAvailability();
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
  const revision=requestRevision;
  status.textContent="Загружаем сохранённый расчёт…";
  requestJson("/api/v1/cabinet/comparisons/"+encodeURIComponent(saved),undefined,data=>
    typeof data?.label==="string"&&objectValue(data.input?.loan)&&
    Array.isArray(data.input.cash_events)&&dateValue(data.input.start)&&dateValue(data.input.horizon)&&
    ["opening","reserve","allocation"].every(key=>moneyValue(data.input[key],data.input.opening?.currency))&&
    moneyValue(data.input.loan.principal,data.input.opening.currency)&&
    validComparison(data.result,data.input.opening.currency)
  ).then(({input,result,label})=>{
    if(revision!==requestRevision)return;
    applySavedInputs(input);
    showComparison(input,result);
    status.textContent=label;
  }).catch(error=>{
    if(revision!==requestRevision)return;
    sample();
    status.dataset.error="";
    status.textContent=friendly(error,"Сохранённый расчёт недоступен.")+
      " Сохранённые данные не изменены. Обновите страницу для повторного открытия.";
  });
} else {
  const params=new URLSearchParams(location.search);
  const transferKind=params.has("bond")?"bond":params.has("flows")?"flows":null;
  if(transferKind)restoreTransfer(transferKind,params.get(transferKind));
  else {sample();form.requestSubmit();}
}

function transferDates(start,end) {
  const first=new Date(Date.parse(start+"T00:00:00Z")+30*86_400_000).toISOString().slice(0,10);
  return {start,horizon:end>first?end:first,firstPayment:first,depositMaturity:first};
}
function restoreTransfer(kind,id) {
  try {
    const record=JSON.parse(sessionStorage.getItem("fire-transfer-"+kind));
    if(!id||record?.id!==id)throw new Error();
    const payload=record.payload;
    if(kind==="bond"){
      const {input,cost}=payload;
      if(!dateValue(input?.settlement)||!moneyValue(cost,input?.nominal?.currency)||!input.flows?.length)
        throw new Error();
      const last=input.flows.reduce((end,flow)=>flow.date>end?flow.date:end,input.settlement);
      // The form still needs terms for the competing options: identify the examples explicitly.
      const atLeastCost=amount=>Number(amount)>=Number(cost.amount)?amount:cost.amount;
      fillFields({...demoValues,...transferDates(input.settlement,last),
        currency:cost.currency,allocation:cost.amount,opening:atLeastCost(demoValues.opening),
        principal:atLeastCost(demoValues.principal)});
      showBond(input);
      setTransferNotice("Облигация перенесена. Свободные деньги, кредит и вклад заполнены примером: замените их своими данными.");
    } else {
      const {purchase_on,opening,reserve,events:flows}=payload;
      const currency=opening?.currency;
      if(!dateValue(purchase_on)||!moneyValue(opening,currency)||!moneyValue(reserve,currency)||
        !Array.isArray(flows)||!flows.length||flows.length>512||!flows.every(e=>dateValue(e?.date)&&
          ["in","out"].includes(e.direction)&&moneyValue(e.amount,currency)&&typeof e.label==="string"))throw new Error();
      const last=flows.reduce((end,event)=>event.date>end?event.date:end,purchase_on);
      fillFields({...demoValues,...transferDates(purchase_on,last),currency,
        opening:opening.amount,reserve:reserve.amount,allocation:"0",principal:"0",loanRate:"0",months:"1",depositRate:"0"});
      for(const event of flows)eventEditor({date:event.date,direction:event.direction,label:event.label,amount:event.amount.amount});
      setTransferNotice("Перенесены движения, начальный остаток и резерв. Для сравнения кредита и вклада введите их условия и сумму.");
    }
  } catch {
    status.dataset.error="";
    status.textContent=(kind==="bond"?"Не удалось загрузить облигацию.":"Не удалось загрузить денежные потоки.")+
      " Вернитесь в калькулятор и перенесите данные заново.";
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
  document.querySelector("#save-comparison").hidden = !response.ok;
}).catch(() => {});

saveForm.addEventListener("submit", async event => {
  event.preventDefault();
  if(!current||comparisonDirty||saveBusy||saveUncertain)return;
  const snapshot=current;
  saveBusy=true;
  refreshSaveAvailability();
  saveStatus.removeAttribute("data-error");
  saveStatus.textContent="Сохраняем расчёт…";
  try{
    await requestJson("/api/v1/cabinet/comparisons",jsonPost({input:snapshot.input,label:saveForm.elements.label.value}),
      data=>typeof data?.id==="string"&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.id)&&
        typeof data.label==="string"&&validComparison(data.result,snapshot.input.opening.currency));
    saveStatus.textContent="Расчёт сохранён в кабинете.";
  }catch(error){
    saveStatus.dataset.error="";
    if(!(error instanceof ApiFailure)||error.uncertain){
      saveUncertain=true;
      saveStatus.textContent="Сохранение не подтверждено. Запись могла сохраниться. Проверьте сохранённые расчёты в журнале перед повторной попыткой.";
      const link=text("a"," Открыть журнал");
      link.href="/cabinet/ledger";
      saveStatus.append(link);
    }else saveStatus.textContent=error.message;
  }finally{saveBusy=false;refreshSaveAvailability();}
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
  info.removeAttribute("data-error");
  button.disabled=true;
  try {
    const currency=snapshot.input.opening.currency;
    const candidates=await requestJson("/api/v1/tools/allocations",jsonPost({comparison:snapshot.input,allocations}),
      rows=>Array.isArray(rows)&&rows.length>0&&rows.every(row=>row&&Object.hasOwn(names,row.strategy)&&
        moneyValue(row.allocation,currency)&&moneyValue(row.net_worth,currency)&&
        [row.first_shortfall,row.first_below_reserve].every(value=>value==null||dateValue(value))),{
        retry:true,active:()=>snapshot===current,
        onRetry:()=>{info.textContent="Ответ прервался. Повторяем подбор…";}
      });
    if(snapshot!==current)return;
    document.querySelector("#allocation-rows").replaceChildren(...candidates.map(candidate=>tableRow([
      names[candidate.strategy],moneyText(candidate.allocation),moneyText(candidate.net_worth),
      candidate.first_shortfall??"—",candidate.first_below_reserve??"—",
    ],0)));
    info.textContent="Выше варианты без дефицита, затем варианты с сохранением резерва.";
  } catch(error) {
    if(snapshot===current){
      info.dataset.error="";
      info.textContent=friendly(error,"Не удалось рассчитать суммы. Повторите попытку.");
    }
  } finally {button.disabled=false;}
});
