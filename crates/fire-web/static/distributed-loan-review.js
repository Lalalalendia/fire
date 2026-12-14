import {formatMoney,metricGrid} from "./object-cards.js";
import {node,field,button,form,fields,money,decimal,table,pages,loanPath} from "./distributed-loan-controls.js";

function reconciliationPanel(parent,state){
  const snapshot=state.snapshot,base=loanPath(snapshot.id);
  const panel=node("section",undefined,"panel parameters stack");panel.id="dist-cash-reconciliation";
  const output=node("div",undefined,"stack");output.id="dist-cash-matches";
  const revision=field(panel,"revision","Ревизия сверки",{options:[[String(snapshot.revision),"Текущая · "+snapshot.revision]],value:String(snapshot.revision)});
  const alive=()=>state.active()&&panel.isConnected;
  const kinds={receipt:"Взнос участника",refund:"Возврат участнику",bank_payment:"Оплата банку",refinance_fee:"Комиссия рефинансирования"};
  const statuses={matched:"Сверено",invalid:"Проводка изменилась или недоступна",unmatched:"Не сверено"};
  const load=async(offset=0)=>{
    const selected=Number(revision.value);
    const query=new URLSearchParams({revision:String(selected),offset:String(offset)});
    const result=await state.api(base+"/cash-matches?"+query);
    if(!alive())return;
    if(result.revision!==selected||Number(revision.value)!==selected)throw Error("Ревизия изменилась.");
    output.replaceChildren(node("p","Сверено "+result.matched+" из "+result.total+" внешних денежных событий · ревизия "+selected));
    if(!result.rows.length)output.append(node("p","Денежных событий для сверки нет."));
    for(const row of result.rows){
      const event=row.event,card=node("div",undefined,"event-editor stack");
      card.dataset.cashEvent=event.key;
      card.append(node("strong",kinds[event.kind]??event.kind),
        node("p",event.date+" · "+formatMoney(event.amount)+(event.participant_id?" · "+state.name(event.participant_id):"")));
      const status=node("p",statuses[row.status]);status.dataset.cashStatus=row.status;card.append(status);
      if(row.match){
        const m=row.match;
        card.append(node("p",(m.account_label??m.account_id)+" · "+(m.operation_label??m.operation_id)));
        const revoke=node("form",undefined,"stack");revoke.method="post";
        const label=node("label","Подтверждаю отзыв связи (проводка останется)","inline-field"),check=node("input");
        check.type="checkbox";check.name="confirmed";check.required=true;label.prepend(check);
        revoke.append(label,button("Отозвать сверку",null,"submit"));
        revoke.addEventListener("submit",e=>{
          e.preventDefault();state.run(async()=>{
            if(!check.checked)throw Error("Подтвердите отзыв.");
            await state.api(base+"/cash-matches/"+m.id+"/revoke",{revision:selected});
            if(alive())await load(offset);
          });
        });card.append(revoke);
      }else if(selected===snapshot.revision){
        const candidates=node("div",undefined,"stack");
        card.append(button("Найти операции журнала",()=>state.run(async()=>{
          const params=new URLSearchParams({revision:String(selected),event_key:event.key});
          const data=await state.api(base+"/cash-candidates?"+params);
          if(!alive()||!card.isConnected)return;
          candidates.replaceChildren();
          if(!data.rows.length){candidates.append(node("p","Точного свободного совпадения нет. Сначала запишите фактическую операцию в журнале."));return;}
          if(data.truncated)candidates.append(node("p","Показаны первые 100 совпадений; проверьте точную операцию."));
          const confirm=node("form",undefined,"stack");confirm.method="post";confirm.dataset.cashConfirm="";
          field(confirm,"candidate","Проводка / денежный счёт",{options:[["","Выберите вручную"],...data.rows.map((r,i)=>[
            String(i),r.happened_on+" · "+r.operation_label+" · "+r.account_label+" · "+formatMoney(r)
          ])]});
          const label=node("label","Подтверждаю, что это одно и то же денежное событие","inline-field"),check=node("input");
          check.type="checkbox";check.name="confirmed";check.required=true;label.prepend(check);
          confirm.append(label,button("Подтвердить сверку",null,"submit"));
          confirm.addEventListener("submit",e=>{
            e.preventDefault();state.run(async()=>{
              const v=fields(confirm),chosen=v.candidate===""?null:data.rows[Number(v.candidate)];
              if(!chosen||!check.checked)throw Error("Выберите и подтвердите операцию.");
              await state.api(base+"/cash-matches",{revision:selected,event_key:event.key,
                operation_id:chosen.operation_id,account_id:chosen.account_id});
              if(alive())await load(offset);
            });
          });candidates.append(confirm);
        })),candidates);
      }
      output.append(card);
    }
    const nav=node("div",undefined,"panel-heading");
    if(offset)nav.append(button("К началу сверки",()=>state.run(()=>load(0))));
    if(result.next_offset!==null)nav.append(button("Следующие события",()=>state.run(()=>load(result.next_offset))));
    if(nav.children.length)output.append(nav);
  };
  panel.prepend(node("h3","Сверка денежных операций с журналом"),node("p","Сопоставляйте уже записанные операции заёмщика. Сверка не меняет ни остаток, ни кредит. Возмещения личных авансов и уплата внутренних процентов распределяют ранее полученные деньги, поэтому не требуют второй проводки. Новая ревизия требует повторного подтверждения.","muted-copy"));
  revision.addEventListener("change",()=>output.replaceChildren());
  panel.append(button("Загрузить ревизии сверки",()=>state.run(async()=>{
    const rows=await pages(state.api,base+"/revisions","revisions");
    if(!alive())return;
    const value=revision.value;
    revision.replaceChildren(new Option("Текущая · "+snapshot.revision,String(snapshot.revision)));
    for(const row of rows.filter(row=>row.revision!==snapshot.revision))
      revision.append(new Option("Историческая · "+row.revision,String(row.revision)));
    revision.value=value;output.replaceChildren();
  })),button("Показать сверку денежных операций",()=>state.run(()=>load())),output);
  parent.append(panel);
}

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
  reconciliationPanel(parent,state);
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
