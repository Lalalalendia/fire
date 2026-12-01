const currencies = ["RUB","BYN","KZT","USD","EUR"];
const element = (tag, text) => {
  const node=document.createElement(tag);
  if(text!==undefined) node.textContent=text;
  return node;
};

function field(container, name, title, value, options = null, type = "text") {
  const label=element("label",title);
  const input=element(options ? "select" : "input");
  input.name=name;
  if(options) for(const [key,text] of options) input.append(new Option(text,key));
  else {input.type=type;if(type==="text") input.inputMode="decimal";}
  input.required=true;
  input.value=value ?? "";
  label.append(input);
  container.append(label);
}
function decimal(value) {
  const result=String(value).trim().replace(/\s/g,"").replace(",",".");
  if(!/^\d+(\.\d+)?$/.test(result)) throw new Error("Проверьте числовые поля.");
  return result;
}
const money=(value,currency)=>({amount:decimal(value),currency});
export function renderFields(container, object) {
  container.replaceChildren();
  const terms=object.settings?.terms ?? {};
  const loan=["loan","mortgage"].includes(object.kind);
  const deposit=["deposit","savings"].includes(object.kind);
  if(!loan&&!deposit) {
    container.append(element("p",["income","expense","property","other"].includes(object.kind)
      ?"Добавляйте фактические и плановые поступления и расходы ниже.":"Объект сохранён как черновик. Его специализированные параметры пока не подключены."));
    return;
  }
  field(container,"currency","Валюта",terms.principal?.currency??"RUB",currencies.map(c=>[c,c]));
  field(container,"principal",loan?"Основной долг на дату остатка":"Сумма вклада",terms.principal?.amount);
  field(container,"annual_percent","Годовая ставка, %",terms.annual_percent);
  if(loan) {
    field(container,"balance_on","Дата исходного остатка",object.settings?.balance_on,null,"date");
    field(container,"first_payment","Первый платёж",terms.first_payment,null,"date");
    field(container,"months","Количество оставшихся платежей",terms.months,null,"number");
    field(container,"kind","График",terms.kind??"annuity",[["annuity","Аннуитетный"],["equal_principal","Дифференцированный"]]);
    container.append(element("p","Модель: месячная ставка (годовая / 12). Первый платёж через 1–31 день. Нестандартные банковские условия пока не поддерживаются."));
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
    const months=Number(fields.months);
    if(!Number.isInteger(months)||months<1||months>600) throw new Error("Количество платежей: от 1 до 600.");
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
export function renderResult(container,result) {
  container.replaceChildren();
  container.hidden=!result;
  if(!result) return;
  if(result.type==="loan") {
    container.append(element("h2","График погашения"),
      element("p","Всего платежей: "+fmt(result.total)),
      element("p","Проценты за оставшийся срок: "+fmt(result.interest)));
    table(container,["Дата","Платёж","Основной долг","Проценты","Остаток"],
      result.payments.map(p=>[p.date,fmt(p.payment),fmt(p.principal),fmt(p.interest),fmt(p.remaining)]));
  } else {
    container.append(element("h2","График выплат"),
      element("p","Проценты за весь срок: "+fmt(result.value.interest_earned)),
      element("p","Капитализированные проценты не являются выплатой до возврата вклада."));
    table(container,["Дата","Сумма поступления"],result.value.payouts.map(([date,amount])=>[date,fmt(amount)]));
  }
}
