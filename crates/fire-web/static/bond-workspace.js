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
  if(response.status===409)throw Error("Версия изменилась. Загрузите выпуск заново перед правкой.");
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
  let selected=null,newId=null,next=null,rows=[],busy=false,loaded=false;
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
    sync();clearPreviews();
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
    rows=[selected,...rows.filter(r=>r.id!==id)];newId=null;options();sync();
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
  definition.addEventListener("input",()=>{sync();clearPreviews();});
  definition.addEventListener("change",()=>{sync();clearPreviews();});
  preview.append(el("h3","График по условиям (не факты)"),field("as_of","Дата расчёта графика","date"),
    button("bond-preview","Построить график",()=>run(async()=>{
      const s=await tool("bond-schedule",{definition:readDefinition(),as_of:day(fields.as_of.value)});
      scheduleOut.replaceChildren(el("p",(s.complete?"График полон":"График неполный")+" · НКД на бумагу: "+fmt(s.accrued_coupon_per_unit)),
        el("p","Известные купоны: "+fmt(s.known_coupon_total_per_unit)+" · Известный номинал: "+fmt(s.known_redemption_total_per_unit)),
        table(["Дата","Купон","Номинал","Остаток номинала"],s.payments.map(p=>[p.date,fmt(p.coupon_per_unit),fmt(p.redemption_per_unit),fmt(p.remaining_nominal)])));
    })),scheduleOut);
  purchase.append(el("h3","Предварительный расчёт покупки"),field("settlement","Дата покупки","date"),field("quantity","Количество бумаг","text","1"),
    field("clean","Чистая цена, %","text","100"),field("nkd","НКД на бумагу (пусто — по условиям)"),field("commission","Общая комиссия","text","0"),
    button("bond-purchase-preview","Рассчитать покупку",()=>run(async()=>{
      const d=readDefinition(),v=await tool("bond-purchase-preview",{definition:d,settlement:day(fields.settlement.value),
        quantity:integer(fields.quantity.value,"количество",1000000),clean_price_percent:decimal(fields.clean.value,"цена"),
        commission:money(decimal(fields.commission.value,"комиссия"),d.nominal.currency),
        accrued_coupon_per_unit:fields.nkd.value.trim()?money(decimal(fields.nkd.value,"НКД"),d.nominal.currency):null});
      const p=v.valuation;
      purchaseOut.replaceChildren(el("p","Стоимость покупки: "+fmt(p.purchase_cost)),el("p","Купоны: "+fmt(p.coupon_total)+" · Возврат номинала: "+fmt(p.redemption_total)),
        el("p","Доходность по графику: "+(p.annual_yield_percent??"—")+" %"),el("p","Расчёт не создаёт сделку; фактическую цену укажите в редакторе портфеля."));
    })),purchaseOut);
  preview.addEventListener("input",()=>scheduleOut.replaceChildren());purchase.addEventListener("input",()=>purchaseOut.replaceChildren());
  forecast.append(el("h3","Прогноз сохранённого портфеля"),el("p","Изменения черновика не учитываются до сохранения."),
    field("through","До даты включительно","date"),
    button("bond-forecast","Обновить прогноз портфеля",()=>run(async()=>{
      forecastOut.replaceChildren();
      const p=getPortfolio();if(!p?.id||!p.revision)throw Error("Сначала сохраните портфель.");
      const result=await cabinet("/portfolios/"+encodeURIComponent(p.id)+"/bond-income?through="+encodeURIComponent(day(fields.through.value)));
      forecastOut.replaceChildren(forecastView(result));
    })),forecastOut);
  fields.through.addEventListener("input",()=>forecastOut.replaceChildren());
  body.append(msg,controls,definition,preview,purchase,forecast);form.closest(".calc-workspace").before(panel);
  fresh();
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)run(()=>loadList());});
  return ()=>{
    const kind=form.elements.selected_tool.value;panel.hidden=!["bond","portfolio"].includes(kind);
    forecast.hidden=kind!=="portfolio";sync();
    const start=getPortfolio()?.input?.as_of||form.elements.as_of?.value||today();
    if(!fields.through.value)fields.through.value=nextYear(start);
    forecastOut.replaceChildren();
  };
}
