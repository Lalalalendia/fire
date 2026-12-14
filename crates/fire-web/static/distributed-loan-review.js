import {formatMoney,metricGrid} from "./object-cards.js";
import {node,field,button,form,fields,money,decimal,table,pages,loanPath} from "./distributed-loan-controls.js";

export function reviewPanel(parent,state){
  const s=state.snapshot,loan=s.terms.owner.loan,currency=loan.principal.currency;
  const path=loanPath(s.id)+"/revisions/"+s.revision+"/bank-checks";
  const statuses={match:"Совпадает",principal_only:"Совпадает только тело",mismatch:"Есть расхождение"};
  const result=node("div",undefined,"stack");result.id="dist-check-result";
  const render=rows=>{
    result.replaceChildren();
    if(!rows.length){result.append(node("p","Сверок для этой ревизии нет."));return;}
    table(result,["Источник","Результат","Тело: банк − расчёт","Проценты: банк − расчёт"],rows.map(row=>[
      row.source_ref,statuses[row.comparison.status]??row.comparison.status,
      formatMoney(row.comparison.principal_delta),formatMoney(row.comparison.interest_delta)]));
  };
  const el=form(parent,"dist-bank-check","Сверка с банковским остатком",el=>state.run(async()=>{
    const v=fields(el);
    const observed={as_of:loan.as_of,principal:money(v.principal,currency)};
    if(v.interest.trim())observed.accrued_interest=money(v.interest,currency);
    if(v.next_date||v.next_amount){
      if(!v.next_date||!v.next_amount.trim())throw Error("Укажите дату и сумму следующего платежа.");
      observed.next_payment={date:v.next_date,amount:money(v.next_amount,currency)};
    }
    const row=await state.api(path,{id:crypto.randomUUID(),source_ref:v.source_ref,observed});
    if(!state.active()||!result.isConnected)return;
    render([row]);state.report("Сверка сохранена для текущей ревизии.");
  }));
  el.append(node("p","Введите остаток из выписки на "+loan.as_of+". Сверка не меняет расчёт и не действует для новой ревизии.","muted-copy"));
  field(el,"source_ref","Источник / номер выписки").maxLength=120;
  field(el,"principal","Основной долг по банку");
  field(el,"interest","Неоплаченные проценты по банку (если известны)",{required:false});
  field(el,"next_date","Следующий платёж по выписке (необязательно)",{type:"date",required:false}).min=loan.as_of;
  field(el,"next_amount","Сумма следующего платежа",{required:false});
  el.append(button("Сохранить сверку",null,"submit"),button("Показать сверки текущей ревизии",()=>state.run(async()=>{
    const rows=await pages(state.api,path,"checks");if(state.active()&&result.isConnected)render(rows);
  })));
  el.parentElement.append(result);
  const section=node("section",undefined,"panel parameters stack"),history=node("div",undefined,"stack");
  section.append(node("h3","История изменений"),node("p","Предыдущие ревизии доступны только для просмотра.","muted-copy"),
    button("Загрузить ревизии",()=>state.run(async()=>{
      const rows=await pages(state.api,loanPath(s.id)+"/revisions","revisions");
      if(!state.active()||!history.isConnected)return;
      history.replaceChildren();const detail=node("div",undefined,"stack");
      table(history,["Ревизия","Дата расчёта","Название",""],rows.map(row=>[
        String(row.revision),row.as_of,row.label,button("Просмотреть",()=>state.run(async()=>{
          const old=await state.api(loanPath(s.id)+"/revisions/"+row.revision);
          if(!state.active()||!detail.isConnected)return;
          detail.replaceChildren(node("h4","Ревизия "+old.revision+" · "+old.terms.owner.loan.as_of));
          metricGrid(detail,[["Основной долг банку",formatMoney(old.result.owner.loan.bank_principal)],
            ["Неоплаченные проценты",formatMoney(old.result.owner.loan.bank_interest)],
            ["Личные требования",formatMoney(old.result.private?.remaining_claims??old.result.owner.owner_claims_total)]]);
        }))]));
      history.append(detail);
    })),history);
  parent.append(section);
}
export function privatePanel(parent,state){
  const s=state.snapshot,terms=s.terms,date=terms.owner.loan.as_of,currency=terms.owner.loan.principal.currency;
  const advances=terms.owner.advances;
  if(!advances.length)return;
  const agreements=terms.private_terms?.agreements??[];
  const key=row=>row.bank_payment_index+":"+row.participant_id;
  const title=row=>state.name(row.participant_id)+" · "+terms.owner.loan.payments[row.bank_payment_index].date+" · "+formatMoney(row.principal);
  const newAdvances=advances.filter(row=>!agreements.some(agreement=>key(agreement)===key(row)));
  if(newAdvances.length){
    const el=form(parent,"dist-private-agreement","Условия личного аванса",el=>state.run(async()=>{
      const v=fields(el),advance=newAdvances.find(row=>key(row)===v.advance);
      if(!advance)throw Error("Выберите личный аванс.");
      const next=structuredClone(terms);
      next.private_terms??={agreements:[],interest_payments:[]};
      next.private_terms.agreements.push({bank_payment_index:advance.bank_payment_index,
        participant_id:advance.participant_id,annual_percent:decimal(v.annual_percent,8),due_on:v.due_on||null});
      await state.save(next);
    }));
    el.append(node("p","Ставка действует с даты выбранного аванса. Указывайте только согласованные условия. Без срока возврата долг не считается просроченным автоматически.","muted-copy"));
    field(el,"advance","Аванс",{options:newAdvances.map(row=>[key(row),title(row)]),value:key(newAdvances[0])});
    field(el,"annual_percent","Внутренняя годовая ставка, %",{value:"0"});
    field(el,"due_on","Срок возврата (если согласован)",{type:"date",required:false});
    el.append(button("Сохранить условия",null,"submit"));
  }
  if(!s.result.private)return;
  const panel=node("section",undefined,"panel parameters stack");
  panel.append(node("h3","Личные соглашения"));
  table(panel,["Участник","Дата аванса","Срок","Ставка","Тело аванса","Внутренние проценты","Просрочено"],
    s.result.private.lots.map(row=>[state.name(row.participant_id),row.opened_on,row.due_on??"Не указан",
      row.annual_percent+"%",formatMoney(row.principal),formatMoney(row.private_interest_due),formatMoney(row.overdue)]));
  parent.append(panel);
  const eligible=advances.filter(row=>agreements.some(agreement=>key(agreement)===key(row)));
  if(!eligible.length)return;
  const el=form(parent,"dist-private-interest","Оплата внутренних процентов",el=>state.run(async()=>{
    const v=fields(el),advance=eligible.find(row=>key(row)===v.advance),next=structuredClone(terms);
    if(!advance||v.date<date)throw Error("Проверьте аванс и дату.");
    next.owner.loan.as_of=v.date;
    next.private_terms.interest_payments.push({id:crypto.randomUUID(),bank_payment_index:advance.bank_payment_index,
      participant_id:advance.participant_id,date:v.date,amount:money(v.amount,currency)});
    await state.save(next);
  }));
  el.append(node("p","Используются ранее полученные средства участника. Тело банка и аванса не уменьшаются.","muted-copy"));
  field(el,"advance","Аванс",{options:eligible.map(row=>[key(row),title(row)]),value:key(eligible[0])});
  field(el,"date","Дата",{type:"date",value:date}).min=date;
  field(el,"amount","Сумма процентов");
  el.append(button("Записать оплату процентов",null,"submit"));
}
