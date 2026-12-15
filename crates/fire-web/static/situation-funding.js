import {node,field,button,form,fields,table,money,decimal,cents} from "./distributed-loan-controls.js";
import {formatMoney,metricGrid} from "./object-cards.js";

const fmt=formatMoney;
const eventNames={draw:"Выдача",statement_opening:"Исходный остаток (не выдача)",rate_change:"Изменение ставки",
  regular_payment:"Плановый платёж",prepayment:"Досрочный взнос",fee:"Комиссия",
  refinance_payoff:"Закрытие старого банка (внутреннее)",refinance_opening:"Новый договор (внутреннее)"};
const rateStatus={no_root:"Нет решения",non_conventional:"Неоднозначный тип денежных потоков",
  outside_supported_range:"За пределами расчёта",incomplete_history:"Нет истории выдачи"};
const percent=value=>{
  if(value===null||value===undefined)return "—";
  const rate=Number(value),roundedZero=Math.abs(rate)<0.00005?0:rate;
  return roundedZero.toLocaleString("ru-RU",{maximumFractionDigits:4})+"%";
};
const irr=row=>row.status==="unique"?percent(row.annual_percent):(rateStatus[row.status]??row.status);
const dateShift=(day,n)=>{const d=new Date(day+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
const NS="http://www.w3.org/2000/svg";
function svg(tag,attrs={},text){
  const element=document.createElementNS(NS,tag);
  for(const [name,value] of Object.entries(attrs))element.setAttribute(name,String(value));
  if(text!==undefined)element.textContent=text;return element;
}

function calendar(parent,projection){
  const section=node("section",undefined,"stack");section.dataset.fundingCalendar="";
  section.append(node("h4","Календарь финансирования"),node("p","Весь договорный график, включая прошлые расчётные даты. Это не журнал подтверждённых операций.","muted-copy"));
  const grid=node("div",undefined,"grid"),controls=node("div",undefined,"panel-heading"),output=node("div",undefined,"stack");
  const currency=field(grid,"funding_currency","Валюта",{options:projection.totals.map(r=>[r.currency,r.currency]),value:projection.totals[0].currency});
  const granularity=field(grid,"funding_period","Группировка",{options:[["events","По договорам"],["days","Дни"],["weeks","Недели"],["months","Месяцы"],["years","Годы"]],value:"months"});
  const names=new Map(projection.contracts.map(row=>[row.id,row.label]));
  section.append(grid,controls,output);parent.append(section);
  let page=0;
  function show(){
    const kind=granularity.value,c=currency.value;
    const rows=projection[kind].filter(row=>(row.currency??row.cash.currency)===c);
    const last=Math.max(0,Math.ceil(rows.length/50)-1);page=Math.min(page,last);
    const selected=rows.slice(page*50,(page+1)*50);
    controls.replaceChildren();output.replaceChildren();
    const prev=button("Предыдущие",()=>{page--;show();}),next=button("Следующие",()=>{page++;show();});
    prev.disabled=page===0;next.disabled=page===last;
    controls.append(prev,node("span","Страница "+(page+1)+" из "+(last+1)+" · "+rows.length+" записей"),next);
    if(kind==="events"){
      table(output,["Дата","Договор","Операция","Деньги","Изменение тела","Проценты","Комиссия","Дата по графику","Отсечка начисления"],selected.map(row=>[
        row.date,names.get(row.contract_id),eventNames[row.kind]??row.kind,fmt(row.cash),fmt(row.principal_change),fmt(row.interest_paid),fmt(row.fee),row.scheduled_on??"—",row.accrual_through??"—"
      ]));
    }else{
      table(output,["Период","Выдачи","Выплаты","Погашение тела","Проценты","Комиссии","Основной долг на конец","Средняя ставка","Тело: внутреннее закрытие","Проценты: внутреннее закрытие"],selected.map(row=>[
        row.date??row.period??(row.year+"-"+String(row.month).padStart(2,"0")),fmt(row.draws),fmt(row.payments),fmt(row.principal_paid),fmt(row.interest_paid),fmt(row.fees),fmt(row.closing_principal),percent(row.weighted_annual_percent),fmt(row.internal_principal_paid),fmt(row.internal_interest_paid)
      ]));
    }
  }
  for(const control of [currency,granularity])control.addEventListener("change",()=>{page=0;show();});show();
}
function chart(parent,projection){
  const section=node("section",undefined,"stack");section.dataset.fundingChart="";
  section.append(node("h4","Динамика"),node("p","Точки — расчётные итоги месяцев с событиями; отсутствие событий не означает новый платёж.","muted-copy"));
  const controls=node("div",undefined,"grid"),frame=node("div",undefined,"scroll");
  const currency=field(controls,"chart_currency","Валюта",{options:projection.totals.map(r=>[r.currency,r.currency]),value:projection.totals[0].currency});
  const metric=field(controls,"chart_metric","Показатель",{options:[["closing_principal","Основной долг"],["payments","Платежи"],["weighted_annual_percent","Средняя ставка"]],value:"closing_principal"});
  section.append(controls,frame);parent.append(section);
  function show(){
    const rows=projection.months.filter(r=>r.currency===currency.value),rate=metric.value==="weighted_annual_percent";
    const value=r=>rate?(r[metric.value]===null?null:Number(r[metric.value])):Number(r[metric.value].amount);
    const values=rows.map(value).filter(v=>v!==null);
    frame.replaceChildren();if(!values.length){frame.append(node("p","Нет данных."));return;}
    const max=Math.max(1,...values),width=640,height=235,left=84,right=626,top=18,bottom=195;
    const t=r=>r.year*12+r.month,first=t(rows[0]),last=t(rows.at(-1)),x=r=>left+(right-left)*(t(r)-first)/Math.max(1,last-first);
    const y=v=>bottom-(bottom-top)*v/max;
    const graphic=svg("svg",{viewBox:"0 0 "+width+" "+height,width,role:"img","aria-label":metric.options[metric.selectedIndex].text+" — "+currency.value});
    graphic.style.maxWidth="100%";graphic.style.height="auto";
    for(let i=0;i<=4;i++){
      const v=max*i/4,at=y(v);
      graphic.append(svg("line",{x1:left,x2:right,y1:at,y2:at,stroke:"var(--line)"}),
        svg("text",{x:left-8,y:at+4,"text-anchor":"end","font-size":11,fill:"var(--muted)"},rate?percent(v):new Intl.NumberFormat("ru-RU",{notation:"compact",maximumFractionDigits:1}).format(v)));
    }
    let path="",started=false;
    for(const row of rows){const v=value(row);if(v===null){started=false;continue;}path+=(started?" L":" M")+x(row)+" "+y(v);started=true;}
    graphic.append(svg("path",{d:path,stroke:"var(--accent)","stroke-width":2,fill:"none"}));
    for(const row of [rows[0],rows.at(-1)])graphic.append(svg("text",{x:x(row),y:bottom+22,"text-anchor":row===rows[0]?"start":"end","font-size":11,fill:"var(--muted)"},row.year+"-"+String(row.month).padStart(2,"0")));
    frame.append(graphic);
  }
  currency.addEventListener("change",show);metric.addEventListener("change",show);show();
}
function report(parent,data,actions=[]){
  const {baseline:p,alternative:a}=data;
  parent.replaceChildren(node("h4","Сколько вы должны и сколько ещё платить"),node("p","Расчёт на "+p.as_of+" по введённым условиям, не банковская выписка. Кредиты остаются отдельными.","muted-copy"));
  for(const r of p.totals){
    const box=node("section",undefined,"panel stack");box.dataset.fundingSummary=r.currency;
    box.append(node("h4",r.currency+" · расчётная задолженность"),node("strong",fmt(r.debt)));
    metricGrid(box,[["Осталось выплатить",fmt(r.remaining_payments)],["Из них будущие проценты",fmt(r.remaining_interest)],
      ["Средняя ставка",percent(r.weighted_annual_percent),"С учётом размера каждого долга"],["Последний платёж",r.last_payment??"—"]]);
    const technical=node("details");technical.append(node("summary","Подробности: ставки, проценты и комиссии"));
    table(technical,["Показатель","Значение"],[
      ["Выдачи по известной истории",fmt(r.original_draws)],["Исходные остатки без истории выдачи",fmt(r.statement_opening_principal)],
      ["Основной долг",fmt(r.principal)],["Начисленные проценты",fmt(r.accrued_interest)],
      ["Средневзвешенная годовая ставка",percent(r.weighted_annual_percent)],["Эффективная ставка по графику",irr(r.full_schedule_rate)],
      ["Эффективная ставка оставшегося долга",irr(r.remaining_schedule_rate)],["Выплаты по представленному графику",fmt(r.scheduled_payments)],
      ["Проценты по представленному графику",fmt(r.scheduled_interest)],["Известные комиссии",fmt(r.known_fees)],
      ["Оставшиеся выплаты",fmt(r.remaining_payments)],["Проценты в будущих расчётах",fmt(r.remaining_interest)],
      ["Комиссии в будущих платежах",fmt(r.remaining_fees)],["Последний расчётный платёж",r.last_payment??"—"]
    ]);
    if(!r.fees_complete)box.append(node("p","Комиссии известны не полностью. Эффективная ставка условная и не является банковской ПСК.","muted-copy"));
    box.append(technical);parent.append(box);
  }
  if(a){
    parent.append(node("h4","Альтернативный график"),node("p","Что изменится, если выбрать этот вариант? Фактические договоры и платежи не изменены.","muted-copy"));
    table(parent,["Валюта","Осталось выплатить сейчас","По новому варианту","Разница","Последний платёж: сейчас","По новому варианту"],data.deltas.map(row=>[
      row.currency,fmt(p.totals.find(t=>t.currency===row.currency)?.remaining_payments),fmt(a.totals.find(t=>t.currency===row.currency)?.remaining_payments),fmt(row.remaining_payments_delta),row.baseline_last_payment??"—",row.alternative_last_payment??"—"
    ]));
  }
  parent.append(...actions);
  table(parent,["Договор","Дата исходной суммы","Основной долг","Проценты","Ставка","Последний платёж"],p.contracts.map(row=>[
    row.label,row.start,fmt(row.principal),fmt(row.accrued_interest),percent(row.annual_percent),row.last_payment??"—"
  ]));
  const statuses={principal_matches:"Основной долг совпадает с оценкой",principal_mismatch:"Расхождение с оценкой",no_same_date_valuation:"Нет оценки на эту дату"};
  const checks=node("details");checks.append(node("summary","Сверка и источники"));
  table(checks,["Договор","Версия","Расчёт","Оценка на дату","Состояние"],data.reconciliation.map(row=>[
    row.label,String(row.revision),fmt(row.model_principal),fmt(row.same_date_valuation),(statuses[row.status]??row.status)+(row.active_on_date?"":" · вне периода участия")
  ]));parent.append(checks);
  if(data.exposures?.length){
    const area=node("section",undefined,"panel stack");area.dataset.fundingExposure="";
    area.append(node("h4","Другие долговые обязательства"),node("p","Долги по оценке или записи распределённого кредита. Эти суммы не включены в расчёт графиков и эффективных ставок датированных договоров.","muted-copy"));
    table(area,["Источник","Долг перед банком","Экономическая доля","Дата остатка","Состояние"],data.exposures.map(row=>{
      const bank=row.lines.find(line=>line.component==="bank_debt");
      return [row.label,fmt(bank?.included),fmt(bank?.economic_bank_debt),bank?.valued_on??"—",
        !row.same_date?"Нет остатка на дату":row.warnings.length?"Есть замечания сверки":"Остаток на дату"];
    }));
    table(area,["Валюта","Долг по модели","Другие долги","Учтённый долг перед банками","Номинальные требования","Личные долги","Средства участников"],data.debt_exposure_totals.map(row=>[
      row.currency,fmt(row.modeled_dated_debt),fmt(row.other_bank_debt),fmt(row.bank_debt_subtotal),fmt(row.nominal_receivables),fmt(row.personal_debt),fmt(row.held_liability)
    ]));
    if(!data.debt_exposure_complete)area.append(node("p","Итог неполон или требует сверки. Отсутствующие и устаревшие остатки не заменяются нулём.","muted-copy"));
    parent.append(area);
  }
  if(data.assets.length){
    table(parent,["Связанный актив","Оценка на дату"],data.assets.map(row=>[row.label,fmt(row.same_date_value)]));
    if(data.asset_coverage){const r=data.asset_coverage;table(parent,["Стоимость активов","Расчётный долг","Условный капитал","Долг / стоимость"],[[fmt(r.asset_value),fmt(r.modeled_debt),fmt(r.equity),percent(r.debt_to_value_percent)]]);}
    else parent.append(node("p",data.exposures?.length?"Покрытие группы с дополнительными долгами требует отдельной сверки.":"Общий показатель покрытия недоступен: нужны оценки всех активов и одна валюта долга и активов.","muted-copy"));
    parent.append(node("p","Связь с активом не подтверждает юридический залог.","muted-copy"));
  }
  for(const test of data.stress_results??[]){
    const area=node("section",undefined,"panel stack");area.dataset.fundingStressResult="";
    area.append(node("h4","Стресс-тест: "+test.label),
      node("p","Условная чувствительность исходного варианта. Не прогноз ставки, стоимости активов или принудительной продажи.","muted-copy"));
    if(test.rate_results)table(area,["Валюта","Будущие выплаты: база","В стресс-тесте","Дополнительные проценты","Максимальный месяц: база","В стресс-тесте"],test.rate_results.map(r=>[
      r.currency,fmt(r.baseline_remaining_payments),fmt(r.stressed_remaining_payments),fmt(r.interest_delta),
      fmt(r.baseline_peak_monthly_payment),fmt(r.stressed_peak_monthly_payment)
    ]));
    if(test.asset_result){const r=test.asset_result;
      table(area,["Показатель","До","После падения на "+percent(r.drop_bps/100)],[
        ["Стоимость активов",fmt(r.value),fmt(r.stressed_value)],["Долг перед банками",fmt(r.bank_debt),fmt(r.bank_debt)],
        ["Активы минус банковский долг",fmt(r.equity),fmt(r.stressed_equity)],
        ["Долг / стоимость",percent(r.debt_to_value_percent),percent(r.stressed_debt_to_value_percent)]
      ]);
    }
    parent.append(area);
  }
  if(a){
    table(parent,["Валюта","Изменение будущих выплат","Изменение процентов","Изменение комиссий"],data.deltas.map(row=>[
      row.currency,fmt(row.remaining_payments_delta),fmt(row.remaining_interest_delta),fmt(row.remaining_fees_delta)
    ]));
    if(data.allocation_days){
      const section=node("section",undefined,"panel stack"),names=new Map(p.contracts.map(row=>[row.id,row.label]));
      section.dataset.fundingAllocationResult="";
      if(data.strategy_allocation_after)section.append(node("p","Распределение после фиксированных этапов: "+data.strategy_allocation_after));
      section.append(node("h4","Распределение досрочных платежей"),
        node("p","Освобождённые плановые платежи — условный бюджет, а не гарантия наличия денег на счёте. Неиспользованная сумма не переносится автоматически.","muted-copy"));
      table(section,["Дата","Валюта","Заданный бюджет","Освобождённый бюджет","Направлено","Осталось"],data.allocation_days.map(row=>[
        row.date,row.currency,fmt(row.explicit_budget),fmt(row.recycled_budget),fmt(row.used),fmt(row.unused)
      ]));
      const detail=node("details");detail.append(node("summary","Распределение по договорам"));
      table(detail,["Дата","Договор","Досрочный взнос","Долг до взноса","Ставка"],data.allocation_days.flatMap(day=>day.payments.map(row=>[
        day.date,names.get(row.contract_id)??row.contract_id,fmt(row.amount),fmt(row.payoff_before),percent(row.annual_percent)
      ])));section.append(detail);parent.append(section);
    }
    for(const r of data.refinance_settlement?[data.refinance_settlement]:(data.refinance_chain??[])){
      const names=new Map(a.contracts.map(row=>[row.id,row.label]));
      const section=node("section",undefined,"panel stack");section.dataset.fundingRefinanceResult="";
      section.append(node("h4","Рефинансирование на "+r.on),node("p","Новый договор: "+names.get(r.successor_id)+" · "+fmt(r.new_principal)+" · капитализированные проценты: "+fmt(r.settled_interest)));
      table(section,["Договор","Погашено тело","Проценты","Сумма перевода","Остаток тела","Режим"],r.targets.map(row=>[
        names.get(row.contract_id)??row.contract_id,fmt(row.principal),fmt(row.interest),fmt(row.payoff),
        fmt(row.remaining_principal),row.full_close===false?"Частично":"Полное закрытие"
      ]));
      section.append(node("p","Внутренние расчёты банков не являются поступлением денег заёмщику. Комиссии учитываются отдельно.","muted-copy"));
      parent.append(section);
    }
    chart(parent,a);calendar(parent,a);
    const original=node("details");original.append(node("summary","Исходный график"));calendar(original,p);parent.append(original);
  }else if(p.contracts.length){chart(parent,p);calendar(parent,p);}
}

function refinanceEditor(parent,projection,request,state,endpoint,show,steps=[],amendments=null){
  const area=node("div",undefined,"stack");parent.append(area);
  area.append(button(amendments!==null?"Добавить рефинансирование к варианту":steps.length?"Добавить следующий этап рефинансирования":"Подготовить рефинансирование",()=>{
    area.replaceChildren();
    const successorId=crypto.randomUUID(),targets=node("div",undefined,"stack"),rows=[];
    const el=form(area,amendments!==null?"funding-refinance-combined-"+(steps.length+1):steps.length?"funding-refinance-"+(steps.length+1):"funding-refinance","Рефинансирование · этап "+(steps.length+1),()=>state.run(async()=>{
      const v=fields(el),selected=rows.filter(row=>row.check.checked);
      if(!selected.length)throw Error("Выберите закрываемые договоры.");
      const currency=selected[0].currency;
      if(selected.some(row=>row.currency!==currency))throw Error("Для рефинансирования нужна одна валюта.");
      const quotes=selected.map(row=>({contract_id:row.id,amount:money(row.quote.value,currency),mode:row.mode.value||null}));
      const total=selected.reduce((sum,row)=>sum+cents(row.quote.value),0n);
      const principal=money(String(total/100n)+"."+String(total%100n).padStart(2,"0"),currency);
      const fee=money(v.refinance_fee,currency);
      const step={on:v.refinance_on,targets:quotes,successor:{
        id:successorId,label:v.refinance_label,basis:"origination",fees_complete:el.querySelector("[name=refinance_fees_complete]").checked,
        fees:cents(v.refinance_fee)>0n?[{date:v.refinance_on,amount:fee}]:[],
        terms:{principal,annual_percent:decimal(v.refinance_rate,8),issued_on:v.refinance_on,first_payment:v.refinance_first,
          payment_day:null,months:Number(v.refinance_months),kind:v.refinance_kind,day_count:v.refinance_basis}
      }};
      const chain=[...steps,step];
      const payload=amendments!==null?{...request,strategy:{amendments,refinance_chain:chain}}
        :chain.length===1&&quotes.every(row=>!row.mode)
        ? {...request,refinance:{...step,targets:quotes.map(row=>({contract_id:row.contract_id,quote:row.amount}))}}
        : {...request,refinance_chain:chain};
      const result=await state.api(endpoint+"/preview",payload);
      if(!state.active()||!area.isConnected)return;
      show(result,payload);
      if(!area.isConnected)return;
      if(area.nextStage)area.nextStage.remove();
      if(chain.length<8&&result.alternative.contracts.length<32){
        area.nextStage=node("div",undefined,"stack");area.append(area.nextStage);
        refinanceEditor(area.nextStage,result.alternative,request,state,endpoint,show,chain,amendments);
      }
    }));
    el.append(node("p","Полное закрытие требует точной суммы долга и процентов. Частичное — меньшей суммы с явным режимом пересчёта. Для цепочки добавьте следующий этап после успешного расчёта. Дата не должна пересекаться со списанием или отсечкой процентов.","muted-copy"));
    const lastDate=steps.at(-1)?.on??request.as_of;
    const date=field(el,"refinance_on","Дата рефинансирования",{type:"date",value:dateShift(lastDate,1)});date.min=dateShift(lastDate,1);
    for(const contract of projection.contracts){
      const row=node("div",undefined,"event-editor stack"),label=node("label",undefined,"inline-field"),check=node("input");
      check.type="checkbox";check.name="refinance_target_"+contract.id;
      label.append(check,node("span",contract.label+" · "+contract.currency));row.append(label);
      const quote=field(row,"refinance_quote_"+contract.id,"Сумма перевода банку",{required:false});
      const mode=field(row,"refinance_mode_"+contract.id,"Режим",{options:[["","Полное закрытие"],["reduce_term","Частично: сократить срок"],["reduce_payment","Частично: снизить платёж"]],required:false});
      quote.disabled=true;mode.disabled=true;check.addEventListener("change",()=>{quote.disabled=!check.checked;quote.required=check.checked;mode.disabled=!check.checked;});
      rows.push({id:contract.id,currency:contract.currency,check,quote,mode});targets.append(row);
    }
    el.append(targets);
    field(el,"refinance_label","Название нового кредита",{value:"Новый кредит"});
    field(el,"refinance_rate","Новая годовая ставка, %",{value:"0"});
    const months=field(el,"refinance_months","Срок, месяцев",{type:"number",value:"12"});months.min="1";months.max="600";months.step="1";
    const first=field(el,"refinance_first","Первый платёж",{type:"date",value:dateShift(date.value,30)});
    first.min=dateShift(date.value,1);date.addEventListener("change",()=>{first.min=dateShift(date.value,1);if(first.value<first.min)first.value=dateShift(date.value,30);});
    field(el,"refinance_kind","Тип платежа",{options:[["annuity","Аннуитетный"],["equal_principal","Дифференцированный"]],value:"annuity"});
    field(el,"refinance_basis","Начисление процентов",{options:[["actual_365_fixed","Фактические дни / 365"],["actual_by_calendar_year","Фактические дни / календарный год"]],value:"actual_365_fixed"});
    field(el,"refinance_fee","Комиссия из собственных средств",{value:"0"});
    const fees=node("label",undefined,"inline-field"),complete=node("input");complete.type="checkbox";complete.name="refinance_fees_complete";
    fees.append(complete,node("span","Все комиссии нового договора указаны"));el.append(fees);
    el.append(button("Сравнить рефинансирование",null,"submit"),button("Отмена",()=>area.remove()));
  }));
}

function allocationEditor(parent,projection,request,state,endpoint,show,composition=null,boundary=request.as_of){
  const area=node("div",undefined,"stack");parent.append(area);
  area.append(button(composition?"Добавить распределение к варианту":"Распределить досрочные платежи",()=>{
    area.replaceChildren();
    const targets=node("div",undefined,"stack"),budgets=node("div",undefined,"stack"),selected=[];
    const el=form(area,composition?"funding-allocation-combined":"funding-allocation","Стратегия досрочного погашения",()=>state.run(async()=>{
      const v=fields(el);
      const allocation={contract_ids:selected.filter(row=>row.checked).map(row=>row.value),
        strategy:v.allocation_strategy,mode:v.allocation_mode,
        budgets:[...budgets.children].map(row=>row.read()),recycle_through:v.allocation_recycle||null};
      const payload=composition?{...request,strategy:{...composition,allocation}}:{...request,allocation};
      const result=await state.api(endpoint+"/preview",payload);show(result,payload);
    }));
    el.append(node("p","Выберите договоры, бюджет и даты. Стратегия по ставке использует действующую номинальную ставку; это не доказательство минимальной переплаты.","muted-copy"));
    for(const contract of projection.contracts){
      const label=node("label",undefined,"inline-field"),check=node("input");
      check.type="checkbox";check.name="allocation_target_"+contract.id;check.value=contract.id;check.checked=true;
      label.append(check,node("span",contract.label+" · "+contract.currency));targets.append(label);selected.push(check);
    }
    el.append(targets);
    field(el,"allocation_strategy","Приоритет",{options:[["highest_rate","Сначала высокая ставка"],["smallest_payoff","Сначала меньший остаток"]],value:"highest_rate"});
    field(el,"allocation_mode","Режим",{options:[["reduce_term","Сократить срок"],["reduce_payment","Снизить платёж"]],value:"reduce_term"});
    const recycle=field(el,"allocation_recycle","Перенаправлять освобождённые платежи до (необязательно)",{type:"date",required:false});
    recycle.min=dateShift(boundary,1);recycle.max=dateShift(boundary,18300);
    const maturity=projection.contracts.map(row=>row.last_payment).filter(Boolean).sort().at(-1);
    el.append(button("До конца исходных графиков",()=>{
      recycle.value=maturity&&maturity<recycle.max?maturity:recycle.max;
    }));
    function add(){
      if(budgets.children.length>=128)return;
      const row=node("div",undefined,"event-editor stack");
      const date=field(row,"allocation_date","Дата бюджета",{type:"date",value:dateShift(boundary,1)});
      date.min=dateShift(boundary,1);
      const amount=field(row,"allocation_amount","Дополнительная сумма");
      const currency=field(row,"allocation_currency","Валюта",{options:projection.totals.map(t=>[t.currency,t.currency]),value:projection.totals[0].currency});
      row.read=()=>({date:date.value,amount:money(amount.value,currency.value)});
      row.append(button("Удалить бюджет",()=>row.remove()));budgets.append(row);
    }
    el.append(budgets,button("+ Добавить бюджет",add),button("Сравнить распределение",null,"submit"),button("Отмена",()=>area.remove()));
    add();
  }));
}

function liquidityPanel(parent,state,snapshot,data,payload){
  if(!data.alternative)return;
  const area=node("section",undefined,"panel stack"),stage=node("div",undefined,"stack"),result=node("div",undefined,"stack");
  area.dataset.fundingLiquidity="";
  area.append(node("h4","Влияние на ликвидность ситуации"),
    node("p","Сценарий заменяет только сверенные будущие банковские планы. Счета и валюты не покрывают друг друга автоматически; фактические операции не меняются.","muted-copy"));
  parent.append(area);
  const el=form(area,"funding-liquidity","Горизонт денежного прогноза",()=>state.run(async()=>{
    const base={revision:data.group.situation_revision,as_of:payload.as_of,through:through.value};
    const endpoint="/situations/"+encodeURIComponent(snapshot.id)+"/scenario-preview";
    stage.replaceChildren();result.replaceChildren();
    const before=await state.api(endpoint,base);
    if(!state.active()||!area.isConnected)return;
    const funding={group_id:data.group.id,preview_token:data.preview_token,request:payload};
    async function compare(account,accounts={}){
      if(through.value!==base.through)throw Error("Обновите денежный контур после изменения горизонта.");
      const next=await state.api(endpoint,{...base,baseline_token:before.scenario.baseline_token,
        funding:{...funding,successor_account_id:account??null,successor_accounts:accounts}});
      if(!state.active()||!result.isConnected)return;
      result.replaceChildren(node("h4","Сравнение денежных счетов"));
      result.dataset.fundingLiquidityResult="";
      const old=new Map(next.projection.accounts.map(row=>[row.id,row]));
      table(result,["Счёт","До: остаток","После: остаток","После: минимум","Первый дефицит","Без поступлений: остаток"],
        next.scenario.alternative.accounts.map(row=>[
          row.label,fmt(old.get(row.id).result.expected.closing),fmt(row.result.expected.closing),
          fmt(row.result.expected.minimum),row.result.expected.first_shortfall??"—",fmt(row.result.without_inflows.closing)
        ]));
      const effect=next.scenario.funding_effect;
      result.append(node("p","Сверено планов: "+effect.verified_plan_ids.length+
        " · заменено: "+effect.replaced_plan_ids.length+" · новых расчётных планов: "+effect.generated_plan_ids.length));
      if(next.warnings.length||next.distributed_warnings.length)result.append(node("p","У денежного прогноза есть ограничения. Откройте раздел ликвидности ситуации для подробной диагностики.","muted-copy"));
    }
    if(data.refinance_settlement){
      const currency=data.refinance_settlement.new_principal.currency;
      const candidates=before.scenario.accounts.filter(row=>row.opening.currency===currency);
      if(!candidates.length)throw Error("Нет доступного счёта в валюте нового договора.");
      const account=field(stage,"funding_successor_account","Счёт нового кредита",{options:[["","Выберите счёт"],...candidates.map(row=>[row.id,row.label+" · "+row.opening.currency])],value:""});
      stage.append(button("Сравнить денежные потоки",()=>state.run(async()=>{
        if(!account.value)throw Error("Выберите счёт нового кредита.");await compare(account.value);
      })));
    }else if(data.refinance_chain?.length){
      const controls=new Map(),names=new Map(data.alternative.contracts.map(row=>[row.id,row.label]));
      for(const row of data.refinance_chain){
        const currency=row.new_principal.currency,candidates=before.scenario.accounts.filter(a=>a.opening.currency===currency);
        if(!candidates.length)throw Error("Нет доступного счёта в валюте "+currency+".");
        controls.set(row.successor_id,field(stage,"funding_successor_"+row.successor_id,"Счёт: "+names.get(row.successor_id),
          {options:[["","Выберите счёт"],...candidates.map(a=>[a.id,a.label+" · "+a.opening.currency])],value:""}));
      }
      stage.append(button("Сравнить денежные потоки",()=>state.run(async()=>{
        if([...controls.values()].some(el=>!el.value))throw Error("Выберите счёт каждого нового договора.");
        await compare(null,Object.fromEntries([...controls].map(([id,el])=>[id,el.value])));
      })));
    }else await compare(null);
  }));
  const through=field(el,"funding_through","Прогноз по",{type:"date",value:dateShift(payload.as_of,90)});
  through.min=payload.as_of;through.max=dateShift(payload.as_of,366);
  through.addEventListener("change",()=>{stage.replaceChildren();result.replaceChildren();});
  el.append(button("Проверить ликвидность",null,"submit"));area.append(stage,result);
}

function savedPanel(parent,state,endpoint,output,group){
  const area=node("section",undefined,"panel stack"),saveArea=node("div",undefined,"stack"),listArea=node("div",undefined,"stack");
  area.append(node("h4","Сохранённые расчёты"),node("p","Снимок хранит точный результат на момент расчёта. Изменения договора не переписывают сохранённые версии.","muted-copy"));
  let latest=null;
  async function refresh(){
    const data=await state.api(endpoint+"/calculations");
    if(!state.active()||!area.isConnected)return;
    listArea.replaceChildren();
    if(!data.calculations.length)listArea.append(node("p","Нет сохранённых расчётов."));
    for(const row of data.calculations){
      const section=node("section",undefined,"panel stack"),versions=node("div",undefined,"stack"),path=endpoint+"/calculations/"+encodeURIComponent(row.id);
      section.append(node("strong",row.label+" · версия "+row.revision),node("p","Состав "+row.group_revision+" · дата "+row.as_of));
      const open=revision=>state.run(async()=>{
        const saved=await state.api(path+"?revision="+revision);
        if(!state.active()||!output.isConnected)return;
        report(output,saved.result);
        const heading=node("p","Сохранённый снимок: "+saved.label+" · версия "+saved.revision+" · "+saved.created_at,"muted-copy");
        heading.dataset.fundingSavedSnapshot="";output.prepend(heading);latest=null;saveArea.replaceChildren();await refresh();
      });
      section.append(button("Открыть расчёт",()=>open(row.revision)),button("История расчёта",()=>state.run(async()=>{
        const history=await state.api(path+"/revisions");
        if(!state.active()||!versions.isConnected)return;
        versions.replaceChildren();
        for(const v of history.revisions)versions.append(button("Версия "+v.revision+" · "+v.label,()=>open(v.revision)));
      })));
      if(latest)section.append(button("Сохранить новой версией",()=>edit(row)));
      section.append(versions);listArea.append(section);
    }
  }
  function edit(existing=null){
    if(!latest)return;
    const captured=latest;saveArea.replaceChildren();
    const el=form(saveArea,"funding-save-calculation",existing?"Сохранить новую версию":"Сохранить расчёт",formEl=>state.run(async()=>{
      const v=fields(formEl);
      const saved=await state.api(endpoint+"/calculations",{id:existing?.id??crypto.randomUUID(),
        revision:existing?.revision??0,label:v.label,preview_token:captured.data.preview_token,request:captured.payload});
      if(!state.active()||!area.isConnected)return;
      saveArea.replaceChildren(node("p","Сохранено: "+saved.label+" · версия "+saved.revision));
      await refresh();
    }));
    field(el,"label","Название расчёта",{value:existing?.label??group.label}).maxLength=120;
    el.append(button("Записать снимок",null,"submit"));
  }
  area.append(button("Обновить сохранённые расчёты",()=>state.run(refresh)),saveArea,listArea);parent.append(area);
  return (data,payload)=>{
    latest={data,payload:structuredClone(payload)};
    saveArea.replaceChildren(button("Сохранить текущий расчёт",()=>edit()));
    listArea.replaceChildren(node("p","Обновите список для выбора существующей версии."));
  };
}

function stressEditor(parent,data,request,state,endpoint,show){
  parent.replaceChildren();
  if(!data.baseline.contracts.length&&!data.assets.length)return;
  const el=form(parent,"funding-stress","Стресс-тест финансирования",()=>state.run(async()=>{
    const v=fields(el),selected=[...el.querySelectorAll("[name=stress_contract]:checked")].map(row=>row.value);
    const rate=v.stress_rate?.trim(),drop=v.stress_drop?.trim();
    if(!rate&&!drop)throw Error("Укажите повышение ставки или падение стоимости активов.");
    const bps=value=>{const amount=cents(value);if(amount>10000n)throw Error("Не более 100%.");return Number(amount);};
    const rate_shock=rate?{contract_ids:selected,effective_on:v.stress_date,increase_bps:bps(rate)}:null;
    const asset_drop_bps=drop?bps(drop):null;
    const payload={...request,stress_cases:[{label:v.stress_label,rate_shock,asset_drop_bps}]};
    const result=await state.api(endpoint+"/preview",payload);show(result,payload);
  }));
  field(el,"stress_label","Название",{value:"Неблагоприятный сценарий"}).maxLength=120;
  if(data.baseline.contracts.length){
    el.append(node("p","Повышение ставки применяется только к выбранным договорам, включая их последующие изменения ставок.","muted-copy"));
    for(const contract of data.baseline.contracts){
      const label=node("label",undefined,"inline-field"),check=node("input");check.type="checkbox";
      check.name="stress_contract";check.value=contract.id;label.append(check,node("span",contract.label));el.append(label);
    }
    field(el,"stress_rate","Повышение ставки, п. п.",{required:false});
    const day=field(el,"stress_date","Дата повышения",{type:"date",value:dateShift(request.as_of,1)});
    day.min=dateShift(request.as_of,1);
  }
  if(data.assets.length)field(el,"stress_drop","Падение стоимости активов, %",{required:false});
  el.append(button("Рассчитать стресс-тест",null,"submit"));
}

function continueStrategy(parent,data,payload,state,endpoint,show){
  if(!data.alternative||payload.allocation||payload.strategy?.allocation)return;
  const amendments=payload.strategy?.amendments??payload.amendments??[];
  const steps=payload.strategy?.refinance_chain??payload.refinance_chain??(payload.refinance?[{
    ...payload.refinance,targets:payload.refinance.targets.map(row=>({contract_id:row.contract_id,amount:row.quote,mode:null}))
  }]:[]);
  if(!amendments.length&&!steps.length)return;
  const request={revision:payload.revision,as_of:payload.as_of};
  const composition={amendments,refinance_chain:steps};
  const afterRefinance=steps.at(-1)?.on??request.as_of;
  const boundary=[afterRefinance,...data.alternative.events.filter(row=>row.kind==="prepayment").map(row=>row.date)].sort().at(-1);
  function openAt(date){
    const active=new Set(data.alternative.events.filter(row=>row.date>date&&["regular_payment","prepayment"].includes(row.kind)).map(row=>row.contract_id));
    const contracts=data.alternative.contracts.filter(row=>active.has(row.id));
    return {...data.alternative,contracts,totals:data.alternative.totals.filter(row=>contracts.some(c=>c.currency===row.currency))};
  }
  const refi=openAt(afterRefinance),allocation=openAt(boundary);
  if(!refi.contracts.length&&!allocation.contracts.length)return;
  const area=node("section",undefined,"panel stack");area.dataset.fundingStrategyContinuation="";
  area.append(node("h4","Продолжить текущий вариант"),node("p","Сначала фиксированные условия и рефинансирование. Автораспределение начинается после "+boundary+" и использует уже пересчитанный график.","muted-copy"));parent.append(area);
  if(refi.contracts.length&&steps.length<8&&data.alternative.contracts.length<32)
    refinanceEditor(area,refi,request,state,endpoint,show,steps,amendments);
  if(allocation.contracts.length)allocationEditor(area,allocation,request,state,endpoint,show,composition,boundary);
}

function previewPanel(parent,state,snapshot,group,endpoint){
  parent.replaceChildren(node("h3",group.label+" · версия "+group.revision),node("p",group.description));
  const output=node("div",undefined,"stack"),alternatives=node("div",undefined,"stack"),stressArea=node("div",undefined,"stack");
  output.id="funding-result";
  const request={revision:group.revision,as_of:snapshot.on<snapshot.starts_on?snapshot.starts_on:snapshot.on};
  const formEl=form(parent,"funding-preview","Расчёт на дату",el=>state.run(async()=>{
    request.as_of=fields(el).as_of;
    const data=await state.api(endpoint+"/preview",request);
    if(!state.active()||!output.isConnected)return;
    show(data,request);if(data.baseline.contracts.length)editor(data.baseline);else alternatives.replaceChildren();
    stressEditor(stressArea,data,request,state,endpoint,show);
  }));
  const date=field(formEl,"as_of","Дата расчёта",{type:"date",value:request.as_of});date.min=snapshot.starts_on;
  formEl.append(button("Рассчитать финансирование",null,"submit"));parent.append(output,alternatives,stressArea);
  const remember=savedPanel(parent,state,endpoint,output,group);
  function show(data,payload){
    if(!state.active()||!output.isConnected)return;
    report(output,data,[alternatives,stressArea]);liquidityPanel(output,state,snapshot,data,payload);continueStrategy(output,data,payload,state,endpoint,show);remember(data,payload);
  }
  function editor(projection){
    alternatives.replaceChildren();const rows=node("div",undefined,"stack");
    const el=form(alternatives,"funding-alternative","Изменить будущие условия",()=>state.run(async()=>{
      const grouped=new Map();
      for(const row of rows.children){
        const {id,event,kind}=row.read();
        if(!grouped.has(id))grouped.set(id,{object_id:id,rate_changes:[],prepayments:[]});
        grouped.get(id)[kind==="rate"?"rate_changes":"prepayments"].push(event);
      }
      const payload={...request,amendments:[...grouped.values()]};
      const result=await state.api(endpoint+"/preview",payload);
      show(result,payload);
    }));
    const byId=new Map(projection.contracts.map(row=>[row.id,row]));
    function add(){
      if(rows.children.length>=100)return;
      const row=node("div",undefined,"event-editor stack"),contract=field(row,"funding_contract","Договор",{options:projection.contracts.map(c=>[c.id,c.label]),value:projection.contracts[0].id});
      const kind=field(row,"funding_change_kind","Операция",{options:[["prepayment","Досрочное погашение"],["rate","Изменение ставки"]],value:"prepayment"});
      const on=field(row,"funding_change_date","Дата",{type:"date",value:dateShift(request.as_of,1)});on.min=dateShift(request.as_of,1);
      const value=field(row,"funding_change_value","Сумма или ставка, %");
      const mode=field(row,"funding_change_mode","Режим досрочного взноса",{options:[["reduce_term","Сократить срок"],["reduce_payment","Снизить платёж"]],value:"reduce_term"});
      kind.addEventListener("change",()=>{mode.disabled=kind.value==="rate";});
      row.read=()=>({id:contract.value,kind:kind.value,event:kind.value==="rate"?{effective_on:on.value,annual_percent:decimal(value.value,8)}:
        {date:on.value,amount:money(value.value,byId.get(contract.value).currency),mode:mode.value}});
      row.append(button("Удалить изменение",()=>row.remove()));rows.append(row);
    }
    el.append(node("p","Условия и даты исходных договоров не меняются. Результат является условным сравнением.","muted-copy"),rows,button("+ Добавить изменение",add),button("Сравнить варианты",null,"submit"));
    allocationEditor(alternatives,projection,request,state,endpoint,show);
    refinanceEditor(alternatives,projection,request,state,endpoint,show);
  }
}
function groupEditor(parent,state,snapshot,endpoint,group,done){
  parent.replaceChildren();const candidates=snapshot.members.filter(m=>m.kind==="object"&&["loan","mortgage","property","portfolio"].includes(m.object_kind));
  const rows=node("div",undefined,"stack"),extra=node("div",undefined,"stack"),byId=new Map((group?.members??[]).map(row=>[row.object_id,row]));
  const exposureCandidates=snapshot.members.filter(m=>m.kind==="distributed_loan"||
    (m.kind==="object"&&["loan","mortgage","credit_card","installment","margin"].includes(m.object_kind)));
  const missingExposure=()=> (group?.exposures??[]).some(row=>!exposureCandidates.some(m=>m.kind===row.kind&&m.id===row.id));
  const el=form(parent,"funding-group-edit",group?"Новая версия группы":"Новая группа финансирования",formEl=>state.run(async()=>{
    const v=fields(formEl),members=[...rows.children].filter(row=>row.selected.checked).map(row=>row.read());
    const missing=(group?.members??[]).filter(row=>!candidates.some(m=>m.id===row.object_id));
    if((missing.length||missingExposure())&&!formEl.querySelector("[name=confirm_removed]")?.checked)throw Error("Подтвердите исключение отсутствующих записей.");
    const exposures=[...extra.querySelectorAll("input[type=checkbox]:checked")].map(el=>el.source);
    if(exposures.some(row=>row.kind==="object"&&members.some(m=>m.object_id===row.id)))throw Error("Выберите договор как график или как отдельный остаток, не оба варианта.");
    const saved=await state.api(endpoint,{id:group?.id??crypto.randomUUID(),group_revision:group?.revision??0,
      situation_revision:snapshot.revision,label:v.label,description:v.description,archived:formEl.querySelector("[name=archived]").checked,members,exposures});
    if(state.active()&&parent.isConnected)await done(saved);
  }));
  field(el,"label","Название",{value:group?.label??""}).maxLength=120;
  field(el,"description","Описание",{required:false,value:group?.description??""}).maxLength=2000;
  const checkbox=(p,name,title,checked=false)=>{
    const label=node("label",undefined,"inline-field"),input=node("input");input.type="checkbox";input.name=name;input.checked=checked;
    label.append(input,node("span",title));p.append(label);return input;
  };
  checkbox(el,"archived","Архивная группа",group?.archived??false);
  if(missingExposure()||(group?.members??[]).some(row=>!candidates.some(m=>m.id===row.object_id)))
    checkbox(el,"confirm_removed","Исключить из новой версии записи, отсутствующие в текущем составе");
  for(const m of candidates){
    const previous=byId.get(m.id),contract=["loan","mortgage"].includes(m.object_kind);
    const row=node("div",undefined,"event-editor stack"),selected=checkbox(row,"member_"+m.id,m.label+" · "+(contract?"Договор":"Актив"),Boolean(previous));row.selected=selected;
    const detail=node("div",undefined,"stack");detail.hidden=!selected.checked;row.append(detail);selected.addEventListener("change",()=>{detail.hidden=!selected.checked;});
    let fees=()=>[],complete=()=>false;
    if(contract){
      const known=checkbox(detail,"complete_"+m.id,"Все комиссии этого договора указаны",previous?.fees_complete??false);
      const list=node("div",undefined,"stack");detail.append(list);
      function addFee(initial=null){
        if(list.children.length>=128)return;
        const line=node("div",undefined,"event-editor stack");
        const day=field(line,"fee_date","Дата комиссии",{type:"date",value:initial?.date??snapshot.on,required:false});
        const amount=field(line,"fee_amount","Комиссия",{value:initial?.amount.amount??"",required:false});
        const currency=field(line,"fee_currency","Валюта комиссии",{options:[["","Выберите"],...["RUB","BYN","KZT","USD","EUR"].map(c=>[c,c])],value:initial?.amount.currency??"",required:false});
        line.read=()=>({date:day.value,amount:money(amount.value,currency.value)});
        line.append(button("Убрать комиссию",()=>line.remove()));list.append(line);
      }
      for(const fee of previous?.fees??[])addFee(fee);
      detail.append(button("+ Указать комиссию",()=>addFee()));fees=()=>[...list.children].map(line=>line.read());complete=()=>known.checked;
    }
    row.read=()=>({object_id:m.id,role:contract?"contract":"asset",fees:fees(),fees_complete:complete()});rows.append(row);
  }
  extra.append(node("h4","Долги без датированного графика"),node("p","Выбирайте распределённый кредит вместо его банковских объектов. Остатки берутся из баланса ситуации; платежи и ставки не додумываются.","muted-copy"));
  for(const m of exposureCandidates){
    const control=checkbox(extra,"exposure_"+m.kind+"_"+m.id,m.label+" · только остаток",
      (group?.exposures??[]).some(row=>row.kind===m.kind&&row.id===m.id));
    control.source={kind:m.kind,id:m.id};
  }
  el.append(node("p","Выберите датированные договоры, активы и дополнительные остатки. Группа не копирует долг и не создаёт платежи.","muted-copy"),rows,extra,button("Сохранить группу",null,"submit"));
}
export function fundingPanel(parent,state,snapshot){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-funding";
  const listing=node("div",undefined,"stack"),edit=node("div",undefined,"stack"),detail=node("div",undefined,"stack");
  const endpoint="/situations/"+encodeURIComponent(snapshot.id)+"/funding-groups";
  const readonly=snapshot.revision!==snapshot.current_revision;
  panel.append(node("h3","Посчитать кредиты вместе"),node("p","Например, кредит на первоначальный взнос и ипотека. Выберите договоры, чтобы узнать общий долг, среднюю ставку и будущие выплаты. Это расчёт, а не новый кредит.","muted-copy"));
  async function refresh(){
    const data=await state.api(endpoint);if(!state.active()||!panel.isConnected)return;
    listing.replaceChildren();
    if(!data.groups.length)listing.append(node("p","Нет сохранённых групп."));
    for(const group of data.groups){
      const row=node("section",undefined,"panel stack");row.dataset.fundingGroup=group.id;
      row.append(node("strong",group.label+(group.archived?" · архив":"")),node("p","Версия "+group.revision+" · состав ситуации "+group.situation_revision));
      const path=endpoint+"/"+encodeURIComponent(group.id);
      row.append(button("Открыть финансирование",()=>state.run(async()=>{
        const current=await state.api(path);if(state.active()&&detail.isConnected)previewPanel(detail,state,snapshot,current,path);
      })),button("История группы",()=>state.run(async()=>{
        const history=await state.api(path+"/revisions");if(!state.active()||!detail.isConnected)return;
        detail.replaceChildren(node("h4","История "+group.label));
        for(const v of history.revisions)detail.append(button("Версия "+v.revision+" · "+v.label,()=>state.run(async()=>{
          const saved=await state.api(path+"?revision="+v.revision);if(state.active()&&detail.isConnected)previewPanel(detail,state,snapshot,saved,path);
        })));
      })));
      if(!readonly)row.append(button("Изменить группу",()=>state.run(async()=>{
        const current=await state.api(path);if(state.active()&&edit.isConnected)groupEditor(edit,state,snapshot,endpoint,current,done);
      })));
      listing.append(row);
    }
  }
  async function done(group){edit.replaceChildren();await refresh();if(state.active()&&detail.isConnected)previewPanel(detail,state,snapshot,group,endpoint+"/"+encodeURIComponent(group.id));}
  panel.append(button("Обновить группы",()=>state.run(refresh)));
  if(!readonly)panel.append(button("+ Создать группу финансирования",()=>groupEditor(edit,state,snapshot,endpoint,null,done)));
  panel.append(listing,edit,detail);parent.append(panel);
}
