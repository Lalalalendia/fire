import {el,button,money,fmt,decimal,integer,day,today,cabinet,table,cents,minorText} from "./bond-ui-common.js";
// Saved mortgage scenarios use the same portfolio without posting any transactions.
export function mountSavedMortgage(getPortfolio,run){
  const panel=el("details","","stack");panel.id="bond-mortgage";
  panel.append(el("summary","Ипотека и облигации — стратегии и обратный расчёт"));
  const body=el("div","","stack"),fields={},assumptions=el("div","","stack"),sourceView=el("div","","stack"),resultView=el("div","","stack");
  sourceView.id="bond-mortgage-source";resultView.id="bond-mortgage-result";
  let snapshot=null,portfolioKey=null,loaded=false,loanRows=[];
  const selectedCandidates=new Map();
  let libraryRows=[],libraryNext=null;
  const coverageOut=el("div","","stack");coverageOut.id="bond-coverage-result";
  const targetOut=el("div","","stack");targetOut.id="bond-target-result";
  const targetPanel=el("details","","stack");targetPanel.id="bond-target";
  targetPanel.append(el("summary","Капитал для полного закрытия ипотеки"));
  const candidateList=el("div","","stack");
  const coveragePanel=el("details","","stack");coveragePanel.id="bond-coverage";
  coveragePanel.append(el("summary","Обратный расчёт покрытия ипотеки"));
  function field(key,title,type="text",value="",choices=[]){
    const l=el("label",title),n=el(type==="select"?"select":"input");n.id="bond-mortgage-"+key;
    if(type==="select")n.append(...choices.map(([v,t])=>new Option(t,v)));
    else n.type=type;
    if(type==="checkbox"){
      n.checked=value===true;l.className="inline-field";l.replaceChildren(n,el("span",title));
    }else{n.value=value;l.append(n);}
    fields[key]=n;return l;
  }
  function clear(){
    snapshot=null;sourceView.replaceChildren();assumptions.replaceChildren();resultView.replaceChildren();
    coverageOut.replaceChildren();targetOut.replaceChildren();calculate.disabled=true;coverageButton.disabled=true;targetButton.disabled=true;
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
  function renderCandidates(){
    candidateList.replaceChildren();
    for(const [id,name] of selectedCandidates){
      const row=el("div","","stack");
      row.append(el("p",name),button("bond-candidate-remove-"+id,"Убрать выпуск",()=>{
        selectedCandidates.delete(id);renderCandidates();clear();
      }));
      candidateList.append(row);
    }
    const select=fields.candidate;
    const previous=select.value;
    select.replaceChildren(new Option("Выберите выпуск из справочника",""),...libraryRows
      .filter(r=>!r.archived&&!selectedCandidates.has(r.id))
      .map(r=>new Option(r.definition.name+" · v"+r.revision,r.id)));
    select.value=previous;
    if(!select.value)select.value="";
    moreCandidates.hidden=!libraryNext;
  }
  async function loadCandidates(append=false){
    const data=await cabinet("/bonds"+(append&&libraryNext?"?after="+encodeURIComponent(libraryNext):""));
    libraryRows=append?[...libraryRows,...data.bonds]:data.bonds;
    libraryNext=data.next_after;renderCandidates();
  }
  function addCandidate(){
    const row=libraryRows.find(r=>r.id===fields.candidate.value&&!r.archived);
    if(!row)return;
    if(selectedCandidates.size>=16)throw Error("Не более 16 дополнительных выпусков.");
    selectedCandidates.set(row.id,row.definition.name);renderCandidates();clear();
  }
  const editors=[];
  function makeCandidateEditor(section,d,index){
    const box=el("div","","stack"),pick=el("input");
    pick.type="checkbox";pick.id="bond-coverage-pick-"+index;
    const label=el("label","","inline-field");
    label.append(pick,el("span",d.archived?"Выпуск в архиве — только существующие позиции":"Включить выпуск в корзину новых покупок"));pick.disabled=d.archived;
    const controls=el("div","","stack");controls.hidden=true;
    function control(key,title,value=""){
      const l=el("label",title),n=el("input");n.type="text";n.id="bond-coverage-"+key+"-"+index;n.value=value;l.append(n);controls.append(l);return n;
    }
    const lots=control("lots","Лотов на шаг корзины","1"),
      max=control("max","Максимум доступных лотов"),
      price=control("price","Чистая цена на бумагу, ₽ (пусто — неизвестна)"),
      nkd=control("nkd","НКД на бумагу, ₽ (укажите 0, если нет)"),
      fee=control("fee","Общая комиссия покупки выпуска, ₽ (укажите 0, если нет)");
    pick.addEventListener("change",()=>{controls.hidden=!pick.checked;});
    box.append(label,controls);section.append(box);
    return {pick,lots,max,price,nkd,fee};
  }
  function renderSource(source){
    sourceView.replaceChildren(el("p","Дата исходного остатка договора: "+source.loan.issued_on+" · дата сценария: "+source.as_of+" · "+source.loan_label),
      el("p","Остаток основного долга: "+fmt(source.opening_principal)+" · начисленные проценты: "+fmt(source.opening_accrued_interest)+" · сверено дат платежей: "+source.verified_payment_dates),
      el("p","Портфель: "+source.portfolio_label+" · v"+source.portfolio_revision+"; кредит v"+source.loan_revision),
      el("p","Сценарий продолжает исходный договор после сверенных платежей. Первый будущий платёж включает проценты за весь период от предыдущего расчёта банка."));
    const names=new Map(source.definitions.map(d=>["bond:"+d.id,d.definition.name]));
    if(source.holdings.length)sourceView.append(table(["Выпуск","Количество","Валюта"],source.holdings.map(h=>[names.get(h.instrument)??"Выпуск без названия из справочника",h.quantity,h.currency])));
    else sourceView.append(el("p","На эту дату нет облигаций."));
    if(source.cash_accounts.length)sourceView.append(table(["Денежный счёт","Остаток на дату"],source.cash_accounts.map(r=>[r.broker_account,fmt(r.balance)])));
    for(const [name,ccy] of source.unbound_accounts)sourceView.append(el("p",name+" · "+ccy+": остаток неизвестен."));
    if(source.other_positions)sourceView.append(el("p","Других позиций вне облигаций: "+source.other_positions+". Их исключение требует явного выбора."));
    if(source.margin_linked)sourceView.append(el("p","Маржинальный портфель не поддерживается в этой редакции."));
    assumptions.replaceChildren();editors.length=0;
    for(const [index,d] of source.definitions.entries()){
      const section=el("details","","stack"),qLabel=el("label","Котировки: месяц;цена за бумагу;НКД за бумагу;комиссия за лот;расход продажи за лот;лимит покупки лотов;лимит продажи лотов"),
        q=el("textarea"),taxLabel=el("label","Удержания"),tax=el("select"),taxRowsLabel=el("label","Дата;удержание на бумагу"),taxRows=el("textarea");
      section.append(el("summary",d.definition.name+" · v"+d.revision));q.placeholder="1;950;10;0;0;100;100";qLabel.append(q);
      tax.append(new Option("До налогов — удержания не моделируются","before_tax"),new Option("Явные удержания по датам","explicit"));
      taxLabel.append(tax);taxRowsLabel.append(taxRows);taxRowsLabel.hidden=true;
      tax.addEventListener("change",()=>{taxRowsLabel.hidden=tax.value!=="explicit";});
      section.append(el("p","Без котировки в месяце покупка и продажа недоступны; рыночная оценка может быть неизвестной."),qLabel,taxLabel,taxRowsLabel);
      const purchase=makeCandidateEditor(section,d,index);
      assumptions.append(section);editors.push({instrument:"bond:"+d.id,q,tax,taxRows,...purchase});
    }
    fields.bond_only.parentElement.hidden=!source.other_positions;
    fields.bond_only.checked=false;fields.reserve.value="0";
    fields.include_cash.checked=true;
    calculate.disabled=source.margin_linked;coverageButton.disabled=source.margin_linked;targetButton.disabled=source.margin_linked;
  }
  async function loadSource(){
    clear();if(!fields.loan.value)throw Error("Выберите кредит.");
    const p=path(),loan=fields.loan.value;
    const date=day(fields.start.value);
    const candidates=[...selectedCandidates.keys()].sort().join(",");
    snapshot=await cabinet(p+"?loan="+encodeURIComponent(loan)+"&as_of="+encodeURIComponent(date)+"&candidates="+encodeURIComponent(candidates));renderSource(snapshot.source);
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
      candidates:snapshot.source.candidate_ids,extra_budget:m("extra","дополнительный бюджет"),reserve:m("reserve","резерв"),
      mixed_share_bps:uint(f.share.value,"доля досрочного погашения (б.п.)",10000),
      include_cash:f.include_cash.checked,allow_bond_only:f.bond_only.checked,allow_forced_sale:f.forced.checked,
      mixed_coupons_to_loan:f.coupons.checked,issues:editors.map(e=>({instrument:e.instrument,quotes:quotes(e.q.value),
        withholding:e.tax.value==="explicit"?{kind:"explicit",per_payment:withholding(e.taxRows.value)}:{kind:"before_tax"}}))});
    showResult(response);
  }
  function coverageStatus(status){
    return ({already_met:"Цель уже достигнута",goal_met:"Цель достигнута",limited:"Ограничение бюджета или количества",
      unknown_price_for_budget:"Неизвестна цена при заданном бюджете",unreachable_in_basket:"Цель недостижима этой корзиной"})[status]??status;
  }
  function showCoverage(response){
    const result=response.result,r=result.primary;
    const names=new Map(snapshot.source.definitions.map(d=>["bond:"+d.id,d.definition.name]));
    const name=key=>names.get(key)??key;
    coverageOut.replaceChildren(el("h3","Результат обратного расчёта"),el("p",coverageStatus(r.status)+" · "+r.as_of+" — "+r.through),
      el("p","Платежи ипотеки: "+fmt(r.total_mortgage_payments)+" · целевая сумма купонов: "+fmt(r.target_coupon_total)),
      el("p","Стоимость дополнительной покупки: "+fmt(r.purchase_cost)+" · остаток отдельного бюджета: "+(fields.coverage_budget.value.trim()?fmt(r.budget_remaining):"бюджет не ограничен")),
      el("p","Размер корзины: "+r.selected_steps+" шагов; требуется "+(r.required_steps??"недостижимо")+"; доступно "+r.available_steps+"."),
      table(["Показатель","До покупки","После покупки"],[
        ["Чистые купоны",fmt(r.before.net_coupon),fmt(r.after.net_coupon)],
        ["Возврат номинала",fmt(r.before.net_redemption),fmt(r.after.net_redemption)],
        ["Недостаток купонов",fmt(r.before.coupon_gap),fmt(r.after.coupon_gap)],
        ["Дополнительные деньги для ликвидности и резерва",fmt(r.before.additional_cash_required),fmt(r.after.additional_cash_required)],
        ["Первая дата дефицита",r.before.first_deficit??"—",r.after.first_deficit??"—"],
        ["Суммарное покрытие",r.before.coupon_total_met?"Да":"Нет",r.after.coupon_total_met?"Да":"Нет"],
        ["Своевременное покрытие",r.before.timing_met?"Да":"Нет",r.after.timing_met?"Да":"Нет"]
      ]));
    if(r.purchases.length)coverageOut.append(table(["Выпуск","Лоты","Бумаги","Стоимость"],r.purchases.map(p=>[name(p.instrument),p.lots,p.quantity,fmt(p.cost)])));
    else coverageOut.append(el("p","Дополнительная покупка не выбрана."));
    if(r.impossible_date)coverageOut.append(el("p","Дата, которую дополнительная покупка этой корзины не может обеспечить: "+r.impossible_date+"."));
    coverageOut.append(el("p",r.direct_full_cash_verified===true?"Проверка полным прямым денежным сценарием пройдена (включая возврат номинала).":
      r.direct_full_cash_verified===false?"Прямой денежный сценарий выявил разрыв в месяце "+r.direct_first_shortfall+".":"Прямая проверка недоступна: исходных денег недостаточно для резерва."));
    const alternatives=[
      ...result.alternatives.map(a=>({...a,key:a.instrument,label:name(a.instrument),basket:[{instrument:a.instrument,lots_per_step:1}]})),
      ...(result.ratio_alternatives??[]).map(a=>({...a,label:a.basket.map(p=>name(p.instrument)+" × "+p.lots_per_step).join(" + ")}))
    ];
    if(alternatives.length){
      coverageOut.append(el("h3","Проверенные альтернативы"),
        table(["Вариант","Цель","Стоимость","Недостаток купонов","Доп. деньги"],[
          ["Фиксированная корзина",r.after.goal_met?"Да":"Нет",fmt(r.purchase_cost),fmt(r.after.coupon_gap),fmt(r.after.additional_cash_required)],
          ...alternatives.map(a=>[a.label,a.result?(a.result.goal_met?"Да":"Нет"):a.error,
            fmt(a.result?.purchase_cost),fmt(a.result?.coupon_gap),fmt(a.result?.additional_cash_required)])
        ]),el("p",result.cheapest_known?"Наименьшая известная стоимость среди достигших цели проверенных вариантов: "+
          (result.cheapest_known==="fixed"?"фиксированная корзина":alternatives.find(a=>a.key===result.cheapest_known)?.label??result.cheapest_known)+". Это не глобальный оптимум.":"Нет достигшего цели варианта с известной стоимостью."));
      for(const [index,a] of alternatives.entries()){
        if(!a.result)continue;
        coverageOut.append(button("bond-coverage-variant-"+index,"Показать полный расчёт: "+a.label,()=>run(async()=>{
          const parts=new Map(a.basket.map(p=>[p.instrument,p.lots_per_step]));
          for(const editor of editors){
            editor.pick.checked=parts.has(editor.instrument);
            editor.pick.dispatchEvent(new Event("change",{bubbles:true}));
            if(editor.pick.checked)editor.lots.value=String(parts.get(editor.instrument));
          }
          fields.compare_singles.checked=false;fields.compare_ratios.checked=false;
          await calculateCoverage();
        })));
      }
    }
    const detail=el("div","","stack"),select=el("select"),label=el("label","Датированный календарь"),pageLabel=el("p");
    select.append(new Option("После покупки","after"),new Option("До покупки","before"));label.append(select);let page=0;
    const previous=button("bond-coverage-prev","Предыдущие 12 дат",()=>{page--;render();});
    const next=button("bond-coverage-next","Следующие 12 дат",()=>{page++;render();});
    function render(){
      const rows=r[select.value].calendar.days;
      page=Math.max(0,Math.min(page,Math.max(0,Math.ceil(rows.length/12)-1)));
      pageLabel.textContent=rows.length?"Даты "+(page*12+1)+"–"+Math.min(rows.length,(page+1)*12)+" из "+rows.length:"Нет событий.";
      previous.disabled=page===0;next.disabled=(page+1)*12>=rows.length;
      detail.replaceChildren(table(["Дата","События","Остаток до","Минимум внутри дня","Остаток после"],rows.slice(page*12,(page+1)*12)
        .map(row=>[row.date,row.events.map(e=>e.label+": "+(e.direction==="out"?"−":"+")+fmt(e.amount)).join("; "),fmt(row.opening),fmt(row.lowest),fmt(row.closing)])));
    }
    select.addEventListener("change",()=>{page=0;render();});
    coverageOut.append(label,pageLabel,previous,next,detail);render();
    coverageOut.append(el("p","Это расчётный сценарий, не сделка. Покупки требуют отдельного внешнего капитала; деньги портфеля не расходуются дважды."));
  }
  async function calculateCoverage(){
    coverageOut.replaceChildren();if(!snapshot)throw Error("Загрузите исходные данные.");
    const f=fields,m=(raw,label)=>money(decimal(raw,label),"RUB");
    const percent=decimal(f.coverage_percent.value,"доля покрытия");
    if(!/^\d+(?:\.\d{1,2})?$/.test(percent)||Number(percent)>100)throw Error("Укажите покрытие от 0 до 100% с точностью до 0,01%.");
    const basket=editors.filter(e=>e.pick.checked).map(e=>{
      if(!e.price.value.trim()&&(e.nkd.value.trim()||e.fee.value.trim()))throw Error("Цена выпуска неизвестна: оставьте все три поля стоимости пустыми.");
      return {instrument:e.instrument,lots_per_step:integer(e.lots.value,"лотов на шаг",1000000),max_lots:uint(e.max.value,"доступные лоты",1000000),
        price:e.price.value.trim()?{clean_per_unit:m(e.price.value,"цена"),accrued_per_unit:m(e.nkd.value,"НКД"),commission:m(e.fee.value,"комиссия")}:null};
    });
    const data=await cabinet(path().replace(/bond-mortgage$/,"bond-coverage"),{loan:f.loan.value,as_of:snapshot.source.as_of,
      token:snapshot.token,candidates:snapshot.source.candidate_ids,horizon_months:integer(f.horizon.value,"горизонт",600),
      coverage_bps:Math.round(Number(percent)*100),goal:f.coverage_goal.value,reserve:m(f.reserve.value,"резерв"),
      include_cash:f.include_cash.checked,allow_bond_only:f.bond_only.checked,include_redemption_for_timing:f.coverage_redemption.checked,
      compare_singles:f.compare_singles.checked,compare_ratios:f.compare_ratios.checked,purchase_budget:f.coverage_budget.value.trim()?m(f.coverage_budget.value,"бюджет покупки"):null,
      issues:editors.map(e=>({instrument:e.instrument,quotes:[],withholding:e.tax.value==="explicit"?{kind:"explicit",per_payment:withholding(e.taxRows.value)}:{kind:"before_tax"}})),
      basket});
    showCoverage(data);
  }
  async function calculateTarget(){
    targetOut.replaceChildren();if(!snapshot)throw Error("Загрузите исходные данные.");
    const f=fields,m=(raw,label)=>money(decimal(raw,label),"RUB");
    const held=new Set(snapshot.source.holdings.map(h=>h.instrument));
    const data=await cabinet(path().replace(/bond-mortgage$/,"bond-target"),{
      loan:f.loan.value,as_of:snapshot.source.as_of,token:snapshot.token,candidates:snapshot.source.candidate_ids,
      target_month:integer(f.target_month.value,"номер целевого платежа",600),
      monthly_budget:m(f.target_budget.value,"полный месячный бюджет"),reserve:m(f.reserve.value,"резерв"),
      include_cash:f.include_cash.checked,allow_bond_only:f.bond_only.checked,
      issues:editors.map(e=>({instrument:e.instrument,quotes:held.has(e.instrument)?quotes(e.q.value):[],
        withholding:held.has(e.instrument)&&e.tax.value==="explicit"?{kind:"explicit",per_payment:withholding(e.taxRows.value)}:{kind:"before_tax"}}))
    });
    const r=data.result;
    targetOut.replaceChildren(el("h3","Капитал к дате закрытия"),el("p","Целевая дата: "+r.target_date+" · "+r.target_month+"-й будущий платёж"),
      el("p",r.baseline_ready?"При заданных условиях цель достижима без дополнительных денег.":"Заданных денег недостаточно для цели."),
      table(["Показатель","Значение"],[
        ["Ипотечные платежи до цели включительно",fmt(r.scheduled_payments)],
        ["Долг для закрытия после целевого платежа",fmt(r.payoff)],
        ["Рыночная оценка оставшихся бумаг",fmt(r.market_value)],
        ["Доступная чистая сумма продажи",fmt(r.executable_sale)],
        ["Условные свободные деньги на дату",fmt(r.conditional_cash_at_target)],
        ["Условный дефицит для закрытия",fmt(r.conditional_payoff_gap)],
        ["Первая дата нехватки денег",r.first_deficit??"—"],
        ["Недостающий стартовый резерв",fmt(r.opening_reserve_gap)]
      ]),
      el("p","Два независимых варианта, а не суммы для сложения."),
      table(["Вариант","Дополнительные деньги сразу","Доплата в месяц","Всего дополнительных денег","Прямая проверка"],[
        ["Разовое вложение",fmt(r.initial.additional_initial_cash),fmt(r.initial.additional_monthly_cash),fmt(r.initial.additional_total_cash),r.initial.verified?"Пройдена":"Не пройдена"],
        ["Регулярные пополнения",r.monthly?fmt(r.monthly.additional_initial_cash):"Недоступно",r.monthly?fmt(r.monthly.additional_monthly_cash):"Не обеспечен стартовый резерв",r.monthly?fmt(r.monthly.additional_total_cash):"—",r.monthly?.verified?"Пройдена":"—"]
      ]),
      el("p","При раннем дефиците условный остаток на дату не является действительной траекторией. Только указанные котировки и лимиты дают исполнимую продажу; неизвестная оценка не заменяется нулём."),
      el("p","До цели не совершаются покупки, продажи и досрочные платежи. Резерв защищён. Расчёт не создаёт фактических операций."));
  }
  body.append(el("p","Расчёт использует сохранённый портфель и исходный остаток выбранного кредита. Средства считаются доступными для перевода между включёнными счетами. Операции не создаются."),
    field("loan","Кредит / ипотека","select","",[["","Выберите сохранённый кредит"]]),
    button("bond-mortgage-loans","Обновить список кредитов",()=>run(loadLoans)),
    field("start","Дата начала сценария","date"),
    field("candidate","Дополнительный выпуск (ещё не куплен)","select","",[["","Загрузите справочник"]]),
    button("bond-candidate-load","Загрузить справочник для сценария",()=>run(()=>loadCandidates())),
    candidateList); 
  const moreCandidates=button("bond-candidate-more","Следующие выпуски",()=>run(()=>loadCandidates(true)));moreCandidates.hidden=true;
  body.append(moreCandidates,button("bond-candidate-add","Добавить выпуск в сценарий",()=>run(async()=>addCandidate())),
    button("bond-mortgage-load","Загрузить исходные данные",()=>run(loadSource)),sourceView,
    field("horizon","Горизонт, месяцев","text","12"),field("extra","Дополнительный бюджет в месяц, ₽","text","0"),
    field("reserve","Резерв из включённых денег, ₽","text","0"),field("share","Доля досрочного погашения, б.п. (5000 = 50%)","text","5000"),
    field("include_cash","Включить свободные деньги брокерских счетов","checkbox",false),
    field("bond_only","Исключить другие ценные бумаги","checkbox",false),field("forced","Разрешить вынужденную продажу","checkbox",false),
    field("coupons","В смешанном варианте направлять купоны в ипотеку","checkbox",false),assumptions);
  const calculate=button("bond-mortgage-calculate","Сравнить стратегии",()=>run(compare));
  const coverageButton=button("bond-coverage-calculate","Рассчитать необходимую покупку",()=>run(calculateCoverage));
  coverageButton.disabled=true;
  coveragePanel.append(el("p","Выберите выпуски для покупки в настройках выше. Если ни один выпуск не выбран, рассчитывается дефицит текущего портфеля. Бюджет покупки — отдельные деньги, не остаток счёта."),
    field("coverage_percent","Целевая доля ипотечных платежей, %","text","100"),
    field("coverage_goal","Цель","select","both",[["both","Купоны за период и своевременное покрытие"],["coupon_total","Только купоны за период"],["timely","Только своевременное покрытие"]]),
    field("coverage_budget","Отдельный бюджет покупки, ₽ (пусто — без лимита)","text",""),
    field("coverage_redemption","Разрешить использование возврата номинала для ликвидности","checkbox",false),
    field("compare_singles","Сравнить также отдельные выпуски (до 4)","checkbox",false),
    field("compare_ratios","Проверить разные пропорции целых лотов (2–4 выпуска)","checkbox",false),coverageButton,coverageOut);
  const targetButton=button("bond-target-calculate","Рассчитать капитал к закрытию",()=>run(calculateTarget));
  targetButton.disabled=true;
  targetPanel.append(el("p","Цель на дату регулярного платежа после его исполнения. Используются только имеющиеся бумаги; для продажи укажите котировку и лимит в нужном месяце выше. Полный бюджет включает платёж по ипотеке."),
    field("target_month","Номер будущего платежа для закрытия","text","12"),field("target_budget","Полный внешний месячный бюджет, ₽","text",""),
    targetButton,targetOut);
  calculate.disabled=true;fields.bond_only.parentElement.hidden=true;body.append(calculate,resultView,coveragePanel,targetPanel);panel.append(body);
  fields.loan.addEventListener("change",()=>{setStart();clear();});
  fields.start.addEventListener("input",clear);
  body.addEventListener("input",event=>{
    if(resultView.contains(event.target)||coverageOut.contains(event.target)||targetOut.contains(event.target))return;
    resultView.replaceChildren();coverageOut.replaceChildren();targetOut.replaceChildren();
  });
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)run(loadLoans);});
  return {panel,refresh(kind){
    panel.hidden=kind!=="portfolio";const p=getPortfolio(),key=p?.id+":"+p?.revision;
    if(portfolioKey!==key){portfolioKey=key;selectedCandidates.clear();renderCandidates();clear();}
  }};
}
