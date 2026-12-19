import {formatMoney,metricGrid} from "./object-cards.js";
import {node,field,button,form,fields,money,cents,table,loanPath} from "./distributed-loan-controls.js";

const utcToday=()=>new Date().toISOString().slice(0,10);

function context(state){
  const s=state.snapshot;
  return {s,date:s.terms.owner.loan.as_of,currency:s.terms.owner.loan.principal.currency,
    people:s.result.participants,targets:[["","Пропорционально остаткам"],
      ...s.result.owner.loan.participants.map(person=>[person.participant_id,state.name(person.participant_id)])]};
}
function paymentFields(el,ctx,state,forecast=false){
  const date=field(el,"date",forecast?"Дата будущего платежа":"Дата банковского платежа",{type:"date",value:ctx.date});
  date.min=ctx.date;
  if(!forecast)date.max=utcToday();
  for(const person of ctx.people){
    field(el,"funding-"+person.participant_id,state.name(person.participant_id)+
      (forecast?" · будущий взнос":" · доступно "+formatMoney(person.unapplied)),{value:"0"});
  }
  field(el,"owner_funding",forecast?"Дополнительный взнос заёмщика":"Собственные деньги заёмщика",{value:"0"});
  field(el,"owner_principal_target","Куда направить тело личного взноса",{options:ctx.targets,required:false});
}
function paymentRequest(v,ctx){
  return {date:v.date,owner_funding:money(v.owner_funding,ctx.currency),
    owner_principal_target:v.owner_principal_target||null,
    participant_funding:ctx.people.map(person=>({participant_id:person.participant_id,
      amount:money(v["funding-"+person.participant_id],ctx.currency)})).filter(item=>cents(item.amount.amount)>0n)};
}
export function paymentForm(parent,state){
  const ctx=context(state);
  const el=form(parent,"dist-payment","Банковский платёж",el=>state.run(async()=>{
    confirmation.replaceChildren();
    const request=paymentRequest(fields(el),ctx);
    if(request.date>utcToday())throw Error("Для будущего банковского платежа используйте прогноз.");
    const data=await state.api(loanPath(ctx.s.id)+"/payment-preview",{revision:ctx.s.revision,payment:request});
    if(!state.active()||!confirmation.isConnected)return;
    const p=data.proposal;
    metricGrid(confirmation,[["Тело платежа",formatMoney(p.payment.bank_principal)],
      ["Проценты",formatMoney(p.payment.bank_interest)],
      ["Новый основной долг",formatMoney(p.result.owner.loan.bank_principal)],
      ["Личные требования",formatMoney(p.result.private?.remaining_claims??p.result.owner.owner_claims_total)]]);
    table(confirmation,["Участник","Тело","Проценты","Личный аванс (тело / проценты)"],
      p.payment.allocations.map(item=>{
        const advance=p.advances.find(row=>row.participant_id===item.participant_id);
        return [state.name(item.participant_id),formatMoney(item.principal),formatMoney(item.interest),
          advance?formatMoney(advance.principal)+" / "+formatMoney(advance.interest):"—"];
      }));
    const apply=form(confirmation,"dist-confirm-payment","Подтвердить по данным банка",apply=>state.run(async()=>{
      const v=fields(apply);
      if(cents(v.principal)!==cents(p.payment.bank_principal.amount)||
        cents(v.interest)!==cents(p.payment.bank_interest.amount))
        throw Error("Банк применил другие суммы. Не сохраняйте этот расчёт.");
      if(!apply.elements.confirmed.checked)throw Error("Подтвердите фактический платёж банка.");
      if(request.date>utcToday())throw Error("Подтверждённый банковский платёж не может быть в будущем.");
      await state.save(p.terms,data.revision);
    }));
    apply.append(node("p","Внесите фактические компоненты уже проведённого банковского платежа. FIRE не отправляет платёж.","muted-copy"));
    field(apply,"principal","Тело по банку");
    field(apply,"interest","Проценты по банку");
    const label=node("label","Банк подтвердил платёж","inline-field"),check=node("input");
    check.name="confirmed";check.type="checkbox";check.required=true;label.prepend(check);apply.append(label);
    apply.append(button("Сохранить подтверждённый платёж",null,"submit"));
  }));
  el.append(node("p","Предварительный расчёт использует доступные поступления участников и собственные средства заёмщика.","muted-copy"));
  paymentFields(el,ctx,state);
  el.append(button("Рассчитать платёж",null,"submit"));
  const confirmation=node("div",undefined,"stack");confirmation.id="dist-payment-preview";
  el.parentElement.append(confirmation);
  el.addEventListener("input",()=>confirmation.replaceChildren());
  el.addEventListener("change",()=>confirmation.replaceChildren());
}
export function forecastForm(parent,state){
  const ctx=context(state);
  const el=form(parent,"dist-forecast","Сравнение досрочного взноса",el=>state.run(async()=>{
    output.replaceChildren();
    const v=fields(el),payment=paymentRequest(v,ctx);
    if(v.date<=ctx.date)throw Error("Укажите будущую дату платежа.");
    const receipts=payment.participant_funding.map(item=>({id:crypto.randomUUID(),participant_id:item.participant_id,
      date:payment.date,amount:item.amount,kind:"receipt"}));
    const baseline={...payment,owner_funding:money("0",ctx.currency),owner_principal_target:null};
    const plan=p=>({steps:[{payment:p,receipts}]});
    const data=await state.api(loanPath(ctx.s.id)+"/forecast",{revision:ctx.s.revision,forecast:{
      horizon:v.horizon,baseline:plan(baseline),alternative:plan(payment)}});
    if(!state.active()||!output.isConnected)return;
    const c=data.comparison;
    metricGrid(output,[["Экономия банковских процентов",formatMoney(c.bank_interest_saved)],
      ["Снижение основного долга",formatMoney(c.bank_principal_reduced)],
      ["Дополнительные личные вложения",formatMoney(c.additional_owner_outflow)],
      ["Дополнительные личные требования",formatMoney(c.additional_personal_claims)]]);
    table(output,["Сценарий","Основной долг","Проценты за период","Личные требования"],
      [["Обычный",c.baseline.closing],["С досрочным взносом",c.alternative.closing]].map(([label,point])=>[
        label,formatMoney(point.bank_principal),formatMoney(point.bank_interest_in_period),formatMoney(point.personal_claims)]));
    table(output,["Участник","Тело банка","Личные требования","Всего должен"],c.alternative.closing.participants.map(person=>[
      state.name(person.participant_id),formatMoney(person.bank_principal),formatMoney(person.personal_claim),formatMoney(person.total_obligation)]));
  }));
  el.append(node("p","Один будущий платёж и одинаковые взносы участников в двух сценариях. Прогноз не записывает операции.","muted-copy"));
  paymentFields(el,ctx,state,true);
  field(el,"horizon","Горизонт сравнения",{type:"date",value:ctx.date}).min=ctx.date;
  el.append(button("Сравнить сценарии",null,"submit"));
  const output=node("div",undefined,"stack");output.id="dist-forecast-result";el.parentElement.append(output);
  el.addEventListener("input",()=>output.replaceChildren());
  el.addEventListener("change",()=>output.replaceChildren());
}
