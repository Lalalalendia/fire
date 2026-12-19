import {cabinetDay as cabinetToday} from "./cabinet-date.js";
import {formatMoney} from "./object-cards.js";

const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const money=formatMoney;
const nonzero=event=>!(/^-?0+(?:\.0+)?$/).test(String(event.amount.amount));
const monthName=value=>new Intl.DateTimeFormat("ru",{month:"long",year:"numeric",timeZone:"UTC"})
  .format(new Date(value.slice(0,7)+"-01T00:00:00Z"));
const dayFormat=new Intl.DateTimeFormat("ru",{day:"2-digit",month:"2-digit",year:"numeric",timeZone:"UTC"});
const dayName=value=>dayFormat.format(new Date(value+"T00:00:00Z"));
const plural = new Intl.PluralRules("ru");
const movementCount = n => n+" "+({one:"движение",few:"движения",many:"движений",other:"движения"})[plural.select(n)];
let calendarSequence=0;
function metrics(container,entries) {
  const grid=el("div");grid.className="capital-metrics";
  for(const [label,value] of entries){
    const item=el("div");item.append(el("span",label),el("strong",value));grid.append(item);
  }
  container.append(grid);
}
function risk(container,on,pooled=false) {
  const line=el("p",on?"Дефицит возможен с "+dayName(on):pooled?"По общему остатку дефицита нет":"Дефицита по этому прогнозу нет");
  line.className=on?"calendar-risk":"muted-copy";container.append(line);
}
function accountRisks(container,accounts,currency) {
  if(!Array.isArray(accounts))return;
  const scoped=accounts.filter(account=>account.currency===currency);
  if(!scoped.length)return;
  const risks=scoped.filter(account=>account.shortfall)
    .sort((a,b)=>a.shortfall.date.localeCompare(b.shortfall.date)||a.label.localeCompare(b.label));
  const section=el("section");section.className="calendar-account-risks stack";
  section.append(el("h4","По отдельным счетам"));
  if(!risks.length){
    const text=el("p","По введённым планам нехватка на отдельных счетах не выявлена.");
    text.className="muted-copy";section.append(text);
  }
  for(const account of risks){
    const day=account.shortfall,block=el("article");
    block.className="calendar-account-risk stack";block.dataset.account=account.account_id;
    block.append(el("strong",account.label));
    const date=el("p","Нехватка "+money(day.amount)+" · "+dayName(day.date));
    date.className="calendar-account-risk-amount";block.append(date);
    const balance=el("p","В начале дня: "+money(day.opening)+" · в конце: "+money(day.closing));
    balance.className="muted-copy";block.append(balance);
    if(day.events.length){
      const details=el("details");
      details.append(el("summary","Платежи и поступления в этот день"));
      for(const event of day.events){
        const row=el("p");row.className="calendar-account-event";
        row.append(el("span",event.label),el("strong",(event.direction==="out"?"−":"+")+money(event.amount)));
        details.append(row);
      }
      block.append(details);
    }else{
      const text=el("p","Остаток уже отрицателен, даже без движений в этот день.");
      text.className="muted-copy";block.append(text);
    }
    section.append(block);
  }
  if(risks.length){
    const note=el("p","Общий остаток не гарантирует деньги на нужном счёте. При неизвестном времени операций расходы проверяются раньше поступлений. Проверьте сумму, дату и счёт платежа; обеспечьте поступление заранее.");
    note.className="muted-copy";
    const link=el("a","Проверить планы и операции");link.href="/cabinet/ledger";
    section.append(note,link);
  }
  container.append(section);
}
function nextPayment(container,day) {
  if(!day)return;
  const payments=day.events.filter(event=>event.direction==="out"&&nonzero(event));
  const block=el("div");block.className="calendar-next-payment";
  const label=el("p",(payments.length===1?"Ближайший платёж":"Ближайшие платежи")+" · "+dayName(day.date));
  label.className="muted-copy";block.append(label);
  const line=event=>{
    const row=el("p");row.className="calendar-payment-line";
    row.append(el("span",event.label),el("strong","−"+money(event.amount)));return row;
  };
  block.append(...payments.slice(0,2).map(line));
  if(payments.length>2){
    const rest=el("details");
    rest.append(el("summary","Другие платежи в этот день ("+(payments.length-2)+")"),...payments.slice(2).map(line));
    block.append(rest);
  }
  container.append(block);
}
function dayTable(days) {
  const scroll=el("div");scroll.className="scroll";
  const table=el("table"),head=el("thead"),header=el("tr");
  for(const text of ["Дата / движение","Сумма","Минимум дня","Остаток к концу дня"])header.append(el("th",text));
  head.append(header);table.append(head);
  const body=el("tbody");
  for(const day of days){
    const events=day.events.filter(nonzero);
    for(const [i,event] of events.entries()){
      const row=el("tr");
      row.append(el("td",dayName(day.date)+" · "+event.label),el("td",(event.direction==="out"?"−":"+")+money(event.amount)));
      if(!i){
        for(const value of [day.lowest,day.closing]){
          const cell=el("td",money(value));cell.rowSpan=events.length;row.append(cell);
        }
      }
      body.append(row);
    }
  }
  table.append(body);scroll.append(table);return scroll;
}
export function renderCalendar(data,person="Все участники") {
  const {forecast,months,as_of,through}=data;
  const totals=$("object-calendar-totals"),rows=$("object-calendar-rows");
  const period=el("p",dayName(as_of)+" — "+dayName(through)+" · "+person);
  period.className="muted-copy";
  const heading=el("div");heading.className="calendar-heading";
  heading.append(el("h3","Прогноз"),period);
  totals.replaceChildren(heading);rows.replaceChildren();
  const grouped=new Map(), first=new Map(), days=new Map(), payments=new Map();
  for(const month of months){
    const key=month.from.slice(0,7);
    if(!grouped.has(key))grouped.set(key,[]);
    grouped.get(key).push(month);
    if(!first.has(month.currency))first.set(month.currency,month);
  }
  for(const day of forecast.days){
    if(!day.events.some(nonzero))continue;
    // Forecast days arrive in date order. Exclude receipts and the zero opening event.
    if(!payments.has(day.currency)&&day.events.some(event=>event.direction==="out"&&nonzero(event)))payments.set(day.currency,day);
    const key=day.date.slice(0,7)+"/"+day.currency;
    if(!days.has(key))days.set(key,[]);
    days.get(key).push(day);
  }
  for(const [currency,closing] of Object.entries(forecast.closing)){
    const card=el("section");card.className="panel parameters stack calendar-forecast";
    card.dataset.currency=currency;
    card.append(el("h4",currency));
    risk(card,forecast.first_shortfall[currency],true);
    accountRisks(card,data.account_forecasts,currency);
    nextPayment(card,payments.get(currency));
    metrics(card,[["Фактический остаток",money(first.get(currency).opening)],
      ["Остаток к концу периода",money(closing)],["Минимум за период",money(forecast.minimum[currency])]]);
    totals.append(card);
  }
  for(const note of data.interest_notes??[]){
    const line=el("p",note);line.className="muted-copy";totals.append(line);
  }
  if(!months.length){
    const empty=el("div");empty.className="panel empty-state";
    empty.append(el("strong","Нет денежных счетов и планов"),el("p","Добавьте денежный счёт или подключите график в карточке объекта."));
    totals.append(empty);
  }
  for(const [key,items] of grouped){
    const details=el("details");details.className="panel parameters stack calendar-month";details.open=rows.children.length===0;
    const summary=el("summary"), title=el("strong",monthName(items[0].from)), count=items.reduce((sum,m)=>sum+m.event_count,0);
    const caption=el("span",movementCount(count)+" · "+items.map(m=>money(m.closing)).join(" / "));
    caption.className="muted-copy";
    summary.append(title,caption);
    if(items.some(m=>m.first_shortfall)){
      const warning=el("span","Риск дефицита");warning.className="calendar-risk";summary.append(warning);
    }
    details.append(summary);
    for(const m of items){
      const section=el("section");section.className="stack calendar-currency";
      section.append(el("h4",m.currency+" · "+dayName(m.from)+" — "+dayName(m.through)));
      metrics(section,[["В начале",money(m.opening)],["Поступления по плану",money(m.incoming)],
        ["Платежи по плану",money(m.outgoing)],["В конце",money(m.closing)],["Минимум",money(m.minimum)]]);
      risk(section,m.first_shortfall);
      const events=days.get(key+"/"+m.currency)??[];
      if(events.length)section.append(dayTable(events));
      else section.append(el("p","Нет неисполненных движений за этот период."));
      details.append(section);
    }
    rows.append(details);
  }
  $("object-calendar-table").hidden=!months.length;
}
function bind(form,action,report,disabled=false) {
  const button=form.querySelector('button[type="submit"]');
  button.disabled=disabled;
  form.onsubmit=async event=>{
    event.preventDefault();button.disabled=true;
    try{await action(Object.fromEntries(new FormData(form)));}catch(e){report(e.message,true);}
    finally{button.disabled=disabled;}
  };
}
export function clearCalendar() {
  calendarSequence++;
  $("object-calendar-table").hidden=true;
  $("object-calendar-form").closest("details").open=false;
  for(const id of ["object-calendar-rows","object-calendar-totals"])$(id).replaceChildren();
  $("schedule-form").reset();
  $("schedule-form").elements.account_id.replaceChildren();
  $("schedule-account-form").reset();
  $("schedule-state").textContent="";
}
export async function showCalendar(people,api,report) {
  const form=$("object-calendar-form"), today=cabinetToday();
  const day=new Date(today+"T00:00:00Z");
  const select=form.elements.person_id, previous=select.value;
  select.replaceChildren(new Option("Все",""),...people.map(p=>new Option(p.label+(p.archived?" · Архив":""),p.id)));
  if([...select.options].some(o=>o.value===previous))select.value=previous;
  $("calendar-person-label").hidden=people.length<=1;
  form.elements.as_of.max=today;
  const horizon=months=>new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth()+months,0)).toISOString().slice(0,10);
  if(!form.elements.as_of.value||form.elements.as_of.value>today)form.elements.as_of.value=today;
  if(!form.elements.through.value)form.elements.through.value=horizon(3);
  const presets=document.querySelectorAll("[data-calendar-months]");
  for(const button of presets){
    button.onclick=()=>{
      form.elements.as_of.value=today;
      form.elements.through.value=horizon(Number(button.dataset.calendarMonths));
      form.requestSubmit();
    };
  }
  async function load(fields) {
    const seq=++calendarSequence;
    const person=select.value?select.selectedOptions[0].textContent:"Все участники";
    if(!fields.person_id)delete fields.person_id;
    try{
      const data=await api("/calendar?"+new URLSearchParams(fields));
      if(seq!==calendarSequence)return;
      renderCalendar(data,person);
      for(const button of presets){
        const active=data.as_of===today&&data.through===horizon(Number(button.dataset.calendarMonths));
        button.setAttribute("aria-pressed",String(active));
      }
    }catch(error){
      if(seq!==calendarSequence)return;
      for(const button of presets)button.setAttribute("aria-pressed","false");
      $("object-calendar-totals").replaceChildren(el("p","Не удалось загрузить прогноз."));
      $("object-calendar-rows").replaceChildren();
      $("object-calendar-table").hidden=true;
      throw error;
    }
  }
  bind(form,load,report);
  await load(Object.fromEntries(new FormData(form)));
}
export async function showSchedule(object,people,api,report,reload) {
  const panel=$("object-schedule");
  panel.hidden=!object.settings||object.settings.type==="daily_savings"||!["loan","mortgage","deposit","savings"].includes(object.kind);
  if(panel.hidden)return;
  const form=$("schedule-form"), create=$("schedule-account-form");
  const names=new Map(people.map(p=>[p.id,p.label]));
  const currency=object.settings.terms.principal.currency;
  const current=object.schedule_binding;
  form.querySelector('button[type="submit"]').textContent=current?"Обновить настройки графика":"Включить график в календарь";
  const ledger=$("schedule-ledger-link");
  ledger.hidden=false;
  ledger.href="/cabinet/ledger?object="+encodeURIComponent(object.id)+"#plan-heading";
  const select=form.elements.account_id;
  async function loadAccounts(preferred) {
    const accounts=(await api("/accounts")).filter(a=>a.kind==="cash"&&a.currency===currency);
    select.replaceChildren(new Option("Выбрать счёт",""),...accounts.map(a=>new Option(
      a.label+" · "+a.currency+" · "+(names.get(a.person_id)??"Я"),a.id)));
    select.value=preferred??"";
  }
  const state=$("schedule-state");
  let disable=$("schedule-disable");
  if(!disable){
    disable=el("button","Отключить график");
    disable.id="schedule-disable";disable.type="button";disable.className="secondary";
    ledger.before(disable);
  }
  const maturity=object.settings.terms.maturity;
  const empty=current&&(object.kind==="deposit"||object.kind==="savings")&&maturity&&current.starts_on>maturity;
  state.textContent=current?(empty?"Нет выплат после выбранной даты. Последняя выплата: "+maturity
    :"График включён; начало учёта "+current.starts_on):"График ещё не включён в календарь.";
  disable.hidden=!current||object.archived;disable.disabled=false;
  disable.onclick=async()=>{
    if(!window.confirm("Отключить график? Несопоставленные автоматические планы будут удалены, сверенные платежи останутся в истории."))return;
    disable.disabled=true;
    try{
      await api("/objects/"+object.id+"/schedule/disable",{revision:object.revision});
      await reload();report("Автоматический график отключён.");
    }catch(error){report(error.message,true);}
    finally{disable.disabled=false;}
  };
  form.elements.starts_on.value=current?.starts_on??cabinetToday();
  create.elements.currency.value=currency;
  const active=people.filter(p=>!p.archived);
  create.elements.person_id.replaceChildren(...active.map(p=>new Option(p.label,p.id)));
  $("schedule-person-label").hidden=active.length<=1;
  const assignment=object.ownership.find(x=>x.effective_on<=cabinetToday());
  create.elements.person_id.value=assignment?.flow_person_id??active.find(p=>p.is_self)?.id??"";
  await loadAccounts(current?.account_id);
  bind(form,async fields=>{
    await api("/objects/"+object.id+"/schedule",{revision:object.revision,...fields});
    await reload();report("График связан с календарём.");
  },report,object.archived);
  bind(create,async fields=>{
    const account=await api("/accounts",{kind:"cash",label:fields.label,currency:fields.currency,person_id:fields.person_id||null});
    create.elements.label.value="";await loadAccounts(account.id);report("Счёт создан.");
  },report,object.archived);
}
