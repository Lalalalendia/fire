import {formatMoney, metricGrid} from "./object-cards.js";
import {cabinetDay as today} from "./cabinet-date.js";

const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const fmt=formatMoney;
const assets=["property","deposit","savings","portfolio"], debts=["loan","mortgage","credit_card","installment","margin"];
function bind(form,action,report,disabled=false) {
  const button=form.querySelector('button[type="submit"]');
  button.disabled=disabled;
  form.onsubmit=async event=>{
    event.preventDefault();button.disabled=true;
    try{await action(Object.fromEntries(new FormData(form)));}catch(e){report(e.message,true);}
    finally{button.disabled=disabled;}
  };
}
let summarySequence=0;
export function clearAssets() {
  summarySequence++;
  $("object-summary-status").textContent="";
  for(const id of ["object-capital-totals","object-capital-rows","object-valuation-history"])$(id).replaceChildren();
  $("object-valuation-form").reset();
  const editor=$("property-valuation-editor");if(editor)editor.open=false;
}
function convertedCard(report) {
  const card=el("section");
  card.className="panel parameters stack";
  card.append(el("h3","Сводка в "+report.currency));
  if(report.complete||report.rates.length){
    const amounts=report.valued_subtotal;
    const money=amount=>formatMoney({amount,currency:report.currency});
    metricGrid(card,[
      [report.complete?"Известный чистый капитал":"Чистый капитал по доступным курсам",money(amounts.net)],
      ["Доступные деньги",money(amounts.cash)],
      ["Активы",money(amounts.assets)],
      ["Обязательства",money(amounts.debt)],
      ["Договорный долг · справочно",money(amounts.contract_debt)]
    ]);
  }
  if(!report.complete)card.append(el("p","Нет курса для "+report.missing_rates.join(", ")+". Полная сумма в "+report.currency+" недоступна."));
  if(report.rates.length){
    const applied=el("details");
    applied.append(el("summary","Курсы для сводки"));
    for(const row of report.rates){
      if(row.provenance.source==="same_currency")continue;
      const source=row.provenance.source==="manual"
        ?"ручной курс, "+row.provenance.starts_on+" — "+row.provenance.ends_on
        :"курс ЦБ на "+row.provenance.effective_on;
      applied.append(el("p",row.currency+" → "+report.currency+" · "+row.rate+" · "+source));
    }
    if(applied.children.length>1)card.append(applied);
  }
  return card;
}
export async function showAssetsOverview(people,api,report) {
  const form=$("object-summary-form"), select=form.elements.person_id, previous=select.value;
  select.replaceChildren(new Option("Все",""),...people.map(p=>new Option(p.label+(p.archived?" · Архив":""),p.id)));
  if([...select.options].some(o=>o.value===previous))select.value=previous;
  $("summary-person-label").hidden=people.length<=1;
  if(!form.elements.date.value)form.elements.date.value=today();
  form.elements.date.max=today();
  const showOlder=()=>{$("summary-older-label").hidden=!form.elements.currency.value;};
  form.elements.currency.onchange=showOlder;
  showOlder();
  const message=$("object-summary-status"), totals=$("object-capital-totals"), rows=$("object-capital-rows");
  function resetResult(text,error=false){
    totals.replaceChildren();rows.replaceChildren();
    message.textContent=text;message.toggleAttribute("data-error",error);
  }
  async function load(fields,initial=false) {
    const seq=++summarySequence;
    resetResult("Загружаем сводку…");
    if(!fields.person_id)delete fields.person_id;
    if(!fields.currency){delete fields.currency;delete fields.allow_older;}
    let data;
    try{data=await api("/summary?"+new URLSearchParams(fields));}
    catch(error){
      if(seq!==summarySequence)return;
      resetResult("Сводка не загружена. "+error.message,true);
      if(initial)throw error;
      return;
    }
    if(seq!==summarySequence)return;
    message.textContent="Данные сводки на "+data.date+".";
    message.removeAttribute("data-error");
    const cards=[];
    if(data.report_currency&&data.totals.length)cards.push(convertedCard(data.report_currency));
    const sameCurrency=data.totals.length===1&&data.report_currency?.currency===data.totals[0].currency;
    for(const t of sameCurrency?[]:data.totals) {
      const card=el("div");card.className="panel capital-card";
      const caption=el("span","Известный чистый капитал · "+t.currency);caption.className="muted-copy";
      const value=el("strong",fmt({amount:t.net,currency:t.currency}));value.className="capital-value";
      const metrics=el("div");metrics.className="capital-metrics";
      for(const [label,amount] of [["Деньги",t.cash],["Активы",t.assets],["Обязательства",t.debt]]) {
        const metric=el("div");metric.append(el("span",label),el("strong",fmt({amount,currency:t.currency})));metrics.append(metric);
      }
      card.append(caption,value,metrics,el("small","Договорный долг (справочно): "+fmt({amount:t.contract_debt,currency:t.currency})));
      cards.push(card);
    }
    if(!cards.length){
      const empty=el("div");empty.className="panel empty-state";
      empty.append(el("strong","Пока нет данных о капитале"),el("p","Добавьте объекты или денежные счета."));
      cards.push(empty);
    }
    if(data.missing||data.stale||data.legacy_non_cash_accounts){
      cards.push(el("p","Сводка неполная или требует актуализации: без оценки — "+data.missing+
        "; оценка на более раннюю дату — "+data.stale+
        "; старые неденежные счета вне объектной сводки — "+data.legacy_non_cash_accounts+"."));
    }
    totals.replaceChildren(...cards);
    rows.replaceChildren(...data.details.map(item=>{
      const row=el("tr"), name=el("td");
      if(item.unlinked_account){
        name.textContent=item.label+" · учётный счёт";
      }else{
        const link=el("a",item.label);
        link.href="/cabinet/objects/"+encodeURIComponent(item.id);name.append(link);
      }
      row.append(name);
      const valuation=item.empty_portfolio?"Нет позиций · стоимость 0":
        item.value?fmt(item.value):item.currency?"Нет котировок · "+item.currency:"—";
      row.append(el("td",valuation+(item.valued_on?" · "+item.valued_on:"")+
        (item.partial&&item.value?" · часть позиций без оценки":"")),
        el("td",fmt(item.allocated)),el("td",item.contract_debt?fmt(item.contract_debt):"—"));
      return row;
    }));
    return data;
  }
  form.onchange=()=>{
    summarySequence++;
    resetResult("Фильтры изменены. Обновите сводку.");
  };
  form.onsubmit=event=>{
    event.preventDefault();
    load(Object.fromEntries(new FormData(form)));
  };
  return load(Object.fromEntries(new FormData(form)),true);
}
export async function showAssetValuation(object,api,report) {
  const panel=$("object-valuation");
  panel.hidden=![...assets,...debts].includes(object.kind)||(object.kind==="savings"&&(!object.settings||object.settings.type==="daily_savings"));
  $("object-valuation-history").replaceChildren();
  if(panel.hidden)return;
  const loan=["loan","mortgage"].includes(object.kind);
  const property=object.kind==="property";
  const contractCurrency=loan?object.settings?.terms?.principal?.currency:null;
  const lockedCurrency=object.margin_link?.currency??contractCurrency;
  $("valuation-title").textContent=loan?"Остаток по банковской выписке":property?"Стоимость недвижимости":debts.includes(object.kind)?"Фактический остаток долга":"Стоимость / фактический остаток";
  $("valuation-note").textContent=loan
    ?"Укажите остаток основного долга на конец дня, без начисленных процентов и суммы полного погашения. Сверка не изменяет график или денежные операции."
    :"Необязательно. Укажите актуальную сумму на известную дату. Оценка не создаёт поступления или списания.";
  const form=$("object-valuation-form"), path="/objects/"+object.id+"/valuations";
  const debtSnapshot=["credit_card","installment"].includes(object.kind);
  const submit=form.querySelector('button[type="submit"]');
  let previousByDate=new Map();
  function showPrevious(){
    if(!debtSnapshot)return;
    const existing=previousByDate.get(form.elements.valued_on.value);
    submit.textContent=existing?"Заменить остаток на эту дату":"Сохранить оценку";
    $("valuation-note").textContent=existing
      ?"На эту дату сохранён остаток "+fmt(existing)+". Замена не создаёт поступления или списания."
      :"Укажите фактический остаток на известную дату. Оценка не создаёт поступления или списания.";
  }
  const issuedOn=loan&&object.settings?.loan_origin==="original"?object.settings.balance_on:null;
  form.reset();form.elements.valued_on.value=today();form.elements.valued_on.max=today();
  form.elements.valued_on.min=issuedOn??"";
  form.elements.currency.value=object.margin_link?.currency??object.settings?.terms?.principal?.currency??object.settings?.currency??object.settings?.terms?.currency??"RUB";
  form.elements.currency.disabled=Boolean(lockedCurrency);
  form.elements.amount.parentElement.firstChild.textContent=loan?"Основной долг по выписке":"Сумма";
  let editor=$("property-valuation-editor");
  if(property){
    if(!editor){
      editor=el("details");editor.id="property-valuation-editor";editor.className="stack";
      form.before(editor);editor.append(el("summary","Указать стоимость на дату"),form);
    }
    editor.hidden=object.archived;editor.open=false;
  }else if(editor){
    editor.before(form);editor.remove();
  }
  submit.textContent=loan?"Сохранить остаток":"Сохранить оценку";
  form.elements.valued_on.oninput=showPrevious;
  async function compare(row,output,button) {
    button.disabled=true;output.hidden=false;
    output.replaceChildren(el("p","Сверка…"));
    try {
      const result=await api(path+"/"+encodeURIComponent(row.valued_on)+"/reconciliation");
      if(!output.isConnected)return;
      const metrics=el("div");metrics.className="capital-metrics";
      const entries=[["По выписке",fmt(result.reported_principal)],
        ["Расчётный основной долг",fmt(result.estimated_principal)],["Разница: выписка − расчёт",fmt(result.difference)]];
      for(const [label,value] of entries){
        const item=el("div");item.append(el("span",label),el("strong",value));metrics.append(item);
      }
      output.replaceChildren(el("strong",result.matches?"Суммы совпадают":"Есть расхождение"),metrics,
        el("p","Расчёт предполагает исполнение обычного графика и учитывает только внесённые досрочные платежи."));
      if(result.unconfirmed_count)output.append(el("p","Не учтены неподтверждённые досрочные платежи: "+result.unconfirmed_count+". Проверьте историю."));
      if(!result.matches)output.append(el("p","Проверьте даты, ставки, досрочные платежи и правила начисления в договоре. Остаток по выписке сохранён без корректировки графика."));
    }catch(error){if(output.isConnected)output.replaceChildren(el("p",error.message));}
    finally{button.disabled=false;}
  }
  async function load(compareDate=null) {
    const rows=await api(path);
    previousByDate=new Map(rows.map(row=>[row.valued_on,row.value]));
    showPrevious();
    let selected;
    const history=$("object-valuation-history");
    if(property){
      history.replaceChildren();
      const last=rows[0],value=el("strong",last?formatMoney(last.value):"Не указана");
      value.className="capital-value";
      const overview=$("product-overview-valuation");
      if(overview)overview.textContent=value.textContent;
      history.append(el("p","Последняя сохранённая оценка"),value);
      if(last)history.append(el("p","На "+last.valued_on+" · не рыночная котировка"));
      if(editor)editor.before(history);
      if(rows.length){
        const details=el("details");details.append(el("summary","История оценок ("+rows.length+")"));
        for(const row of rows){
          const line=el("div");line.className="panel-heading";
          line.append(el("span",row.valued_on),el("strong",formatMoney(row.value)));details.append(line);
        }
        history.append(details);
      }
      return;
    }
    history.replaceChildren(el("h3",loan?"История остатков":"История оценок"),...rows.map(row=>{
      const entry=el("div");entry.className="stack";
      const line=el("div");line.className="panel-heading";
      line.append(el("span",row.valued_on),el("strong",fmt(row.value)));
      entry.append(line);
      if(issuedOn&&row.valued_on<issuedOn){
        entry.append(el("small","Выписка до выдачи кредита. В расчётах не используется."));
      }else if(loan&&object.settings){
        const button=el("button","Сверить с расчётом");button.type="button";button.className="secondary";
        const output=el("div");output.className="stack";output.hidden=true;output.setAttribute("aria-live","polite");
        line.append(button);entry.append(output);
        button.addEventListener("click",()=>compare(row,output,button));
        if(row.valued_on===compareDate)selected=()=>compare(row,output,button);
      }
      return entry;
    }));
    if(!rows.length)$("object-valuation-history").append(el("p",loan?"Остатки пока не указаны.":"Оценки пока не указаны."));
    if(selected)await selected();
  }
  bind(form,async fields=>{
    const amount=fields.amount.trim().replace(/\s/g,"").replace(",",".");
    if(!/^\d+(\.\d{1,2})?$/.test(amount))throw new Error("Сумма должна быть неотрицательной, до двух знаков.");
    const expected=debtSnapshot?previousByDate.get(fields.valued_on):undefined;
    await api(path,{valued_on:fields.valued_on,value:{amount,currency:lockedCurrency??fields.currency},expected_previous:expected});
    form.elements.amount.value="";await load(loan?fields.valued_on:null);if(property&&editor)editor.open=false;report(loan?"Остаток сохранён.":"Оценка сохранена.");
  },report,object.archived);
  await load();
}
