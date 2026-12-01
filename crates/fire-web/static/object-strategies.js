import {formatMoney} from "/object-cards.js";

const $=id=>document.getElementById(id);
const form=$("object-strategy-form"), message=$("object-strategy-message");
const result=$("object-strategy-result"), rows=$("object-strategy-rows");
const history=$("object-strategy-history"), historyList=$("object-strategy-history-list");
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
  history.open=false;
  history.ontoggle=null;
  historyList.replaceChildren();
  for(const name of ["loan","deposit","account"])form.elements[name].replaceChildren();
  $("object-strategy-alternatives").open=false;
  for(const id of ["object-strategy-extra-loans","object-strategy-extra-deposits"])$(id).replaceChildren();
  result.hidden=true;
  rows.replaceChildren();
  $("object-strategy-period").textContent="";
  displayMessage("");
}
export function showSavedStrategies() {
  if(load)load();
}
function render(data,savedLabel="") {
  const prefix=savedLabel?savedLabel+" · ":"";
  $("object-strategy-period").textContent=prefix+"Остаток по журналу на "+data.as_of+" — "+formatMoney(data.opening)
    +". Решение на "+data.decision_on+". Горизонт до "+data.horizon+"."
    +(data.scope?" Кредиты: "+data.scope.loan_count+"; шаблоны вклада: "+data.scope.deposit_template_count+".":"");
  rows.replaceChildren(...data.variants.map(variant=>{
    const currency=variant.cash.currency;
    const name=labels[variant.strategy]+(variant.target?" · "+variant.target.label:"");
    const columns=[name,formatMoney(variant.cash),formatMoney(variant.debt),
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
  const warning=data.variants.some(variant=>Object.keys(variant.forecast.first_shortfall).length);
  displayMessage([data.saved_id?"Расчёт сохранён.":"",warning?"При дефиците дальнейший результат условен.":""].filter(Boolean).join(" "));
}
export function setupSavedStrategies(people,api) {
  const scope=++generation;
  const current=()=>scope===generation;
  const names=new Map(people.filter(person=>!person.archived).map(person=>[person.id,person.label]));
  let revision=0, pending=null, historyRevision=0;
  result.hidden=true;
  async function loadHistory() {
    const request=++historyRevision;
    try{
      const saved=await api("/object-strategies/saved");
      if(!current()||request!==historyRevision)return;
      historyList.replaceChildren(...saved.map(item=>{
        const button=document.createElement("button");
        button.type="button";
        button.className="secondary action-button";
        button.textContent=item.label+" · "+item.as_of+" — "+item.horizon;
        button.onclick=()=>openSaved(item.id);
        return button;
      }));
      if(!saved.length)historyList.textContent="Сохранённых сравнений пока нет.";
    }catch(error){if(current())displayMessage(error.message,true);}
  }
  async function openSaved(id) {
    const request=++revision;
    try{
      const saved=await api("/object-strategies/saved/"+encodeURIComponent(id));
      if(!current()||request!==revision)return;
      const fields=form.elements;
      const selection=saved.selection;
      fields.loan.value=selection.loan;
      if(fields.loan.onchange)fields.loan.onchange();
      fields.account.value=selection.account;
      fields.deposit.value=selection.deposit;
      fields.account.onchange?.();
      const extras=[...(selection.extra_loans??[]),...(selection.extra_deposits??[])];
      for(const field of form.querySelectorAll('input[name="extra_loans"],input[name="extra_deposits"]'))field.checked=extras.includes(field.value);
      $("object-strategy-alternatives").open=extras.length>0;
      fields.allocation.value=selection.allocation;
      fields.reserve.value=selection.reserve;
      if(selection.horizon>=fields.horizon.min)fields.horizon.value=selection.horizon;
      fields.save_label.value="";
      render(saved.result,saved.label);
      const selected=new Set([...form.querySelectorAll('input[name="extra_loans"]:checked,input[name="extra_deposits"]:checked')].map(field=>field.value));
      if(fields.loan.value!==selection.loan||fields.account.value!==selection.account||
          fields.deposit.value!==selection.deposit||extras.some(id=>!selected.has(id))){
        // The historical result is still valid, but copying an incomplete
        // selection would silently change the scope of a fresh calculation.
        fields.loan.value="";
        fields.loan.onchange?.();
        displayMessage("Это исторический результат. Часть исходных объектов недоступна — выберите набор заново для нового сравнения.");
      }
    }catch(error){if(current()&&request===revision)displayMessage(error.message,true);}
  }
  history.ontoggle=()=>{if(history.open)loadHistory();};
  if(history.open)loadHistory();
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
      function extraChoices() {
        const loan=eligible.find(loan=>loan.id===fields.loan.value);
        const account=fields.account.value;
        for(const [id,name,title,items] of [
          ["object-strategy-extra-loans","extra_loans","Другие кредиты",loan?eligible.filter(item=>item.id!==loan.id&&item.currency===loan.currency&&(!item.account||item.account===account)):[]],
          ["object-strategy-extra-deposits","extra_deposits","Другие условия вклада",loan?deposits.filter(item=>item.id!==fields.deposit.value&&item.currency===loan.currency):[]]
        ]){
          const container=$(id), selected=new Set([...container.querySelectorAll("input:checked")].map(input=>input.value));
          const heading=document.createElement("strong");heading.textContent=title+" (до 3)";
          container.replaceChildren(heading);
          for(const item of items){
            const label=document.createElement("label");label.className="inline-field";
            const input=document.createElement("input");input.type="checkbox";input.name=name;input.value=item.id;
            input.checked=selected.has(item.id);
            input.onchange=()=>{
              if(container.querySelectorAll("input:checked").length>3){
                input.checked=false;
                displayMessage("Выберите не более трёх дополнительных объектов каждого типа.",true);
              }
            };
            label.append(input,document.createTextNode(item.label));container.append(label);
          }
          if(!items.length)container.append(document.createTextNode("Нет подходящих объектов."));
        }
      }
      function choicesForLoan() {
        const loan=eligible.find(loan=>loan.id===fields.loan.value);
        if(!loan){
          fields.deposit.replaceChildren();
          fields.account.replaceChildren();
          extraChoices();
          return;
        }
        fields.deposit.replaceChildren(...deposits.filter(deposit=>deposit.currency===loan.currency)
          .map(deposit=>new Option(deposit.label,deposit.id)));
        fields.account.replaceChildren(...cash.filter(account=>account.currency===loan.currency&&(!loan.account||account.id===loan.account))
          .map(account=>new Option(account.label+" · "+names.get(account.person_id),account.id)));
        extraChoices();
      }
      fields.account.onchange=extraChoices;
      fields.deposit.onchange=extraChoices;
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
    const formData=new FormData(form);
    const fields=Object.fromEntries(formData);
    for(const name of ["extra_loans","extra_deposits"]){
      const ids=formData.getAll(name);
      if(ids.length)fields[name]=ids;
      else delete fields[name];
    }
    for(const name of ["allocation","reserve"])fields[name]=fields[name].trim().replace(/\s/g,"").replace(",",".");
    fields.save_label=fields.save_label.trim();
    if(fields.save_label){
      const key=JSON.stringify(fields);
      if(pending?.key!==key)pending={key,id:crypto.randomUUID()};
      fields.save_id=pending.id;
    }else delete fields.save_label;
    const button=form.querySelector('button[type="submit"]');
    button.disabled=true;
    result.hidden=true;
    displayMessage("Сравниваем варианты…");
    try{
      const data=await api("/object-strategies",fields);
      if(!active())return;
      render(data);
      if(data.saved_id&&history.open)await loadHistory();
    }catch(error){if(active())displayMessage(error.message,true);}
    finally{button.disabled=false;}
  };
}
