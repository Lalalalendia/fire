import {node,field,button,form,fields,table,money,decimal,cents} from "./distributed-loan-controls.js";
import {formatMoney} from "./object-cards.js";

const empty=[["","Выберите"]];
const shift=(day,delta)=>{const d=new Date(day+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+delta);return d.toISOString().slice(0,10);};

export function distributedEditor(parent,state,request,data,stale){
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

export function marketEditor(parent,request,data,stale){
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

export function stressPanel(parent,state,snapshot,data){
  const area=node("div",undefined,"stack");parent.append(area);
  const request={revision:snapshot.revision,as_of:data.as_of,through:data.through,person_id:data.person_id,changes:[]};
  const endpoint="/situations/"+encodeURIComponent(snapshot.id)+"/scenario-preview";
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

export function stressResults(parent,rows){
  const fmt=formatMoney;
  for(const row of rows){
    const panel=node("section",undefined,"panel stack");panel.dataset.stressResult="";
    panel.append(node("h4","Стресс-результат: "+row.assumptions.label));
    table(panel,["Валюта","Потерянные поступления","За горизонтом","Дополнительные расходы","Изменение денег"],
      row.cash_effects.map(e=>[e.currency,fmt(e.lost_receipts),fmt(e.deferred_receipts),fmt(e.extra_expenses),fmt(e.closing_cash_delta)]));
    table(panel,["Счёт","Остаток к концу","Минимум","Первый разрыв"],
      row.projection.accounts.map(a=>[a.label,fmt(a.result.expected.closing),fmt(a.result.expected.minimum),a.result.expected.first_shortfall??"Нет"]));
    table(panel,["Валюта","Остаток к концу","Первый разрыв","Уход ниже резерва"],
      row.projection.currencies.map(a=>[a.expected.opening.currency,fmt(a.expected.closing),a.expected.first_shortfall??"Нет",a.expected.first_below_reserve??"Нет"]));
    panel.append(node("p","Только чувствительность денежных потоков: юридические обязательства и оценка активов не изменены.","muted-copy"));parent.append(panel);
  }
}

export function scenarioStressControls(parent,state,data,calculate){
  const plans=data.scenario.alternative_plans.filter(p=>Number(p.remaining)>0&&(String(p.amount).startsWith("-")||p.due_on>=data.as_of));
  if(!plans.length)return;
  const list=node("div",undefined,"stack"),status=node("p",undefined,"muted-copy");
  function invalidate(){
    const save=parent.querySelector('#situation-scenario-save button[type="submit"]');
    if(save)save.disabled=true;
    status.textContent="Допущения изменены. Пересчитайте стресс-варианты перед сохранением.";
  }
  const el=form(parent,"situation-stress-variant","Стресс-проверки рассчитанного варианта",()=>state.run(async()=>{
    await calculate([...list.children].map(row=>row.read()));
  }));
  function addCase(initial=null){
    if(list.children.length>=5)return;
    const row=node("div",undefined,"event-editor stack");row.dataset.stressCase="";
    const label=field(row,"stress_label","Название",{value:initial?.label??"Стресс-вариант "+(list.children.length+1)});label.maxLength=120;
    const number=(name,title,value,max,step)=>{
      const input=field(row,name,title,{type:"number",value:String(value)});input.min="0";input.max=String(max);input.step=String(step);return input;
    };
    const cut=number("stress_cut","Неполученная доля, %",(initial?.receipt_cut_bps??0)/100,100,0.01);
    const delay=number("stress_delay","Задержка, дней",initial?.receipt_delay_days??0,366,1);
    const increase=number("stress_increase","Удорожание расходов, %",(initial?.expense_increase_bps??0)/100,100,0.01);
    for(const plan of plans){
      const incoming=!String(plan.amount).startsWith("-"),direction=incoming?"in":"out";
      const line=node("label",undefined,"inline-field"),check=node("input");
      check.type="checkbox";check.value=plan.id;check.dataset.stressDirection=direction;
      check.checked=(incoming?initial?.receipt_plan_ids:initial?.expense_plan_ids)?.includes(plan.id)??false;
      line.append(check,node("span",plan.due_on+" · "+(incoming?"Поступление: ":"Расход: ")+plan.label+" · "+formatMoney({amount:plan.remaining,currency:plan.currency})));row.append(line);
    }
    const selected=direction=>[...row.querySelectorAll('[data-stress-direction="'+direction+'"]:checked')].map(e=>e.value);
    row.read=()=>({label:label.value,receipt_plan_ids:selected("in"),expense_plan_ids:selected("out"),
      receipt_cut_bps:Math.round(Number(cut.value)*100),receipt_delay_days:Number(delay.value),expense_increase_bps:Math.round(Number(increase.value)*100)});
    row.append(button("Убрать стресс-вариант",()=>{row.remove();invalidate();}));list.append(row);
    if(!initial)invalidate();
  }
  list.addEventListener("input",invalidate);list.addEventListener("change",invalidate);
  for(const row of data.scenario.stress_cases??[])addCase(row.assumptions);
  el.append(node("p","Выберите планы именно альтернативы, включая расчётные платежи продуктов. До пяти независимых проверок.","muted-copy"),
    list,button("+ Добавить стресс-вариант",()=>addCase()),button("Пересчитать стресс-варианты",null,"submit"),status);
}


export function statementDebtEditor(parent,source,request,accounts){
  const currency=source.value.currency,linked=source.statement_debt_plans??[];
  const eligible=accounts.filter(row=>row.opening.currency===currency);
  const known=[...new Set(linked.map(row=>row.account_id))];
  const account=field(parent,"statement_account","Счёт погашения",{options:[...empty,...eligible.map(row=>[row.id,row.label])],
    value:known.length===1?known[0]:eligible.length===1?eligible[0].id:""});
  parent.append(node("p","Подтвердите разбивку остатка. Начисления и платежи задаются явно; проценты по условной ставке начисляются только на тело, без капитализации. Сначала погашаются начисления. Льготный период, штрафы и минимальный платёж автоматически не определяются.","muted-copy"));
  const principal=field(parent,"statement_principal","Основной долг",{value:source.value.amount});
  const charges=field(parent,"statement_charges","Неоплаченные проценты и комиссии",{value:"0"});
  const amounts=new Map();
  for(const plan of linked){
    const raw=String(plan.amount);
    if(raw.startsWith("-"))amounts.set(plan.due_on,(amounts.get(plan.due_on)??0n)+cents(raw.slice(1)));
  }
  const exact=n=>String(n/100n)+"."+String(n%100n).padStart(2,"0");
  function path(key,title){
    const panel=node("section",undefined,"stack"),list=node("div",undefined,"stack");
    list.dataset.statementPath=key;panel.append(node("h4",title));
    const rate=field(panel,"statement_rate","Условная ставка, % (пусто — явные проценты)",{required:false});
    const from=field(panel,"statement_rate_from","Начало условной ставки",{type:"date",value:shift(request.as_of,1)});
    from.min=shift(request.as_of,1);from.max=request.through;
    const basis=field(panel,"statement_day_count","Дневная база",{options:[["actual_365_fixed","Actual/365"],["actual_by_calendar_year","По календарному году"]],value:"actual_365_fixed"});
    const rules=node("details");rules.append(node("summary","Льготный период и минимальные платежи"));
    rules.append(node("p","Условная ставка задаёт дату начисления при нарушении льготы. При выполнении указанной суммы до срока проценты по моделируемому телу не начисляются до конца льготного периода. Штрафы не додумываются.","muted-copy"));
    const graceAmount=field(rules,"statement_grace_amount","Сумма для льготы (необязательно)",{required:false});
    const graceDue=field(rules,"statement_grace_due","Срок льготы",{type:"date",value:request.through,required:false});
    graceDue.min=shift(request.as_of,1);graceDue.max=request.through;
    const minima=node("div",undefined,"stack");rules.append(minima);
    function addMinimum(){
      if(minima.children.length>=24)return;
      const row=node("div",undefined,"event-editor stack");
      const after=field(row,"minimum_after","Платежи после",{type:"date",value:request.as_of});
      const due=field(row,"minimum_due","До даты включительно",{type:"date",value:request.through});
      const kind=field(row,"minimum_kind","Правило",{options:[["fixed","Фиксированная сумма"],["percent_of_statement","Процент от выписки с нижней границей"]],value:"fixed"});
      const amount=field(row,"minimum_amount","Сумма / остаток выписки",{value:"0"});
      const percent=field(row,"minimum_percent","Процент",{value:"0"});
      const floor=field(row,"minimum_floor","Нижняя граница",{value:"0"});
      const toggle=()=>{percent.disabled=kind.value==="fixed";floor.disabled=percent.disabled;};
      kind.addEventListener("change",toggle);toggle();
      row.read=()=>{
        const bps=kind.value==="fixed"?0n:cents(percent.value);
        if(bps<0n||bps>10000n)throw Error("Процент должен быть от 0 до 100.");
        return {after:after.value,due_on:due.value,rule:kind.value==="fixed"?
          {kind:"fixed",amount:money(amount.value,currency)}:
          {kind:"percent_of_statement",statement_balance:money(amount.value,currency),
            percent_bps:Number(bps),floor:money(floor.value,currency)}};
      };
      row.append(button("Убрать правило",()=>row.remove()));minima.append(row);
    }
    rules.append(button("+ Минимальный платёж",addMinimum));panel.append(rules);
    function add(date=shift(request.as_of,1),payment="0"){
      if(list.children.length>=366)return;
      const row=node("div",undefined,"event-editor stack");
      const day=field(row,"statement_date","Дата",{type:"date",value:date});day.min=shift(request.as_of,1);day.max=request.through;
      const interest=field(row,"statement_interest","Начисленные проценты",{value:"0"});
      const fees=field(row,"statement_fees","Начисленные комиссии",{value:"0"});
      const paid=field(row,"statement_payment","Платёж со счёта",{value:payment});
      row.read=()=>({date:day.value,interest:money(interest.value,currency),fees:money(fees.value,currency),payment:money(paid.value,currency)});
      row.append(button("Убрать дату",()=>row.remove()));list.append(row);
    }
    for(const [date,amount] of [...amounts.entries()].sort())add(date,exact(amount));
    panel.append(list,button("+ Добавить дату начислений / платежа",()=>add()));parent.append(panel);
    return ()=>({rate:rate.value.trim()?{annual_percent:decimal(rate.value,8),effective_on:from.value,day_count:basis.value}:null,
      steps:[...list.children].map(row=>row.read()),
      ...(graceAmount.value.trim()?{grace:{pay_by:graceDue.value,required_payment:money(graceAmount.value,currency)}}:{}),
      ... (minima.children.length?{minimums:[...minima.children].map(row=>row.read())}:{})});
  }
  const base=path("baseline","Базовый график (платежи сверяются с планами)");
  const alt=path("alternative","Альтернативный график");
  return ()=>({kind:"statement_debt",object_id:source.id,statement:{account_id:account.value,input:{
    as_of:request.as_of,through:request.through,opening_principal:money(principal.value,currency),
    opening_charges:money(charges.value,currency),baseline:base(),alternative:alt()
  }}});
}

export function statementDebtResults(parent,rows){
  const fmt=formatMoney;
  for(const row of rows.filter(r=>r.details.kind==="statement_debt")){
    const a=row.details.baseline,b=row.details.alternative,detail=node("details");
    detail.dataset.statementDebtResult="";detail.append(node("summary",row.label+" · Прогноз долга по выписке"));
    table(detail,["Показатель","База","Вариант"],[
      ["Долг к горизонту",fmt(a.closing_debt),fmt(b.closing_debt)],
      ["Основной долг",fmt(a.closing_principal),fmt(b.closing_principal)],
      ["Неоплаченные начисления",fmt(a.closing_charges),fmt(b.closing_charges)],
      ["Новые проценты",fmt(a.interest),fmt(b.interest)],["Новые комиссии",fmt(a.fees),fmt(b.fees)],
      ["Платежи",fmt(a.payments),fmt(b.payments)]
    ]);
    for(const [title,p] of [["Базовые даты",a],["Альтернативные даты",b]]){
      detail.append(node("h4",title));
      if(p.grace){const g=p.grace;
        table(detail,["Срок льготы","Требуется","Внесено","Условие","Начало процентов"],[[g.pay_by,fmt(g.required_payment),fmt(g.paid),g.met?"Выполнено":"Не выполнено",g.interest_from??"—"]]);
      }
      if(p.minimums?.length)table(detail,["После","До","Минимум","Внесено","Недостаёт"],p.minimums.map(r=>[
        r.after,r.due_on,fmt(r.required),fmt(r.paid),fmt(r.shortfall)]));
      table(detail,["Дата","Проценты","Комиссии","Платёж","Остаток долга"],p.points.map(v=>[
        v.date,fmt(v.interest),fmt(v.fees),fmt(v.payment),fmt(v.debt)]));
    }
    parent.append(detail);
  }
}
