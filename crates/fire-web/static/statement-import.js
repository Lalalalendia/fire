// Canonical import UI: shared preview/commit flow for FIRE and mapped bank CSV.
export function createStatementImport({api,row,refresh}){
  const importForm = document.querySelector("#import-form");
  const applyImport = document.querySelector("#apply-import");
  let previewed;
  let fileRevision=0, importRevision=0, importBusy=false, importUncertain=false;
  const importSubmit=importForm.querySelector('button[type="submit"]');
  const importFile=document.querySelector("#import-file");
  const importRows=document.querySelector("#import-rows");
  const importStatus=document.querySelector("#import-status");
  const importFields=[...importForm.querySelectorAll("input,select,textarea")];
  let accounts=[],columnSnapshot=null;
  const overrides=new Map();
  const rowPanel=document.querySelector("#import-row-accounts");
  const rowEditor=document.querySelector("#import-row-editor");
  const node=(tag,text,className)=>{
    const item=document.createElement(tag);
    if(text!==undefined)item.textContent=text;
    if(className)item.className=className;
    return item;
  };
  const mappingFields=["map_id","map_date","map_label","map_amount","map_currency"];
  const readColumns=document.querySelector("#import-read-columns");
  const mappingPanel=document.querySelector("#import-mapping");
  const mapped=()=>importForm.elements.mode.value==="bank";
  function resetColumns(){
    columnSnapshot=null;
    for(const name of mappingFields){
      importForm.elements[name].replaceChildren(new Option(name==="map_currency"?"Нет колонки валюты":"Выберите колонку",""));
    }
  }
  function accountOptions(allowed){
    const labels={cash:"Денежный счёт",income:"Доход",expense:"Расход"};
    return accounts.filter(account=>account.currency===importForm.elements.currency.value&&allowed(account))
      .map(account=>new Option(account.label+" · "+labels[account.kind]+" · "+account.id.slice(0,8),account.id));
  }
  function accountChoices(name,allowed){
    const field=importForm.elements[name],previous=field.value;
    const items=accountOptions(allowed);
    field.replaceChildren(new Option("Выберите счёт",""),...items);
    if(items.some(option=>option.value===previous))field.value=previous;
  }
  function renderRowEditor(operations){
    rowEditor.replaceChildren();
    const statement=importForm.elements.map_statement.value;
    const fresh=operations.filter(item=>item.status==="new");
    rowPanel.hidden=!mapped()||!fresh.length;
    if(rowPanel.hidden)return;
    for(const item of fresh){
      const incoming=item.to_id===statement;
      const defaultAccount=importForm.elements[incoming?"map_income":"map_expense"].value;
      const chosen=incoming?item.from_id:item.to_id;
      const field=node("select");
      field.dataset.importRowId=item.source_id;
      field.append(...accountOptions(account=>account.id!==statement&&
        ["cash",incoming?"income":"expense"].includes(account.kind)));
      if(![...field.options].some(option=>option.value===chosen)){
        field.append(new Option("Счёт недоступен",chosen));field.disabled=true;
      }
      field.value=chosen;
      const title=node("strong",item.label);
      const note=node("small",item.date+" · "+(incoming?"+":"−")+item.amount+" "+importForm.elements.currency.value,"muted-copy");
      const label=node("label",incoming?"Откуда поступление":"Куда списание");
      label.append(field);
      const card=node("div",undefined,"import-row-choice stack");
      card.append(title,note,label);rowEditor.append(card);
      field.addEventListener("change",()=>{
        if(importBusy||importUncertain)return;
        if(field.value===defaultAccount)overrides.delete(item.source_id);
        else overrides.set(item.source_id,field.value);
        clearImport(false,{keepOverrides:true,keepEditor:true});
        reportImport("Счета строк изменены. Выполните повторный предпросмотр перед записью.");
      });
    }
  }
  function renderAccounts(){
    accountChoices("map_statement",account=>account.kind==="cash");
    const statement=importForm.elements.map_statement.value;
    accountChoices("map_income",account=>account.id!==statement&&["cash","income"].includes(account.kind));
    accountChoices("map_expense",account=>account.id!==statement&&["cash","expense"].includes(account.kind));
  }
  function syncMode(){
    mappingPanel.hidden=!mapped();
    document.querySelector("#import-format-help").textContent=mapped()?
      "CSV с первой строкой заголовков. Сумма: плюс — поступление на выбранный счёт, минус — списание.":
      "Колонки id;date;label;from;to;amount. В from и to укажите названия счетов.";
  }
  function applyAccounts(next){
    accounts=next;
    if(importBusy||importUncertain)return;
    const names=["map_statement","map_income","map_expense"];
    const before=names.map(name=>importForm.elements[name].value);
    renderAccounts();
    if(before.some((value,i)=>value!==importForm.elements[names[i]].value)||
        [...overrides.values()].some(id=>!accounts.some(account=>account.id===id))){
      clearImport();
      reportImport("Список счетов изменился. Проверьте сопоставление.",true);
    }
  }
  readColumns.addEventListener("click",async()=>{
    if(!mapped()||importBusy||importUncertain||readColumns.disabled)return;
    clearImport();resetColumns();
    const revision=importRevision;
    const csv=importForm.elements.csv.value,delimiter=importForm.elements.map_delimiter.value;
    readColumns.disabled=true;
    reportImport("Читаем заголовки…");
    try{
      const result=await api("/import/columns",{csv,delimiter});
      if(revision!==importRevision)return;
      if(!Array.isArray(result?.columns)||!result.columns.length||result.columns.length>80||
          !result.columns.every(name=>typeof name==="string"))
        throw Error("Не удалось получить колонки выписки.");
      for(const name of mappingFields){
        importForm.elements[name].append(...result.columns.map((title,index)=>
          new Option((index+1)+". "+(title||"Без названия"),String(index))));
      }
      columnSnapshot={csv,delimiter};
      reportImport("Колонки прочитаны. Выберите соответствие полей и счета.");
    }catch(error){if(revision===importRevision)reportImport(error.message,true);}
    finally{if(revision===importRevision)readColumns.disabled=false;}
  });
  function reportImport(message="",error=false){
    importStatus.textContent=message;
    importStatus.toggleAttribute("data-error",error);
  }
  function lockImport(locked){
    for(const field of importFields)field.disabled=locked||(!mapped()&&mappingPanel.contains(field));
    readColumns.disabled=locked||!mapped();
    importSubmit.disabled=locked;
    for(const field of rowEditor.querySelectorAll("select"))field.disabled=locked;
  }
  function clearImport(privateReset=false,{keepOverrides=false,keepEditor=false}={}){
    importRevision++;
    previewed=undefined;importBusy=false;importUncertain=false;
    applyImport.hidden=true;applyImport.disabled=false;
    importRows.replaceChildren();reportImport();
    if(!keepOverrides)overrides.clear();
    if(!keepEditor){rowEditor.replaceChildren();rowPanel.hidden=true;}
    if(privateReset){
      rowPanel.open=false;
      importForm.reset();importFile.value="";accounts=[];resetColumns();renderAccounts();
    }
    syncMode();lockImport(false);
  }
  function invalidateImport(event){
    // The file's own change handler controls the asynchronous read revision.
    if(event.target===importFile&&event.type==="change")return;
    if(importBusy||importUncertain)return;
    if(["csv","mode","map_delimiter"].includes(event.target.name))resetColumns();
    if(["currency","map_statement"].includes(event.target.name))renderAccounts();
    const hadOverrides=overrides.size>0;
    clearImport();
    if(hadOverrides)reportImport("Параметры изменены. Индивидуальные счета строк сброшены; проверьте сопоставление заново.");
  }
  importForm.addEventListener("input",invalidateImport);
  importForm.addEventListener("change",invalidateImport);
  importFile.addEventListener("change",async event=>{
    const file=event.target.files[0];
    if(!file||importBusy||importUncertain)return;
    const fileToken=++fileRevision;
    const revision=importRevision;
    if(file.size>48*1024){importFile.value="";importSubmit.disabled=false;applyImport.disabled=false;reportImport("Файл CSV должен быть не больше 48 КиБ. Введённый текст сохранён.",true);return;}
    importSubmit.disabled=true;
    applyImport.disabled=true;
    reportImport("Читаем файл…");
    try{
      const csv=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
      if(revision!==importRevision||fileToken!==fileRevision||importBusy||importUncertain)return;
      clearImport();resetColumns();
      importForm.elements.csv.value=csv;
      reportImport(mapped()?"Файл прочитан. Прочитайте колонки и выполните сопоставление.":
        "Файл прочитан. Проверьте источник и валюту, затем выполните предпросмотр.");
    }catch{
      if(revision===importRevision&&fileToken===fileRevision){
        importFile.value="";
        reportImport("Не удалось прочитать файл как UTF-8. Введённый текст сохранён.",true);
      }
    }finally{
      if(revision===importRevision&&fileToken===fileRevision&&!importBusy&&!importUncertain){
        importSubmit.disabled=false;applyImport.disabled=false;
      }
    }
  });
  function importInput(){
    const f=Object.fromEntries(new FormData(importForm));
    const result={source:f.source,currency:f.currency,csv:f.csv};
    if(!mapped())return result;
    if(columnSnapshot?.csv!==f.csv||columnSnapshot?.delimiter!==f.map_delimiter)
      throw Error("Сначала прочитайте колонки выбранной выписки.");
    if(["map_id","map_date","map_label","map_amount"].some(name=>!f[name]))
      throw Error("Сопоставьте обязательные колонки.");
    return {...result,mapping:{delimiter:f.map_delimiter,date_format:f.map_date_format,
      id:Number(f.map_id),date:Number(f.map_date),label:Number(f.map_label),amount:Number(f.map_amount),
      currency_column:f.map_currency?Number(f.map_currency):null,statement_account:f.map_statement,
      income_account:f.map_income||null,expense_account:f.map_expense||null,
      row_accounts:Object.fromEntries(overrides)}};
  }
  function validImport(result,committed){
    if(result?.committed!==committed||!Array.isArray(result.operations)||
        !Number.isSafeInteger(result.count)||result.count<1||result.count>300||
        result.count!==result.operations.length||!Number.isSafeInteger(result.new_count)||
        !Number.isSafeInteger(result.existing_count)||result.new_count<0||result.existing_count<0||
        result.new_count+result.existing_count!==result.count||
        !/^[a-f0-9]{64}$/.test(result.preview_token??""))return false;
    return result.operations.every(item=>item&&["id","date","label","from","to","from_id","to_id"].every(key=>typeof item[key]==="string")&&
        (typeof item.amount==="string"||typeof item.amount==="number")&&["new","existing"].includes(item.status))&&
        result.operations.filter(item=>item.status==="new").length===result.new_count&&
        new Set(result.operations.map(item=>item.id)).size===result.count&&
        (!mapped()||(result.operations.every(item=>typeof item.source_id==="string"&&item.source_id.length>0)&&
          new Set(result.operations.map(item=>item.source_id)).size===result.count));
  }
  importForm.addEventListener("submit",async event=>{
    event.preventDefault();
    if(importBusy||importUncertain||importSubmit.disabled)return;
    clearImport(false,{keepOverrides:true});
    const revision=importRevision;
    importSubmit.disabled=true;
    reportImport("Проверяем операции без записи…");
    try{
      const fields=importInput();
      const result=await api("/import",{...fields,commit:false});
      if(revision!==importRevision)return;
      if(!validImport(result,false))throw Error("Предпросмотр не подтверждён. Получен неполный ответ сервера.");
      previewed={...fields,preview_token:result.preview_token};
      const accountTitle=(label,id)=>mapped()?label+" · "+id.slice(0,8):label;
      importRows.replaceChildren(...result.operations.map(o=>row([o.date,o.label,
        accountTitle(o.from,o.from_id),accountTitle(o.to,o.to_id),o.amount,
        o.status==="new"?"Новая":"Уже в журнале"])));
      if(mapped())renderRowEditor(result.operations);
      applyImport.hidden=false;
      reportImport("Новых операций: "+result.new_count+". Уже в журнале: "+result.existing_count+". Остатки ещё не изменены.");
    }catch(error){if(revision===importRevision)reportImport(error.message,true);}
    finally{if(revision===importRevision)importSubmit.disabled=false;}
  });
  applyImport.addEventListener("click",async()=>{
    if(!previewed||importBusy||applyImport.disabled)return;
    const revision=importRevision,snapshot=previewed;
    importBusy=true;lockImport(true);applyImport.disabled=true;
    reportImport("Подтверждаем импорт…");
    try{
      const result=await api("/import",{...snapshot,commit:true});
      if(revision!==importRevision)return;
      if(!validImport(result,true)||result.preview_token!==snapshot.preview_token)
        throw Error("Нет подтверждения импорта.");
      const wasUncertain=importUncertain;
      clearImport(false,{keepOverrides:true});
      const completedRevision=importRevision;
      const message="Добавлено: "+result.new_count+". Уже в журнале: "+result.existing_count+"."+
        (wasUncertain?" Повтор проверил тот же пакет.":"");
      reportImport(message);
      try{await refresh();}
      catch{if(completedRevision===importRevision)reportImport(message+" Обновите страницу для получения актуальных остатков.");}
    }catch(error){
      if(revision!==importRevision)return;
      if(importUncertain||!error.status||error.status>=500||[408,429].includes(error.status)){
        importUncertain=true;
        reportImport("Импорт не подтверждён. Запись могла сохраниться. Повторите подтверждение того же пакета; не меняйте источник. Перед перезагрузкой проверьте журнал.",true);
      }else{
        clearImport(false,{keepOverrides:true});
        reportImport(error.message+" Выполните предпросмотр заново.",true);
      }
    }finally{
      if(revision===importRevision){
        importBusy=false;lockImport(importUncertain);applyImport.disabled=false;
      }
    }
  });
  clearImport(true);
  return {reset:()=>clearImport(true),applyAccounts};
}
