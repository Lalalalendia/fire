import {formatMoney,metricGrid} from "./object-cards.js";
import {node,field,button,form,fields,money,decimal,table,loanPath} from "./distributed-loan-controls.js";

export function contractPanel(parent,state){
  const snapshot=state.snapshot,loan=snapshot.terms.owner.loan,currency=loan.principal.currency;
  const base=loanPath(snapshot.id),path=base+"/contract-preview";
  const terms=node("section",undefined,"panel parameters stack");
  terms.append(node("h3","История процентной ставки"));
  const rollovers=loan.refinancings??[];
  const history=[[loan.balance_on,"Первый договор",loan.annual_percent+"%"],
    ...loan.rate_changes.map(row=>[row.effective_on,"Изменение ставки",row.annual_percent+"%"]),
    ...rollovers.map(row=>[row.date,"Новый договор (со следующего дня)",row.new_annual_percent+"%"])];
  history.sort((a,b)=>a[0].localeCompare(b[0]));
  table(terms,["Дата","Событие","Годовая ставка"],history);
  if(rollovers.length){
    metricGrid(terms,[["Комиссии заёмщика",formatMoney(snapshot.result.owner.owner_refinance_fees)]]);
    table(terms,["Дата перехода","Новый банковский долг","Комиссия"],rollovers.map(row=>[
      row.date,formatMoney(row.quoted_payoff),formatMoney(row.owner_cash_fee)]));
  }
  const bankHistory=node("div",undefined,"stack");
  terms.append(button("Показать банковские договоры",()=>state.run(async()=>{
    const data=await state.api(base+"/contracts");
    if(!state.active()||!bankHistory.isConnected)return;
    bankHistory.replaceChildren();
    table(bankHistory,["Договор","Банковский объект","Дата","Источник"],data.contracts.map(row=>[
      String(row.contract_index+1)+(row.bank_object_id===snapshot.bank_object_id?" · текущий":" · завершён"),
      state.banks.find(bank=>bank.id===row.bank_object_id)?.label??row.bank_object_id,row.starts_on,row.source_ref??"Исходный договор"]));
  })),bankHistory);
  parent.append(terms);
  const rateOutput=node("div",undefined,"stack");rateOutput.id="dist-rate-result";
  const rateForm=form(parent,"dist-rate-preview","Изменение ставки по действующему договору",el=>state.run(async()=>{
    rateOutput.replaceChildren();
    const v=fields(el);
    const data=await state.api(path,{revision:snapshot.revision,kind:"rate",request:{
      change:{effective_on:v.effective_on,annual_percent:decimal(v.annual_percent,8)},horizon:v.horizon}});
    if(!state.active()||!rateOutput.isConnected)return;
    const p=data.proposal;
    metricGrid(rateOutput,[["Проценты по старым условиям",formatMoney(p.old_future_interest)],
      ["Проценты после изменения",formatMoney(p.new_future_interest)],
      ["Разница процентов",formatMoney(p.bank_interest_saved)]]);
    rateOutput.append(node("p","Сравнение с "+p.as_of+" по "+p.horizon+" без будущих платежей. Сохранение не пересчитывает закрытую историю."));
    const confirmation=form(rateOutput,"dist-confirm-rate","Подтвердить изменение",el=>state.run(async()=>{
      if(!el.elements.confirmed.checked)throw Error("Подтвердите условия банка.");
      await state.save(p.terms,data.revision);
    }));
    const label=node("label","Банк подтвердил новую ставку и дату её действия","inline-field"),check=node("input");
    check.name="confirmed";check.type="checkbox";check.required=true;label.prepend(check);confirmation.append(label);
    confirmation.append(button("Сохранить новую ставку",null,"submit"));
  }));
  rateForm.append(node("p","Только новая дата после текущего расчёта и всех ранее записанных изменений. Прошлые проценты сохраняются.","muted-copy"));
  field(rateForm,"effective_on","Дата начала новой ставки",{type:"date",value:loan.as_of}).min=loan.as_of;
  field(rateForm,"annual_percent","Новая годовая ставка, %");
  field(rateForm,"horizon","Горизонт сравнения",{type:"date",value:loan.as_of}).min=loan.as_of;
  rateForm.append(button("Сравнить ставки",null,"submit"));
  rateForm.parentElement.append(rateOutput);
  rateForm.addEventListener("input",()=>rateOutput.replaceChildren());
  rateForm.addEventListener("change",()=>rateOutput.replaceChildren());

  const output=node("div",undefined,"stack");output.id="dist-refinance-result";
  const el=form(parent,"dist-refinance-preview","Предварительное рефинансирование",el=>state.run(async()=>{
    output.replaceChildren();
    const v=fields(el);
    const request={refinance_on:v.refinance_on,horizon:v.horizon,quoted_payoff:money(v.quoted_payoff,currency),
      new_annual_percent:decimal(v.new_annual_percent,8),new_day_count:v.new_day_count,
      owner_cash_fee:money(v.owner_cash_fee,currency)};
    const data=await state.api(path,{revision:snapshot.revision,kind:"refinance",request});
    if(!state.active()||!output.isConnected)return;
    const p=data.proposal;
    metricGrid(output,[["Тело старого кредита",formatMoney(p.old_principal)],
      ["Начисленные проценты старого кредита",formatMoney(p.old_unpaid_interest)],
      ["Тело нового кредита",formatMoney(p.new_principal)],
      ["Будущие проценты по старому кредиту",formatMoney(p.old_future_interest)],
      ["Будущие проценты по новому кредиту",formatMoney(p.new_future_interest)],
      ["Комиссия из денег заёмщика",formatMoney(p.owner_cash_fee)],
      ["Разница расходов с комиссией",formatMoney(p.net_savings)],
      ["Сохраняются личные требования",formatMoney(p.personal_claims_at_transition)],
      ["Не применено средств участников",formatMoney(p.held_participant_cash_at_transition)]]);
    table(output,["Участник","Старое тело","Старые проценты","Новое тело","Личный долг","Всего должен"],
      p.participants.map(row=>[state.name(row.participant_id),formatMoney(row.old_principal),formatMoney(row.old_unpaid_interest),
        formatMoney(row.new_principal),formatMoney(row.personal_claim_at_transition),formatMoney(row.total_obligation_at_transition)]));
    output.append(node("p","Сравнение после "+p.refinance_on+" до "+p.horizon+" без будущих платежей. Не прогноз фактического графика.","muted-copy"));
    const contracts=await state.api(base+"/contracts");
    if(!state.active()||!output.isConnected)return;
    const used=new Set([...contracts.contracts.map(row=>row.bank_object_id),...state.loans.map(row=>row.bank_object_id)]);
    const options=state.bankOptions.filter(bank=>!used.has(bank.id)).map(bank=>[bank.id,bank.label]);
    if(!options.length){
      output.append(node("p","Создайте отдельный банковский объект нового кредита в разделе объектов. Затем обновите кредит и повторите расчёт."));
      return;
    }
    const confirmation=form(output,"dist-confirm-refinance","Записать завершённое рефинансирование",el=>state.run(async()=>{
      const v=fields(el);
      if(!el.elements.confirmed.checked)throw Error("Подтвердите фактическое закрытие и выдачу.");
      try{
        await state.api(base+"/refinance",{revision:data.revision,new_bank_object_id:v.new_bank_object_id,
          source_ref:v.source_ref,confirmed:true,request});
        if(state.active()){await state.reload();state.report("Новый договор сохранён.");}
      }catch(error){
        if(state.active())await state.reload().catch(()=>{});
        throw error;
      }
    }));
    confirmation.append(node("p","Старый договор закрыт банком, новый выдан на точную сумму погашения, комиссия фактически оплачена. FIRE только сохраняет сведения, не совершает банковские операции. Будущие ставки старого договора не переносятся.","muted-copy"));
    field(confirmation,"new_bank_object_id","Новый банковский объект",{options:[["","Выберите объект"],...options]});
    field(confirmation,"source_ref","Номер / источник подтверждения").maxLength=120;
    const label=node("label","Подтверждаю фактический переход на новый договор","inline-field"),check=node("input");
    check.name="confirmed";check.type="checkbox";check.required=true;label.prepend(check);confirmation.append(label);
    confirmation.append(button("Сохранить рефинансирование",null,"submit"));
  }));
  el.append(node("p","Новый кредит покрывает только точную сумму закрытия старого в той же валюте. Укажите сумму, подтверждённую банком, и отдельную комиссию заёмщика. Личные авансы не финансируются новым кредитом.","muted-copy"));
  field(el,"refinance_on","Дата закрытия старого кредита",{type:"date",value:loan.as_of}).min=loan.as_of;
  field(el,"quoted_payoff","Полная сумма закрытия по данным банка");
  field(el,"new_annual_percent","Ставка нового кредита, %");
  field(el,"new_day_count","Начисление процентов",{options:[["actual_365_fixed","Факт / 365"],["actual_by_calendar_year","По календарному году"]],value:rollovers.at(-1)?.new_day_count??loan.day_count});
  field(el,"owner_cash_fee","Комиссия за счёт заёмщика",{value:"0"});
  field(el,"horizon","Горизонт сравнения",{type:"date",value:loan.as_of}).min=loan.as_of;
  el.append(button("Сравнить условия рефинансирования",null,"submit"));
  el.parentElement.append(output);
  el.addEventListener("input",()=>output.replaceChildren());
  el.addEventListener("change",()=>output.replaceChildren());
}
