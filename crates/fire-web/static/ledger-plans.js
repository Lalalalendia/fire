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
  let focusPlan=null, positioned=false, pending=0, cursor=null, items=[], active=null;
  $("plan-show-all-objects").hidden=object===null;

  function readAnchor(){
    const anchor=location.hash.slice(6);
    focusPlan=location.hash.startsWith("#plan-")&&uid.test(anchor)?anchor:null;
    view.querySelector('[value="one"]').hidden=!focusPlan;
    if(focusPlan)view.value="one";
    else if(view.value==="one")view.value="soon";
  }
  readAnchor();

  function matchForm(plan, initial) {
    const candidates=[...initial.candidates];
    let next=initial.next;
    const form=el("form");form.className="plan-match";
    const selectorLabel=el("label","Подходящая операция"), selector=el("select");
    selector.name="operation_id";selector.setAttribute("aria-label","Фактическая операция");
    const option=o=>new Option(ledgerLabel(o.label)+" · "+displayDay(o.happened_on)+" · "+o.amount+" "+plan.currency+" · № "+o.id.slice(0,8),o.id);
    selector.append(...candidates.map(option));
    selectorLabel.append(selector);
    const amountLabel=el("label","Сумма для сверки"), amount=el("input");
    amount.name="amount";amount.inputMode="decimal";amount.required=true;
    amount.setAttribute("aria-label","Сумма исполнения");amountLabel.append(amount);
    const hint=el("small");hint.className="muted-copy";
    const limit=()=>cents(candidates.find(o=>o.id===selector.value)?.available);
    const sync=()=>{
      amount.value=centsText(limit());
      hint.textContent="Доступно для связи: "+amount.value+" "+plan.currency;
    };
    selector.addEventListener("change",sync);sync();
    const submit=el("button","Связать");submit.type="submit";submit.className="secondary";
    const loadMore=el("button","Ещё операции");
    loadMore.type="button";loadMore.className="secondary";loadMore.hidden=!next;
    loadMore.onclick=async()=>{
      loadMore.disabled=true;
      try{
        const data=await api("/plans/"+plan.id+"/candidates?before="+encodeURIComponent(next));
        candidates.push(...data.candidates);selector.append(...data.candidates.map(option));
        next=data.next;loadMore.hidden=!next;
      }catch(error){report(error.message,true);}
      finally{loadMore.disabled=false;}
    };
    form.append(selectorLabel,amountLabel,hint,loadMore,submit);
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
    if(done) action.append(el("p","Исполнено"));
    const openLabel=done?"Связанные операции":"Сверить платёж";
    const toggle=el("button",openLabel);toggle.type="button";toggle.className="secondary";
    toggle.dataset.openLabel=openLabel;
    toggle.setAttribute("aria-expanded","false");action.append(toggle);
    async function show(moveFocus) {
      body.querySelector("[data-plan-disclosure]")?.remove();
      const previous=body.querySelector(".plan-match-row");
      if(previous){
        previous.classList.remove("plan-match-row");
        const old=previous.querySelector("button[aria-expanded]");
        old.textContent=old.dataset.openLabel;old.setAttribute("aria-expanded","false");
      }
      if(active===plan.id&&moveFocus){active=null;toggle.focus();return;}
      active=plan.id;tr.classList.add("plan-match-row");
      toggle.textContent="Закрыть сверку";toggle.setAttribute("aria-expanded","true");
      const content=el("div");content.dataset.planDisclosure="";content.className="stack";
      const message=el("p","Загружаем операции…");message.setAttribute("role","status");
      content.append(message);action.append(content);
      try {
        const [candidates,links]=await Promise.all([
          done ? {candidates:[]} : api("/plans/"+plan.id+"/candidates"),
          cents(plan.remaining)<cents(plan.amount) ? api("/plans/"+plan.id+"/links") : [],
        ]);
        if(!content.isConnected||active!==plan.id)return;
        message.remove();
        if(links.length){
          const history=el("div"), heading=el("strong","Связанные операции");
          history.append(heading);content.append(history);
          for(const link of links){
            const item=el("div");
            item.append(el("p",ledgerLabel(link.label)+" · "+displayDay(link.happened_on)+" · "+link.amount+" "+plan.currency));
            const detach=el("button","Снять связь");detach.type="button";detach.className="secondary";
            const confirm=el("button","Подтвердить снятие связи");confirm.type="button";confirm.hidden=true;confirm.className="secondary";
            detach.onclick=()=>{confirm.hidden=!confirm.hidden;detach.textContent=confirm.hidden?"Снять связь":"Оставить связь";};
            confirm.onclick=async()=>{
              confirm.disabled=detach.disabled=true;
              try {
                await api("/plans/"+plan.id+"/unlink",{operation_id:link.operation_id,revision:link.revision,confirm:true});
                active=null;
                await refresh();
                report("Связь снята. Операция сохранена в журнале.");
              }catch(error){report(error.message,true);}
              finally{confirm.disabled=detach.disabled=false;}
            };
            item.append(detach,confirm);history.append(item);
          }
        }
        if(candidates.candidates.length){
          const {form,selector}=matchForm(plan,candidates);
          content.append(form);
          if(moveFocus)selector.focus();
        }else if(!done){
          const none=el("p","Нет подходящих записанных операций с остатком для сверки.");
          none.dataset.noMatch="";none.setAttribute("role","status");content.append(none);
        }
      } catch(error) {
        if(content.isConnected) message.textContent="Не удалось загрузить операции: "+error.message;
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
    if(!append){
      cursor=null;items=[];body.replaceChildren();more.hidden=true;
      result.textContent="Загружаем платежи…";
    }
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
    }catch(error){
      if(seq===pending) result.textContent="Не удалось загрузить платежи: "+error.message;
      if(seq===pending) throw error;
    }finally{
      if(seq===pending)more.disabled=false;
    }
  }

  view.onchange=()=>{
    active=null;
    load().catch(e=>{report(e.message,true);});
  };
  more.onclick=()=>{if(cursor)load(true).catch(e=>{report(e.message,true);});};
  function anchorChanged() {
    const wasFocused=focusPlan!==null;
    readAnchor();
    if(wasFocused||focusPlan){
      positioned=false;active=null;
      load().catch(e=>report(e.message,true));
    }
  }
  window.addEventListener("hashchange",anchorChanged);
  $("journal-shortcuts").querySelector('[href="#plan-heading"]').addEventListener("click",()=>{
    if(!focusPlan)return;
    history.replaceState(history.state,"","#plan-heading");
    anchorChanged();
  });
  return {
    load,
    clear:()=>{
      pending++;cursor=null;items=[];active=null;positioned=false;
      body.replaceChildren();more.hidden=true;
    }
  };
}
