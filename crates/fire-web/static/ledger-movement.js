import {cabinetDay} from "./cabinet-date.js";
// Contextual presentation of the existing two-entry journal form.
const $=id=>document.getElementById(id);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createMovementContext({form,workspace,access,status,choices,report}) {
  const params=new URLSearchParams(location.search);
  const direction=params.get("movement"),accountId=params.get("account_id"),objectId=params.get("object_id");
  const requested=Boolean(accountId)&&["in","out"].includes(direction);
  const returnSection=params.get("return_section");
  const incoming=direction==="in";
  const fixed=incoming?form.elements.debit:form.elements.credit;
  const other=incoming?form.elements.credit:form.elements.debit;
  const heading=$("operation-heading"),context=$("operation-context"),back=$("movement-return");
  const accountName=$("movement-account"),help=$("movement-explanation"),feedback=$("operation-feedback");
  const label=select=>select.parentElement.firstChild;
  const originalTitle=heading.textContent;
  const originalCredit=label(form.elements.credit).textContent,originalDebit=label(form.elements.debit).textContent;
  let active=null,opened=false;
  function describe(){
    if(!active)return;
    const target=active.eligible.find(a=>a.id===other.value);
    const explanation=target?.kind==="cash"
      ?"Перевод между денежными счетами — не доход и не расход."
      :target?.kind==="income"?"Поступление будет учтено как доход."
      :target?.kind==="expense"?"Списание будет учтено как расход."
      :incoming?"Выберите другой денежный счёт для перевода или статью доходов для нового поступления."
      :"Выберите другой денежный счёт для перевода или статью расходов.";
    help.textContent=explanation+(active.eligible.length?"":" Нет подходящего счёта. Создайте его в полном журнале.");
  }
  other.addEventListener("change",describe);
  function clearEditedError(){
    if(active&&status.parentElement===feedback&&status.hasAttribute("data-error")&&
      !form.querySelector('button[type="submit"]').disabled)report();
  }
  form.addEventListener("input",clearEditedError);
  form.addEventListener("change",clearEditedError);
  function reset(){
    active=null;
    workspace.classList.remove("movement-context");
    context.hidden=true;
    heading.textContent=originalTitle;
    form.elements.credit.parentElement.hidden=false;
    form.elements.debit.parentElement.hidden=false;
    label(form.elements.credit).textContent=originalCredit;
    label(form.elements.debit).textContent=originalDebit;
    accountName.textContent="";help.textContent="";
    back.removeAttribute("href");
    if(status.parentElement===feedback)access.before(status);
  }
  function apply(accounts){
    if(!requested)return;
    const account=accounts.find(a=>a.kind==="cash"&&a.id===accountId);
    if(!account){
      if(active){form.reset();form.elements.happened_on.value=cabinetDay();}
      reset();
      if(!opened)report("Счёт из ссылки недоступен.",true);
      opened=true;
      return;
    }
    const eligible=accounts.filter(a=>a.id!==account.id&&a.currency===account.currency&&
      (a.kind==="cash"||a.kind===(incoming?"income":"expense")));
    active={account,eligible};
    choices(fixed,[account]);fixed.value=account.id;
    choices(other,eligible);
    // Keep the fixed select enabled so FormData includes the account.
    fixed.parentElement.hidden=true;
    other.parentElement.hidden=false;
    label(other).textContent=incoming?"Откуда поступили деньги?":"Куда перевели или на что потратили?";
    for(const option of other.options){
      const row=eligible.find(a=>a.id===option.value);
      if(row)option.textContent=(row.kind==="cash"?"Счёт":row.kind==="income"?"Доход":"Расход")+" · "+row.label+" · "+row.currency;
    }
    heading.textContent=incoming?"Пополнение счёта":"Снятие со счёта";
    accountName.textContent=account.label+" · "+account.currency;
    if(!form.elements.label.value)form.elements.label.value=heading.textContent;
    context.hidden=false;
    back.href=uuid.test(objectId??"")?"/cabinet/objects/"+encodeURIComponent(objectId)+(["cash","savings-cash"].includes(returnSection)?"#product-"+returnSection:""):"/cabinet";
    back.textContent=uuid.test(objectId??"")?"Вернуться к карточке счёта":"Вернуться в кабинет";
    workspace.classList.add("movement-context");
    feedback.append(status);
    describe();
    if(!opened){
      opened=true;
      other.focus({preventScroll:true});
      form.scrollIntoView({block:"start"});
    }
  }
  function validate(fields){
    if(!active)return;
    const selected=incoming?fields.debit:fields.credit,target=incoming?fields.credit:fields.debit;
    if(selected!==active.account.id||!active.eligible.some(a=>a.id===target))
      throw Error("Выберите подходящий счёт в той же валюте. Для других операций откройте полный журнал.");
  }
  function clear(){
    if(active)form.reset();
    reset();opened=false;
  }
  return {apply,validate,clear};
}
