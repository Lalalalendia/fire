import {node,field,button,form,fields,table,pages,today} from "./distributed-loan-controls.js";
import {formatMoney} from "./object-cards.js";
import {scenarioPanel} from "./situation-scenarios.js";
import {graphPanel} from "./situation-graph.js";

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
const eventCategories={ledger:"Проведено в журнале",recorded:"Записано в продукте",planned:"План",
  snapshot:"Остаток / оценка",contract:"Условия",structure:"Состав / связи",evidence:"Связанная запись"};
const eventKinds={member_added:"Включение в ситуацию",member_removed:"Исключение из ситуации",
  link_started:"Начало связи",link_ended:"Окончание связи",ledger_operation:"Операция журнала",
  planned_movement:"Плановый платёж",valuation:"Оценка стоимости",ownership:"Распределение собственности",
  portfolio_trade:"Операция портфеля",portfolio_mark:"Котировка",product_opening:"Начальный остаток",
  loan_prepayment:"Досрочное погашение",rate_change:"Изменение ставки",margin_balance:"Маржинальный остаток",
  margin_tariff:"Тариф маржи",minimum_payment:"Минимальный платёж",distributed_opening:"Исходный банковский долг",
  distributed_balance:"Сохранённый расчёт кредита",bank_payment:"Банковский платёж",
  participant_receipt:"Получено от участника",participant_refund:"Возвращено участнику",
  owner_reimbursement:"Возмещение личного аванса",private_interest:"Уплата внутренних процентов",
  refinance:"Рефинансирование",contribution:"Согласованный взнос"};
function timelineSummary(row,names){
  const d=row.data;
  if(row.kind==="ledger_operation"){
    const cash=d.entries.filter(entry=>entry.account_kind==="cash");
    return cash.length?cash.map(entry=>entry.label+": "+formatMoney(entry)).join("; "):"Без денежного счёта";
  }
  if(row.kind==="member_added"||row.kind==="member_removed")return names.get(key(d.kind,d.id))??d.id;
  if(row.kind==="link_started"||row.kind==="link_ended")return [
    names.get(key(d.from_kind,d.from_id)),relations[d.kind],names.get(key(d.to_kind,d.to_id))].join(" · ");
  if(row.kind==="bank_payment")return "Тело: "+formatMoney(d.bank_principal)+"; проценты: "+formatMoney(d.bank_interest);
  if(row.kind==="distributed_balance")return "Банк: "+formatMoney(d.bank_principal)+"; проценты: "+formatMoney(d.bank_interest)+
    "; личные требования: "+formatMoney(d.owner_claims)+"; удержано: "+formatMoney(d.cash_held);
  if(row.kind==="owner_reimbursement")return "Тело: "+formatMoney(d.principal)+"; проценты: "+formatMoney(d.interest);
  if(row.kind==="refinance")return "Новый долг: "+formatMoney(d.quoted_payoff)+"; комиссия: "+formatMoney(d.owner_cash_fee);
  if(row.kind==="portfolio_trade"){
    const t=d.trade;return ({buy:"Покупка",sell:"Продажа",income:"Доход",expense:"Расход"})[t.kind]+
      " "+t.instrument+" · "+t.quantity+" · "+formatMoney(t.price)+" · комиссия "+formatMoney(t.fee);
  }
  if(row.kind==="portfolio_mark")return d.mark.instrument+" · "+formatMoney(d.mark.price);
  if(row.kind==="rate_change")return String(d.annual_percent)+"%";
  if(d.value?.currency)return formatMoney(d.value);
  if(d.debt?.currency)return formatMoney(d.debt);
  if(d.amount?.currency)return formatMoney(d.amount);
  if(d.currency&&d.amount!==undefined)return formatMoney({amount:d.amount,currency:d.currency})+
    (d.remaining===undefined?"":" · осталось "+formatMoney({amount:d.remaining,currency:d.currency}));
  return "—";
}
function timelinePanel(parent,state,snapshot){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-timeline";
  const output=node("div",undefined,"stack");output.id="situation-timeline-result";
  const names=new Map(snapshot.members.map(row=>[key(row.kind,row.id),sourceName(row)]));
  let cursor=null,lastQuery=null,page=0;
  const alive=()=>state.active()&&panel.isConnected;
  async function load(query,after){
    output.replaceChildren(node("p","Загрузка хронологии…"));
    const params=new URLSearchParams(query);
    if(after){params.set("after_date",after.date);params.set("after_key",after.key);}
    try{
      const data=await state.api(path(snapshot.id)+"/timeline?"+params);
      if(!alive())return;
      if(data.revision!==snapshot.revision)throw Error("Версия состава изменилась.");
      cursor=data.next_cursor;lastQuery=query;page=after?page+1:1;
      output.replaceChildren(node("p","Страница "+page+" · событий "+data.rows.length));
      if(data.current_revision!==snapshot.revision)output.append(node("p","Исторический состав; данные источников актуальные."));
      if(!data.rows.length)output.append(node("p","В выбранном периоде нет событий."));
      for(const row of data.rows){
        const detail=node("div",undefined,"event-editor stack");detail.dataset.eventKey=row.key;
        detail.append(node("strong",row.date+" · "+(eventKinds[row.kind]??row.kind)),
          node("small",eventCategories[row.category]),node("p",row.label),node("p",timelineSummary(row,names)));
        if(row.data.related_distributed_contract)detail.append(node("p","Связанный распределённый кредит: возможное пересечение записей.","muted-copy"));
        const raw=node("pre",JSON.stringify({source:row.source,source_id:row.source_id,
          source_revision:row.source_revision,data:row.data},null,2));
        raw.style.whiteSpace="pre-wrap";raw.style.overflowWrap="anywhere";
        const source=node("details");source.append(node("summary","Исходные данные"),raw);
        detail.append(source);output.append(detail);
      }
      if(cursor)output.append(button("Следующие события",()=>state.run(()=>load(lastQuery,cursor))));
      if(page>1)output.append(button("К началу хронологии",()=>state.run(()=>load(lastQuery,null))));
    }catch(error){if(alive())output.replaceChildren(node("p","Не удалось загрузить хронологию."));throw error;}
  }
  const end=snapshot.on<snapshot.starts_on?snapshot.starts_on:snapshot.on;
  const year=new Date(end+"T00:00:00Z");year.setUTCDate(year.getUTCDate()-365);
  const recent=year.toISOString().slice(0,10);
  const el=form(panel,"situation-timeline-filter","Период и тип событий",el=>state.run(async()=>{
    const v=fields(el),query={revision:String(snapshot.revision),from:v.from,through:v.through};
    if(v.category)query.category=v.category;
    await load(query,null);
  }));
  panel.prepend(node("h3","Хронология ситуации"),node("p","Факты журнала, записи продуктов, планы и оценки показаны раздельно. Это не сумма денежных потоков. Источник может быть исправлен после предыдущего просмотра; внутри дня порядок условный.","muted-copy"));
  field(el,"from","С даты",{type:"date",value:snapshot.starts_on>recent?snapshot.starts_on:recent});
  field(el,"through","По дату",{type:"date",value:end});
  field(el,"category","Тип",{options:[["","Все события"],...Object.entries(eventCategories)],required:false});
  el.append(button("Показать хронологию",null,"submit"));panel.append(output);parent.append(panel);
}

const balanceComponents={cash:"Деньги",asset:"Неденежный актив",bank_debt:"Банковский долг",receivable:"Требование к человеку",
  personal_debt:"Долг человеку",held_liability:"Средства участников к возврату / распределению"};
const balanceBases={ledger_balance:"Остаток журнала",portfolio_marks:"Котировки портфеля",manual_valuation:"Введённая оценка",
  opening_balance:"Начальный остаток",distributed_replay:"Расчёт распределённого кредита",nominal_claim:"Номинальное требование",
  participant_funds_held:"Неиспользованные средства участника"};
const balanceWarnings={before_opening:"Нет исходного остатка на дату",stale_distributed_balance:"Распределённый кредит не обновлён на выбранную дату",
  held_cash_unreconciled:"Средства участников удерживаются, но их денежный счёт не сверён с распределённым кредитом",
  distributed_cash_unreconciled:"Есть несверенные денежные операции распределённого кредита",
  distributed_cash_outside_scope:"Сверенные операции кредита относятся к счетам вне доступного денежного контура",
  participant_cash_not_reconciled:"Сверка подтверждает счёт заёмщика, а не движение денег на счетах участника",
  missing_ownership:"Нет распределения собственности на дату",missing_portfolio_marks:"Нет части котировок портфеля",
  portfolio_cash_not_linked:"Нет связанного брокерского денежного счёта",stale_portfolio_valuation:"Оценка портфеля ранее выбранной даты",
  bank_valuation_disagrees:"Оценка банковского объекта расходится с распределённым расчётом",
  source_archived:"Источник архивирован, но входит в выбранный состав",distributed_loan_not_in_scope:"Связанный распределённый кредит не включён в расчёт",
  margin_debt_not_in_scope:"Маржинальное обязательство портфеля не включено в состав",cash_account_missing:"Нет привязанного счёта на дату",
  uncredited_savings_interest_excluded:"Незачисленные проценты накопительного счёта не включены",stale_valuation:"Оценка ранее выбранной даты",
  missing_valuation:"Нет подтверждённого остатка или оценки"};
const balanceExclusions={cash_account_deduplicated:"Денежный счёт учтён один раз",bank_contract_deduplicated:"Банковский договор учтён через распределённый кредит",
  not_a_balance_product:"Не является остатком актива или долга"};
function reconciliationSummary(output,data){
  if(!data.cash_reconciliation?.length)return;
  output.append(node("h4","Сверка денежных операций кредитов"));
  table(output,["Кредит","Событий","Сверено с журналом","На счетах в ситуации"],data.cash_reconciliation.map(row=>[
    row.label,String(row.events),String(row.matched),String(row.in_scope)
  ]));
}

function balancePanel(parent,state,snapshot){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-balance";
  const output=node("div",undefined,"stack");output.id="situation-balance-result";
  const memberPeople=snapshot.members.filter(row=>row.kind==="person");
  const names=new Map(memberPeople.map(row=>[row.id,row.label]));
  const el=form(panel,"situation-balance-filter","Дата и участник",el=>state.run(async()=>{
    const v=fields(el),params=new URLSearchParams({revision:String(snapshot.revision),on:v.on});
    if(v.person_id)params.set("person_id",v.person_id);
    output.replaceChildren(node("p","Расчёт баланса…"));
    try{
      const data=await state.api(path(snapshot.id)+"/balance?"+params);
      if(!state.active()||!panel.isConnected)return;
      if(data.revision!==snapshot.revision)throw Error("Версия состава изменилась.");
      output.replaceChildren(node("h4","Баланс на "+data.on),node("p",data.complete?
        "Нет выявленных пробелов в выбранных источниках.":"Неполный расчёт: есть устаревшие, отсутствующие или несверенные данные."));
      if(data.current_revision!==snapshot.revision)output.append(node("p","Исторический состав; данные источников актуальные."));
      for(const total of data.totals){
        const box=node("section",undefined,"panel stack");
        const amount=key=>formatMoney({amount:total[key],currency:total.currency});
        box.append(node("h4",total.currency),node("strong","Расчётный капитал по учтённым данным: "+amount("net")));
        table(box,["Показатель","Сумма"],[
          ["Деньги (сальдо)",amount("cash")],["Неденежные активы",amount("assets")],
          ["Номинальные требования к людям",amount("receivables")],["Юридические банковские долги",amount("bank_debt")],
          ["Долги перед людьми",amount("personal_debt")],["Обязательства по удержанным деньгам",amount("held_liability")],
          ["Экономическая доля в банковских долгах (справочно)",amount("economic_bank_debt")]
        ]);output.append(box);
      }
      if(!data.totals.length)output.append(node("p","Нет числовых данных для расчёта."));
      if(data.lines.length){
        output.append(node("h4","Из чего состоит баланс"));
        table(output,["Запись","Компонент","Дата / основание","Общая сумма","Учтено для участника","Экономическая доля долга"],
          data.lines.map(row=>[row.source.label+(row.counterparty_id&&names.has(row.counterparty_id)?" · "+names.get(row.counterparty_id):""),
            balanceComponents[row.component],row.valued_on+" · "+balanceBases[row.basis],formatMoney(row.gross),
            formatMoney(row.included),row.economic_bank_debt?formatMoney(row.economic_bank_debt):"—"]));
      }
      reconciliationSummary(output,data);
      if(data.warnings.length){
        output.append(node("h4","Что требует уточнения"));
        for(const issue of data.warnings)output.append(node("p",issue.source.label+": "+(balanceWarnings[issue.code]??issue.code)));
      }
      if(data.excluded.length){
        const details=node("details");details.append(node("summary","Исключения и устранение двойного учёта"));
        for(const issue of data.excluded)details.append(node("p",issue.source.label+": "+(balanceExclusions[issue.code]??issue.code)));
        output.append(details);
      }
    }catch(error){if(state.active()&&panel.isConnected)output.replaceChildren(node("p","Не удалось рассчитать баланс."));throw error;}
  }));
  panel.prepend(node("h3","Сводный баланс"),node("p","Личный капитал: доли активов и деньги плюс номинальные требования, минус юридические долги и другие обязательства. Экономическая доля банковского долга приведена отдельно. Валюты не складываются; требования к людям не равны ликвидным деньгам.","muted-copy"));
  const date=field(el,"on","Дата",{type:"date",value:snapshot.on<snapshot.starts_on?snapshot.starts_on:snapshot.on});
  date.min=snapshot.starts_on;date.max=today();
  const select=field(el,"person_id","Чей баланс",{options:[["","Мой баланс"]],required:false});
  function people(){
    const selected=select.value;
    select.replaceChildren(new Option("Мой баланс",""));
    for(const row of memberPeople.filter(row=>row.valid_from<=date.value&&(!row.valid_until||date.value<row.valid_until)))
      select.append(new Option(row.label,row.id));
    select.value=[...select.options].some(option=>option.value===selected)?selected:"";
  }
  date.addEventListener("change",people);people();
  el.append(button("Рассчитать баланс",null,"submit"));panel.append(output);parent.append(panel);
}

const liquidityWarnings={
  no_eligible_cash_accounts:"Нет денежных счетов, доступных выбранному участнику",
  shared_or_other_accounts_excluded:"Общие и чужие счета не считаются свободными деньгами",
  plans_outside_cash_scope:"Есть платежи по продуктам на счетах вне текущего денежного контура",
  contract_payments_require_explicit_plans:"Банковские обязательства требуют явных планов платежей",
  distributed_plans_require_explicit_account_plans:"Будущие взносы и банковские платежи требуют явных планов на денежных счетах",
  future_membership_not_applied:"Изменения состава после даты факта не меняют выбранный набор счетов",
  future_ledger_entries_excluded:"Проводки после даты факта не включены автоматически в прогноз",
  held_funds_conservative_reserve:"Неиспользованные деньги участников зарезервированы консервативно"
};
function stressPanel(parent,state,snapshot,data){
  const area=node("div",undefined,"stack");parent.append(area);
  const request={revision:snapshot.revision,as_of:data.as_of,through:data.through,person_id:data.person_id,changes:[]};
  const endpoint=path(snapshot.id)+"/scenario-preview";
  area.append(button("Подготовить стресс-тест ликвидности",()=>state.run(async()=>{
    const base=await state.api(endpoint,request);if(!state.active()||!area.isConnected)return;
    area.replaceChildren(node("p","Стресс-тест: неполученные и задержанные поступления, дополнительные расходы. Остатки долгов и стоимость активов не изменяются.","muted-copy"));
    const result=node("div",undefined,"stack");result.id="situation-stress-result";
    const el=form(area,"situation-stress-form","Стресс-тест ликвидности",el=>state.run(async()=>{
      const v=fields(el),selected=direction=>[...el.querySelectorAll('[data-stress-direction="'+direction+'"]:checked')].map(e=>e.value);
      const stress_cases=[{label:"Проверка ликвидности",receipt_plan_ids:selected("in"),expense_plan_ids:selected("out"),receipt_cut_bps:Math.round(Number(v.cut)*100),receipt_delay_days:Number(v.delay),expense_increase_bps:Math.round(Number(v.increase)*100)}];
      const answer=await state.api(endpoint,{...request,baseline_token:base.scenario.baseline_token,stress_cases});if(!state.active()||!area.isConnected)return;
      const row=answer.scenario.stress_cases[0],fmt=formatMoney;result.replaceChildren(node("h4","Стресс-результат"));
      table(result,["Валюта","Потерянные поступления","За горизонтом","Дополнительные расходы","Изменение денег"],row.cash_effects.map(e=>[e.currency,fmt(e.lost_receipts),fmt(e.deferred_receipts),fmt(e.extra_expenses),fmt(e.closing_cash_delta)]));
      table(result,["Счёт","Остаток к концу","Минимум","Первый разрыв"],row.projection.accounts.map(a=>[a.label,fmt(a.result.expected.closing),fmt(a.result.expected.minimum),a.result.expected.first_shortfall??"Нет"]));
      table(result,["Валюта","Остаток к концу","Первый разрыв","Уход ниже резерва"],row.projection.currencies.map(a=>[a.expected.opening.currency,fmt(a.expected.closing),a.expected.first_shortfall??"Нет",a.expected.first_below_reserve??"Нет"]));
    }));
    for(const [name,title,max,step] of [["cut","Неполученная доля, %",100,0.01],["delay","Задержка, дней",366,1],["increase","Удорожание расходов, %",100,0.01]]){const f=field(el,name,title,{type:"number",value:"0"});f.min="0";f.max=String(max);f.step=String(step);}
    for(const plan of base.plans.filter(p=>String(p.amount).startsWith("-")||p.due_on>=base.as_of)){
      const label=node("label",undefined,"inline-field"),check=node("input");check.type="checkbox";check.value=plan.id;check.dataset.stressDirection=String(plan.amount).startsWith("-")?"out":"in";
      label.append(check,node("span",plan.due_on+" · "+plan.label+" · "+formatMoney({amount:plan.amount,currency:plan.currency})));el.append(label);
    }
    el.append(button("Рассчитать стресс-тест",null,"submit"));area.append(result);
  })));
}

function liquidityPanel(parent,state,snapshot){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-liquidity";
  const output=node("div",undefined,"stack");output.id="situation-liquidity-result";
  const el=form(panel,"situation-liquidity-filter","Фактические потоки и прогноз",el=>state.run(async()=>{
    const v=fields(el),params=new URLSearchParams({revision:String(snapshot.revision),as_of:v.as_of,from:v.from,through:v.through});
    if(v.person_id)params.set("person_id",v.person_id);
    output.replaceChildren(node("p","Расчёт ликвидности…"));
    try{
      const data=await state.api(path(snapshot.id)+"/liquidity?"+params);
      if(!state.active()||!panel.isConnected)return;
      if(data.revision!==snapshot.revision)throw Error("Версия состава изменилась.");
      output.replaceChildren(node("h4","Ликвидность с "+data.as_of+" по "+data.through),
        node("p",data.complete?"Нет выявленных пробелов в выбранном контуре.":"Прогноз неполный: уточните планы и денежные счета."));
      if(data.current_revision!==snapshot.revision)output.append(node("p","Исторический состав; источники актуальные."));
      const money=value=>formatMoney(value),date=value=>value??"Нет";
      for(const row of data.projection.currencies){
        const e=row.expected,d=row.without_inflows,box=node("section",undefined,"panel stack");
        box.append(node("h4",e.opening.currency),node("strong","Деньги на дату факта: "+money(e.opening)));
        table(box,["Показатель","С поступлениями","Без поступлений"],[
          ["Остаток к концу",money(e.closing),money(d.closing)],
          ["Минимальный остаток",money(e.minimum),money(d.minimum)],
          ["Первый кассовый разрыв",date(e.first_shortfall),date(d.first_shortfall)],
          ["Первый уход ниже резерва",date(e.first_below_reserve),date(d.first_below_reserve)]
        ]);box.append(node("p","Резерв под деньги участников: "+money(e.reserve)));output.append(box);
      }
      if(!data.projection.currencies.length)output.append(node("p","Нет данных о доступных денежных остатках."));
      if(data.projection.accounts.length){
        output.append(node("h4","Риски отдельных счетов"));
        table(output,["Счёт","Начало","Конец с поступлениями","Конец без поступлений","Разрыв с поступлениями","Разрыв без поступлений"],
          data.projection.accounts.map(row=>[row.label,money(row.result.expected.opening),
            money(row.result.expected.closing),money(row.result.without_inflows.closing),
            date(row.result.expected.first_shortfall),date(row.result.without_inflows.first_shortfall)]));
      }
      if(data.projection.days.length){
        const detail=node("details");detail.append(node("summary","Прогноз по датам"));
        table(detail,["Дата","Расходы","Поступления","Конец с поступлениями","Конец без поступлений"],data.projection.days.map(row=>[
          row.date,money(row.outflows),money(row.expected_inflows),money(row.expected_closing),money(row.without_inflows_closing)]));
        output.append(detail);
      }
      if(data.actual.length){
        const detail=node("details");detail.append(node("summary","Фактические денежные потоки"));
        table(detail,["Дата","Валюта","Поступления","Списания","Взаимное покрытие","Чистый поток"],data.actual.map(row=>[
          row.date,row.currency,...["gross_in","gross_out","offset","net"].map(key=>money({amount:row[key],currency:row.currency}))]));
        output.append(detail);
      }
      if(data.plans.length){
        const detail=node("details");detail.append(node("summary","Неисполненные планы ("+data.plans.length+")"));
        table(detail,["Срок","Назначение","План","Не исполнено","Учёт"],data.plans.map(row=>[
          row.due_on,row.label,money({amount:row.amount,currency:row.currency}),money({amount:row.remaining,currency:row.currency}),
          row.due_on<data.as_of&&!String(row.amount).startsWith("-")?"Просроченное поступление исключено":
          row.due_on<data.as_of?"Просроченный расход на дату факта":"По сроку"
        ]));output.append(detail);
      }
      if(data.plans.length)stressPanel(output,state,snapshot,data);
      reconciliationSummary(output,data);
      if(data.warnings.length||data.distributed_warnings.length){
        output.append(node("h4","Ограничения прогноза"));
        for(const issue of data.warnings)output.append(node("p",liquidityWarnings[issue]??issue));
        for(const issue of data.distributed_warnings)output.append(node("p",issue.source.label+": "+(balanceWarnings[issue.code]??issue.code)));
      }
      if(data.excluded_accounts.length){
        output.append(node("h4","Недоступные счета"));
        table(output,["Счёт","Остаток"],data.excluded_accounts.map(row=>[
          row.label,money({amount:row.balance,currency:row.currency})
        ]));
      }
    }catch(error){if(state.active()&&panel.isConnected)output.replaceChildren(node("p","Не удалось рассчитать ликвидность."));throw error;}
  }));
  panel.prepend(node("h3","Денежные потоки и ликвидность"),node("p","Фиксированный набор денежных счетов на дату факта. История — движения этих счетов, прогноз — оставшиеся явные планы. Долги и ценные бумаги не становятся деньгами автоматически; расходы проверяются раньше поступлений в тот же день. Счета и валюты не покрывают друг друга без реального перевода.","muted-copy"));
  const asOf=snapshot.on<snapshot.starts_on?snapshot.starts_on:snapshot.on>today()?today():snapshot.on;
  const shift=(day,delta)=>{const d=new Date(day+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+delta);return d.toISOString().slice(0,10);};
  const date=field(el,"as_of","Дата факта",{type:"date",value:asOf});date.min=snapshot.starts_on;date.max=today();
  const from=field(el,"from","История с",{type:"date",value:[snapshot.starts_on,shift(asOf,-30)].sort().at(-1)});
  from.min=snapshot.starts_on;
  const through=field(el,"through","Прогноз по",{type:"date",value:shift(asOf,90)});
  const select=field(el,"person_id","Чьи денежные счета",{options:[["","Мои счета"]],required:false});
  function limits(){
    const selected=select.value;
    select.replaceChildren(new Option("Мои счета",""));
    for(const row of snapshot.members.filter(row=>row.kind==="person"&&row.valid_from<=date.value&&(!row.valid_until||date.value<row.valid_until)))
      select.append(new Option(row.label,row.id));
    select.value=[...select.options].some(option=>option.value===selected)?selected:"";
    from.max=date.value;from.min=[snapshot.starts_on,shift(date.value,-366)].sort().at(-1);
    through.min=date.value;through.max=shift(date.value,366);
    if(from.value<from.min||from.value>date.value)from.value=from.min;
    if(through.value<date.value||through.value>through.max)through.value=shift(date.value,90);
  }
  date.addEventListener("change",limits);limits();
  el.append(button("Рассчитать ликвидность",null,"submit"));panel.append(output);parent.append(panel);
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
  graphPanel(parent,snapshot,relations,sourceName);
  balancePanel(parent,state,snapshot);
  liquidityPanel(parent,state,snapshot);
  scenarioPanel(parent,state,snapshot);
  timelinePanel(parent,state,snapshot);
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
