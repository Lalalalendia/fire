import {formatMoney} from "./object-cards.js";
import {formatStrategyDate,renderStrategyOverview} from "./object-strategy-summary.js";

const $=id=>document.getElementById(id);
const form=$("object-strategy-form"), message=$("object-strategy-message");
const result=$("object-strategy-result"), rows=$("object-strategy-rows");
const history=$("object-strategy-history"), historyList=$("object-strategy-history-list");
const accountDetails=$("object-strategy-account-details"), accountRows=$("object-strategy-account-rows");
const transferRows=$("object-strategy-transfer-rows"), addTransfer=$("object-strategy-add-transfer");
const transferDetails=$("object-strategy-transfers"), transferSummary=$("object-strategy-transfer-summary");
const savingsDetails=$("object-strategy-savings"), savingsRows=$("object-strategy-savings-rows");
const labels={baseline:"По графику",reduce_term:"Сократить срок",reduce_payment:"Снизить платёж",deposit:"Открыть вклад"};
let load=null, generation=0;
let transferAccounts=[];
const decimal=value=>value.trim().replace(/\s/g,"").replace(",",".");
function updateTransferChoices(accounts=transferAccounts) {
  transferAccounts=accounts;
  for(const field of transferRows.querySelectorAll("select")){
    const previous=field.value;
    field.replaceChildren(new Option("Выбрать счёт",""),...accounts.map(account=>new Option(account.label,account.id)));
    field.value=previous;
    if(!field.value)field.value="";
  }
  for(const field of transferRows.querySelectorAll('input[type="date"]')){
    field.min=form.elements.horizon.min;
    field.max=form.elements.horizon.value;
  }
  addTransfer.disabled=accounts.length<2||transferRows.children.length>=8;
  $("object-strategy-transfer-note").textContent=accounts.length<2?"Для перевода выберите минимум два счёта.":"";
}
function appendTransfer(value={}) {
  if(transferRows.children.length>=8)return;
  const row=document.createElement("div");row.className="event-editor grid";
  for(const [key,title,type] of [["from_account","Со счёта","select"],["to_account","На счёт","select"],["date","Дата","date"],["amount","Сумма","text"]]){
    const label=document.createElement("label");label.textContent=title;
    const field=document.createElement(type==="select"?"select":"input");
    field.dataset.field=key;field.required=true;
    if(type!=="select"){field.type=type;if(type==="text")field.inputMode="decimal";}
    label.append(field);row.append(label);
  }
  const remove=document.createElement("button");remove.type="button";remove.className="secondary span";remove.textContent="Удалить перевод";
  remove.onclick=()=>{row.remove();updateTransferChoices();form.dispatchEvent(new Event("input",{bubbles:true}));};
  row.append(remove);transferRows.append(row);updateTransferChoices();
  for(const field of row.querySelectorAll("[data-field]"))field.value=value[field.dataset.field]??(field.type==="date"?form.elements.horizon.min:"");
}
function readTransfers(){
  return [...transferRows.children].map(row=>Object.fromEntries([...row.querySelectorAll("[data-field]")]
    .map(field=>[field.dataset.field,field.dataset.field==="amount"?decimal(field.value):field.value])));
}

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
  for(const id of ["object-strategy-extra-accounts","object-strategy-extra-loans","object-strategy-extra-deposits"])$(id).replaceChildren();
  $("object-strategy-account-note").textContent="";
  transferRows.replaceChildren();transferAccounts=[];transferDetails.open=false;addTransfer.onclick=null;updateTransferChoices();
  transferSummary.hidden=true;transferSummary.replaceChildren();
  savingsDetails.hidden=true;savingsDetails.open=false;savingsRows.replaceChildren();$("object-strategy-savings-note").textContent="";
  accountDetails.hidden=true;
  accountDetails.open=false;
  accountRows.replaceChildren();
  result.hidden=true;
  rows.replaceChildren();
  $("object-strategy-summary").replaceChildren();
  $("object-strategy-full-details").open=false;
  $("object-strategy-period").textContent="";
  displayMessage("");
}
export function showSavedStrategies() {
  if(load)load();
}
function variantName(variant) {
  return labels[variant.strategy]+(variant.target?" · "+variant.target.label:"");
}
function tableRow(columns) {
  const row=document.createElement("tr");
  for(const value of columns){
    const cell=document.createElement("td");
    cell.textContent=value;
    row.append(cell);
  }
  return row;
}
function firstAccountDate(variant,data,key) {
  const currency=variant.cash.currency;
  if(!variant.account_forecasts)return formatStrategyDate(variant.forecast[key][currency]);
  const dates=variant.account_forecasts.map((forecast,index)=>({date:forecast[key][currency],label:data.accounts[index].label}))
    .filter(row=>row.date).sort((a,b)=>a.date.localeCompare(b.date));
  return dates.length?formatStrategyDate(dates[0].date)+" · "+dates[0].label:"—";
}
function render(data,savedLabel="") {
  $("object-strategy-results-heading").textContent=savedLabel?"Сохранённый снимок":"Результаты";
  const prefix=savedLabel?savedLabel+" · ":"";
  $("object-strategy-period").textContent=prefix+(data.accounts?"Счёт для решения · "+data.accounts[0].label+": ":"Остаток по журналу: ")
    +formatMoney(data.opening)+" на "+formatStrategyDate(data.as_of)+". Решение на "+formatStrategyDate(data.decision_on)+". Горизонт до "+formatStrategyDate(data.horizon)+"."
    +(data.scope?" Кредиты: "+data.scope.loan_count+"; шаблоны вклада: "+data.scope.deposit_template_count+".":"")
    +(data.accounts?" Счетов: "+data.accounts.length+(data.transfers?.length?". Учтены только указанные переводы.":". Переводы между ними не предполагаются."):"");
  transferSummary.hidden=!data.transfers?.length;
  transferSummary.replaceChildren(...(data.transfers??[]).map(transfer=>{
    const line=document.createElement("p");
    const name=id=>data.accounts.find(account=>account.id===id)?.label??"Недоступный счёт";
    line.textContent=formatStrategyDate(transfer.date)+" · "+name(transfer.from_account)+" → "+name(transfer.to_account)+" · "+
      formatMoney({amount:transfer.amount,currency:data.opening.currency});
    return line;
  }));
  rows.replaceChildren(...data.variants.map(variant=>tableRow([
    variantName(variant),formatMoney(variant.cash),formatMoney(variant.debt),
    formatMoney(variant.locked_deposit),formatMoney(variant.net),
    firstAccountDate(variant,data,"first_shortfall"),firstAccountDate(variant,data,"first_below_reserve")
  ])));
  accountDetails.hidden=!data.accounts;
  accountDetails.open=false;
  accountRows.replaceChildren(...(data.accounts?data.variants.flatMap(variant=>variant.account_forecasts.map((forecast,index)=>{
    const currency=variant.cash.currency;
    return tableRow([variantName(variant),data.accounts[index].label,formatMoney(data.accounts[index].opening),
      formatMoney(forecast.closing[currency]),formatMoney(forecast.minimum[currency]),
      formatStrategyDate(forecast.first_shortfall[currency]),formatStrategyDate(forecast.first_below_reserve[currency])]);
  })):[]));
  const sources=data.savings_sources;
  savingsDetails.hidden=sources===undefined;
  savingsDetails.open=Boolean(sources?.length);
  $("object-strategy-savings-note").textContent=sources?.length
    ?"Выплачиваемые проценты включены в деньги каждого варианта. При совпадении с ручным планом поступления расчётная выплата не добавлена повторно. Невыплаченные проценты показаны отдельно.":"Среди выбранных счетов нет действующих накопительных договоров.";
  savingsRows.replaceChildren(...(data.variants.flatMap(variant=>(variant.savings??[]).map(item=>{
    const source=sources?.find(row=>row.account===item.account);
    const manual=item.credits.filter(credit=>credit.manual_plan).map(credit=>formatStrategyDate(credit.date));
    const note=item.error?"Расчёт недоступен: "+item.error:manual.length?"Ручной план: "+manual.join(", "):"—";
    return tableRow([variantName(variant),source?.label??"—",source?.payout_label??"—",
      item.error?"—":formatMoney(item.added_interest),
      item.pending_interest?formatMoney(item.pending_interest):"—",note]);
  }))));
  renderStrategyOverview($("object-strategy-summary"),data,variantName);
  $("object-strategy-full-details").open=false;
  result.hidden=false;
  $("object-strategy-results-heading").focus();
  const warning=data.variants.some(variant=>(variant.account_forecasts??[variant.forecast])
    .some(forecast=>Object.keys(forecast.first_shortfall).length));
  const incomplete=data.variants.some(variant=>variant.savings?.some(item=>item.error));
  displayMessage([savedLabel?"Показан исходный результат. Для сравнения по текущим данным запустите новый расчёт.":data.saved_id?"Расчёт сохранён.":"",warning?"При дефиците дальнейший результат условен.":"",
    incomplete?"В некоторых вариантах проценты не рассчитаны. Проверьте раздельные остатки.":""
  ].filter(Boolean).join(" "));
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
        const horizon=Date.parse(item.horizon);
        const amount=item.allocation==null||!item.currency?"":" · новая сумма "+formatMoney({amount:item.allocation,currency:item.currency});
        const created=item.created_at?new Intl.DateTimeFormat("ru",{dateStyle:"short",timeStyle:"medium"}).format(new Date(item.created_at)):"";
        button.textContent=item.label+" · "+formatStrategyDate(item.as_of)+" — "+formatStrategyDate(item.horizon)
          +amount+(created?" · сохранено "+created:"")
          +(Number.isFinite(horizon)&&horizon<=Date.parse(new Date().toISOString().slice(0,10))?" · период завершён":"");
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
      transferRows.replaceChildren();
      fields.loan.value=selection.loan;
      if(fields.loan.onchange)fields.loan.onchange();
      fields.account.value=selection.account;
      fields.deposit.value=selection.deposit;
      fields.account.onchange?.();
      const groups=["extra_accounts","extra_loans","extra_deposits"];
      function restoreGroup(name) {
        for(const field of form.querySelectorAll('input[name="'+name+'"]'))field.checked=(selection[name]??[]).includes(field.value);
      }
      restoreGroup("extra_accounts");
      fields.account.onchange?.();
      restoreGroup("extra_loans");restoreGroup("extra_deposits");
      $("object-strategy-alternatives").open=groups.some(name=>selection[name]?.length);
      fields.allocation.value=selection.allocation;
      fields.reserve.value=selection.reserve;
      fields.include_savings_interest.checked=Boolean(selection.include_savings_interest);
      const dateAllowed=date=>date>=fields.horizon.min&&date<=fields.horizon.max;
      const horizonInvalid=!dateAllowed(selection.horizon);
      fields.horizon.value=horizonInvalid?"":selection.horizon;
      let outdatedTransfers=false;
      for(const transfer of selection.transfers??[]){
        const outdated=!dateAllowed(transfer.date)||transfer.date>selection.horizon;
        outdatedTransfers ||= outdated;
        appendTransfer(outdated?{...transfer,date:""}:transfer);
      }
      transferDetails.open=Boolean(selection.transfers?.length);
      updateTransferChoices();
      fields.save_label.value="";
      render(saved.result,saved.label);
      const incomplete=groups.some(name=>{
        const selected=new Set([...form.querySelectorAll('input[name="'+name+'"]:checked')].map(field=>field.value));
        return (selection[name]??[]).some(id=>!selected.has(id));
      });
      const missingTransfer=(selection.transfers??[]).some(transfer=>!transferAccounts.some(a=>a.id===transfer.from_account)||!transferAccounts.some(a=>a.id===transfer.to_account));
      const unavailable=fields.loan.value!==selection.loan||fields.account.value!==selection.account||
        fields.deposit.value!==selection.deposit||incomplete||missingTransfer||saved.object_source_state==="unavailable";
      const notes=[message.textContent];
      if(saved.object_source_state==="changed")notes.push("Кредит или вклад изменился после сохранения. Новый расчёт учтёт текущие условия.");
      if(horizonInvalid)notes.push("Сохранённый горизонт больше недоступен. Для нового расчёта выберите дату вручную.");
      if(outdatedTransfers)notes.push("Выберите новые даты прошедших переводов либо удалите их перед расчётом.");
      if(unavailable){
        // The historical result is still valid, but copying an incomplete
        // selection would silently change the scope of a fresh calculation.
        fields.loan.value="";
        fields.loan.onchange?.();
        notes.push("Часть исходных объектов недоступна. Выберите набор заново для нового сравнения.");
      }
      displayMessage(notes.join(" "));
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
        const account=cash.find(account=>account.id===fields.account.value);
        function group(id,name,title,items) {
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
              if(name==="extra_accounts")extraChoices();
            };
            label.append(input,document.createTextNode(item.label));container.append(label);
          }
          if(!items.length)container.append(document.createTextNode("Нет подходящих объектов."));
        }
        group("object-strategy-extra-accounts","extra_accounts","Другие денежные счета",account?cash.filter(item=>
          item.id!==account.id&&item.currency===account.currency&&item.person_id===account.person_id):[]);
        const ids=new Set([account?.id,...[...$("object-strategy-extra-accounts").querySelectorAll("input:checked")].map(input=>input.value)]);
        updateTransferChoices(cash.filter(item=>ids.has(item.id)));
        group("object-strategy-extra-loans","extra_loans","Другие кредиты",loan?eligible.filter(item=>
          item.id!==loan.id&&item.currency===loan.currency&&(!item.account||ids.has(item.account))):[]);
        group("object-strategy-extra-deposits","extra_deposits","Другие условия вклада",loan?deposits.filter(item=>
          item.id!==fields.deposit.value&&item.currency===loan.currency):[]);
        const missing=loan?.account&&!ids.has(loan.account);
        const note=missing?"Добавьте счёт обычных платежей: "+(cash.find(item=>item.id===loan.account)?.label??"недоступен")+"."
          :"Резерв и новая сумма относятся только к счёту для решения.";
        $("object-strategy-account-note").textContent=loan?note:"";
        fields.account.setCustomValidity(missing?note:"");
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
        const linked=cash.find(account=>account.id===loan.account);
        fields.account.replaceChildren(...cash.filter(account=>account.currency===loan.currency&&(!linked||account.person_id===linked.person_id))
          .map(account=>new Option(account.label+" · "+names.get(account.person_id),account.id)));
        if(linked)fields.account.value=linked.id;
        extraChoices();
      }
      fields.account.onchange=extraChoices;
      fields.deposit.onchange=extraChoices;
      fields.loan.onchange=choicesForLoan;
      choicesForLoan();
      const today=Date.now();
      fields.horizon.min=new Date(today+86400000).toISOString().slice(0,10);
      fields.horizon.max=new Date(today+3660*86400000).toISOString().slice(0,10);
      fields.horizon.value=new Date(today+90*86400000).toISOString().slice(0,10);
      fields.horizon.onchange=()=>updateTransferChoices();
      addTransfer.onclick=()=>{appendTransfer();form.dispatchEvent(new Event("input",{bubbles:true}));};
      updateTransferChoices();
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
    for(const name of ["extra_accounts","extra_loans","extra_deposits"]){
      const ids=formData.getAll(name);
      if(ids.length)fields[name]=ids;
      else delete fields[name];
    }
    for(const name of ["allocation","reserve"])fields[name]=fields[name].trim().replace(/\s/g,"").replace(",",".");
    const transfers=readTransfers();
    if(transfers.length)fields.transfers=transfers;
    if(fields.include_savings_interest)fields.include_savings_interest=true;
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
