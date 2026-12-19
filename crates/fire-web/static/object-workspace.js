import {cabinetDay as cabinetToday} from "./cabinet-date.js";
import {formatMoney,metricGrid,nextLoanMovement} from "./object-cards.js";
import {renderPropertyPanel,mortgageTitle} from "./object-property.js";
const $=id=>document.getElementById(id);
const el=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
const loans=new Set(["loan","mortgage"]);
const manual=new Set(["income","expense","other"]);
const panelIds=["loan-editor","object-result","daily-savings","cash-account","object-portfolio","object-valuation","object-schedule","property-bills","object-movements","ownership-panel","object-removal-actions","product-property-panel"];
const nestedIds=["savings-editor","savings-history","savings-forecast","savings-cash-actions","savings-journal","savings-no-account","object-portfolio-value","object-portfolio-form","object-portfolio-link","portfolio-reconciliation","portfolio-margin-panel","cash-account-actions","cash-account-history-empty","cash-account-table"];
const anchorSections={"object-form":"terms","loan-prepayments":"prepayments","object-valuation":"valuation","object-schedule":"schedule","property-bills":"bills","object-movements":"movements","ownership-panel":"manage","cash-account":"cash","daily-savings":"savings-terms","object-portfolio":"portfolio","object-result":"result"};
let state=null,selected=null,initialized=false;
export function productTitle(object,types){
  if(object.kind==="mortgage")return mortgageTitle(object.mortgage_purpose);
  return types[object.kind]??object.kind;
}
export function productCreateRequest(fields){
  return fields.kind==="secured_loan"?{...fields,kind:"mortgage",mortgage_purpose:"collateral"}:
    fields.kind==="mortgage"?{...fields,mortgage_purpose:"purchase"}:fields;
}
export function prepareProductEditor(object){
  const form=$("object-form");let editor=$("loan-editor");
  if(!editor){editor=el("details");editor.id="loan-editor";editor.className="panel loan-editor";form.before(editor);editor.append(el("summary","Редактор продукта"),form);}
  editor.querySelector("summary").textContent=loans.has(object.kind)?"Условия и настройки кредита":"Редактор продукта";
  editor.open=false;form.noValidate=false;form.removeAttribute("data-product-mode");
  for(const id of [...panelIds,...nestedIds])toggleInactive(id,false);
}
function icon(kind){
  const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg"),use=document.createElementNS(ns,"use");
  svg.setAttribute("class","object-icon");svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
  use.setAttribute("href","#object-icon-"+kind);svg.append(use);return svg;
}
function tile(key,title,note,kind,panels,mode=null,children=null){
  return {key,title,note,kind,panels,mode,children};
}
const available=id=>Boolean($(id)&&!$(id).hidden);
function tiles(object){
  const kind=object.kind,loan=loans.has(kind),dated=loan&&object.settings?.type!=="loan";
  const list=[];
  const add=(...args)=>list.push(tile(...args));
  const terms=loan||["deposit","credit_card","installment","margin"].includes(kind)||(kind==="savings"&&object.settings?.type==="deposit");
  if(terms)add("terms",loan?"Условия кредита":kind==="deposit"?"Условия вклада":"Условия продукта",loan?"Дата, сумма, ставка и срок":"Параметры договора",loan?"loan":kind,["loan-editor"],"terms");
  if(loan&&dated)add("prepayments","Досрочное погашение",object.settings?"Дата, сумма, срок или платёж":"Условия и дополнительные взносы","loan",["loan-editor"],"prepayments");
  if(available("object-result"))add("result",loan?"График и расчёт":kind==="deposit"||kind==="savings"?"Проценты и выплаты":kind==="margin"?"Расчёт начислений":"Сводка договора",loan?"Платежи, проценты и срок погашения":["credit_card","installment"].includes(kind)?"Ставка, минимальный платёж и льготный период":"Расчёт по сохранённым условиям","deposit",["object-result"]);
  if(available("object-schedule"))add("schedule","Календарь платежей","Автоматический график и денежный счёт","installment",["object-schedule"]);
  if(kind==="mortgage")add("property","Недвижимость",object.linked_property?.label??"Покупка или залог · связать объект","property",["product-property-panel"]);
  if(kind==="property")add("property","Характеристики и стоимость","Адрес, площадь, цена покупки и текущая оценка","property",["product-property-panel","object-valuation"]);
  else if(available("object-valuation"))add("valuation",loan?"Остаток по выписке":kind==="margin"?"Остаток долга":"Остаток / оценка","Подтверждённое значение на дату","cash",["object-valuation"]);
  if(available("daily-savings")){
    if(available("savings-editor"))add("savings-terms","Условия начисления","Счёт, ставка, капитализация","savings",["daily-savings"],null,["savings-editor","savings-no-account"]);
    if(available("savings-cash-actions"))add("savings-cash","Пополнения и снятия","Денежный счёт и операции","cash",["daily-savings"],null,["savings-cash-actions","savings-journal"]);
    if(available("savings-history"))add("savings-interest","Проценты и сверка","Начисления и подтверждённые выплаты","deposit",["daily-savings"],null,["savings-history","savings-journal"]);
    if(available("savings-forecast"))add("savings-forecast","Прогноз процентов","Будущие остатки и начисления","installment",["daily-savings"],null,["savings-forecast"]);
  }
  if(available("cash-account")){
    const linked=available("cash-account-linked");
    add("cash",linked?"Остаток и операции":"Подключить счёт",linked?"Подтверждённый баланс, пополнения и снятия":"Валюта и начальный остаток","cash",["cash-account"],null,linked?["cash-account-actions"]:null);
    if(linked)add("cash-history","История операций","Последние проводки и журнал","other",["cash-account"],null,["cash-account-history-empty","cash-account-table"]);
  }
  if(available("object-portfolio")){
    add("portfolio","Портфель и позиции","Стоимость бумаг и редактор котировок","portfolio",["object-portfolio"],null,["object-portfolio-value","object-portfolio-form","object-portfolio-link"]);
    if(available("portfolio-reconciliation"))add("portfolio-trades","Сделки и сверка","Проведение операций и редактор сделок","portfolio",["object-portfolio"],null,["portfolio-reconciliation","object-portfolio-link"]);
    if(available("portfolio-margin-panel"))add("portfolio-margin","Маржинальный долг","Брокерские счета и обязательства","margin",["object-portfolio"],null,["portfolio-margin-panel"]);
  }
  if(available("object-movements"))add("movements",loan?"Дополнительные расходы":kind==="property"?"Аренда и расходы":kind==="income"?"Поступления":kind==="expense"?"Расходы":"Денежные движения",
    loan?"Страховка и комиссии, не погашение долга":kind==="property"?"Аренда, ремонт, налоги и другие операции":"Фактические и плановые операции по доступной модели",kind==="income"?"income":"expense",["object-movements"]);
  if(available("property-bills"))add("bills","ЖКХ и квитанции","Тарифы, показания и платежи","property",["property-bills"]);
  add("manage","Управление","Название, принадлежность, архив и удаление","other",["loan-editor","ownership-panel","object-removal-actions"],"manage");
  return list;
}
function summary(object){
  const node=el("section");node.className="panel parameters product-overview";node.id="product-overview";
  const h=el("div");h.className="panel-heading";h.append(el("h2","Обзор продукта"),el("small",object.archived?"В архиве":$("object-state").textContent));node.append(h);
  const entries=[],settings=object.settings??{},terms=settings.terms??{},r=object.result;
  if(loans.has(object.kind)){
    if(terms.principal)entries.push(["Исходный основной долг",formatMoney(terms.principal),settings.balance_on]);
    if(terms.annual_percent!==undefined)entries.push(["Исходная ставка",terms.annual_percent+"%",terms.months?terms.months+" мес. по исходным условиям":""]);
    const balance=r?.calculation_model!=="monthly_rate"?(r?.history?.estimated_principal??r?.outstanding_principal):null;
    if(balance)entries.push(["Расчётный основной долг",formatMoney(balance),"На "+(r.history?.as_of??r.as_of)]);
    const today=cabinetToday();
    const next=nextLoanMovement(r,today);
    if(next)entries.push(["Ближайший платёж",formatMoney(next.payment),next.date+(next.kind==="extra"?" · досрочный взнос по прогнозу":" · регулярный платёж по прогнозу")]);
    if(object.kind==="mortgage")node.append(el("p",mortgageTitle(object.mortgage_purpose)+(object.linked_property?" · "+object.linked_property.label:" · недвижимость не связана")));
  }else if(r?.type==="deposit"){
    if(terms.principal)entries.push(["Сумма по договору",formatMoney(terms.principal),terms.start]);
    if(terms.annual_percent!==undefined)entries.push(["Годовая ставка",terms.annual_percent+"%",terms.maturity?"До "+terms.maturity:""]);
    if(r.current?.locked_value)entries.push(["Расчётная сумма",formatMoney(r.current.locked_value),"На "+r.as_of]);
  }else if(object.kind==="cash"&&available("cash-account-linked")){
    entries.push(["Остаток по журналу",$("cash-account-balance").textContent]);
  }else if(object.kind==="property"){
    const d=object.property_details??{};
    if(d.area_m2)entries.push(["Площадь",d.area_m2+" м²"]);
    if(d.purchase_price)entries.push(["Цена покупки",formatMoney(d.purchase_price),"Справочно"]);
    const value=$("object-valuation-history")?.querySelector(".capital-value")?.textContent;
    if(value)entries.push(["Сохранённая оценка",value,"По последней записи","product-overview-valuation"]);
  }else if(["credit_card","installment"].includes(object.kind)&&settings.type==="manual_debt"){
    if(settings.limit!=null)entries.push(["Лимит / исходная сумма",formatMoney({amount:settings.limit,currency:settings.currency})]);
    if(settings.minimum_payment!=null)entries.push(["Минимальный платёж",formatMoney({amount:settings.minimum_payment,currency:settings.currency}),settings.due_on]);
  }else if(object.kind==="margin"&&r?.value?.total)entries.push(["Расчёт начислений за период",formatMoney(r.value.total)]);
  if(entries.length)metricGrid(node,entries);
  else node.append(el("p",manual.has(object.kind)?"Выберите раздел для записи или просмотра операций.":"Выберите нужный раздел. Неизвестные значения не подменяются нулём."));
  return node;
}
function sectionFromHash(){
  const hash=location.hash.slice(1);
  return hash.startsWith("product-")?hash.slice(8):anchorSections[hash]??null;
}
function toggleInactive(id,inactive){$(id)?.toggleAttribute("data-product-inactive",inactive);}
export function openProductSection(key,scroll=false){
  if(!state)return;
  const current=state.tiles.find(t=>t.key===key)??(key==="valuation"?state.tiles.find(t=>t.key==="property"&&t.panels.includes("object-valuation")):null)??null;
  selected=current?.key??null;
  for(const id of panelIds)toggleInactive(id,!current?.panels.includes(id));
  for(const id of nestedIds)toggleInactive(id,Boolean(current?.children&&!current.children.includes(id)));
  const form=$("object-form"),editor=$("loan-editor");
  form.dataset.productMode=current?.mode??"";
  const loan=loans.has(state.object.kind);
  form.noValidate=current?.mode==="manage"||(loan&&["terms","prepayments"].includes(current?.mode));
  $("save-object").textContent=({manage:"Сохранить название",prepayments:"Сохранить досрочные взносы"})[current?.mode]??"Сохранить условия";
  editor.querySelector("summary").textContent=current?.title??"Редактор продукта";
  editor.open=Boolean(current?.panels.includes("loan-editor"));
  // The fieldset remains part of the one canonical form; no second calculation state.
  const prepayments=$("loan-prepayments");
  const unavailable=current?.key==="prepayments"&&(!state.object.settings||!prepayments||prepayments.disabled);
  if(unavailable){
    toggleInactive("loan-editor",true);
    state.hint.hidden=false;state.hint.textContent=state.object.settings?"Досрочные платежи доступны при расчёте по фактическим дням. Проверьте условия договора.":"Сначала сохраните условия кредита.";
  }else{state.hint.hidden=true;state.hint.textContent="";}
  if(current?.key==="savings-terms"&&available("savings-editor"))$("savings-editor").open=true;
  if(current?.key==="savings-interest"&&available("savings-history"))$("savings-history").open=true;
  if(current?.key==="portfolio-trades"&&available("portfolio-reconciliation"))$("portfolio-reconciliation").open=true;
  for(const button of state.grid.querySelectorAll("button[data-product-tile]"))button.setAttribute("aria-expanded",String(button.dataset.productTile===selected));
  state.heading.hidden=!current;
  state.sectionTitle.textContent=current?.title??"";
  if(current?.key==="property")state.propertyOpen();
  const hash=selected?"#product-"+selected:"";
  if(location.hash!==hash)history.replaceState(history.state,"",location.pathname+location.search+hash);
  if(scroll){
    (current?state.heading:state.grid).scrollIntoView({block:"start"});
    (current?state.back:state.grid.querySelector("button"))?.focus({preventScroll:true});
  }
}
export function clearProductWorkspace(){
  state=null;selected=null;
  $("product-shell")?.remove();$("product-property-panel")?.remove();
  for(const id of [...panelIds,...nestedIds])toggleInactive(id,false);
}
export function renderProductWorkspace(object,api,report,reload){
  if(!initialized){
    initialized=true;
    window.addEventListener("hashchange",()=>{if(state)openProductSection(sectionFromHash());});
    $("object-detail").addEventListener("click",event=>{
      const a=event.target.closest('a[href^="#"]');
      const key=a&&anchorSections[a.getAttribute("href").slice(1)];
      if(key&&state){openProductSection(key);if(key!=="prepayments"){event.preventDefault();$(a.getAttribute("href").slice(1))?.scrollIntoView({block:"start"});}}
    },true);
    $("object-form").addEventListener("invalid",event=>{
      if(!state)return;
      const invalid=event.target;
      if(invalid?.closest("#loan-prepayments"))openProductSection("prepayments");
      else if(invalid)openProductSection("terms");
    },true);
  }
  const propertyOpen=renderPropertyPanel(object,api,report,reload);
  const old=$("product-shell");if(old)old.remove();
  const shell=el("div");shell.id="product-shell";shell.className="stack";
  const grid=el("div");grid.id="product-tiles";grid.className="product-tile-grid";grid.setAttribute("aria-label","Разделы продукта");
  const list=tiles(object);
  for(const t of list){
    const button=el("button");button.type="button";button.className="product-tile";button.dataset.productTile=t.key;
    button.setAttribute("aria-expanded","false");button.setAttribute("aria-controls",t.panels.join(" "));
    const copy=el("span");copy.append(el("strong",t.title),el("small",t.note));button.append(icon(t.kind),copy);
    button.onclick=()=>openProductSection(selected===t.key?null:t.key,true);grid.append(button);
  }
  const heading=el("div");heading.className="product-section-heading";heading.id="product-section-heading";heading.hidden=true;
  const sectionTitle=el("h2"),back=el("button","← Все разделы");back.type="button";back.className="secondary";back.onclick=()=>openProductSection(null,true);
  heading.append(sectionTitle,back);
  const hint=el("p");hint.className="panel parameters";hint.hidden=true;
  shell.append(summary(object),grid,heading,hint);$("object-detail").prepend(shell);
  const hash=sectionFromHash();
  state={object,tiles:list,grid,heading,sectionTitle,back,hint,propertyOpen};
  // Every entry shows the same compact dashboard. Hashes are stable entry points
  // for related assets and for reloads after saving a section.
  openProductSection(hash);
}
