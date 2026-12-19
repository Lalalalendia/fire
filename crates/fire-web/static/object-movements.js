import {cabinetDay as cabinetToday} from "./cabinet-date.js";
import {formatMoney, metricGrid} from "./object-cards.js";
import {clearErrorOnEdit, correctionContext, movementFeedback, sameMagnitude} from "./movement-correction.js";

const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const date=value=>value.toISOString().slice(0,10);
const movementForm=$("object-movement-form"), cashForm=$("object-cash-form"), periodForm=$("object-period-form");
clearErrorOnEdit(movementForm);

export async function showMovements(object,people,api,report) {
  const panel=$("object-movements");
  const actual=["income","expense","property","other"].includes(object.kind);
  const plannedOnly=["loan","mortgage","deposit","savings","credit_card","installment","portfolio","margin"].includes(object.kind);
  const feeOnly=Boolean(object.schedule_binding)&&["loan","mortgage"].includes(object.kind);
  panel.hidden=(!actual&&!plannedOnly)||(object.kind==="savings"&&(!object.settings||object.settings.type==="daily_savings"));
  $("object-movement-rows").replaceChildren();
  $("object-movement-totals").replaceChildren();
  if(panel.hidden)return;
  const credit=["loan","mortgage"].includes(object.kind);
  panel.querySelector("h2").textContent=credit?(feeOnly?"Дополнительные расходы по кредиту":"Ручные движения по кредиту"):object.kind==="property"?"Аренда и другие движения":object.kind==="income"?"Поступления":object.kind==="expense"?"Расходы":plannedOnly?"Плановые движения":"Доходы и расходы";
  const path="/objects/"+object.id+"/movements";
  let accounts=[], pending=null, editing=null;
  const movementSubmit=movementForm.querySelector('button[type="submit"]');
  const cancel=$("object-movement-cancel");
  const names=new Map(people.map(person=>[person.id,person.label]));
  const today=cabinetToday(),now=new Date(today+"T00:00:00Z");
  const first=today.slice(0,7)+"-01";
  const last=date(new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,0)));
  const direction=["expense","loan","mortgage","credit_card","installment","margin"].includes(object.kind)?"out":"in";
  function resetEditor() {
    editing=null;
    movementForm.elements.kind.disabled=feeOnly;
    movementSubmit.textContent=feeOnly?"Добавить комиссию":"Добавить движение";
    cancel.hidden=true;
    correctionContext(movementForm,null);
    movementFeedback(movementForm);
    $("object-repeat").hidden=feeOnly||movementForm.elements.kind.value!=="planned";
  }
  resetEditor();
  cancel.onclick=()=>{
    if(movementSubmit.disabled)return;
    resetEditor();
    movementForm.elements.amount.value="";
    movementForm.elements.label.value="";
    movementForm.elements.date.value=today;
    movementForm.elements.direction.value=direction;
  };
  movementForm.reset();
  movementForm.elements.date.value=today;
  movementForm.elements.direction.value=direction;
  movementForm.elements.kind.querySelector('option[value="actual"]').disabled=!actual;
  movementForm.elements.kind.value=actual?"actual":"planned";
  movementForm.hidden=Boolean(object.schedule_binding)&&!feeOnly;
  movementForm.elements.direction.disabled=feeOnly;
  movementForm.elements.account_id.disabled=feeOnly;
  movementForm.elements.occurrences.disabled=feeOnly;
  periodForm.elements.from.value=first;
  periodForm.elements.through.value=last;
  $("object-repeat").hidden=feeOnly||movementForm.elements.kind.value!=="planned";
  const active=people.filter(p=>!p.archived);
  $("object-cash-person").hidden=active.length<=1;
  cashForm.elements.person_id.replaceChildren(...active.map(p=>new Option(p.label,p.id)));
  const self=active.find(p=>p.is_self);
  if(self)cashForm.elements.person_id.value=self.id;
  movementForm.querySelector('button[type="submit"]').disabled=object.archived;
  cashForm.querySelector('button[type="submit"]').disabled=object.archived;
  async function loadAccounts() {
    accounts=(await api("/accounts")).filter(a=>a.kind==="cash");
    const select=movementForm.elements.account_id, previous=select.value;
    select.replaceChildren(new Option("Выбрать денежный счёт",""),...accounts.map(a=>
      new Option(a.label+" · "+a.currency+" · "+(names.get(a.person_id)??"Я"),a.id)));
    if(feeOnly)select.value=object.schedule_binding.account_id;
    else if(accounts.some(a=>a.id===previous))select.value=previous;
  }
  async function loadRows() {
    const query=new URLSearchParams(new FormData(periodForm));
    const data=await api(path+"?"+query);
    const totals=$("object-movement-totals");
    totals.replaceChildren(el("p",(plannedOnly?"Плановые движения · ":"Фактические движения · ")+periodForm.elements.from.value+" — "+periodForm.elements.through.value));
    if(credit)totals.append(el("p",(object.schedule_binding?"Регулярные платежи уже берутся из графика кредита.":"Для регулярных платежей настройте условия кредита и привяжите график к денежному счёту.")+" Здесь учитываются дополнительные расходы (например, страховка); они не уменьшают основной долг. Досрочные взносы вводятся в отдельном разделе."));
    if(!plannedOnly&&data.totals.length===0)totals.append(el("p","Нет фактических движений за период."));
    for(const t of data.totals)metricGrid(totals,[
      ["Доходы",formatMoney({amount:t.income,currency:t.currency}),t.currency],
      ["Расходы",formatMoney({amount:t.expense,currency:t.currency}),t.currency],
      ["Чистый результат",formatMoney({amount:t.net,currency:t.currency}),t.currency]
    ]);
    const accountNames=new Map(accounts.map(a=>[a.id,a.label]));
    const visibleRows=credit?data.rows.filter(item=>!item.generated):data.rows;
    if(credit&&!visibleRows.length)totals.append(el("p",feeOnly?"Дополнительных расходов за период нет.":"Ручных движений за период нет."));
    $("object-movement-rows").replaceChildren(...visibleRows.map(item=>{
      const row=el("tr");
      const status=item.kind==="actual"?"Факт":"План · остаток "+formatMoney({amount:item.remaining,currency:item.currency});
      for(const value of [item.date+" · "+item.label,formatMoney({amount:item.amount,currency:item.currency}),status,
        (accountNames.get(item.account_id)??"Счёт")+" · "+(names.get(item.person_id)??"Архив")])row.append(el("td",value));
      const cell=el("td");
      const removable=!object.archived&&!item.generated&&(item.kind==="actual"?item.editable:sameMagnitude(item.amount,item.remaining));
      if(removable){
        const button=el("button","Удалить");
        button.type="button";button.className="secondary";
        button.addEventListener("click",async()=>{
          if(movementSubmit.disabled||editing)return report("Сначала завершите или отмените текущее исправление.",true);
          const original=[item.date,item.label,formatMoney({amount:item.amount,currency:item.currency})].join(" · ");
          if(!confirm("Удалить ошибочную запись? "+original+
            (item.kind==="actual"?"\nОперация исчезнет из журнала, остаток будет пересчитан. Это не отмена банковского платежа.":"\nПлатёж исчезнет из плана, фактические деньги не изменятся.")))return;
          button.disabled=true;
          let saved=false;
          try{
            await api(path+"/"+item.kind+"/"+item.id+"/remove",{});saved=true;
            await loadRows();report("Запись удалена.");
          }catch(e){report(saved?"Запись удалена. Обновите страницу для получения актуальных данных.":e.message,!saved);}
          finally{button.disabled=false;}
        });
        cell.append(button);
      }else{
        cell.append(el("small",object.archived?"Архивный объект":item.generated?"Автоматический план":"Связанная запись · сначала проверьте связь"));
      }
      if(item.editable&&!object.archived){
        const edit=el("button","Исправить");
        edit.type="button";edit.className="secondary";
        edit.onclick=()=>beginCorrection(item);
        cell.prepend(edit);
      }
      if(item.revision>1)cell.append(correctionHistory(item));
      row.append(cell);
      return row;
    }));
  }
  function beginCorrection(item) {
    if(movementSubmit.disabled)return;
    editing=item;
    const fields=movementForm.elements;
    fields.kind.value="actual";
    fields.kind.disabled=true;
    fields.date.value=item.date;
    fields.direction.value=item.amount.startsWith("-")?"out":"in";
    fields.amount.value=item.amount.replace(/^-/,"");
    fields.label.value=item.label;
    fields.account_id.value=item.account_id;
    $("object-repeat").hidden=true;
    movementSubmit.textContent="Сохранить исправление";
    cancel.hidden=false;
    report();
    movementFeedback(movementForm);
    correctionContext(movementForm,item,accounts.find(a=>a.id===item.account_id)?.label??"");
    fields.amount.focus();
  }
  function correctionHistory(item) {
    const details=el("details"), list=el("div");
    details.append(el("summary","История исправлений"),list);
    let loading=false,loaded=false;
    details.ontoggle=async()=>{
      if(!details.open||loading||loaded)return;
      loading=true;
      try{
        const history=await api(path+"/"+item.id+"/corrections");
        for(const row of history){
          const before=row.previous;
          list.append(el("p","Версия "+row.revision+" · "+before.date+" · "+before.label+" · "+formatMoney(before)+
            " · "+(accounts.find(a=>a.id===before.account_id)?.label??"Прежний счёт")));
        }
        loaded=true;
      }catch(error){report(error.message,true);}
      finally{loading=false;}
    };
    return details;
  }
  function bind(form,action) {
    form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector('button[type="submit"]');
      if(button.disabled)return;
      button.disabled=true;
      if(form===movementForm){cancel.disabled=true;report();movementFeedback(form);}
      try{await action(Object.fromEntries(new FormData(form)));}
      catch(e){if(form===movementForm)movementFeedback(form,e.message,true);else report(e.message,true);}
      finally{button.disabled=object.archived&&form!==periodForm;if(form===movementForm)cancel.disabled=false;}
    };
  }
  movementForm.elements.kind.onchange=()=>{
    $("object-repeat").hidden=feeOnly||movementForm.elements.kind.value!=="planned";
  };
  bind(movementForm,async fields=>{
    const amount=fields.amount.trim().replace(/\s/g,"").replace(",",".");
    if(!/^\d+(\.\d{1,2})?$/.test(amount)||Number(amount)<=0)throw new Error("Укажите положительную сумму до двух знаков.");
    const body={account_id:feeOnly?object.schedule_binding.account_id:fields.account_id,date:fields.date,label:fields.label,
      amount:feeOnly||fields.direction==="out"?"-"+amount:amount};
    const correcting=editing;
    if(correcting){
      await api(path+"/"+correcting.id+"/corrections",{revision:correcting.revision,...body});
      resetEditor();
    }else{
      body.kind=feeOnly?"planned":fields.kind;
      body.occurrences=feeOnly?1:fields.kind==="planned"?Number(fields.occurrences):1;
      if(feeOnly)body.separate_fee=true;
      const key=JSON.stringify(body);
      if(pending?.key!==key)pending={id:crypto.randomUUID(),key};
      await api(path,{id:pending.id,...body});pending=null;
    }
    movementForm.elements.amount.value="";movementForm.elements.label.value="";
    if(fields.date<periodForm.elements.from.value)periodForm.elements.from.value=fields.date;
    if(fields.date>periodForm.elements.through.value)periodForm.elements.through.value=fields.date;
    const success=correcting?"Исправление сохранено.":"Движение записано.";
    try{await loadRows();report(success);movementFeedback(movementForm,success);}
    catch{const note=success+" Обновите страницу, чтобы увидеть актуальный результат.";report(note);movementFeedback(movementForm,note);}
  });
  bind(cashForm,async fields=>{
    const account=await api("/accounts",{kind:"cash",label:fields.label,currency:fields.currency,person_id:fields.person_id||null});
    cashForm.elements.label.value="";await loadAccounts();
    if(!feeOnly)movementForm.elements.account_id.value=account.id;
    report("Денежный счёт создан.");
  });
  bind(periodForm,loadRows);
  await loadAccounts();await loadRows();
}
