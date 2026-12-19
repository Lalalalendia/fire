// Dated OFZ forecast editor. Import is local; no quotes or payments are invented.
const MAX_FILE=2*1024*1024;
const groups={issue:["issues",3],flow:["flows",5],quote:["quotes",8],budget:["budgets",2]};
const issueId=value=>{
  if(!/^[A-Za-z0-9_.-]{1,64}$/.test(value??""))throw Error("Проверьте код выпуска.");
  return value;
};
function amount(value,scale=2){
  const text=String(value??"").trim().replace(/\s/g,"").replace(",",".");
  if(!new RegExp("^[0-9]+(?:\\.[0-9]{1,"+scale+"})?$").test(text))throw Error("Проверьте числовое значение: "+text);
  return text;
}
function integer(value,max){
  if(!/^[0-9]+$/.test(String(value??"")))throw Error("Требуется целое число.");
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n>max)throw Error("Целое число вне диапазона.");
  return n;
}
function date(value){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value??""))throw Error("Дата должна иметь формат ГГГГ-ММ-ДД.");
  const d=new Date(value+"T00:00:00Z");
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)throw Error("Несуществующая дата.");
  return value;
}
const rub=value=>({amount:amount(value),currency:"RUB"});
const cents=value=>{
  const [whole,fraction=""]=amount(value).split(".");
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"));
};
function lines(text,count){
  return String(text??"").replace(/^\uFEFF/,"").split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith("#")).map(line=>{
    const row=line.split(";").map(x=>x.trim());
    if(row.length!==count||row.some(x=>x===""))throw Error("Неверное число столбцов: "+line.slice(0,100));
    return row;
  });
}
function parse(v,c){
  if(c!=="RUB")throw Error("Сценарий ОФЗ рассчитывается в рублях.");
  const horizon=integer(v.horizon,600),start=date(v.start),issues=new Map();
  if(!horizon||!integer(v.loan_months,600))throw Error("Срок и горизонт должны быть положительными.");
  for(const [id,nominal,lot] of lines(v.issues,3)){
    issueId(id);
    if(issues.has(id)||issues.size===16||!integer(lot,100000)||cents(nominal)<=0n)throw Error("Проверьте выпуск, номинал или размер лота: "+id);
    issues.set(id,{id,nominal:rub(nominal),lot_size:integer(lot,100000),flows:[],quotes:[]});
  }
  const get=id=>{
    if(!issues.has(id))throw Error("Выпуск не объявлен: "+id);
    return issues.get(id);
  };
  for(const [id,day,coupon,redemption,tax] of lines(v.flows,5)){
    const i=get(id);
    if(i.flows.length>=1200||date(day)<=start||i.flows.some(x=>x.date===day))throw Error("Повтор, неверная дата или слишком много выплат: "+id);
    if(cents(tax)>cents(coupon)+cents(redemption)||cents(coupon)+cents(redemption)===0n)throw Error("Проверьте сумму выплаты и удержания.");
    i.flows.push({date:day,coupon_per_unit:rub(coupon),redemption_per_unit:rub(redemption),withholding_per_unit:rub(tax)});
  }
  for(const [id,month,clean,nkd,buyFee,saleCost,buy,sell] of lines(v.quotes,8)){
    const i=get(id),m=integer(month,600);
    if(!m||i.quotes.some(x=>x.month===m))throw Error("Повтор или неверный месяц котировки: "+id);
    i.quotes.push({month:m,clean_per_unit:rub(clean),accrued_per_unit:rub(nkd),buy_fee_per_lot:rub(buyFee),
      sale_cost_per_lot:rub(saleCost),buy_limit_lots:integer(buy,1000000),sell_limit_lots:integer(sell,1000000)});
  }
  for(const i of issues.values()){
    i.flows.sort((a,b)=>a.date.localeCompare(b.date));
    // Keep quotations in the editor; submit only months in the selected horizon.
    i.quotes=i.quotes.filter(quote=>quote.month<=horizon).sort((a,b)=>a.month-b.month);
    let remaining=cents(i.nominal.amount);
    for(const f of i.flows){
      if(remaining<=0n)throw Error("Выплата после полного погашения: "+i.id);
      remaining-=cents(f.redemption_per_unit.amount);
      if(remaining<0n)throw Error("Погашение больше номинала: "+i.id);
    }
    if(remaining!==0n)throw Error("Требуется полный график погашения: "+i.id);
  }
  const budget_changes=lines(v.budgets,2).map(([m,budget])=>({month:integer(m,horizon),budget:rub(budget)}));
  if(budget_changes.some(x=>!x.month)||new Set(budget_changes.map(x=>x.month)).size!==budget_changes.length)throw Error("Повтор или неверный месяц бюджета.");
  const share=cents(v.share);
  if(share>10000n)throw Error("Доля досрочного погашения — от 0 до 100%.");
  return {start,principal:rub(v.principal),annual_percent:amount(v.rate,8),
    loan_months:integer(v.loan_months,600),horizon_months:horizon,extra_budget:rub(v.extra),reserve:rub(v.reserve),
    mixed_share_bps:Number(share),allow_forced_sale:v.forced==="on",mixed_coupons_to_loan:v.coupon_to_loan==="on",
    issues:[...issues.values()],budget_changes};
}
function unpackCsv(text){
  const next={issues:"",flows:"",quotes:"",budgets:""};
  for(const line of text.replace(/^\uFEFF/,"").split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith("#"))){
    const [type,...cells]=line.split(";").map(x=>x.trim());
    const spec=Object.hasOwn(groups,type)?groups[type]:null;
    if(!spec||cells.length!==spec[1])throw Error("Неизвестный тип или число столбцов CSV: "+line.slice(0,100));
    next[spec[0]]+=(next[spec[0]]?"\n":"")+cells.join(";");
  }
  if(!next.issues)throw Error("В CSV нет объявленных выпусков.");
  return next;
}
function issRows(doc,name){
  const block=doc[name];
  if(!block||!Array.isArray(block.columns)||!Array.isArray(block.data)||block.data.length>1200)throw Error("Нет полной таблицы ISS: "+name);
  const columns=block.columns.map(x=>String(x).toLowerCase());
  if(new Set(columns).size!==columns.length)throw Error("Повтор столбцов ISS.");
  const cursor=doc[name+".cursor"];
  if(cursor){
    if(!Array.isArray(cursor.columns)||!Array.isArray(cursor.data)||cursor.data.length!==1)throw Error("Некорректный курсор ISS.");
    const keys=cursor.columns.map(x=>String(x).toUpperCase());
    const row=cursor.data[0],index=row[keys.indexOf("INDEX")],total=row[keys.indexOf("TOTAL")];
    if(!Number.isInteger(index)||!Number.isInteger(total)||index!==0||total!==block.data.length)throw Error("ISS: выгружены не все страницы "+name+".");
  }
  return block.data.map(row=>{
    if(!Array.isArray(row)||row.length!==columns.length)throw Error("Неверная строка ISS.");
    return Object.fromEntries(columns.map((key,i)=>[key,row[i]]));
  });
}
function unpackIss(text,values,id){
  issueId(id);
  const issue=lines(values.issues,3).find(row=>row[0]===id);
  if(!issue)throw Error("Сначала объявите выпуск с этим ISIN или SECID.");
  const doc=JSON.parse(text),start=date(values.start),flows=new Map();
  for(const [name,dayKey,slot] of [["coupons","coupondate",0],["amortizations","amortdate",1]]){
    const seen=new Set();
    for(const row of issRows(doc,name)){
      if(row.isin!==id&&row.secid!==id)throw Error("График ISS относится к другому выпуску.");
      const day=date(row[dayKey]);
      if(day<=start)continue;
      if(!["SUR","RUB"].includes(row.faceunit))throw Error("Валюта выплаты ISS не подтверждена как рубли.");
      if(row.value===null||row.value===undefined||row.value==="")throw Error("ISS: неизвестная сумма выплаты "+day+". Задайте сценарий вручную.");
      if(seen.has(day))throw Error("Повтор даты в таблице ISS: "+day);
      seen.add(day);
      const entry=flows.get(day)??["0","0","0"];
      entry[slot]=amount(row.value);
      flows.set(day,entry);
    }
  }
  if(!flows.size)throw Error("Нет будущих выплат ISS.");
  const total=[...flows.values()].reduce((s,x)=>s+cents(x[1]),0n);
  if(total!==cents(issue[1]))throw Error("График ISS неполный или остаток номинала неверен.");
  const existing=lines(values.flows,5).filter(row=>row[0]!==id).map(row=>row.join(";"));
  const added=[...flows].sort(([a],[b])=>a.localeCompare(b)).map(([day,values])=>[id,day,...values].join(";"));
  return {flows:[...existing,...added].join("\n")};
}
const exampleQuotes=Array.from({length:5},(_,i)=>["DEMO",i+1,950,0,1,1,1000,1000].join(";")).join("\n");
export function ofzTools({format,figures,notice,table,node}){
  const labels={prepay:"Досрочно",invest:"Инвестировать",accumulate_and_close:"Накопить и закрыть",mixed:"Смешанная"};
  const lazy=(title,headers,rows)=>{
    const panel=node("details","","panel table-panel");
    panel.append(node("summary",title));
    panel.addEventListener("toggle",()=>{
      if(panel.open&&panel.children.length===1)panel.append(table(title,headers,rows()).querySelector(".scroll"));
    });
    return panel;
  };
  function audit(path){
    const panel=node("details","","panel table-panel");
    panel.dataset.ofzPath=path.strategy;
    panel.append(node("summary",labels[path.strategy]+" · операции по месяцам"));
    const label=node("label","Месяц проверки");
    const select=document.createElement("select");
    select.setAttribute("aria-label","Месяц проверки "+labels[path.strategy]);
    select.append(...path.rows.map(r=>new Option(r.month+" · "+r.date,String(r.month))));
    select.value=String(path.rows.at(-1).month);
    const output=node("div","","stack");
    const render=()=>{
      const row=path.rows.find(r=>String(r.month)===select.value);
      output.replaceChildren(
        figures([["Получено из резерва",format(row.reserve_draw)],["Досрочно из купонов",format(row.coupon_prepayment)],
          ["Погашение из накоплений",format(row.payoff)],["Неуплаченные проценты",format(row.unpaid_interest)]]),
        table("Выплаты",["Дата","Выпуск","Бумаг","Купоны","Погашение","Удержание"],row.receipts.map(x=>[x.date,x.issue,x.units,format(x.coupon),format(x.redemption),format(x.withholding)])),
        table("Сделки",["Дата","Выпуск","Действие","Лоты","Чистая цена всего","НКД","Расходы","Поток"],row.trades.map(x=>[x.date,x.issue,x.sale?"Продажа":"Покупка",x.lots,format(x.clean),format(x.accrued),format(x.expenses),format(x.cash_amount)])),
        table("Позиции",["Выпуск","Бумаг","Остаток номинала","Рыночная оценка"],row.holdings.map(x=>[x.issue,x.units,format(x.remaining_nominal),format(x.market_value)])));
    };
    label.append(select);panel.append(label,output);
    panel.addEventListener("toggle",()=>{if(panel.open&&!output.children.length)render();});
    select.addEventListener("change",render);
    return panel;
  }
  return {"ofz-strategies":{
    rubOnly:true,
    fields:[
      ["start","Начало (дата остатка кредита)","date","2027-01-01"],
      ["principal","Остаток долга, ₽","text","6000000"],
      ["rate","Номинальная ставка кредита, %","text","6"],
      ["loan_months","Осталось платежей","text","360"],
      ["horizon","Горизонт, месяцев","text","24"],
      ["extra","Дополнительный бюджет в месяц, ₽","text","15000"],
      ["reserve","Отдельный денежный резерв, ₽","text","0"],
      ["share","Доля досрочно в смешанном варианте, %","text","50"],
      ["forced","Разрешить вынужденную продажу","checkbox",false],
      ["coupon_to_loan","Чистые купоны смешанного варианта направлять в ипотеку","checkbox",false],
      ["issues","Выпуски · код;текущий номинал ₽;бумаг в лоте (DEMO — условная бумага)","textarea","DEMO;1000;1",true],
      ["flows","Полный график · код;дата;купон ₽/бумагу;погашение ₽/бумагу;удержание ₽/бумагу","textarea","DEMO;2027-07-01;50;0;0\nDEMO;2028-01-01;50;0;0\nDEMO;2028-07-01;50;0;0\nDEMO;2029-01-01;50;1000;0",true],
      ["quotes","Сценарные цены · код;месяц;чистая цена ₽/бумагу;НКД ₽/бумагу;покупка ₽/лот;расход продажи ₽/лот;лимит покупки лотов;лимит продажи лотов","textarea",exampleQuotes,true],
      ["budgets","Потеря дохода · месяц;весь доступный бюджет ₽ в этом месяце","textarea","",true],
    ],
    input:parse,
    render(r){
      const summary=table("Четыре стратегии",["Стратегия","Закрытие, мес.","Первый дефицит","Дата оценки","Долг","Деньги","Резерв","Рыночная оценка","Доступно для закрытия","Чистый капитал"],
        r.paths.map(p=>{const x=p.rows.at(-1);return [labels[p.strategy],p.closed_month??"—",p.first_shortfall??"—",x.date,format(x.debt),format(x.cash),format(x.reserve),format(x.market_value),format(x.liquidation_available),format(x.net_worth)];}));
      summary.dataset.ofzSummary="";
      return [
        figures([["Обычный платёж",format(r.scheduled_payment)],["Общий бюджет",format(r.normal_budget)]]),
        notice("Прогноз, не сделка. Котировки после горизонта остаются в редакторе и не участвуют в расчёте. Цены не заполняются автоматически. Пропущенная котировка означает неизвестную оценку; остаток номинала не является доступной выручкой. При первом дефиците путь останавливается; сравнение разных дат некорректно. Купоны в день платежа поступают после него."),
        summary,
        ...r.paths.flatMap(p=>[
          lazy(labels[p.strategy]+" · график",["Дата","Бюджет","Проценты","Обязательный платёж","Досрочно","Из купонов","Полное погашение","Долг","Деньги","Резерв","Дефицит"],
            ()=>p.rows.map(x=>[x.date,format(x.budget),format(x.interest),format(x.paid),format(x.extra_payment),format(x.coupon_prepayment),format(x.payoff),format(x.debt),format(x.cash),format(x.reserve),format(x.shortfall)])),
          audit(p),
        ]),
      ];
    },
  }};
}
// An explicit price scenario, never an exchange quote or an NKD forecast.
function monthDate(start,month){
  const d=new Date(start+"T00:00:00Z"),day=d.getUTCDate();
  d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+month);
  const end=new Date(d);end.setUTCMonth(end.getUTCMonth()+1,0);
  d.setUTCDate(Math.min(day,end.getUTCDate()));
  return date(d.toISOString().slice(0,10));
}
function mountQuoteRepeat(form,fields,node){
  const group=fields.querySelector('[data-row-editor="quotes"]')?.closest("details.calc-record-group");
  if(!group)return;
  const panel=node("details","","calc-row-editor");
  panel.id="ofz-repeat-quotes";
  panel.append(node("summary","Повторить сценарную цену на период"),
    node("p","Копирует выбранную цену, НКД, комиссии и лимиты. Только для незаполненных месяцев. Это допущение, а не прогноз рыночных цен или НКД.","calc-subtitle"));
  const grid=node("div","","calc-field-grid");
  const sourceLabel=node("label","Исходная котировка");
  const source=document.createElement("select");source.id="ofz-repeat-source";sourceLabel.append(source);
  const firstLabel=node("label","С месяца");
  const first=document.createElement("input");first.id="ofz-repeat-first";first.type="number";first.min="1";first.max="600";first.value="1";firstLabel.append(first);
  const lastLabel=node("label","По месяц включительно");
  const last=document.createElement("input");last.id="ofz-repeat-last";last.type="number";last.min="1";last.max="600";last.value="1";lastLabel.append(last);
  sourceLabel.classList.add("calc-wide");grid.append(sourceLabel,firstLabel,lastLabel);
  const action=node("button","Заполнить пропуски","secondary");action.id="ofz-repeat-apply";action.type="button";
  const status=node("p","","calc-subtitle");status.id="ofz-repeat-status";status.setAttribute("role","status");
  function refresh(){
    const old=source.value;
    try{
      const data=lines(form.elements.quotes.value,8);
      source.replaceChildren(...data.map(row=>new Option(row[0]+" · месяц "+row[1]+" · цена "+row[2]+" ₽",JSON.stringify(row.slice(0,2)))));
      if([...source.options].some(o=>o.value===old))source.value=old;
      action.disabled=!data.length;
    }catch{source.replaceChildren();action.disabled=true;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open)refresh();});
  source.addEventListener("focus",refresh);
  form.elements.quotes.addEventListener("input",refresh);
  // Editing copy controls alone does not change the calculation.
  grid.addEventListener("input",e=>e.stopPropagation());
  action.addEventListener("click",()=>{
    status.removeAttribute("data-error");
    try{
      const v=Object.fromEntries(new FormData(form)),model=parse(v,"RUB"),rows=lines(v.quotes,8);
      const [id,sourceMonth]=JSON.parse(source.value);
      const template=rows.find(row=>row[0]===id&&row[1]===sourceMonth);
      if(!template)throw Error("Исходная котировка отсутствует. Выберите её заново.");
      const issue=model.issues.find(i=>i.id===id);
      if(!issue)throw Error("Выпуск не найден.");
      const from=integer(first.value,model.horizon_months),to=integer(last.value,model.horizon_months);
      if(!from||to<from)throw Error("Проверьте диапазон месяцев.");
      const maturity=issue.flows.at(-1).date;
      if(monthDate(model.start,to)>=maturity)throw Error("Диапазон включает дату погашения или более поздние даты.");
      const existing=new Set(rows.filter(r=>r[0]===id).map(r=>Number(r[1])));
      const added=[];
      for(let m=from;m<=to;m++){
        if(!existing.has(m))added.push([id,String(m),...template.slice(2)].join(";"));
      }
      const next=[v.quotes.trim(),...added].filter(Boolean).join("\n");
      parse({...v,quotes:next},"RUB");
      if(added.length){form.elements.quotes.value=next;form.elements.quotes.dispatchEvent(new Event("input",{bubbles:true}));}
      status.textContent="Добавлено котировок: "+added.length+". Уже заполненные месяцы сохранены.";
    }catch(error){status.dataset.error="";status.textContent=error.message;}
  });
  panel.append(grid,action,status);group.insertBefore(panel,group.querySelector("[data-row-editor]"));refresh();
}
export function mountOfzImport(form,fields,{node,getRevision,isCurrent}){
  const panel=node("details","","panel");
  panel.append(node("summary","Импорт выпусков и графиков"));
  const hint=node("p","CSV UTF-8: строки issue;..., flow;..., quote;..., budget;... в форматах полей выше. JSON ISS: купоны и амортизация одного объявленного выпуска. Неизвестные выплаты отклоняются. Удержания из ISS не импортируются (0 — учебное допущение), цены заполняются отдельно. Проверьте полноту графика и валюту. Импорт заменяет соответствующие поля, но не запускает расчёт.");
  const idLabel=node("label","ISIN или SECID для JSON ISS");
  const id=document.createElement("input");id.type="text";id.maxLength=64;id.id="ofz-iss-id";idLabel.append(id);
  const label=node("label","Локальный файл CSV или JSON (до 2 МБ)");
  const file=document.createElement("input");file.type="file";file.accept=".csv,.txt,.json";file.id="ofz-import-file";label.append(file);
  const status=node("p","");status.id="ofz-import-status";status.setAttribute("role","status");
  const save=node("button","Скачать CSV текущих выпусков","secondary");save.type="button";save.id="ofz-export-csv";
  const values=()=>Object.fromEntries(new FormData(form));
  save.addEventListener("click",()=>{
    try{
      const v=values();parse(v,"RUB");
      const content="# OFZ scenario v1; values in RUB\n"+Object.entries(groups).flatMap(([type,[name,count]])=>lines(v[name],count).map(row=>[type,...row].join(";"))).join("\n");
      const url=URL.createObjectURL(new Blob(["\uFEFF"+content],{type:"text/csv;charset=utf-8"}));
      const link=document.createElement("a");link.href=url;link.download="ofz-scenario.csv";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(error){status.dataset.error="";status.textContent=error.message;}
  });
  file.addEventListener("change",async()=>{
    const source=file.files[0];if(!source)return;
    const revision=getRevision(),v=values(),selectedId=id.value.trim();
    status.removeAttribute("data-error");status.textContent="Проверяем файл…";
    try{
      if(source.size>MAX_FILE)throw Error("Файл больше 2 МБ.");
      const text=await source.text();
      const json=source.name.toLowerCase().endsWith(".json");
      const next=json?unpackIss(text,v,selectedId):unpackCsv(text);
      parse({...v,...next},"RUB");
      if(!isCurrent()||revision!==getRevision())return;
      for(const [name,value] of Object.entries(next))form.elements[name].value=value;
      form.dispatchEvent(new Event("input",{bubbles:true}));
      status.textContent=json?"График ISS импортирован. Удержания равны 0; проверьте данные и задайте цены.":"CSV импортирован. Проверьте параметры и нажмите «Рассчитать».";
    }catch(error){
      if(isCurrent()&&revision===getRevision()){status.dataset.error="";status.textContent=error.message;}
    }finally{file.value="";}
  });
  panel.append(hint,idLabel,label,save,status);
  fields.append(panel);
  mountQuoteRepeat(form,fields,node);
}
