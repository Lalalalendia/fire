import {formatMoney,metricGrid} from "./object-cards.js";
import {contributionPanel} from "./distributed-loan-contributions.js";
import {node,button,table,loanPath} from "./distributed-loan-controls.js";

const statuses={
  overdue_at_snapshot:"Просрочено на дату расчёта",
  deadline_passed_unverified:"Срок прошёл · проверьте актуальность",
  due_today:"Срок сегодня",
  due_soon:"В ближайшие 7 дней",
  scheduled:"Запланировано"
};
function bankSummary(output,bank){
  output.append(node("h4","Ближайший банковский платёж"));
  if(!bank.next_payment){
    output.append(node("p",bank.evidence==="missing"?
      "Нет банковской сверки текущей ревизии. Проверьте выписку.":
      "В последней сверке не указан следующий платёж."));
    return;
  }
  const p=bank.next_payment;
  output.append(node("p",p.due_on+" · "+statuses[p.status]));
  metricGrid(output,[["По выписке",formatMoney(p.amount)],
    ["Не применено средств участников",formatMoney(p.participant_cash_held)],
    ["Минимально не покрыто поступлениями",formatMoney(p.minimum_unfunded)]]);
  output.append(node("p","Источник: "+bank.source_ref+" · "+bank.observed_on));
  if(bank.check_status==="mismatch")output.append(node("p","Остатки банка и расчёта расходятся. Требуется сверка."));
  output.append(node("p","Это нижняя граница нехватки, а не проверка наличия денег на счёте. Средства принадлежат конкретным участникам. Прошедший банковский срок не доказывает просрочку.","muted-copy"));
}
export function calendarPanel(parent,state,{accessId=null,onDenied=null}={}){
  const panel=node("section",undefined,"panel parameters stack");
  panel.id=accessId?"dist-shared-calendar":"dist-calendar";
  const output=node("div",undefined,"stack");output.className="dist-calendar-result stack";
  let seq=0;
  const path=accessId?"/shared-distributed-loans/"+encodeURIComponent(accessId)+"/calendar":
    loanPath(state.snapshot.id)+"/calendar";
  const expectedRevision=state.snapshot?.revision;
  const load=async()=>{
    const current=++seq,alive=()=>state.active()&&panel.isConnected&&current===seq;
    output.replaceChildren(node("p","Загрузка календаря…"));
    try{
      const data=await state.api(path);
      if(!alive())return;
      output.replaceChildren(node("p","Расчёт на "+data.as_of+" · календарь на "+data.reference_date));
      if(!accessId&&data.revision!==expectedRevision){
        output.replaceChildren(node("p","Кредит изменён. Обновите кредит целиком."));
        return;
      }
      if(data.snapshot_stale)output.append(node("p","Расчёт устарел относительно даты календаря. Суммы показаны на сохранённую дату; новые проценты и платежи не учтены."));
      if(!accessId)bankSummary(output,data.bank);
      output.append(node("h4","Личные обязательства"));
      metricGrid(output,[["Просрочено на дату расчёта",formatMoney(data.private_overdue_at_snapshot)],
        ["Долг без согласованного срока",formatMoney(data.private_undated)]]);
      if(!data.private_deadlines.length)output.append(node("p","Нет непогашенных авансов с установленными сроками."));
      else {
        const headers=[...(accessId?[]:["Участник"]),"Срок возврата","Остаток на дату расчёта","Состояние"];
        table(output,headers,data.private_deadlines.map(row=>[
          ...(accessId?[]:[state.name(row.participant_id)]),row.due_on,
          formatMoney(row.remaining_at_snapshot),statuses[row.status]??row.status
        ]));
      }
    }catch(error){
      if(!alive())return;
      if(accessId&&error.status===404&&onDenied){await onDenied();return;}
      if(alive())output.replaceChildren(node("p","Не удалось загрузить календарь. Обновите данные."));
    }
  };
  panel.append(node("h3","Календарь обязательств"),
    node("p","Напоминания по сохранённым данным. Денежные операции не выполняются.","muted-copy"),
    button("Обновить календарь",()=>state.run(load)),output);
  parent.append(panel);void load();
  contributionPanel(parent,state,{accessId,onDenied});
}
