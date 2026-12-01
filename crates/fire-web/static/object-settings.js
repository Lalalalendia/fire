import {loanTools} from "/loan-tools.js";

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
function eventRows(container,name,title,buttonText,columns,values) {
  const section=element("div");section.className="span stack";
  section.append(element("h3",title));
  const hidden=element("input");hidden.type="hidden";hidden.name=name;
  const list=element("div");list.className="stack";
  const add=element("button",buttonText);add.type="button";add.className="secondary";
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
  ],(terms.prepayments??[]).map(p=>[p.date,p.amount.amount,p.mode==="reduce_term"?"срок":"платёж"]));
  extras.append(element("p","Это плановые взносы. Сохраните изменения, чтобы пересчитать график."));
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
  model.addEventListener("change",toggle);basis.addEventListener("change",toggle);toggle();
}
export function renderFields(container, object) {
  container.replaceChildren();
  const terms=object.settings?.terms ?? {};
  const loan=["loan","mortgage"].includes(object.kind);
  const deposit=["deposit","savings"].includes(object.kind);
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
    container.append(element("p",["income","expense","property","other"].includes(object.kind)
      ?"Добавляйте фактические и плановые поступления и расходы ниже.":"Подключите соответствующий счёт или портфель ниже."));
    return;
  }
  field(container,"currency","Валюта",terms.principal?.currency??"RUB",currencies.map(c=>[c,c]));
  field(container,"principal",loan?"Сумма кредита / остаток основного долга":"Сумма вклада",terms.principal?.amount);
  field(container,"annual_percent","Годовая ставка, %",terms.annual_percent);
  if(loan) {
    const useYears=terms.months?terms.months%12===0:object.kind==="mortgage";
    field(container,"months","Оставшийся срок",terms.months?(useYears?terms.months/12:terms.months):"",null,"number");
    field(container,"term_unit","Единица срока",useYears?"years":"months",[["years","Лет"],["months","Месяцев"]]);
    field(container,"balance_on","Дата выдачи или остатка по выписке",object.settings?.balance_on,null,"date");
    field(container,"first_payment","Первый платёж после этой даты",terms.first_payment,null,"date");
    field(container,"kind","Тип платежа",terms.kind??"annuity",[["annuity","Аннуитетный (равные платежи)"],["equal_principal","Дифференцированный (платёж уменьшается)"]]);
    container.append(element("p","Для действующего кредита укажите основной долг по выписке без начисленных процентов. Для нового — сумму кредита и дату выдачи."));
    datedFields(container,object);
  } else {
    field(container,"start","Начало вклада",terms.start,null,"date");
    field(container,"maturity","Окончание вклада",terms.maturity,null,"date");
    field(container,"payment","Выплата процентов",terms.payment??"at_maturity",[["at_maturity","В конце срока"],["monthly_payout","Ежемесячная выплата"],["monthly_capitalization","Ежемесячная капитализация"]]);
    field(container,"day_count","База дней",terms.day_count??"actual_365_fixed",[["actual_365_fixed","365 дней"],["actual_by_calendar_year","365/366 по году"]]);
    if(object.kind==="savings") container.append(element("p","Пока поддерживается модель фиксированной суммы и ставки до выбранной даты, без пополнений и снятий."));
  }
}

export function readSettings(object, fields) {
  if(["loan","mortgage"].includes(object.kind)) {
    const months=Number(fields.months)*(fields.term_unit==="years"?12:1);
    if(!Number.isInteger(months)||months<1||months>600) throw new Error("Укажите срок от 1 до 600 месяцев.");
    if(fields.loan_model==="dated") {
      return {type:"dated_loan",balance_on:fields.balance_on,
        terms:datedEditor.input({...fields,months,issued_on:fields.balance_on},fields.currency)};
    }
    return {type:"loan",balance_on:fields.balance_on,terms:{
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

const fmt = money => money.amount+" "+money.currency;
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
const loanMoney=money=>{
  const [whole,fraction=""]=String(money.amount).split(".");
  const symbol=({RUB:"₽",USD:"$",EUR:"€"})[money.currency]??money.currency;
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,"\u00a0")+","+fraction.padEnd(2,"0")+" "+symbol;
};
function loanMetrics(container,entries) {
  const grid=element("div");grid.className="loan-metrics";
  for(const [label,value,detail] of entries){
    const item=element("div");item.className="loan-metric";
    item.append(element("small",label),element("strong",value));
    if(detail)item.append(element("small",detail));
    grid.append(item);
  }
  container.append(grid);
}
function disclosure(container,title) {
  const details=element("details");details.className="loan-disclosure";
  details.append(element("summary",title));container.append(details);return details;
}
export function renderResult(container,result,object=null) {
  container.replaceChildren();
  container.hidden=!result;
  if(!result) return;
  if(result.type==="loan") {
    const dated=result.calculation_model!=="monthly_rate";
    const terms=object?.settings?.terms??{};
    const today=new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(new Date());
    const future=result.payments.filter(p=>p.date>=today);
    const next=future[0];
    const balance=dated?result.outstanding_principal:terms.principal;
    const entries=[];
    if(balance)entries.push([dated?"Расчётный основной долг":"Исходный основной долг",loanMoney(balance),
      dated?"На "+result.as_of:object?.settings?.balance_on?"На "+object.settings.balance_on:""]);
    entries.push(["Ближайший платёж по графику",next?loanMoney(next.payment):"—",next?next.date:"Нет будущих платежей по графику"],
      ["Осталось платежей по датам",String(future.length),"Не подтверждение оплаты"]);
    container.append(element("h2","Обзор кредита"));
    loanMetrics(container,entries);
    const actions=element("div");actions.className="loan-actions";
    for(const [href,title] of [["#object-form","Изменить условия"],...(dated?[["#loan-prepayments","Досрочные платежи"]]:[])]){
      const link=element("a",title);link.href=href;link.className="secondary";
      link.addEventListener("click",()=>{
        const target=document.querySelector(href);
        const editor=target?.closest("details");if(editor)editor.open=true;
      });
      actions.append(link);
    }
    container.append(actions);
    const breakdown=disclosure(container,"Суммы и проценты по всему графику");
    breakdown.append(element("p","Всего платежей: "+loanMoney(result.total)),
      element("p","Проценты: "+loanMoney(result.interest)));
    if(dated)breakdown.append(element("p","Расчётные неуплаченные проценты на "+result.as_of+": "+loanMoney(result.accrued_interest)));
    const schedule=disclosure(container,"График платежей ("+result.payments.length+")");
    table(schedule,["Дата","Платёж","На основной долг","Проценты","Остаток"],
      result.payments.map(p=>[p.date,loanMoney(p.payment),loanMoney(p.principal),loanMoney(p.interest),loanMoney(p.remaining)]));
    if(dated){
      if(result.prepayments.length){
        const extras=disclosure(container,"Расчёт досрочных платежей ("+result.prepayments.length+")");
        table(extras,["Дата","Взнос","На проценты","На долг","Остаток долга","Неиспользованный бюджет"],
          result.prepayments.map(p=>[p.date,loanMoney(p.amount),loanMoney(p.paid_interest),loanMoney(p.paid_principal),loanMoney(p.remaining_principal),loanMoney(p.excess)]));
        extras.append(element("p","В календарь входят только суммы, направленные на погашение."));
      }
      const audit=disclosure(container,"Договорные даты начисления");
      table(audit,["По договору","Дата списания","Проценты по дату"],
        result.payments.map(p=>[p.scheduled_on,p.date,p.accrual_through]));
    }
  } else if(result.type==="manual_debt") {
    container.append(element("h2","Условия договора"),
      element("p","Ручной график по выписке. Условия сами по себе не создают обязательных платежей."));
  } else if(result.type==="margin") {
    container.append(element("h2","Начисления маржи"),element("p","За период: "+fmt(result.value.total)));
    table(container,["Дата","Долг","Начисление"],result.value.daily.map(row=>[row.date,fmt(row.debt),fmt(row.charged)]));
  } else {
    container.append(element("h2","График выплат"),
      element("p","Проценты за весь срок: "+fmt(result.value.interest_earned)),
      element("p","Капитализированные проценты не являются выплатой до возврата вклада."));
    table(container,["Дата","Сумма поступления"],result.value.payouts.map(([date,amount])=>[date,fmt(amount)]));
  }
}
