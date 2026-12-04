// Read-only daily overview. No new balance, valuation or forecast arithmetic.
import {formatMoney} from "./object-cards.js";
const panel=()=>document.getElementById("cabinet-view-today");
const el=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
const date=value=>new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(value);
const dayName=value=>new Intl.DateTimeFormat("ru",{day:"2-digit",month:"2-digit",year:"numeric",timeZone:"UTC"})
  .format(new Date(value+"T00:00:00Z"));
const money=formatMoney;
const nonzero=event=>!(/^-?0+(?:\.0+)?$/).test(String(event.amount.amount));
function link(href,label,action=false){
  const node=el("a",label,action?"secondary":"");node.href=href;return node;
}
function section(name,title){
  const node=el("section",undefined,"panel parameters stack");node.dataset.dailySection=name;node.append(el("h3",title));return node;
}
function empty(container,message){
  const node=el("p",message,"muted-copy");node.dataset.dailyEmpty="";container.append(node);
}
function failed(container,message){
  const node=el("p",message,"calendar-risk");node.dataset.dailyError="";container.append(node);
}
function line(container,label,value,metric){
  const row=el("p",undefined,"calendar-payment-line");
  if(metric)row.dataset.dailyMetric=metric;
  row.append(el("span",label),el("strong",value));container.append(row);
}
function renderCapital(outcome,asOf){
  const box=section("capital","Состояние финансов");
  const data=outcome.status==="fulfilled"?outcome.value:null;
  if(!data||data.date!==asOf||!Array.isArray(data.totals)){
    failed(box,"Не удалось получить сводку. Обновите обзор.");return box;
  }
  box.append(el("p","Учтённые остатки и оценки на "+dayName(data.date)+". Все участники.","muted-copy"));
  for(const row of data.totals){
    const currency=el("div",undefined,"stack");currency.dataset.dailyCurrency=row.currency;
    currency.append(el("h4",row.currency));
    const value=amount=>money({amount,currency:row.currency});
    line(currency,"Деньги на счетах",value(row.cash),"cash");
    line(currency,"Известный чистый капитал",value(row.net),"net");
    line(currency,"Активы",value(row.assets),"assets");
    line(currency,"Обязательства",value(row.debt),"debt");
    box.append(currency);
  }
  if(!data.totals.length)empty(box,"Пока нет данных об остатках и оценках. Добавьте счёт или объект.");
  if(data.missing||data.stale||data.legacy_non_cash_accounts){
    const note=el("p","Сводка неполная или требует актуализации: без оценки — "+data.missing+
      "; прежние оценки — "+data.stale+"; старые неденежные счета вне сводки — "+data.legacy_non_cash_accounts+".","calendar-risk");
    note.dataset.dailyIncomplete="";box.append(note);
  }
  box.append(el("p","Валюты не суммируются. Остатки на счетах не означают, что все деньги свободны для трат.","muted-copy"),
    link("#summary","Открыть подробную сводку"));
  return box;
}
function renderForecast(outcome,asOf,through){
  const box=section("forecast","Ближайшие 30 дней");
  const data=outcome.status==="fulfilled"?outcome.value:null;
  if(!data||data.as_of!==asOf||data.through!==through||!Array.isArray(data.forecast?.days)||!data.forecast?.closing){
    failed(box,"Не удалось получить прогноз. Обновите обзор.");return box;
  }
  box.append(el("p","Прогноз по введённым планам: "+dayName(asOf)+" — "+dayName(through)+". Это не фактические списания.","muted-copy"));
  const forecast=data.forecast;
  for(const [currency,closing] of Object.entries(forecast.closing)){
    const block=el("div",undefined,"stack");block.dataset.dailyCurrency=currency;
    block.append(el("h4",currency));
    line(block,"Остаток к концу периода",money(closing),"closing");
    line(block,"Минимум по общему остатку",money(forecast.minimum[currency]),"minimum");
    if(forecast.first_shortfall[currency])
      block.append(el("p","Дефицит общего остатка возможен с "+dayName(forecast.first_shortfall[currency]),"calendar-risk"));
    box.append(block);
  }
  const accounts=data.account_forecasts??[];
  const risks=accounts.filter(account=>account.shortfall).sort((a,b)=>
    a.shortfall.date.localeCompare(b.shortfall.date)||a.label.localeCompare(b.label));
  if(risks.length){
    const warning=el("div",undefined,"stack");warning.dataset.dailyRisks="";
    warning.append(el("h4","На отдельных счетах может не хватить денег"));
    for(const account of risks.slice(0,3)){
      const row=el("div",undefined,"calendar-account-risk stack");row.dataset.dailyAccount=account.account_id;
      row.append(el("strong",account.label),el("p","Нехватка "+money(account.shortfall.amount)+" · "+dayName(account.shortfall.date),"calendar-account-risk-amount"));
      warning.append(row);
    }
    if(risks.length>3)warning.append(el("p","Ещё счетов с риском: "+(risks.length-3),"muted-copy"));
    warning.append(el("p","Положительный общий остаток не гарантирует деньги на нужном счёте.","muted-copy"));
    box.append(warning);
  }else if(accounts.length){
    box.append(el("p","По введённым планам нехватка на отдельных счетах не выявлена.","muted-copy"));
  }
  const events=forecast.days.flatMap(day=>day.events.filter(nonzero).map(event=>({date:day.date,currency:day.currency,event})))
    .sort((a,b)=>a.date.localeCompare(b.date)||a.currency.localeCompare(b.currency));
  if(!Object.keys(forecast.closing).length)empty(box,"Нет денежных счетов и планов для прогноза.");
  else if(!events.length)empty(box,"На этот период нет неисполненных движений. Проверьте, все ли планы внесены.");
  else{
    const list=el("div",undefined,"stack");list.dataset.dailyEvents="";
    list.append(el("h4","Ближайшие платежи и поступления"));
    for(const {date,event} of events.slice(0,5)){
      line(list,dayName(date)+" · "+event.label,(event.direction==="out"?"−":"+")+money(event.amount));
    }
    if(events.length>5)list.append(el("p","Показано 5 из "+events.length+" движений.","muted-copy"));
    box.append(list);
  }
  for(const note of data.interest_notes??[])box.append(el("p",note,"muted-copy"));
  box.append(link("#calendar","Открыть финансовый календарь"));
  return box;
}
export function clearDaily(){panel().replaceChildren();}
export async function showDaily(api,active,reload){
  const now=new Date(),end=new Date(now.getFullYear(),now.getMonth(),now.getDate()+29);
  const asOf=date(now),through=date(end);
  const [capital,forecast]=await Promise.allSettled([
    api("/summary?"+new URLSearchParams({date:asOf})),
    api("/calendar?"+new URLSearchParams({as_of:asOf,through}))
  ]);
  if(!active())return;
  const heading=el("div",undefined,"panel-heading view-heading");
  const refresh=el("button","Обновить","secondary");refresh.id="daily-refresh";refresh.type="button";refresh.onclick=reload;
  heading.append(el("h2","Сегодня"),refresh);
  const actions=el("div",undefined,"loan-actions");
  actions.append(link("/cabinet/ledger","Операции и планы",true),link("#objects","Мои объекты",true));
  panel().replaceChildren(heading,actions,renderCapital(capital,asOf),renderForecast(forecast,asOf,through));
}
