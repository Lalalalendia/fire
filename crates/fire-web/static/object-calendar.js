const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const date=value=>new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(value);
const money=value=>value.amount+" "+value.currency;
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
  if(!form.elements.as_of.value)form.elements.as_of.value=date(today);
  if(!form.elements.through.value)form.elements.through.value=date(new Date(today.getFullYear(),today.getMonth()+3,today.getDate()));
  async function load(fields) {
    if(!fields.person_id)delete fields.person_id;
    const {forecast}=await api("/calendar?"+new URLSearchParams(fields));
    const totals=[];
    for(const [currency,closing] of Object.entries(forecast.closing)) {
      totals.push(el("p",currency+" · итог "+money(closing)+" · минимум "+money(forecast.minimum[currency])));
      if(forecast.first_shortfall[currency])totals.push(el("strong","Дефицит: "+forecast.first_shortfall[currency]+" · "+currency));
    }
    $("object-calendar-totals").replaceChildren(...totals);
    const rows=[];
    for(const day of forecast.days) {
      for(const event of day.events) {
        const row=el("tr");
        const values=[day.date+" · "+event.label,(event.direction==="out"?"−":"+")+money(event.amount),
          money(day.lowest),money(day.closing)];
        for(const value of values)row.append(el("td",value));
        rows.push(row);
      }
    }
    $("object-calendar-rows").replaceChildren(...rows);
    $("object-calendar-table").hidden=!rows.length;
    if(!rows.length){
      const empty=el("div");empty.className="panel empty-state";
      empty.append(el("strong","Нет движений за выбранный период"),el("p","Добавьте планы или подключите график в карточке объекта."));
      $("object-calendar-totals").append(empty);
    }
  }
  bind(form,load,report);
  await load(Object.fromEntries(new FormData(form)));
}
export async function showSchedule(object,people,api,report,reload) {
  const panel=$("object-schedule");
  panel.hidden=!object.settings||!["loan","mortgage","deposit","savings"].includes(object.kind);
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
