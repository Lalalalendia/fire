const dayCountField = ["day_count","База дней по договору","select","actual_by_calendar_year",false,[
  ["actual_365_fixed","Всегда 365"], ["actual_by_calendar_year","365 или 366 по календарному году"],
]];

export function loanTools({money, decimal, rows, format, figures, notice, table}) {
  return {
    "loan-schedule": {
      fields:[
        ["principal","Сумма кредита","text","100000"],
        ["annual_percent","Фиксированная ставка, % годовых","text","12"],
        ["issued_on","Дата выдачи","date","2023-12-31"],
        ["first_payment","Первый платёж","date","2024-01-31"],
        ["payment_day","Число месяца для следующих платежей","number","",true],
        ["months","Количество платежей","number","12"],
        ["kind","Тип графика","select","annuity",false,[
          ["annuity","Аннуитетный"], ["equal_principal","Дифференцированный"],
        ]],
        dayCountField,
        ["as_of","Дата оценки остатка","date","2024-02-15",true],
      ],
      input(v,c) {
        return {principal:money(v.principal,c),annual_percent:decimal(v.annual_percent),issued_on:v.issued_on,
          first_payment:v.first_payment,payment_day:v.payment_day?Number(v.payment_day):undefined,
          months:Number(v.months),kind:v.kind,day_count:v.day_count,as_of:v.as_of||undefined};
      },
      render(r) {
        return [
          figures([["Все проценты по графику",format(r.total_interest)],
            ["Основной долг на "+r.as_of,format(r.outstanding_principal)],
            ["Начисленные к этой дате проценты",format(r.accrued_interest)]]),
          notice("Расчёт для фиксированной ставки. Платёж в коротком месяце приходится на последний календарный день. На дату оценки учитываются все платежи по графику включительно."),
          table("График по датам",["Начало периода","К оплате","Остаток до взноса","Платёж","На основной долг","Проценты","Остаток"],
            r.payments.map(p=>[p.accrual_start,p.date,format(p.opening_principal),
              format(p.payment),format(p.principal),format(p.interest),format(p.remaining)])),
        ];
      },
    },
    "loan-payoff": {
      fields:[
        ["principal","Остаток основного долга","text","100000"],
        ["outstanding_interest","Неуплаченные проценты на дату остатка","text","",true],
        ["annual_percent","Ставка, % годовых","text","12"],
        ["balance_on","Дата выдачи или дата остатка","date","2024-02-20"],
        ["payoff_on","Дата полного погашения","date","2024-02-29"],
        dayCountField,
        ["payments","Платежи после расчёта остатка · дата;сумма взноса, по порядку списания","textarea","",true],
      ],
      input(v,c) {
        return {principal:money(v.principal,c),annual_percent:decimal(v.annual_percent),
          outstanding_interest:v.outstanding_interest.trim()?money(v.outstanding_interest,c):undefined,
          balance_on:v.balance_on,payoff_on:v.payoff_on,day_count:v.day_count,
          payments:rows(v.payments).map(([date,amount])=>({date,amount:money(amount,c)}))};
      },
      render(r) {
        return [
          figures([["К полному погашению",format(r.total)],["Основной долг",format(r.principal)],
            ["Неуплаченные проценты",format(r.interest)],["Дней начисления",String(r.accrued_days)]]),
          notice("Прогноз для постоянной ставки. На дату взноса сначала начисляются проценты, затем взнос идёт на проценты и основной долг. Проверьте порядок списания, округление и комиссии в договоре."),
          r.payments.length ? table("Распределение взносов",
            ["Дата","Взнос","На проценты","На основной долг","Остаток долга","Остаток процентов","Излишек"],
            r.payments.map(p=>[p.date,format(p.amount),format(p.paid_interest),format(p.paid_principal),
              format(p.remaining_principal),format(p.remaining_interest),format(p.excess)])) : null,
        ];
      },
    },
  };
}
