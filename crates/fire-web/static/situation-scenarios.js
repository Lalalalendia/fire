import {node,field,button,form,fields,table,today,money,decimal} from "./distributed-loan-controls.js";
import {formatMoney} from "./object-cards.js";

const kinds={replace_plan:"Изменить сумму / срок плана",omit_plan:"Исключить план из варианта",
  add_flow:"Добавить денежное событие",transfer:"Перевести между своими счетами"};
const shift=(day,delta)=>{const d=new Date(day+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+delta);return d.toISOString().slice(0,10);};
const empty=[["","Выберите"]];

function comparison(output,data){
  const baseline=data.scenario.distributed_baseline??data.projection,alternative=data.scenario.alternative;
  output.replaceChildren(node("h4","Сравнение сценариев"),node("p",data.complete?
    "Нет выявленных пробелов в выбранном контуре.":"Исходный прогноз неполный: проверьте ограничения в разделе ликвидности."));
  output.append(node("p","Изменений: "+data.scenario.changes.length+" · исходные остатки одинаковы · фактические записи не изменены."));
  const fmt=formatMoney,when=date=>date??"Нет";
  for(const row of baseline.currencies){
    const currency=row.expected.opening.currency;
    const variant=alternative.currencies.find(item=>item.expected.opening.currency===currency);
    const box=node("section",undefined,"panel stack");
    box.append(node("h4",currency),node("p","Исходные деньги: "+fmt(row.expected.opening)+" · резерв: "+fmt(row.expected.reserve)));
    table(box,["Показатель","База","Вариант"],[
      ["Остаток к концу",fmt(row.expected.closing),fmt(variant.expected.closing)],
      ["Минимальный остаток",fmt(row.expected.minimum),fmt(variant.expected.minimum)],
      ["Консервативный резерв",fmt(row.expected.reserve),fmt(variant.expected.reserve)],
      ["Первый разрыв",when(row.expected.first_shortfall),when(variant.expected.first_shortfall)],
      ["Первый уход ниже резерва",when(row.expected.first_below_reserve),when(variant.expected.first_below_reserve)],
      ["Остаток без внешних поступлений",fmt(row.without_inflows.closing),fmt(variant.without_inflows.closing)],
      ["Разрыв без внешних поступлений",when(row.without_inflows.first_shortfall),when(variant.without_inflows.first_shortfall)]
    ]);output.append(box);
  }
  if(!baseline.currencies.length)output.append(node("p","Нет доступных денежных остатков."));
  if(baseline.accounts.length){
    output.append(node("h4","Результат по отдельным счетам"));
    table(output,["Счёт","База: остаток","Вариант: остаток","Разрыв базы","Разрыв варианта","Разрыв варианта без поступлений"],
      baseline.accounts.map(row=>{
        const next=alternative.accounts.find(item=>item.id===row.id).result;
        return [row.label,fmt(row.result.expected.closing),fmt(next.expected.closing),
          when(row.result.expected.first_shortfall),when(next.expected.first_shortfall),when(next.without_inflows.first_shortfall)];
      }));
  }
  if(data.scenario.products?.length){
    output.append(node("h4","Экономика новых продуктов"),node("p","Условный эффект новых продуктов при исполнении их платежей. Это не прогноз полной стоимости уже имеющихся активов и обязательств.","muted-copy"));
    table(output,["Продукт","Деньги: изменение","Активы к горизонту","Основной долг","Начисленные проценты","Изменение капитала"],
      data.scenario.products.map(row=>[row.label,fmt(row.cash_effect),fmt(row.assets_at_horizon),fmt(row.principal_at_horizon),fmt(row.accrued_interest_at_horizon),fmt(row.capital_effect)]));
    for(const row of data.scenario.capital_effects)output.append(node("strong","Эффект новых продуктов ("+row.currency+"): "+fmt(row.capital_effect)));
    for(const row of data.scenario.products.filter(item=>item.details.kind==="new_loan")){
      const detail=node("details");detail.append(node("summary",row.label+" · график кредита"),node("p","Проценты, уплаченные к горизонту: "+fmt(row.details.interest_paid)));
      table(detail,["Дата","Платёж","Тело","Проценты","Остаток"],row.details.schedule.payments.filter(item=>item.date<=data.through).map(item=>[
        item.date,fmt(item.payment),fmt(item.principal),fmt(item.interest),fmt(item.remaining)]));
      if(row.details.schedule.prepayments.length)table(detail,["Дата досрочного платежа","Взнос","Тело","Проценты"],row.details.schedule.prepayments.map(item=>[
        item.date,fmt(item.amount),fmt(item.paid_principal),fmt(item.paid_interest)]));
      output.append(detail);
    }
  }
  if(data.scenario.existing_effects?.length){
    output.append(node("h4","Экономика изменений существующих продуктов"),node("p","Разница относительно базового графика и исходной оценки, а не полный капитал ситуации.","muted-copy"));
    table(output,["Продукт","Изменение денег","Изменение активов","Изменение долга","Изменение капитала"],
      data.scenario.existing_effects.map(row=>[row.label,fmt(row.cash_delta),fmt(row.assets_delta),fmt(row.debt_delta),fmt(row.capital_delta)]));
    for(const row of data.scenario.existing_totals)output.append(node("strong","Эффект изменений существующих продуктов ("+row.currency+"): "+fmt(row.capital_delta)));
    for(const row of data.scenario.existing_effects.filter(item=>item.details.kind==="loan")){
      const d=row.details,detail=node("details");detail.append(node("summary",row.label+" · сравнение графиков"));
      table(detail,["Показатель","База","Вариант"],[
        ["Основной долг к горизонту",fmt(d.baseline_principal),fmt(d.alternative_principal)],
        ["Начисленные проценты",fmt(d.baseline_accrued_interest),fmt(d.alternative_accrued_interest)],
        ["Денежные платежи",fmt(d.baseline_cash),fmt(d.alternative_cash)]
      ]);
      for(const [label,schedule] of [["Базовые платежи",d.baseline_schedule],["Изменённые платежи",d.alternative_schedule]]){
        detail.append(node("h4",label));
        table(detail,["Дата","Платёж","Тело","Проценты"],schedule.payments.filter(item=>item.date>data.as_of&&item.date<=data.through)
          .map(item=>[item.date,fmt(item.payment),fmt(item.principal),fmt(item.interest)]));
        if(schedule.prepayments.some(item=>item.date>data.as_of&&item.date<=data.through))
          table(detail,["Досрочная дата","Взнос","Тело","Проценты"],schedule.prepayments.filter(item=>item.date>data.as_of&&item.date<=data.through)
            .map(item=>[item.date,fmt(item.amount),fmt(item.paid_principal),fmt(item.paid_interest)]));
      }
      output.append(detail);
    }
  }
  for(const row of (data.scenario.existing_effects??[]).filter(r=>r.details.kind==="market")){
    const d=row.details,section=node("details");section.append(node("summary",row.label+" · Портфель и маржа: результаты"));
    table(section,["Показатель","База","Вариант"],[["Стоимость бумаг",fmt(d.portfolio.baseline.closing.valued_market_by_currency[row.cash_delta.currency]),fmt(d.portfolio.alternative.closing.valued_market_by_currency[row.cash_delta.currency])],...(d.margin?[
      ["Основной долг",fmt(d.margin.baseline.closing_principal),fmt(d.margin.alternative.closing_principal)],["Неоплаченные начисления",fmt(d.margin.baseline.closing_unpaid_fees),fmt(d.margin.alternative.closing_unpaid_fees)],["Запас обеспечения",fmt(d.margin.baseline.coverage_after_fees),fmt(d.margin.alternative.coverage_after_fees)],["Стрессовый запас",fmt(d.margin.baseline.stressed_coverage_after_fees),fmt(d.margin.alternative.stressed_coverage_after_fees)]]:[])]);output.append(section);
  }
  if(data.scenario.distributed_effects?.length){
    output.append(node("h4","Распределённые кредиты: результаты"),node("p","Резерв учитывает максимальную сумму средств участников, удерживаемых в каждом графике. Это консервативный постоянный резерв, не поминутный доступный остаток.","muted-copy"));
    for(const row of data.scenario.distributed_effects){
      const a=row.baseline,b=row.alternative;
      const section=node("section",undefined,"panel stack");section.append(node("h4",row.label));
      table(section,["Показатель","База","Вариант"],[
        ["Основной долг банку",fmt(a.bank_principal),fmt(b.bank_principal)],
        ["Начисленные проценты банку",fmt(a.bank_interest),fmt(b.bank_interest)],
        ["Личные авансы и проценты",fmt(a.personal_claims),fmt(b.personal_claims)],
        ["Все номинальные требования к участникам",fmt(a.receivables),fmt(b.receivables)],
        ["Средства участников к горизонту",fmt(a.held),fmt(b.held)]
      ]);
      section.append(node("p","Изменение денег: "+fmt(row.cash_delta)+" · изменение капитала: "+fmt(row.capital_delta)));
      for(const [label,position] of [["Базовые обязательства",a],["Альтернативные обязательства",b]]){
        const detail=node("details");detail.append(node("summary",label));
        table(detail,["Участник","Основной долг банку","Проценты банку","Личные требования","Обязательство всего"],
          position.participants.bank.map(person=>{
            const obligation=position.participants.obligations.find(p=>p.participant_id===person.participant_id);
            return [data.scenario.distributed_sources?.find(s=>s.id===row.loan_id)?.people?.[person.participant_id]??person.participant_id,fmt(person.principal),fmt(person.interest),
              fmt(obligation?.personal_claim),fmt(obligation?.total_obligation)];
          }));
        section.append(detail);
      }
      if(row.credit_risk){
        const risk=row.credit_risk,detail=node("details");detail.append(node("summary","Риск невозврата требований"));
        table(detail,["Показатель","База","Вариант"],[["Номинальные требования",fmt(risk.baseline.nominal),fmt(risk.alternative.nominal)],["Оценка возврата",fmt(risk.baseline.recoverable),fmt(risk.alternative.recoverable)],["Условное обесценение",fmt(risk.baseline.impairment),fmt(risk.alternative.impairment)]]);
        detail.append(node("p","Изменение капитала при одинаковых долях возврата: "+fmt(risk.capital_delta_under_same_assumptions)+" · потери относительно номинала варианта: "+fmt(risk.alternative_capital_adjustment)));
        detail.append(node("p","Юридические требования, банковский долг и денежные потоки не изменяются.","muted-copy"));section.append(detail);
      }
      for(const [label,points] of [["Базовые условия",row.baseline_points],["Альтернативные условия",row.alternative_points]]){
        const events=(points??[]).filter(p=>p.rate_change||p.refinance);
        if(events.length){
          const detail=node("details");detail.append(node("summary",label+" · изменения договора"));
          table(detail,["Дата","Операция","Новая ставка, %","Закрытие старого банка","Комиссия"],events.map(p=>[
            p.date,p.refinance?"Рефинансирование":"Изменение ставки",p.rate_change?.annual_percent??p.refinance_rate??"—",
            p.refinance?fmt(p.refinance.new_principal):"—",p.refinance?fmt(p.refinance.owner_cash_fee):"—"]));section.append(detail);
        }
      }
      output.append(section);
    }
  }
  if(data.scenario.transfers.length){
    output.append(node("p","Переводы между своими счетами сохраняют общий остаток. Если счёт-источник уходит в минус, такой вариант требует дополнительного финансирования."));
  }
}

function productEditor(parent,request,accounts,stale){
  const rows=node("div",undefined,"stack");rows.id="situation-scenario-products";
  const choices=[...empty,...accounts.map(row=>[row.id,row.label+" · "+formatMoney(row.opening)])];
  const byAccount=new Map(accounts.map(row=>[row.id,row]));
  function add(){
    if(rows.children.length>=20)return;
    const row=node("div",undefined,"event-editor stack");row.dataset.productId=crypto.randomUUID();
    const kind=field(row,"product_kind","Новый гипотетический продукт",{options:[
      ["new_loan","Кредит"],["asset_purchase","Покупка актива"]],value:"new_loan"});
    const account=field(row,"product_account","Денежный счёт",{options:choices});
    const label=field(row,"product_label","Название продукта");label.maxLength=120;
    const detail=node("div",undefined,"stack");row.append(detail);
    const dated=(name,title,{value=request.as_of,optional=false,limit=true}={})=>{
      const date=field(detail,name,title,{type:"date",value,required:!optional});
      date.min=request.as_of;if(limit)date.max=request.through;return date;
    };
    const currency=()=>byAccount.get(account.value)?.opening.currency;
    const common=()=>({kind:kind.value,id:row.dataset.productId,account_id:account.value,label:label.value});
    function build(){
      detail.replaceChildren();
      if(kind.value==="new_loan"){
        const amount=field(detail,"product_principal","Сумма кредита"),rate=field(detail,"product_rate","Годовая ставка, %",{value:"21"});
        const issue=dated("product_issue","Дата получения");
        const first=dated("product_first","Первый платёж",{value:shift(request.as_of,30),limit:false});
        const months=field(detail,"product_months","Количество ежемесячных платежей",{type:"number",value:"36"});
        months.min="1";months.max="600";months.step="1";
        const type=field(detail,"product_loan_kind","Тип платежей",{options:[
          ["annuity","Аннуитет"],["equal_principal","Равные доли основного долга"]],value:"annuity"});
        const basis=field(detail,"product_day_count","Начисление процентов",{options:[
          ["actual_365_fixed","Фактические дни / 365"],["actual_by_calendar_year","Фактические дни / календарный год"]],value:"actual_365_fixed"});
        const rateDate=dated("product_rate_date","Изменение ставки с (необязательно)",{value:"",optional:true});
        const nextRate=field(detail,"product_next_rate","Новая годовая ставка, %",{required:false});
        const earlyDate=dated("product_early_date","Досрочный платёж (необязательно)",{value:"",optional:true});
        const earlyAmount=field(detail,"product_early_amount","Сумма досрочного взноса",{required:false});
        const mode=field(detail,"product_early_mode","Режим досрочного погашения",{options:[
          ["reduce_term","Сократить срок"],["reduce_payment","Снизить платёж"]],value:"reduce_payment"});
        issue.addEventListener("change",()=>{first.min=shift(issue.value,1);if(first.value<first.min)first.value=shift(issue.value,30);});
        row.read=()=>{
          if(Boolean(rateDate.value)!==Boolean(nextRate.value.trim())||Boolean(earlyDate.value)!==Boolean(earlyAmount.value.trim()))
            throw Error("Укажите дату и сумму либо ставку для дополнительного события кредита.");
          return {...common(),terms:{principal:money(amount.value,currency()),annual_percent:decimal(rate.value,8),
            issued_on:issue.value,first_payment:first.value,months:Number(months.value),kind:type.value,day_count:basis.value,
            rate_changes:rateDate.value?[{effective_on:rateDate.value,annual_percent:decimal(nextRate.value,8)}]:[],
            prepayments:earlyDate.value?[{date:earlyDate.value,amount:money(earlyAmount.value,currency()),mode:mode.value}]:[]}};
        };
      }else{
        const purchase=dated("product_purchase","Дата покупки"),cost=field(detail,"product_cost","Полная стоимость покупки");
        const mode=field(detail,"product_asset_mode","Что происходит с активом",{options:[
          ["held","Остаётся к горизонту"],["sold","Продаётся полностью"]],value:"held"});
        const disposition=node("div",undefined,"stack");detail.append(disposition);
        let value,date;
        function rebuild(){
          disposition.replaceChildren();
          value=field(disposition,"product_value",mode.value==="held"?"Оценка на конец горизонта":"Чистая выручка от продажи");
          date=mode.value==="sold"?field(disposition,"product_sale_date","Дата продажи",{type:"date",value:request.through}):null;
          if(date){date.min=request.as_of;date.max=request.through;}
        }
        mode.addEventListener("change",rebuild);rebuild();
        row.read=()=>({...common(),purchase_on:purchase.value,cost:money(cost.value,currency()),
          horizon_value:mode.value==="held"?money(value.value,currency()):null,
          sale:mode.value==="sold"?{date:date.value,proceeds:money(value.value,currency())}:null});
      }
    }
    kind.addEventListener("change",build);build();
    row.append(button("Убрать продукт",()=>{row.remove();stale();}));rows.append(row);stale();
  }
  rows.addEventListener("input",stale);rows.addEventListener("change",stale);
  parent.append(node("h4","Новые кредиты и активы"),node("p","Кредит автоматически формирует выдачу и платежи. Покупка формирует расход и стоимость актива; продажа — выручку вместо остатка актива. Не дублируйте эти операции вручную.","muted-copy"),rows);
  if(accounts.length)parent.append(button("+ Добавить продукт в сценарий",add));
  return rows;
}

function savedPanel(parent,state,snapshot){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-saved-scenarios";
  panel.append(node("h3","Сохранённые варианты"),node("p","Исторические расчёты и их предположения сохраняются отдельно от финансовых фактов. Просмотр не пересчитывает исходные остатки.","muted-copy"));
  const list=node("div",undefined,"stack"),detail=node("div",undefined,"stack");
  list.id="situation-saved-list";detail.id="situation-saved-detail";
  const base="/situations/"+encodeURIComponent(snapshot.id)+"/scenarios";
  const alive=()=>state.active()&&panel.isConnected;
  async function show(id,revision){
    detail.replaceChildren(node("p","Загрузка сохранённого варианта…"));
    try{
      const data=await state.api(base+"/"+encodeURIComponent(id)+"?revision="+encodeURIComponent(revision));
      if(!alive())return;
      detail.replaceChildren(node("h4",data.label+" · версия "+data.revision),
        node("p","Сохранён "+data.created_at+" · версия состава "+data.situation_revision+" · "+data.calculation_version),
        node("p","Исторический снимок, не актуальный прогноз. Текущая версия состава: "+data.current_situation_revision+"."));
      const result=node("div",undefined,"stack");comparison(result,data.result);detail.append(result);
      const assumptions=node("details");assumptions.append(node("summary","Сохранённые предположения и исходные данные"));
      const raw=node("pre");raw.style.whiteSpace="pre-wrap";raw.style.overflowWrap="anywhere";
      raw.textContent=JSON.stringify(data.assumptions,null,2);assumptions.append(raw);detail.append(assumptions);
      const select=field(detail,"saved_revision","Версия сохранённого варианта",{options:[[String(data.revision),String(data.revision)]],value:String(data.revision)});
      const history=await state.api(base+"/"+encodeURIComponent(id)+"/revisions");
      if(!alive()||!select.isConnected)return;
      select.replaceChildren(...history.revisions.map(row=>new Option("Версия "+row.revision+" · "+row.created_at,String(row.revision))));
      select.value=String(data.revision);
      detail.append(button("Открыть выбранную версию",()=>state.run(()=>show(id,select.value))));
    }catch(error){if(alive())detail.replaceChildren(node("p","Не удалось открыть сохранённый вариант."));throw error;}
  }
  async function load(){
    const data=await state.api(base);
    if(!alive())return;
    list.replaceChildren();
    if(!data.scenarios.length)list.append(node("p","Нет сохранённых вариантов."));
    for(const row of data.scenarios){
      const card=node("div",undefined,"event-editor stack");card.dataset.savedScenario=row.id;
      card.append(node("strong",row.label),node("p","Версия "+row.revision+" · "+row.as_of+" — "+row.through+" · состав "+row.situation_revision),
        button("Открыть сохранённый вариант",()=>state.run(()=>show(row.id,row.revision))));
      list.append(card);
    }
  }
  panel.append(button("Обновить список вариантов",()=>state.run(async()=>{detail.replaceChildren();await load();})),list,detail);
  parent.append(panel);return {base,load,show};
}

async function saveControls(parent,state,data,request,saved){
  const list=await state.api(saved.base);
  if(!state.active()||!parent.isConnected)return;
  const rows=list.scenarios,id=crypto.randomUUID();
  const el=form(parent,"situation-scenario-save","Сохранить рассчитанный вариант",el=>state.run(async()=>{
    const v=fields(el),selected=rows.find(row=>row.id===v.saved_id);
    const result=await state.api(saved.base,{
      id:selected?.id??id,scenario_revision:selected?.revision??0,label:v.label,
      request:{...request,baseline_token:data.scenario.baseline_token}
    });
    if(!state.active()||!el.isConnected)return;
    parent.replaceChildren();comparison(parent,result.result);
    parent.append(node("p","Сохранён вариант «"+result.label+"», версия "+result.revision+"."));
    await saved.load();
  }));
  const select=field(el,"saved_id","Сохранение",{options:[["","Новый вариант"],...rows.map(row=>[row.id,row.label+" · версия "+row.revision])],required:false});
  const label=field(el,"label","Название варианта");label.maxLength=120;
  select.addEventListener("change",()=>{const row=rows.find(item=>item.id===select.value);if(row)label.value=row.label;});
  el.append(node("p","При выборе существующего варианта будет добавлена версия. Предыдущий результат останется неизменным. Сервер повторно проверит исходные данные.","muted-copy"),
    button("Сохранить вариант",null,"submit"));
}

function existingEditor(parent,request,data,stale){
  const accounts=data.scenario.accounts;
  const future=request.through>request.as_of;
  const sources=(data.scenario.existing_sources??[]).filter(row=>!row.future_actuals&&
    (row.kind==="property"||(future&&row.loan_account_eligible)));
  const byId=new Map(sources.map(row=>[row.id,row]));
  const rows=node("div",undefined,"stack");rows.id="situation-scenario-amendments";
  const choices=[...empty,...sources.map(row=>[row.id,row.label+" · "+formatMoney(row.value)])];
  function add(){
    if(rows.children.length>=20)return;
    const row=node("div",undefined,"event-editor stack");
    const object=field(row,"amend_object","Существующий продукт",{options:choices});
    const detail=node("div",undefined,"stack");row.append(detail);
    const dateField=(name,title,optional=false)=>{
      const date=field(detail,name,title,{type:"date",value:optional?"":shift(request.as_of,1),required:!optional});
      date.min=shift(request.as_of,1);date.max=request.through;return date;
    };
    function build(){
      detail.replaceChildren();
      const source=byId.get(object.value);
      if(!source){
        row.read=()=>{throw Error("Выберите существующий продукт.");};return;
      }
      const currency=source.value.currency,object_id=source.id;
      if(source.kind!=="property"){
        const rateDate=dateField("amend_rate_date","Изменение ставки с",true);
        const rate=field(detail,"amend_rate","Новая годовая ставка, %",{required:false});
        const earlyDate=dateField("amend_early_date","Дата досрочного взноса",true);
        const amount=field(detail,"amend_early_amount","Досрочная сумма",{required:false});
        const mode=field(detail,"amend_early_mode","Режим досрочного погашения",{options:[
          ["reduce_payment","Снизить платёж"],["reduce_term","Сократить срок"]],value:"reduce_payment"});
        detail.append(node("p","Сервер проверит исходный основной долг и заменит только неисполненные автоматические планы этого кредита.","muted-copy"));
        row.read=()=>{
          if(Boolean(rateDate.value)!==Boolean(rate.value.trim())||Boolean(earlyDate.value)!==Boolean(amount.value.trim()))
            throw Error("Укажите дату и ставку или сумму досрочного взноса.");
          if(!rateDate.value&&!earlyDate.value)throw Error("Добавьте изменение кредита.");
          return {kind:"loan",object_id,rate_changes:rateDate.value?[{effective_on:rateDate.value,annual_percent:decimal(rate.value,8)}]:[],
            prepayments:earlyDate.value?[{date:earlyDate.value,amount:money(amount.value,currency),mode:mode.value}]:[]};
        };
      }else{
        const eligible=accounts.filter(account=>account.opening.currency===currency);
        const canSell=future&&!source.sale_blocked&&eligible.length>0;
        const mode=field(detail,"amend_property_mode","Изменение недвижимости",{options:[
          ["revalue","Переоценить"],...(canSell?[["sell","Продать полностью"]]:[])],value:"revalue"});
        const body=node("div",undefined,"stack");detail.append(body);
        function disposition(){
          body.replaceChildren();
          const selling=mode.value==="sell";
          const amount=field(body,"amend_value",selling?"Чистая выручка":"Стоимость к горизонту",{value:source.value.amount});
          const account=selling?field(body,"amend_account","Счёт получения денег",{options:[...empty,...eligible.map(item=>[item.id,item.label])]}):null;
          const date=selling?field(body,"amend_sale_date","Дата продажи",{type:"date",value:request.through}):null;
          if(date){date.min=shift(request.as_of,1);date.max=request.through;}
          row.read=()=>({kind:"property",object_id,horizon_value:selling?null:money(amount.value,currency),
            sale:selling?{account_id:account.value,date:date.value,proceeds:money(amount.value,currency)}:null});
        }
        mode.addEventListener("change",disposition);disposition();
        if(source.sale_blocked)detail.append(node("p","Продажа заблокирована: залог, связанные планы или будущие операции.","muted-copy"));
      }
    }
    object.addEventListener("change",build);build();
    row.append(button("Убрать изменение продукта",()=>{row.remove();stale();}));
    rows.append(row);stale();
  }
  rows.addEventListener("input",stale);rows.addEventListener("change",stale);
  parent.append(node("h4","Изменения существующих продуктов"),
    node("p","Доступны собственные кредиты с датированным графиком и недвижимость с оценкой на дату факта. Распределённые кредиты и общая собственность пока не изменяются.","muted-copy"),rows);
  if(sources.length)parent.append(button("+ Изменить существующий продукт",add));
  else parent.append(node("p","Нет подходящих продуктов. Проверьте оценки, состав и привязку графика."));
  return rows;
}

function distributedEditor(parent,state,request,data,stale){
  const sources=(data.scenario.distributed_sources??[]).filter(row=>!row.future_actuals);
  const accounts=data.scenario.accounts,byId=new Map(sources.map(row=>[row.id,row]));
  const rows=node("div",undefined,"stack");rows.id="situation-distributed-amendments";
  const name=id=>state.catalog?.person?.find(row=>row.id===id)?.label??
    state.snapshot?.members.find(row=>row.kind==="person"&&row.id===id)?.label??id;
  function add(){
    if(rows.children.length>=10)return;
    const row=node("div",undefined,"event-editor stack");
    const loan=field(row,"distributed_loan","Распределённый кредит",{options:[...empty,...sources.map(s=>[s.id,s.label+" · "+formatMoney(s.opening.bank_principal)])]});
    const body=node("div",undefined,"stack");row.append(body);
    function build(){
      body.replaceChildren();
      const source=byId.get(loan.value);
      if(!source){row.read=()=>{throw Error("Выберите распределённый кредит.");};return;}
      const currency=source.currency,available=accounts.filter(a=>a.opening.currency===currency);
      const account=field(body,"distributed_account","Счёт заёмщика",{options:[...empty,...available.map(a=>[a.id,a.label])]});
      const matched=node("div",undefined,"stack");body.append(matched);
      function choosePlans(){
        matched.replaceChildren(node("strong","Исходные планы этого кредита"));
        for(const plan of data.plans.filter(p=>p.account_id===account.value&&p.due_on>request.as_of&&p.currency===currency)){
          const label=node("label",undefined,"inline-field"),check=node("input");
          check.type="checkbox";check.dataset.distributedPlan=plan.id;check.checked=source.linked_plan_ids.includes(plan.id);
          label.append(check,node("span",plan.due_on+" · "+plan.label+" · "+formatMoney({amount:plan.amount,currency})));
          matched.append(label);
        }
        matched.append(node("p","Выберите все планы, соответствующие исходному графику взносов и банковских платежей. Сервер сверит суммы по датам и направлениям.","muted-copy"));
      }
      account.addEventListener("change",choosePlans);choosePlans();
      function steps(title,key){
        const panel=node("div",undefined,"stack");panel.append(node("h4",title));
        const list=node("div",undefined,"stack");list.dataset.distributedSteps=key;panel.append(list);
        function addStep(){
          if(list.children.length>=60)return;
          const item=node("div",undefined,"event-editor stack");
          const date=field(item,"distributed_date","Дата операций",{type:"date",value:shift(request.as_of,1)});
          date.min=shift(request.as_of,1);date.max=request.through;
          const owner=field(item,"distributed_owner","Средства заёмщика на платёж",{value:"0"});
          const target=field(item,"distributed_target","Кому направить тело аванса",{options:[["","Пропорционально"],...source.participants.map(p=>[p.participant_id,p.label??name(p.participant_id)])],required:false});
          const people=node("div",undefined,"stack");item.append(people);
          function addPerson(){
            if(people.children.length>=source.participants.length)return;
            const person=node("div",undefined,"event-editor stack"),receiptId=crypto.randomUUID();
            const select=field(person,"distributed_person","Участник",{options:[...empty,...source.participants.map(p=>[p.participant_id,(p.label??name(p.participant_id))+" · остаток "+formatMoney(p.unapplied)])]});
            const receipt=field(person,"distributed_receipt","Полученный взнос",{value:"0"});
            const funding=field(person,"distributed_funding","Из средств участника в банк",{value:"0"});
            const principal=field(person,"distributed_reimburse_principal","Возврат аванса заёмщику: тело",{value:"0"});
            const interest=field(person,"distributed_reimburse_interest","Возврат аванса: ранее оплаченные проценты",{value:"0"});
            person.read=()=>({participant_id:select.value,id:receiptId,receipt:decimal(receipt.value),funding:decimal(funding.value),
              principal:decimal(principal.value),interest:decimal(interest.value)});
            person.append(button("Убрать участника",()=>{person.remove();stale();}));
            people.append(person);stale();
          }
          if(source.participants.length)item.append(button("+ Взнос или возмещение участника",addPerson));
          item.read=()=>{
            const participants=[...people.children].map(p=>p.read());
            if(new Set(participants.map(p=>p.participant_id)).size!==participants.length)throw Error("Участник указан повторно.");
            const ownerFunding=decimal(owner.value),day=date.value;
            const funding=participants.filter(p=>p.funding!=="0").map(p=>({participant_id:p.participant_id,amount:money(p.funding,currency)}));
            const receipts=participants.filter(p=>p.receipt!=="0").map(p=>({id:p.id,participant_id:p.participant_id,date:day,kind:"receipt",amount:money(p.receipt,currency)}));
            const reimbursements=participants.filter(p=>p.principal!=="0"||p.interest!=="0").map(p=>({participant_id:p.participant_id,date:day,principal:money(p.principal,currency),interest:money(p.interest,currency)}));
            return {date:day,receipts,reimbursements,payment:ownerFunding!=="0"||funding.length?{
              date:day,owner_funding:money(ownerFunding,currency),participant_funding:funding,owner_principal_target:target.value||null
            }:null};
          };
          item.append(button("Убрать дату",()=>{item.remove();stale();}));
          list.append(item);stale();
        }
        function addContract(refinance){
          if(list.children.length>=60)return;
          const item=node("div",undefined,"event-editor stack");item.dataset.distributedContract=refinance?"refinance":"rate";
          item.append(node("strong",refinance?"Рефинансирование напрямую между банками":"Изменение ставки действующего кредита"));
          const date=field(item,"contract_date","Дата",{type:"date",value:shift(request.as_of,1)});
          date.min=shift(request.as_of,1);date.max=refinance?shift(request.through,-1):request.through;
          const rate=field(item,"contract_rate","Новая годовая ставка, %",{value:"0"});
          const quote=refinance?field(item,"contract_payoff","Точная сумма закрытия старого банка"):null;
          const fee=refinance?field(item,"contract_fee","Комиссия из средств заёмщика",{value:"0"}):null;
          const basis=refinance?field(item,"contract_basis","Начисление процентов",{options:[["actual_365_fixed","Фактические дни / 365"],["actual_by_calendar_year","Фактические дни / календарный год"]],value:"actual_365_fixed"}):null;
          item.read=()=>({date:date.value,refinance:refinance?{refinance_on:date.value,horizon:request.through,
            quoted_payoff:money(quote.value,currency),new_annual_percent:decimal(rate.value,8),new_day_count:basis.value,owner_cash_fee:money(fee.value,currency)}:null,
            rate_change:refinance?null:{effective_on:date.value,annual_percent:decimal(rate.value,8)}});
          item.append(button("Убрать изменение договора",()=>{item.remove();stale();}));list.append(item);stale();
        }
        panel.append(button("+ Добавить дату операций",addStep),button("+ Изменить ставку кредита",()=>addContract(false)));
        if(shift(request.as_of,1)<request.through)panel.append(button("+ Рефинансировать кредит",()=>addContract(true)));
        body.append(panel);
        return ()=>[...list.children].map(item=>item.read()).sort((a,b)=>a.date.localeCompare(b.date));
      }
      const baseline=steps("Базовый график","baseline"),alternative=steps("Альтернативный график","alternative");
      const recovery=node("div",undefined,"stack");body.append(node("h4","Риск невозврата к горизонту"),node("p","Без допущения оценка возврата равна номиналу. Не изменяет долг и платежи.","muted-copy"),recovery);
      const claimants=Object.keys(source.opening.claims_by_participant??{});
      if(claimants.length)body.append(button("+ Задать долю возврата участника",()=>{
        if(recovery.children.length>=claimants.length)return;
        const item=node("div",undefined,"event-editor stack");
        const person=field(item,"recovery_person","Участник",{options:[...empty,...claimants.map(id=>[id,source.people[id]??name(id)])]});
        const share=field(item,"recovery_percent","Доля возврата, %",{type:"number",value:"100"});share.min="0";share.max="100";share.step="0.01";
        item.read=()=>({participant_id:person.value,recovery_bps:Math.round(Number(share.value)*100)});
        item.append(button("Убрать допущение",()=>{item.remove();stale();}));recovery.append(item);stale();
      }));
      row.read=()=>({loan_id:source.id,account_id:account.value,
        baseline_plan_ids:[...matched.querySelectorAll("input:checked")].map(el=>el.dataset.distributedPlan),
        baseline:baseline(),alternative:alternative(),recovery_stress:[...recovery.children].map(item=>item.read())});
    }
    loan.addEventListener("change",build);build();
    row.append(button("Убрать расчёт кредита",()=>{row.remove();stale();}));
    rows.append(row);stale();
  }
  rows.addEventListener("input",stale);rows.addEventListener("change",stale);
  parent.append(node("h4","Распределённые кредиты"),node("p","Сравните взносы участников, банковские платежи и возврат личных авансов. Если базовых платежей нет, оставьте базовый график пустым. Не дублируйте эти операции вручную. Все расчёты условны.","muted-copy"),rows);
  if(sources.length&&request.through>request.as_of)parent.append(button("+ Сравнить распределённый кредит",add));
  return rows;
}

function marketEditor(parent,request,data,stale){
  const sources=data.scenario.market_sources??[],rows=node("div",undefined,"stack");rows.id="situation-market-amendments";
  parent.append(node("h4","Портфель и маржинальная задолженность"),node("p","Сравните сделки, цены, начисления и оплату маржи. Все исходные планы брокерского счёта должны совпадать с базовым вариантом по датам и направлениям.","muted-copy"),rows);
  function add(){
    if(rows.children.length>=10)return;
    const row=node("div",undefined,"event-editor stack"),select=field(row,"market_object","Портфель",{options:[...empty,...sources.map(s=>[s.id,s.label+" · "+s.broker_account])]});
    const body=node("div",undefined,"stack");row.append(body);
    function build(){
      body.replaceChildren();const source=sources.find(s=>s.id===select.value);
      if(!source){row.read=()=>{throw Error("Выберите портфель.");};return;}
      const c=source.currency,m=raw=>money(raw,c),dated=(p,name,title,optional=false)=>{
        const date=field(p,name,title,{type:"date",value:optional?"":shift(request.as_of,1),required:!optional});date.min=shift(request.as_of,1);date.max=request.through;return date;
      };
      body.append(node("p","Брокерский счёт: "+source.broker_account+" · "+c));
      const planned=data.plans.filter(p=>p.account_id===source.account_id);
      if(planned.length)table(body,["Дата","Исходный план","Остаток"],planned.map(p=>[p.due_on,p.label,formatMoney({amount:p.amount,currency:c})]));
      function events(title,key,margin=false){
        const panel=node("div",undefined,"stack"),list=node("div",undefined,"stack");list.dataset.marketEvents=key;panel.append(node("h4",title),list);
        function addEvent(){
          if(list.children.length>=100)return;
          const item=node("div",undefined,"event-editor stack"),date=dated(item,"market_date","Дата");
          if(margin){
            const draw=field(item,"market_draw","Получение маржи",{value:"0"}),repay=field(item,"market_repay","Погашение тела",{value:"0"}),pay=field(item,"market_pay","Оплата начислений",{value:"0"}),capital=field(item,"market_capitalize","Капитализация начислений",{value:"0"});
            item.read=()=>({date:date.value,draw:m(draw.value),repay_principal:m(repay.value),pay_fees:m(pay.value),capitalize_fees:m(capital.value)});
          }else{
            const kind=field(item,"market_kind","Операция",{options:[["buy","Покупка"],["sell","Продажа"],["income","Доход"],["expense","Расход"],["mark","Оценка цены"]],value:"buy"}),symbol=field(item,"market_symbol","Инструмент"),quantity=field(item,"market_quantity","Количество",{value:"1"}),price=field(item,"market_price","Цена за штуку / сумма"),fee=field(item,"market_fee","Комиссия",{value:"0"});
            const sync=()=>{const trade=["buy","sell"].includes(kind.value);quantity.disabled=!trade;fee.disabled=kind.value==="mark";};kind.addEventListener("change",sync);sync();
            item.read=()=>kind.value==="mark"?{mark:{instrument:symbol.value,date:date.value,price:m(price.value)}}:{trade:{date:date.value,account:source.broker_account,instrument:symbol.value,kind:kind.value,quantity:quantity.disabled?"0":decimal(quantity.value,6),price:m(price.value),fee:m(fee.value)}};
          }
          item.append(button("Убрать операцию",()=>{item.remove();stale();}));list.append(item);stale();
        }
        panel.append(button("+ Добавить операцию",addEvent));body.append(panel);
        return ()=>[...list.children].map(item=>item.read());
      }
      const baseline=events("Базовые сделки и цены","baseline"),alternative=events("Альтернативные сделки и цены","alternative");
      let funding=()=>null;
      if(source.margin){
        body.append(node("p","Подтверждённый долг: "+formatMoney(source.margin.confirmed_debt)));
        const fees=field(body,"market_opening_fees","Из него неоплаченные начисления",{value:"0"}),haircut=field(body,"market_haircut","Дисконт обеспечения, % (необязательно)",{required:false}),stress=field(body,"market_stress","Падение цены в стресс-тесте, %",{required:false});
        const base=events("Базовые операции маржи","margin-baseline",true),alt=events("Альтернативные операции маржи","margin-alternative",true);
        const date=dated(body,"market_tariff_date","Новый единый тариф с (необязательно)",true),rate=field(body,"market_rate","Новая годовая ставка, %",{required:false});
        funding=()=>{if(Boolean(date.value)!==Boolean(rate.value.trim()))throw Error("Укажите дату и ставку.");
          const tariff=source.margin.tariffs.filter(t=>t.effective_from<=date.value).at(-1)??source.margin.tariffs[0];
          return {opening_unpaid_fees:m(fees.value),baseline_movements:base(),alternative_movements:alt(),alternative_tariffs:date.value?[{...tariff,effective_from:date.value,tiers:[{from_debt:m("0"),charge:{by:"annual_percent",value:decimal(rate.value,8)}}]}]:[],
            collateral_haircut_percent:haircut.value.trim()?decimal(haircut.value,8):null,stress_drop_percent:stress.value.trim()?decimal(stress.value,8):null};};
      }
      const path=read=>{const events=read();return {trades:events.flatMap(e=>e.trade?[e.trade]:[]),marks:events.flatMap(e=>e.mark?[e.mark]:[])};};
      row.read=()=>({kind:"market",object_id:source.id,market:{baseline:path(baseline),alternative:path(alternative),margin:funding()}});
    }
    select.addEventListener("change",build);build();row.append(button("Убрать портфель",()=>{row.remove();stale();}));rows.append(row);stale();
  }
  rows.addEventListener("input",stale);rows.addEventListener("change",stale);
  if(sources.length)parent.append(button("+ Сравнить портфель и маржу",add));else parent.append(node("p","Нет подходящих портфелей с подтверждёнными оценками и привязанным денежным счётом."));
  return rows;
}

function edits(parent,state,data,request,endpoint,output,saved){
  const accounts=data.scenario.accounts,plans=data.plans;
  const byAccount=new Map(accounts.map(row=>[row.id,row]));
  const byPlan=new Map(plans.map(row=>[row.id,row]));
  const accountOptions=[...empty,...accounts.map(row=>[row.id,row.label+" · "+formatMoney(row.opening)])];
  const planOptions=[...empty,...plans.map(row=>[row.id,row.due_on+" · "+row.label+" · остаток "+
    formatMoney({amount:row.remaining,currency:row.currency})])];
  const token=data.scenario.baseline_token;
  const alive=()=>state.active()&&parent.isConnected;
  const rows=node("div",undefined,"stack");rows.id="situation-scenario-changes";
  let productRows,amendmentRows,distributedRows,marketRows;
  const el=form(parent,"situation-scenario-edit","Изменения только в варианте",el=>state.run(async()=>{
    const changes=[...rows.children].map(row=>row.read());
    const products=[...productRows.children].map(row=>row.read());
    const amendments=[...amendmentRows.children,...marketRows.children].map(row=>row.read());
    const distributed_amendments=[...distributedRows.children].map(row=>row.read());
    output.replaceChildren(node("p","Сравнение вариантов…"));
    try{
      const answer=await state.api(endpoint,{...request,baseline_token:token,changes,products,amendments,distributed_amendments});
      if(!alive())return;
      comparison(output,answer);
      await saveControls(output,state,answer,{...request,changes,products,amendments,distributed_amendments},saved);
    }catch(error){
      if(alive())output.replaceChildren(node("p","Сравнение не выполнено. Если исходные данные изменились, загрузите базу заново."));
      throw error;
    }
  }));
  function stale(){
    output.replaceChildren(node("p","Вариант изменён. Нажмите «Сравнить сценарии»."));
  }
  function add(){
    if(rows.children.length>=100){state.report("Не более 100 изменений.",true);return;}
    const row=node("div",undefined,"event-editor stack");row.dataset.scenarioChange=crypto.randomUUID();
    const available=Object.entries(kinds).filter(([kind])=>kind==="add_flow"?accounts.length:
      kind==="transfer"?accounts.length>1:plans.length);
    if(!available.length)return;
    const kind=field(row,"kind","Изменение",{options:available,value:available[0][0]});
    const detail=node("div",undefined,"stack");row.append(detail);
    const dated=(name,title,value=request.as_of)=>{
      const date=field(detail,name,title,{type:"date",value});date.min=request.as_of;date.max=request.through;return date;
    };
    function build(){
      detail.replaceChildren();
      if(kind.value==="replace_plan"||kind.value==="omit_plan"){
        const plan=field(detail,"plan_id","Исходный план",{options:planOptions});
        if(kind.value==="omit_plan"){
          detail.append(node("p","Исключение не означает отмену юридического обязательства.","muted-copy"));
          row.read=()=>({kind:kind.value,plan_id:plan.value});return;
        }
        const date=dated("due_on","Новый срок"),amount=field(detail,"remaining","Новый неисполненный остаток");
        plan.addEventListener("change",()=>{
          const p=byPlan.get(plan.value);
          if(p){amount.value=p.remaining;date.value=p.due_on<request.as_of?request.as_of:p.due_on;}
        });
        row.read=()=>({kind:kind.value,plan_id:plan.value,due_on:date.value,
          remaining:money(amount.value,byPlan.get(plan.value)?.currency)});
      }else{
        const transfer=kind.value==="transfer";
        const source=field(detail,transfer?"from_account_id":"account_id",transfer?"Счёт-источник":"Денежный счёт",{options:accountOptions});
        const target=transfer?field(detail,"to_account_id","Счёт-получатель",{options:accountOptions}):null;
        const direction=transfer?null:field(detail,"direction","Направление",{options:[["in","Поступление"],["out","Расход"]],value:"out"});
        const date=dated("date","Дата"),amount=field(detail,"amount","Сумма");
        const label=field(detail,"label","Назначение");label.maxLength=120;
        row.read=()=>{
          const common={kind:kind.value,id:row.dataset.scenarioChange,date:date.value,
            amount:money(amount.value,byAccount.get(source.value)?.opening.currency),label:label.value};
          return transfer?{...common,from_account_id:source.value,to_account_id:target.value}:
            {...common,account_id:source.value,direction:direction.value};
        };
      }
    }
    kind.addEventListener("change",build);build();
    row.append(button("Убрать изменение",()=>{row.remove();stale();}));
    rows.append(row);stale();
  }
  rows.addEventListener("input",stale);rows.addEventListener("change",stale);
  el.append(node("p","Изменения не сохраняются и не проводят операции. Суммы планов — только ещё не исполненная часть.","muted-copy"),rows);
  if(accounts.length||plans.length)el.append(button("+ Добавить изменение",add));
  else el.append(node("p","Для альтернативы добавьте собственные денежные счета в ситуацию."));
  productRows=productEditor(el,request,accounts,stale);
  amendmentRows=existingEditor(el,request,data,stale);
  distributedRows=distributedEditor(el,state,request,data,stale);marketRows=marketEditor(el,request,data,stale);
  el.append(button("Сравнить сценарии",null,"submit"),button("Очистить вариант",()=>{
    rows.replaceChildren();productRows.replaceChildren();amendmentRows.replaceChildren();distributedRows.replaceChildren();marketRows.replaceChildren();comparison(output,data);
  }));
}

export function scenarioPanel(parent,state,snapshot){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-scenario";
  const editor=node("div",undefined,"stack"),output=node("div",undefined,"stack");
  output.id="situation-scenario-result";
  const endpoint="/situations/"+encodeURIComponent(snapshot.id)+"/scenario-preview";
  let saved;
  const el=form(panel,"situation-scenario-base","База для сравнения",el=>state.run(async()=>{
    const v=fields(el),request={revision:snapshot.revision,as_of:v.as_of,through:v.through,changes:[]};
    if(v.person_id)request.person_id=v.person_id;
    editor.replaceChildren();output.replaceChildren(node("p","Загрузка исходных данных…"));
    try{
      const data=await state.api(endpoint,request);
      if(!state.active()||!panel.isConnected)return;
      if(data.revision!==snapshot.revision)throw Error("Версия состава изменилась.");
      comparison(output,data);
      edits(editor,state,data,request,endpoint,output,saved);
      await saveControls(output,state,data,request,saved);
    }catch(error){
      if(state.active()&&panel.isConnected)output.replaceChildren(node("p","Не удалось загрузить базу сценария."));
      throw error;
    }
  }));
  panel.prepend(node("h3","Альтернативные сценарии"),node("p","Сравните разные будущие денежные потоки из одного исходного состояния. Добавляйте условные кредиты и новые активы с денежными платежами. Изменяйте условия существующих продуктов в модели, не меняя фактические договоры.","muted-copy"));
  const asOf=[snapshot.starts_on,[snapshot.on,today()].sort()[0]].sort().at(-1);
  const date=field(el,"as_of","Дата исходного состояния",{type:"date",value:asOf});
  date.min=snapshot.starts_on;date.max=today();
  const through=field(el,"through","Горизонт сравнения",{type:"date",value:shift(asOf,90)});
  const select=field(el,"person_id","Чьи денежные счета",{options:[["","Мои счета"]],required:false});
  function limits(){
    const value=select.value;
    select.replaceChildren(new Option("Мои счета",""));
    for(const row of snapshot.members.filter(row=>row.kind==="person"&&row.valid_from<=date.value&&(!row.valid_until||date.value<row.valid_until)))
      select.append(new Option(row.label,row.id));
    select.value=[...select.options].some(option=>option.value===value)?value:"";
    through.min=date.value;through.max=shift(date.value,366);
    if(through.value<through.min||through.value>through.max)through.value=shift(date.value,90);
  }
  date.addEventListener("change",limits);limits();
  el.addEventListener("change",()=>{editor.replaceChildren();output.replaceChildren();});
  el.append(button("Загрузить исходный сценарий",null,"submit"));
  panel.append(editor,output);saved=savedPanel(panel,state,snapshot);parent.append(panel);
}
