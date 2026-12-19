import {formatMoney,metricGrid} from "./object-cards.js";
import {node,field,button,form,fields,today,decimal,money,cents,table,pages,loanPath} from "./distributed-loan-controls.js";
import {paymentForm,forecastForm} from "./distributed-loan-payment.js";
import {reviewPanel,privatePanel} from "./distributed-loan-review.js";
import {statementPanel} from "./distributed-loan-statement.js";
import {ownerAccessPanel,sharedPanel,loadShared} from "./distributed-loan-sharing.js";
import {calendarPanel} from "./distributed-loan-calendar.js";
import {contractPanel} from "./distributed-loan-contract.js";
import {situationBackHref} from "./situation-workspace.js";

const root=()=>document.getElementById("cabinet-view-distributed");
const base="/distributed-loans";
let session=null;
function setSelectedLoan(id=null){
  const url=new URL(location.href);
  if(id)url.searchParams.set("distribution",id);
  else for(const key of ["distribution","situation","section","situation-on","situation-revision"])url.searchParams.delete(key);
  if(url.href!==location.href)history.replaceState(history.state,"",url);
}
export function clearDistributedLoans(){
  if(session?.snapshot)setSelectedLoan();
  session=null;const el=root();el?.replaceChildren();el?.removeAttribute("aria-busy");
}
export async function showDistributedLoans(people,api,report,alive){
  clearDistributedLoans();
  const state={people,api,report,alive,loans:[],banks:[],bankOptions:[],shared:[],snapshot:null,busy:false};
  session=state;
  state.active=()=>session===state&&alive();
  state.run=async(action)=>{
    if(!state.active()||state.busy)return;
    state.busy=true;const el=root();el.setAttribute("aria-busy","true");report();
    const controls=[...el.querySelectorAll("button,input,select")].filter(control=>!control.disabled);
    // Keep form values available to FormData during the synchronous start of the action.
    let task;
    try{
      task=action();controls.forEach(control=>control.disabled=true);
      await task;
    }catch(error){if(state.active())report(error.message,true);}
    finally{
      if(state.active()){
        state.busy=false;el.removeAttribute("aria-busy");
        controls.forEach(control=>{if(control.isConnected)control.disabled=false;});
      }
    }
  };
  state.name=id=>state.people.find(person=>person.id===id)?.label??id;
  state.load=async(id)=>{
    const snapshot=await api(loanPath(id));
    if(!state.active())return;
    state.snapshot=snapshot;setSelectedLoan(snapshot.id);render(state);
  };
  state.reload=async()=>{
    const [loans,objects,shared,bankOptions]=await Promise.all([pages(api,base,"loans"),pages(api,"/objects","objects"),
      loadShared(api),pages(api,base+"/bank-options","banks")]);
    if(!state.active())return;
    state.shared=shared;state.loans=loans;state.bankOptions=bankOptions;state.banks=objects.filter(object=>!object.archived&&["loan","mortgage"].includes(object.kind));
    if(state.snapshot)await state.load(state.snapshot.id);else render(state);
  };
  state.save=async(terms,revision=state.snapshot.revision)=>{
    const snapshot=state.snapshot;
    if(snapshot.revision!==revision)throw Error("Расчёт устарел. Обновите кредит.");
    // If the response is lost, force a fresh read before another write.
    try{
      const saved=await api(loanPath(snapshot.id),{revision,label:snapshot.label,terms});
      if(!state.active())return;
      state.snapshot={...snapshot,...saved,terms};
      render(state);report("Изменения сохранены.");
    }catch(error){
      if(state.active()){
        try{await state.load(snapshot.id);}catch{
          if(state.active()){state.snapshot=null;render(state);}
        }
      }
      throw error;
    }
  };
  await state.reload();
  const query=new URLSearchParams(location.search),id=query.get("distribution");
  if(state.active()&&state.loans.some(loan=>loan.id===id))await state.load(id);
}
function createForm(parent,state){
  const available=state.bankOptions;
  const people=state.people.filter(person=>!person.archived);
  if(!available.length||!people.length){
    const empty=node("div",undefined,"panel parameters stack");
    empty.append(node("h3","Создание кредита"),
      node("p","Нужны действующий банковский кредит без распределения и люди в справочнике."));
    const objects=node("a","Перейти к объектам");objects.href="#objects";
    const settings=node("a","Открыть справочник людей");settings.href="#settings";
    empty.append(objects,settings);parent.append(empty);return;
  }
  const options=[["","Выберите человека"],...people.map(person=>[person.id,person.label])];
  const el=form(parent,"dist-create","Новый распределённый кредит",el=>state.run(async()=>{
    const v=fields(el),opening=available.find(bank=>bank.id===v.bank_object_id)?.opening;
    const currency=opening?.principal.currency??v.currency;
    const shares=[...rows.children].map(row=>({
      participant_id:row.querySelector("select").value,principal:money(row.querySelector("input").value,currency)
    }));
    if(!shares.length||shares.some(share=>!share.participant_id||cents(share.principal.amount)===0n))
      throw Error("Добавьте участников и укажите положительные доли.");
    if(new Set(shares.map(share=>share.participant_id)).size!==shares.length)
      throw Error("Участник указан несколько раз.");
    const principal=opening?.principal??money(v.principal,currency);
    if(shares.reduce((sum,share)=>sum+cents(share.principal.amount),0n)!==cents(principal.amount))
      throw Error("Сумма долей должна совпадать с суммой кредита.");
    const id=crypto.randomUUID();
    try{
      await state.api(base,{id,bank_object_id:v.bank_object_id,label:v.label,terms:{
        owner:{owner_id:v.owner_id,loan:{principal,shares,annual_percent:opening?.annual_percent??decimal(v.annual_percent,8),
          rate_changes:opening?.rate_changes??[],balance_on:opening?.balance_on??v.balance_on,
          as_of:opening?.balance_on??v.balance_on,day_count:opening?.day_count??v.day_count,payments:[]},
          advances:[],reimbursements:[]},movements:[]
      }});
      if(!state.active())return;
      await state.load(id);await state.reload();state.report("Распределённый кредит создан.");
    }catch(error){
      if(state.active())await state.reload().catch(()=>{});
      throw error;
    }
  }));
  el.append(node("p","Укажите первоначальный основной долг без ранее начисленных процентов. Договорный заёмщик должен совпадать с карточкой банковского кредита.","muted-copy"));
  const grid=node("div",undefined,"grid");el.append(grid);
  const bank=field(grid,"bank_object_id","Банковский кредит",{options:available.map(bank=>[bank.id,bank.label]),value:available[0].id});
  field(grid,"label","Название").maxLength=120;
  field(grid,"owner_id","Основной заёмщик",{options});
  const currency=field(grid,"currency","Валюта",{options:["RUB","BYN","KZT","USD","EUR"].map(c=>[c,c]),value:"RUB"});
  const principal=field(grid,"principal","Первоначальный основной долг");
  const rate=field(grid,"annual_percent","Годовая ставка, %");
  const date=field(grid,"balance_on","Дата начала расчёта",{type:"date",value:today()});
  const basis=field(grid,"day_count","Начисление процентов",{options:[["actual_365_fixed","Факт / 365"],["actual_by_calendar_year","По календарному году"]],value:"actual_365_fixed"});
  const openingHelp=node("p","","muted-copy");
  function syncBank(){
    const terms=available.find(item=>item.id===bank.value)?.opening;
    currency.disabled=Boolean(terms);principal.readOnly=rate.readOnly=date.readOnly=Boolean(terms);
    basis.disabled=Boolean(terms?.day_count);
    currency.value=terms?.principal.currency??"RUB";principal.value=terms?.principal.amount??"";
    rate.value=terms?.annual_percent??"";date.value=terms?.balance_on??today();
    basis.value=terms?.day_count??"actual_365_fixed";
    openingHelp.textContent=terms?"Условия взяты из банковской карточки. Здесь укажите только участников и доли.":
      "Карточка банка пока без условий. Введите данные из договора.";
  }
  bank.addEventListener("change",syncBank);syncBank();el.append(openingHelp);
  const rows=node("div",undefined,"stack");rows.id="dist-shares";
  el.append(node("h4","Кому распределены деньги"),node("p","Заёмщик может не иметь собственной доли.","muted-copy"),rows);
  const add=()=>{
    if(rows.children.length>=100)return;
    const row=node("div",undefined,"event-editor grid");
    field(row,"","Участник",{options}).removeAttribute("name");
    field(row,"principal","Доля").removeAttribute("name");
    row.append(button("Удалить",()=>row.remove()));rows.append(row);
  };
  add();el.append(button("+ Добавить участника",add),button("Создать кредит",null,"submit"));
}
function overview(parent,state){
  const heading=node("div",undefined,"panel-heading");
  heading.append(node("h2","Распределённые кредиты"),button("Обновить",()=>state.run(()=>state.reload())));
  parent.append(heading,node("p","Учёт банковского долга и личных взаиморасчётов. Записи в FIRE не переводят деньги и не меняют банковский договор.","muted-copy"));
  if(!state.loans.length)parent.append(node("p","Распределённых кредитов пока нет."));
  for(const loan of state.loans){
    const card=node("section",undefined,"panel parameters stack");
    card.append(node("h3",loan.label),node("p","Основной заёмщик: "+state.name(loan.borrower_id)));
    metricGrid(card,[["Основной долг банку",formatMoney(loan.bank_principal)],
      ["Личные требования",formatMoney(loan.private_claims_total??loan.owner_claims_total)],
      ["Дата расчёта",loan.as_of]]);
    card.append(button("Открыть кредит",()=>state.run(()=>state.load(loan.id))));parent.append(card);
  }
  sharedPanel(parent,state);createForm(parent,state);
}
function details(parent,state){
  const snapshot=state.snapshot,terms=snapshot.terms,result=snapshot.result,owner=result.owner,bank=owner.loan;
  const currency=bank.bank_principal.currency,date=terms.owner.loan.as_of;
  const title=node("div",undefined,"panel-heading");
  title.append(node("h2",snapshot.label),button("Обновить кредит",()=>state.run(()=>state.load(snapshot.id))),button("К списку",()=>state.run(async()=>{state.snapshot=null;setSelectedLoan();await state.reload();})));
  const returnToSituation=situationBackHref("distribution");
  if(returnToSituation){const back=node("a","← К ситуации");back.href=returnToSituation;title.append(back);}
  parent.append(title,node("p","Расчёт на "+date+" · ревизия "+snapshot.revision+" · заёмщик: "+state.name(snapshot.borrower_id),"muted-copy"));
  const card=node("section",undefined,"panel parameters stack");card.id="dist-balances";
  metricGrid(card,[["Основной долг банку",formatMoney(bank.bank_principal)],
    ["Неоплаченные банковские проценты",formatMoney(bank.bank_interest)],
    ["Личные требования",formatMoney(result.private?.remaining_claims??owner.owner_claims_total)],
    ["Чистые вложения заёмщика",formatMoney(result.private?.owner_net_cash_outflow_after_interest??owner.owner_net_cash_outflow)],
    ["Средства участников не применены",formatMoney(result.cash_held)],
    ["Просрочено по личным соглашениям",formatMoney(result.private?.overdue)]]);
  const rows=bank.participants.map(person=>{
    const claim=owner.claims.find(row=>row.participant_id===person.participant_id);
    const personal=result.private?.participants.find(row=>row.participant_id===person.participant_id);
    const cash=result.participants.find(row=>row.participant_id===person.participant_id);
    return [state.name(person.participant_id),formatMoney(person.principal),formatMoney(person.interest),
      formatMoney(personal?.remaining_claims??{amount:claim?centsText(cents(claim.principal.amount)+cents(claim.interest.amount)):"0",currency}),
      formatMoney(personal?.total_obligation??claim?.total_obligation??{amount:centsText(cents(person.principal.amount)+cents(person.interest.amount)),currency}),formatMoney(cash?.unapplied)];
  });
  card.append(node("h3","Остатки участников"));
  table(card,["Участник","Тело банка","Проценты банка","Личный долг","Всего должен","Свободные средства"],rows);
  parent.append(card);calendarPanel(parent,state);
  const advance=form(parent,"dist-date","Дата расчёта",el=>state.run(async()=>{
    const next=structuredClone(terms);next.owner.loan.as_of=fields(el).date;await state.save(next);
  }));
  field(advance,"date","Рассчитать на дату",{type:"date",value:date}).min=date;
  advance.append(button("Пересчитать",null,"submit"));
  const people=result.participants.map(person=>[person.participant_id,state.name(person.participant_id)]);
  if(people.length){
    const movement=form(parent,"dist-receipt","Поступление или возврат денег",el=>state.run(async()=>{
      const v=fields(el),next=structuredClone(terms);
      if(v.date<date)throw Error("Дата раньше текущего расчёта.");
      next.owner.loan.as_of=v.date;next.movements.push({id:crypto.randomUUID(),participant_id:v.participant_id,date:v.date,amount:money(v.amount,currency),kind:v.kind});
      await state.save(next);
    }));
    movement.append(node("p","Поступление само по себе не уменьшает долг перед банком.","muted-copy"));
    field(movement,"participant_id","Участник",{options:people,value:people[0][0]});
    field(movement,"kind","Операция",{options:[["receipt","Получено от участника"],["refund","Возвращено участнику"]],value:"receipt"});
    field(movement,"date","Дата",{type:"date",value:date}).min=date;
    field(movement,"amount","Сумма");movement.append(button("Записать поступление / возврат",null,"submit"));
    const reimburse=form(parent,"dist-reimburse","Возмещение личного аванса",el=>state.run(async()=>{
      const v=fields(el),next=structuredClone(terms);
      if(v.date<date)throw Error("Дата раньше текущего расчёта.");
      next.owner.loan.as_of=v.date;next.owner.reimbursements.push({participant_id:v.participant_id,date:v.date,
        principal:money(v.principal,currency),interest:money(v.interest,currency)});
      await state.save(next);
    }));
    reimburse.append(node("p","Используются ранее полученные средства этого участника. Банковский остаток не меняется.","muted-copy"));
    field(reimburse,"participant_id","Участник",{options:people,value:people[0][0]});
    field(reimburse,"date","Дата",{type:"date",value:date}).min=date;
    field(reimburse,"principal","Возврат тела личного аванса",{value:"0"});
    field(reimburse,"interest","Возврат оплаченных за участника банковских процентов",{value:"0"});
    reimburse.append(button("Записать возмещение",null,"submit"));
  }
  ownerAccessPanel(parent,state);paymentForm(parent,state);privatePanel(parent,state);forecastForm(parent,state);contractPanel(parent,state);reviewPanel(parent,state);statementPanel(parent,state);
  const history=node("section",undefined,"panel parameters stack");
  history.append(node("h3","История банковских платежей"));
  table(history,["Дата","Тело","Проценты"],terms.owner.loan.payments.map(payment=>[
    payment.date,formatMoney(payment.bank_principal),formatMoney(payment.bank_interest)]));
  parent.append(history);
}
function centsText(value){
  const digits=value.toString().padStart(3,"0");return digits.slice(0,-2)+"."+digits.slice(-2);
}
function render(state){
  if(!state.active())return;
  const parent=root();parent.replaceChildren();
  if(state.snapshot)details(parent,state);else overview(parent,state);
}
