// Presentation only: rank exact server amounts, never recalculate financial models.
import {formatMoney} from "./object-cards.js";

const el=(tag,text,className)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(className)node.className=className;
  return node;
};
function cents(money,currency) {
  if(!money||money.currency!==currency)return null;
  const match=String(money.amount).match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if(!match)return null;
  const fraction=(match[3]??"").replace(/0+$/,"");
  if(fraction.length>2)return null;
  return (match[1]? -1n:1n)*(BigInt(match[2])*100n+BigInt(fraction.padEnd(2,"0")));
}
function assess(variant,data) {
  const currency=data.opening?.currency;
  const separate=Array.isArray(data.accounts)&&data.accounts.length>0;
  const forecasts=separate?(variant.account_forecasts??[]):[variant.forecast];
  let complete=Boolean(currency)&&forecasts.length===(separate?data.accounts.length:1);
  const risks={shortfall:[],reserve:[]};
  forecasts.forEach((forecast,index)=>{
    const label=separate?data.accounts[index]?.label:null;
    if(separate&&!label)complete=false;
    for(const [type,key] of [["shortfall","first_shortfall"],["reserve","first_below_reserve"]]){
      const dates=forecast?.[key];
      if(!dates||typeof dates!=="object"||Array.isArray(dates)){
        complete=false;continue;
      }
      const date=dates[currency];
      if(Object.keys(dates).some(code=>code!==currency))complete=false;
      if(date){
        if(!/^\d{4}-\d{2}-\d{2}$/.test(date)){complete=false;continue;}
        risks[type].push({date,label});
      }
    }
  });
  const first=type=>risks[type].sort((a,b)=>a.date.localeCompare(b.date))[0]??null;
  const shortfall=first("shortfall"),reserve=first("reserve");
  const net=cents(variant.net,currency);
  if([variant.cash,variant.debt,variant.locked_deposit,variant.net].some(m=>cents(m,currency)===null))complete=false;
  if(variant.savings?.some(item=>item.error))complete=false;
  return {variant,net,shortfall,reserve,complete,
    risk:shortfall?"shortfall":reserve?"reserve":complete?"clear":"unknown"};
}
export function summarizeStrategies(data) {
  const rows=(data.variants??[]).map(variant=>assess(variant,data));
  const complete=rows.length>0&&rows.every(row=>row.complete);
  const eligible=rows.filter(row=>row.risk==="clear");
  let best=null;
  if(complete)for(const row of eligible)if(best===null||row.net>best)best=row.net;
  return rows.map(row=>({...row,leading:best!==null&&row.risk==="clear"&&row.net===best}));
}
// Keep ISO dates in the model and format only read-only presentation values.
export function formatStrategyDate(value) {
  return typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)
    ?value.split("-").reverse().join("."):value??"—";
}
const riskDate=risk=>formatStrategyDate(risk.date)+(risk.label?" · "+risk.label:"");
function metric(label,money) {
  const item=el("div",undefined,"strategy-result-metric");
  item.append(el("small",label),el("strong",formatMoney(money)));
  return item;
}

export function renderStrategyOverview(container,data,variantName) {
  container.replaceChildren();
  const rows=summarizeStrategies(data);
  const incomplete=rows.some(row=>!row.complete);
  const count=risk=>rows.filter(row=>row.risk===risk).length;
  const summary=el("div",undefined,"stack");
  const leaders=rows.filter(row=>row.leading);
  const warning=count("shortfall"),reserve=count("reserve"),clear=count("clear");
  const allLeading=rows.length>1&&leaders.length===rows.length;
  const riskNotes=[];
  if(warning)riskNotes.push("Нехватка денег: "+warning+" из "+rows.length);
  if(reserve)riskNotes.push("Ниже резерва без нехватки: "+reserve+" из "+rows.length);
  if(riskNotes.length)summary.append(el("p",riskNotes.join(" · ")+".","strategy-risk-summary"));
  if(incomplete||!rows.length)summary.append(el("p","Не все суммы или риски определены. Лидер не выделен.","strategy-risk-summary"));
  else if(!clear)summary.append(el("p","Ни один вариант не проходит проверку резерва и дефицита.","strategy-risk-summary"));
  else if(leaders.length){
    const lead=allLeading?"Чистый капитал одинаков во всех вариантах ("+rows.length+")"
      :leaders.length>1?"Одинаковый максимальный капитал у "+leaders.length+" вариантов"
      :"Максимальный чистый капитал";
    summary.append(el("p",lead+": "+formatMoney(leaders[0].variant.net)+
      ". Без расчётного дефицита и нарушения резерва.","strategy-result-verdict"));
  }
  if(data.other_loan_plans?.length){
    const disclosures=el("details");
    disclosures.append(el("summary","Платежи по другим кредитам в прогнозе ("+data.other_loan_plans.length+")"));
    for(const plan of data.other_loan_plans)disclosures.append(el("p",
      formatStrategyDate(plan.date)+" · "+plan.label+" · "+plan.account+" · "+formatMoney(plan.amount)));
    summary.append(disclosures);
  }
  summary.append(el("p","Чистый капитал здесь — прогноз по выбранным счетам плюс новый вклад минус долг только по выбранным кредитам. Прогноз денег учитывает все действующие планы выбранных счетов, в том числе платежи по кредитам, не включённым в сравнение.","muted-copy"));
  container.append(summary);
  const grid=el("div",undefined,"strategy-result-grid");
  grid.toggleAttribute("data-all-leading",allLeading);
  for(const row of rows){
    const card=el("article",undefined,"strategy-result-card stack");
    card.dataset.risk=row.risk;
    const title=el("div",undefined,"strategy-result-title");
    title.append(el("h4",variantName(row.variant)));
    if(row.leading){
      card.dataset.leading="";
      if(!allLeading)title.append(el("span","Макс. капитал","strategy-result-leading"));
    }
    card.append(title);
    let status;
    if(row.shortfall)status="Нехватка денег с "+riskDate(row.shortfall);
    else if(row.reserve)status="Ниже резерва с "+riskDate(row.reserve);
    else status=row.complete?"Резерв сохранён по расчёту":"Риск не определён";
    card.append(el("p",status,"strategy-result-risk"));
    if(!row.complete&&(row.shortfall||row.reserve))card.append(el("p","Часть данных не определена.","muted-copy"));
    const metrics=el("div",undefined,"strategy-result-metrics");
    metrics.append(metric("Чистый капитал",row.variant.net),metric("Деньги на счетах",row.variant.cash));
    card.append(metrics);grid.append(card);
  }
  container.append(grid);
}
