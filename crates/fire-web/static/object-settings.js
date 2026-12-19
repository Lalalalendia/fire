import {cabinetDay as cabinetToday} from "./cabinet-date.js";
import {loanTools,parseLoanPrepayment} from "./loan-tools.js";
import {formatMoney as loanMoney, metricGrid as loanMetrics, nextLoanMovement} from "./object-cards.js";
import {renderLoanCurve} from "./object-loan-chart.js";

const currencies = ["RUB","BYN","KZT","USD","EUR"];
const element = (tag, text) => {
  const node=document.createElement(tag);
  if(text!==undefined) node.textContent=text;
  return node;
};

function field(container, name, title, value, options = null, type = "text", required = true) {
  const label=element("label",title);
  const input=element(options ? "select" : type==="textarea" ? "textarea" : "input");
  input.name=name;
  if(options) for(const [key,text] of options) input.append(new Option(text,key));
  else if(type==="textarea"){input.rows=3;label.className="span";}
  else {input.type=type;if(type==="text") input.inputMode="decimal";}
  input.required=required;
  input.value=value ?? "";
  label.append(input);
  container.append(label);
  return input;
}
// Keep the accessible name separate from the contextual description.
function fieldHelp(input, message="") {
  const label=input.parentElement, title=element("span",label.firstChild.textContent);
  title.id="terms-"+input.name+"-label";
  label.firstChild.replaceWith(title);
  const help=element("small",message);
  help.id="terms-"+input.name+"-help";
  help.className="muted-copy";
  label.append(help);
  input.setAttribute("aria-labelledby",title.id);
  input.setAttribute("aria-describedby",help.id);
  return help;
}
function decimal(value) {
  const result=String(value).trim().replace(/\s/g,"").replace(",",".");
  if(!/^\d+(\.\d+)?$/.test(result)) throw new Error("Проверьте числовые поля.");
  return result;
}
const money=(value,currency)=>({amount:decimal(value),currency});
const rows=value=>value.split("\n").map(line=>line.trim()).filter(Boolean).map(line=>line.split(";").map(cell=>cell.trim()));
// The guest and stored-object editors share the same dated-loan field
// definitions and input parser. Example defaults are never copied here.
const datedEditor=loanTools({money,decimal,rows})["loan-schedule"];
// Use ordinary date/amount/select controls instead of requiring a text format.
const eventDrafts=new WeakMap();
function eventRows(container,name,title,buttonText,columns,values) {
  const section=element("div");section.className="span stack";
  section.append(element("h3",title));
  const hidden=element("input");hidden.type="hidden";hidden.name=name;
  const list=element("div");list.className="stack";
  const add=element("button",buttonText);add.type="button";add.className="secondary";add.dataset.addEvent=name;
  section.append(hidden,list,add);container.append(section);
  const items=[];
  function sync() {
    hidden.value=items.map(item=>item.inputs.map(input=>input.value).join(";")).join("\n");
  }
  function append(values=[],focus=false) {
    const row=element("div");row.className="event-editor grid";
    const inputs=columns.map(([label,type,options,defaultValue],i)=>{
      const input=field(row,"",label,values[i]??defaultValue??"",options??null,type);
      input.removeAttribute("name");return input;
    });
    const remove=element("button","Удалить");remove.type="button";remove.className="secondary span";
    const item={row,inputs};items.push(item);
    row.append(remove);list.append(row);
    row.addEventListener("input",sync);row.addEventListener("change",sync);
    remove.addEventListener("click",()=>{
      items.splice(items.indexOf(item),1);row.remove();sync();add.focus();
    });
    sync();if(focus)inputs[0].focus();
  }
  eventDrafts.set(hidden,raw=>{
    items.length=0;list.replaceChildren();
    for(const text of raw.split("\n").filter(Boolean))append(text.split(";"));
    sync();
  });
  for(const value of values)append(value);
  add.addEventListener("click",()=>append([],true));
}
function datedFields(container,object) {
  const terms=object.settings?.terms??{},calendar=terms.calendar??{};
  const selected=object.settings?.type==="loan"?"monthly":"dated";
  const extras=element("fieldset");extras.className="grid span loan-events";extras.id="loan-prepayments";
  eventRows(extras,"prepayments","Досрочное погашение","+ Добавить досрочный платёж",[
    ["Дата","date"],["Сумма","text"],
    ["Что уменьшить","select",[["срок","Срок кредита"],["платёж","Ежемесячный платёж"]],"срок"],
    ["Статус","select",[["recorded","Внесён"],["planned","Запланирован"]],"planned"],
  ],(terms.prepayments??[]).map(p=>[p.date,p.amount.amount,p.mode==="reduce_term"?"срок":"платёж",p.status??"planned"]));
  extras.append(element("p","Внесённые платежи учитываются при оценке остатка. Запланированные — в условном прогнозе. Фактические списания сверяются в общем календаре."));
  container.append(extras);

  const advanced=element("details");advanced.className="span loan-advanced";
  advanced.append(element("summary","Расширенные условия договора"));
  const grid=element("div");grid.className="grid";
  const model=field(grid,"loan_model","Как начисляются проценты",selected,[
    ["dated","По фактическим дням"],["monthly","По месячной ставке"]]);
  const dated=element("fieldset");dated.className="grid span";
  const basis=field(dated,"day_count","Дней в году для расчёта",
    terms.day_count??"actual_by_calendar_year",datedEditor.fields.find(f=>f[0]==="day_count")[5]);
  const values={
    payment_day:terms.payment_day??"",as_of:terms.as_of??"",
    monthly_anchor:calendar.monthly_anchor??"first_payment",
    convention:calendar.convention??"unadjusted",accrual_cutoff:calendar.accrual_cutoff??"debit_date",
    holidays:(calendar.holidays??[]).join("\n"),extra_working_days:(calendar.extra_working_days??[]).join("\n"),
  };
  for(const [name,title,type,,optional,options] of [...datedEditor.fields,...datedEditor.calendarFields]){
    if(!Object.hasOwn(values,name))continue;
    field(dated,name,name==="as_of"?"Рассчитать остаток на дату":name==="monthly_anchor"?"Если число платежа не указано":title,
      values[name],options??null,type,!optional);
  }
  eventRows(dated,"rate_changes","Изменения ставки","+ Добавить изменение ставки",[
    ["Дата начала","date"],["Новая ставка, %","text"],
  ],(terms.rate_changes??[]).map(r=>[r.effective_on,r.annual_percent]));
  eventRows(dated,"day_changes","Изменения дня платежа","+ Добавить изменение даты",[
    ["Дата вступления","date"],["Новое число месяца","number"],
  ],(calendar.day_changes??[]).map(r=>[r.effective_on,r.day]));
  grid.append(dated);advanced.append(grid);container.append(advanced);
  advanced.addEventListener("invalid",()=>{advanced.open=true;},true);
  const note=element("p");note.className="span";container.append(note);
  function toggle() {
    const enabled=model.value==="dated";
    dated.disabled=!enabled;dated.hidden=!enabled;
    extras.disabled=!enabled;extras.hidden=!enabled;
    note.textContent=enabled
      ?(basis.value==="actual_365_fixed"?"Расчёт по фактическим дням, база 365.":"Расчёт по фактическим дням, база 365/366.")+" Проверьте условия договора. График — прогноз, не подтверждение оплат."
      :"Расчёт по месячной ставке (годовая / 12). Досрочные взносы и дополнительные календарные условия доступны в модели по фактическим дням.";
  }
  model.addEventListener("change",()=>{
    if(model.value==="monthly"&&object.settings?.type==="dated_loan"){
      model.value="dated";
      note.textContent="Для сохранённого датированного договора нельзя менять расчётную модель. Создайте отдельный объект для месячной модели.";
      return;
    }
    if(model.value==="monthly"&&[...extras.querySelectorAll(".event-editor"),...dated.querySelectorAll(".event-editor")].length){
      model.value="dated";
      note.textContent="Сначала удалите введённые события, если нужен расчёт по месячной ставке.";
      return;
    }
    toggle();
  });basis.addEventListener("change",toggle);toggle();
}
export function renderFields(container, object) {
  container.replaceChildren();
  const terms=object.settings?.terms ?? {};
  const loan=["loan","mortgage"].includes(object.kind);
  const deposit=["deposit","savings"].includes(object.kind);
  if(object.kind==="savings"&&(!object.settings||object.settings.type==="daily_savings"))return;
  if(["credit_card","installment"].includes(object.kind)) {
    const s=object.settings??{};
    field(container,"currency","Валюта",s.currency??"RUB",currencies.map(c=>[c,c]));
    field(container,"limit","Лимит / исходная сумма",s.limit,null,"text",false);
    field(container,"annual_percent","Годовая ставка, %",s.annual_percent,null,"text",false);
    field(container,"minimum_payment","Минимальный платёж",s.minimum_payment,null,"text",false);
    field(container,"due_on","Дата платежа",s.due_on,null,"date",false);
    field(container,"grace_until","Льготный период до",s.grace_until,null,"date",false);
    container.append(element("p","Условия сохраняются справочно. Внесите фактический остаток долга и платежи по банковской выписке. Ставка не заменяет банковский график."));
    return;
  }
  if(object.kind==="margin") {
    const tariff=terms.tariffs?.[0], tier=tariff?.tiers?.[0], fixed=tier?.charge?.by==="fixed_per_day";
    field(container,"currency","Валюта",object.margin_link?.currency??terms.currency??"RUB",currencies.map(c=>[c,c]));
    if(object.margin_link)container.querySelector('[name="currency"]').disabled=true;
    field(container,"start","Начало периода",terms.start,null,"date");
    field(container,"end","Конец периода (включительно)",terms.end,null,"date");
    field(container,"debt","Постоянный долг",terms.balances?.[0]?.debt?.amount);
    field(container,"free_limit","Бесплатный порог",tariff?.free_limit?.amount??"0");
    field(container,"charge_type","Тариф",fixed?"fixed_per_day":"annual_percent",[["annual_percent","Годовой процент"],["fixed_per_day","Сумма за день"]]);
    field(container,"charge","Значение тарифа",fixed?tier.charge.value.amount:tier?.charge?.value);
    field(container,"day_basis","Дней в году",String(tariff?.day_basis??365),[["360","360"],["365","365"],["366","366"]]);
    field(container,"charge_on_excess","База начисления",tariff?.charge_on_excess?"yes":"no",[["no","Весь долг"],["yes","Сверх порога"]]);
    field(container,"charge_weekends","Начисление в выходные",tariff?.charge_weekends===false?"no":"yes",[["yes","Да"],["no","Нет"]]);
    container.append(element("p",object.margin_link
      ?"Расчёт начислений. Для семейного капитала отдельно укажите подтверждённый остаток долга по брокерской выписке. Риск и доступный лимит пока неизвестны."
      :"Расчёт начислений с постоянным остатком и одним тарифом. Даты списаний задаются отдельно, по условиям брокера."));
    return;
  }
  if(!loan&&!deposit) {
    if(object.kind==="cash")return;
    container.append(element("p",["income","expense","property","other"].includes(object.kind)
      ?"Добавляйте фактические и плановые поступления и расходы ниже.":"Подключите соответствующий счёт или портфель ниже."));
    return;
  }
  let origin, originHelp;
  if(loan) {
    const choices=[["original","С даты выдачи кредита"],["statement","С остатка по банковской выписке"]];
    if(object.settings&&!object.settings.loan_origin)choices.push(["unspecified","Сохранённые исходные данные"]);
    else if(object.settings?.loan_origin==="unspecified")choices.push(["unspecified","Сохранённые исходные данные"]);
    origin=field(container,"loan_origin","С какого момента вести учёт?",object.settings?.loan_origin??(object.settings?"unspecified":"original"),choices);
    origin.parentElement.classList.add("span");
    originHelp=fieldHelp(origin);
    originHelp.setAttribute("aria-live","polite");
  }
  field(container,"currency","Валюта",terms.principal?.currency??"RUB",currencies.map(c=>[c,c]));
  const principal=field(container,"principal",loan?"Первоначальная сумма кредита":"Сумма вклада",terms.principal?.amount);
  const rate=field(container,"annual_percent","Годовая ставка, %",terms.annual_percent);
  if(loan) {
    const useYears=terms.months?terms.months%12===0:object.kind==="mortgage";
    const months=field(container,"months","Первоначальный срок",terms.months?(useYears?terms.months/12:terms.months):"",null,"number");
    const unit=field(container,"term_unit","Единица срока",useYears?"years":"months",[["years","Лет"],["months","Месяцев"]]);
    months.min="1";months.step="1";
    const date=field(container,"balance_on","Дата выдачи",object.settings?.balance_on,null,"date");
    const first=field(container,"first_payment","Дата первого платежа",terms.first_payment,null,"date");
    field(container,"kind","Тип платежа",terms.kind??"annuity",[["annuity","Аннуитетный (равные платежи)"],["equal_principal","Дифференцированный (платёж уменьшается)"]]);
    const principalHelp=fieldHelp(principal), termHelp=fieldHelp(months), firstHelp=fieldHelp(first);
    function relabel(input,label){input.parentElement.firstChild.textContent=label;}
    function describe(){
      const original=origin.value==="original",statement=origin.value==="statement";
      relabel(principal,original?"Первоначальная сумма кредита":statement?"Основной долг по выписке":"Исходная сумма основного долга");
      relabel(rate,original?"Первоначальная ставка, % годовых":"Ставка на дату начала учёта, % годовых");
      relabel(months,original?"Первоначальный срок":"Оставшийся срок");
      relabel(date,original?"Дата выдачи":statement?"Дата остатка по выписке":"Дата начала учёта");
      relabel(first,original?"Дата первого платежа":"Первый платёж после начала учёта");
      originHelp.textContent=original
        ?"Выберите, если хотите вести кредит с даты выдачи и знаете историю изменений и досрочных платежей."
        :statement?"Выберите, если начинаете с действующего кредита. События до даты выписки повторно не вносите."
        :"Сохранённые исходные данные старого объекта. Сверьте их с договором перед изменением режима.";
      principalHelp.textContent=original
        ?"Сумма, выданная банком по первоначальному договору."
        :"Только основной долг, без ранее начисленных процентов.";
      termHelp.textContent=original?"Срок по первоначальному договору.":"Оставшийся срок на дату начала учёта.";
      firstHelp.textContent=original
        ?"Первый регулярный платёж по договору."
        :"Ближайший регулярный платёж после даты начала учёта.";
    }
    function limit(){months.max=unit.value==="years"?"50":"600";}
    origin.addEventListener("change",describe);unit.addEventListener("change",limit);
    describe();limit();
    datedFields(container,object);
  } else {
    field(container,"start","Начало вклада",terms.start,null,"date");
    field(container,"maturity","Окончание вклада",terms.maturity,null,"date");
    const payment=field(container,"payment","Как банк выплачивает проценты?",terms.payment??"at_maturity",[["at_maturity","В конце срока"],["monthly_payout","Ежемесячная выплата"],["monthly_capitalization","Ежемесячная капитализация"]]);
    const paymentHelp=fieldHelp(payment);
    paymentHelp.setAttribute("aria-live","polite");
    function describePayment(){
      paymentHelp.textContent={
        at_maturity:"Проценты выплачиваются в конце срока вклада.",
        monthly_payout:"Проценты выплачиваются отдельно, сумма вклада не увеличивается.",
        monthly_capitalization:"Проценты прибавляются к сумме вклада; затем на них тоже начисляются проценты."
      }[payment.value]??"";
    }
    payment.addEventListener("change",describePayment);describePayment();
    const advanced=disclosure(container,"Расширенные условия вклада");
    advanced.classList.add("span");
    field(advanced,"day_count","База начисления процентов",terms.day_count??"actual_365_fixed",[["actual_365_fixed","365 дней"],["actual_by_calendar_year","365/366 по году"]]);
    advanced.append(element("p","Сверьте правило начисления с договором. Проценты за неполный период зависят от календарной базы."));
    if(object.kind==="savings") container.append(element("p","Пока поддерживается модель фиксированной суммы и ставки до выбранной даты, без пополнений и снятий."));
  }
}

// Keep the other panel's draft in the current page; never send it as part of this save.
export function loanDraft(form,mode){
  return Object.fromEntries([...new FormData(form)].filter(([name])=>mode==="terms"?name==="prepayments":name!=="prepayments"));
}
export function restoreLoanDraft(form,draft){
  for(const [name,value] of Object.entries(draft)){
    const input=form.elements.namedItem(name);
    if(!input)continue;
    const restore=eventDrafts.get(input);
    if(restore)restore(value);
    else if(input.value!==value){
      input.value=value;
      input.dispatchEvent(new Event("change",{bubbles:true}));
    }
  }
}
export function validateLoanSection(form,mode) {
  for(const input of form.querySelectorAll("input,select,textarea")){
    const prepayment=Boolean(input.closest("#loan-prepayments"));
    if(prepayment===(mode==="prepayments")&&input.willValidate&&!input.reportValidity())return false;
  }
  return true;
}
export function readLoanSection(object,fields,mode) {
  if(mode==="prepayments"){
    if(object.settings?.type!=="dated_loan")throw Error("Сначала сохраните условия кредита.");
    const terms=object.settings.terms,amount=terms.principal.currency;
    const prepayments=rows(fields.prepayments??"").map(([date,sum,method,status])=>({
      ...parseLoanPrepayment([date,sum,method],amount,money),status:status??"planned"
    }));
    return {...object.settings,terms:{...terms,prepayments}};
  }
  const settings=readSettings(object,{...fields,prepayments:""});
  if(settings.type==="dated_loan")settings.terms.prepayments=object.settings?.terms.prepayments??[];
  return settings;
}
export function readSettings(object, fields) {
  if(object.kind==="savings"&&(!object.settings||object.settings.type==="daily_savings"))return object.settings??null;
  if(["loan","mortgage"].includes(object.kind)) {
    const months=Number(fields.months)*(fields.term_unit==="years"?12:1);
    if(!Number.isInteger(months)||months<1||months>600) throw new Error("Укажите срок от 1 до 600 месяцев.");
    const origin=fields.loan_origin==="unspecified"&&!object.settings?.loan_origin?{}:{loan_origin:fields.loan_origin};
    if(fields.loan_model==="dated") {
      const events=rows(fields.prepayments);
      const terms=datedEditor.input({...fields,months,issued_on:fields.balance_on,
        prepayments:events.map(row=>row.slice(0,3).join(";")).join("\n")},fields.currency);
      terms.prepayments=terms.prepayments.map((p,i)=>({...p,status:events[i][3]??"planned"}));
      return {type:"dated_loan",...origin,balance_on:fields.balance_on,terms};
    }
    return {type:"loan",...origin,balance_on:fields.balance_on,terms:{
      principal:money(fields.principal,fields.currency), annual_percent:decimal(fields.annual_percent),
      first_payment:fields.first_payment,months,kind:fields.kind,
    }};
  }
  if(["deposit","savings"].includes(object.kind)) {
    return {type:"deposit",terms:{principal:money(fields.principal,fields.currency),
      annual_percent:decimal(fields.annual_percent),start:fields.start,maturity:fields.maturity,
      payment:fields.payment,day_count:fields.day_count}};
  }
  if(["credit_card","installment"].includes(object.kind)) {
    const optional=name=>fields[name]?.trim()?decimal(fields[name]):null;
    return {type:"manual_debt",currency:fields.currency,limit:optional("limit"),annual_percent:optional("annual_percent"),
      minimum_payment:optional("minimum_payment"),due_on:fields.due_on||null,grace_until:fields.grace_until||null};
  }
  if(object.kind==="margin") {
    const c=object.margin_link?.currency??fields.currency, start=fields.start;
    const value=fields.charge_type==="fixed_per_day"?money(fields.charge,c):decimal(fields.charge);
    return {type:"margin",terms:{start,end:fields.end,currency:c,balances:[{date:start,debt:money(fields.debt,c)}],
      tariffs:[{effective_from:start,free_limit:money(fields.free_limit,c),charge_on_excess:fields.charge_on_excess==="yes",
        day_basis:Number(fields.day_basis),charge_weekends:fields.charge_weekends==="yes",
        tiers:[{from_debt:money("0",c),charge:{by:fields.charge_type,value}}]}],collateral:[]}};
  }
  return object.settings;
}

const fmt = loanMoney;
function table(container, headers, rows) {
  const scroll=element("div");scroll.className="scroll";
  const table=element("table"), head=element("thead"), tr=element("tr");
  for(const name of headers) tr.append(element("th",name));
  head.append(tr);table.append(head);
  const body=element("tbody");
  for(const values of rows) {
    const row=element("tr");
    for(const value of values) row.append(element("td",value));
    body.append(row);
  }
  table.append(body);scroll.append(table);container.append(scroll);
}
function disclosure(container,title) {
  const details=element("details");details.className="loan-disclosure";
  details.append(element("summary",title));container.append(details);return details;
}
function contractActions(container,object,entries) {
  if(object?.archived)return;
  const actions=element("div");actions.className="loan-actions";
  for(const [href,title] of entries){
    const link=element("a",title);link.href=href;link.className="secondary";
    link.addEventListener("click",event=>{
      const target=document.querySelector(href);
      const editor=target?.closest("details");if(editor)editor.open=true;
      if(href==="#loan-prepayments"&&target){
        event.preventDefault();
        const incomplete=target.querySelector(".event-editor :invalid");
        if(incomplete)incomplete.focus();
        else target.querySelector('[data-add-event="prepayments"]')?.click();
      }
    });
    actions.append(link);
  }
  container.append(actions);
}
export function renderResult(container,result,object=null) {
  container.replaceChildren();
  container.hidden=!result||result.type==="daily_savings";
  if(container.hidden) return;
  if(result.type==="loan") {
    const dated=result.calculation_model!=="monthly_rate";
    const terms=object?.settings?.terms??{};
    const today=cabinetToday();
    const future=result.payments.filter(p=>p.date>=today);
    const next=nextLoanMovement(result,today);
    const history=dated?result.history:null;
    const balance=dated?(history?.estimated_principal??result.outstanding_principal):terms.principal;
    const entries=[];
    if(balance)entries.push([dated?"Расчётный основной долг":"Исходный основной долг",loanMoney(balance),
      dated?"На "+(history?.as_of??result.as_of)+(history?" · внесённые взносы":""):object?.settings?.balance_on?"На "+object.settings.balance_on:""]);
    entries.push(["Ближайший платёж по прогнозу",next?loanMoney(next.payment):"—",next?next.date+(next.kind==="extra"?" · досрочный взнос":" · регулярный"):"Нет будущих платежей по графику"],
      ["Осталось регулярных платежей",String(future.length),"Не подтверждение оплаты"]);
    container.append(element("h2","Обзор кредита"));
    loanMetrics(container,entries);
    contractActions(container,object,[...(dated?[["#loan-prepayments","Добавить досрочный платёж"]]:[]),
      ["#object-valuation","Сверить остаток по выписке"],
      ["#object-schedule",object?.schedule_binding?"Настроить календарь":"Включить в календарь"],
      ["#object-form","Изменить условия"]]);
    if(history){
      const summary=element("p");
      summary.textContent="Оценка предполагает исполнение обычного графика. Это не остаток, подтверждённый банком.";
      container.append(summary);
      loanMetrics(container,[
        ["Ожидаемая дата погашения",history.forecast_payoff_on??"—","С учётом всех запланированных взносов"],
        ["Расчётная экономия",loanMoney(history.recorded_interest_savings),"По внесённым взносам"],
        ["Прогноз экономии",loanMoney(history.forecast_interest_savings),"По всем взносам с начала учёта"],
      ]);
      if(history.overdue_count)container.append(element("p","Неподтверждённых взносов в прошлом: "+history.overdue_count+". Уточните их статус. Они включены только в условный прогноз."));
      renderLoanCurve(container,history);
    }
    const breakdown=disclosure(container,"Суммы и проценты по всему графику");
    breakdown.append(element("p","Всего платежей: "+loanMoney(result.total)),
      element("p","Проценты: "+loanMoney(result.interest)));
    if(dated)breakdown.append(element("p","Расчётные неуплаченные проценты на "+result.as_of+": "+loanMoney(history?.estimated_interest??result.accrued_interest)));
    if(history)breakdown.append(element("p","Проценты без досрочных взносов: "+loanMoney(history.baseline_interest)),
      element("p","Проценты в будущих платежах по условному графику: "+loanMoney(history.forecast_future_interest)));
    const schedule=disclosure(container,"График платежей ("+result.payments.length+")");
    const deferred=result.payments.some(p=>p.remaining_interest);
    if(deferred)container.append(element("p","В отдельных периодах аннуитет меньше начисленных процентов. Прогноз переносит непокрытые проценты отдельно от основного долга, без капитализации. Сверьте этот порядок с договором банка."));
    table(schedule,["Дата","Платёж","На основной долг","На проценты","Остаток долга",...(deferred?["Перенесённые проценты"]:[])],
      result.payments.map(p=>[p.date,loanMoney(p.payment),loanMoney(p.principal),loanMoney(p.interest),loanMoney(p.remaining),...(deferred?[loanMoney(p.remaining_interest??{amount:"0",currency:p.payment.currency})]:[])]));
    if(dated){
      if(result.prepayments.length){
        const extras=disclosure(container,"Расчёт досрочных платежей ("+result.prepayments.length+")");
        table(extras,["Дата","Статус","Взнос","На проценты","На долг","Остаток долга","Неиспользованный бюджет"],
          result.prepayments.map((p,i)=>[p.date,history?.event_statuses[i]==="recorded"?"Внесён":"Запланирован",loanMoney(p.amount),loanMoney(p.paid_interest),loanMoney(p.paid_principal),loanMoney(p.remaining_principal),loanMoney(p.excess)]));
        extras.append(element("p","Распределение сумм рассчитано по условному графику. В календарь входят только суммы, направленные на погашение."));
      }
      const audit=disclosure(container,"Договорные даты начисления");
      table(audit,["По договору","Дата списания","Проценты по дату"],
        result.payments.map(p=>[p.scheduled_on,p.date,p.accrual_through]));
    }
  } else if(result.type==="manual_debt") {
    container.append(element("h2","Условия договора"),
      element("p","Ручной график по выписке. Условия сами по себе не создают обязательных платежей."));
    const s=object?.settings??{}, money=amount=>loanMoney({amount,currency:s.currency});
    loanMetrics(container,[
      [object?.kind==="credit_card"?"Кредитный лимит":"Исходная сумма",s.limit==null?"—":money(s.limit)],
      ["Годовая ставка",s.annual_percent==null?"—":s.annual_percent+"%"],
      ["Минимальный платёж",s.minimum_payment==null?"—":money(s.minimum_payment),s.due_on?"Дата платежа: "+s.due_on:"Дата не указана"],
      ["Льготный период до",s.grace_until??"—"],
    ]);
  } else if(result.type==="margin") {
    container.append(element("h2","Начисления маржи"),element("p","За период: "+fmt(result.value.total)));
    table(container,["Дата","Долг","Начисление"],result.value.daily.map(row=>[row.date,fmt(row.debt),fmt(row.charged)]));
  } else if(result.type==="deposit") {
    const terms=object?.settings?.terms??{};
    const entries=[];
    if(result.current&&result.as_of<terms.maturity){
      entries.push(["Расчётная сумма с процентами",loanMoney(result.current.locked_value),"На "+result.as_of],
        ["Начисленные проценты по графику",loanMoney(result.current.interest_earned),"На "+result.as_of]);
    }else if(terms.principal){
      entries.push(["Первоначальная сумма",loanMoney(terms.principal),"На "+terms.start]);
      entries.push(["Срок по договору",result.as_of>=terms.maturity?"Завершён":"Ещё не начался",terms.maturity]);
    }
    entries.push(["Проценты за весь срок",loanMoney(result.value.interest_earned),"Расчёт по условиям договора"]);
    if(terms.maturity)entries.push(["Дата окончания",terms.maturity]);
    if(result.next_payout)entries.push(["Ближайшее поступление по графику",loanMoney(result.next_payout[1]),result.next_payout[0]]);
    container.append(element("h2","Обзор вклада"));
    loanMetrics(container,entries);
    container.append(element("p","Расчёт по договору не подтверждает фактический остаток, выплату или продление вклада. Капитализация не является денежным поступлением до выплаты."));
    contractActions(container,object,[["#object-valuation","Указать остаток по выписке"],
      ["#object-schedule",object?.schedule_binding?"Настроить календарь":"Включить в календарь"],
      ["#object-form","Изменить условия"]]);
    const schedule=disclosure(container,"График выплат ("+result.value.payouts.length+")");
    table(schedule,["Дата","Сумма поступления"],result.value.payouts.map(([date,amount])=>[date,loanMoney(amount)]));
  }
}
