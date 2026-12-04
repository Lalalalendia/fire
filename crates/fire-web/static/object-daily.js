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
  const currencies=el("div",undefined,"daily-currencies");
  for(const row of data.totals){
    const currency=el("div",undefined,"daily-currency stack");currency.dataset.dailyCurrency=row.currency;
    currency.append(el("h4",row.currency));
    const metrics=el("div",undefined,"daily-metrics");
    const value=amount=>money({amount,currency:row.currency});
    line(metrics,"Деньги на счетах",value(row.cash),"cash");
    line(metrics,"Известный чистый капитал",value(row.net),"net");
    line(metrics,"Активы",value(row.assets),"assets");
    line(metrics,"Обязательства",value(row.debt),"debt");
    currency.append(metrics);currencies.append(currency);
  }
  if(data.totals.length)box.append(currencies);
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
function forecastData(outcome,asOf,through){
  const data=outcome.status==="fulfilled"?outcome.value:null;
  return data&&data.as_of===asOf&&data.through===through&&Array.isArray(data.forecast?.days)&&
    data.forecast.closing&&data.forecast.minimum&&data.forecast.first_shortfall?data:null;
}
function renderAttention(data){
  if(!data){
    const box=section("attention","Риски пока неизвестны");
    failed(box,"Прогноз недоступен. Нельзя проверить, хватит ли денег на ближайшие платежи.");
    return box;
  }
  const pooled=Object.entries(data.forecast.first_shortfall).filter(([,on])=>on)
    .sort((a,b)=>a[1].localeCompare(b[1]));
  const risks=(data.account_forecasts??[]).filter(account=>account.shortfall).sort((a,b)=>
    a.shortfall.date.localeCompare(b.shortfall.date)||a.label.localeCompare(b.label));
  if(!risks.length&&!pooled.length)return null;
  const box=section("attention","Требуется внимание");
  for(const [currency,on] of pooled)
    box.append(el("p","Дефицит общего остатка "+currency+" возможен с "+dayName(on),"calendar-risk"));
  if(risks.length){
    const warning=el("div",undefined,"stack");warning.dataset.dailyRisks="";
    warning.append(el("h4","На отдельных счетах может не хватить денег"));
    for(const account of risks.slice(0,3)){
      const row=el("div",undefined,"calendar-account-risk stack");row.dataset.dailyAccount=account.account_id;
      row.append(el("strong",account.label),el("p","Нехватка "+money(account.shortfall.amount)+" · "+dayName(account.shortfall.date),"calendar-account-risk-amount"));
      warning.append(row);
    }
    if(risks.length>3)warning.append(el("p","Ещё счетов с риском: "+(risks.length-3),"muted-copy"));
    warning.append(el("p","Положительный общий остаток не гарантирует деньги на нужном счёте.","muted-copy"));box.append(warning);
  }
  box.append(link("#calendar","Проверить даты и счета платежей"));
  return box;
}
function renderForecast(outcome,asOf,through){
  const box=section("forecast","Ближайшие 30 дней");
  const data=forecastData(outcome,asOf,through);
  if(!data){
    failed(box,"Не удалось получить прогноз. Обновите обзор.");return box;
  }
  box.append(el("p","Прогноз по введённым планам: "+dayName(asOf)+" — "+dayName(through)+". Это не фактические списания.","muted-copy"));
  const forecast=data.forecast;
  for(const [currency,closing] of Object.entries(forecast.closing)){
    const block=el("div",undefined,"stack");block.dataset.dailyCurrency=currency;
    block.append(el("h4",currency));
    line(block,"Остаток к концу периода",money(closing),"closing");
    line(block,"Минимум по общему остатку",money(forecast.minimum[currency]),"minimum");
    box.append(block);
  }
  const accounts=data.account_forecasts??[];
  if(accounts.length&&!accounts.some(account=>account.shortfall))
    box.append(el("p","По введённым планам нехватка на отдельных счетах не выявлена.","muted-copy"));
  renderDailyGraph(box,data);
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
// The forecast is sparse: event days contain exact opening, lowest and closing.
// On days without events the previous closing amount carries forward unchanged.
const svgNode=(tag,attrs)=>{
  const node=document.createElementNS("http://www.w3.org/2000/svg",tag);
  for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));
  return node;
};
const utc=value=>Date.parse(value+"T00:00:00Z");
function dailyPoints(data,currency){
  const {forecast,as_of,through}=data;
  const source=forecast.days.filter(row=>row.currency===currency);
  const opening=source[0]?.opening??forecast.closing[currency];
  const byDate=new Map(source.map(row=>[row.date,row]));
  const days=[];
  let previous=opening;
  for(let t=utc(as_of);t<=utc(through);t+=86400000){
    const date=new Date(t).toISOString().slice(0,10), row=byDate.get(date);
    const point=row??{date,opening:previous,lowest:previous,closing:previous};
    days.push(point);previous=point.closing;
  }
  return {opening,days};
}
function renderDailyGraph(container,data){
  const currencies=Object.keys(data.forecast.closing);
  if(!currencies.length)return;
  const section=el("section",undefined,"loan-chart stack daily-chart");
  section.dataset.dailyChart="";
  section.append(el("h4","Как изменится остаток"),
    el("p","Точка в начале — фактический остаток на начало прогноза. Пунктир — прогноз на конец дня; вертикальные отметки показывают более низкий остаток внутри дня.","muted-copy"));
  const label=el("label","Валюта графика"),select=el("select");select.id="daily-chart-currency";
  select.append(...currencies.map(currency=>new Option(currency,currency)));
  select.value=currencies.includes("RUB")?"RUB":currencies[0];label.append(select);
  label.hidden=currencies.length===1;
  const plot=el("div",undefined,"stack");section.append(label,plot);
  const dateLabel=el("label","Остаток на выбранную дату"),input=el("input");
  input.type="date";input.id="daily-chart-date";input.min=data.as_of;input.max=data.through;
  input.value=data.as_of;dateLabel.append(input);
  const values=el("div",undefined,"daily-metrics");
  values.setAttribute("aria-live","polite");
  const fields={};
  for(const [key,title] of [["opening","Остаток в начале дня"],["closing","Прогноз к концу дня"],["lowest","Минимум внутри дня"]]){
    const cell=el("div");const value=el("strong");
    value.dataset.dailyChartValue=key;fields[key]=value;
    cell.append(el("small",title),value);values.append(cell);
  }
  section.append(dateLabel,values,el("p","Дни без движений сохраняют предыдущий остаток. График общего остатка не заменяет проверку отдельных счетов.","muted-copy"));
  let points,cursor;
  let x=()=>0;
  function draw(){
    const currency=select.value;
    const series=dailyPoints(data,currency);points=series.days;
    const numbers=points.flatMap(row=>[Number(row.opening.amount),Number(row.lowest.amount),Number(row.closing.amount)]);
    const min=Math.min(0,...numbers),max=Math.max(0,...numbers);
    const span=max-min||1;
    const y=amount=>7+(max-Number(amount))/span*166;
    x=index=>3+index/Math.max(1,points.length-1)*594;
    const frame=el("div",undefined,"loan-chart-grid");
    const axis=el("div",undefined,"loan-chart-axis");axis.setAttribute("aria-hidden","true");
    const axisFormat=new Intl.NumberFormat("ru-RU",{notation:"compact",maximumFractionDigits:2});
    const top=max===min?max+1:max;
    const axisValues=[top,(top+min)/2,min];
    for(const amount of axisValues)axis.append(el("span",axisFormat.format(amount)));
    // A flat zero series still has a nonzero display scale.
    const py=amount=>max===min?173:y(amount);
    const svg=svgNode("svg",{viewBox:"0 0 600 180",preserveAspectRatio:"none",role:"img",
      "aria-label":"Прогноз остатков в "+currency+", остаток на конец дня и минимум внутри дня",class:"loan-curve daily-curve"});
    for(const h of [7,90,173])svg.append(svgNode("line",{x1:3,y1:h,x2:597,y2:h,class:"loan-chart-gridline"}));
    svg.append(svgNode("line",{x1:3,y1:py(0),x2:597,y2:py(0),class:"daily-zero"}));
    let d="M "+x(0)+" "+py(series.opening.amount);
    for(const [index,row] of points.entries()){
      d+=" H "+x(index)+" V "+py(row.closing.amount);
      if(Number(row.lowest.amount)<Number(row.closing.amount)){
        const mark=svgNode("line",{x1:x(index),x2:x(index),y1:py(row.closing.amount),y2:py(row.lowest.amount),
          class:Number(row.lowest.amount)<0?"daily-minimum daily-negative":"daily-minimum"});
        mark.dataset.dailyMinimum=row.date;svg.append(mark);
      }
    }
    svg.append(svgNode("path",{d,fill:"none",class:"daily-forecast-line"}));
    const actual=svgNode("circle",{cx:x(0),cy:py(series.opening.amount),r:3,class:"daily-fact"});
    actual.dataset.dailyFact="";svg.append(actual);
    cursor=svgNode("line",{x1:3,x2:3,y1:7,y2:173,class:"loan-chart-cursor"});svg.append(cursor);
    const range=el("div",undefined,"loan-curve-range");
    range.append(el("span",dayName(data.as_of)),el("span",dayName(data.through)));
    frame.append(axis,svg,el("span",currency,"loan-chart-currency"),range);
    plot.replaceChildren(frame,el("p","Фактический остаток: "+money(series.opening),"muted-copy"));
    update();
  }
  function update(){
    const index=points.findIndex(row=>row.date===input.value),row=points[index];
    for(const [key,field] of Object.entries(fields))field.textContent=row?money(row[key]):"Не определено";
    cursor.setAttribute("visibility",row?"visible":"hidden");
    if(row){cursor.setAttribute("x1",x(index));cursor.setAttribute("x2",x(index));}
  }
  select.addEventListener("change",draw);
  input.addEventListener("input",update);input.addEventListener("change",update);
  draw();container.append(section);
}
export function clearDaily(){panel().replaceChildren();}
export async function showDaily(api,active,reload,openQuick){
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
  for(const [direction,title] of [["in","+ Доход"],["out","+ Расход"]]){
    const button=el("button",title,"secondary action-button");
    button.type="button";button.dataset.dailyAdd=direction;
    button.onclick=()=>openQuick(direction);actions.append(button);
  }
  actions.append(link("/cabinet/ledger","Операции и планы",true),link("#objects","Мои объекты",true));
  const attention=renderAttention(forecastData(forecast,asOf,through));
  panel().replaceChildren(heading,actions,...(attention?[attention]:[]),renderCapital(capital,asOf),renderForecast(forecast,asOf,through));
}
