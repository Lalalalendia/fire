import {node,field,button,form,fields,table,pages,today} from "./distributed-loan-controls.js";

const kinds={object:"Финансовый продукт / актив",person:"Человек",distributed_loan:"Распределённый кредит"};
const types={cash:"Деньги",loan:"Кредит",mortgage:"Ипотека",deposit:"Вклад",savings:"Накопительный счёт",
  credit_card:"Кредитная карта",installment:"Рассрочка",portfolio:"Портфель",margin:"Маржинальный долг",
  property:"Недвижимость",income:"Доход",expense:"Расход",other:"Другой объект"};
const root=()=>document.getElementById("cabinet-view-situations");
const base="/situations",path=id=>base+"/"+encodeURIComponent(id);
let session=null;
export function clearSituations(){
  session=null;
  const panel=root();panel?.replaceChildren();panel?.removeAttribute("aria-busy");
}
async function catalog(api,kind){
  const rows=[];let cursor=null;const seen=new Set();
  do{
    const query=new URLSearchParams({kind});
    if(cursor)query.set("after",cursor);
    const data=await api("/situation-catalog?"+query);
    rows.push(...data.rows);cursor=data.next_cursor;
    if(cursor&&seen.has(cursor))throw Error("Повтор курсора каталога.");
    if(cursor)seen.add(cursor);
  }while(cursor);
  return rows;
}
function sourceName(row){
  return row.label+(row.object_kind?" · "+(types[row.object_kind]??row.object_kind):"")+
    (row.source_archived?" · архив":"");
}
export async function showSituations(api,report,alive){
  clearSituations();
  const state={api,report,alive,list:[],catalog:{},snapshot:null,busy:false};
  session=state;
  state.active=()=>session===state&&alive();
  state.run=async action=>{
    if(!state.active()||state.busy)return;
    const panel=root();
    state.busy=true;panel.setAttribute("aria-busy","true");report();
    const controls=[...panel.querySelectorAll("button,input,select,textarea")].filter(el=>!el.disabled);
    try{
      const task=action();controls.forEach(el=>el.disabled=true);await task;
    }catch(error){if(state.active())report(error.message,true);}
    finally{
      if(state.active()){
        state.busy=false;panel.removeAttribute("aria-busy");
        controls.forEach(el=>{if(el.isConnected)el.disabled=false;});
      }
    }
  };
  state.load=async(id,on=null,revision=null)=>{
    const address=path(id)+(revision===null?"":"/revisions/"+revision)+(on?"?on="+encodeURIComponent(on):"");
    const result=await api(address);
    if(!state.active())return;
    state.snapshot=result;render(state);
  };
  state.reload=async()=>{
    const [list,...sources]=await Promise.all([pages(api,base,"situations"),
      ...Object.keys(kinds).map(kind=>catalog(api,kind))]);
    if(!state.active())return;
    state.list=list;state.catalog=Object.fromEntries(Object.keys(kinds).map((kind,i)=>[kind,sources[i]]));
    if(state.snapshot)await state.load(state.snapshot.id,state.snapshot.on);
    else render(state);
  };
  await state.reload();
}
function render(state){
  if(!state.active())return;
  const parent=root();parent.replaceChildren();
  if(state.snapshot)details(parent,state);else overview(parent,state);
}
function overview(parent,state){
  const header=node("div",undefined,"panel-heading");
  header.append(node("h2","Финансовые ситуации"),button("Обновить",()=>state.run(()=>state.reload())));
  parent.append(header,node("p","Соберите связанные продукты, активы и людей в одном финансовом проекте. Ситуация ссылается на ваши записи, а не создаёт их копии.","muted-copy"));
  for(const item of state.list){
    const panel=node("section",undefined,"panel parameters stack");
    panel.append(node("h3",item.label+(item.archived?" · архив":"")),
      node("p","Начало: "+item.starts_on+" · объектов и людей: "+item.member_count+" · версия "+item.revision));
    if(item.description)panel.append(node("p",item.description));
    panel.append(button("Открыть ситуацию",()=>state.run(()=>state.load(item.id))));parent.append(panel);
  }
  if(!state.list.length)parent.append(node("p","Ситуаций пока нет."));
  editor(parent,state,null);
}
function editor(parent,state,snapshot){
  const draftId=snapshot?.id??crypto.randomUUID();
  const el=form(parent,"situation-edit",snapshot?"Редактировать состав":"Новая ситуация",el=>state.run(async()=>{
    const v=fields(el);
    const members=[...rows.children].map(row=>({
      kind:row.querySelector('[data-member-kind]').value,
      id:row.querySelector('[data-member-id]').value,
      valid_from:row.querySelector('[data-member-from]').value,
      valid_until:row.querySelector('[data-member-until]').value||null
    }));
    if(members.some(row=>!row.id||row.valid_from<v.starts_on||
      (row.valid_until&&row.valid_until<=row.valid_from)))throw Error("Проверьте участников и периоды.");
    if(new Set(members.map(row=>row.kind+":"+row.id)).size!==members.length)
      throw Error("Один объект или человек указан несколько раз.");
    const definition={label:v.label.trim(),description:v.description.trim(),starts_on:v.starts_on,
      archived:Boolean(el.elements.archived?.checked),members};
    const id=draftId;
    try{
      if(snapshot)await state.api(path(id),{revision:snapshot.revision,definition});
      else await state.api(base,{id,definition});
      if(!state.active())return;
      await state.load(id,snapshot?.on??v.starts_on);
      if(state.active())state.report("Ситуация сохранена.");
    }catch(error){
      if(state.active()&&error.status===409)throw Error("Ситуация уже изменена или создана. Обновите список перед сохранением.");
      throw error;
    }
  }));
  field(el,"label","Название",{value:snapshot?.label??""}).maxLength=120;
  const description=node("label","Описание"),text=node("textarea");
  text.name="description";text.maxLength=2000;text.rows=3;text.value=snapshot?.description??"";
  description.append(text);el.append(description);
  const start=field(el,"starts_on","Начало ситуации",{type:"date",value:snapshot?.starts_on??today()});
  if(snapshot){
    const label=node("label","Архивировать ситуацию","inline-field"),check=node("input");
    check.name="archived";check.type="checkbox";check.checked=snapshot.archived;
    label.prepend(check);el.append(label);
  }
  el.append(node("h4","Состав ситуации"),
    node("p","Добавляйте существующие записи. Люди из справочника не обязаны иметь аккаунт FIRE. Дата исключения — первый день, когда запись уже не входит в ситуацию.","muted-copy"));
  const rows=node("div",undefined,"stack");rows.id="situation-member-rows";el.append(rows);
  const add=({kind="object",id="",valid_from=start.value,valid_until=null}={})=>{
    if(rows.children.length>=128){state.report("Не более 128 записей в одной ситуации.",true);return;}
    const row=node("div",undefined,"event-editor stack");
    const grid=node("div",undefined,"grid");row.append(grid);
    const kindField=field(grid,"","Тип записи",{options:Object.entries(kinds),value:kind});
    kindField.dataset.memberKind="";kindField.removeAttribute("name");
    const target=field(grid,"","Запись из вашего справочника",{options:[["","Выберите запись"]]});
    target.dataset.memberId="";target.removeAttribute("name");
    function options(selected=""){
      target.replaceChildren(new Option("Выберите запись",""));
      for(const source of state.catalog[kindField.value]??[])
        target.append(new Option(sourceName(source),source.id));
      target.value=selected;
    }
    options(id);
    kindField.addEventListener("change",()=>options());
    const from=field(grid,"","Включено с",{type:"date",value:valid_from});
    from.dataset.memberFrom="";from.removeAttribute("name");
    const until=field(grid,"","Исключено с (необязательно)",{type:"date",value:valid_until??"",required:false});
    until.dataset.memberUntil="";until.removeAttribute("name");
    row.append(button("Убрать из состава",()=>row.remove()));rows.append(row);
  };
  for(const member of snapshot?.members??[])add(member);
  el.append(button("+ Добавить продукт или человека",()=>add()));
  const shortcuts=node("div",undefined,"panel-heading");
  for(const [text,href] of [["Создать финансовый объект","#objects"],["Добавить человека","#settings"],["Создать распределённый кредит","#distributed"]]){
    const link=node("a",text);link.href=href;shortcuts.append(link);
  }
  el.append(node("p","Создавайте недостающие записи в соответствующих разделах. Сохраните ситуацию перед переходом.","muted-copy"),shortcuts,
    button(snapshot?"Сохранить новую версию":"Создать ситуацию",null,"submit"));
}
function memberRows(parent,snapshot){
  const active=snapshot.members.filter(member=>member.active_on_date);
  parent.append(node("p","Состав на "+snapshot.on+": "+active.length+" из "+snapshot.members.length));
  if(!snapshot.members.length){parent.append(node("p","Состав пока пуст."));return;}
  table(parent,["Запись","Тип","Включено с","Исключено с","На дату"],snapshot.members.map(row=>{
    let title=sourceName(row);
    if(row.kind==="object"){
      const link=node("a",title);link.href="/cabinet/objects/"+encodeURIComponent(row.id);title=link;
    }
    return [title,kinds[row.kind],row.valid_from,row.valid_until??"—",row.active_on_date?"В составе":"Вне состава"];
  }));
  parent.append(node("p","Состав не является сводкой капитала. Связанные банковские кредиты, распределённые кредиты и маржинальные продукты могут описывать одни и те же обязательства. Суммы здесь не складываются.","muted-copy"));
}
function details(parent,state){
  const snapshot=state.snapshot,readonly=snapshot.revision!==snapshot.current_revision;
  const heading=node("div",undefined,"panel-heading");
  heading.append(node("h2",snapshot.label),button("К списку",()=>state.run(async()=>{state.snapshot=null;await state.reload();})));
  parent.append(heading,node("p","Версия "+snapshot.revision+(readonly?" · историческая":" · текущая")+
    " · начало "+snapshot.starts_on+(snapshot.archived?" · архив":"")));
  if(snapshot.description)parent.append(node("p",snapshot.description));
  const selectDate=form(parent,"situation-date","Состав на выбранную дату",el=>state.run(async()=>{
    await state.load(snapshot.id,fields(el).on,snapshot.revision);
  }));
  field(selectDate,"on","Дата",{type:"date",value:snapshot.on});
  selectDate.append(button("Показать состав",null,"submit"),button("Обновить текущую версию",()=>state.run(()=>state.reload())));
  const membership=node("section",undefined,"panel parameters stack");membership.id="situation-members";
  membership.append(node("h3","Продукты и участники"));memberRows(membership,snapshot);parent.append(membership);
  if(!readonly)editor(parent,state,snapshot);
  else parent.append(node("p","Историческая версия состава доступна только для чтения. Названия и статусы исходных записей показываются актуальные, не на дату прошлой версии."));
  const history=node("section",undefined,"panel parameters stack"),output=node("div",undefined,"stack");
  history.append(node("h3","История версий состава"),button("Показать версии",()=>state.run(async()=>{
    const versions=await pages(state.api,path(snapshot.id)+"/revisions","revisions");
    if(!state.active()||!output.isConnected)return;
    output.replaceChildren();
    table(output,["Версия","Название","Начало",""],versions.map(row=>[
      String(row.revision),row.label,row.starts_on,button("Просмотреть версию "+row.revision,
        ()=>state.run(()=>state.load(snapshot.id,snapshot.on,row.revision)))
    ]));
  })),output);parent.append(history);
}
