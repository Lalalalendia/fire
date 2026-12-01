const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const today=()=>new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(new Date());
const fmt=value=>value?value.amount+" "+value.currency:"Не указано";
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
export function clearAssets() {
  for(const id of ["object-capital-totals","object-capital-rows","object-valuation-history"])$(id).replaceChildren();
  $("object-valuation-form").reset();
}
export async function showAssetsOverview(people,api,report) {
  const form=$("object-summary-form"), select=form.elements.person_id, previous=select.value;
  select.replaceChildren(new Option("Все",""),...people.map(p=>new Option(p.label+(p.archived?" · Архив":""),p.id)));
  if([...select.options].some(o=>o.value===previous))select.value=previous;
  $("summary-person-label").hidden=people.length<=1;
  if(!form.elements.date.value)form.elements.date.value=today();
  form.elements.date.max=today();
  async function load(fields) {
    if(!fields.person_id)delete fields.person_id;
    const data=await api("/summary?"+new URLSearchParams(fields));
    const cards=[];
    for(const t of data.totals) {
      const card=el("div");card.className="panel capital-card";
      const caption=el("span","Известный чистый капитал · "+t.currency);caption.className="muted-copy";
      const value=el("strong",t.net+" "+t.currency);value.className="capital-value";
      const metrics=el("div");metrics.className="capital-metrics";
      for(const [label,amount] of [["Деньги",t.cash],["Активы",t.assets],["Обязательства",t.debt]]) {
        const metric=el("div");metric.append(el("span",label),el("strong",amount+" "+t.currency));metrics.append(metric);
      }
      card.append(caption,value,metrics,el("small","Договорный долг (справочно): "+t.contract_debt+" "+t.currency));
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
    $("object-capital-totals").replaceChildren(...cards);
    $("object-capital-rows").replaceChildren(...data.details.map(item=>{
      const row=el("tr"), name=el("td"), link=el("a",item.label);
      link.href="/cabinet/objects/"+encodeURIComponent(item.id);name.append(link);row.append(name);
      row.append(el("td",fmt(item.value)+(item.valued_on?" · "+item.valued_on:"")),
        el("td",fmt(item.allocated)),el("td",item.contract_debt?fmt(item.contract_debt):"—"));
      return row;
    }));
  }
  bind(form,load,report);
  await load(Object.fromEntries(new FormData(form)));
}
export async function showAssetValuation(object,api,report) {
  const panel=$("object-valuation");
  panel.hidden=![...assets,...debts].includes(object.kind);
  $("object-valuation-history").replaceChildren();
  if(panel.hidden)return;
  $("valuation-title").textContent=debts.includes(object.kind)?"Фактический остаток долга":"Стоимость / фактический остаток";
  const form=$("object-valuation-form"), path="/objects/"+object.id+"/valuations";
  form.reset();form.elements.valued_on.value=today();form.elements.valued_on.max=today();
  form.elements.currency.value=object.margin_link?.currency??object.settings?.terms?.principal?.currency??object.settings?.currency??object.settings?.terms?.currency??"RUB";
  form.elements.currency.disabled=Boolean(object.margin_link);
  async function load() {
    const rows=await api(path);
    $("object-valuation-history").replaceChildren(el("h3","История оценок"),...rows.map(row=>{
      const line=el("div");line.className="panel-heading";
      line.append(el("span",row.valued_on),el("strong",fmt(row.value)));
      return line;
    }));
    if(!rows.length)$("object-valuation-history").append(el("p","Оценки пока не указаны."));
  }
  bind(form,async fields=>{
    const amount=fields.amount.trim().replace(/\s/g,"").replace(",",".");
    if(!/^\d+(\.\d{1,2})?$/.test(amount))throw new Error("Сумма должна быть неотрицательной, до двух знаков.");
    await api(path,{valued_on:fields.valued_on,value:{amount,currency:object.margin_link?.currency??fields.currency}});
    form.elements.amount.value="";await load();report("Оценка сохранена.");
  },report,object.archived);
  await load();
}
