// Presentation only: use server-supplied step balances; never recalculate a loan.
import {formatMoney} from "./object-cards.js";

const el=(tag,text,className)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(className)node.className=className;
  return node;
};
const svgNode=(tag,attrs)=>{
  const node=document.createElementNS("http://www.w3.org/2000/svg",tag);
  for(const [name,value] of Object.entries(attrs))node.setAttribute(name,String(value));
  return node;
};
const time=date=>Date.parse(date+"T00:00:00Z");
const dateLabel=date=>date?date.split("-").reverse().join("."):"Не определена";
const zero=money=>/^0+(?:\.0+)?$/.test(String(money.amount));
const last=rows=>rows.at(-1);
const payoff=rows=>zero(last(rows)[1])?last(rows)[0]:null;
// Same-day events are already in settlement order. End-of-day value is the
// last entry on that date. Do not extrapolate an unfinished curve.
function balanceOn(rows,date) {
  if(date<rows[0][0]||(date>last(rows)[0]&&!zero(last(rows)[1])))return null;
  for(let i=rows.length-1;i>=0;i--)if(rows[i][0]<=date)return rows[i][1];
  return null;
}
function legend(label,style,date) {
  const item=el("div",undefined,"loan-chart-series");
  const sample=el("span",undefined,"loan-chart-key "+style);
  sample.setAttribute("aria-hidden","true");
  const text=el("div");
  text.append(el("small",label),el("strong",dateLabel(date)));
  item.append(sample,text);
  return item;
}

export function renderLoanCurve(container,history) {
  const baseline=history.baseline_balances,forecast=history.forecast_balances;
  if(!baseline?.length||!forecast?.length)return;
  const rows=[...baseline,...forecast],dates=rows.map(([date])=>date).sort();
  const start=dates[0],end=dates.at(-1),currency=baseline[0][1].currency;
  const peak=Math.max(0,...rows.map(([,money])=>Number(money.amount)));
  // A rounded scale is only a plotting aid; readouts use exact server strings.
  const magnitude=10**Math.floor(Math.log10(Math.max(0.01,peak/2)));
  const step=[1,2,5,10].map(n=>n*magnitude).find(n=>2*n>=peak)??10*magnitude;
  const ceiling=2*step;
  const x=date=>3+(time(date)-time(start))/Math.max(1,time(end)-time(start))*594;
  const y=money=>7+(1-Number(money.amount)/ceiling)*166;
  const axisFormat=new Intl.NumberFormat("ru-RU",{notation:"compact",maximumFractionDigits:2});

  const section=el("section",undefined,"loan-chart stack");
  section.setAttribute("aria-labelledby","loan-chart-title");
  const title=el("h3","Как меняется основной долг");title.id="loan-chart-title";
  section.append(title,el("p","Обе линии — расчёт по договору, а не банковская выписка. Сплошная включает внесённые и запланированные досрочные платежи.","muted-copy"));
  const grid=el("div",undefined,"loan-chart-grid");
  const axis=el("div",undefined,"loan-chart-axis");
  axis.setAttribute("aria-hidden","true");
  for(const value of [ceiling,step,0])axis.append(el("span",axisFormat.format(value)));
  const svg=svgNode("svg",{viewBox:"0 0 600 180",preserveAspectRatio:"none",role:"img",
    "aria-label":"Расчётный основной долг в "+currency+", без досрочных платежей и с учётом всех взносов",class:"loan-curve"});
  for(const level of [7,90,173])svg.append(svgNode("line",{x1:3,y1:level,x2:597,y2:level,class:"loan-chart-gridline"}));
  function draw(series,style) {
    let d="M "+x(series[0][0])+" "+y(series[0][1]);
    for(const [date,amount] of series.slice(1))d+=" H "+x(date)+" V "+y(amount);
    if(zero(last(series)[1]))d+=" H "+x(end);
    svg.append(svgNode("path",{d,fill:"none",class:style}));
  }
  draw(baseline,"loan-curve-baseline");draw(forecast,"loan-curve-forecast");
  const cursor=svgNode("line",{x1:3,y1:7,x2:3,y2:173,class:"loan-chart-cursor"});
  svg.append(cursor);
  const range=el("div",undefined,"loan-curve-range");
  range.append(el("span",dateLabel(start)),el("span",dateLabel(end)));
  grid.append(axis,svg,el("span",currency,"loan-chart-currency"),range);
  section.append(grid);

  const baselineEnd=payoff(baseline);
  const forecastEnd=payoff(forecast)?history.forecast_payoff_on??null:null;
  const comparison=el("div",undefined,"loan-chart-legend");
  comparison.append(legend("Без досрочных · дата погашения","baseline",baselineEnd),
    legend("Со всеми взносами · дата погашения","forecast",forecastEnd));
  section.append(comparison);
  if(baselineEnd&&forecastEnd){
    const days=(time(baselineEnd)-time(forecastEnd))/86400000;
    section.append(el("p",days===0?"Дата погашения не меняется."
      :"По условному графику погашение на "+Math.abs(days)+" календ. дн. "+(days>0?"раньше.":"позже."),"muted-copy"));
  }

  const label=el("label","Остаток на конец выбранной даты");
  const input=el("input");input.type="date";input.id="loan-chart-date";input.min=start;input.max=end;
  input.value=history.as_of<start?start:history.as_of>end?end:history.as_of??start;
  label.append(input);
  const values=el("div",undefined,"loan-chart-values");values.setAttribute("aria-live","polite");
  const baselineValue=el("strong"),forecastValue=el("strong");
  for(const [name,value] of [["Без досрочных платежей",baselineValue],["С учётом всех взносов",forecastValue]]){
    const item=el("div");item.append(el("small",name),value);values.append(item);
  }
  function update() {
    const date=input.value,valid=date&&date>=start&&date<=end;
    const a=valid?balanceOn(baseline,date):null,b=valid?balanceOn(forecast,date):null;
    baselineValue.textContent=a?formatMoney(a):"Не определено";
    forecastValue.textContent=b?formatMoney(b):"Не определено";
    cursor.setAttribute("visibility",valid?"visible":"hidden");
    if(valid){cursor.setAttribute("x1",x(date));cursor.setAttribute("x2",x(date));}
  }
  input.addEventListener("input",update);input.addEventListener("change",update);update();
  section.append(label,values,el("p","Суммы показывают только основной долг, без начисленных процентов. Выбор даты ничего не сохраняет.","muted-copy"));
  container.append(section);
}
