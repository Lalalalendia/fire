import {displayDay,ledgerLabel} from "./bond-ui-common.js";

const $=id=>document.getElementById(id);
const uid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const el=(tag,text)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  return node;
};
const cents=value=>{
  const parts=/^-?(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  return parts?BigInt(parts[1]+(parts[2]??"").padEnd(2,"0")):0n;
};
const centsText=value=>(value/100n)+"."+String(value%100n).padStart(2,"0");

export function createLedgerPlans({api,row,refresh,report,handleSubmit,normalizedAmount}) {
  const view=$("plan-view"), more=$("plan-more"), body=$("plan-rows"), scope=$("plan-scope"), result=$("plan-result");
  const object=new URLSearchParams(location.search).get("object");
  let focusPlan=null, positioned=false, pending=0, cursor=null, items=[], operations=[], active=null;
  $("plan-show-all-objects").hidden=object===null;

  function readAnchor(){
    const anchor=location.hash.slice(6);
    focusPlan=location.hash.startsWith("#plan-")&&uid.test(anchor)?anchor:null;
    view.querySelector('[value="one"]').hidden=!focusPlan;
    if(focusPlan)view.value="one";
    else if(view.value==="one")view.value="soon";
  }
  readAnchor();

  function matching(plans){
    return operations.flatMap(o=>{
      if(o.reversed)return [];
      const e=o.entries.find(e=>e.account_id===plans.account_id&&e.amount.startsWith("-")===plans.amount.startsWith("-"));
      if(!e||e.matched_plan_ids?.includes(plans.id))return [];
      const free=cents(e.unmatched_amount), rest=cents(plans.remaining);
      return free>0n?[{...o,available:free<rest?free:rest}]:[];
    });
  }

  function matchForm(plan, candidates) {
    const form=el("form");form.className="plan-match";
    const selectorLabel=el("label","Подходящая операция"), selector=el("select");
    selector.name="operation_id";selector.setAttribute("aria-label","Фактическая операция");
    selector.append(...candidates.map(o=>new Option(ledgerLabel(o.label)+" · "+displayDay(o.happened_on),o.id)));
    selectorLabel.append(selector);
    const amountLabel=el("label","Сумма для сверки"), amount=el("input");
    amount.name="amount";amount.inputMode="decimal";amount.required=true;
    amount.setAttribute("aria-label","Сумма исполнения");amountLabel.append(amount);
    const hint=el("small");hint.className="muted-copy";
    const limit=()=>candidates.find(o=>o.id===selector.value)?.available??0n;
    const sync=()=>{
      amount.value=centsText(limit());
      hint.textContent="Доступно для связи: "+amount.value+" "+plan.currency;
    };
    selector.addEventListener("change",sync);sync();
    const submit=el("button","Связать");submit.type="submit";submit.className="secondary";
    form.append(selectorLabel,amountLabel,hint,submit);
    handleSubmit(form,async fields=>{
      const requested=normalizedAmount(fields.amount);
      if(cents(requested)===0n||cents(requested)>limit())
        throw Error("Укажите сумму от 0,01 до "+centsText(limit())+" "+plan.currency+".");
      await api("/plans/"+encodeURIComponent(plan.id)+"/match",{...fields,amount:requested});
      active=null;
      await refresh();
      report("Операция связана с планом.");
      ($("plan-"+plan.id)??$("plan-heading")).focus({preventScroll:true});
    });
    return {form,selector};
  }

  function planRow(plan) {
    const title=el("div"), name=el("strong",plan.label);
    title.append(name,el("div",displayDay(plan.due_on)+" · "+plan.account+" · "+plan.amount+" "+plan.currency));
    const action=el("div"), done=cents(plan.remaining)===0n;
    const tr=row([title,plan.remaining+" "+plan.currency,action]);
    tr.id="plan-"+plan.id;tr.tabIndex=-1;
    if(done){action.textContent="Исполнено";return tr;}
    const toggle=el("button","Сверить платёж");toggle.type="button";toggle.className="secondary";
    toggle.setAttribute("aria-expanded","false");action.append(toggle);
    function show(moveFocus) {
      const current=body.querySelector("form.plan-match");
      if(current){
        current.remove();
      }
      const previous=body.querySelector(".plan-match-row");
      if(previous){
        previous.classList.remove("plan-match-row");
        const old=previous.querySelector("button[aria-expanded]");
        old.textContent="Сверить платёж";old.setAttribute("aria-expanded","false");
        previous.querySelector("[data-no-match]")?.remove();
      }
      if(active===plan.id&&moveFocus){active=null;toggle.focus();return;}
      active=plan.id;tr.classList.add("plan-match-row");
      toggle.textContent="Закрыть сверку";toggle.setAttribute("aria-expanded","true");
      const candidates=matching(plan);
      if(candidates.length){
        const {form,selector}=matchForm(plan,candidates);
        action.append(form);
        if(moveFocus)selector.focus();
      }else{
        const message=el("p","Нет подходящих записанных операций с остатком для сверки.");
        message.dataset.noMatch="";message.setAttribute("role","status");action.append(message);
      }
    }
    toggle.onclick=()=>show(true);
    // Restore the single open disclosure after ordinary data refreshes.
    if(plan.id===active)queueMicrotask(()=>{if(tr.isConnected&&active===plan.id)show(false);});
    return tr;
  }

  async function load(append=false) {
    const seq=++pending, params=new URLSearchParams();
    if(object!==null) {
      if(!uid.test(object)){
        result.textContent="Некорректная ссылка на объект. Откройте все платежи или вернитесь к его карточке.";
        return;
      }
      params.set("object",object);
    }
    if(view.value==="all")params.set("all","true");
    if(view.value==="one"&&focusPlan)params.set("plan",focusPlan);
    if(append&&cursor){params.set("after_on",cursor.due_on);params.set("after_id",cursor.id);}
    more.disabled=true;
    try{
      const data=await api("/plans/view?"+params.toString());
      if(seq!==pending)return;
      items=append?[...items,...data.plans]:data.plans;
      cursor=data.next;
      scope.hidden=object===null;
      scope.textContent=data.object_label?"Платежи по объекту: "+data.object_label:"Платежи по выбранному объекту";
      if(append){body.append(...data.plans.map(planRow));}
      else {body.replaceChildren(...items.map(planRow));}
      more.hidden=!cursor;more.disabled=false;
      result.textContent=items.length?"Показано платежей: "+items.length+(cursor?". Есть ещё.":"."):
        view.value==="soon"?"Нет просроченных платежей и платежей на ближайшие 30 дней.":
        view.value==="one"?"Платёж по ссылке не найден.":"В этом графике пока нет платежей.";
      if(!positioned&&(object!==null||focusPlan)){
        const target=focusPlan?$("plan-"+focusPlan):body.firstElementChild;
        const element=target??$("plan-heading");
        element.focus({preventScroll:true});element.scrollIntoView({block:"start"});positioned=true;
      }
    }finally{
      if(seq===pending)more.disabled=false;
    }
  }

  view.onchange=()=>{
    active=null;
    load().catch(e=>{result.textContent=e.message;report(e.message,true);});
  };
  more.onclick=()=>{if(cursor)load(true).catch(e=>{result.textContent=e.message;report(e.message,true);});};
  window.addEventListener("hashchange",()=>{
    if(location.hash.startsWith("#plan-")&&uid.test(location.hash.slice(6))){
      readAnchor();positioned=false;active=null;
      load().catch(e=>report(e.message,true));
    }
  });
  return {
    load:current=>{operations=current;return load();},
    clear:()=>{
      pending++;cursor=null;items=[];operations=[];active=null;positioned=false;
      body.replaceChildren();more.hidden=true;
    }
  };
}
