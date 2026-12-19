import {instrumentDetails,instrumentLabel,instrumentNames,instrumentOption} from "./bond-ui-common.js";

// A structured way to append to the existing portfolio draft.
// The text fields remain the single input source for calculation and saving.
const currencies=["RUB","BYN","KZT","USD","EUR"];
export const issueRequired="Для погашения или частичного возврата номинала выберите выпуск из справочника облигаций.";
const kinds={buy:"Покупка",buy_total:"Покупка · общая сумма",sell:"Продажа",redemption:"Погашение облигации",amortization:"Частичный возврат номинала облигации",income:"Доход",expense:"Расход",opening:"Уже владею · себестоимость известна",opening_unknown:"Уже владею · себестоимость неизвестна"};
const el=(tag,text,className)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(className)node.className=className;
  return node;
};
const lines=value=>value.split("\n").map(line=>line.trim()).filter(Boolean);
const field=(parent,title,id,type="text",options=null)=>{
  const label=el("label",title),input=el(type==="select"?"select":"input");
  input.id="portfolio-"+id;
  if(type==="select")input.append(...(options??[]).map(([value,name])=>new Option(name,value)));
  else input.type=type;
  label.append(input);parent.append(label);
  return {label,input};
};
function textValue(input,message){
  const value=input.value.trim();
  if(!value||[...value].length>80||/[;\r\n]/.test(value))throw Error(message);
  return value;
}
function decimal(input,digits,positive,message){
  const value=input.value.trim().replace(/\s/g,"").replace(",",".");
  if(!/^\d+(?:\.\d+)?$/.test(value)||
     (value.split(".")[1]??"").replace(/0+$/,"").length>digits||
     (positive&&!/[1-9]/.test(value)))throw Error(message);
  return value;
}
export function checkPortfolioIssueCurrency(key,currency) {
  const expected=instrumentDetails.get(key)?.currency;
  if(expected&&expected!==currency)throw Error("Валюта выбранного выпуска — "+expected+". Укажите ту же валюту.");
}
export function selectPortfolioIssue(input,key){
  const name=instrumentLabel(key);
  input.value=name;
  input.dataset.bondKey=key;
  input.dataset.bondName=name;
}
function paperKey(input,message){
  if(input.dataset.bondKey&&input.dataset.bondName===input.value)return input.dataset.bondKey;
  return textValue(input,message);
}
function appendLine(textarea,values){
  const current=textarea.value;
  textarea.value=current+(current&&!current.endsWith("\n")?"\n":"")+values.join(";");
  textarea.dispatchEvent(new Event("input",{bubbles:true}));
}

export function mountPortfolioEditor(form,fields) {
  const trades=form.elements.trades,marks=form.elements.marks;
  // Empty saved portfolios are valid. The calculation API remains the validator.
  trades.required=false;
  const advanced=el("details"),advancedSummary=el("summary","Пакетный ввод и исправление записей");
  advanced.append(advancedSummary,trades.parentElement,marks.parentElement);
  const section=el("section",undefined,"stack");
  section.id="portfolio-trade-editor";
  section.append(el("h3","Добавить операцию"),
    el("p","Внесите сделку или денежное событие. Это пока черновик портфеля, а не движение денег в журнале.","muted-copy"));
  const type=field(section,"Что произошло?","kind","select",Object.entries(kinds));
  const account=field(section,"Брокерский счёт","account");
  account.input.maxLength=80;
  const accountList=el("datalist");accountList.id="portfolio-account-list";
  account.input.setAttribute("list",accountList.id);section.append(accountList);
  const instrument=field(section,"Бумага / тикер","instrument");
  instrument.input.maxLength=80;
  const instrumentList=el("datalist");instrumentList.id="portfolio-instrument-list";
  instrument.input.setAttribute("list",instrumentList.id);section.append(instrumentList);
  const issueChoice=field(section,"Или выберите облигацию из справочника","bond-choice","select");
  function connectChoice(choice,input,ccy){
    const selectCurrency=()=>{const value=instrumentDetails.get(input.dataset.bondKey)?.currency;if(value)ccy.value=value;};
    choice.input.addEventListener("change",()=>{
      if(choice.input.value){selectPortfolioIssue(input,choice.input.value);selectCurrency();}
      else if(input.dataset.bondKey){input.value="";delete input.dataset.bondKey;}
    });
    input.addEventListener("input",()=>{
      if(input.dataset.bondName!==input.value){delete input.dataset.bondKey;choice.input.value="";}
    });
  }
  const date=field(section,"Дата операции","trade-date","date");
  const currency=field(section,"Валюта","trade-currency","select",currencies.map(code=>[code,code]));
  connectChoice(issueChoice,instrument.input,currency.input);
  const quantity=field(section,"Количество бумаг","quantity");
  quantity.input.inputMode="decimal";
  const price=field(section,"Цена за одну бумагу","price");
  price.input.inputMode="decimal";
  const fee=field(section,"Комиссия за операцию","fee");
  fee.input.inputMode="decimal";fee.input.value="0";
  const help=el("p","","muted-copy");
  const add=el("button","Добавить в черновик","secondary");add.type="button";add.id="portfolio-add-trade";
  const message=el("p","");message.id="portfolio-editor-status";message.setAttribute("role","status");
  section.append(help,add,message);
  const quote=el("details");quote.id="portfolio-quote-editor";
  const quoteFields=el("div",undefined,"stack");
  quote.append(el("summary","Добавить котировку"),quoteFields);
  quoteFields.append(el("p","Цена одной бумаги на выбранную дату. Она используется для оценки, но не создаёт денежную операцию.","muted-copy"));
  const markInstrument=field(quoteFields,"Бумага / тикер","mark-instrument");
  markInstrument.input.maxLength=80;markInstrument.input.setAttribute("list",instrumentList.id);
  const markChoice=field(quoteFields,"Или выберите облигацию из справочника","mark-bond-choice","select");
  const markDate=field(quoteFields,"Дата котировки","mark-date","date");
  const markCurrency=field(quoteFields,"Валюта","mark-currency","select",currencies.map(code=>[code,code]));
  connectChoice(markChoice,markInstrument.input,markCurrency.input);
  const markPrice=field(quoteFields,"Цена за одну бумагу","mark-price");
  markPrice.input.inputMode="decimal";
  const addMark=el("button","Добавить котировку в черновик","secondary");
  addMark.id="portfolio-add-mark";addMark.type="button";
  const markMessage=el("p","");markMessage.id="portfolio-mark-status";markMessage.setAttribute("role","status");
  quoteFields.append(addMark,markMessage);
  const overview=el("section",undefined,"stack");
  const count=el("p","");count.id="portfolio-draft-count";
  const recent=el("div",undefined,"stack");recent.id="portfolio-draft-recent";
  overview.append(el("h3","Черновик портфеля"),count,recent,
    el("p","После добавления записей нажмите «Рассчитать», затем «Сохранить портфель». Движения денег можно отдельно записать в журнал или связать с уже внесёнными записями из карточки портфеля.","muted-copy"));
  advanced.prepend(advancedSummary);
  const codes=el("p","Формат для массового ввода. Здесь остаются коды операций и внутренние ссылки на выпуски; для обычного ввода используйте форму выше.","muted-copy");
  advancedSummary.after(codes);
  fields.append(section,quote,overview,advanced);
  function mode(){
    const kind=type.input.value,opening=kind.startsWith("opening");
    const units=opening||["buy","buy_total","sell","redemption","amortization"].includes(kind);
    quantity.label.hidden=!units;
    quantity.label.firstChild.textContent=kind==="amortization"?"Доля оставшегося номинала (0–1)":"Количество бумаг";
    price.label.hidden=kind==="opening_unknown";
    fee.label.hidden=opening;
    price.label.firstChild.textContent=opening?"Общая себестоимость позиции":kind==="amortization"?"Общая выплата номинала":kind==="buy_total"?"Общая стоимость бумаг с НКД":units?"Цена за одну бумагу":"Общая сумма";
    help.textContent=kind==="buy_total"?"Общая сумма покупки всех бумаг с НКД; комиссия указывается отдельно.":kind==="amortization"?"Укажите долю оставшегося номинала, например 0.25, и фактически возвращённую общую сумму без купона. Количество бумаг не меняется. Выберите сохранённый выпуск.":kind==="redemption"?"Укажите количество списанных облигаций и сумму погашения на одну бумагу без купона. Выберите сохранённый выпуск.":opening?"Укажите уже имеющееся количество на дату начала учёта. Денежная операция не создаётся.":units?"Количество и цена из отчёта брокера. Комиссия указывается отдельно.":"Например, дивиденды, купон или расход. Количество бумаг не меняется.";
  }
  type.input.addEventListener("change",mode);mode();
  function resetContext(){
    date.input.value=form.elements.as_of.value;
    markDate.input.value=form.elements.as_of.value;
    currency.input.value=form.elements.currency.value;
    markCurrency.input.value=form.elements.currency.value;
  }
  form.elements.as_of.addEventListener("change",()=>{
    if(!date.input.value)date.input.value=form.elements.as_of.value;
    if(!markDate.input.value)markDate.input.value=form.elements.as_of.value;
  });
  form.elements.currency.addEventListener("change",()=>{
    currency.input.value=instrumentDetails.get(instrument.input.dataset.bondKey)?.currency??form.elements.currency.value;
    markCurrency.input.value=instrumentDetails.get(markInstrument.input.dataset.bondKey)?.currency??form.elements.currency.value;
  });
  function refresh(){
    const tradesRows=lines(trades.value).map(line=>line.split(";").map(cell=>cell.trim()));
    const markRows=lines(marks.value);
    count.textContent="Операций: "+tradesRows.length+" · Котировок: "+markRows.length;
    const accounts=[...new Set(tradesRows.map(row=>row[1]).filter(Boolean))];
    const instruments=[...new Set(tradesRows.map(row=>row[2]).filter(Boolean))];
    accountList.replaceChildren(...accounts.map(value=>new Option(value,value)));
    instrumentList.replaceChildren(...instruments.filter(value=>!value.startsWith("bond:")).map(value=>new Option(value,value)));
    for(const [choice,input] of [[issueChoice,instrument.input],[markChoice,markInstrument.input]]){
      const picks=[...instrumentNames].sort((a,b)=>a[1].localeCompare(b[1],"ru"));
      choice.input.replaceChildren(new Option("Не выбрано",""),...picks.map(([key,name])=>new Option(instrumentOption(key,name),key)));
      choice.label.hidden=!picks.length;
      choice.input.value=input.dataset.bondKey??"";
    }
    if(!account.input.value&&accounts.length===1)account.input.value=accounts[0];
    recent.replaceChildren(...tradesRows.slice(-3).reverse().map(row=>{
      const [on,broker,paper,kind,qty,amount,commission,ccy]=row;
      const item=el("div",undefined,"stack");
      item.append(el("strong",[kinds[kind]??"Неизвестная операция",instrumentLabel(paper),broker].filter(Boolean).join(" · ")),
        el("p",[on,qty?((kind==="amortization"?"Доля номинала: ":"Количество: ")+qty):"",kind==="opening_unknown"?"Себестоимость неизвестна":amount?((kind==="opening"?"Себестоимость: ":"Цена / сумма: ")+amount+" "+(ccy||form.elements.currency.value)):"",
          commission?("Комиссия: "+commission):""].filter(Boolean).join(" · "),"muted-copy"));
      return item;
    }));
    if(!tradesRows.length)recent.append(el("p","Пока нет операций.","muted-copy"));
    advancedSummary.textContent="Пакетный ввод и исправление записей ("+(tradesRows.length+markRows.length)+")";
  }
  function report(target,fn){
    target.textContent="";target.removeAttribute("data-error");
    try{fn();}
    catch(error){target.textContent=error.message;target.setAttribute("data-error","");}
  }
  add.onclick=()=>report(message,()=>{
    if(!date.input.value)throw Error("Укажите дату операции.");
    const kind=type.input.value,opening=kind.startsWith("opening"),units=opening||["buy","buy_total","sell","redemption","amortization"].includes(kind);
    const values=[date.input.value,textValue(account.input,"Укажите название брокерского счёта (до 80 символов, без точки с запятой)."),
      paperKey(instrument.input,"Укажите бумагу или тикер (до 80 символов, без точки с запятой)."),kind,
      units?decimal(quantity.input,6,true,"Укажите положительное количество, не более 6 знаков после запятой."):"0",
      kind==="opening_unknown"?"0":decimal(price.input,2,false,"Укажите неотрицательную цену или сумму с точностью до копейки."),
      opening?"0":decimal(fee.input,2,false,"Укажите комиссию с точностью до копейки или 0."),currency.input.value];
    if(["redemption","amortization"].includes(kind)&&!values[2].startsWith("bond:"))throw Error(issueRequired);
    if(kind==="amortization"&&Number(values[4])>=1)throw Error("Доля должна быть меньше 1; для полного погашения выберите отдельную операцию.");
    checkPortfolioIssueCurrency(values[2],currency.input.value);
    appendLine(trades,values);
    if(date.input.value>form.elements.as_of.value)message.textContent="Добавлено. Операция позже даты оценки и пока не войдёт в расчёт.";
    else message.textContent="Операция добавлена в черновик. Деньги не записаны.";
    quantity.input.value="";price.input.value="";fee.input.value="0";
    (units?quantity.input:price.input).focus();
  });
  addMark.onclick=()=>report(markMessage,()=>{
    if(!markDate.input.value)throw Error("Укажите дату котировки.");
    const key=paperKey(markInstrument.input,"Укажите бумагу или тикер (без точки с запятой).");
    checkPortfolioIssueCurrency(key,markCurrency.input.value);
    appendLine(marks,[key,markDate.input.value,decimal(markPrice.input,2,false,"Укажите неотрицательную цену с точностью до копейки."),markCurrency.input.value]);
    markMessage.textContent=markDate.input.value>form.elements.as_of.value
      ?"Добавлено. Котировка позже даты оценки и пока не войдёт в расчёт.":"Котировка добавлена в черновик.";
    markPrice.input.value="";markPrice.input.focus();
  });
  for(const [container,button] of [[section,add],[quoteFields,addMark]]){
    container.addEventListener("keydown",event=>{
      if(event.key==="Enter"&&event.target.tagName==="INPUT"){event.preventDefault();button.click();}
    });
  }
  section.addEventListener("bond-names",refresh);
  trades.addEventListener("input",refresh);marks.addEventListener("input",refresh);
  form.elements.currency.addEventListener("change",refresh);
  resetContext();refresh();
  const controls=[type,account,instrument,date,currency,quantity,price,fee,markInstrument,markDate,markCurrency,markPrice];
  return {
    reset(){resetContext();refresh();},
    snapshot(){return {values:controls.map(({input})=>[input.value,input.dataset.bondKey,input.dataset.bondName]),quote:quote.open,advanced:advanced.open};},
    restore(state){
      for(const [i,{input}] of controls.entries()){
        const [value,key,name]=state.values[i];input.value=value;
        if(key){input.dataset.bondKey=key;input.dataset.bondName=name;}
      }
      quote.open=state.quote;advanced.open=state.advanced;mode();refresh();
    }
  };
}

export function showPortfolioLoad(form,status,summary,blocked,loading,retry){
  form.querySelector("fieldset").disabled=blocked;
  document.getElementById("bond-workspace").inert=blocked;
  if(!blocked)return;
  status.textContent=loading?"Загружаем сохранённый портфель…":"Не удалось загрузить сохранённый портфель.";
  summary.replaceChildren();
  if(!loading){
    status.dataset.error="";
    const button=el("button","Повторить загрузку портфеля","secondary");
    button.type="button";button.onclick=retry;summary.append(button);
  }
}
export async function savePortfolio(request){
  let response;
  try{
    response=await fetch("/api/v1/cabinet/portfolios",
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(request)});
  }catch{throw Error("Связь с сервером прервалась. Черновик остался в редакторе; повторите попытку.");}
  if(response.status===409)throw Error("Портфель уже изменён. Откройте его заново из кабинета.");
  if(response.status>=500||response.status===408)throw Error("Сервер временно недоступен. Черновик остался в редакторе; повторите попытку.");
  const result=await response.json().catch(()=>null);
  if(!response.ok||!Number.isInteger(result?.revision))
    throw Error(typeof result?.error==="string"?result.error:"Не удалось сохранить портфель. Проверьте подключение и повторите попытку.");
  return result;
}
export function portfolioRows(raw,label,required) {
  return raw.split("\n").flatMap((record,index)=>{
    if(!record.trim())return [];
    const cells=record.split(";").map(cell=>cell.trim()),line=index+1;
    if(cells.length<required||cells.length>required+1||cells.slice(0,required).some(cell=>!cell))
      throw Error(label+", строка "+line+": нужно "+required+" обязательных полей; валюта необязательна.");
    return [{cells,line}];
  });
}
