import {node,field,button,table} from "./distributed-loan-controls.js";

const key=(kind,id)=>kind+":"+id;
const NS="http://www.w3.org/2000/svg";
const PAGE=12;
function svg(tag,attrs={},text){
  const element=document.createElementNS(NS,tag);
  for(const [name,value] of Object.entries(attrs))element.setAttribute(name,String(value));
  if(text!==undefined)element.textContent=text;
  return element;
}
const shorten=(value,limit)=>[...value].length<=limit?value:[...value].slice(0,limit-1).join("")+"…";

function graphData(snapshot){
  const members=snapshot.members.filter(row=>row.active_on_date);
  const byKey=new Map(members.map(row=>[key(row.kind,row.id),row]));
  const edges=(snapshot.links??[]).filter(row=>row.active_on_date)
    .map(row=>({...row,from:key(row.from_kind,row.from_id),to:key(row.to_kind,row.to_id),structural:false}))
    .filter(row=>byKey.has(row.from)&&byKey.has(row.to));
  // These references describe current source metadata, NOT historical
  // economic links. Keep them separately identifiable and optional.
  const structural=[];
  for(const row of members){
    const from=key(row.kind,row.id);
    for(const [id,kind] of [[row.portfolio_object_id,"portfolio_binding"],[row.bank_object_id,"bank_binding"]]){
      if(!id)continue;
      const to=key("object",id);
      if(from===to||!byKey.has(to))continue;
      structural.push({id:"binding:"+kind+":"+from,kind,from,to,structural:true});
    }
  }
  return {members,byKey,edges,structural};
}
function groupNeighbors(edges,focus){
  const groups=new Map();
  for(const edge of edges){
    const outgoing=edge.from===focus;
    const target=outgoing?edge.to:edge.from;
    const direction=outgoing?"out":"in";
    const id=direction+":"+target;
    if(!groups.has(id))groups.set(id,{target,direction,edges:[]});
    groups.get(id).edges.push(edge);
  }
  return [...groups.values()].sort((a,b)=>a.direction.localeCompare(b.direction)||a.target.localeCompare(b.target));
}
function drawGraph(groups,focus,names,labels,onFocus,compact){
  const width=compact?320:660,cardWidth=compact?250:212;
  const height=compact?100+groups.length*80:Math.max(104,groups.length*74+22);
  const center=compact?34:height/2,focusX=compact?58:20,targetX=compact?58:428;
  const graphic=svg("svg",{viewBox:"0 0 "+width+" "+height,width,height,role:"group",
    "data-graph-layout":compact?"compact":"wide",
    "aria-label":"Схема ближайших связей","data-situation-graph":""});
  const defs=svg("defs"),marker=svg("marker",{id:"situation-graph-arrow",viewBox:"0 0 10 10",
    refX:9,refY:5,markerWidth:7,markerHeight:7,orient:"auto-start-reverse"});
  marker.append(svg("path",{d:"M0 0 L10 5 L0 10 Z",fill:"var(--muted)"}));
  defs.append(marker);graphic.append(defs);
  function card(id,x,y,selected,detail=""){
    const label=names.get(id),group=svg("g",{"data-graph-node":id});
    group.append(svg("title",{},label+(detail?" · "+detail:"")),
      svg("rect",{x,y:y-25,width:cardWidth,height:50,rx:10,fill:selected?"var(--selected-bg)":"var(--surface)",
        stroke:selected?"var(--accent)":"var(--line)","stroke-width":selected?2:1}),
      svg("text",{x:x+10,y:y-5,fill:"var(--ink)","font-size":14},shorten(label,compact?28:24)),
      svg("text",{x:x+10,y:y+14,fill:"var(--muted)","font-size":12},shorten(selected?"Выбранная запись":detail,30)));
    if(!selected){
      group.setAttribute("role","button");group.setAttribute("tabindex","0");
      group.setAttribute("aria-label","Показать связи: "+label);
      group.addEventListener("click",()=>onFocus(id));
      group.addEventListener("keydown",event=>{
        if(event.key==="Enter"||event.key===" "){event.preventDefault();onFocus(id);}
      });
    }
    return group;
  }
  for(const [index,group] of groups.entries()){
    const y=compact?112+index*80:48+index*74,out=group.direction==="out";
    const lane=12+index*11,anchor=20+index*9;
    const path=compact?(out?`M${focusX} ${anchor} H${lane} V${y} H${targetX}`:
      `M${targetX} ${y} H${lane} V${anchor} H${focusX}`):
      (out?`M232 ${center} C315 ${center} 345 ${y} 428 ${y}`:
        `M428 ${y} C345 ${y} 315 ${center} 232 ${center}`);
    const structural=group.edges.every(row=>row.structural);
    graphic.append(svg("path",{d:path,fill:"none",stroke:"var(--muted)","stroke-width":1.5,
      "stroke-dasharray":structural?"5 4":"none","marker-end":"url(#situation-graph-arrow)",
      "data-graph-edge":group.target,"data-direction":group.direction}));
    const title=group.edges.length===1?labels[group.edges[0].kind]:group.edges.length+" связей";
    graphic.append(card(group.target,targetX,y,false,(out?"Куда: ":"Откуда: ")+title));
  }
  graphic.append(card(focus,focusX,center,true));
  return graphic;
}

export function graphPanel(parent,snapshot,relations,sourceName){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-graph";
  const {members,byKey,edges,structural}=graphData(snapshot);
  const names=new Map(members.map(row=>[key(row.kind,row.id),sourceName(row)]));
  const labels={...relations,portfolio_binding:"Привязка к портфелю",bank_binding:"Привязка к банковскому договору"};
  panel.append(node("h3","Граф экономических связей"),
    node("p","Дата: "+snapshot.on+" · версия "+snapshot.revision+" · активных записей: "+members.length+
      " · экономических связей: "+edges.length),
    node("p","Выберите запись, чтобы увидеть входящие и исходящие связи. Стрелка показывает направление, а не движение денег. Пунктир — актуальная привязка источника; она не подтверждает историческое состояние.","muted-copy"));
  parent.append(panel);
  if(!members.length){panel.append(node("p","Нет активных записей на выбранную дату."));return;}
  const controls=node("div",undefined,"grid");panel.append(controls);
  const degree=new Map(members.map(row=>[key(row.kind,row.id),0]));
  for(const edge of edges){
    degree.set(edge.from,degree.get(edge.from)+1);
    degree.set(edge.to,degree.get(edge.to)+1);
  }
  const first=[...degree.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0][0];
  const focus=field(controls,"graph_focus","Чьи связи показать",{value:first,
    options:[...names].map(([id,label])=>[id,label])});
  focus.id="situation-graph-focus";
  const filter=field(controls,"graph_relation","Вид связи",{value:"all",
    options:[["all","Все связи"],...Object.entries(relations),["structural","Связи с текущими карточками"]]});
  filter.id="situation-graph-filter";
  const hint=node("p");hint.setAttribute("role","status");
  const frame=node("div",undefined,"scroll");frame.id="situation-graph-frame";
  const pages=node("div",undefined,"panel-heading"),detail=node("div",undefined,"stack");
  const previous=button("Предыдущие",()=>{page--;show(next);});
  const next=button("Следующие",()=>{page++;show(previous);});
  const pageLabel=node("p");pages.append(previous,pageLabel,next);
  const all=node("details");all.append(node("summary","Все активные экономические связи ("+edges.length+")"));
  if(edges.length)table(all,["Источник","Связь","Получатель","Период"],edges.map(row=>[
    names.get(row.from),labels[row.kind],names.get(row.to),row.valid_from+" — "+(row.valid_until??"без окончания")
  ]));else all.append(node("p","Связи на эту дату отсутствуют."));
  panel.append(hint,frame,pages,detail,all);
  let page=0,compact=frame.clientWidth<600;
  function show(fallback){
    const id=focus.value;
    if(!byKey.has(id))return;
    const candidates=filter.value==="structural"?structural:filter.value==="all"?[...edges,...structural]:
      edges.filter(row=>row.kind===filter.value);
    const matching=candidates.filter(row=>row.from===id||row.to===id);
    const groups=groupNeighbors(matching,id);
    const pageSize=compact?4:PAGE;
    const last=Math.max(0,Math.ceil(groups.length/pageSize)-1);
    page=Math.min(page,last);
    hint.textContent="Выбрано: "+names.get(id)+" · входящих: "+matching.filter(row=>row.to===id).length+
      " · исходящих: "+matching.filter(row=>row.from===id).length;
    frame.replaceChildren();detail.replaceChildren();pages.hidden=!last;
    if(!groups.length){frame.append(node("p","Связей по выбранному фильтру нет."));return;}
    const current=groups.slice(page*pageSize,(page+1)*pageSize);
    frame.append(drawGraph(current,id,names,labels,next=>{
      focus.value=next;page=0;show();focus.focus();
    },compact));
    if(last){
      previous.disabled=page===0;next.disabled=page===last;
      pageLabel.textContent="Страница "+(page+1)+" из "+(last+1);
      if(fallback&&!fallback.disabled&&(fallback===next?previous.disabled:next.disabled))fallback.focus({preventScroll:true});
    }
    const visible=new Set(current.flatMap(group=>group.edges));
    detail.append(node("h4","Связи на этой странице"));
    table(detail,["Источник","Связь","Получатель","Основание"],matching.filter(row=>visible.has(row)).map(row=>[
      names.get(row.from),labels[row.kind],names.get(row.to),row.structural?"Текущая привязка источника":
        row.valid_from+" — "+(row.valid_until??"без окончания")+(row.note?" · "+row.note:"")
    ]));
  }
  focus.addEventListener("change",()=>{page=0;show();});
  filter.addEventListener("change",()=>{page=0;show();});
  function resize(){
    if(!frame.clientWidth)return;
    const narrow=frame.clientWidth<600;
    if(narrow!==compact){compact=narrow;page=0;show();}
  }
  parent.addEventListener("section-shown",resize);
  const observer=new ResizeObserver(()=>{
    if(!frame.isConnected){observer.disconnect();return;}
    resize();
  });
  observer.observe(frame);
  show();
}
