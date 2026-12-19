import {loanTools} from "./loan-tools.js";
import {rememberInstruments,rememberInstrumentDetails,instrumentLabel,instrumentOption,bondYieldNote} from "./bond-ui-common.js";
import {mountPortfolioEditor,issueRequired,checkPortfolioIssueCurrency,portfolioRows,showPortfolioLoad,savePortfolio} from "./portfolio-editor.js";
import {mountBondWorkspace} from "./bond-workspace.js";
import {ofzTools, mountOfzImport} from "./ofz-tools.js";
import {mountCalculatorCatalog, arrangeCalculatorFields, arrangeCalendar, calculatorOverview, exactWhole, exactPercentBps} from "./calculator-ui.js";

const form = document.querySelector("#tool-form");
const fields = document.querySelector("#tool-fields");
const summary = document.querySelector("#tool-output");
const status = document.querySelector("#tool-status");
const kind = form.elements.selected_tool;
const namedPortfolio=result=>({...result,positions:result.positions.map(p=>({
  ...p,instrument:p.instrument.startsWith("bond:")?instrumentOption(p.instrument,instrumentLabel(p.instrument)):p.instrument
}))});
const portfolioSave=document.querySelector("#portfolio-save-form");
let signedIn=false;
let portfolioDraft,newPortfolioId;
const linkedPortfolioId=new URLSearchParams(location.search).get("portfolio");
let portfolioLoad=linkedPortfolioId?"pending":"none";
let portfolioReady;
let portfolioEditor,portfolioEditorDraft;
let refreshBondWorkspace=()=>{};
let inputRevision=0;
const calculatorDrafts=new Map();let activeTool;
let refreshCatalog=()=>{},refreshFields=()=>{},refreshCalendar=()=>{};
let recalcTimer,requestController,requestSequence=0;
const autoTools=new Set(["loan-schedule","loan-payoff","monthly-strategies","bond"]);
function queueCalculation(){
  clearTimeout(recalcTimer);
  if(!autoTools.has(kind.value))return;
  if(!form.checkValidity()){
    const field=form.querySelector("[name]:invalid");
    const label=field?.labels?.[0]?.firstChild?.textContent?.trim();
    status.dataset.error="";
    status.textContent=label?"Проверьте поле «"+label+"».":"Проверьте обязательные поля.";
    return;
  }
  recalcTimer=setTimeout(()=>form.requestSubmit(),420);
}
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
        installments:rows(v.installments).map(([date,amount,card_due],i)=>{
          if(card_due&&date&&card_due<date)throw new Error("Платежи рассрочки, строка "+(i+1)+": срок оплаты картой не может быть раньше даты платежа.");
          return {date,amount:money(amount,c),card_due:card_due||null};
        }),
        minimums:rows(v.minimums).map(([statement_due,date,amount])=>({statement_due,date,amount:money(amount,c)})),
        cash_events:rows(v.events).map(([date,direction,amount,label])=>({date,direction,amount:money(amount,c),label})),
      };
    },
    render(r,c,input) {
      const first = r.forecast.first_shortfall[c];
      return [
        figures([["Комиссии",format(r.fees)],["Максимальный долг по карте",format(r.largest_card_balance)],
          ["Первый дефицит",first??"—"],["Первое превышение лимита",r.first_limit_breach??"—"]]),
        r.card_terms_confirmed ? null : notice("Льготные условия не подтверждены. Выписки показаны по введённым датам без штрафных начислений."),
        table("Выписки",["К оплате","Сумма выписки","Минимум","Остаток к сроку"],r.bills.map(b=>[
          b.due,format(b.original_amount),b.minimum?b.minimum.date+" · "+format(b.minimum.amount):"—",format(b.final_payment)])),
        table("Основной долг на конец дня",["Дата","Рассрочка","Карта","Общий долг"],r.debt.map(d=>[
          d.date,format(d.installment_debt),format(d.card_debt),format(d.combined_debt)])),
        table("Свободные деньги",["Дата","Минимум дня","Остаток"],r.forecast.days.map(d=>[d.date,format(d.lowest),format(d.closing)])),
        transfer(input,r.forecast.days.flatMap(d=>d.events)),
      ];
    },
  },
  ...loanTools({money, decimal, rows, format, figures, notice, table}),
  ...ofzTools({format, figures, notice, table, node}),
  "monthly-strategies": {
    fields:[
      ["principal","Остаток ипотечного долга","text","6000000"],
      ["loan_rate","Номинальная ставка ипотеки, %","text","6"],
      ["loan_months","Осталось платежей","text","360"],
      ["horizon","Горизонт, месяцев","text","360"],
      ["extra","Дополнительный бюджет в месяц","text","15000"],
      ["return","Сценарная чистая эффективная доходность, %","text","12"],
      ["share","Доля досрочно в смешанном варианте, %","text","50"],
      ["reserve","Отдельный денежный резерв","text","0"],
      ["haircut","Дисконт при продаже, %","text","0"],
      ["forced","Разрешить вынужденную продажу при нехватке денег","checkbox",false],
      ["changes","Стресс: месяц;общий бюджет этого месяца;новая годовая доходность %;новый дисконт %. Незаданные поля оставьте пустыми.","textarea","",true],
    ],
    input(v,c) {
      return {principal:money(v.principal,c),loan_annual_percent:decimal(v.loan_rate),
        loan_months:exactWhole(v.loan_months,"Осталось платежей"),horizon_months:exactWhole(v.horizon,"Горизонт, месяцев"),
        extra_budget:money(v.extra,c),portfolio_annual_percent:decimal(v.return),
        mixed_share_bps:exactPercentBps(v.share,"Доля досрочно в смешанном варианте"),opening_reserve:money(v.reserve,c),
        liquidation_haircut_bps:exactPercentBps(v.haircut,"Дисконт при продаже"),allow_forced_sale:v.forced==="on",
        changes:rows(v.changes).map(([month,budget="",rate="",haircut=""])=>({
          month:exactWhole(month,"Месяц стресс-сценария"),budget:budget===""?null:money(budget,c),
          annual_percent:rate===""?null:decimal(rate),haircut_bps:haircut===""?null:exactPercentBps(haircut,"Новый дисконт в стресс-сценарии"),
        }))};
    },
    render(r) {
      const labels={prepay:"Досрочно",invest:"Инвестировать",accumulate_and_close:"Накопить и закрыть",mixed:"Смешанная"};
      return [
        figures([["Обычный платёж",format(r.scheduled_payment)],["Общий бюджет",format(r.normal_budget)]]),
        notice("Условная доходность, не прогноз ОФЗ. Резерв используется только для обязательного платежа. При дефиците путь останавливается; результаты на разных датах нельзя напрямую сравнивать. Продажа моделируется дробной стоимостью портфеля, без целых лотов."),
        table("Сравнение на общей дате",["Стратегия","Закрытие, месяц","Первый дефицит","Месяц оценки","Долг","Портфель","Резерв","Чистый капитал","После продажи"],
          r.paths.map(p=>{const x=p.rows.at(-1);return [labels[p.strategy],p.closed_month??"—",p.first_shortfall??"—",x.month,format(x.debt),format(x.portfolio),format(x.reserve),format(x.net_worth),format(x.liquidation_net_worth)];})),
        ...r.paths.map(p=>{const panel=table(labels[p.strategy]+" · помесячно",["Месяц","Бюджет","Платёж","Досрочно","В портфель","Продажа (до дисконта)","Из портфеля на закрытие","Долг","Портфель","Дефицит"],
          p.rows.map(x=>[x.month,format(x.budget),format(x.scheduled_paid),format(x.extra_payment),format(x.portfolio_contribution),format(x.sale_gross),format(x.payoff_from_portfolio),format(x.debt),format(x.portfolio),format(x.shortfall)]));panel.open=false;return panel;}),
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
      return {settlement:v.settlement,nominal:money(v.nominal,c),quantity:exactWhole(v.quantity,"Количество"),
        clean_price_percent:decimal(v.clean),commission:money(v.commission,c),accrued_coupon_per_unit:money(v.accrued,c),
        projected_coupon:v.projected==="on",
        flows:rows(v.flows).map(([date,coupon,redemption])=>({date,coupon_per_unit:money(coupon,c),redemption_per_unit:money(redemption,c)}))};
    },
    render(r,c,input) {
      const complete = Number(r.remaining_nominal.amount)===0;
      const annual = r.annual_yield_percent===null?"—":r.annual_yield_percent+" %";
      const explanation = !complete
        ?"График неполный: непогашенный номинал не оценён, итоговая прибыль и доходность неизвестны."
        :r.annual_yield_percent===null
          ?"Годовая доходность не рассчитана. "+bondYieldNote(r)
          :"Годовая доходность рассчитана по датированным потокам на базе фактических дней / 365.";
      return [
        figures([["Сумма покупки",format(r.purchase_cost)],["НКД",format(r.accrued_coupon)],
          ["Купоны",format(r.coupon_total)],["Погашение",format(r.redemption_total)],
          ["Непогашенный номинал",format(r.remaining_nominal)],
          [complete?"Прибыль до налогов":"Денежный результат по графику",format(r.gross_profit)],["Доходность по графику",annual]]),
        notice(explanation+(r.projected_coupon?" Часть выплат задана как прогноз.":"")),
        table("Денежные потоки",["Дата","Операция","Сумма"],r.cash_events.map(e=>[e.date,e.label,(e.direction==="out"?"−":"+")+format(e.amount)])),
        complete?compareBond(input,r):null,
      ];
    },
  },
  portfolio: {
    fields:[
      ["as_of","Дата оценки","date","2026-12-03"],
      ["trades","Операции · дата;счёт;бумага;buy/buy_total/sell/income/expense/opening/opening_unknown/redemption/amortization;количество или доля;цена или сумма;комиссия;валюта (необязательно)",
       "textarea","2026-12-01;Основной;OFZ;buy;10;960;30\n2026-12-02;Основной;OFZ;income;0;135;0\n2026-12-03;Другой;OFZ;buy;1;965;2"],
      ["marks","Оценки · бумага;дата;цена;валюта (необязательно)","textarea","OFZ;2026-12-03;980",true],
    ],
    input(v,c) {
      return {as_of:v.as_of,trades:portfolioRows(v.trades,"Операции",7).map(({cells:[date,account,instrument,kind,quantity,price,fee,ccy],line})=>{
        if(["redemption","amortization"].includes(kind)&&!instrument?.startsWith("bond:"))
          throw Error("Операции, строка "+line+": "+issueRequired);
        checkPortfolioIssueCurrency(instrument,ccy||c);
        return {date,account,instrument,kind,quantity:decimal(quantity),price:money(price,ccy||c),fee:money(fee,ccy||c)};
      }),marks:portfolioRows(v.marks,"Котировки",3).map(({cells:[instrument,date,price,ccy]})=>{
        checkPortfolioIssueCurrency(instrument,ccy||c);
        return {instrument,date,price:money(price,ccy||c)};
      })};
    },
    render(r) {
      const totals=balances=>Object.values(balances).map(format).join(" · ")||"—";
      return [
        figures([["Реализованный результат",totals(r.realized_by_currency)],
          ["Оценка позиций с ценой",totals(r.valued_market_by_currency)],["Позиций без оценки",String(r.missing_marks)]]),
        notice("При продаже используется средняя цена покупки. Котировки нужны для оценки открытых позиций; они не меняют остаток денег."),
        ...(r.unknown_realized_currencies?.length?[notice("Реализованный результат не определён: "+r.unknown_realized_currencies.join(", "))]:[]),
        table("Позиции по счетам",["Счёт","Бумага","Количество","Себестоимость","Оценка","Дата оценки","Переоценка","Реализовано"],
          r.positions.map(p=>[p.account,p.instrument,p.quantity,format(p.cost),format(p.market_value),p.mark_date??"—",format(p.unrealized),format(p.net_realized)])),
      ];
    },
  },
  ladder: {
    fields:[
      ["start","Начало расчёта","date","2026-12-01"], ["horizon","Горизонт","date","2028-02-01"],
      ["opening","Свободные деньги","text","300000"], ["reserve","Резерв","text","30000"],
      ["deposits","Вклады · открытие;погашение;сумма;ставка %;выплата at_maturity, monthly_payout или monthly_capitalization;база дней actual_365_fixed или actual_by_calendar_year (необязательно)",
       "textarea","2026-12-01;2027-04-01;100000;11;at_maturity\n2026-12-01;2027-10-01;100000;12;at_maturity",true],
      ["bonds","Облигации · дата покупки;номинал;количество;цена %;НКД;комиссия;дата выплаты;купон;погашение. Повторите первые шесть полей для каждой выплаты одной позиции.",
       "textarea","2026-12-01;1000;20;98;15;10;2027-12-01;75;1000",true],
      ["events","Другие движения · дата;in или out;сумма;название","textarea","",true],
    ],
    input(v,c) {
      const bonds=new Map();
      for (const [settlement,nominal,quantity,clean,accrued,commission,date,coupon,redemption] of rows(v.bonds)) {
        const key=[settlement,nominal,quantity,clean,accrued,commission].join(";");
        const bond=bonds.get(key)??{settlement,nominal:money(nominal,c),quantity:exactWhole(quantity,"Количество облигаций"),
          clean_price_percent:decimal(clean),accrued_coupon_per_unit:money(accrued,c),commission:money(commission,c),flows:[]};
        bond.flows.push({date,coupon_per_unit:money(coupon,c),redemption_per_unit:money(redemption,c)});
        bonds.set(key,bond);
      }
      return {start:v.start,horizon:v.horizon,opening:[money(v.opening,c)],reserves:[money(v.reserve,c)],
        deposits:rows(v.deposits).map(([start,maturity,principal,annual_percent,payment,dayCount])=>
          ({start,maturity,principal:money(principal,c),annual_percent:decimal(annual_percent),payment,day_count:dayCount||undefined})),
        bonds:[...bonds.values()],
        cash_events:rows(v.events).map(([date,direction,amount,label])=>({date,direction,amount:money(amount,c),label}))};
    },
    render(r,c,input) {
      const {calendar,locked_deposits}=r;
      return [
        figures([["Свободно на горизонте",format(calendar.closing[c])],["Вклады с более поздним сроком",format(locked_deposits[c])],
          ["Первый дефицит",calendar.first_shortfall[c]??"—"],["Первый день ниже резерва",calendar.first_below_reserve[c]??"—"]]),
        table("Календарь выплат",["Дата","На начало дня","События","Минимум","Остаток"],calendar.days.map(day=>{
          // The forecast appends a zero marker to seed the first row, not a money movement.
          const marker=day.date===input.start?day.events.findLastIndex(e=>
            e.label==="Начальный остаток"&&e.direction==="in"&&Number(e.amount.amount)===0):-1;
          const events=day.events.filter((_,index)=>index!==marker);
          return [day.date,format(day.opening),events.map(e=>e.label+" "+format(e.amount)).join(" · ")||"Нет движений",
            format(day.lowest),format(day.closing)];
        })),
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
      const termLabels={free_limit:"Бесплатный лимит",day_basis:"База дней",charge_weekends:"Начислять в выходные",charge_on_excess:"Только на превышение"};
      for (const [i,[effective_from,limit,basis,weekends,excess,threshold,type,value]] of rows(v.tariffs).entries()) {
        if (![weekends,excess].every(v=>v==="true"||v==="false") || !["annual","fixed"].includes(type)) throw new Error("Проверьте параметры тарифа.");
        const terms={free_limit:money(limit,c),day_basis:Number(basis),charge_weekends:weekends==="true",charge_on_excess:excess==="true"};
        const tariff=tariffs.get(effective_from) ?? {effective_from,...terms,tiers:[]};
        const mismatch=Object.entries(terms).find(([key,val])=>JSON.stringify(tariff[key])!==JSON.stringify(val));
        if(mismatch)throw new Error("Ступени тарифа, строка "+(i+1)+": поле «"+termLabels[mismatch[0]]+"» должно совпадать у всех ступеней на "+effective_from+".");
        tariff.tiers.push({from_debt:money(threshold,c),charge:type==="annual"
          ?{by:"annual_percent",value:decimal(value)}:{by:"fixed_per_day",value:money(value,c)}});
        tariffs.set(effective_from,tariff);
      }
      return {start:v.start,end:v.end,currency:c,tariffs:[...tariffs.values()],
        balances:rows(v.balances).map(([date,amount])=>({date,debt:money(amount,c)})),
        collateral:rows(v.collateral).map(([mark,haircut,drop])=>({mark:money(mark,c),
          haircut_percent:decimal(haircut),stress_drop_percent:decimal(drop)}))};
    },
    render(r,c,input) {
      const end=input.end;
      return [
        figures([["Стоимость финансирования",format(r.total)],["Запас обеспечения на "+end,format(r.coverage)],
          ["Стрессовый запас на "+end,format(r.stressed_coverage)]]),
        notice("Запас на конец периода и минимум за период рассчитаны для заданного постоянного обеспечения. Порог принудительного закрытия зависит от условий брокера."),
        table("Начисления",["Дата","Версия тарифа","Долг","Комиссия"],r.daily.map(d=>[d.date,d.tariff_from,format(d.debt),format(d.charged)])),
      ];
    },
  },
};

function renderFields() {
  activeTool=kind.value;
  inputRevision++;
  requestController?.abort();
  clearTimeout(recalcTimer);
  form.querySelector('button[type="submit"]').disabled=false;
  portfolioEditor=undefined;
  refreshCalendar=()=>{};
  refreshCatalog();
  const tool=tools[kind.value];
  const inputs=[["currency","Валюта расчёта","select","RUB",false,tool.rubOnly?[["RUB","RUB"]]:undefined], ...tool.fields];
  const renderField=([name, title, type, value, optional, choices]) => {
    const label=node("label",title,type==="checkbox"?"inline-field":"");
    const control=document.createElement(type==="textarea"||type==="select"?type:"input");
    control.name=name;
    if(type==="checkbox") {control.type=type;control.checked=value;label.prepend(control);return label;}
    if(type==="select") control.append(...(choices??currencies.map(code=>[code,code]))
      .map(([code,caption])=>new Option(caption,code)));
    if(control.tagName==="INPUT") {control.type=type==="integer"?"text":type;if(type==="text"||type==="integer")control.inputMode=type==="integer"?"numeric":"decimal";}
    control.value=value;
    control.required=!optional;
    label.append(control);
    return label;
  };
  refreshFields=arrangeCalculatorFields(kind.value,fields,inputs.map(renderField));
  if(kind.value==="portfolio")portfolioEditor=mountPortfolioEditor(form,fields);
  refreshBondWorkspace();
  if(kind.value==="ofz-strategies")mountOfzImport(form,fields,{node,getRevision:()=>inputRevision,isCurrent:()=>kind.value==="ofz-strategies"});
  if(tool.calendarFields) {
    const calendar=node("details","");
    const settings=node("div","","stack");
    refreshCalendar=arrangeCalendar(kind.value,settings,tool.calendarFields.map(renderField));
    calendar.append(node("summary","Календарь платежей"),settings);
    fields.append(calendar);
  }
  status.textContent="";
  status.removeAttribute("data-error");
  summary.replaceChildren();
  portfolioReady=undefined;
  showSave();
  if(autoTools.has(kind.value))queueCalculation();
  else summary.append(node("p","Заполните параметры и нажмите «Рассчитать».","calc-empty"));
  updatePortfolioLoad();
}

function portfolioBlocked(){return kind.value==="portfolio"&&["pending","error"].includes(portfolioLoad);}
function updatePortfolioLoad(){showPortfolioLoad(form,status,summary,portfolioBlocked(),portfolioLoad==="pending",loadSavedPortfolio);}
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
  panel.open=values.length<=8&&columns.length<=5;
  const scroll=node("div","","scroll");
  const table=node("table","");
  const head=table.createTHead().insertRow();
  head.append(...columns.map(column=>node("th",column)));
  const body=table.createTBody();
  for(const valuesRow of values) {
    const row=body.insertRow();
    row.append(...valuesRow.map((value,i)=>{const cell=node("td",value);cell.dataset.columnLabel=columns[i];return cell;}));
  }
  scroll.append(table);
  panel.append(node("summary",title),scroll);
  return panel;
}

function transferButton(label, kind, payload, failure) {
  const button=node("button",label,"secondary tool-transfer");
  button.type="button";
  button.addEventListener("click",()=>{
    if(payload.events?.length>512) {
      status.dataset.error="";
      status.textContent="В одном сравнении можно использовать до 512 движений.";
      return;
    }
    try {
      // Only the latest handoff of each kind is kept in this tab, not in the account.
      const id=crypto.randomUUID();
      sessionStorage.setItem("fire-transfer-"+kind,JSON.stringify({id,payload}));
      location.assign("/?"+kind+"="+id);
    } catch {
      status.dataset.error="";
      status.textContent=failure;
    }
  });
  return button;
}

function compareBond(input,result) {
  return transferButton("Сравнить облигации с кредитом и вкладом","bond",
    {input,cost:result.purchase_cost},"Не удалось перенести облигацию в этом браузере.");
}

function transfer({purchase_on,opening,reserve},events) {
  // The calculator appends one zero-value opening marker after the user events.
  // Forecast preserves order between incoming events on this date.
  const marker=events.findLastIndex(e=>e.date===purchase_on&&e.direction==="in"&&
    e.label==="Дата покупки"&&Number(e.amount.amount)===0);
  const transferable=events.filter((_,index)=>index!==marker);
  if(!transferable.length)return null;
  return transferButton("Перенести потоки в сравнение","flows",
    {purchase_on,opening,reserve,events:transferable},"Не удалось перенести потоки в этом браузере.");
}

async function fetchCalculation(name,payload,signal) {
  let response;
  try {
    response=await fetch("/api/v1/tools/"+name,{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal});
  } catch(error) {
    if(error.name==="AbortError")throw error;
    throw new Error("Связь с сервером прервалась. Проверьте подключение и повторите расчёт.");
  }
  if(response.status>=500||response.status===408)
    throw new Error("Сервер временно недоступен. Повторите расчёт.");
  if(response.status===429)throw new Error("Слишком много запросов. Попробуйте позже.");
  let result;
  try {
    if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type")??""))throw new Error();
    result=await response.json();
  } catch(error) {
    if(error.name==="AbortError")throw error;
    throw new Error("Получен некорректный ответ сервера. Повторите расчёт.");
  }
  if(!response.ok)throw new Error(typeof result?.error==="string"?result.error:"Не удалось выполнить расчёт.");
  return result;
}

function switchCalculator(){
  if(kind.value===activeTool)return;
  // Keep the canonical form values during tool switches; not saved to browser storage.
  if(activeTool){
    const values=[...fields.querySelectorAll("[name]")].filter(f=>f.type!=="file").map(f=>[f.name,f.type==="checkbox"?f.checked:f.value]);
    calculatorDrafts.set(activeTool,values);
    if(activeTool==="portfolio")portfolioEditorDraft={
      fields:portfolioEditor?.snapshot(),ready:portfolioReady,
      summary:portfolioReady?[...summary.childNodes]:[],status:portfolioReady?status.textContent:""
    };
  }
  renderFields();
  if(calculatorDrafts.has(kind.value)){
    for(const [name,value] of calculatorDrafts.get(kind.value)){
      const control=form.elements.namedItem(name);
      if(!control)continue;
      if(control.type==="checkbox")control.checked=value;
      else control.value=value;
      control.dispatchEvent(new Event("input",{bubbles:true}));
    }
    if(kind.value==="portfolio"&&portfolioEditorDraft){
      if(portfolioEditorDraft.fields)portfolioEditor?.restore(portfolioEditorDraft.fields);
      if(portfolioEditorDraft.ready){
        portfolioReady=portfolioEditorDraft.ready;
        status.textContent=portfolioEditorDraft.status;
        summary.replaceChildren(...portfolioEditorDraft.summary);showSave();
      }
    }
  }else if(kind.value==="portfolio"&&portfolioDraft){
    showSavedPortfolio();
  }else if(kind.value==="portfolio"&&new URLSearchParams(location.search).get("new")==="1"){
    fillPortfolio({as_of:new Date().toISOString().slice(0,10),trades:[],marks:[]});
    refreshBondWorkspace();
  }
}
function currentTool(query){
  const requested=query.get("tool");
  return requested&&Object.hasOwn(tools,requested)?requested:
    query.has("portfolio")?"portfolio":"loan-schedule";
}
kind.addEventListener("change",()=>{
  if(kind.value===activeTool)return;
  const url=new URL(location.href);url.searchParams.set("tool",kind.value);
  history.pushState(null,"",url);
  switchCalculator();
});
window.addEventListener("popstate",()=>{
  kind.value=currentTool(new URLSearchParams(location.search));
  switchCalculator();
});

function showSave() {
  portfolioSave.hidden=!(signedIn && kind.value==="portfolio" && portfolioReady);
}
form.addEventListener("input",()=>{
  inputRevision++;
  refreshFields();refreshCalendar();
  requestController?.abort();
  summary.replaceChildren();
  status.removeAttribute("data-error");
  status.textContent=autoTools.has(kind.value)?"Обновляем расчёт…":"Данные изменились. Рассчитайте заново.";
  portfolioReady=undefined;
  showSave();
  queueCalculation();
});
form.addEventListener("submit",async event=>{
  event.preventDefault();
  if(portfolioBlocked())return;
  clearTimeout(recalcTimer);
  const values=Object.fromEntries(new FormData(form));
  const name=kind.value,revision=inputRevision,sequence=++requestSequence;
  const tool=tools[name];
  const submit=form.querySelector('button[type="submit"]');
  requestController?.abort();
  const controller=new AbortController();requestController=controller;
  submit.disabled=true;
  status.textContent="Выполняем расчёт…";
  status.removeAttribute("data-error");
  try {
    let payload;
    const invalidEditor=form.querySelector("[data-row-editor][data-invalid]");
    if(invalidEditor)throw new Error(invalidEditor.dataset.invalid||"Исправьте записи в редакторе.");
    try { payload=tool.input(values,values.currency); }
    catch (error) { throw new Error(error instanceof TypeError ? "Проверьте заполнение параметров." : error.message); }
    const result=await fetchCalculation(name,payload,controller.signal);
    if(kind.value===name&&inputRevision===revision&&sequence===requestSequence) {
      status.textContent="";
      const visible=name==="portfolio"?namedPortfolio(result):result;
      const overview=calculatorOverview(name,visible,format,payload);
      summary.replaceChildren(...overview,...tool.render(visible,values.currency,payload).filter(Boolean));
      if(event.submitter&&matchMedia("(max-width: 900px)").matches)
        document.querySelector("#tool-heading").scrollIntoView({block:"start"});
      if (name==="portfolio") {
        portfolioReady=payload;
        showSave();
      }
    }
  } catch(error) {
    if(error.name!=="AbortError"&&kind.value===name&&inputRevision===revision&&sequence===requestSequence){
      status.dataset.error="";
      status.textContent=error.message;
      if(name==="loan-schedule" && values.as_of && values.as_of<values.issued_on){
        const advanced=form.elements.as_of?.closest("details");
        if(advanced)advanced.open=true;
      }
    }
  } finally {
    if(sequence===requestSequence)submit.disabled=false;
  }
});
const toolQuery=new URLSearchParams(location.search);
kind.value=currentTool(toolQuery);
refreshCatalog=mountCalculatorCatalog(form);
refreshBondWorkspace=mountBondWorkspace(form,()=>portfolioDraft);
renderFields();
if(kind.value==="portfolio"&&toolQuery.get("new")==="1"&&!toolQuery.has("portfolio")){
  fillPortfolio({as_of:new Date().toISOString().slice(0,10),trades:[],marks:[]});
  refreshBondWorkspace();
}

fetch("/api/v1/cabinet/accounts",{method:"HEAD"}).then(response=>{
  signedIn=response.ok;
  showSave();
}).catch(()=>{});

if(linkedPortfolioId)loadSavedPortfolio();

async function loadSavedPortfolio(){
  portfolioLoad="pending";updatePortfolioLoad();
  try{
    const response=await fetch("/api/v1/cabinet/portfolios/"+encodeURIComponent(linkedPortfolioId));
    if(!response.ok)throw Error();
    portfolioDraft=await response.json();
    rememberInstruments(portfolioDraft.instrument_names);
    rememberInstrumentDetails(portfolioDraft.instrument_details);
    portfolioLoad="ready";calculatorDrafts.delete("portfolio");
    updatePortfolioLoad();
    if(kind.value==="portfolio"){status.textContent="";status.removeAttribute("data-error");showSavedPortfolio();}
  }catch{portfolioLoad="error";updatePortfolioLoad();}
}

function showSavedPortfolio() {
  fillPortfolio(portfolioDraft.input);
  portfolioSave.elements.label.value=portfolioDraft.label;
  const visible=namedPortfolio(portfolioDraft.result);
  summary.replaceChildren(...calculatorOverview("portfolio",visible,format,portfolioDraft.input),...tools.portfolio.render(visible));
  portfolioReady=portfolioDraft.input;
  refreshBondWorkspace();
  showSave();
}

function fillPortfolio(input) {
  form.elements.as_of.value=input.as_of;
  form.elements.trades.value=input.trades.map(t=>[t.date,t.account,t.instrument,t.kind,t.quantity,t.price.amount,t.fee.amount,t.price.currency].join(";")).join("\n");
  form.elements.marks.value=input.marks.map(m=>[m.instrument,m.date,m.price.amount,m.price.currency].join(";")).join("\n");
  refreshFields();portfolioEditor?.reset();
}

portfolioSave.addEventListener("submit",async event=>{
  event.preventDefault();
  if (!portfolioReady) return;
  const button=portfolioSave.querySelector("button");
  button.disabled=true;
  try {
    const request={input:portfolioReady,label:portfolioSave.elements.label.value,id:portfolioDraft?.id??(newPortfolioId??=crypto.randomUUID()),
      revision:portfolioDraft?.revision};

    const result=await savePortfolio(request);
    portfolioDraft={...request,revision:result.revision};newPortfolioId=undefined;
    const url=new URL(location.href);
    if(kind.value!=="portfolio")url.searchParams.set("tool",kind.value);
    url.searchParams.delete("new");url.searchParams.set("portfolio",portfolioDraft.id);
    history.replaceState(null,"",url);
    refreshBondWorkspace();
    if(kind.value==="portfolio"){status.removeAttribute("data-error");status.textContent="Портфель сохранён в кабинете.";}
  } catch(error) {status.dataset.error="";status.textContent=error.message;}
  finally {button.disabled=false;}
});
