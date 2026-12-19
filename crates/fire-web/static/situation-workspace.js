// Situation-first workspace. Canonical products are never copied.
import {node,field,button,form,fields,decimal,cents} from "./distributed-loan-controls.js";
import {formatMoney} from "./object-cards.js";

export const uuid=value=>/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value??"");
function situationParams(snapshot,section){
  const params=new URLSearchParams({situation:snapshot.id});
  if(section)params.set("section",section);
  if(snapshot.on)params.set("situation-on",snapshot.on);
  if(snapshot.revision!==snapshot.current_revision)params.set("situation-revision",snapshot.revision);
  return params;
}
export function situationLocation(snapshot=null,section=null){
  const url=new URL(location.href), next=snapshot?situationParams(snapshot,section):new URLSearchParams();
  for(const key of ["situation","section","situation-on","situation-revision"]){
    if(next.has(key))url.searchParams.set(key,next.get(key));else url.searchParams.delete(key);
  }
  if(url.href!==location.href)history.replaceState(history.state,"",url);
}
export function situationBackHref(fallbackSection){
  const route=readSituationLocation();
  if(!uuid(route.id))return null;
  const snapshot={id:route.id,on:route.on,revision:route.revision,current_revision:null};
  return "/cabinet?"+situationParams(snapshot,route.section??fallbackSection)+"#situations";
}
export function readSituationLocation(){
  const query=new URLSearchParams(location.search),id=query.get("situation");
  const section=query.get("section"),on=query.get("situation-on"),revision=Number(query.get("situation-revision"));
  return {id,section,on:/^\d{4}-\d{2}-\d{2}$/.test(on??"")?on:null,
    revision:Number.isSafeInteger(revision)&&revision>0?revision:null};
}
const names={loan:"Кредит",mortgage:"Ипотека",secured_loan:"Кредит под залог недвижимости",property:"Недвижимость",
  cash:"Денежный счёт",deposit:"Вклад",savings:"Накопительный счёт",credit_card:"Кредитная карта",
  installment:"Рассрочка",portfolio:"Портфель",margin:"Маржинальный долг",income:"Доход",expense:"Расход",other:"Прочее"};
const bankKinds=new Set(["loan","mortgage"]);
const currencies=["RUB","BYN","KZT","USD","EUR"];
const bases=[["actual_by_calendar_year","365/366 по году"],["actual_365_fixed","365 дней"]];
export function productName(row){
  return row.object_kind==="mortgage"&&row.mortgage_purpose==="collateral"?names.secured_loan:
    row.object_kind==="mortgage"&&row.mortgage_purpose==="purchase"?"Ипотека на покупку":names[row.object_kind];
}
const label=row=>row.label+(productName(row)?" · "+productName(row):"");
export function objectHref(snapshot,row,section){
  const hash=bankKinds.has(row.object_kind)?"#product-terms":row.object_kind==="property"?"#product-property":"";
  return "/cabinet/objects/"+encodeURIComponent(row.id)+"?"+situationParams(snapshot,section)+hash;
}
function loanHref(snapshot,id,section){
  const params=situationParams(snapshot,section);
  params.set("distribution",id);
  return "/cabinet?"+params+"#distributed";
}
const available=(state,kind)=>state.catalog[kind].filter(row=>!row.source_archived);
const startDate=snapshot=>snapshot.on<snapshot.starts_on?snapshot.starts_on:snapshot.on;
const isMember=(snapshot,kind,id)=>snapshot.members.some(row=>row.kind===kind&&row.id===id);
const options=rows=>[["","Выберите"],...rows.map(row=>[row.id,label(row)])];
const sectionIcon=(kind)=>{
  const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg"),use=document.createElementNS(ns,"use");
  svg.setAttribute("class","object-icon");svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
  use.setAttribute("href","#object-icon-"+kind);svg.append(use);return svg;
};
function dateField(parent,name,title,snapshot){
  const date=field(parent,name,title,{type:"date",value:startDate(snapshot)});date.min=snapshot.starts_on;return date;
}
function action(state,snapshot,input,message){
  return state.run(async()=>{
    await state.api("/situations/"+snapshot.id+"/workspace",{revision:snapshot.revision,action:input});
    await state.reload();if(state.active())state.report(message);
  });
}
function memberList(parent,snapshot,kind,section,predicate=()=>true){
  const rows=snapshot.members.filter(row=>row.kind===kind&&predicate(row));
  if(!rows.length)parent.append(node("p","Пока нет записей в этом разделе.","muted-copy"));
  for(const row of rows){
    const card=node("section",undefined,"panel parameters stack");
    card.append(node("strong",label(row)),node("small",(!row.active_on_date?"Вне состава на выбранную дату · ":"")+
      (row.source_archived?"Архив · ":"")+"Включено с "+row.valid_from));
    if(kind!=="person"){
      const a=node("a",kind==="distributed_loan"?"Платежи и взаиморасчёты":"Открыть карточку");
      a.href=kind==="distributed_loan"?loanHref(snapshot,row.id,section):objectHref(snapshot,row,section);
      card.append(a);
    }
    parent.append(card);
  }
}
function attachForm(parent,state,snapshot,kind,filter=()=>true){
  const rows=available(state,kind).filter(row=>filter(row)&&!isMember(snapshot,kind,row.id));
  if(!rows.length)return;
  const title={people:"Добавить человека из справочника",loans:"Добавить существующий кредит",
    property:"Добавить существующую недвижимость",distribution:"Добавить существующее распределение",
    other:"Добавить существующий продукт"}[parent.dataset.section];
  const el=form(parent,"situation-attach-"+parent.dataset.section,title,el=>{
    const v=fields(el);
    action(state,snapshot,{type:"attach",kind,id:v.id,valid_from:v.valid_from},"Запись и связанные участники добавлены.");
  });
  field(el,"id",kind==="person"?"Человек":kind==="distributed_loan"?"Распределение":"Что добавить",{options:options(rows)});
  const dates=node("details");dates.append(node("summary","Изменить дату включения"));
  const date=dateField(dates,"valid_from","Включить с",snapshot);
  date.addEventListener("invalid",()=>{dates.open=true;});
  el.append(dates,button("Добавить в ситуацию",null,"submit"));
}
function peoplePanel(parent,state,snapshot,readonly){
  memberList(parent,snapshot,"person","people");
  if(readonly)return;
  const el=form(parent,"situation-new-person","Новый человек",el=>{
    const v=fields(el);action(state,snapshot,{type:"person",label:v.label,valid_from:v.valid_from},"Участник добавлен.");
  });
  field(el,"label","Имя").maxLength=120;
  dateField(el,"valid_from","Включить с",snapshot);el.append(button("Добавить человека",null,"submit"));
  attachForm(parent,state,snapshot,"person");
}
function enable(container,active){
  container.hidden=!active;for(const input of container.querySelectorAll("input,select"))input.disabled=!active;
}
function followingMonth(value){
  if(!value)return "";
  const d=new Date(value+"T00:00:00Z"),day=d.getUTCDate();
  d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+1);
  const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
  d.setUTCDate(Math.min(day,last));return d.toISOString().slice(0,10);
}
function productPanel(parent,state,snapshot,readonly,section,kinds,filter){
  memberList(parent,snapshot,"object",section,filter);
  if(readonly)return;
  const people=available(state,"person"),self=people.find(row=>row.is_self);
  const title=section==="loans"?"Новый банковский кредит":section==="property"?"Новая недвижимость":"Новый продукт";
  const el=form(parent,"situation-new-"+section,title,el=>{
    try{
    const v=fields(el),mortgage=v.kind==="mortgage"||v.kind==="secured_loan";
    const kind=mortgage?"mortgage":v.kind,bank=bankKinds.has(kind);
    let settings=null;
    if(bank){
      const months=Number(v.term)*(v.term_unit==="years"?12:1);
      if(!Number.isSafeInteger(months)||months<1||months>600)throw Error("Проверьте срок кредита (до 600 месяцев).");
      settings={type:"dated_loan",loan_origin:v.loan_origin,balance_on:v.issued_on,terms:{
        principal:{amount:decimal(v.principal),currency:v.currency},annual_percent:decimal(v.annual_percent,8),
        issued_on:v.issued_on,first_payment:v.first_payment,months,kind:v.loan_kind,day_count:v.day_count
      }};
    }
    action(state,snapshot,{type:"product",id:crypto.randomUUID(),kind,label:v.label,person_id:v.person_id,
      valid_from:v.valid_from,mortgage_purpose:mortgage?(v.kind==="secured_loan"?"collateral":"purchase"):null,
      settings,property_id:mortgage&&v.property_mode==="existing"?v.property_id:null,
      new_property:mortgage&&v.property_mode==="new"?{id:crypto.randomUUID(),label:v.property_label}:null,
      funding_bank_id:v.kind==="mortgage"&&v.property_mode!=="none"?v.funding_bank_id||null:null
    },"Продукт и его связи сохранены. Откройте карточку для дополнительных условий.");
    }catch(error){state.report(error.message,true);}
  });
  // The chosen owner is the legal party, cash-flow owner and 100% economic owner
  // on a newly created object. Existing shared assets are not reassigned.
  const grid=node("div",undefined,"grid");el.append(grid);
  const kind=field(grid,"kind","Вид продукта",{options:kinds.map(k=>[k,names[k]]),value:kinds[0]});
  field(grid,"label","Название").maxLength=120;
  field(grid,"person_id","На кого оформлен",{options:options(people),value:self?.id??""});
  dateField(grid,"valid_from","Включить с",snapshot);
  const contract=node("div",undefined,"grid");el.append(contract);
  field(contract,"principal","Исходная сумма / остаток");
  field(contract,"currency","Валюта",{options:currencies.map(c=>[c,c]),value:"RUB"});
  field(contract,"annual_percent","Ставка, % годовых");
  const issued=field(contract,"issued_on","Дата исходного остатка",{type:"date",value:startDate(snapshot)});
  const first=field(contract,"first_payment","Первый платёж",{type:"date",value:followingMonth(issued.value)});
  issued.addEventListener("change",()=>{first.value=followingMonth(issued.value);});
  field(contract,"term","Срок",{value:"20"});
  field(contract,"term_unit","Единица",{options:[["years","Лет"],["months","Месяцев"]],value:"years"});
  field(contract,"loan_kind","Тип платежа",{options:[["annuity","Аннуитетный"],["equal_principal","Дифференцированный"]],value:"annuity"});
  field(contract,"day_count","Начисление процентов",{options:bases,value:bases[0][0]});
  field(contract,"loan_origin","Начало учёта",{options:[["original","С выдачи"],["statement","С остатка по выписке"]],value:"original"});
  contract.append(node("p","Платёж и график рассчитываются автоматически. Создание договора не проводит банковские платежи.","muted-copy span"));
  const home=node("div",undefined,"grid");el.append(home);
  const mode=field(home,"property_mode","Недвижимость",{options:[["existing","Выбрать существующую"],["new","Создать новую"],["none","Пока без связи"]],value:"none"});
  const existing=field(home,"property_id","Объект",{options:options(available(state,"object").filter(row=>row.object_kind==="property"))});
  const newLabel=field(home,"property_label","Название недвижимости");newLabel.maxLength=120;
  const source=field(home,"funding_bank_id","Источник первоначального взноса (если есть)",{options:[["","Не указан"],...available(state,"object").filter(row=>bankKinds.has(row.object_kind)).map(row=>[row.id,label(row)])],required:false});
  function sync(){
    const bank=bankKinds.has(kind.value)||kind.value==="secured_loan",mortgage=["mortgage","secured_loan"].includes(kind.value);
    enable(contract,bank);enable(home,mortgage);
    mode.parentElement.firstChild.textContent=kind.value==="secured_loan"?"Что в залоге?":"Какую недвижимость покупаете?";
    existing.parentElement.firstChild.textContent=kind.value==="secured_loan"?"Недвижимость в залоге":"Недвижимость для покупки";
    existing.parentElement.hidden=existing.disabled=!mortgage||mode.value!=="existing";
    newLabel.parentElement.hidden=newLabel.disabled=!mortgage||mode.value!=="new";
    source.parentElement.hidden=source.disabled=kind.value!=="mortgage"||mode.value==="none";
  }
  kind.addEventListener("change",()=>{mode.value=kind.value==="mortgage"?"new":kind.value==="secured_loan"?"existing":"none";sync();});
  mode.addEventListener("change",sync);sync();
  el.append(button("Создать и добавить",null,"submit"));
  attachForm(parent,state,snapshot,"object",filter);
}
function formattedCents(value,currency){
  const sign=value<0n?"-":"",abs=value<0n?-value:value;
  return formatMoney({amount:sign+String(abs/100n)+"."+String(abs%100n).padStart(2,"0"),currency});
}
function distributionPanel(parent,state,snapshot,readonly){
  memberList(parent,snapshot,"distributed_loan","distribution");
  if(readonly)return;
  const banks=available(state,"object").filter(row=>bankKinds.has(row.object_kind)&&!row.distributed_bank_used);
  if(!banks.length)parent.append(node("p","Сначала создайте банковский кредит в плитке «Кредиты». Уже распределённый кредит можно подключить ниже.","muted-copy"));
  else{
    const el=form(parent,"situation-distribute","Распределить полученные деньги",el=>{
      const v=fields(el);
      if(!contract||contract.id!==v.bank_object_id){state.report("Дождитесь загрузки условий кредита.",true);return;}
      try{
        const shares=[...rows.children].map(row=>({person_id:row.querySelector("select").value,amount:decimal(row.querySelector("input").value)}));
        const total=shares.reduce((sum,row)=>sum+cents(row.amount),0n);
        if(!shares.length||shares.some(row=>!row.person_id||cents(row.amount)<=0n)||new Set(shares.map(row=>row.person_id)).size!==shares.length||total>cents(contract.terms.principal.amount))
          throw Error("Проверьте получателей и суммы. Нераспределённый остаток остаётся заёмщику.");
        action(state,snapshot,{type:"distribute",id:crypto.randomUUID(),bank_object_id:contract.id,bank_revision:contract.revision,label:v.label,shares},"Распределённый кредит создан и включён в ситуацию.");
      }catch(error){state.report(error.message,true);}
    });
    const bank=field(el,"bank_object_id","Исходный банковский кредит",{options:options(banks)});
    const name=field(el,"label","Название распределения");name.maxLength=120;
    const terms=node("div",undefined,"panel parameters stack"),rows=node("div",undefined,"stack"),rest=node("p");
    terms.id="situation-distribution-terms";rows.id="situation-distribution-shares";rest.id="situation-distribution-rest";
    el.append(terms,node("h4","Кому и сколько передано"),rows,rest);
    let contract=null,sequence=0;
    const add=button("+ Добавить получателя",()=>addRow()),save=button("Распределить и сохранить",null,"submit");
    function refresh(){
      if(!contract){rest.textContent="";save.disabled=true;return;}
      try{
        const total=[...rows.querySelectorAll("input")].reduce((sum,input)=>sum+(input.value.trim()?cents(input.value):0n),0n);
        const remaining=cents(contract.terms.principal.amount)-total;
        rest.textContent=remaining<0n?"Превышение суммы: "+formattedCents(-remaining,contract.terms.principal.currency):
          "Остаётся заёмщику: "+formattedCents(remaining,contract.terms.principal.currency);
        save.disabled=remaining<0n||!rows.children.length||total===0n;
      }catch{rest.textContent="Проверьте суммы.";save.disabled=true;}
    }
    function addRow(){
      if(!contract||rows.children.length>=100)return;
      const people=available(state,"person").filter(row=>row.id!==contract.borrower);
      const row=node("div",undefined,"event-editor grid");
      field(row,"","Получатель",{options:options(people)}).removeAttribute("name");
      field(row,"amount","Полученная сумма").removeAttribute("name");
      row.append(button("Убрать",()=>{row.remove();refresh();}));rows.append(row);refresh();
    }
    rows.addEventListener("input",refresh);
    async function load(){
      const seq=++sequence;contract=null;rows.replaceChildren();terms.replaceChildren();add.disabled=save.disabled=true;refresh();
      if(!bank.value){terms.append(node("p","Выберите кредит. Условия заполнятся автоматически."));return;}
      terms.append(node("p","Загружаем условия…"));
      try{
        const object=await state.api("/objects/"+encodeURIComponent(bank.value));
        if(seq!==sequence||!state.active()||!el.isConnected)return;
        terms.replaceChildren();
        const t=object.settings?.terms;
        if(object.settings?.type!=="dated_loan"){
          const link=node("a","Настроить договор");link.href=objectHref(snapshot,{id:object.id,object_kind:object.kind},"distribution");
          terms.append(node("p","Нужен сохранённый график по фактическим дням."),link);return;
        }
        const borrower=object.ownership.find(row=>row.effective_on<=t.issued_on)?.contract_person_id;
        if(!borrower)throw Error("Не указан заёмщик на дату исходного остатка.");
        contract={id:object.id,revision:object.revision,terms:t,borrower};
        name.value=object.label+" · распределение";
        terms.append(node("strong",formatMoney(t.principal)+" · "+t.annual_percent+"% · "+t.months+" мес."),
          node("p","Начало: "+t.issued_on+" · "+(bases.find(x=>x[0]===t.day_count)?.[1]??t.day_count)),
          node("p","Договорный заёмщик: "+(state.catalog.person.find(row=>row.id===borrower)?.label??"Не указан")),
          node("p","Заёмщик по договору по-прежнему должен банку. Другие участники должны возместить ему свои доли. Здесь вы только записываете, кому ушли деньги: перевода и погашения кредита не происходит.","muted-copy"));
        add.disabled=false;addRow();
      }catch(error){if(seq===sequence&&el.isConnected)terms.replaceChildren(node("p",error.message));}
    }
    bank.addEventListener("change",load);el.append(add,save);
    // No implicit selection or network request until the user chooses the bank.
    terms.append(node("p","Выберите кредит. Условия заполнятся автоматически."));add.disabled=save.disabled=true;
  }
  attachForm(parent,state,snapshot,"distributed_loan");
}
export function situationWorkspace(parent,state,snapshot){
  const readonly=snapshot.archived||snapshot.revision!==snapshot.current_revision;
  const specs=[
    ["people","Участники","Кто участвует в ситуации","income"],
    ["property","Недвижимость","Своя и чужая, залог и покупка","property"],
    ["loans","Кредиты","Ипотеки, кредиты под залог и обычные","loan"],
    ["distribution","Распределение денег","Кто получил деньги и сколько должен","cash"],
    ["other","Другие продукты","Счета, вклады, портфели и расходы","portfolio"],
    ["payments","Платежи и взаиморасчёты","Факты, история и погашение","installment"],
    ["analytics","Финансовая сводка","Капитал, долги и денежные потоки","deposit"],
    ["risks","Риски и сценарии","Финансирование и сравнение вариантов","margin"],
    ["structure","Схема связей","Все участники и связи","other"],
    ["manage","Управление","Даты участия и история версий","other"]
  ];
  const grid=node("div",undefined,"product-tile-grid");grid.id="situation-tiles";grid.setAttribute("aria-label","Разделы ситуации");
  const title=node("div",undefined,"product-section-heading"),heading=node("h3");
  heading.tabIndex=-1;
  const back=button("← Все разделы",()=>select(null,true));title.append(heading,back);
  const sections={},buttons={},quick=node("div",undefined,"stack");
  quick.id="situation-quick-actions";
  const count=snapshot.members.filter(row=>row.active_on_date).length;
  let opener=null;
  function select(key,scroll=false){
    if(key&&scroll&&document.activeElement?.tagName==="BUTTON")opener=document.activeElement;
    state.section=Object.hasOwn(sections,key)?key:null;
    situationLocation(snapshot,state.section);
    for(const k of Object.keys(sections)){
      sections[k].hidden=k!==state.section;buttons[k].setAttribute("aria-expanded",String(k===state.section));
    }
    quick.hidden=readonly||Boolean(state.section);
    title.hidden=!state.section;heading.textContent=specs.find(row=>row[0]===state.section)?.[1]??"";
    if(state.section)sections[state.section].dispatchEvent(new Event("section-shown"));
    if(scroll){
      (state.section?title:grid).scrollIntoView({block:"start"});
      (state.section?heading:opener?.isConnected?opener:grid.querySelector("button"))?.focus({preventScroll:true});
    }
  }
  if(!readonly){
    const actions=node("div",undefined,"panel-heading");
    for(const [text,key] of [["Добавить имущество","property"],["Добавить кредит","loans"],["Добавить человека","people"]])
      actions.append(button(text,()=>select(key,true)));
    quick.append(node("p",count?"Добавьте ещё один объект или человека, если нужно.":"Начните с имущества, кредита или человека. Остальное можно добавить позже.","muted-copy"),actions);
  }
  parent.append(node("p","Записей в составе на "+snapshot.on+": "+count+".","muted-copy"),quick,grid,title);
  for(const [key,name,note,icon] of specs){
    const tile=button("",()=>select(state.section===key?null:key,true));tile.className="product-tile";
    tile.dataset.situationTile=key;tile.setAttribute("aria-controls","situation-section-"+key);
    const copy=node("span");copy.append(node("strong",name),node("small",note));tile.append(sectionIcon(icon),copy);grid.append(tile);buttons[key]=tile;
    const content=node("div",undefined,"stack");content.id="situation-section-"+key;content.dataset.section=key;parent.append(content);sections[key]=content;
  }
  peoplePanel(sections.people,state,snapshot,readonly);
  productPanel(sections.property,state,snapshot,readonly,"property",["property"],row=>row.object_kind==="property");
  productPanel(sections.loans,state,snapshot,readonly,"loans",["loan","mortgage","secured_loan"],row=>bankKinds.has(row.object_kind));
  productPanel(sections.other,state,snapshot,readonly,"other",["cash","deposit","savings","credit_card","installment","portfolio","income","expense","other"],row=>row.object_kind!=="property"&&!bankKinds.has(row.object_kind));
  distributionPanel(sections.distribution,state,snapshot,readonly);
  memberList(sections.payments,snapshot,"distributed_loan","payments");
  select(state.section);return sections;
}
