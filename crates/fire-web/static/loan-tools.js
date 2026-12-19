import {displayDate,exactWhole} from "./calculator-ui.js";

const dayCountField = ["day_count","База дней по договору","select","actual_by_calendar_year",false,[
  ["actual_365_fixed","Всегда 365"], ["actual_by_calendar_year","365 или 366 по календарному году"],
]];
const rateChangeField = ["rate_changes","Изменения ставки · дата начала;новая годовая ставка в %","textarea","",true];
const prepaymentModes = {"срок":"reduce_term","платёж":"reduce_payment","платеж":"reduce_payment"};

export function parseLoanPrepayment(cells,currency,money) {
  const [date,amount,mode]=cells;
  if(cells.length!==3||!date||!amount||!Object.hasOwn(prepaymentModes,mode))
    throw new Error("Укажите дату, сумму и режим досрочного взноса. Пример 2024-02-15;10000;срок. Для снижения платежа укажите «платёж».");
  return {date,amount:money(amount,currency),mode:prepaymentModes[mode]};
}

export function loanTools({money, decimal, rows, format, figures, notice, table}) {
  const rateChanges = value => rows(value).map(cells => {
    if(cells.length !== 2 || !cells[0] || !cells[1]) {
      throw new Error("Для изменения ставки укажите дату и новую годовую ставку.");
    }
    return {effective_on:cells[0], annual_percent:decimal(cells[1])};
  });
  const prepayments = (value,currency) => rows(value).map(cells=>parseLoanPrepayment(cells,currency,money));
  return {
    "loan-schedule": {
      fields:[
        ["principal","Сумма кредита","text","100000"],
        ["annual_percent","Исходная ставка, % годовых","text","12"],
        rateChangeField,
        ["issued_on","Дата выдачи","date","2023-12-31"],
        ["first_payment","Первый платёж","date","2024-01-31"],
        ["payment_day","Число месяца для следующих платежей","integer","",true],
        ["months","Количество платежей","integer","12"],
        ["kind","Тип графика","select","annuity",false,[
          ["annuity","Аннуитетный"], ["equal_principal","Дифференцированный"],
        ]],
        dayCountField,
        ["as_of","Дата оценки остатка (если не указана — дата выдачи)","date","",true],
        ["prepayments","Досрочные взносы · ГГГГ-ММ-ДД;сумма;срок или платёж","textarea","",true],
      ],
      calendarFields:[
        ["monthly_anchor","Якорь при пустом числе платежа","select","first_payment",false,[
          ["first_payment","Число первого платежа"], ["issue_date","Число выдачи"],
        ]],
        ["convention","Перенос даты списания","select","unadjusted",false,[
          ["unadjusted","По календарной дате"], ["following","Следующий рабочий день"],
          ["modified_following","Следующий рабочий день в том же месяце, иначе предыдущий"],
          ["preceding","Предыдущий рабочий день"],
          ["modified_preceding","Предыдущий рабочий день в том же месяце, иначе следующий"],
        ]],
        ["accrual_cutoff","Дата окончания начисления","select","debit_date",false,[
          ["debit_date","Дата списания"], ["scheduled_date","Договорная дата"],
        ]],
        ["day_changes","Изменения числа платежа · дата вступления;число месяца","textarea","",true],
        ["holidays","Праздники и другие нерабочие даты · по одной дате ГГГГ-ММ-ДД на строку","textarea","",true],
        ["extra_working_days","Дополнительные рабочие даты · по одной дате ГГГГ-ММ-ДД на строку","textarea","",true],
      ],
      input(v,c) {
        if(v.as_of&&v.issued_on&&v.as_of<v.issued_on)
          throw new Error("Дата оценки остатка не может быть раньше даты выдачи кредита.");
        const dates = text => text.trim().split(/\s+/).filter(Boolean);
        return {principal:money(v.principal,c),annual_percent:decimal(v.annual_percent),rate_changes:rateChanges(v.rate_changes),issued_on:v.issued_on,
          first_payment:v.first_payment,payment_day:v.payment_day.trim()?exactWhole(v.payment_day,"Число месяца для следующих платежей"):undefined,
          months:exactWhole(v.months,"Количество платежей"),kind:v.kind,day_count:v.day_count,as_of:v.as_of||undefined,
          prepayments:prepayments(v.prepayments,c),
          calendar:{
            monthly_anchor:v.monthly_anchor, convention:v.convention, accrual_cutoff:v.accrual_cutoff,
            holidays:dates(v.holidays), extra_working_days:dates(v.extra_working_days),
            day_changes:rows(v.day_changes).map(([effective_on,day])=>({effective_on,day:exactWhole(day,"Новое число платежа")})),
          }};
      },
      render(r) {
        return [
          figures([["Все проценты по графику",format(r.total_interest)],
            ["Основной долг на "+displayDate(r.as_of),format(r.outstanding_principal)],
            ["Начисленные и неуплаченные проценты",format(r.accrued_interest)]]),
          notice("Новая ставка действует с указанной даты. Аннуитет пересчитывается с первого платежа, в проценты которого вошла новая ставка, на оставшийся срок. Основной долг на дату оценки учитывает списания по графику."),
          r.prepayments.length ? notice("Досрочный взнос в день планового списания учитывается после него. Взнос сначала покрывает начисленные проценты, затем основной долг.") : null,
          r.prepayments.length ? table("Досрочные взносы",
            ["Дата","Режим","Взнос","На проценты","На основной долг","Остаток долга","Остаток процентов","Излишек"],
            r.prepayments.map(p=>[displayDate(p.date),p.mode==="reduce_term"?"Срок":"Платёж",format(p.amount),
              format(p.paid_interest),format(p.paid_principal),format(p.remaining_principal),
              format(p.remaining_interest),format(p.excess)])) : null,
          r.payments.some(p=>p.remaining_interest)?notice("Если платёж не покрывает начисленные проценты, прогноз переносит остаток процентов отдельно от долга, без капитализации. Проверьте условия банка."):null,
          table("График по датам",["Договорная дата","Дата списания","Проценты по дату","Начало периода","Ставка на конец периода",
            "Остаток до взноса","Платёж","На основной долг","На проценты","Остаток долга","Перенесённые проценты"],
            r.payments.map(p=>[displayDate(p.scheduled_on),displayDate(p.date),displayDate(p.accrual_through),displayDate(p.accrual_start),p.annual_percent_at_cutoff+" %",format(p.opening_principal),
              format(p.payment),format(p.principal),format(p.interest),format(p.remaining),format(p.remaining_interest??{amount:"0",currency:p.payment.currency})])),
        ];
      },
    },
    "loan-payoff": {
      fields:[
        ["principal","Остаток основного долга","text","100000"],
        ["outstanding_interest","Неуплаченные проценты на дату остатка","text","",true],
        ["annual_percent","Ставка на дату остатка, % годовых","text","12"],
        rateChangeField,
        ["balance_on","Дата выдачи или дата остатка","date","2024-02-20"],
        ["payoff_on","Дата полного погашения","date","2024-02-29"],
        dayCountField,
        ["payments","Платежи после расчёта остатка · дата;сумма взноса, по порядку списания","textarea","",true],
      ],
      input(v,c) {
        if(v.payoff_on&&v.balance_on&&v.payoff_on<v.balance_on)
          throw new Error("Дата полного погашения не может быть раньше даты остатка.");
        return {principal:money(v.principal,c),annual_percent:decimal(v.annual_percent),rate_changes:rateChanges(v.rate_changes),
          outstanding_interest:v.outstanding_interest.trim()?money(v.outstanding_interest,c):undefined,
          balance_on:v.balance_on,payoff_on:v.payoff_on,day_count:v.day_count,
          payments:rows(v.payments).map(([date,amount])=>({date,amount:money(amount,c)}))};
      },
      render(r) {
        return [
          figures([["К полному погашению",format(r.total)],["Основной долг",format(r.principal)],
            ["Неуплаченные проценты",format(r.interest)],["Дней начисления",String(r.accrued_days)]]),
        notice("Ставка меняется с указанной даты. На дату взноса сначала начисляются проценты, затем взнос идёт на проценты и основной долг. Проверьте порядок списания, округление и комиссии в договоре."),
          r.payments.length ? table("Распределение взносов",
            ["Дата","Взнос","На проценты","На основной долг","Остаток долга","Остаток процентов","Излишек"],
            r.payments.map(p=>[displayDate(p.date),format(p.amount),format(p.paid_interest),format(p.paid_principal),
              format(p.remaining_principal),format(p.remaining_interest),format(p.excess)])) : null,
        ];
      },
    },
  };
}
