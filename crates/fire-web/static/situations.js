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
const relations={collateral:"Обеспечивает залогом",finances:"Финансирует",allocates_to:"Распределён между участниками: доля",
  repays:"Направляет средства на погашение",transfer:"Перевод средств",refinances:"Рефинансирует"};
const key=(kind,id)=>kind+":"+id;
function linkEditor(parent,members,initial,defaultStart,report){
  parent.append(node("h4","Экономические связи"),
    node("p","Укажите направление и период связи. Даты должны входить в периоды обеих записей. Связь описывает экономическую схему, но не регистрирует платёж и не изменяет остатки.","muted-copy"));
  const rows=node("div",undefined,"stack");rows.id="situation-link-rows";parent.append(rows);
  const choices=()=>members().filter(row=>row.id);
  function refresh(){
    const available=choices();
    for(const select of rows.querySelectorAll("[data-link-endpoint]")){
      const value=select.value;
      select.replaceChildren(new Option("Выберите запись",""));
      for(const row of available)
        select.append(new Option(row.name+" · "+kinds[row.kind],key(row.kind,row.id)));
      if(value&&!available.some(row=>key(row.kind,row.id)===value))
        select.append(new Option("Запись исключена из состава",value));
      select.value=value;
      select.setCustomValidity(value&&!available.some(row=>key(row.kind,row.id)===value)?
        "Выберите запись, присутствующую в составе.":"");
    }
  }
  function add(link={}){
    if(rows.children.length>=256){report("Не более 256 связей.",true);return;}
    const row=node("div",undefined,"event-editor stack");row.dataset.linkId=link.id??crypto.randomUUID();
    const grid=node("div",undefined,"grid");row.append(grid);
    const relation=field(grid,"","Тип связи",{options:Object.entries(relations),value:link.kind??"finances"});
    relation.dataset.linkKind="";relation.removeAttribute("name");
    function endpoint(role,value){
      const select=field(grid,"",role==="from"?"Откуда / источник":"Куда / получатель",
        {options:[["","Выберите запись"],...choices().map(row=>[key(row.kind,row.id),row.name+" · "+kinds[row.kind]])],value});
      select.dataset.linkEndpoint=role;select.removeAttribute("name");
      if(value&&!select.value){select.append(new Option("Запись исключена из состава",value));select.value=value;}
      select.addEventListener("change",()=>{refresh();});return select;
    }
    const from=endpoint("from",link.from_kind?key(link.from_kind,link.from_id):"");
    const to=endpoint("to",link.to_kind?key(link.to_kind,link.to_id):"");
    const start=field(grid,"","Действует с",{type:"date",value:link.valid_from??defaultStart()});
    start.dataset.linkFrom="";start.removeAttribute("name");
    const end=field(grid,"","Действует до (не включая дату)",{type:"date",value:link.valid_until??"",required:false});
    end.dataset.linkUntil="";end.removeAttribute("name");
    const note=field(row,"","Комментарий",{value:link.note??"",required:false});
    note.dataset.linkNote="";note.removeAttribute("name");note.maxLength=500;
    if(!link.id){
      const align=()=>{
        const a=choices().find(row=>key(row.kind,row.id)===from.value);
        const b=choices().find(row=>key(row.kind,row.id)===to.value);
        if(!a||!b)return;
        const minimum=[a.valid_from,b.valid_from].sort().at(-1);
        const maximum=[a.valid_until,b.valid_until].filter(Boolean).sort()[0];
        if(!start.value||start.value<minimum)start.value=minimum;
        if(maximum&&(!end.value||end.value>maximum))end.value=maximum;
      };
      from.addEventListener("change",align);to.addEventListener("change",align);
    }
    row.append(button("Убрать связь",()=>row.remove()));rows.append(row);refresh();
  }
  for(const link of initial)add(link);
  parent.append(button("+ Добавить экономическую связь",()=>add()));
  return {refresh,read:()=>[...rows.children].map(row=>{
    const [from_kind,from_id]=row.querySelector('[data-link-endpoint="from"]').value.split(":");
    const [to_kind,to_id]=row.querySelector('[data-link-endpoint="to"]').value.split(":");
    return {id:row.dataset.linkId,kind:row.querySelector("[data-link-kind]").value,
      from_kind,from_id,to_kind,to_id,valid_from:row.querySelector("[data-link-from]").value,
      valid_until:row.querySelector("[data-link-until]").value||null,note:row.querySelector("[data-link-note]").value};
  })};
}
function linkRows(parent,snapshot){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-links";
  const names=new Map(snapshot.members.map(row=>[key(row.kind,row.id),sourceName(row)]));
  const links=snapshot.links??[];
  panel.append(node("h3","Экономические связи"),
    node("p","Действуют на "+snapshot.on+": "+links.filter(row=>row.active_on_date).length+" из "+links.length));
  if(!links.length)panel.append(node("p","Связи пока не заданы."));
  else table(panel,["Источник","Связь","Получатель","Период","На дату","Комментарий"],links.map(row=>[
    names.get(key(row.from_kind,row.from_id)),relations[row.kind],names.get(key(row.to_kind,row.to_id)),
    row.valid_from+" — "+(row.valid_until??"без окончания"),row.active_on_date?"Действует":"Не действует",row.note
  ]));
  panel.append(node("p","Это схема отношений, не список фактических денежных операций.","muted-copy"));parent.append(panel);
}

function editor(parent,state,snapshot){
  const draftId=snapshot?.id??crypto.randomUUID();
  const el=form(parent,"situation-edit",snapshot?"Редактировать состав":"Новая ситуация",el=>state.run(async()=>{
    const v=fields(el);
    const members=readMembers().map(({name,...row})=>row);
    if(members.some(row=>!row.id||row.valid_from<v.starts_on||
      (row.valid_until&&row.valid_until<=row.valid_from)))throw Error("Проверьте участников и периоды.");
    if(new Set(members.map(row=>row.kind+":"+row.id)).size!==members.length)
      throw Error("Один объект или человек указан несколько раз.");
    const definition={label:v.label.trim(),description:v.description.trim(),starts_on:v.starts_on,
      archived:Boolean(el.elements.archived?.checked),members,links:linkFields.read()};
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
  const readMembers=()=>[...rows.children].map(row=>{
    const target=row.querySelector("[data-member-id]");
    return {kind:row.querySelector("[data-member-kind]").value,id:target.value,
      name:target.selectedOptions[0]?.textContent??"",
      valid_from:row.querySelector("[data-member-from]").value,
      valid_until:row.querySelector("[data-member-until]").value||null};
  });
  let refreshLinks=()=>{};
  rows.addEventListener("change",()=>refreshLinks());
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
    row.append(button("Убрать из состава",()=>{row.remove();refreshLinks();}));rows.append(row);refreshLinks();
  };
  for(const member of snapshot?.members??[])add(member);
  el.append(button("+ Добавить продукт или человека",()=>add()));
  const linkFields=linkEditor(el,readMembers,snapshot?.links??[],()=>start.value,state.report);
  refreshLinks=linkFields.refresh;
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
  linkRows(parent,snapshot);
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
