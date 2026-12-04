import {formatMoney} from "./object-cards.js";
import {clearErrorOnEdit,correctionContext,movementFeedback} from "./movement-correction.js";

const $=id=>document.getElementById(id);
const panel=$("calendar-actual"), period=$("calendar-actual-period");
const editor=$("calendar-actual-editor"), add=$("calendar-actual-add");
const cancel=$("calendar-actual-cancel"), rows=$("calendar-actual-rows");
const table=$("calendar-actual-table"), message=$("calendar-actual-status");
const person=$("object-calendar-form").elements.person_id;
const submit=editor.querySelector('button[type="submit"]');
clearErrorOnEdit(editor);
let session=0, request=0;

function element(tag,value) {
  const node=document.createElement(tag);
  if(value!==undefined)node.textContent=value;
  return node;
}

export function clearCalendarActivity() {
  session++;
  panel.ontoggle=null;
  period.onsubmit=null;
  editor.onsubmit=null;
  person.onchange=null;
  add.onclick=null;
  cancel.onclick=null;
  panel.open=false;
  editor.hidden=true;
  editor.reset();
  correctionContext(editor,null);movementFeedback(editor);
  editor.elements.object_id.replaceChildren();
  editor.elements.account_id.replaceChildren();
  period.reset();
  table.hidden=true;
  rows.replaceChildren();
  message.textContent="";
}

export function setupCalendarActivity(people,api,report,refreshBalances) {
  const scope=++session;
  const current=()=>scope===session;
  const today=new Date().toISOString().slice(0,10);
  const names=new Map(people.map(person=>[person.id,person.label]));
  period.elements.from.value=today.slice(0,7)+"-01";
  period.elements.through.value=today;
  period.elements.from.max=today;
  period.elements.through.max=today;
  editor.elements.date.max=today;
  let editing=null, pending=null;

  function closeEditor() {
    editor.hidden=true;
    editing=null;
    pending=null;
    correctionContext(editor,null);movementFeedback(editor);
  }
  const uncertainText="Запись не подтверждена. Она могла сохраниться. Повторите с теми же данными: идентификатор операции не изменится.";
  cancel.onclick=()=>{
    if(pending?.uncertain){movementFeedback(editor,uncertainText,true);return;}
    closeEditor();
  };

  async function load() {
    const seq=++request;
    const query=new URLSearchParams(new FormData(period));
    if(person.value)query.set("person_id",person.value);
    const data=await api("/calendar/actual?"+query);
    if(!current()||seq!==request)return;
    rows.replaceChildren(...data.rows.map(operation=>{
      const row=element("tr"), action=element("td");
      const label=element("td",operation.label);
      if(operation.object_id){
        const link=element("a",operation.object_label);
        link.href="/cabinet/objects/"+encodeURIComponent(operation.object_id);
        label.append(element("br"),link);
      }else if(operation.transfer){
        label.append(element("br"),element("small","Движение между денежными счетами"));
      }
      if(operation.editable){
        const edit=element("button","Исправить");
        edit.className="secondary";
        edit.type="button";
        edit.onclick=()=>openEditor(operation);
        action.append(edit);
      }else if(operation.object_id){
        action.append(element("small","Связанная или архивная запись"));
      }else{
        action.append(element("small","Управляется в журнале или исходном объекте"));
      }
      const account=[operation.account_label,names.get(operation.person_id)].filter(Boolean).join(" · ");
      row.append(element("td",operation.date),label,element("td",account),
        element("td",formatMoney(operation)),action);
      return row;
    }));
    table.hidden=data.rows.length===0;
    message.textContent=data.truncated?"Показаны последние 200 движений. Сократите период, чтобы увидеть остальные."
      :data.rows.length===0?"Фактических операций за этот период нет.":"";
  }
  function loadAndReport() {
    load().catch(error=>{if(current())report(error.message,true);});
  }
  period.onsubmit=event=>{event.preventDefault();loadAndReport();};
  person.onchange=()=>{if(panel.open){if(!pending?.uncertain)closeEditor();loadAndReport();}};
  panel.ontoggle=()=>{if(panel.open)loadAndReport();};

  async function openEditor(operation=null,direction=null) {
    if(submit.disabled||add.disabled)return;
    if(pending?.uncertain||(direction&&!editor.hidden)){
      report("Завершите открытую запись или проверьте её подтверждение.",true);
      editor.elements.amount.focus();return;
    }
    add.disabled=true;
    try{
      const [objects,accounts]=await Promise.all([api("/calendar/actual/objects"),api("/accounts")]);
      if(!current()||(direction&&editor.closest(".cabinet-view").hidden))return;
      const active=new Set(people.filter(person=>!person.archived).map(person=>person.id));
      const available=accounts.filter(account=>account.kind==="cash"&&active.has(account.person_id)
        &&(!person.value||account.person_id===person.value||operation));
      if(!objects.length)throw Error("Создайте объект доходов, расходов или недвижимости в разделе «Объекты».");
      if(!available.length)throw Error("Для записи добавьте денежный счёт выбранного человека.");
      editor.reset();
      report();movementFeedback(editor);
      correctionContext(editor,operation,operation?.account_label??"");
      editing=operation;
      pending=null;
      const fields=editor.elements;
      fields.object_id.replaceChildren(...objects.map(object=>new Option(object.label,object.id)));
      fields.account_id.replaceChildren(...available.map(account=>new Option(
        [account.label,account.currency,names.get(account.person_id)].filter(Boolean).join(" · "),account.id)));
      fields.object_id.disabled=Boolean(operation);
      fields.date.value=operation?.date??(direction?today:period.elements.through.value);
      if(direction){
        fields.direction.value=direction;
        const preferred=objects.find(object=>object.kind===(direction==="in"?"income":"expense"));
        if(preferred)fields.object_id.value=preferred.id;
      }
      if(operation){
        fields.object_id.value=operation.object_id;
        fields.account_id.value=operation.account_id;
        fields.direction.value=operation.amount.startsWith("-")?"out":"in";
        fields.amount.value=operation.amount.replace(/^-/,"");
        fields.label.value=operation.label;
      }
      submit.textContent=operation?"Сохранить исправление":"Записать операцию";
      editor.hidden=false;
      fields.amount.focus();
    }catch(error){if(current())report(error.message,true);}
    finally{add.disabled=false;}
  }
  add.onclick=()=>openEditor();
  editor.onsubmit=async event=>{
    event.preventDefault();
    if(submit.disabled)return;
    report();movementFeedback(editor);
    const fields=Object.fromEntries(new FormData(editor));
    const amount=fields.amount.trim().replace(/\s/g,"").replace(",",".");
    if(!/^\d+(\.\d{1,2})?$/.test(amount)||!/[1-9]/.test(amount)){
      movementFeedback(editor,"Укажите положительную сумму до двух знаков.",true);
      return;
    }
    const target=editing;
    const path="/objects/"+encodeURIComponent(target?.object_id??fields.object_id)+"/movements";
    const body={account_id:fields.account_id,date:fields.date,label:fields.label,
      amount:fields.direction==="out"?"-"+amount:amount};
    submit.disabled=true;
    cancel.disabled=true;
    try{
      if(target){
        await api(path+"/"+target.id+"/corrections",{revision:target.revision,...body});
      }else{
        const key=JSON.stringify([path,body]);
        if(pending?.uncertain&&pending.key!==key){
          movementFeedback(editor,uncertainText+" Не меняйте поля до подтверждения.",true);return;
        }
        if(pending?.key!==key)pending={id:crypto.randomUUID(),key};
        const receipt=await api(path,{...body,id:pending.id,kind:"actual"});
        if(!Array.isArray(receipt?.ids)||receipt.ids.length!==1||receipt.ids[0]!==pending.id)
          throw Error("Нет подтверждения записи.");
      }
      if(!current())return;
      closeEditor();
      if(fields.date<period.elements.from.value||fields.date>period.elements.through.value){
        period.elements.from.value=fields.date;
        period.elements.through.value=fields.date;
      }
      const success=target?"Исправление сохранено.":"Операция записана.";
      try{await Promise.all([load(),refreshBalances()]);if(current())report(success);}
      catch{if(current())report(success+" Обновите страницу, чтобы увидеть актуальный результат.");}
    }catch(error){
      if(current()){
        if(!target&&pending&&(pending.uncertain||!error.status||error.status>=500||[408,429].includes(error.status))){
          pending.uncertain=true;movementFeedback(editor,uncertainText,true);
        }else movementFeedback(editor,error.message,true);
      }
    }
    finally{submit.disabled=false;cancel.disabled=false;}
  };
  if(panel.open)loadAndReport();
  return async direction=>{
    if(!current()||!["in","out"].includes(direction))return;
    panel.open=true;
    await openEditor(null,direction);
  };
}
