// Read-only game board backed by the existing authenticated financial records.
import {formatMoney,metricGrid} from "./object-cards.js";
import {node,button,pages,cents} from "./distributed-loan-controls.js";

const root=()=>document.getElementById("cabinet-view-map");
const NS="http://www.w3.org/2000/svg";
const types={cash:"Деньги",property:"Недвижимость",deposit:"Вклад",savings:"Накопления",
  portfolio:"Портфель",loan:"Кредит",mortgage:"Ипотека",credit_card:"Кредитная карта",
  installment:"Рассрочка",margin:"Маржинальный долг"};
const debts=new Set(["loan","mortgage","credit_card","installment","margin"]);
let session=null;
export function clearFinanceMap(){session=null;root()?.replaceChildren();}
function svg(tag,attrs={}){
  const element=document.createElementNS(NS,tag);
  for(const [key,value] of Object.entries(attrs))element.setAttribute(key,String(value));
  return element;
}
function avatar(person){
  const art=svg("svg",{viewBox:"0 0 84 90",class:"map-avatar","aria-hidden":"true",focusable:"false"});
  const shirt=person.is_self?"#24759a":"#508759";
  art.append(svg("ellipse",{cx:42,cy:77,rx:28,ry:8,fill:"#264535",opacity:.18}),
    svg("ellipse",{cx:42,cy:69,rx:24,ry:13,fill:shirt,stroke:"#233c3c","stroke-width":2}),
    svg("rect",{x:25,y:71,width:13,height:13,rx:5,fill:"#f8faf8",stroke:"#233c3c","stroke-width":2}),
    svg("rect",{x:46,y:71,width:13,height:13,rx:5,fill:"#f8faf8",stroke:"#233c3c","stroke-width":2}),
    svg("rect",{x:14,y:48,width:12,height:22,rx:6,fill:shirt,stroke:"#233c3c","stroke-width":2,transform:"rotate(12 20 59)"}),
    svg("rect",{x:58,y:48,width:12,height:22,rx:6,fill:shirt,stroke:"#233c3c","stroke-width":2,transform:"rotate(-12 64 59)"}),
    svg("circle",{cx:42,cy:36,r:24,fill:"#eac4a1",stroke:"#233c3c","stroke-width":2}),
    svg("path",{d:"M19 36 Q13 14 33 11 Q40 3 55 12 Q73 16 66 40 L59 28 Q46 35 36 25 Q28 35 19 36",fill:person.is_self?"#614336":"#424c50",stroke:"#233c3c","stroke-width":2,"stroke-linejoin":"round"}),
    svg("circle",{cx:34,cy:39,r:2.5,fill:"#233c3c"}),svg("circle",{cx:50,cy:39,r:2.5,fill:"#233c3c"}),
    svg("path",{d:"M37 48 Q42 52 47 48",stroke:"#825d48","stroke-width":2,fill:"none","stroke-linecap":"round"}));
  return art;
}
const isPositive=m=>m&&Number(m.amount)>0;
function addMoney(a,b){
  if(!a||!b||a.currency!==b.currency)return null;
  const digits=(cents(a.amount)+cents(b.amount)).toString().padStart(3,"0");
  return {amount:digits.slice(0,-2)+"."+digits.slice(-2),currency:a.currency};
}
function edges(loans){
  const result=[];
  for(const loan of loans){
    const banks=loan.map_bank_participants??[],claims=loan.map_owner_claims??[],privates=loan.map_private_participants??[];
    const ids=new Set([...banks,...claims,...privates].map(row=>row.participant_id));
    for(const id of ids){
      if(id===loan.borrower_id)continue;
      const bank=banks.find(row=>row.participant_id===id);
      const claim=claims.find(row=>row.participant_id===id);
      const personal=privates.find(row=>row.participant_id===id)?.remaining_claims??(claim?addMoney(claim.principal,claim.interest):null);
      if(!isPositive(personal)&&!isPositive(bank?.principal)&&!isPositive(bank?.interest))continue;
      result.push({id:loan.id+":"+id,loan,from:id,to:loan.borrower_id,personal,bank});
    }
  }
  return result;
}
function moneyLines(container,row){
  const value=row.allocated??row.value;
  if(row.contract_debt){
    container.append(node("span","Долг по договору: "+formatMoney(row.contract_debt)));
    if(row.allocated&&row.allocated.amount!==row.contract_debt.amount)container.append(node("small","Учтённая доля: "+formatMoney(row.allocated)));
  }else container.append(node("span",formatMoney(value)));
  if(row.valued_on)container.append(node("small","На "+row.valued_on+(row.partial?" · неполная оценка":"")));
}
function grouped(rows){
  const byId=new Map();
  for(const row of rows){
    if(!byId.has(row.id))byId.set(row.id,[]);
    byId.get(row.id).push(row);
  }
  return [...byId.values()].sort((a,b)=>a[0].label.localeCompare(b[0].label,"ru"));
}
function objectIcon(kind){
  const art=svg("svg",{viewBox:"0 0 24 24",class:"map-node-icon","aria-hidden":"true",focusable:"false"});
  art.append(svg("use",{href:"#object-icon-"+(types[kind]?kind:"other")}));
  return art;
}
function link(text,href){const a=node("a",text,"secondary");a.href=href;return a;}
function personButton(person,onClick,focus=false,expanded=false){
  const control=button("",onClick);control.className="map-person";
  control.dataset.mapPerson=person.id;
  control.setAttribute("aria-label",(person.is_self?"Я":person.label)+(person.archived?" (архив)":"")+(focus?expanded?", скрыть имущество":", показать имущество":", выбрать"));
  if(focus)control.setAttribute("aria-expanded",String(expanded));
  control.append(avatar(person),node("strong",person.is_self?"Я":person.label));
  if(person.archived)control.append(node("small","Архив"));
  return control;
}
function edgeGraphic(direction){
  const art=svg("svg",{viewBox:"0 0 100 16","aria-hidden":"true",focusable:"false"});
  art.append(svg("path",{d:"M3 8 H97",fill:"none",stroke:"currentColor","stroke-width":2,
    "stroke-dasharray":direction==="shared"?"5 4":"none"}));
  if(direction!=="shared")art.append(svg("path",{d:direction==="in"?"M3 8 L14 2 L14 14 Z":"M97 8 L86 2 L86 14 Z",fill:"currentColor"}));
  return art;
}
export async function showFinanceMap(people,api,alive,create){
  clearFinanceMap();
  const self=people.find(p=>p.is_self);
  if(!self)throw Error("Не найден основной профиль.");
  const state={focus:self.id,expanded:false,summary:null,summaryError:"",loanError:"",loans:[],selected:null,request:0};
  session=state;
  const active=()=>session===state&&alive();
  const names=new Map(people.map(person=>[person.id,person]));
  const name=id=>names.get(id)?.is_self?"Я":names.get(id)?.label??"Участник";
  const panel=root(),heading=node("div",undefined,"panel-heading finance-map-header"),toolbar=node("div",undefined,"map-toolbar");
  const board=node("div",undefined,"finance-map-board stack"),inspector=node("section",undefined,"panel parameters stack map-inspector");
  inspector.id="finance-map-inspector";inspector.hidden=true;
  const chooser=node("label","Человек на карте"),select=node("select");
  select.id="finance-map-person";
  for(const p of people)select.append(new Option(name(p.id)+(p.archived?" · архив":""),p.id));
  chooser.append(select);toolbar.append(chooser,link("+ Добавить человека","#settings"),link("Обычный список","#objects"));
  heading.append(node("h2","Мой финансовый мир"),node("p","Нажмите на персонажа, предмет или связь."));
  panel.append(heading,toolbar,board,inspector);
  select.addEventListener("change",()=>choose(select.value,true));
  function focusControl(selector){
    const target=board.querySelector(selector);
    if(target&&panel.getClientRects().length)target.focus({preventScroll:true});
  }
  async function loadSummary(){
    const token=++state.request,id=state.focus;
    const date=new Date().toISOString().slice(0,10);
    state.summary=null;state.summaryError="";
    try{
      const data=await api("/summary?"+new URLSearchParams({date,person_id:id}));
      if(active()&&token===state.request)state.summary=data;
    }catch(error){
      if(active()&&token===state.request)state.summaryError=error.message;
    }
    if(active()&&token===state.request)render();
  }
  function choose(id,fromSelect=false){
    if(!active()||!names.has(id))return;
    if(id===state.focus){
      state.expanded=fromSelect||!state.expanded;state.selected=null;render();
      if(!fromSelect)focusControl(".map-center .map-person");
      return;
    }
    state.focus=id;state.expanded=true;state.selected=null;state.summary=null;state.summaryError="";
    select.value=id;render();loadSummary();
    if(!fromSelect)focusControl(".map-center .map-person");
  }
  function showObject(rows){
    state.selected={kind:"object",id:rows[0].id,rows};renderInspector();markSelection();
  }
  function showEdge(edge){
    state.selected={kind:"edge",id:edge.id,edge};renderInspector();markSelection();
  }
  function markSelection(){
    for(const control of board.querySelectorAll("[data-map-object],[data-map-edge]")){
      control.setAttribute("aria-pressed",String((control.dataset.mapObject??control.dataset.mapEdge)===state.selected?.id));
    }
  }
  function renderInspector(){
    inspector.replaceChildren();inspector.hidden=!state.selected;
    if(!state.selected)return;
    const close=button("Закрыть",()=>{
      const previous=state.selected;state.selected=null;renderInspector();markSelection();
      if(previous.kind==="object")focusControl('[data-map-object="'+previous.id+'"]');
      else focusControl('[data-map-edge="'+previous.id+'"]');
    });
    if(state.selected.kind==="object"){
      const rows=state.selected.rows,row=rows[0];
      inspector.append(node("h3",row.label),node("p",types[row.kind]??row.kind));
      for(const value of rows)moneyLines(inspector,value);
      inspector.append(link("Открыть карточку и изменить условия","/cabinet/objects/"+encodeURIComponent(row.id)),close);
    }else{
      const e=state.selected.edge;
      inspector.append(node("h3",e.loan.label),node("p","Заёмщик перед банком: "+name(e.to)),
        node("p","Участник: "+name(e.from)),node("p","Сохранённый расчёт на "+e.loan.as_of,"muted-copy"));
      if(isPositive(e.personal))inspector.append(node("strong",name(e.from)+" должен "+name(e.to)+": "+formatMoney(e.personal)));
      else inspector.append(node("p","Личный долг по возмещению авансов не показан."));
      if(e.bank)metricGrid(inspector,[["Доля основного долга банку",formatMoney(e.bank.principal)],["Доля процентов банку",formatMoney(e.bank.interest)]]);
      inspector.append(node("p","Личные требования и банковский долг — разные суммы. Связь не означает перевод денег.","muted-copy"),
        link("Открыть общий кредит","/cabinet?distributed="+encodeURIComponent(e.loan.id)+"#distributed"),close);
    }
  }
  function sector(title,rows,debt){
    const section=node("section",undefined,"map-sector "+(debt?"map-debts":"map-assets"));
    section.append(node("h3",title));
    for(const group of grouped(rows)){
      const row=group[0],control=button("",()=>showObject(group)),content=node("span",undefined,"map-node-text");
      control.className="map-node";control.dataset.mapObject=row.id;control.dataset.mapKind=row.kind;
      control.dataset.category=debt?"debt":"asset";
      content.append(node("strong",row.label),node("small",types[row.kind]??row.kind));
      for(const value of group)moneyLines(content,value);
      control.append(objectIcon(row.kind),content);section.append(control);
    }
    if(!rows.length)section.append(node("p",state.summary?"Нет записей в сводке.":state.summaryError?"Не удалось загрузить.":"Загрузка…","muted-copy"));
    return section;
  }
  function neighbors(person){
    const area=node("section",undefined,"stack");
    area.append(node("h3","Люди и связи"));
    if(state.loanError)area.append(node("p","Не удалось загрузить взаиморасчёты: "+state.loanError,"calendar-risk"));
    const all=edges(state.loans).filter(edge=>edge.from===person.id||edge.to===person.id);
    const others=people.filter(p=>p.id!==person.id).sort((a,b)=>
      Number(all.some(e=>e.from===b.id||e.to===b.id))-Number(all.some(e=>e.from===a.id||e.to===a.id)));
    const grid=node("div",undefined,"map-neighbors");
    for(const other of others.slice(0,8)){
      const row=node("div",undefined,"map-neighbor"),relations=node("div",undefined,"map-relations");
      const related=all.filter(e=>e.from===other.id||e.to===other.id);
      for(const e of related){
        const personal=isPositive(e.personal),direction=!personal?"shared":e.to===person.id?"in":"out";
        const control=button("",()=>showEdge(e));control.className="map-edge";control.dataset.mapEdge=e.id;control.dataset.mapDirection=direction;
        control.append(node("small",direction==="in"?"Мне должен":direction==="out"?"Я должен":"Общий кредит"),
          edgeGraphic(direction),node("strong",personal?formatMoney(e.personal):formatMoney(e.bank?.principal)),node("small","На "+e.loan.as_of));
        relations.append(control);
      }
      if(!related.length)relations.append(node("small",state.loanError?"Связи неизвестны":"Нет записанной связи","muted-copy"));
      row.append(personButton(person,()=>choose(person.id)),relations,personButton(other,()=>choose(other.id)));
      grid.append(row);
    }
    area.append(grid);
    if(!others.length)area.append(node("p","Добавьте другого человека, чтобы увидеть его имущество и общие кредиты."));
    if(others.length>8)area.append(node("p","Показано 8 ближайших людей. Остальные доступны в списке над картой.","muted-copy"));
    area.append(link("Настроить общие кредиты","#distributed"));return area;
  }
  function render(){
    if(!active())return;
    const focused=document.activeElement;
    const restoreFocus=Boolean(focused?.closest(".map-center")&&board.contains(focused));
    const person=names.get(state.focus),orbit=node("div",undefined,"map-orbit"),center=node("div",undefined,"map-center");
    center.append(personButton(person,()=>choose(person.id),true,state.expanded),
      node("small",state.expanded?"Нажмите, чтобы свернуть":"Нажмите, чтобы раскрыть имущество и долги"));
    if(person.is_self)center.append(button("+ Добавить запись",create));
    else center.append(link("Назначить имущество","#objects"));
    orbit.append(center);
    if(state.expanded){
      const rows=state.summary?.details??[],debt=row=>debts.has(row.kind)||(row.kind==="cash"&&Number(row.allocated?.amount)<0);
      orbit.append(sector("Имущество",rows.filter(row=>!debt(row)),false),sector("Обязательства",rows.filter(debt),true));
    }
    board.replaceChildren(orbit);
    if(state.expanded){
      if(state.summaryError)board.append(node("p","Сводка недоступна: "+state.summaryError,"calendar-risk"));
      else if(state.summary){
        if(state.summary.missing||state.summary.stale||state.summary.legacy_non_cash_accounts)
          board.append(node("p","Сводка неполная или есть оценки за прошлые даты. Проверьте карточки.","calendar-risk"));
        const totals=state.summary.totals.flatMap(row=>[["Деньги на счетах",formatMoney({amount:row.cash,currency:row.currency})],
          ["Учтённый капитал",formatMoney({amount:row.net,currency:row.currency}),"Без отдельного прибавления личных требований"]]);
        if(totals.length)metricGrid(board,totals);
        board.append(node("p","Карта показывает записи из финансовой сводки. Не настроенные счета, доходы и расходы доступны в обычном списке. Даты и валюты не объединяются автоматически.","muted-copy"));
      }
    }
    board.append(neighbors(person));renderInspector();markSelection();
    if(restoreFocus)focusControl(".map-center .map-person");
  }
  const relationsApi=path=>api(path+(path.includes("?")?"&":"?")+"include_relations=true");
  const [loans]=await Promise.allSettled([pages(relationsApi,"/distributed-loans","loans"),loadSummary()]);
  if(!active())return;
  if(loans.status==="fulfilled")state.loans=loans.value;else state.loanError=loans.reason.message;
  render();
}
