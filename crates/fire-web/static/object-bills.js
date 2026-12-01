const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const today=()=>new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(new Date());
const form=$("property-bill-form");
export function clearBills() {
  form.reset();
  form.elements.account_id.replaceChildren();
  $("property-bill-rows").replaceChildren();
  $("property-services").replaceChildren();
}
function decimal(value,optional=false) {
  const cleaned=String(value??"").trim().replace(/\s/g,"").replace(",",".");
  if(optional&&!cleaned)return null;
  if(!/^\d+(\.\d+)?$/.test(cleaned))throw new Error("Проверьте числовые поля квитанции.");
  return cleaned;
}
export async function showBills(object,people,api,report,refreshMovements) {
  const panel=$("property-bills");
  panel.hidden=object.kind!=="property";
  clearBills();if(panel.hidden)return;
  const path="/objects/"+object.id+"/bills";
  const f=form.elements, names=new Map(people.map(p=>[p.id,p.label]));
  let accounts=(await api("/accounts")).filter(a=>a.kind==="cash");
  let bills=[], editing=null, pending=null;
  function accountChoices(preferred=f.account_id.value) {
    f.account_id.replaceChildren(new Option("Не включать в денежный план",""),...accounts.filter(a=>a.currency===f.currency.value)
      .map(a=>new Option(a.label+" · "+(names.get(a.person_id)??"Я"),a.id)));
    if([...f.account_id.options].some(o=>o.value===preferred))f.account_id.value=preferred;
  }
  function toggle() {
    const tenant=f.payer.value==="tenant", meter=f.quantity_kind.value==="meter";
    $("bill-account-label").hidden=tenant;f.account_id.disabled=tenant;
    $("bill-paid-label").hidden=!tenant;f.paid_on.disabled=!tenant;
    $("bill-previous-label").hidden=!meter;$("bill-current-label").hidden=!meter;
    $("bill-quantity-label").hidden=meter;
  }
  function reset() {
    form.reset();editing=null;pending=null;
    f.period.value=today().slice(0,7);f.due_on.value=today();
    f.currency.value="RUB";$("bill-details").open=false;
    $("bill-cancel-edit").hidden=true;accountChoices("");toggle();
  }
  function edit(row) {
    reset();editing=row;
    f.service.value=row.service;f.period.value=row.period_on.slice(0,7);
    f.due_on.value=row.due_on;f.currency.value=row.currency;f.amount.value=row.amount;
    f.payer.value=row.payer;f.paid_on.value=row.paid_on??"";
    accountChoices(row.account_id??"");
    const d=row.details;
    if(d){
      $("bill-details").open=true;f.calculate.checked=true;f.unit.value=row.unit??"";
      f.quantity_kind.value=d.quantity.type;f.previous.value=d.quantity.previous??"";
      f.current.value=d.quantity.current??"";f.quantity.value=d.quantity.quantity??"";
      f.unit_price.value=d.unit_price;f.fixed.value=d.fixed?.amount??"";
    }
    $("bill-cancel-edit").hidden=false;toggle();f.service.focus();
  }
  async function load() {
    bills=await api(path);
    $("property-services").replaceChildren(...[...new Set(bills.map(b=>b.service))].map(s=>new Option(s,s)));
    $("property-bill-rows").replaceChildren(...bills.map(b=>{
      const row=el("tr");
      const d=b.details, quantity=d?.quantity;
      const description=d?(quantity.type==="meter"?quantity.previous+" → "+quantity.current:quantity.quantity)
        +" "+(b.unit??"")+" × "+d.unit_price+"; расчёт "+b.computed_amount+" "+b.currency:"Без детализации";
      const payer={unknown:"Не указано",owner:"Собственник / семья",tenant:"Арендатор"}[b.payer];
      const status=b.paid_on?" · оплата "+b.paid_on:b.remaining!==null?" · осталось "+b.remaining:" · без денежного плана";
      for(const value of [b.period_on.slice(0,7)+" · "+b.service+" · до "+b.due_on,b.amount+" "+b.currency,description,payer+status])row.append(el("td",value));
      const cell=el("td");
      if(!object.archived){
        const change=el("button","Изменить"),remove=el("button","Удалить");
        for(const button of [change,remove]){button.type="button";button.className="secondary";}
        change.addEventListener("click",()=>edit(b));
        remove.addEventListener("click",async()=>{
          if(!confirm("Удалить квитанцию и её неисполненный план?"))return;
          remove.disabled=true;
          try{await api(path+"/"+b.id+"/remove",{});reset();await load();await refreshMovements();report("Квитанция удалена.");}
          catch(e){report(e.message,true);}finally{remove.disabled=false;}
        });
        cell.append(change,remove);
      }
      row.append(cell);return row;
    }));
  }
  f.currency.onchange=()=>accountChoices("");
  f.account_id.onfocus=async()=>{
    try{accounts=(await api("/accounts")).filter(a=>a.kind==="cash");accountChoices();}
    catch(e){report(e.message,true);}
  };
  f.payer.onchange=toggle;f.quantity_kind.onchange=toggle;
  $("bill-use-history").onclick=()=>{
    const previous=bills.find(b=>b.service.toLocaleLowerCase()===f.service.value.trim().toLocaleLowerCase()&&
      b.currency===f.currency.value&&b.period_on.slice(0,7)<f.period.value&&b.details);
    if(!previous){report("Нет предыдущего начисления с детализацией.",true);return;}
    const d=previous.details;
    f.calculate.checked=true;f.quantity_kind.value=d.quantity.type;f.unit.value=previous.unit??"";
    f.previous.value=d.quantity.current??"";f.current.value="";f.quantity.value=d.quantity.quantity??"";
    f.unit_price.value=d.unit_price;f.fixed.value=d.fixed?.amount??"";
    toggle();report("Предыдущий тариф и показания подставлены. Проверьте их актуальность.");
  };
  $("bill-cancel-edit").onclick=reset;
  form.querySelector('button[type="submit"]').disabled=object.archived;
  form.onsubmit=async event=>{
    event.preventDefault();const button=form.querySelector('button[type="submit"]');button.disabled=true;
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
      await api(path,{id:pending.id,...body});reset();await load();await refreshMovements();report("Квитанция сохранена.");
    }catch(e){report(e.message,true);}finally{button.disabled=object.archived;}
  };
  reset();await load();
}
