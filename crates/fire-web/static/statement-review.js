import {cabinetDay} from "./cabinet-date.js";
// Import history, explicit reversal, and independent statement-balance reconciliation.
export function createStatementReview({api,choices,refresh}){
  const $=id=>document.getElementById(id);
  const el=(tag,text,className)=>{
    const node=document.createElement(tag);
    if(text!==undefined)node.textContent=text;
    if(className)node.className=className;
    return node;
  };
  const history=$("import-history"), historyStatus=$("import-history-status");
  const list=$("import-history-list"), detail=$("import-history-detail"), reload=$("import-history-refresh");
  const form=$("statement-reconcile-form"), result=$("statement-reconcile-result");
  const status=$("statement-reconcile-status"), values=$("statement-reconcile-values");
  const submit=form.querySelector('button[type="submit"]');
  let historyRevision=0,detailRevision=0,reconcileRevision=0,authenticated=false;
  const message=(node,text,error=false)=>{node.textContent=text;node.toggleAttribute("data-error",error);};
  function clearHistory(){
    historyRevision++;detailRevision++;
    list.replaceChildren();detail.replaceChildren();detail.hidden=true;reload.disabled=false;
    message(historyStatus,"");
  }
  async function loadDetail(id){
    if(!authenticated)return;
    const generation=historyRevision,revision=++detailRevision;
    detail.replaceChildren(el("p","Загружаем операции…"));detail.hidden=false;
    try{
      const data=await api("/import/batches/"+encodeURIComponent(id));
      if(generation!==historyRevision||revision!==detailRevision)return;
      if(data?.id!==id||!Array.isArray(data.operations))throw Error("Не удалось получить состав пакета.");
      const title=el("h3",data.source+" — "+data.operations.length+" новых операций");
      const items=data.operations.map(op=>{
        const item=el("div",undefined,"import-row-choice stack");
        item.append(el("strong",op.label),el("small",op.date+" · "+op.id.slice(0,8),"muted-copy"));
        for(const entry of op.entries)item.append(el("p",entry.label+" · "+entry.amount+" "+data.currency));
        if(op.reversal_operation_id)item.append(el("small","Компенсирующая операция: "+op.reversal_operation_id.slice(0,8),"muted-copy"));
        return item;
      });
      const state=el("p",data.reversed_at?"Пакет отменён. Исходные операции сохранены.":"Пакет проведён.");
      state.id="import-batch-state";
      detail.replaceChildren(title,state,...items);
      if(!data.reversed_at){
        const actions=el("div",undefined,"stack");
        const notice=el("p","Отмена создаёт обратные проводки на исходные даты для всех новых операций этого пакета. Ранее существовавшие операции не затрагиваются. Это исправление учёта, а не возврат денег банком. Повторный импорт отменённых строк пока недоступен.","muted-copy");
        const check=el("input");check.type="checkbox";check.id="import-reverse-confirm";
        const label=el("label",undefined,"inline-field");label.append(check,document.createTextNode(" Подтверждаю отмену всего пакета"));
        const button=el("button","Отменить импорт","secondary action-button");
        button.type="button";button.id="import-reverse-submit";button.disabled=true;
        const feedback=el("p");feedback.id="import-reverse-status";feedback.setAttribute("role","status");
        check.onchange=()=>button.disabled=!check.checked;
        button.onclick=async()=>{
          if(button.disabled||!check.checked||generation!==historyRevision||revision!==detailRevision)return;
          button.disabled=true;check.disabled=true;message(feedback,"Подтверждаем отмену…");
          try{
            const receipt=await api("/import/batches/"+encodeURIComponent(id)+"/reverse",{confirm:true});
            if(receipt?.id!==id||receipt.reversed!==true||receipt.count!==data.operations.length)
              throw Error("Нет подтверждения отмены.");
            if(generation!==historyRevision||revision!==detailRevision)return;
            state.textContent="Пакет отменён. Исходные операции сохранены.";
            actions.replaceChildren();
            try{await refresh();}catch{
              message(historyStatus,"Отмена подтверждена. Обновите страницу для получения остатков.",true);
            }
            if(authenticated&&history.open){
              await loadHistory();
              await loadDetail(id);
            }
          }catch(error){
            if(generation!==historyRevision||revision!==detailRevision)return;
            message(feedback,error.status&&error.status<500&&![408,429].includes(error.status)?
              error.message:"Отмена не подтверждена. Проверьте историю или повторите отмену того же пакета.",true);
            check.disabled=false;button.disabled=!check.checked;
          }
        };
        actions.append(notice,label,button,feedback);detail.append(actions);
      }
    }catch(error){
      if(generation===historyRevision&&revision===detailRevision)
        detail.replaceChildren(el("p",error.message));
    }
  }
  async function loadHistory(){
    if(!authenticated||!history.open)return;
    clearHistory();const revision=historyRevision;
    reload.disabled=true;message(historyStatus,"Загружаем историю…");
    try{
      const batches=await api("/import/batches");
      if(revision!==historyRevision)return;
      if(!Array.isArray(batches))throw Error("Не удалось получить историю импорта.");
      message(historyStatus,batches.length?"Последние "+batches.length+" пакетов.":"Пока нет сохранённых пакетов импорта.");
      list.replaceChildren(...batches.map(batch=>{
        const item=el("div",undefined,"import-row-choice stack");
        const button=el("button","Показать операции","secondary action-button");
        button.type="button";button.dataset.importBatch=batch.id;button.onclick=()=>loadDetail(batch.id);
        const date=new Intl.DateTimeFormat("ru",{dateStyle:"short",timeStyle:"short"}).format(new Date(batch.created_at));
        item.append(el("strong",batch.source),el("small",date+" · "+batch.currency+" · новых операций: "+batch.count+" · "+(batch.reversed_at?"отменён":"проведён"),"muted-copy"),button);
        return item;
      }));
    }catch(error){if(revision===historyRevision)message(historyStatus,error.message,true);}
    finally{if(revision===historyRevision)reload.disabled=false;}
  }
  history.addEventListener("toggle",()=>{if(history.open)loadHistory();else clearHistory();});
  reload.onclick=loadHistory;
  function clearReconcile(notice=false){
    const hadResult=!result.hidden;
    reconcileRevision++;submit.disabled=false;values.replaceChildren();
    result.hidden=!notice||!hadResult;
    message(status,notice&&hadResult?"Данные изменились. Выполните сверку заново.":"");
  }
  function balance(text){
    const value=text.trim().replace(",",".");
    const groups=/^[+-]?\d{1,3}(?:[   ]\d{3})+(?:\.\d{1,2})?$/;
    const normalized=groups.test(value)?value.replace(/[   ]/g,""):value;
    if(!/^[+-]?\d{1,16}(?:\.\d{1,2})?$/.test(normalized))throw Error("Укажите остаток с точностью до двух знаков.");
    return normalized;
  }
  form.addEventListener("input",()=>clearReconcile(true));
  form.addEventListener("change",()=>clearReconcile(true));
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(!authenticated||submit.disabled)return;
    clearReconcile();const revision=reconcileRevision;
    result.hidden=false;submit.disabled=true;
    message(status,"Сверяем журнал…");
    try{
      const input=Object.fromEntries(new FormData(form));
      if(input.from>cabinetDay()||input.through>cabinetDay())throw Error("Сверка выписки доступна только по сегодняшнюю дату.");
      input.bank_opening=balance(input.bank_opening);input.bank_closing=balance(input.bank_closing);
      const data=await api("/import/reconcile",input);
      if(revision!==reconcileRevision)return;
      if(data?.account_id!==input.account_id||data.from!==input.from||data.through!==input.through||
          typeof data.matches!=="boolean"||typeof data.currency!=="string"||
          !["opening","movement","closing"].every(key=>["bank","ledger","difference"].every(field=>
            typeof data[key]?.[field]==="string"&&/^-?\d+(?:\.\d+)?$/.test(data[key][field]))))
        throw Error("Получен неполный результат сверки.");
      message(status,data.matches?"Начальный и конечный остатки совпадают. Отдельные операции не сверены.":
        "Обнаружено расхождение. Журнал не изменён.",!data.matches);
      const money=value=>{
        const [whole,fraction=""]=value.split(".");
        return whole+","+fraction.padEnd(2,"0")+" "+data.currency;
      };
      for(const [key,title] of [["opening","Остаток до периода"],["movement","Движение за период"],["closing","Остаток на конец периода"]]){
        const card=el("div",undefined,"import-row-choice stack");card.dataset.reconcilePart=key;
        card.append(el("strong",title));
        for(const [field,label] of [["bank","Выписка"],["ledger","Журнал"],["difference","Разница (журнал − выписка)"]]){
          const line=el("p");line.dataset.reconcileValue=field;line.append(el("small",label+" "),el("strong",money(data[key][field])));
          card.append(line);
        }
        values.append(card);
      }
    }catch(error){if(revision===reconcileRevision)message(status,error.message,true);}
    finally{if(revision===reconcileRevision)submit.disabled=false;}
  });
  function reset(){
    authenticated=false;
    history.open=false;clearHistory();
    form.reset();choices(form.elements.account_id,[]);
    form.elements.from.value=form.elements.from.max=cabinetDay();
    form.elements.through.value=form.elements.through.max=cabinetDay();
    $("statement-reconcile").open=false;clearReconcile();
  }
  function applyAccounts(accounts){
    authenticated=true;choices(form.elements.account_id,accounts.filter(account=>account.kind==="cash"));
    clearReconcile(true);
    if(history.open)loadHistory();
  }
  reset();return {reset,applyAccounts};
}
