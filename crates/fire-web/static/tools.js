const form = document.querySelector("#tool-form");
const fields = document.querySelector("#tool-fields");
const summary = document.querySelector("#tool-output");
const status = document.querySelector("#tool-status");
const kind = form.elements.selected_tool;
const portfolioSave=document.querySelector("#portfolio-save-form");
let signedIn=false;
let portfolioDraft;
let portfolioReady;
const reconciliation = document.querySelector("#portfolio-ledger");
const tradeSelect = document.querySelector("#portfolio-ledger-trade");
const operationSelect = document.querySelector("#portfolio-ledger-operation");
const operationField = document.querySelector("#portfolio-ledger-match");
const reconcileButton = document.querySelector("#portfolio-ledger-action");
const reconcileStatus = document.querySelector("#portfolio-ledger-status");
let reconciliationRequest = 0;
let tradeMovements = [];
let journalMatches = [];
const postingAccountField = document.querySelector("#portfolio-posting-account-field");
const postingAccount = document.querySelector("#portfolio-posting-account");
const postingSummary = document.querySelector("#portfolio-posting-summary");
const postButton = document.querySelector("#portfolio-posting-action");
let pendingPost;
const currencies = ["RUB","BYN","KZT","USD","EUR"];
const money = (amount, currency) => ({amount:decimal(amount),currency});
const decimal = amount => amount.trim().replace(/\s/g,"").replace(",", ".");
const rows = value => value.split("\n").map(line => line.trim()).filter(Boolean).map(line => line.split(";").map(cell => cell.trim()));
const format = value => value ? new Intl.NumberFormat("ru",{style:"currency",currency:value.currency}).format(value.amount) : "—";

const tools = {
  "credit-chain": {
    fields: [
      ["purchase_on","Дата покупки","date","2024-06-30"], ["principal","Основной долг","text","100000"],
      ["opening","Свободные деньги","text","65000"], ["reserve","Резерв","text","0"],
      ["limit","Лимит кредитной карты","text","110000"], ["fee","Комиссия за оплату картой, %","text","0"],
      ["grace","Льготный период подтверждён договором","checkbox",false],
      ["installments","Платежи · дата;сумма;срок выплаты по карте. Оставьте срок пустым для оплаты деньгами.","textarea",
        "2024-06-30;25000;2024-09-30\n2024-07-14;25000;2024-10-31\n2024-07-28;25000;2024-10-31\n2024-08-11;25000;2024-11-30"],
      ["minimums","Минимальные платежи · срок выписки;дата платежа;сумма","textarea","",true],
      ["events","Другие движения · дата;in или out;сумма;название","textarea","",true],
    ],
    input(v,c) {
      return {purchase_on:v.purchase_on, principal:money(v.principal,c), opening:money(v.opening,c),
        reserve:money(v.reserve,c), limit:money(v.limit,c), card_grace_confirmed:v.grace==="on",
        financing_fee_percent:decimal(v.fee),
        installments:rows(v.installments).map(([date,amount,card_due])=>({date,amount:money(amount,c),card_due:card_due||null})),
        minimums:rows(v.minimums).map(([statement_due,date,amount])=>({statement_due,date,amount:money(amount,c)})),
        cash_events:rows(v.events).map(([date,direction,amount,label])=>({date,direction,amount:money(amount,c),label})),
      };
    },
    render(r,c) {
      const first = r.forecast.first_shortfall[c];
      return [
        figures([["Комиссии",format(r.fees)],["Максимальный долг по карте",format(r.largest_card_balance)],
          ["Первый дефицит",first??"—"],["Первое превышение лимита",r.first_limit_breach??"—"]]),
        r.card_terms_confirmed ? null : notice("Льготные условия не подтверждены. Выписки показаны по введённым датам без штрафных начислений."),
        table("Выписки",["К оплате","Сумма выписки","Минимум","Остаток к сроку"],r.bills.map(b=>[
          b.due,format(b.original_amount),b.minimum?b.minimum.date+" · "+format(b.minimum.amount):"—",format(b.final_payment)])),
        table("Основной долг по датам",["Дата","Рассрочка","Карта","Общий долг"],r.debt.map(d=>[
          d.date,format(d.installment_debt),format(d.card_debt),format(d.combined_debt)])),
        table("Свободные деньги",["Дата","Минимум дня","Остаток"],r.forecast.days.map(d=>[d.date,format(d.lowest),format(d.closing)])),
        transfer(r.forecast.days.flatMap(d=>d.events).filter(e=>e.label!=="Дата покупки")),
      ];
    },
  },
  bond: {
    fields:[
      ["settlement","Дата расчётов","date","2026-12-01"], ["nominal","Номинал на бумагу","text","1000"],
      ["quantity","Количество","text","2"], ["clean","Чистая цена, % номинала","text","98"],
      ["accrued","НКД на бумагу","text","15"], ["commission","Комиссия за покупку","text","10"],
      ["flows","Выплаты на бумагу · дата;купон;погашение номинала","textarea","2027-12-01;75;1000"],
      ["projected","Купоны или номинал заданы как прогноз","checkbox",false],
    ],
    input(v,c) {
      return {settlement:v.settlement,nominal:money(v.nominal,c),quantity:Number(v.quantity),
        clean_price_percent:decimal(v.clean),commission:money(v.commission,c),accrued_coupon_per_unit:money(v.accrued,c),
        projected_coupon:v.projected==="on",
        flows:rows(v.flows).map(([date,coupon,redemption])=>({date,coupon_per_unit:money(coupon,c),redemption_per_unit:money(redemption,c)}))};
    },
    render(r,c,input) {
      const annual = r.annual_yield_percent===null?"—":r.annual_yield_percent+" %";
      return [
        figures([["Сумма покупки",format(r.purchase_cost)],["НКД",format(r.accrued_coupon)],
          ["Купоны",format(r.coupon_total)],["Погашение",format(r.redemption_total)],
          ["Прибыль до налогов",format(r.gross_profit)],["Доходность по графику",annual]]),
        notice("Годовая доходность рассчитана по датированным потокам на базе фактических дней / 365."+ (r.projected_coupon?" Часть выплат задана как прогноз.":"")),
        table("Денежные потоки",["Дата","Операция","Сумма"],r.cash_events.map(e=>[e.date,e.label,(e.direction==="out"?"−":"+")+format(e.amount)])),
        compareBond(input,r),
      ];
    },
  },
  portfolio: {
    fields:[
      ["as_of","Дата оценки","date","2026-12-03"],
      ["trades","Операции · дата;счёт;бумага;buy/sell/income/expense;количество;цена или сумма;комиссия;валюта (необязательно)",
       "textarea","2026-12-01;Основной;OFZ;buy;10;960;30\n2026-12-02;Основной;OFZ;income;0;135;0\n2026-12-03;Другой;OFZ;buy;1;965;2"],
      ["marks","Оценки · бумага;дата;цена;валюта (необязательно)","textarea","OFZ;2026-12-03;980",true],
    ],
    input(v,c) {
      return {as_of:v.as_of,trades:rows(v.trades).map(([date,account,instrument,kind,quantity,price,fee,ccy])=>({
        date,account,instrument,kind,quantity:decimal(quantity),price:money(price,ccy||c),fee:money(fee,ccy||c),
      })),marks:rows(v.marks).map(([instrument,date,price,ccy])=>({instrument,date,price:money(price,ccy||c)}))};
    },
    render(r) {
      const totals=balances=>Object.values(balances).map(format).join(" · ")||"—";
      return [
        figures([["Реализованный результат",totals(r.realized_by_currency)],
          ["Оценка позиций с ценой",totals(r.valued_market_by_currency)],["Позиций без оценки",String(r.missing_marks)]]),
        notice("Себестоимость списывается по средней цене. Для дохода и расхода укажите количество 0 и общую денежную сумму."),
        table("Позиции по счетам",["Счёт","Бумага","Количество","Себестоимость","Оценка","Дата оценки","Переоценка","Реализовано"],
          r.positions.map(p=>[p.account,p.instrument,p.quantity,format(p.cost),format(p.market_value),p.mark_date??"—",format(p.unrealized),format(p.net_realized)])),
      ];
    },
  },
  ladder: {
    fields:[
      ["start","Начало расчёта","date","2026-12-01"], ["horizon","Горизонт","date","2028-02-01"],
      ["opening","Свободные деньги","text","300000"], ["reserve","Резерв","text","30000"],
      ["deposits","Вклады · открытие;погашение;сумма;ставка %;выплата at_maturity, monthly_payout или monthly_capitalization",
       "textarea","2026-12-01;2027-04-01;100000;11;at_maturity\n2026-12-01;2027-10-01;100000;12;at_maturity",true],
      ["bonds","Облигации · дата покупки;номинал;количество;цена %;НКД;комиссия;дата выплаты;купон;погашение. Повторите первые шесть полей для каждой выплаты одной позиции.",
       "textarea","2026-12-01;1000;20;98;15;10;2027-12-01;75;1000",true],
      ["events","Другие движения · дата;in или out;сумма;название","textarea","",true],
    ],
    input(v,c) {
      const bonds=new Map();
      for (const [settlement,nominal,quantity,clean,accrued,commission,date,coupon,redemption] of rows(v.bonds)) {
        const key=[settlement,nominal,quantity,clean,accrued,commission].join(";");
        const bond=bonds.get(key)??{settlement,nominal:money(nominal,c),quantity:Number(quantity),
          clean_price_percent:decimal(clean),accrued_coupon_per_unit:money(accrued,c),commission:money(commission,c),flows:[]};
        bond.flows.push({date,coupon_per_unit:money(coupon,c),redemption_per_unit:money(redemption,c)});
        bonds.set(key,bond);
      }
      return {start:v.start,horizon:v.horizon,opening:[money(v.opening,c)],reserves:[money(v.reserve,c)],
        deposits:rows(v.deposits).map(([start,maturity,principal,annual_percent,payment])=>
          ({start,maturity,principal:money(principal,c),annual_percent:decimal(annual_percent),payment})),bonds:[...bonds.values()],
        cash_events:rows(v.events).map(([date,direction,amount,label])=>({date,direction,amount:money(amount,c),label}))};
    },
    render(r,c) {
      const {calendar,locked_deposits}=r;
      return [
        figures([["Свободно на горизонте",format(calendar.closing[c])],["Вклады с более поздним сроком",format(locked_deposits[c])],
          ["Первый дефицит",calendar.first_shortfall[c]??"—"],["Первый день ниже резерва",calendar.first_below_reserve[c]??"—"]]),
        table("Календарь выплат",["Дата","События","Минимум","Остаток"],calendar.days.map(day=>
          [day.date,day.events.map(e=>e.label+" "+format(e.amount)).join(" · "),format(day.lowest),format(day.closing)])),
      ];
    },
  },
  margin: {
    fields:[
      ["start","Начало начислений","date","2026-12-01"], ["end","Последний день начислений","date","2026-12-05"],
      ["balances","Долг · дата;остаток","textarea","2026-12-01;8000\n2026-12-03;14000"],
      ["tariffs","Версии тарифа · дата;бесплатный лимит;база 360/365/366;выходные true/false;превышение true/false;порог;annual или fixed;ставка или плата",
       "textarea","2026-12-01;5000;365;true;true;0;annual;36,5\n2026-12-01;5000;365;true;true;10000;fixed;22"],
      ["collateral","Обеспечение · рыночная стоимость;дисконт %;снижение цены в сценарии %","textarea","20000;15;40",true],
    ],
    input(v,c) {
      const tariffs=new Map();
      for (const [effective_from,limit,basis,weekends,excess,threshold,type,value] of rows(v.tariffs)) {
        if (![weekends,excess].every(v=>v==="true"||v==="false") || !["annual","fixed"].includes(type)) throw new Error("Проверьте параметры тарифа.");
        const terms={free_limit:money(limit,c),day_basis:Number(basis),charge_weekends:weekends==="true",charge_on_excess:excess==="true"};
        const tariff=tariffs.get(effective_from) ?? {effective_from,...terms,tiers:[]};
        for(const [key,val] of Object.entries(terms)) if(JSON.stringify(tariff[key])!==JSON.stringify(val)) throw new Error("У строк одного тарифа должны совпадать общие условия.");
        tariff.tiers.push({from_debt:money(threshold,c),charge:type==="annual"
          ?{by:"annual_percent",value:decimal(value)}:{by:"fixed_per_day",value:money(value,c)}});
        tariffs.set(effective_from,tariff);
      }
      return {start:v.start,end:v.end,currency:c,tariffs:[...tariffs.values()],
        balances:rows(v.balances).map(([date,amount])=>({date,debt:money(amount,c)})),
        collateral:rows(v.collateral).map(([mark,haircut,drop])=>({mark:money(mark,c),
          haircut_percent:decimal(haircut),stress_drop_percent:decimal(drop)}))};
    },
    render(r) {
      return [
        figures([["Стоимость финансирования",format(r.total)],["Запас обеспечения",format(r.coverage)],
          ["Запас в стресс-сценарии",format(r.stressed_coverage)]]),
        notice("Запас рассчитан по указанным дисконтам и остатку долга. Порог принудительного закрытия зависит от условий брокера."),
        table("Начисления",["Дата","Версия тарифа","Долг","Комиссия"],r.daily.map(d=>[d.date,d.tariff_from,format(d.debt),format(d.charged)])),
      ];
    },
  },
};

function renderFields() {
  const inputs=[["currency","Валюта расчёта","select","RUB"], ...tools[kind.value].fields];
  fields.replaceChildren(...inputs.map(([name, title, type, value, optional]) => {
    const label=node("label",title,type==="checkbox"?"inline-field":"");
    const control=document.createElement(type==="textarea"||type==="select"?type:"input");
    control.name=name;
    if(type==="checkbox") {control.type=type;control.checked=value;label.prepend(control);return label;}
    if(type==="select") control.append(...currencies.map(code=>new Option(code)));
    if(control.tagName==="INPUT") {control.type=type;if(type==="text") control.inputMode="decimal";}
    control.value=value;
    control.required=!optional;
    label.append(control);
    return label;
  }));
  status.textContent="";
  status.removeAttribute("data-error");
  summary.replaceChildren();
  portfolioReady=undefined;
  showSave();
}

function node(tag,text,className) {
  const element=document.createElement(tag);
  element.textContent=text;
  if(className) element.className=className;
  return element;
}

function figures(items) {
  const panel=node("div","","panel tool-figures");
  const list=node("div","","details");
  for(const [label,value] of items) {
    const item=node("div","");
    item.append(node("span",label),node("strong",value));
    list.append(item);
  }
  panel.append(list);
  return panel;
}

function notice(text) {
  return node("p",text,"conditional tool-notice");
}

function table(title,columns,values) {
  const panel=node("details","","panel table-panel");
  panel.open=true;
  const scroll=node("div","","scroll");
  const table=node("table","");
  const head=table.createTHead().insertRow();
  head.append(...columns.map(column=>node("th",column)));
  const body=table.createTBody();
  for(const valuesRow of values) {
    const row=body.insertRow();
    row.append(...valuesRow.map(value=>node("td",value)));
  }
  scroll.append(table);
  panel.append(node("summary",title),scroll);
  return panel;
}

function compareBond(input, result) {
  const button=node("button","Сравнить облигации с кредитом и вкладом","secondary tool-transfer");
  button.type="button";
  button.addEventListener("click",()=>{
    try {
      sessionStorage.setItem("fire-bond",JSON.stringify({input,cost:result.purchase_cost}));
      location.assign("/?bond=1");
    } catch { status.textContent="Не удалось перенести облигацию в этом браузере."; }
  });
  return button;
}

function transfer(events) {
  if(!events.length) return null;
  const button=node("button","Перенести потоки в сравнение","secondary tool-transfer");
  button.type="button";
  button.addEventListener("click",()=>{
    if(events.length>512) {
      status.dataset.error="";
      status.textContent="В одном сравнении можно использовать до 512 движений.";
      return;
    }
    try {
      sessionStorage.setItem("fire-cash-events",JSON.stringify(events));
      location.assign("/?flows=1");
    } catch { status.textContent="Не удалось перенести потоки в этом браузере."; }
  });
  return button;
}

kind.addEventListener("change",()=>{
  renderFields();
  if (kind.value==="portfolio" && portfolioDraft) fillPortfolio(portfolioDraft.input);
});

function showSave() {
  portfolioSave.hidden=!(signedIn && kind.value==="portfolio" && portfolioReady);
  reconciliation.hidden=portfolioSave.hidden || !portfolioDraft?.revision || portfolioReady!==portfolioDraft.input;
  if (!reconciliation.hidden && reconciliation.open) refreshLedger().catch(reconciliationError);
}
form.addEventListener("input",()=>{
  portfolioReady=undefined;
  showSave();
});
form.addEventListener("submit",async event=>{
  event.preventDefault();
  const values=Object.fromEntries(new FormData(form));
  const name=kind.value;
  const tool=tools[name];
  const submit=form.querySelector('button[type="submit"]');
  submit.disabled=true;
  status.textContent="Выполняем расчёт…";
  status.removeAttribute("data-error");
  try {
    let payload;
    try { payload=tool.input(values,values.currency); }
    catch (error) { throw new Error(error instanceof TypeError ? "Заполните все столбцы в каждой строке." : error.message); }
    const response=await fetch("/api/v1/tools/"+name,{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
    const result=await response.json();
    if(!response.ok) throw new Error(result.error??"Не удалось выполнить расчёт.");
    if(kind.value===name) {
      status.textContent="";
      summary.replaceChildren(...tool.render(result,values.currency,payload).filter(Boolean));
      if (name==="portfolio") {
        portfolioReady=payload;
        showSave();
      }
    }
  } catch(error) {
    status.dataset.error="";
    status.textContent=error.message;
  } finally {submit.disabled=false;}
});
if (new URLSearchParams(location.search).get("tool")==="portfolio") kind.value="portfolio";
renderFields();

fetch("/api/v1/cabinet/accounts",{method:"HEAD"}).then(response=>{
  document.querySelector("#cabinet-nav").hidden=!(response.ok||response.status===401);
  signedIn=response.ok;
  showSave();
}).catch(()=>{});

const portfolioId=new URLSearchParams(location.search).get("portfolio");
if (portfolioId) {
  fetch("/api/v1/cabinet/portfolios/"+encodeURIComponent(portfolioId)).then(async response=>{
    if (!response.ok) throw new Error("Портфель недоступен. Проверьте вход в кабинет.");
    portfolioDraft=await response.json();
    kind.value="portfolio";
    renderFields();
    fillPortfolio(portfolioDraft.input);
    portfolioSave.elements.label.value=portfolioDraft.label;
    summary.replaceChildren(...tools.portfolio.render(portfolioDraft.result));
    portfolioReady=portfolioDraft.input;
    showSave();
  }).catch(error=>{status.dataset.error="";status.textContent=error.message;});
}

function fillPortfolio(input) {
  form.elements.as_of.value=input.as_of;
  form.elements.trades.value=input.trades.map(t=>[t.date,t.account,t.instrument,t.kind,t.quantity,t.price.amount,t.fee.amount,t.price.currency].join(";")).join("\n");
  form.elements.marks.value=input.marks.map(m=>[m.instrument,m.date,m.price.amount,m.price.currency].join(";")).join("\n");
}

portfolioSave.addEventListener("submit",async event=>{
  event.preventDefault();
  if (!portfolioReady) return;
  const button=portfolioSave.querySelector("button");
  button.disabled=true;
  try {
    const request={input:portfolioReady,label:portfolioSave.elements.label.value,id:portfolioDraft?.id??crypto.randomUUID(),
      revision:portfolioDraft?.revision};
    if (!portfolioDraft) portfolioDraft={id:request.id,input:request.input};
    const response=await fetch("/api/v1/cabinet/portfolios",
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(request)});
    const result=await response.json();
    if (response.status===409) throw new Error("Портфель уже изменён. Откройте его заново из кабинета.");
    if (!response.ok) throw new Error(result.error??"Не удалось сохранить портфель.");
    portfolioDraft={...request,revision:result.revision};
    showSave();
    status.textContent="Портфель сохранён в кабинете.";
  } catch(error) {status.dataset.error="";status.textContent=error.message;}
  finally {button.disabled=false;}
});

async function journal(path, options) {
  const response = await fetch("/api/v1/cabinet/portfolios/"+encodeURIComponent(portfolioDraft.id)+"/ledger"+path, options);
  if (response.status===409) throw new Error("Портфель или привязка изменились. Откройте портфель заново.");
  if (!response.ok) {
    const details = await response.json().catch(()=>({}));
    throw new Error(details.error ?? "Не удалось выполнить сверку.");
  }
  if (response.headers.get("content-type")?.includes("application/json")) return response.json();
}

function reconciliationError(error) {
  reconcileButton.hidden = true;
  reconcileStatus.textContent = error.message;
}

async function refreshLedger() {
  const request = ++reconciliationRequest;
  const previous = tradeSelect.value;
  reconcileStatus.textContent = "Проверяем движения…";
  reconcileButton.hidden = true;
  operationField.hidden = true;
  postingAccountField.hidden = true;
  postingSummary.hidden = true;
  postButton.hidden = true;
  const snapshot = await journal("");
  if (request!==reconciliationRequest || reconciliation.hidden) return;
  if (snapshot.revision!==portfolioDraft.revision) throw new Error("Портфель изменился. Откройте его заново.");
  const kinds = {buy:"Покупка",sell:"Продажа",income:"Доход",expense:"Расход"};
  tradeMovements = snapshot.trades;
  tradeSelect.replaceChildren(...tradeMovements.map(({trade, trade_index, cash_change, linked})=>
    new Option([trade_index+1, trade.date, trade.account, trade.instrument, kinds[trade.kind],
      format(cash_change), linked ? (linked.generated ? "проведено" : "сверено") : "к сверке"].join(" · "), String(trade_index))));
  tradeSelect.disabled = !tradeMovements.length;
  if (tradeMovements.some(row=>String(row.trade_index)===previous)) tradeSelect.value=previous;
  await showMovement();
}

async function showMovement() {
  const request = ++reconciliationRequest;
  const movement = tradeMovements.find(row=>String(row.trade_index)===tradeSelect.value);
  reconcileButton.hidden = true;
  operationField.hidden = true;
  postingAccountField.hidden = true;
  postingSummary.hidden = true;
  postButton.hidden = true;
  if (!movement) {
    reconcileStatus.textContent = "К дате оценки денежных движений нет.";
    return;
  }
  if (movement.linked) {
    const action = movement.linked.generated ? "Проведено" : "Сверено";
    reconcileStatus.textContent = action+" · "+movement.linked.operation_label+" · "+movement.linked.cash_account_label;
    reconcileButton.textContent = movement.linked.generated ? "Сторнировать проводки" : "Снять связь";
    reconcileButton.hidden = false;
    return;
  }
  reconcileStatus.textContent = "Ищем операции по дате, валюте и сумме с учётом комиссии…";
  const matches = await journal("/"+movement.trade_index+"?revision="+portfolioDraft.revision);
  if (request!==reconciliationRequest || reconciliation.hidden) return;
  journalMatches = matches;
  if (matches.length) {
    operationSelect.replaceChildren(...matches.map((entry,index)=>
      new Option([entry.operation_label, entry.cash_account_label, entry.operation_id.slice(0,8)].join(" · "), String(index))));
    operationField.hidden = false;
    reconcileStatus.textContent = "Выберите совпадающую проводку для сверки.";
    reconcileButton.textContent = "Связать с журналом";
    reconcileButton.hidden = false;
  }
  const accountsResponse = await fetch("/api/v1/cabinet/accounts");
  if (!accountsResponse.ok) throw new Error("Не удалось загрузить денежные счета.");
  const matchedAccounts = new Set(matches.map(match=>match.cash_account_id));
  const accounts = (await accountsResponse.json()).filter(account=>account.kind==="cash"
    && account.currency===movement.cash_change.currency && !matchedAccounts.has(account.id));
  if (request!==reconciliationRequest || reconciliation.hidden) return;
  if (!matches.length) {
    reconcileStatus.textContent = accounts.length ? "Выберите счёт, по которому прошло движение."
      : "Добавьте в кабинете денежный счёт в валюте операции.";
  }
  if (!accounts.length) return;
  const previous = postingAccount.value;
  postingAccount.replaceChildren(...accounts.map(account=>new Option(account.label,account.id)));
  if (accounts.some(account=>account.id===previous)) postingAccount.value=previous;
  postingAccountField.hidden = false;
  const accounting=movement.accounting;
  const amount=value=>format({amount:value,currency:movement.cash_change.currency});
  postingSummary.textContent = "Деньги "+format(accounting.cash)+" · Себестоимость "+amount(accounting.cost_change)
    +" · Финансовый результат "+amount(accounting.realized);
  postingSummary.hidden = false;
  postButton.hidden = false;
}

reconciliation.addEventListener("toggle",()=>{
  if (reconciliation.open && !reconciliation.hidden) refreshLedger().catch(reconciliationError);
});
tradeSelect.addEventListener("change",()=>showMovement().catch(reconciliationError));
reconcileButton.addEventListener("click",submitPortfolioMovement);
postButton.addEventListener("click",submitPortfolioMovement);
async function submitPortfolioMovement(event) {
  const movement = tradeMovements.find(row=>String(row.trade_index)===tradeSelect.value);
  if (!movement) return;
  const path = "/"+movement.trade_index;
  const revision = portfolioDraft.revision;
  let operationPath = path;
  let method = "POST";
  let payload;
  if (movement.linked) {
    method = "DELETE";
    operationPath += movement.linked.generated ? "/posting" : "";
    payload = {revision, link_id:movement.linked.link_id};
  } else if (event.currentTarget===postButton) {
    operationPath += "/posting";
    const cash_account_id = postingAccount.value;
    const key = JSON.stringify([portfolioDraft.id,movement.trade_index,revision,cash_account_id]);
    if (pendingPost?.key!==key) pendingPost={key,id:crypto.randomUUID()};
    payload = {revision,cash_account_id,id:pendingPost.id};
  } else {
    const target = journalMatches[Number(operationSelect.value)];
    if (!target) return;
    payload = {revision,operation_id:target.operation_id,cash_account_id:target.cash_account_id};
  }
  reconcileButton.disabled = true;
  postButton.disabled = true;
  try {
    await journal(operationPath, {method,headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
    pendingPost=undefined;
    await refreshLedger();
  } catch(error) {
    reconcileStatus.textContent=error.message;
  } finally {reconcileButton.disabled=false;postButton.disabled=false;}
}
