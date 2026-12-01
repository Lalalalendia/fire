import {formatMoney, metricGrid} from "/object-cards.js";

const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const localDate=value=>new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(value);
const movementForm=$("object-movement-form"), cashForm=$("object-cash-form"), periodForm=$("object-period-form");

export async function showMovements(object,people,api,report) {
  const panel=$("object-movements");
  const actual=["income","expense","property","other"].includes(object.kind);
  const plannedOnly=["loan","mortgage","deposit","savings","credit_card","installment","portfolio","margin"].includes(object.kind);
  panel.hidden=(!actual&&!plannedOnly)||(object.kind==="savings"&&(!object.settings||object.settings.type==="daily_savings"));
  $("object-movement-rows").replaceChildren();
  $("object-movement-totals").replaceChildren();
  if(panel.hidden)return;
  const path="/objects/"+object.id+"/movements";
  let accounts=[], pending=null, editing=null;
  const movementSubmit=movementForm.querySelector('button[type="submit"]');
  const cancel=$("object-movement-cancel");
  const names=new Map(people.map(person=>[person.id,person.label]));
  const today=new Date();
  const first=new Date(today.getFullYear(),today.getMonth(),1);
  const last=new Date(today.getFullYear(),today.getMonth()+1,0);
  const direction=["expense","loan","mortgage","credit_card","installment","margin"].includes(object.kind)?"out":"in";
  function resetEditor() {
    editing=null;
    movementForm.elements.kind.disabled=false;
    movementSubmit.textContent="Добавить движение";
    cancel.hidden=true;
  }
  resetEditor();
  cancel.onclick=()=>{
    if(movementSubmit.disabled)return;
    resetEditor();
    movementForm.elements.amount.value="";
    movementForm.elements.label.value="";
    movementForm.elements.date.value=localDate(today);
    movementForm.elements.direction.value=direction;
  };
  movementForm.reset();
  movementForm.elements.date.value=localDate(today);
  movementForm.elements.direction.value=direction;
  movementForm.elements.kind.querySelector('option[value="actual"]').disabled=!actual;
  movementForm.elements.kind.value=actual?"actual":"planned";
  movementForm.hidden=Boolean(object.schedule_binding);
  periodForm.elements.from.value=localDate(first);
  periodForm.elements.through.value=localDate(last);
  $("object-repeat").hidden=actual;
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
    if(accounts.some(a=>a.id===previous))select.value=previous;
  }
  async function loadRows() {
    const query=new URLSearchParams(new FormData(periodForm));
    const data=await api(path+"?"+query);
    const totals=$("object-movement-totals");
    totals.replaceChildren(el("p","Фактические движения · "+periodForm.elements.from.value+" — "+periodForm.elements.through.value));
    if(data.totals.length===0)totals.append(el("p","Нет фактических движений за период."));
    for(const t of data.totals)metricGrid(totals,[
      ["Доходы",formatMoney({amount:t.income,currency:t.currency}),t.currency],
      ["Расходы",formatMoney({amount:t.expense,currency:t.currency}),t.currency],
      ["Чистый результат",formatMoney({amount:t.net,currency:t.currency}),t.currency]
    ]);
    const accountNames=new Map(accounts.map(a=>[a.id,a.label]));
    $("object-movement-rows").replaceChildren(...data.rows.map(item=>{
      const row=el("tr");
      const status=item.kind==="actual"?"Факт":"План · остаток "+formatMoney({amount:item.remaining,currency:item.currency});
      for(const value of [item.date+" · "+item.label,formatMoney({amount:item.amount,currency:item.currency}),status,
        (accountNames.get(item.account_id)??"Счёт")+" · "+(names.get(item.person_id)??"Архив")])row.append(el("td",value));
      const cell=el("td"), button=el("button","Удалить");
      button.type="button";button.className="secondary";
      button.addEventListener("click",async()=>{
        if(!confirm("Удалить ошибочную запись? Связанные с исполнением операции удалить нельзя."))return;
        button.disabled=true;
        try{await api(path+"/"+item.kind+"/"+item.id+"/remove",{});await loadRows();report("Запись удалена.");}
        catch(e){report(e.message,true);}finally{button.disabled=false;}
      });
      if(!item.generated)cell.append(button);else cell.textContent="Автоматический план";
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
    fields.amount.focus();
  }
  function correctionHistory(item) {
    const details=el("details"), list=el("div");
    details.append(el("summary","История исправлений"),list);
    details.ontoggle=async()=>{
      if(!details.open||list.children.length)return;
      try{
        const history=await api(path+"/"+item.id+"/corrections");
        for(const row of history){
          const before=row.previous;
          list.append(el("p",before.date+" · "+before.label+" · "+formatMoney(before)));
        }
      }catch(error){report(error.message,true);}
    };
    return details;
  }
  function bind(form,action) {
    form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector('button[type="submit"]');button.disabled=true;
      try{await action(Object.fromEntries(new FormData(form)));}catch(e){report(e.message,true);}
      finally{button.disabled=object.archived&&form!==periodForm;}
    };
  }
  movementForm.elements.kind.onchange=()=>{
    $("object-repeat").hidden=movementForm.elements.kind.value!=="planned";
  };
  bind(movementForm,async fields=>{
    const amount=fields.amount.trim().replace(/\s/g,"").replace(",",".");
    if(!/^\d+(\.\d{1,2})?$/.test(amount)||Number(amount)<=0)throw new Error("Укажите положительную сумму до двух знаков.");
    const body={account_id:fields.account_id,date:fields.date,label:fields.label,
      amount:fields.direction==="out"?"-"+amount:amount};
    const correcting=editing;
    if(correcting){
      await api(path+"/"+correcting.id+"/corrections",{revision:correcting.revision,...body});
      resetEditor();
    }else{
      body.kind=fields.kind;
      body.occurrences=fields.kind==="planned"?Number(fields.occurrences):1;
      const key=JSON.stringify(body);
      if(pending?.key!==key)pending={id:crypto.randomUUID(),key};
      await api(path,{id:pending.id,...body});pending=null;
    }
    movementForm.elements.amount.value="";movementForm.elements.label.value="";
    if(fields.date<periodForm.elements.from.value)periodForm.elements.from.value=fields.date;
    if(fields.date>periodForm.elements.through.value)periodForm.elements.through.value=fields.date;
    await loadRows();report(correcting?"Исправление сохранено.":"Движение записано.");
  });
  bind(cashForm,async fields=>{
    const account=await api("/accounts",{kind:"cash",label:fields.label,currency:fields.currency,person_id:fields.person_id||null});
    cashForm.elements.label.value="";await loadAccounts();
    movementForm.elements.account_id.value=account.id;
    report("Денежный счёт создан.");
  });
  bind(periodForm,loadRows);
  await loadAccounts();await loadRows();
}
