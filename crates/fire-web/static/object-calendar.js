import {formatMoney} from "/object-cards.js";

const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const date=value=>new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(value);
const money=formatMoney;
const nonzero=event=>!(/^-?0+(?:\.0+)?$/).test(String(event.amount.amount));
const monthName=value=>new Intl.DateTimeFormat("ru",{month:"long",year:"numeric",timeZone:"UTC"})
  .format(new Date(value.slice(0,7)+"-01T00:00:00Z"));
let calendarSequence=0;
function metrics(container,entries) {
  const grid=el("div");grid.className="capital-metrics";
  for(const [label,value] of entries){
    const item=el("div");item.append(el("span",label),el("strong",value));grid.append(item);
  }
  container.append(grid);
}
function risk(container,on) {
  const line=el("p",on?"Дефицит возможен с "+on:"Дефицита по этому прогнозу нет");
  line.className=on?"calendar-risk":"muted-copy";container.append(line);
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
      row.append(el("td",day.date+" · "+event.label),el("td",(event.direction==="out"?"−":"+")+money(event.amount)));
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
export function renderCalendar(data) {
  const {forecast,months,as_of,through}=data;
  const totals=$("object-calendar-totals"),rows=$("object-calendar-rows");
  totals.replaceChildren();rows.replaceChildren();
  for(const note of data.interest_notes??[]){
    const line=el("p",note);line.className="muted-copy";totals.append(line);
  }
  const grouped=new Map(), first=new Map(), days=new Map();
  for(const month of months){
    const key=month.from.slice(0,7);
    if(!grouped.has(key))grouped.set(key,[]);
    grouped.get(key).push(month);
    if(!first.has(month.currency))first.set(month.currency,month);
  }
  for(const day of forecast.days){
    if(!day.events.some(nonzero))continue;
    const key=day.date.slice(0,7)+"/"+day.currency;
    if(!days.has(key))days.set(key,[]);
    days.get(key).push(day);
  }
  for(const [currency,closing] of Object.entries(forecast.closing)){
    const card=el("section");card.className="panel parameters stack";
    card.append(el("h3","Прогноз · "+currency));
    metrics(card,[["Фактические деньги на "+as_of,money(first.get(currency).opening)],
      ["Ожидаемый остаток на "+through,money(closing)],["Минимум за период",money(forecast.minimum[currency])]]);
    risk(card,forecast.first_shortfall[currency]);totals.append(card);
  }
  if(!months.length){
    const empty=el("div");empty.className="panel empty-state";
    empty.append(el("strong","Нет денежных счетов и планов"),el("p","Добавьте денежный счёт или подключите график в карточке объекта."));
    totals.append(empty);
  }
  for(const [key,items] of grouped){
    const details=el("details");details.className="panel parameters stack calendar-month";details.open=rows.children.length===0;
    const summary=el("summary"), title=el("strong",monthName(items[0].from)), count=items.reduce((sum,m)=>sum+m.event_count,0);
    const caption=el("span",count+" движений · "+items.map(m=>money(m.closing)).join(" / "));
    caption.className="muted-copy";
    summary.append(title,caption);
    if(items.some(m=>m.first_shortfall)){
      const warning=el("span","Риск дефицита");warning.className="calendar-risk";summary.append(warning);
    }
    details.append(summary);
    for(const m of items){
      const section=el("section");section.className="stack calendar-currency";
      section.append(el("h4",m.currency+" · "+m.from+" — "+m.through));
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
  for(const id of ["object-calendar-rows","object-calendar-totals"])$(id).replaceChildren();
  $("schedule-form").reset();
  $("schedule-form").elements.account_id.replaceChildren();
  $("schedule-account-form").reset();
  $("schedule-state").textContent="";
}
export async function showCalendar(people,api,report) {
  const form=$("object-calendar-form"), today=new Date();
  const select=form.elements.person_id, previous=select.value;
  select.replaceChildren(new Option("Все",""),...people.map(p=>new Option(p.label+(p.archived?" · Архив":""),p.id)));
  if([...select.options].some(o=>o.value===previous))select.value=previous;
  $("calendar-person-label").hidden=people.length<=1;
  form.elements.as_of.max=date(today);
  const horizon=months=>date(new Date(today.getFullYear(),today.getMonth()+months,0));
  if(!form.elements.as_of.value||form.elements.as_of.value>date(today))form.elements.as_of.value=date(today);
  if(!form.elements.through.value)form.elements.through.value=horizon(3);
  for(const button of document.querySelectorAll("[data-calendar-months]")){
    button.onclick=()=>{
      form.elements.as_of.value=date(today);
      form.elements.through.value=horizon(Number(button.dataset.calendarMonths));
      form.requestSubmit();
    };
  }
  async function load(fields) {
    const seq=++calendarSequence;
    if(!fields.person_id)delete fields.person_id;
    try{
      const data=await api("/calendar?"+new URLSearchParams(fields));
      if(seq===calendarSequence)renderCalendar(data);
    }catch(error){
      if(seq!==calendarSequence)return;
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
  const select=form.elements.account_id;
  async function loadAccounts(preferred) {
    const accounts=(await api("/accounts")).filter(a=>a.kind==="cash"&&a.currency===currency);
    select.replaceChildren(new Option("Выбрать счёт",""),...accounts.map(a=>new Option(
      a.label+" · "+a.currency+" · "+(names.get(a.person_id)??"Я"),a.id)));
    select.value=preferred??"";
  }
  $("schedule-state").textContent=current?"График включён; начало учёта "+current.starts_on:"График ещё не включён в календарь.";
  form.elements.starts_on.value=current?.starts_on??date(new Date());
  create.elements.currency.value=currency;
  const active=people.filter(p=>!p.archived);
  create.elements.person_id.replaceChildren(...active.map(p=>new Option(p.label,p.id)));
  $("schedule-person-label").hidden=active.length<=1;
  const assignment=object.ownership.find(x=>x.effective_on<=date(new Date()));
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
