import {renderFields, readSettings, renderResult} from "/object-settings.js";
import {cardStatus, renderCardPreview} from "/object-cards.js";
import {showMovements} from "/object-movements.js";
import {showBills, clearBills} from "/object-bills.js";
import {showAssetsOverview, showAssetValuation, clearAssets} from "/object-assets.js";
import {showCalendar, showSchedule, clearCalendar} from "/object-calendar.js";
import {setupCalendarActivity, clearCalendarActivity} from "/calendar-activity.js";
import {setupSavedStrategies, clearSavedStrategies, showSavedStrategies} from "/object-strategies.js";
import {showPortfolio, clearPortfolio} from "/object-portfolio.js";
import {showCash, clearCash} from "/object-cash.js";
import {showSavings, clearSavings} from "/object-savings.js";

const $=id=>document.getElementById(id);
const root="/api/v1/cabinet";
const access=$("object-access"), workspace=$("object-workspace"), status=$("objects-status");
const createDialog=$("object-create"), createForm=$("create-object-form");
const objectForm=$("object-form"), ownershipForm=$("ownership-form");
const path=location.pathname.match(/^\/cabinet\/objects\/([^/]+)$/);
const types={mortgage:"Ипотека",loan:"Кредит",deposit:"Вклад",portfolio:"Инвестиционный портфель",
  credit_card:"Кредитная карта",installment:"Рассрочка",property:"Недвижимость / аренда",
  income:"Доход",expense:"Расход",cash:"Деньги и счета",savings:"Накопительный счёт",
  margin:"Маржинальное кредитование",other:"Другой объект"};
const createTitles={...types,income:"Доход / зарплата / фриланс",expense:"Регулярные и разовые расходы"};
const kindHelp={
  cash:"Наличные, банковский счёт или карта с собственными деньгами. Подключите счёт и ведите его остаток.",
  mortgage:"Ипотечный договор: остаток долга, график платежей и эффект досрочного погашения.",
  loan:"Обычный кредит: сумма, ставка, срок и платежи по договору.",
  deposit:"Вклад на определённую сумму и срок с расчётом процентов.",
  savings:"Накопительный счёт: пополнения, снятия и проценты на ежедневный остаток.",
  portfolio:"Ценные бумаги, сделки и оценки по котировкам. Маржинальный долг добавляется внутри портфеля.",
  credit_card:"Лимит, льготный период, остаток долга и платежи по выписке. Условия сохраняются справочно.",
  installment:"Задолженность и платежи по рассрочке. Сверяйте суммы с договором.",
  property:"Недвижимость, аренда, коммунальные платежи и оценка стоимости.",
  income:"Зарплата, фриланс и другие доходы: полученные и ожидаемые поступления.",
  expense:"Регулярные и разовые расходы: фактические списания и планы.",
  other:"Другие поступления, расходы или оценка имущества."
};
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const today=()=>new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(new Date());
let people=[], current=null, nextCursor=null, pendingId=null;
let loadSequence=0;
let portfolioReport=null;
const linkedCards=new Map();
function objectIcon(kind) {
  const ns="http://www.w3.org/2000/svg";
  const icon=document.createElementNS(ns,"svg"), use=document.createElementNS(ns,"use");
  icon.setAttribute("class","object-icon");
  icon.setAttribute("viewBox","0 0 24 24");
  icon.setAttribute("aria-hidden","true");
  icon.setAttribute("focusable","false");
  use.setAttribute("href","#object-icon-"+(Object.hasOwn(types,kind)?kind:"other"));
  icon.append(use);
  return icon;
}
for(const [kind,title] of Object.entries(createTitles).filter(([kind])=>kind!=="margin")){
  const tile=el("label");tile.className="object-kind";
  const radio=el("input");radio.type="radio";radio.name="kind";radio.value=kind;radio.required=true;
  const content=el("span");content.className="object-kind-content";
  content.append(objectIcon(kind),el("span",title));tile.append(radio,content);
  $("object-kinds").append(tile);
}
function syncCreateName() {
  const selected=createForm.elements.kind.value;
  $("create-name").hidden=!selected;
  const help=$("create-kind-help");
  const description=kindHelp[selected]??"Выберите, что хотите учитывать.";
  if(help.textContent!==description)help.textContent=description;
  createForm.querySelector('button[type="submit"]').disabled=!selected||!createForm.elements.label.value.trim();
}
let suggestedName="";
$("object-kinds").addEventListener("change",()=>{
  const selected=createForm.elements.kind.value;
  const input=createForm.elements.label;
  if(!input.value.trim()||input.value===suggestedName)input.value=types[selected]??"";
  suggestedName=types[selected]??"";
  syncCreateName();
});
createForm.elements.label.addEventListener("input",syncCreateName);

async function api(path, body) {
  const options=body===undefined?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)};
  const response=await fetch(root+path,options);
  if(response.status===204)return;
  const data=await response.json().catch(()=>({}));
  if(!response.ok) {
    const error=new Error(data.error??"Не удалось выполнить операцию.");
    error.unauthorized=response.status===401;
    throw error;
  }
  return data;
}
function report(message="",error=false) {
  status.textContent=message;
  status.toggleAttribute("data-error",error);
}
function hideCode() {
  $("object-recovery-code").value="";
  $("object-recovery-result").hidden=true;
}
function showCode(code) {
  $("object-recovery-code").value=code;
  $("object-recovery-result").hidden=false;
}
function hidePrivate() {
  loadSequence++;
  people=[];current=null;nextCursor=null;pendingId=null;portfolioReport=null;linkedCards.clear();
  workspace.hidden=true;
  $("object-logout").hidden=true;
  $("page-title").textContent="Мои финансы";
  $("object-list").replaceChildren();
  $("people-list").replaceChildren();
  $("object-fields").replaceChildren();
  $("object-form-status").textContent="";
  $("object-form-status").removeAttribute("data-error");
  $("object-result").replaceChildren();
  $("ownership-current").replaceChildren();
  $("ownership-history").replaceChildren();
  $("ownership-status").textContent="";
  $("object-movement-rows").replaceChildren();
  $("object-movement-totals").replaceChildren();
  $("object-movement-form").reset();
  $("object-cash-form").reset();
  clearCash();
  clearSavings();
  $("object-movement-form").elements.account_id.replaceChildren();
  $("share-fields").replaceChildren();
  objectForm.reset();
  ownershipForm.reset();
  if(createDialog.open)createDialog.close();
  clearAssets();
  clearPortfolio();
  clearBills();
  clearCalendar();
  clearCalendarActivity();
  clearSavedStrategies();
  hideCode();
}
function handle(form,action,errorTarget=null) {
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    const button=form.querySelector('button[type="submit"]');
    button.disabled=true;report();
    if(errorTarget){errorTarget.textContent="";errorTarget.removeAttribute("data-error");}
    try{await action(Object.fromEntries(new FormData(form)));}
    catch(error){if(errorTarget){errorTarget.textContent=error.message;errorTarget.setAttribute("data-error","");}else report(error.message,true);}
    finally{button.disabled=false;}
  });
}
function renderPeople() {
  $("people-list").replaceChildren(...people.map(person=>{
    const row=el("div");row.className="panel-heading";
    row.append(el("span",person.label+(person.archived?" · Архив":"")));
    if(!person.is_self) {
      const button=el("button",person.archived?"Восстановить":"Архивировать");
      button.type="button";button.className="secondary";
      button.addEventListener("click",async()=>{
        button.disabled=true;
        try{await api("/people/"+person.id,{label:person.label,archived:!person.archived});await refresh();}
        catch(e){report(e.message,true);}finally{button.disabled=false;}
      });
      row.append(button);
    }
    return row;
  }));
}
const viewLinks=[...$("cabinet-views").querySelectorAll("[data-view]")];
function showOverviewView() {
  const view=location.hash.slice(1);
  const selected=viewLinks.some(link=>link.dataset.view===view)?view:"objects";
  for(const link of viewLinks) {
    const active=link.dataset.view===selected;
    $("cabinet-view-"+link.dataset.view).hidden=!active;
    if(active)link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
  if(selected==="scenarios")showSavedStrategies();
}
window.addEventListener("hashchange",()=>{
  if(!path&&!workspace.hidden){
    report();
    showOverviewView();
  }
});
function portfolioRows(object) {
  if(!portfolioReport||portfolioReport.person_id||portfolioReport.date!==object.preview?.as_of)return null;
  return portfolioReport.byId.get(object.id)??[];
}
function showPortfolioCards(data) {
  const byId=new Map();
  for(const row of data.details.filter(row=>row.kind==="portfolio")){
    if(!byId.has(row.id))byId.set(row.id,[]);
    byId.get(row.id).push(row);
  }
  portfolioReport={date:data.date,person_id:data.person_id,byId};
  for(const [object,preview] of linkedCards.values())renderCardPreview(preview,object,portfolioRows(object));
}
function appendObjects(objects) {
  for(const object of objects) {
    const link=el("a");link.className="panel parameters object-card";link.href="/cabinet/objects/"+encodeURIComponent(object.id);
    const type=el("span");type.className="object-card-type";
    type.append(objectIcon(object.kind));
    const typeName=types[object.kind];
    if(object.label!==typeName)type.append(el("span",typeName));
    const header=el("div");header.className="object-card-header";
    const state=cardStatus(object);
    const indicator=el("span",state??"›");
    if(state)indicator.className="object-card-state";
    else {indicator.className="object-card-arrow";indicator.setAttribute("aria-hidden","true");}
    header.append(type,indicator);
    const title=el("strong",object.label);
    const preview=el("div");
    renderCardPreview(preview,object,portfolioRows(object));
    if(object.preview?.portfolio_linked)linkedCards.set(object.id,[object,preview]);
    link.append(header,title,preview);
    $("object-list").append(link);
  }
  const empty=$("object-list").children.length===0;
  $("empty-objects").hidden=!empty;
  $("cabinet-help").hidden=empty;
  const button=$("new-object"), target=$(empty?"empty-object-action":"object-list-heading");
  if(button.parentElement!==target)target.append(button);
  button.textContent=empty?"+ Добавить первый объект":"+ Добавить объект";
}
async function loadList(after=null) {
  const page=await api("/objects"+(after?"?after="+encodeURIComponent(after):""));
  if(!after){$("object-list").replaceChildren();linkedCards.clear();}
  appendObjects(page.objects);nextCursor=page.next_cursor;
  $("more-objects").hidden=!nextCursor;
}
function showOwnership(object) {
  const history=object.ownership??[], latest=history[0];
  const panel=$("ownership-panel");
  panel.hidden=people.length<=1||Boolean(object.margin_link)||!latest;
  if(panel.hidden)return;
  const on=today(), currentAssignment=history.find(item=>item.effective_on<=on);
  const active=people.filter(p=>!p.archived);
  const names=new Map(people.map(p=>[p.id,p.label+(p.archived?" · Архив":"")]));
  const name=id=>names.get(id)??"—";
  const distribution=item=>item.shares.map(s=>name(s.person_id)+" "+String(s.share_bps/100).replace(".",",")+"%").join(", ");
  const formatDay=iso=>iso.split("-").reverse().join(".");
  const dateLabel=item=>item.effective_on==="1900-01-01"?"Исходное распределение":formatDay(item.effective_on);
  const upcoming=history.findLast(item=>item.effective_on>on);
  const overview=$("ownership-current");
  overview.replaceChildren(el("p",currentAssignment.effective_on==="1900-01-01"?dateLabel(currentAssignment):"Действует с "+dateLabel(currentAssignment)));
  const metrics=el("div");metrics.className="capital-metrics";
  for(const [label,value] of [["Доли в капитале",distribution(currentAssignment)],
    ["На кого оформлен",name(currentAssignment.contract_person_id)],["Участник по денежному потоку",name(currentAssignment.flow_person_id)]]){
    const entry=el("div");entry.append(el("span",label),el("strong",value));metrics.append(entry);
  }
  overview.append(metrics);
  if(upcoming)overview.append(el("p","Следующее распределение с "+formatDay(upcoming.effective_on)));
  const shares=new Map(latest.shares.map(s=>[s.person_id,s.share_bps]));
  for(const name of ["contract_person_id","flow_person_id"]) {
    const select=ownershipForm.elements[name];
    select.replaceChildren(new Option("Выбрать участника",""),...active.map(p=>new Option(p.label,p.id)));
    select.value=active.some(p=>p.id===latest[name])?latest[name]:"";
  }
  ownershipForm.elements.effective_on.min=latest.effective_on;
  ownershipForm.elements.effective_on.value=latest.effective_on>on?latest.effective_on:on;
  $("share-fields").replaceChildren(...active.map(p=>{
    const label=el("label",p.label+" · доля, %"), input=el("input");
    input.name="share_"+p.id;input.inputMode="decimal";input.value=String((shares.get(p.id)??0)/100);
    label.append(input);return label;
  }));
  const otherAssignments=history.filter(item=>item!==currentAssignment);
  $("ownership-history-panel").hidden=!otherAssignments.length;
  $("ownership-history-panel").querySelector("summary").textContent=upcoming?"История и будущие изменения":"История распределения";
  $("ownership-history").replaceChildren(...otherAssignments.map(item=>el("p",
    dateLabel(item)+" · "+distribution(item)+" · Оформлен на "+name(item.contract_person_id)
    +" · Участник по денежному потоку — "+name(item.flow_person_id))));
  $("ownership-editor").hidden=object.archived;
  ownershipForm.querySelector('button[type="submit"]').disabled=object.archived;
}
async function loadDetail() {
  current=await api("/objects/"+encodeURIComponent(path[1]));
  $("page-title").textContent=current.label;
  $("object-type").textContent=types[current.kind];
  const parent=$("object-back");
  parent.href=current.margin_link?"/cabinet/objects/"+encodeURIComponent(current.margin_link.portfolio_object_id):"/cabinet";
  parent.textContent=current.margin_link?"← "+current.margin_link.portfolio_label:"← Все объекты";
  if(current.kind==="margin")$("object-type").textContent=current.margin_link
    ?types.margin+" · "+current.margin_link.broker_account+" · "+current.margin_link.currency
    :types.margin+" · прежний непривязанный объект";
  objectForm.elements.label.value=current.label;
  $("object-state").textContent=current.archived?"В архиве":["income","expense","property","other"].includes(current.kind)?"Журнал движений":current.settings?"Настроен":"Черновик";
  $("save-object").disabled=current.archived;
  $("archive-object").textContent=current.archived?"Восстановить":"Архивировать";
  renderFields($("object-fields"),current);
  const result=$("object-result");
  renderResult(result,current.result,current);
  const contract=current.result?.type==="loan"||current.result?.type==="deposit";
  const journal=["income","expense","other","property"].includes(current.kind);
  const savings=current.kind==="savings"&&(!current.settings||current.settings.type==="daily_savings");
  if(contract||journal||savings||["portfolio","cash"].includes(current.kind)) {
    let editor=$("loan-editor");
    if(!editor) {
      editor=el("details");editor.id="loan-editor";editor.className="panel loan-editor";
      const title=contract?(current.result.type==="loan"?"Условия и настройки кредита":"Условия вклада"):"Название и настройки объекта";
      objectForm.before(editor);editor.append(el("summary",title),objectForm);
    }
    if(contract)editor.before(result);
    else if(current.kind==="portfolio")editor.before($("object-portfolio"));
    else if(current.kind==="cash")editor.before($("cash-account"));
    else if(savings)editor.before($("daily-savings"));
    else {
      if(current.kind==="property")editor.before($("property-bills"));
      editor.before($("object-movements"));
    }
    editor.open=false;
  }
  showOwnership(current);
  if(current.kind==="cash"&&await showCash(current,people,api,report,loadDetail)&&!current.archived) {
    $("object-state").textContent="Настроен";
  }
  await showSavings(current,people,api,report,loadDetail);
  await showMovements(current,people,api,report);
  await showBills(current,people,api,report,()=>showMovements(current,people,api,report));
  const linked=await showPortfolio(current,api,report);
  if(linked) {
    $("object-valuation").hidden=true;
    if(!current.archived)$("object-state").textContent="Настроен";
  } else await showAssetValuation(current,api,report);
  await showSchedule(current,people,api,report,loadDetail);
}
async function refresh() {
  const seq=++loadSequence;
  try {
    const result=await api("/people");
    if(seq!==loadSequence)return;
    people=result;
    $("object-overview").hidden=Boolean(path);
    $("object-detail").hidden=!path;
    $("cabinet-views").hidden=Boolean(path);
    $("object-back").hidden=!path;
    if(path)await loadDetail();else{
      showOverviewView();
      renderPeople();
      portfolioReport=null;
      await loadList();
      const summary=await showAssetsOverview(people,api,report);
      if(seq!==loadSequence)return;
      showPortfolioCards(summary);
      await showCalendar(people,api,report);
      if(seq!==loadSequence)return;
      setupCalendarActivity(people,api,report,async()=>{
        await loadList();
        showPortfolioCards(await showAssetsOverview(people,api,report));
        await showCalendar(people,api,report);
      });
      setupSavedStrategies(people,api);
      if(location.hash==="#scenarios")showSavedStrategies();
    }
    if(seq!==loadSequence)return;
    access.hidden=true;workspace.hidden=false;
    $("object-logout").hidden=false;
  } catch(error) {
    if(!error.unauthorized)throw error;
    hidePrivate();access.hidden=false;
  }
}
access.elements.mode.addEventListener("change",()=>{
  const mode=access.elements.mode.value;
  $("object-recovery-input").hidden=mode!=="recover";
  access.elements.recovery_code.required=mode==="recover";
  access.elements.password.autocomplete=mode==="login"?"current-password":"new-password";
});
handle(access,async({mode,...fields})=>{
  const result=await api("/"+mode,fields);
  access.reset();access.elements.mode.dispatchEvent(new Event("change"));
  await refresh();
  if(result.recovery_code)showCode(result.recovery_code);
});
$("object-hide-code").addEventListener("click",hideCode);
$("object-logout").addEventListener("click",async()=>{
  try{await api("/logout",{});hidePrivate();access.hidden=false;report();}
  catch(e){report(e.message,true);}
});
$("new-object").addEventListener("click",()=>{
  createForm.reset();pendingId=null;suggestedName="";
  $("create-status").textContent="";syncCreateName();createDialog.showModal();
  $("object-kind-scroll").scrollTop=0;
});
$("cancel-create").addEventListener("click",()=>createDialog.close());
handle(createForm,async fields=>{
  pendingId??=crypto.randomUUID();
  const created=await api("/objects",{id:pendingId,...fields});
  createDialog.close();
  location.assign("/cabinet/objects/"+encodeURIComponent(created.id));
},$("create-status"));
$("more-objects").addEventListener("click",async()=>{
  const button=$("more-objects");button.disabled=true;
  try{if(nextCursor)await loadList(nextCursor);}catch(e){report(e.message,true);}finally{button.disabled=false;}
});
handle($("add-person"),async fields=>{
  await api("/people",fields);$("add-person").reset();await refresh();report("Человек добавлен.");
});
handle(objectForm,async fields=>{
  await api("/objects/"+current.id,{revision:current.revision,label:fields.label,
    archived:false,settings:readSettings(current,fields)});
  await loadDetail();report("Объект сохранён.");
  const heading=$("object-result").querySelector("h2");
  if(heading&&["loan","deposit"].includes(current.result?.type)){
    heading.tabIndex=-1;heading.focus();
  }
},$("object-form-status"));
$("archive-object").addEventListener("click",async()=>{
  const button=$("archive-object");button.disabled=true;
  try{
    await api("/objects/"+current.id,{revision:current.revision,label:current.label,
      archived:!current.archived,settings:current.settings});
    await loadDetail();report("Состояние объекта изменено.");
  }catch(e){report(e.message,true);}finally{button.disabled=false;}
});
function bps(raw) {
  const match=String(raw).trim().replace(",",".").match(/^(\d{1,3})(?:\.(\d{1,2}))?$/);
  if(!match)throw new Error("Укажите долю с точностью до 0,01%.");
  return Number(match[1])*100+Number((match[2]??"").padEnd(2,"0"));
}
handle(ownershipForm,async fields=>{
  const shares=people.filter(p=>!p.archived).map(p=>({person_id:p.id,share_bps:bps(fields["share_"+p.id])})).filter(s=>s.share_bps>0);
  if(shares.reduce((sum,s)=>sum+s.share_bps,0)!==10000)throw new Error("Сумма долей должна быть 100%.");
  await api("/objects/"+current.id+"/ownership",{revision:current.revision,effective_on:fields.effective_on,
    contract_person_id:fields.contract_person_id,flow_person_id:fields.flow_person_id,shares});
  await loadDetail();
  const editor=$("ownership-editor");editor.open=false;
  editor.querySelector("summary").focus({preventScroll:true});
  $("ownership-status").textContent="Распределение сохранено.";
},$("ownership-status"));
window.addEventListener("pageshow",event=>{if(event.persisted&&!path)refresh().catch(e=>report(e.message,true));});
refresh().catch(e=>report(e.message,true));
