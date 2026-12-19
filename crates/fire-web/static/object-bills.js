import {cabinetDay as cabinetToday} from "./cabinet-date.js";
import {formatMoney, metricGrid} from "./object-cards.js";

const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const today=cabinetToday;
const form=$("property-bill-form"), periodForm=$("bill-period-form");
const money=(amount,currency)=>formatMoney({amount,currency});
const zero=value=>/^0+(?:\.0+)?$/.test(String(value));
let generation=0;

export function clearBills() {
  generation++;
  form.reset();periodForm.reset();
  form.onsubmit=null;periodForm.onsubmit=null;$("bill-add").onclick=null;
  form.elements.account_id.replaceChildren();
  $("property-bill-rows").replaceChildren();
  $("bill-month-summary").replaceChildren();
  $("property-services").replaceChildren();
  $("bill-editor").open=false;
  $("bill-details").open=false;
  $("bill-payment-details").open=false;
}
function decimal(value,optional=false) {
  const cleaned=String(value??"").trim().replace(/\s/g,"").replace(",",".");
  if(optional&&!cleaned)return null;
  if(!/^\d+(\.\d+)?$/.test(cleaned))throw new Error("Проверьте числовые поля квитанции.");
  return cleaned;
}
function billStatus(b) {
  if(b.payer==="tenant")return b.paid_on?"Оплачено арендатором · "+b.paid_on:"Оплата арендатора не подтверждена";
  if(zero(b.amount))return "Начисление 0";
  if(b.remaining===null)return "Без денежного плана";
  if(zero(b.remaining))return "Оплата подтверждена";
  return (b.due_on<today()?"Просрочено · ":"")+ "Осталось "+money(b.remaining,b.currency);
}
function renderSummary(data) {
  const container=$("bill-month-summary");container.replaceChildren();
  if(!data.count)container.append(el("p","За этот месяц квитанций нет."));
  for(const t of data.totals){
    const section=el("section");section.className="stack";
    section.append(el("h3",t.currency+" · квитанций: "+t.count));
    metricGrid(section,[
      ["Начислено",money(t.charged,t.currency),"Все квитанции за расчётный месяц"],
      ["Оплачено по журналу",money(t.matched,t.currency),"Сопоставленные операции"],
      ["Остаток денежного плана",money(t.remaining,t.currency),"Неисполненные обязательства"]
    ]);
    const notes=[];
    if(!zero(t.unlinked))notes.push("Без денежного плана: "+money(t.unlinked,t.currency));
    if(!zero(t.tenant_paid))notes.push("Оплачено арендатором напрямую: "+money(t.tenant_paid,t.currency));
    if(!zero(t.tenant_pending))notes.push("Оплата арендатора не подтверждена: "+money(t.tenant_pending,t.currency));
    for(const text of notes){const note=el("p",text);note.className="muted-copy";section.append(note);}
    container.append(section);
  }
  if(data.count>data.rows.length)container.append(el("p","Показаны первые "+data.rows.length+" из "+data.count+" квитанций. Итоги включают все записи месяца."));
}

export async function showBills(object,people,api,report,refreshMovements) {
  const panel=$("property-bills");panel.hidden=object.kind!=="property";
  clearBills();if(panel.hidden)return;
  const session=generation, active=()=>session===generation;
  const path="/objects/"+object.id+"/bills";
  const f=form.elements, names=new Map(people.map(p=>[p.id,p.label]));
  let accounts=(await api("/accounts")).filter(a=>a.kind==="cash");
  if(!active())return;
  let bills=[], editing=null, pending=null, loadSequence=0;
  const editor=$("bill-editor"), add=$("bill-add"), submit=form.querySelector('button[type="submit"]');
  periodForm.elements.month.value=today().slice(0,7);
  function accountChoices(preferred=f.account_id.value) {
    f.account_id.replaceChildren(new Option("Не включать в денежный план",""),...accounts.filter(a=>a.currency===f.currency.value)
      .map(a=>new Option(a.label+" · "+(names.get(a.person_id)??"Я"),a.id)));
    if([...f.account_id.options].some(o=>o.value===preferred))f.account_id.value=preferred;
  }
  function toggle() {
    const tenant=f.payer.value==="tenant", meter=f.quantity_kind.value==="meter";
    $("bill-account-label").hidden=tenant;f.account_id.disabled=tenant;
    $("bill-paid-label").hidden=!tenant;f.paid_on.disabled=!tenant;f.paid_on.max=today();
    $("bill-previous-label").hidden=!meter;$("bill-current-label").hidden=!meter;
    $("bill-quantity-label").hidden=meter;
    $("bill-calculation-fields").hidden=!f.calculate.checked;
    $("bill-calculation-fields").disabled=!f.calculate.checked;
    f.amount.required=!f.calculate.checked;f.amount.placeholder=f.calculate.checked?"Пусто — по тарифу":"";
    $("bill-entry-note").textContent=tenant?"Оплата арендатором не создаёт списания с вашего счёта."
      :f.account_id.value?"После сохранения квитанция появится в календаре как план, не как фактическая оплата."
      :"Без выбранного счёта сохраняется только начисление.";
  }
  function reset() {
    form.reset();editing=null;pending=null;editor.open=false;
    $("bill-editor-title").textContent="Новая квитанция";
    submit.textContent="Сохранить квитанцию";
    f.period.value=periodForm.elements.month.value;f.due_on.value=today();
    f.currency.value="RUB";$("bill-details").open=false;$("bill-payment-details").open=false;
    accountChoices("");toggle();
  }
  function edit(row) {
    reset();editing=row;
    $("bill-editor-title").textContent="Изменить квитанцию";
    submit.textContent="Сохранить изменения";
    f.service.value=row.service;f.period.value=row.period_on.slice(0,7);
    f.due_on.value=row.due_on;f.currency.value=row.currency;f.amount.value=row.amount_overridden===false?"":row.amount;
    f.payer.value=row.payer;f.paid_on.value=row.paid_on??"";
    accountChoices(row.account_id??"");
    $("bill-payment-details").open=row.payer!=="unknown"||Boolean(row.account_id);
    const d=row.details;
    if(d){
      $("bill-details").open=true;f.calculate.checked=true;f.unit.value=row.unit??"";
      f.quantity_kind.value=d.quantity.type;f.previous.value=d.quantity.previous??"";
      f.current.value=d.quantity.current??"";f.quantity.value=d.quantity.quantity??"";
      f.unit_price.value=d.unit_price;f.fixed.value=d.fixed?.amount??"";
    }
    editor.open=true;toggle();f.service.focus();
  }
  function receipt(b) {
    const row=el("section");row.className="bill-row stack";
    const header=el("div");header.className="panel-heading";
    header.append(el("strong",b.service),el("strong",money(b.amount,b.currency)));
    const meta=el("p","До "+b.due_on+" · "+billStatus(b));meta.className="muted-copy";
    row.append(header,meta);
    const d=b.details, quantity=d?.quantity;
    if(d){
      const details=el("details");details.append(el("summary","Показания и тариф"));
      details.append(el("p",(quantity.type==="meter"?quantity.previous+" → "+quantity.current:quantity.quantity)
        +" "+(b.unit??"")+" × "+d.unit_price+"; расчёт "+money(b.computed_amount,b.currency)));
      row.append(details);
    }
    if(!object.archived){
      const planLink=b.plan_id?el("a",b.locked?"Связанная оплата в журнале":"Сопоставить оплату"):null;
      if(planLink)planLink.href="/cabinet/ledger#plan-"+encodeURIComponent(b.plan_id);
      if(b.locked){
        row.append(el("small","Изменение защищено: есть сопоставленная оплата."));
      }else{
        const actions=el("div");actions.className="loan-actions";
        const change=el("button","Изменить"),remove=el("button","Удалить");
        for(const button of [change,remove]){button.type="button";button.className="secondary";}
        change.addEventListener("click",()=>edit(b));
        remove.addEventListener("click",async()=>{
          if(!confirm("Удалить квитанцию и её неисполненный план?"))return;
          remove.disabled=true;
          try{
            await api(path+"/"+b.id+"/remove",{});if(!active())return;
            reset();await load();if(!active())return;await refreshMovements();report("Квитанция удалена.");
          }catch(e){if(active())report(e.message,true);}finally{remove.disabled=false;}
        });
        actions.append(change,remove);row.append(actions);
      }
      if(planLink)row.append(planLink);
    }
    return row;
  }
  async function load(refreshHistory=true) {
    const seq=++loadSequence, month=periodForm.elements.month.value;
    const [data,history]=await Promise.all([api(path+"?period_on="+encodeURIComponent(month+"-01")),refreshHistory?api(path):Promise.resolve(bills)]);
    if(!active()||seq!==loadSequence)return;
    bills=history;
    $("property-services").replaceChildren(...[...new Set(bills.map(b=>b.service))].map(s=>new Option(s,s)));
    renderSummary(data);
    $("property-bill-rows").replaceChildren(...data.rows.map(receipt));
  }
  f.currency.onchange=()=>{accountChoices("");toggle();};
  f.account_id.onchange=toggle;
  f.account_id.onfocus=async()=>{
    try{const rows=await api("/accounts");if(active()){accounts=rows.filter(a=>a.kind==="cash");accountChoices();toggle();}}
    catch(e){if(active())report(e.message,true);}
  };
  f.payer.onchange=toggle;f.quantity_kind.onchange=toggle;f.calculate.onchange=toggle;
  $("bill-use-history").onclick=()=>{
    const previous=bills.find(b=>b.service.toLocaleLowerCase()===f.service.value.trim().toLocaleLowerCase()&&
      b.currency===f.currency.value&&b.period_on.slice(0,7)<f.period.value&&b.details);
    if(!previous){report("Нет предыдущего начисления с детализацией в последних 200 записях.",true);return;}
    const d=previous.details;
    f.calculate.checked=true;f.quantity_kind.value=d.quantity.type;f.unit.value=previous.unit??"";
    f.previous.value=d.quantity.current??"";f.current.value="";f.quantity.value=d.quantity.quantity??"";
    f.unit_price.value=d.unit_price;f.fixed.value=d.fixed?.amount??"";
    toggle();report("Предыдущий тариф и показания подставлены. Проверьте их актуальность.");
  };
  $("bill-cancel-edit").onclick=()=>{reset();add.focus();};
  add.hidden=object.archived;editor.hidden=object.archived;
  add.onclick=()=>{if(editor.open){f.service.focus();return;}reset();editor.open=true;f.service.focus();};
  periodForm.onsubmit=async event=>{
    event.preventDefault();
    try{await load(false);}catch(e){if(active())report(e.message,true);}
  };
  submit.disabled=object.archived;
  form.onsubmit=async event=>{
    event.preventDefault();submit.disabled=true;
    try{
      const amount=decimal(f.amount.value,true);
      let details=null;
      if(f.calculate.checked){
        const quantity=f.quantity_kind.value==="meter"?{type:"meter",previous:decimal(f.previous.value),current:decimal(f.current.value)}
          :{type:"direct",quantity:decimal(f.quantity.value)};
        const fixed=decimal(f.fixed.value,true);
        details={currency:f.currency.value,quantity,unit_price:decimal(f.unit_price.value),fixed:fixed===null?null:{amount:fixed,currency:f.currency.value}};
      }
      if(amount===null&&!details)throw new Error("Укажите сумму или включите расчёт.");
      const body={revision:editing?.revision??null,service:f.service.value,period_on:f.period.value+"-01",
        due_on:f.due_on.value,payer:f.payer.value,paid_on:f.payer.value==="tenant"?(f.paid_on.value||null):null,
        account_id:f.payer.value==="tenant"?null:(f.account_id.value||null),
        amount:amount===null?null:{amount,currency:f.currency.value},details,unit:details?(f.unit.value||null):null};
      const key=JSON.stringify(body);
      if(pending?.key!==key)pending={id:editing?.id??crypto.randomUUID(),key};
      await api(path,{id:pending.id,...body});if(!active())return;
      periodForm.elements.month.value=body.period_on.slice(0,7);
      reset();await load();if(!active())return;
      await refreshMovements();report("Квитанция сохранена.");
    }catch(e){if(active())report(e.message,true);}finally{if(active())submit.disabled=object.archived;}
  };
  reset();await load();
}
