import {formatMoney} from "/object-cards.js";

const $=id=>document.getElementById(id);
const form=$("object-strategy-form"), message=$("object-strategy-message");
const result=$("object-strategy-result"), rows=$("object-strategy-rows");
const labels={baseline:"По графику",reduce_term:"Сократить срок",reduce_payment:"Снизить платёж",deposit:"Открыть вклад"};
let load=null, generation=0;

function displayMessage(text,error=false) {
  message.textContent=text;
  message.toggleAttribute("data-error",error);
}
export function clearSavedStrategies() {
  generation++;
  load=null;
  form.hidden=true;
  form.reset();
  form.onsubmit=null;
  for(const name of ["loan","deposit","account"])form.elements[name].replaceChildren();
  result.hidden=true;
  rows.replaceChildren();
  $("object-strategy-period").textContent="";
  displayMessage("");
}
export function showSavedStrategies() {
  if(load)load();
}
export function setupSavedStrategies(people,api) {
  const scope=++generation;
  const current=()=>scope===generation;
  const names=new Map(people.filter(person=>!person.archived).map(person=>[person.id,person.label]));
  let revision=0;
  result.hidden=true;
  async function loadChoices() {
    load=null;
    form.hidden=true;
    displayMessage("Загружаем сохранённые объекты…");
    try{
      const [choices,accounts]=await Promise.all([api("/object-strategies"),api("/accounts")]);
      if(!current())return;
      const fields=form.elements;
      const loans=choices.filter(object=>["loan","mortgage"].includes(object.kind));
      const deposits=choices.filter(object=>["deposit","savings"].includes(object.kind));
      const cash=accounts.filter(account=>account.kind==="cash"&&names.has(account.person_id));
      const eligible=loans.filter(loan=>deposits.some(deposit=>deposit.currency===loan.currency)
        &&cash.some(account=>account.currency===loan.currency&&(!loan.account||account.id===loan.account)));
      fields.loan.replaceChildren(...eligible.map(loan=>new Option(loan.label+" · "+loan.currency,loan.id)));
      if(!eligible.length){
        displayMessage("Добавьте кредит с графиком по датам, вклад и денежный счёт в одной валюте.");
        return;
      }
      function choicesForLoan() {
        const loan=eligible.find(loan=>loan.id===fields.loan.value);
        fields.deposit.replaceChildren(...deposits.filter(deposit=>deposit.currency===loan.currency)
          .map(deposit=>new Option(deposit.label,deposit.id)));
        fields.account.replaceChildren(...cash.filter(account=>account.currency===loan.currency&&(!loan.account||account.id===loan.account))
          .map(account=>new Option(account.label+" · "+names.get(account.person_id),account.id)));
      }
      fields.loan.onchange=choicesForLoan;
      choicesForLoan();
      const today=Date.now();
      fields.horizon.min=new Date(today+86400000).toISOString().slice(0,10);
      fields.horizon.value=new Date(today+90*86400000).toISOString().slice(0,10);
      form.hidden=false;
      displayMessage("");
    }catch(error){
      if(current()){
        displayMessage(error.message,true);
        load=loadChoices;
      }
    }
  }
  load=loadChoices;
  form.oninput=()=>{
    revision++;
    result.hidden=true;
    displayMessage("");
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const request=++revision;
    const active=()=>current()&&request===revision;
    const fields=Object.fromEntries(new FormData(form));
    for(const name of ["allocation","reserve"])fields[name]=fields[name].trim().replace(/\s/g,"").replace(",",".");
    const button=form.querySelector('button[type="submit"]');
    button.disabled=true;
    result.hidden=true;
    displayMessage("Сравниваем варианты…");
    try{
      const data=await api("/object-strategies",fields);
      if(!active())return;
      $("object-strategy-period").textContent="Остаток по журналу на "+data.as_of+" — "+formatMoney(data.opening)
        +". Решение на "+data.decision_on+". Горизонт до "+data.horizon+".";
      rows.replaceChildren(...data.variants.map(variant=>{
        const currency=variant.cash.currency;
        const columns=[labels[variant.strategy],formatMoney(variant.cash),formatMoney(variant.debt),
          formatMoney(variant.locked_deposit),formatMoney(variant.net),
          variant.forecast.first_shortfall[currency]??"—",variant.forecast.first_below_reserve[currency]??"—"];
        const row=document.createElement("tr");
        for(const value of columns){
          const cell=document.createElement("td");
          cell.textContent=value;
          row.append(cell);
        }
        return row;
      }));
      result.hidden=false;
      $("object-strategy-results-heading").focus();
      displayMessage(data.variants.some(variant=>Object.keys(variant.forecast.first_shortfall).length)
        ?"При дефиците дальнейший результат условен.":"");
    }catch(error){if(active())displayMessage(error.message,true);}
    finally{button.disabled=false;}
  };
}
