import {formatMoney} from "./object-cards.js";

const $=id=>document.getElementById(id);
const form=$("savings-interest-form"), history=$("savings-history");
const find=$("savings-find-receipts"), submit=form.querySelector('button[type="submit"]');
let generation=0;

function row(values) {
  const tr=document.createElement("tr");
  for(const value of values){const td=document.createElement("td");td.textContent=value;tr.append(td);}
  return tr;
}
function text(tag,value,className=""){
  const node=document.createElement(tag);node.textContent=value;if(className)node.className=className;return node;
}
const status={unconfirmed:"Не подтверждено",no_accrual:"Нет начисления",matched:"Совпадает",under:"Меньше расчёта",over:"Больше расчёта"};

export function clearInterest(){
  generation++;
  form.reset();form.onsubmit=null;form.hidden=true;find.onclick=null;submit.disabled=true;
  form.elements.period_end.replaceChildren();form.elements.operation_id.replaceChildren();
  $("savings-receipt-note").textContent="";
  $("savings-receipts").replaceChildren();$("savings-past-rows").replaceChildren();
  history.hidden=true;
}

export function renderInterest(model,object,api,report,active,refresh){
  const token=++generation, current=()=>active()&&token===generation;
  const months=model.reconciliation??[],payments=model.payments??[];
  history.hidden=!months.length&&!payments.length;
  if(history.hidden){form.hidden=true;return;}
  const path="/objects/"+object.id+"/daily-savings/interest";
  const currency=model.account.currency;
  const previous=form.elements.period_end.value;
  const dates=[...months].reverse();
  const shown=dates.filter(month=>month.status!=="no_accrual");
  $("savings-past-rows").replaceChildren(...(shown.length?shown:dates.slice(0,1)).map(month=>row([
    month.period_end.slice(0,7),formatMoney(month.expected),month.receipts.length?formatMoney(month.paid):"—",
    month.difference?formatMoney(month.difference):"—",status[month.status]??"—"
  ])));
  const records=$("savings-receipts");
  records.replaceChildren();
  if(payments.length)records.append(text("h3","Подтверждённые поступления"));
  for(const payment of [...payments].reverse()){
    const item=document.createElement("div");item.className="stack";
    item.append(text("strong",payment.period_end.slice(0,7)+" · "+formatMoney({amount:payment.amount,currency})),
      text("p",payment.happened_on+" · "+payment.label+" · "+payment.account_label,"muted-copy"));
    if(!object.archived){
      const remove=text("button","Снять связь (деньги останутся)","secondary");
      remove.type="button";remove.dataset.operation=payment.operation_id;
      remove.onclick=async()=>{
        remove.disabled=true;
        try{
          await api(path+"/"+payment.operation_id+"/remove",{});
          if(current()){await refresh();report("Связь снята, операция в журнале сохранена.");}
        }catch(error){if(current())report(error.message,true);}
        finally{remove.disabled=false;}
      };
      item.append(remove);
    }
    records.append(item);
  }
  form.hidden=object.archived||!dates.length;
  if(form.hidden)return;
  const month=form.elements.period_end, received=form.elements.received_on, operation=form.elements.operation_id;
  month.replaceChildren(...dates.map(item=>new Option(item.period_end.slice(0,7),item.period_end)));
  month.value=dates.some(item=>item.period_end===previous)?previous:(shown.find(item=>item.status==="unconfirmed"||item.status==="under")?.period_end??shown[0]?.period_end??dates[0].period_end);
  received.max=model.as_of;
  let candidates=[],search=0;
  function reset(){
    search++;candidates=[];operation.replaceChildren(new Option("Найдите поступление",""));
    submit.disabled=true;received.min=month.value;if(received.value&&received.value<received.min)received.value="";
    $("savings-receipt-note").textContent="";
  }
  month.onchange=reset;received.onchange=reset;reset();
  operation.onchange=()=>{submit.disabled=!operation.value;};
  find.disabled=false;
  find.onclick=async()=>{
    reset();const request=search;find.disabled=true;
    const valid=()=>current()&&request===search;
    try{
      const query=new URLSearchParams({period_end:month.value});
      if(received.value)query.set("received_on",received.value);
      const result=await api(path+"?"+query);
      if(!valid())return;
      candidates=result.available;
      operation.replaceChildren(new Option("Выбрать поступление",""),...candidates.map(item=>new Option(
        item.date+" · "+formatMoney(item.value)+" · "+item.label+" · "+item.account,item.operation_id)));
      $("savings-receipt-note").textContent=result.truncated
        ?"Первые 200 поступлений. Уточните дату выплаты."
        :candidates.length?"Выберите именно банковские проценты, а не другой доход.":"Нет подходящих доходных операций. Проверьте дату или добавьте выплату в журнале.";
    }catch(error){if(valid())report(error.message,true);}
    finally{if(current())find.disabled=false;}
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const selected=candidates.find(item=>item.operation_id===operation.value);
    if(!selected)return;
    submit.disabled=true;find.disabled=true;
    try{
      await api(path,{operation_id:selected.operation_id,account_id:selected.account_id,period_end:month.value});
      if(current()){await refresh();report("Выплата подтверждена без повторной записи денег.");}
    }catch(error){if(current()){report(error.message,true);submit.disabled=false;find.disabled=false;}}
  };
}
