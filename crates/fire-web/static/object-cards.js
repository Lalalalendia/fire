// Presentation only: monetary values are already computed by the server.
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
export function formatMoney(money) {
  if(!money||money.amount===null||money.amount===undefined)return "Не указано";
  const [whole,fraction=""]=String(money.amount).split(".");
  const symbol=({RUB:"₽",USD:"$",EUR:"€"})[money.currency]??money.currency;
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,"\u00a0")+","+fraction.padEnd(2,"0")+" "+symbol;
}
export function nextLoanMovement(result,today) {
  const ordinary=result?.payments?.find(p=>p.date>=today);
  // Server amounts are exact cents, possibly serialized with trailing zeroes.
  const cents=value=>{const [whole,fraction=""]=String(value).split(".");return BigInt(whole+fraction.padEnd(2,"0").slice(0,2));};
  const paid=event=>cents(event.amount.amount)-cents(event.excess.amount);
  const extra=result?.prepayments?.find((p,i)=>p.date>=today
    &&result.history?.event_statuses?.[i]!=="recorded"&&paid(p)>0n);
  if(!extra||ordinary&&ordinary.date<=extra.date)return ordinary?{...ordinary,kind:"regular"}:null;
  const applied=paid(extra).toString().padStart(3,"0");
  return {date:extra.date,kind:"extra",payment:{amount:applied.slice(0,-2)+"."+applied.slice(-2),currency:extra.amount.currency}};
}
export function metricGrid(container,entries) {
  const grid=el("div");grid.className="loan-metrics";
  for(const [label,value,detail,valueId] of entries){
    const item=el("div");item.className="loan-metric";
    const amount=el("strong",value);if(valueId)amount.id=valueId;
    item.append(el("small",label),amount);
    if(detail)item.append(el("small",detail));
    grid.append(item);
  }
  container.append(grid);
}
function fact(container,label,value,detail,missing=false) {
  const group=el("div");group.className="object-card-fact";
  const display=el("strong",value);
  if(missing)display.className="object-card-missing";
  group.append(el("small",label),display);
  if(detail)group.append(el("small",detail));
  container.append(group);
}
const debts=new Set(["loan","mortgage","credit_card","installment","margin"]);
const manual=new Set(["income","expense","property","other"]);
const assets=new Set(["loan","mortgage","credit_card","installment","margin","deposit","savings","portfolio","property"]);

export function cardStatus(object) {
  if(object.archived)return "В архиве";
  if(!object.configured&&!manual.has(object.kind))return "Не настроен";
  return null;
}

export function renderCardPreview(container,object,portfolioRows=null) {
  container.replaceChildren();
  container.className="object-card-preview";
  const p=object.preview;
  if(!p||object.archived){container.hidden=true;return;}
  container.hidden=false;
  if(!object.configured&&!manual.has(object.kind)&&!p.valuation?.value){
    const note=debts.has(object.kind)?"Указать условия и остаток долга":object.kind==="cash"?"Подключить денежный счёт":"Указать условия продукта";
    fact(container,debts.has(object.kind)?"Сумма долга":"Сумма","Не указана",note,true);
    return;
  }
  if(p.cash){
    fact(container,"Остаток по журналу",formatMoney(p.cash));
  }else if(p.portfolio_linked){
    const values=portfolioRows?.filter(row=>row.value)??[];
    if(values.length){
      for(const row of values)fact(container,row.partial?"Известная стоимость бумаг · неполная оценка":"Стоимость бумаг по котировкам",
        formatMoney(row.value),"Оценка на "+row.valued_on+" · без вычета маржи");
    }else if(portfolioRows)fact(container,"Стоимость бумаг","Нет оценки","Проверьте сделки и котировки",true);
    else fact(container,"Портфель","Подключён","Оценка в карточке портфеля");
  }else if(p.valuation?.value){
    fact(container,debts.has(object.kind)?"Сохранённый остаток долга":"Сохранённая оценка",
      formatMoney(p.valuation.value),"На "+p.valuation.date);
  }else if(p.initial?.value){
    fact(container,debts.has(object.kind)?"Исходный основной долг":"Первоначальная сумма",
      formatMoney(p.initial.value),"На "+p.initial.date+" · не текущий остаток");
  }else if(assets.has(object.kind)){
    fact(container,debts.has(object.kind)?"Остаток долга":"Оценка","Не указана",null,true);
  }
  if(manual.has(object.kind)){
    if(p.monthly_actuals.length){
      for(const row of p.monthly_actuals){
        const metric=object.kind==="income"?["Доходы за месяц",row.income]:object.kind==="expense"?["Расходы за месяц",row.expense]:["Итог за месяц",row.net];
        fact(container,metric[0]+" · факт",formatMoney({amount:metric[1],currency:row.currency}),
          "По "+p.as_of+" · "+row.currency);
      }
    }else if(object.kind!=="property")fact(container,"Движения за месяц","Нет записей",null,true);
  }
  if(p.next_event){
    const event=p.next_event, overdue=event.date<p.as_of, out=event.direction==="out";
    fact(container,overdue?(out?"Просроченный платёж":"Просроченное поступление"):(out?"Ближайший платёж":"Ближайшее поступление"),
      (out?"−":"+")+formatMoney(event.value),event.date+" · остаток плана");
  }else if(!p.cash&&object.kind!=="cash"&&(object.configured||manual.has(object.kind))){
    container.append(el("small","Нет неисполненных планов"));
  }
  if(!container.children.length)container.hidden=true;
}

// Destructive changes require explicit confirmation of the saved object.
export function setupObjectRemoval(button,getObject,api,report) {
  button.addEventListener("click",async()=>{
    const object=getObject();
    if(!object||button.disabled)return;
    const dialog=el("dialog");dialog.id="remove-object-dialog";dialog.className="panel parameters stack";
    dialog.setAttribute("aria-labelledby","remove-object-title");
    const title=el("h2","Удалить «"+object.label+"»?");title.id="remove-object-title";
    const note=el("p","Объект, его настройки, оценки и несопоставленные планы будут удалены без восстановления. Записи журнала, счета и портфели сохранятся. При наличии связанных фактических платежей или защищённой истории удаление будет запрещено.");
    const actions=el("div");actions.className="object-form-actions";
    const cancel=el("button","Отмена");cancel.id="cancel-remove-object";cancel.type="button";cancel.className="secondary";cancel.autofocus=true;
    const confirm=el("button","Удалить навсегда");confirm.id="confirm-remove-object";confirm.type="button";confirm.className="primary destructive-action";
    cancel.addEventListener("click",()=>dialog.close());
    confirm.addEventListener("click",()=>dialog.close("delete"));
    actions.append(cancel,confirm);dialog.append(title,note,actions);document.body.append(dialog);
    button.disabled=true;
    try{
      const accepted=await new Promise(resolve=>{
        dialog.addEventListener("close",()=>resolve(dialog.returnValue==="delete"),{once:true});
        dialog.showModal();
      });
      if(!accepted||getObject()!==object)return;
      await api("/objects/"+encodeURIComponent(object.id)+"/remove",{revision:object.revision});
      location.replace("/cabinet#objects");
    }catch(error){report(error.message,true);}
    finally{dialog.remove();button.disabled=false;button.focus();}
  });
}
