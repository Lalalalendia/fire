// BOND-03: private definitions and read-only previews over the existing tools/portfolio.
const el=(tag,text="",className="")=>{
  const n=document.createElement(tag);n.textContent=text;if(className)n.className=className;return n;
};
const button=(id,label,fn)=>{
  const b=el("button",label,"secondary");b.type="button";b.id=id;b.addEventListener("click",fn);return b;
};
const money=(amount,currency)=>({amount,currency});
const fmt=m=>m==null?"Неизвестно":m.amount+" "+m.currency;
const decimal=(raw,label,optional=false)=>{
  const s=raw.trim().replace(",",".");
  if(optional&&!s)return null;
  if(!/^\d+(?:\.\d+)?$/.test(s))throw Error("Проверьте поле: "+label);
  return s;
};
const integer=(s,label,max)=>{
  if(!/^\d+$/.test(s)||Number(s)<1||Number(s)>max)throw Error("Проверьте поле: "+label);
  return Number(s);
};
const day=s=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw Error("Укажите дату.");
  return s;
};
const today=()=>new Date().toISOString().slice(0,10);
const nextYear=s=>{
  const d=new Date(day(s)+"T00:00:00Z");
  d.setUTCFullYear(d.getUTCFullYear()+1);
  return d.toISOString().slice(0,10);
};
async function request(path,body){
  const response=await fetch(path,body===undefined?undefined:{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
  });
  const result=await response.json().catch(()=>({}));
  if(response.status===401)throw Error("Для личного справочника войдите в кабинет.");
  if(response.status===409)throw Error("Исходные данные изменились. Загрузите их заново.");
  if(!response.ok)throw Error(result.error??("Ошибка HTTP "+response.status));
  return result;
}
const cabinet=(path,body)=>request("/api/v1/cabinet"+path,body);
const tool=(path,body)=>request("/api/v1/tools/"+path,body);
function table(headers,rows){
  const wrap=el("div","","scroll"),t=el("table"),head=el("thead"),tr=el("tr");
  for(const name of headers){const th=el("th",name);th.scope="col";tr.append(th);}
  head.append(tr);t.append(head);
  const body=el("tbody");
  for(const row of rows){
    const r=el("tr");
    row.forEach((value,i)=>{const td=el("td",String(value??"—"));td.dataset.columnLabel=headers[i];r.append(td);});
    body.append(r);
  }
  t.append(body);wrap.append(t);return wrap;
}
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
function cents(m){
  const [whole,fraction=""]=String(m.amount).split(".");
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0").slice(0,2));
}
function minorText(n,currency){return String(n/100n)+"."+String(n%100n).padStart(2,"0")+" "+currency;}
function forecastView(result){
  const p=result.projection, out=el("div","","stack");
  out.append(el("p","Прогноз сохранённого портфеля · версия "+result.portfolio_revision+" · "+p.as_of+" — "+p.through));
  out.append(el("p",p.complete?"График полон в рамках заданных условий.":"График неполный: показаны известные суммы; неизвестные не заменены нулём."));
  const totals=Object.values(p.known_coupon_by_currency).map(m=>"Купоны: "+fmt(m));
  totals.push(...Object.values(p.known_redemption_by_currency).map(m=>"Возврат номинала: "+fmt(m)));
  out.append(el("p",totals.join(" · ")||"Нет известных будущих выплат."));
  if(p.positions.length)out.append(table(["Инструмент","Количество","Статус"],p.positions.map(r=>[
    r.instrument,r.quantity,({complete:"Полный график",incomplete_schedule:"Неполный график",missing_definition:"Нет выпуска",
      invalid_quantity:"Недопустимое количество",currency_mismatch:"Другая валюта",invalid_terms:"Ошибка условий",matured_position:"Погашен по условиям; проверьте факты"})[r.status]??r.status
  ])));
  const months=new Map();
  for(const row of p.days){
    const month=row.date.slice(0,7),key=month+" "+row.currency;
    const r=months.get(key)??{month,currency:row.currency,coupon:0n,principal:0n,unknown:false};
    r.coupon+=cents(row.known_coupon);r.principal+=cents(row.known_redemption);
    r.unknown||=Boolean(row.unknown_coupon_positions||row.unknown_redemption_positions);months.set(key,r);
  }
  out.append(el("h3","Купонная лестница по месяцам"));
  if(months.size)out.append(table(["Месяц","Известные купоны","Известный номинал","Полнота"],
    [...months.values()].map(r=>[r.month,minorText(r.coupon,r.currency),minorText(r.principal,r.currency),r.unknown?"Неполные данные":"Известны выплаты"])));
  else out.append(el("p","Нет событий на выбранном горизонте."));
  out.append(el("h3","Календарь выплат"));
  if(p.days.length)out.append(table(["Дата","Купоны","Номинал","Неизвестные позиции"],p.days.map(r=>[
    r.date,fmt(r.known_coupon),fmt(r.known_redemption),r.unknown_coupon_positions+" / "+r.unknown_redemption_positions
  ])));
  out.append(el("h3","Свободные деньги на дату оценки"));
  for(const r of result.cash_accounts)out.append(el("p",r.broker_account+": "+fmt(r.balance)));
  for(const r of result.unbound_accounts)out.append(el("p",r.broker_account+" · "+r.currency+": остаток неизвестен"));
  if(!result.cash_accounts.length&&!result.unbound_accounts.length)out.append(el("p","Нет привязанных счетов или открытых позиций."));
  return out;
}
// Saved mortgage scenarios use the same portfolio without posting any transactions.
function mountSavedMortgage(getPortfolio,run){
  const panel=el("details","","stack");panel.id="bond-mortgage";
  panel.append(el("summary","Ипотека и облигации — четыре стратегии"));
  const body=el("div","","stack"),fields={},assumptions=el("div","","stack"),sourceView=el("div","","stack"),resultView=el("div","","stack");
  sourceView.id="bond-mortgage-source";resultView.id="bond-mortgage-result";
  let snapshot=null,portfolioKey=null,loaded=false,loanRows=[];
  function field(key,title,type="text",value="",choices=[]){
    const l=el("label",title),n=el(type==="select"?"select":"input");n.id="bond-mortgage-"+key;
    if(type==="select")n.append(...choices.map(([v,t])=>new Option(t,v)));
    else n.type=type;
    if(type==="checkbox")n.checked=value===true;
    else n.value=value;
    l.append(n);fields[key]=n;return l;
  }
  function clear(){
    snapshot=null;sourceView.replaceChildren();assumptions.replaceChildren();resultView.replaceChildren();calculate.disabled=true;
  }
  function path(){
    const p=getPortfolio();if(!p?.id||!p.revision)throw Error("Сначала сохраните портфель.");
    return "/portfolios/"+encodeURIComponent(p.id)+"/bond-mortgage";
  }
  async function loadLoans(){
    const rows=await cabinet("/bond-mortgage-loans");loanRows=rows;
    const previous=fields.loan.value;
    fields.loan.replaceChildren(new Option("Выберите сохранённый кредит",""),
      ...rows.map(r=>new Option(r.label+" · "+r.balance_on+" · "+fmt(r.principal),r.id)));
    fields.loan.value=previous;
    if(!fields.loan.value)fields.loan.value="";
    loaded=true;setStart();clear();
  }
  function setStart(){
    const loan=loanRows.find(r=>r.id===fields.loan.value),p=getPortfolio();
    if(!loan){fields.start.value="";return;}
    const evaluated=p?.input?.as_of;
    fields.start.value=evaluated&&evaluated>=loan.balance_on&&evaluated<=today()?evaluated:loan.balance_on;
  }
  function uint(s,label,max){
    if(!/^\d+$/.test(s)||Number(s)>max)throw Error("Проверьте поле: "+label);
    return Number(s);
  }
  function quotes(raw){
    return raw.split("\n").map(x=>x.trim()).filter(Boolean).map(line=>{
      const parts=line.split(";").map(x=>x.trim());
      if(parts.length!==7)throw Error("Котировка: месяц;цена;НКД;комиссия покупки;расход продажи;лимит покупки;лимит продажи.");
      const [month,clean,nkd,buy,sell,bl,sl]=parts;
      const m=(s,label)=>money(decimal(s,label),"RUB");
      return {month:integer(month,"месяц котировки",600),clean_per_unit:m(clean,"цена"),accrued_per_unit:m(nkd,"НКД"),
        buy_fee_per_lot:m(buy,"комиссия покупки"),sale_cost_per_lot:m(sell,"расход продажи"),
        buy_limit_lots:uint(bl,"лимит покупки",1000000),sell_limit_lots:uint(sl,"лимит продажи",1000000)};
    });
  }
  function withholding(raw){
    const result={};
    for(const line of raw.split("\n").map(x=>x.trim()).filter(Boolean)){
      const parts=line.split(";").map(x=>x.trim());
      if(parts.length!==2)throw Error("Удержание: дата;сумма на одну бумагу.");
      const [date,amount]=parts;day(date);
      if(Object.hasOwn(result,date))throw Error("Повтор даты удержания.");
      result[date]=money(decimal(amount,"удержание"),"RUB");
    }
    return result;
  }
  const editors=[];
  function renderSource(source){
    sourceView.replaceChildren(el("p","Дата исходного остатка договора: "+source.loan.issued_on+" · дата сценария: "+source.as_of+" · "+source.loan_label),
      el("p","Остаток основного долга: "+fmt(source.opening_principal)+" · начисленные проценты: "+fmt(source.opening_accrued_interest)+" · сверено дат платежей: "+source.verified_payment_dates),
      el("p","Портфель: "+source.portfolio_label+" · v"+source.portfolio_revision+"; кредит v"+source.loan_revision),
      el("p","Сценарий продолжает исходный договор после сверенных платежей. Первый будущий платёж включает проценты за весь период от предыдущего расчёта банка."));
    const names=new Map(source.definitions.map(d=>["bond:"+d.id,d.definition.name]));
    if(source.holdings.length)sourceView.append(table(["Выпуск","Количество","Валюта"],source.holdings.map(h=>[names.get(h.instrument)??h.instrument,h.quantity,h.currency])));
    else sourceView.append(el("p","На эту дату нет облигаций."));
    if(source.cash_accounts.length)sourceView.append(table(["Денежный счёт","Остаток на дату"],source.cash_accounts.map(r=>[r.broker_account,fmt(r.balance)])));
    for(const [name,ccy] of source.unbound_accounts)sourceView.append(el("p",name+" · "+ccy+": остаток неизвестен."));
    if(source.other_positions)sourceView.append(el("p","Других позиций вне облигаций: "+source.other_positions+". Их исключение требует явного выбора."));
    if(source.margin_linked)sourceView.append(el("p","Маржинальный портфель не поддерживается в этой редакции."));
    assumptions.replaceChildren();editors.length=0;
    for(const d of source.definitions){
      const section=el("details","","stack"),qLabel=el("label","Котировки: месяц;цена за бумагу;НКД за бумагу;комиссия за лот;расход продажи за лот;лимит покупки лотов;лимит продажи лотов"),
        q=el("textarea"),taxLabel=el("label","Удержания"),tax=el("select"),taxRowsLabel=el("label","Дата;удержание на бумагу"),taxRows=el("textarea");
      section.append(el("summary",d.definition.name+" · v"+d.revision));q.placeholder="1;950;10;0;0;100;100";qLabel.append(q);
      tax.append(new Option("До налогов — удержания не моделируются","before_tax"),new Option("Явные удержания по датам","explicit"));
      taxLabel.append(tax);taxRowsLabel.append(taxRows);taxRowsLabel.hidden=true;
      tax.addEventListener("change",()=>{taxRowsLabel.hidden=tax.value!=="explicit";});
      section.append(el("p","Без котировки в месяце покупка и продажа недоступны; рыночная оценка может быть неизвестной."),qLabel,taxLabel,taxRowsLabel);
      assumptions.append(section);editors.push({instrument:"bond:"+d.id,q,tax,taxRows});
    }
    fields.bond_only.parentElement.hidden=!source.other_positions;
    fields.bond_only.checked=false;fields.reserve.value="0";
    fields.include_cash.checked=true;
    calculate.disabled=source.margin_linked;
  }
  async function loadSource(){
    clear();if(!fields.loan.value)throw Error("Выберите кредит.");
    const p=path(),loan=fields.loan.value;
    const date=day(fields.start.value);
    snapshot=await cabinet(p+"?loan="+encodeURIComponent(loan)+"&as_of="+encodeURIComponent(date));renderSource(snapshot.source);
  }
  function showResult(response){
    const r=response.result,labels={prepay:"Досрочное погашение",invest:"Инвестирование",accumulate_and_close:"Накопление до закрытия",mixed:"Смешанная"};
    resultView.replaceChildren(el("h3","Сравнение четырёх стратегий"),
      el("p","Начальный денежный остаток: "+fmt(response.included_cash)+" · из него резерв: "+fmt(response.reserve)),
      el("p","Общий базовый месячный бюджет: "+fmt(r.normal_budget)+". При кассовом разрыве путь прекращается; конечный капитал сравним только на одном горизонте."),
      table(["Стратегия","Закрытие (месяц)","Разрыв (месяц)","Последняя дата","Долг","Деньги","Капитал"],
        r.paths.map(p=>{const x=p.rows.at(-1);return [labels[p.strategy],p.closed_month??"—",p.first_shortfall??"—",x?.date??"—",fmt(x?.debt),fmt(x?.cash),fmt(x?.net_worth)];})));
    const detail=el("div","","stack"),select=el("select"),label=el("label","Помесячный расчёт"),pageLabel=el("p");let page=0;
    select.append(...r.paths.map((p,i)=>new Option(labels[p.strategy],String(i))));label.append(select);
    const previous=button("bond-mortgage-prev","Предыдущие 12 месяцев",()=>{page--;render();});
    const next=button("bond-mortgage-next","Следующие 12 месяцев",()=>{page++;render();});
    function render(){
      const rows=r.paths[Number(select.value)].rows;page=Math.max(0,Math.min(page,Math.max(0,Math.ceil(rows.length/12)-1)));
      pageLabel.textContent="Месяцы "+(page*12+1)+"–"+Math.min(rows.length,(page+1)*12)+" из "+rows.length;
      previous.disabled=page===0;next.disabled=(page+1)*12>=rows.length;
      detail.replaceChildren(table(["Дата","Платёж","Проценты","Досрочно","Долг","Непогашенные проценты","Деньги","Резерв","Ликвидность","Капитал"],
        rows.slice(page*12,(page+1)*12).map(x=>[x.date,fmt(x.paid),fmt(x.interest),
          minorText(cents(x.extra_payment)+cents(x.coupon_prepayment)+cents(x.payoff),"RUB"),fmt(x.debt),fmt(x.unpaid_interest),fmt(x.cash),fmt(x.reserve),fmt(x.liquidation_available),fmt(x.net_worth)])));
    }
    select.addEventListener("change",()=>{page=0;render();});
    resultView.append(label,pageLabel,previous,next,detail);render();
  }
  async function compare(){
    resultView.replaceChildren();if(!snapshot)throw Error("Загрузите исходные данные.");
    const f=fields,m=(k,label)=>money(decimal(f[k].value,label),"RUB");
    const response=await cabinet(path(),{loan:f.loan.value,as_of:snapshot.source.as_of,token:snapshot.token,horizon_months:integer(f.horizon.value,"горизонт",600),
      extra_budget:m("extra","дополнительный бюджет"),reserve:m("reserve","резерв"),
      mixed_share_bps:uint(f.share.value,"доля досрочного погашения (б.п.)",10000),
      include_cash:f.include_cash.checked,allow_bond_only:f.bond_only.checked,allow_forced_sale:f.forced.checked,
      mixed_coupons_to_loan:f.coupons.checked,issues:editors.map(e=>({instrument:e.instrument,quotes:quotes(e.q.value),
        withholding:e.tax.value==="explicit"?{kind:"explicit",per_payment:withholding(e.taxRows.value)}:{kind:"before_tax"}}))});
    showResult(response);
  }
  body.append(el("p","Расчёт использует сохранённый портфель и исходный остаток выбранного кредита. Средства считаются доступными для перевода между включёнными счетами. Операции не создаются."),
    field("loan","Кредит / ипотека","select","",[["","Выберите сохранённый кредит"]]),
    button("bond-mortgage-loans","Обновить список кредитов",()=>run(loadLoans)),
    field("start","Дата начала сценария","date"),button("bond-mortgage-load","Загрузить исходные данные",()=>run(loadSource)),sourceView,
    field("horizon","Горизонт, месяцев","text","12"),field("extra","Дополнительный бюджет в месяц, ₽","text","0"),
    field("reserve","Резерв из включённых денег, ₽","text","0"),field("share","Доля досрочного погашения, б.п. (5000 = 50%)","text","5000"),
    field("include_cash","Включить свободные деньги брокерских счетов","checkbox",false),
    field("bond_only","Исключить другие ценные бумаги","checkbox",false),field("forced","Разрешить вынужденную продажу","checkbox",false),
    field("coupons","В смешанном варианте направлять купоны в ипотеку","checkbox",false),assumptions);
  const calculate=button("bond-mortgage-calculate","Сравнить стратегии",()=>run(compare));
  calculate.disabled=true;fields.bond_only.parentElement.hidden=true;body.append(calculate,resultView);panel.append(body);
  fields.loan.addEventListener("change",()=>{setStart();clear();});
  fields.start.addEventListener("input",clear);
  body.addEventListener("input",()=>resultView.replaceChildren());
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)run(loadLoans);});
  return {panel,refresh(kind){
    panel.hidden=kind!=="portfolio";const p=getPortfolio(),key=p?.id+":"+p?.revision;
    if(portfolioKey!==key){portfolioKey=key;clear();}
  }};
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
    fields.issue.replaceChildren(new Option("Новый выпуск",""),...rows.map(r=>new Option(r.definition.name+(r.archived?" · Архив":"")+" · v"+r.revision,r.id)));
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
    use.hidden=!selected||selected.archived||form.elements.selected_tool.value!=="portfolio";
  }
  async function save(archived=selected?.archived??false,storedOnly=false){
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
  controls.append(more,button("bond-new","Новый выпуск",()=>{if(!busy)fresh();}));
  fields.issue.addEventListener("change",()=>run(async()=>{
    const id=fields.issue.value;
    if(!id){fresh();return;}
    try{selected=await cabinet("/bonds/"+encodeURIComponent(id));}catch(e){options();throw e;}
    newId=null;setDefinition(selected.definition);options();
    msg.textContent="Загружена версия "+selected.revision;
  }));
  definition.append(el("h3","Условия выпуска"),field("name","Название"),field("code","ISIN / код (необязательно)"),
    field("currency","Валюта","select","RUB",["RUB","BYN","KZT","USD","EUR"].map(c=>[c,c])),
    field("nominal","Остаток номинала на бумагу"),field("nominal_on","Дата известного номинала","date"),
    field("maturity","Дата погашения","date"),field("lot","Бумаг в лоте"),
    field("mode","График","select","regular",[["regular","Регулярные купоны"],["manual","Ручной график"]]),
    field("coupon_mode","Вид купона","select","fixed_amount",[["fixed_amount","Сумма за выплату"],["annual_rate","Годовая ставка (%)"]]),
    field("coupon","Купон (сумма или ставка)"),field("per_year","Выплат в год для расчёта ставки"),
    field("unit","Интервал","select","months",[["months","Месяцы"],["days","Дни"]]),field("interval","Длина интервала"),
    field("last_coupon","Дата последнего купона (необязательно)","date"),field("accrual_start","Начало известного начисления НКД (необязательно)","date"),
    field("manual","Ручные выплаты: дата;купон;номинал. ? — неизвестно.","textarea"),
    field("overrides","Исправления: дата;купон;номинал или дата;удалить","textarea"));
  const archive=button("bond-archive","В архив",()=>run(()=>save(true,true)));
  const restore=button("bond-restore","Восстановить",()=>run(()=>save(false,true)));
  const use=button("bond-use","Выбрать сохранённый выпуск в редакторе портфеля",()=>{
    if(!selected||selected.archived||form.elements.selected_tool.value!=="portfolio")return;
    const input=document.getElementById("portfolio-instrument"),ccy=document.getElementById("portfolio-trade-currency");
    if(!input||!ccy)return;input.value=selected.instrument;ccy.value=selected.definition.nominal.currency;
    input.dispatchEvent(new Event("input",{bubbles:true}));ccy.dispatchEvent(new Event("change",{bubbles:true}));
    document.getElementById("portfolio-trade-editor").scrollIntoView({block:"start"});input.focus({preventScroll:true});
  });
  definition.append(button("bond-save","Сохранить выпуск",()=>run(()=>save())),archive,restore,use);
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
    const values={instrument:issue.instrument,"trade-currency":order.purchase_cost.currency,kind:"buy_total",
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
    field("clean","Чистая цена, %","text","100"),field("nkd","НКД на бумагу (пусто — по условиям)"),field("commission","Общая комиссия","text","0"),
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
          el("p","Доходность по графику: "+(p.annual_yield_percent??"—")+" %"));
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
        await loadForecast();msg.textContent="Денежный счёт привязан. Проводки не созданы.";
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
