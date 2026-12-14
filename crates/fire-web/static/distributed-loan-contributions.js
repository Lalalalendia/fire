import {formatMoney,metricGrid} from "./object-cards.js";
import {node,field,button,form,money,cents,table,loanPath} from "./distributed-loan-controls.js";

const statuses={covered:"Покрыто поступлениями",overdue_at_snapshot:"Недоплата на дату расчёта",
  deadline_passed_unverified:"Срок прошёл · уточните",due_today:"Срок сегодня",
  due_soon:"В ближайшие 7 дней",scheduled:"Запланировано"};

function personReport(parent,row,title){
  parent.append(node("h4",title));
  metricGrid(parent,[["Чистые поступления с начала графика",formatMoney(row.net_received)],
    ["Запланировано к дате расчёта",formatMoney(row.due_through_snapshot)],
    ["Не покрыто к дате расчёта",formatMoney(row.remaining_due_at_snapshot)],
    ["Просроченная недоплата",formatMoney(row.overdue_at_snapshot)],
    ["Поступления сверх всего графика",formatMoney(row.excess_after_plan)]]);
  if(Number(row.refund_deficit.amount)>0)parent.append(node("p","Возвраты с начала графика превышают поступления на "+formatMoney(row.refund_deficit)+". Проверьте начальную дату."));
  table(parent,["Срок","План","Покрыто","Осталось","Состояние"],row.rows.map(row=>[
    row.due_on,formatMoney(row.planned),formatMoney(row.covered_at_snapshot),
    formatMoney(row.remaining_at_snapshot),statuses[row.status]??row.status]));
}
function monthlyDates(start,count){
  const first=new Date(start+"T00:00:00Z");
  if(!Number.isFinite(first.getTime())||!Number.isInteger(count)||count<1||count>60)
    throw Error("Укажите дату и количество месяцев от 1 до 60.");
  const day=first.getUTCDate(),dates=[];
  for(let i=0;i<count;i++){
    const month=new Date(first);
    month.setUTCDate(1);month.setUTCMonth(first.getUTCMonth()+i);
    const end=new Date(month);end.setUTCMonth(end.getUTCMonth()+1,0);
    month.setUTCDate(Math.min(day,end.getUTCDate()));
    dates.push(month.toISOString().slice(0,10));
  }
  return dates;
}
function editor(parent,state,data,path,render){
  const snapshot=state.snapshot,loan=snapshot.terms.owner.loan,currency=loan.principal.currency;
  const options=snapshot.result.participants.map(row=>[row.participant_id,state.name(row.participant_id)]);
  if(!options.length){parent.append(node("p","Нет участников для графика."));return;}
  const el=form(parent,"dist-contribution-plan","Настроить график взносов",el=>state.run(async()=>{
    const entries=[...rows.children].map(row=>({
      participant_id:row.querySelector("select").value,due_on:row.querySelector('input[type="date"]').value,
      amount:money(row.querySelector('input[type="text"]').value,currency)
    }));
    if(!entries.length&&!clear.checked)throw Error("Подтвердите пустой график.");
    const start=el.elements.starts_on.value;
    if(entries.some(row=>row.due_on<start||cents(row.amount.amount)===0n))throw Error("Проверьте даты и суммы взносов.");
    if(new Set(entries.map(row=>row.participant_id+":"+row.due_on)).size!==entries.length)
      throw Error("У участника может быть только один плановый взнос на дату.");
    const saved=await state.api(path,{financial_revision:snapshot.revision,plan_revision:data.plan_revision,
      plan:{starts_on:start,entries}});
    if(state.active()&&parent.isConnected){render(saved);state.report("График взносов сохранён.");}
  }));
  el.append(node("p","Это согласованные общие поступления от участника, а не банковский график. Учитываются все его поступления с начальной даты за вычетом возвратов, в том числе деньги на личные авансы. Покрытие не означает своевременную оплату или погашение банковского долга.","muted-copy"));
  const start=field(el,"starts_on","Начало учёта поступлений",{type:"date",value:data.plan?.starts_on??loan.balance_on});
  start.min=loan.balance_on;
  const rows=node("div",undefined,"stack");rows.id="dist-contribution-rows";
  const add=({participant_id=options[0][0],due_on=loan.as_of,amount={amount:""}}={})=>{
    if(rows.children.length>=512)throw Error("Не более 512 плановых взносов.");
    const row=node("div",undefined,"grid event-editor");
    field(row,"","Участник",{options,value:participant_id}).removeAttribute("name");
    field(row,"","Срок",{type:"date",value:due_on}).removeAttribute("name");
    const amountInput=field(row,"amount","Сумма",{value:String(amount.amount)});amountInput.removeAttribute("name");
    row.append(button("Удалить взнос",()=>row.remove()));rows.append(row);
  };
  for(const entry of data.plan?.entries??[])add(entry);
  const series=node("div",undefined,"grid event-editor");
  const who=field(series,"","Участник серии",{options,value:options[0][0],required:false});
  const first=field(series,"","Первая дата",{type:"date",value:loan.as_of,required:false});
  const amount=field(series,"series_amount","Ежемесячный взнос",{required:false});
  const count=field(series,"","Количество месяцев",{type:"number",value:"12",required:false});count.min="1";count.max="60";count.step="1";
  series.append(button("Добавить ежемесячную серию",()=>{
    if(state.busy)return;
    try{
      const value=money(amount.value,currency);
      if(cents(value.amount)===0n)throw Error("Сумма должна быть положительной.");
      const dates=monthlyDates(first.value,Number(count.value));
      if(rows.children.length+dates.length>512)throw Error("Не более 512 взносов.");
      for(const date of dates)add({participant_id:who.value,due_on:date,amount:value});
    }catch(error){state.report(error.message,true);}
  }));
  const label=node("label","Подтверждаю сохранение пустого графика","inline-field"),clear=node("input");
  clear.type="checkbox";label.prepend(clear);
  el.append(rows,button("+ Добавить взнос",()=>{
    try{add();}catch(error){state.report(error.message,true);}
  }),series,label,button("Сохранить график взносов",null,"submit"));
}
export function contributionPanel(parent,state,{accessId=null,onDenied=null}={}){
  const panel=node("section",undefined,"panel parameters stack");
  panel.id=accessId?"dist-shared-contributions":"dist-contributions";
  const content=node("div",undefined,"stack");let sequence=0;
  const path=(accessId?"/shared-distributed-loans/"+encodeURIComponent(accessId):loanPath(state.snapshot.id))+"/contribution-plan";
  const active=()=>state.active()&&panel.isConnected;
  const render=data=>{
    if(!active())return;
    content.replaceChildren();
    if(accessId){
      if(!data.configured){content.append(node("p","Индивидуальный график взносов не задан."));return;}
      content.append(node("p","Поступления с "+data.starts_on+" · расчёт на "+data.as_of));
      if(data.snapshot_stale)content.append(node("p","Суммы относятся к сохранённой дате, более поздние платежи не учтены."));
      personReport(content,data.contributions,"Мой график взносов");
    }else{
      if(data.financial_revision!==state.snapshot.revision){
        content.append(node("p","Финансовая ревизия изменилась. Обновите кредит."));return;
      }
      content.append(node("p","Версия графика: "+data.plan_revision+" · финансовая ревизия: "+data.financial_revision));
      if(data.report){
        content.append(node("p","Поступления с "+data.report.starts_on+" · расчёт на "+data.report.as_of));
        if(data.report.snapshot_stale)content.append(node("p","Суммы относятся к сохранённой дате, более поздние платежи не учтены."));
        for(const row of data.report.participants)personReport(content,row,state.name(row.participant_id));
      }
      editor(content,state,data,path,render);
    }
  };
  const load=async()=>{
    const seq=++sequence;
    content.replaceChildren(node("p","Загрузка графика…"));
    try{
      const data=await state.api(path);
      if(active()&&seq===sequence)render(data);
    }catch(error){
      if(!active()||seq!==sequence)return;
      if(accessId&&error.status===404&&onDenied){await onDenied();return;}
      content.replaceChildren(node("p","График недоступен. Повторите обновление."));
    }
  };
  panel.append(node("h3",accessId?"План моих взносов":"Плановые взносы участников"),
    node("p","Сравнение с чистыми поступлениями, не с банковским долгом. Ранний взнос покрывает следующие сроки; возврат уменьшает покрытие.","muted-copy"),
    button(accessId?"Обновить мой график":"Загрузить сохранённый график",()=>state.run(load)),content);
  parent.append(panel);void load();
}
