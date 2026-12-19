import {cabinetDay as cabinetToday} from "./cabinet-date.js";
import {formatMoney} from "./object-cards.js";

const $=id=>document.getElementById(id);
const panel=$("cash-account");
const connect=$("cash-account-connect");
const create=$("cash-account-create");
const feedback=$("cash-account-status");

export function showMovementLinks(container,accountId,objectId=null) {
  container.hidden=!accountId;
  for(const link of container.querySelectorAll("[data-cash-movement]")){
    if(accountId){
      const query=new URLSearchParams({account_id:accountId,movement:link.dataset.cashMovement});
      if(objectId){query.set("object_id",objectId);query.set("return_section",container.id==="savings-cash-actions"?"savings-cash":"cash");}
      link.href="/cabinet/ledger?"+query+"#operation-form";
    }else{
      link.removeAttribute("href");
    }
  }
}

export function clearCash() {
  panel.hidden=true;
  feedback.textContent="";
  feedback.removeAttribute("data-error");
  showMovementLinks($("cash-account-actions"),null);
  for(const id of ["cash-account-balance","cash-account-name","cash-account-history"])$(id).replaceChildren();
  for(const form of [connect,create]){
    form.onsubmit=null;
    form.reset();
  }
  connect.elements.account_id.replaceChildren();
  create.elements.person_id.replaceChildren();
}

export async function showCash(object,people,api,report,reload) {
  clearCash();
  if(object.kind!=="cash")return false;
  const path="/objects/"+object.id+"/cash";
  const model=await api(path);
  const names=new Map(people.map(person=>[person.id,person.label]));
  const accountLabel=account=>[account.label,account.currency,names.get(account.person_id)].filter(Boolean).join(" · ");
  panel.hidden=false;
  $("cash-account-unlinked").hidden=Boolean(model.account);
  $("cash-account-linked").hidden=!model.account;
  if(model.account){
    const account=model.account;
    $("cash-account-name").textContent=accountLabel(account);
    $("cash-account-balance").textContent=formatMoney({amount:account.balance,currency:account.currency});
    showMovementLinks($("cash-account-actions"),object.archived?null:account.id,object.id);
    $("cash-account-history-empty").hidden=model.history.length>0;
    $("cash-account-table").hidden=model.history.length===0;
    const rows=model.history.map(entry=>{
      const row=document.createElement("tr");
      for(const value of [entry.happened_on,entry.label,formatMoney({amount:entry.amount,currency:account.currency})]){
        const cell=document.createElement("td");
        cell.textContent=value;
        row.append(cell);
      }
      return row;
    });
    $("cash-account-history").replaceChildren(...rows);
    return true;
  }

  connect.hidden=object.archived||model.available.length===0;
  create.hidden=object.archived;
  $("cash-account-archived").hidden=!object.archived;
  connect.elements.account_id.replaceChildren(...model.available.map(account=>new Option(accountLabel(account),account.id)));
  const active=people.filter(person=>!person.archived);
  create.elements.person_id.replaceChildren(...active.map(person=>new Option(person.label,person.id)));
  const today=cabinetToday();
  create.elements.opening_date.value=today;
  create.elements.opening_date.max=today;
  $("cash-account-person").hidden=active.length<=1;
  function bind(form,request) {
    form.onsubmit=async event=>{
      event.preventDefault();
      const buttons=[connect,create].map(form=>form.querySelector('button[type="submit"]'));
      buttons.forEach(button=>button.disabled=true);
      report();
      feedback.textContent="";
      feedback.removeAttribute("data-error");
      let saved=false;
      try{
        await api(path,{revision:object.revision,...request(form.elements)});
        saved=true;
        await reload();
        report("Счёт подключён");
      }catch(error){
        if(saved)report("Счёт сохранён. Обновите страницу, чтобы увидеть его.",true);
        else {
          feedback.textContent=error.message;
          feedback.setAttribute("data-error","");
        }
      }
      finally{buttons.forEach(button=>button.disabled=false);}
    };
  }
  bind(connect,fields=>({action:"connect",account_id:fields.account_id.value}));
  bind(create,fields=>{
    const amount=fields.opening_amount.value.trim().replace(/\s/g,"").replace(",",".");
    if(!/^\d+(\.\d+)?$/.test(amount))throw Error("Введите сумму денег на счёте, например 25000,50.");
    return {action:"create",currency:fields.currency.value,person_id:fields.person_id.value||null,
      opening_balance:{date:fields.opening_date.value,amount}};
  });
  return false;
}
