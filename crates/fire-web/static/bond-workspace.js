import {bondYieldNote,el,button,money,fmt,decimal,integer,day,today,nextYear,cabinet,tool,table,cents,minorText,instrumentLabel,instrumentOption,rememberInstruments,rememberInstrumentDetails,displayDay} from "./bond-ui-common.js";
import {selectPortfolioIssue} from "./portfolio-editor.js";
import {mountSavedMortgage} from "./bond-mortgage-ui.js";
function paymentRows(raw,currency,overrides=false){
  return raw.split("\n").map(x=>x.trim()).filter(Boolean).map(line=>{
    const [date,coupon,principal,...extra]=line.split(";").map(x=>x.trim());
    if(extra.length||coupon===undefined)throw Error("Строка графика: дата;купон;номинал или дата;удалить.");
    day(date);
    if(overrides&&coupon==="удалить"&&principal===undefined)return {date,payment:null};
    if(principal===undefined)throw Error("Укажите купон и номинал; ? означает неизвестную выплату.");
    const amount=(s,label)=>s==="?"?null:money(decimal(s,label),currency);
    const amounts={coupon_per_unit:amount(coupon,"купон"),redemption_per_unit:amount(principal,"номинал")};
    return overrides?{date,payment:amounts}:{date,...amounts};
  });
}
function paymentText(row){
  const p=Object.hasOwn(row,"payment")?row.payment:row;
  return p==null?row.date+";удалить":[row.date,p.coupon_per_unit?.amount??"?",p.redemption_per_unit?.amount??"?"].join(";");
}
function forecastView(result){
  const p=result.projection, out=el("div","","stack calc-results");
  const omitted=result.positions_without_issue??[];
  out.append(el("p","Период: "+displayDay(p.as_of)+" — "+displayDay(p.through)));
  if(!p.positions.length&&!omitted.length)out.append(el("p","На дату оценки нет открытых позиций."));
  else if(p.complete)out.append(el("p","График выплат рассчитан по условиям всех открытых выпусков."));
  else out.append(el("p","Прогноз неполный: показаны только известные выплаты.","conditional"));
  if(omitted.length){
    out.append(el("p","Не вошли в прогноз: "+omitted.length+". Если это облигации, добавьте их выпуски в справочник и выберите их в операциях портфеля."));
    out.append(table(["Бумага","Счёт","Количество"],omitted.map(r=>[r.instrument,r.account,r.quantity])));
  }
  const totals=Object.values(p.known_coupon_by_currency).map(m=>"Купоны: "+fmt(m));
  totals.push(...Object.values(p.known_redemption_by_currency).map(m=>"Возврат номинала: "+fmt(m)));
  if(totals.length)out.append(el("p",totals.join(" · ")));
  if(p.positions.length)out.append(table(["Выпуск","Количество","Статус"],p.positions.map(r=>[
    instrumentLabel(r.instrument,result.instrument_names),r.quantity,({complete:"График известен",incomplete_schedule:"Не все выплаты известны",missing_definition:"Нет условий выпуска",
      invalid_quantity:"Проверьте количество",currency_mismatch:"Валюта позиции не совпадает с выпуском",invalid_terms:"Проверьте условия выпуска",matured_position:"Срок прошёл: проверьте, записано ли погашение"})[r.status]??"Статус неизвестен"
  ])));
  const months=new Map();
  for(const row of p.days){
    const month=row.date.slice(0,7),key=month+" "+row.currency;
    const r=months.get(key)??{month,currency:row.currency,coupon:0n,principal:0n,unknown:false};
    r.coupon+=cents(row.known_coupon);r.principal+=cents(row.known_redemption);
    r.unknown||=Boolean(row.unknown_coupon_positions||row.unknown_redemption_positions);months.set(key,r);
  }
  out.append(el("h3","Выплаты по месяцам"));
  if(months.size)out.append(table(["Месяц","Известные купоны","Известный номинал","Полнота"],
    [...months.values()].map(r=>[r.month.split("-").reverse().join("."),minorText(r.coupon,r.currency),minorText(r.principal,r.currency),r.unknown?"Неполные данные":"Известны выплаты"])));
  else out.append(el("p","Нет событий на выбранном горизонте."));
  out.append(el("h3","Календарь выплат"));
  if(p.days.length)out.append(table(["Дата","Купоны","Возврат номинала","Неизвестные купоны","Неизвестные погашения"],p.days.map(r=>[
    displayDay(r.date),fmt(r.known_coupon),fmt(r.known_redemption),r.unknown_coupon_positions,r.unknown_redemption_positions
  ])));
  out.append(el("h3","Свободные деньги на дату оценки"));
  for(const r of result.cash_accounts)out.append(el("p",r.broker_account+": "+fmt(r.balance)));
  for(const r of result.unbound_accounts)out.append(el("p",r.broker_account+" · "+r.currency+": остаток неизвестен"));
  if(!result.cash_accounts.length&&!result.unbound_accounts.length)out.append(el("p","Нет привязанных счетов или открытых позиций."));
  return out;
}
export function mountBondWorkspace(form,getPortfolio){
  const panel=el("details","","panel parameters stack");panel.id="bond-workspace";
  panel.append(el("summary","Справочник облигаций и календарь портфеля"));
  const body=el("fieldset","","stack");panel.append(body);
  const fields={};
  function field(id,title,type="text",value="",choices=[]){
    const l=el("label",title),n=el(type==="select"?"select":type==="textarea"?"textarea":"input");
    n.id="bond-"+id;
    if(type==="select")n.append(...choices.map(([v,t])=>new Option(t,v)));
    else if(type!=="textarea")n.type=type;
    n.value=value;l.append(n);fields[id]=n;return l;
  }
  const msg=el("p");msg.id="bond-workspace-status";msg.setAttribute("role","status");msg.setAttribute("aria-live","polite");
  const controls=el("div","","stack"),definition=el("div","","stack"),preview=el("div","","stack"),purchase=el("div","","stack"),forecast=el("div","","stack");
  const scheduleOut=el("div","","stack");scheduleOut.id="bond-schedule-output";
  const purchaseOut=el("div","","stack");purchaseOut.id="bond-purchase-output";
  const forecastOut=el("div","","stack");forecastOut.id="bond-forecast-output";
  let selected=null,newId=null,next=null,rows=[],busy=false,loaded=false,dirty=false,forecastContext=null;
  async function run(fn){
    if(busy)return;busy=true;body.disabled=true;msg.textContent="";msg.removeAttribute("data-error");
    try{await fn();}catch(e){msg.textContent=e.message;msg.setAttribute("data-error","");}
    finally{busy=false;body.disabled=false;}
  }
  function options(){
    rememberInstruments(Object.fromEntries(rows.map(r=>[r.instrument,r.definition.name])));
    rememberInstrumentDetails(Object.fromEntries(rows.map(r=>[r.instrument,{
      code:r.definition.external_code,currency:r.definition.nominal.currency,maturity:r.definition.maturity,archived:r.archived
    }])));
    document.getElementById("portfolio-trade-editor")?.dispatchEvent(new Event("bond-names"));
    fields.issue.replaceChildren(new Option("Новый выпуск",""),...rows.map(r=>new Option(instrumentOption(r.instrument,r.definition.name)+" · v"+r.revision,r.id)));
    fields.issue.value=selected?.id??"";
    more.hidden=!next;
  }
  async function loadList(append=false){
    const result=await cabinet("/bonds"+(append&&next?"?after="+encodeURIComponent(next):""));
    rows=append?[...rows,...result.bonds]:result.bonds;next=result.next_after;
    if(selected&&!rows.some(r=>r.id===selected.id))rows.unshift(selected);
    options();loaded=true;msg.textContent="Список выпусков обновлён.";
  }
  function setDefinition(d){
    const values={name:d.name,code:d.external_code??"",currency:d.nominal.currency,nominal:d.nominal.amount,
      nominal_on:d.nominal_on,maturity:d.maturity,lot:String(d.lot_size),accrual_start:d.accrual_start??"",
      mode:d.terms.kind,manual:d.terms.payments?.map(paymentText).join("\n")??"",
      overrides:d.overrides?.map(paymentText).join("\n")??"",coupon_mode:d.terms.coupon?.kind??"fixed_amount",
      coupon:d.terms.coupon?.amount?.amount??d.terms.coupon?.percent??"50",per_year:String(d.terms.coupon?.payments_per_year??2),
      unit:d.terms.interval?.unit??"months",interval:String(d.terms.interval?.count??6),last_coupon:d.terms.last_coupon??"",
      as_of:d.nominal_on,settlement:d.nominal_on};
    for(const [key,value] of Object.entries(values))fields[key].value=value;
    dirty=false;sync();clearPreviews();
  }
  function fresh(){
    selected=null;newId=null;const start=form.elements.as_of?.value||today();
    setDefinition({name:"",nominal:money("1000","RUB"),nominal_on:start,maturity:nextYear(start),lot_size:1,
      terms:{kind:"regular",coupon:{kind:"fixed_amount",amount:money("50","RUB")},interval:{unit:"months",count:6}}});
    options();
  }
  function readDefinition(){
    const v=k=>fields[k].value, c=v("currency");
    const amount=(k,label)=>money(decimal(v(k),label),c);
    const d={name:v("name").trim(),external_code:v("code").trim()||null,nominal:amount("nominal","номинал"),
      nominal_on:day(v("nominal_on")),maturity:day(v("maturity")),lot_size:integer(v("lot"),"размер лота",100000),
      accrual_start:v("accrual_start")||null,overrides:paymentRows(v("overrides"),c,true)};
    if(!d.name)throw Error("Введите название выпуска.");
    d.terms=v("mode")==="manual"?{kind:"manual",payments:paymentRows(v("manual"),c)}:{
      kind:"regular",interval:{unit:v("unit"),count:integer(v("interval"),"интервал",18300)},
      coupon:v("coupon_mode")==="annual_rate"?{kind:"annual_rate",percent:decimal(v("coupon"),"ставка"),payments_per_year:integer(v("per_year"),"выплат в год",366)}:
        {kind:"fixed_amount",amount:amount("coupon","купон")},last_coupon:v("last_coupon")||null
    };
    return d;
  }
  function clearPreviews(){scheduleOut.replaceChildren();purchaseOut.replaceChildren();}
  function sync(){
    const regular=fields.mode.value==="regular";
    for(const key of ["coupon_mode","coupon","unit","interval","last_coupon"])fields[key].parentElement.hidden=!regular;
    fields.per_year.parentElement.hidden=!regular||fields.coupon_mode.value!=="annual_rate";
    fields.manual.parentElement.hidden=regular;
    archive.hidden=!selected||selected.archived;restore.hidden=!selected||!selected.archived;
    discard.hidden=!dirty;
    use.hidden=!selected||selected.archived||form.elements.selected_tool.value!=="portfolio";
  }
  function preserve(){
    if(!dirty)return false;
    fields.issue.value=selected?.id??"";
    msg.textContent="Сначала сохраните изменения выпуска или явно сбросьте черновик.";
    return true;
  }
  async function save(archived=selected?.archived??false,storedOnly=false){
    if(storedOnly&&preserve())return;
    const d=storedOnly?selected.definition:readDefinition();
    const id=selected?.id??(newId??=crypto.randomUUID());
    const result=await cabinet("/bonds",{id,revision:selected?.revision,definition:d,archived});
    selected={id,revision:result.revision,definition:d,archived,instrument:result.instrument};
    rows=[selected,...rows.filter(r=>r.id!==id)];newId=null;dirty=false;options();sync();clearPreviews();
    if(storedOnly)setDefinition(d);
    msg.textContent="Выпуск сохранён · версия "+result.revision+(archived?" · Архив":"");
  }
  controls.append(field("issue","Личный справочник","select","",[]),button("bond-load","Загрузить / обновить список",()=>run(()=>loadList())));
  const more=button("bond-more","Следующие выпуски",()=>run(()=>loadList(true)));more.hidden=true;
  controls.append(more,button("bond-new","Новый выпуск",()=>{if(!busy&&!preserve())fresh();}));
  fields.issue.addEventListener("change",()=>run(async()=>{
    const id=fields.issue.value;
    if(preserve())return;
    if(!id){fresh();return;}
    try{selected=await cabinet("/bonds/"+encodeURIComponent(id));}catch(e){options();throw e;}
    newId=null;setDefinition(selected.definition);options();
    msg.textContent="Загружена версия "+selected.revision;
  }));
  definition.append(el("h3","Условия выпуска"),field("name","Название"),field("code","ISIN / код (необязательно)"),
    field("currency","Валюта","select","RUB",["RUB","BYN","KZT","USD","EUR"].map(c=>[c,c])),
    field("nominal","Сколько номинала осталось вернуть за одну облигацию"),field("nominal_on","На какую дату известен этот остаток","date"),
    field("maturity","Дата погашения","date"),field("lot","Бумаг в лоте"),
    field("mode","График","select","regular",[["regular","Регулярные купоны"],["manual","Ручной график"]]),
    field("coupon_mode","Вид купона","select","fixed_amount",[["fixed_amount","Сумма за выплату"],["annual_rate","Годовая ставка (%)"]]),
    field("coupon","Купон (сумма или ставка)"),field("per_year","Выплат в год для расчёта ставки"),
    field("unit","Единица интервала","select","months",[["months","Месяцы"],["days","Дни"]]),field("interval","Через сколько дней или месяцев платят купон"),
    field("last_coupon","Дата последнего купона (необязательно)","date"),field("accrual_start","Начало начисления купонного дохода (необязательно)","date"),
    field("manual","Ручные выплаты: дата;купон;номинал. ? — неизвестно.","textarea"),
    field("overrides","Исправления: дата;купон;номинал или дата;удалить","textarea"));
  const discard=button("bond-discard","Сбросить черновик",()=>{
    if(busy||!dirty)return;
    if(selected)setDefinition(selected.definition);else fresh();
    msg.textContent="Изменения черновика сброшены.";
  });
  const archive=button("bond-archive","В архив",()=>run(()=>save(true,true)));
  const restore=button("bond-restore","Восстановить",()=>run(()=>save(false,true)));
  const use=button("bond-use","Выбрать сохранённый выпуск в редакторе портфеля",()=>{
    if(!selected||selected.archived||form.elements.selected_tool.value!=="portfolio")return;
    const input=document.getElementById("portfolio-instrument"),ccy=document.getElementById("portfolio-trade-currency");
    if(!input||!ccy)return;selectPortfolioIssue(input,selected.instrument);ccy.value=selected.definition.nominal.currency;
    ccy.dispatchEvent(new Event("change",{bubbles:true}));
    document.getElementById("portfolio-trade-editor").scrollIntoView({block:"start"});input.focus({preventScroll:true});
  });
  definition.append(button("bond-save","Сохранить выпуск",()=>run(()=>save())),discard,archive,restore,use);
  definition.addEventListener("input",()=>{dirty=true;sync();clearPreviews();});
  definition.addEventListener("change",()=>{dirty=true;sync();clearPreviews();});
  preview.append(el("h3","График по условиям (не факты)"),field("as_of","Дата расчёта графика","date"),
    button("bond-preview","Построить график",()=>run(async()=>{
      const s=await tool("bond-schedule",{definition:readDefinition(),as_of:day(fields.as_of.value)});
      scheduleOut.replaceChildren(el("p",(s.complete?"График полон":"График неполный")+" · НКД на бумагу: "+fmt(s.accrued_coupon_per_unit)),
        el("p","Известные купоны: "+fmt(s.known_coupon_total_per_unit)+" · Известный номинал: "+fmt(s.known_redemption_total_per_unit)),
        table(["Дата","Купон","Номинал","Остаток номинала"],s.payments.map(p=>[p.date,fmt(p.coupon_per_unit),fmt(p.redemption_per_unit),fmt(p.remaining_nominal)])));
    })),scheduleOut);
  function sizeMode(){
    const budget=fields.order_mode.value==="budget";
    fields.quantity.parentElement.hidden=budget;
    fields.budget.parentElement.hidden=!budget;
  }
  function transfer(order,snapshot,issue){
    if(dirty||selected?.id!==issue.id||selected?.revision!==issue.revision||selected.archived)
      throw Error("Сохраните актуальные условия и повторите расчёт покупки.");
    if(form.elements.selected_tool.value!=="portfolio")throw Error("Откройте редактор портфеля.");
    const account=document.getElementById("portfolio-account");
    if(!account?.value.trim())throw Error("Укажите брокерский счёт в редакторе портфеля.");
    selectPortfolioIssue(document.getElementById("portfolio-instrument"),issue.instrument);
    const values={"trade-currency":order.purchase_cost.currency,kind:"buy_total",
      "trade-date":snapshot.settlement,quantity:String(order.quantity),price:order.consideration.amount,fee:order.commission.amount};
    for(const [key,value] of Object.entries(values)){
      const n=document.getElementById("portfolio-"+key);n.value=value;
      n.dispatchEvent(new Event("input",{bubbles:true}));n.dispatchEvent(new Event("change",{bubbles:true}));
    }
    document.getElementById("portfolio-add-trade").click();
    const status=document.getElementById("portfolio-editor-status");
    if(status.hasAttribute("data-error"))throw Error(status.textContent);
    msg.textContent="Покупка добавлена в черновик. Денежный журнал не изменён.";
    purchaseOut.replaceChildren(el("p","Покупка перенесена. Для повторной покупки выполните новый расчёт."));
  }
  purchase.append(el("h3","Предварительный расчёт покупки"),field("settlement","Дата покупки","date"),
    field("order_mode","Как рассчитать покупку","select","quantity",[["quantity","По количеству"],["budget","На заданный бюджет"]]),
    field("quantity","Количество бумаг","text","1"),field("budget","Бюджет покупки","text","10000"),
    field("clean","Цена без накопленного купона, % от номинала","text","100"),field("nkd","Накопленный купонный доход (НКД) за бумагу. Если пусто, рассчитаем."),field("commission","Общая комиссия","text","0"),
    button("bond-purchase-preview","Рассчитать покупку",()=>run(async()=>{
      purchaseOut.replaceChildren();
      const d=readDefinition(),snapshot={definition:d,settlement:day(fields.settlement.value),
        clean_price_percent:decimal(fields.clean.value,"цена"),commission:money(decimal(fields.commission.value,"комиссия"),d.nominal.currency),
        accrued_coupon_per_unit:fields.nkd.value.trim()?money(decimal(fields.nkd.value,"НКД"),d.nominal.currency):null};
      const size=fields.order_mode.value==="budget"?{kind:"budget",budget:money(decimal(fields.budget.value,"бюджет"),d.nominal.currency)}:
        {kind:"quantity",quantity:integer(fields.quantity.value,"количество",1000000)};
      const order=await tool("bond-order",{...snapshot,size});
      purchaseOut.replaceChildren(el("p","Стоимость покупки: "+fmt(order.purchase_cost)),
        el("p","Бумаг: "+order.quantity+" · Лотов: "+order.lots),
        el("p","Чистая стоимость: "+fmt(order.clean_price)+" · НКД: "+fmt(order.accrued_coupon)+" · Комиссия: "+fmt(order.commission)));
      if(order.budget_remaining)purchaseOut.append(el("p","Остаток бюджета: "+fmt(order.budget_remaining)));
      if(order.quantity_limit_reached)purchaseOut.append(el("p","Достигнут лимит расчёта количества; возможны дополнительные покупки."));
      if(!order.quantity){purchaseOut.append(el("p","Бюджета недостаточно для целого лота."));return;}
      try{
        const {valuation:p}=await tool("bond-purchase-preview",{...snapshot,quantity:order.quantity});
        purchaseOut.append(el("p","Купоны: "+fmt(p.coupon_total)+" · Возврат номинала: "+fmt(p.redemption_total)),
          el("p","Доходность по графику: "+(p.annual_yield_percent===null
            ?"не рассчитана. "+bondYieldNote(p):p.annual_yield_percent+" %")));
      }catch(e){purchaseOut.append(el("p","Доходность недоступна: "+e.message));}
      if(selected&&!dirty&&!selected.archived&&form.elements.selected_tool.value==="portfolio"){
        const issue={...selected};
        purchaseOut.append(button("bond-transfer","Добавить покупку в черновик",()=>run(async()=>transfer(order,snapshot,issue))));
      }else purchaseOut.append(el("p","Для переноса сохраните актуальный выпуск и откройте портфель."));
    })),purchaseOut);
  sizeMode();
  fields.order_mode.addEventListener("change",sizeMode);
  preview.addEventListener("input",()=>scheduleOut.replaceChildren());purchase.addEventListener("input",()=>purchaseOut.replaceChildren());
  async function loadForecast(){
    forecastOut.replaceChildren();
    const p=getPortfolio();if(!p?.id||!p.revision)throw Error("Сначала сохраните портфель.");
    const result=await cabinet("/portfolios/"+encodeURIComponent(p.id)+"/bond-income?through="+encodeURIComponent(day(fields.through.value)));
    if(result.portfolio_revision!==p.revision)throw Error("Портфель изменился. Откройте его заново.");
    forecastOut.replaceChildren(forecastView(result));
    if(!result.unbound_accounts.length)return;
    const accounts=await cabinet("/accounts");
    const bind=el("div","","stack");bind.append(el("h3","Привязать свободные деньги"));
    for(const [i,row] of result.unbound_accounts.entries()){
      const available=accounts.filter(a=>a.kind==="cash"&&a.currency===row.currency&&!result.cash_accounts.some(b=>b.cash_account_id===a.id));
      const label=el("label",row.broker_account+" · "+row.currency),select=el("select");select.id="bond-cash-account-"+i;
      select.append(new Option("Выберите денежный счёт",""),...available.map(a=>new Option(a.label,a.id)));label.append(select);bind.append(label);
      const attach=button("bond-cash-bind-"+i,"Привязать счёт",()=>run(async()=>{
        if(!select.value)throw Error("Выберите денежный счёт.");
        const current=getPortfolio();
        if(current?.id!==p.id||current?.revision!==p.revision)throw Error("Портфель изменился. Обновите прогноз.");
        await cabinet("/portfolios/"+encodeURIComponent(p.id)+"/cash-account",{revision:p.revision,broker_account:row.broker_account,
          currency:row.currency,cash_account_id:select.value});
        await loadForecast();msg.textContent="Денежный счёт привязан. Записи в журнале не созданы.";
      }));
      attach.disabled=true;select.addEventListener("change",()=>{attach.disabled=!select.value;});bind.append(attach);
      if(!available.length)bind.append(el("p","Создайте отдельный денежный счёт в кабинете."));
    }
    forecastOut.append(bind);
  }
  forecast.append(el("h3","Прогноз сохранённого портфеля"),el("p","Изменения черновика не учитываются до сохранения."),
    field("through","До даты включительно","date"),
    button("bond-forecast","Обновить прогноз портфеля",()=>run(loadForecast)),forecastOut);
  fields.through.addEventListener("input",()=>forecastOut.replaceChildren());
  const mortgage=mountSavedMortgage(getPortfolio,run);
  body.append(msg,controls,definition,preview,purchase,forecast,mortgage.panel);form.closest(".calc-workspace").before(panel);
  fresh();
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)run(()=>loadList());});
  return ()=>{
    const kind=form.elements.selected_tool.value;panel.hidden=!["bond","portfolio"].includes(kind);
    forecast.hidden=kind!=="portfolio";sync();mortgage.refresh(kind);
    const p=getPortfolio(),start=p?.input?.as_of||form.elements.as_of?.value||today();
    const context=(p?.id??"draft")+":"+start;
    if(forecastContext!==context){fields.through.value=nextYear(start);forecastContext=context;}
    clearPreviews();
    forecastOut.replaceChildren();
  };
}
