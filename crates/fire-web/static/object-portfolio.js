import {instrumentLabel,displayDay} from "./bond-ui-common.js";
import {formatMoney, metricGrid} from "./object-cards.js";

const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
async function showMargins(object,portfolio,api,report) {
  const panel=$("portfolio-margin-panel"), form=$("portfolio-margin-form");
  const path="/objects/"+object.id+"/margins";
  const {accounts,margins}=await api(path);
  const rows=[];
  for(const name of accounts){
    const section=el("section","");section.className="panel parameters stack";
    section.append(el("h3",name));
    const positions=portfolio.result.positions.filter(p=>p.account===name&&Number(p.quantity)!==0);
    if(!positions.length)section.append(el("p","Нет открытых позиций на дату оценки."));
    for(const position of positions){
      const value=position.market_value;
      section.append(el("p",instrumentLabel(position.instrument,portfolio.instrument_names)+" · "+(value?formatMoney(value):"Нет котировки")));
    }
    for(const margin of margins.filter(m=>m.broker_account===name)){
      const link=el("a",margin.label+(margin.archived?" · Архив":""));
      link.href="/cabinet/objects/"+encodeURIComponent(margin.id);section.append(link);
    }
    rows.push(section);
  }
  $("portfolio-margin-accounts").replaceChildren(...rows);
  if(!accounts.length)$("portfolio-margin-accounts").append(el("p","Сначала добавьте сделки с названием брокерского счёта."));
  form.hidden=object.archived||!accounts.length;
  form.elements.broker_account.replaceChildren(...accounts.map(name=>new Option(name,name)));
  form.onsubmit=async event=>{
    event.preventDefault();
    const button=form.querySelector("button");
    button.disabled=true;
    try{
      const data=await api(path,Object.fromEntries(new FormData(form)));
      location.href="/cabinet/objects/"+encodeURIComponent(data.id);
    }catch(error){report(error.message,true);}finally{button.disabled=false;}
  };
  panel.hidden=false;
}
function showReconciliation(object,portfolio) {
  const panel=$("portfolio-reconciliation"), content=$("portfolio-reconciliation-content");
  const controls=el("div","");controls.className="stack";
  const tradeLabel=el("label","Движение портфеля"), tradeSelect=el("select","");
  tradeSelect.name="trade_index";
  tradeLabel.append(tradeSelect);
  const matchLabel=el("label","Денежная операция"), matchSelect=el("select","");
  matchLabel.append(matchSelect);matchLabel.hidden=true;
  const action=el("button","Связать");action.type="button";action.className="secondary";action.hidden=true;
  const funding=el("label","Денежный счёт брокера"), fundingSelect=el("select","");
  fundingSelect.name="cash_account_id";
  funding.append(fundingSelect);funding.hidden=true;
  const post=el("button","Провести за собственные средства");post.type="button";post.className="secondary";post.hidden=true;
  const preview=el("p","");
  const refresh=el("button","Обновить сверку");refresh.type="button";refresh.className="secondary";
  const status=el("p","");status.setAttribute("role","status");
  controls.append(tradeLabel,preview,matchLabel,action,funding,post,refresh,status);content.replaceChildren(controls);
  const root="/api/v1/cabinet/portfolios/"+encodeURIComponent(portfolio.id)+"/ledger";
  const kinds={buy:"Покупка",buy_total:"Покупка",sell:"Продажа",redemption:"Погашение",amortization:"Амортизация",income:"Доход",expense:"Расход"};
  let seq=0, rows=[], matches=[], bindings=[], accounts=[], busy=false, pending=null;
  const future=movement=>movement.trade.date>new Date().toISOString().slice(0,10);
  async function journal(path="",method="GET",body) {
    const response=await fetch(root+path,{method,headers:body?{"Content-Type":"application/json"}:{},
      body:body?JSON.stringify(body):undefined});
    if(response.status===409)throw new Error("Портфель или привязка изменились. Откройте карточку заново.");
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error??"Не удалось выполнить сверку.");
    return result;
  }
  function failed(error) {
    if(!controls.isConnected)return;
    action.hidden=true;post.hidden=true;status.textContent=error.message;
  }
  async function showTrade() {
    const request=++seq, movement=rows.find(row=>String(row.trade_index)===tradeSelect.value);
    action.hidden=true;matchLabel.hidden=true;funding.hidden=true;post.hidden=true;preview.textContent="";
    if(!movement){status.textContent="Нет денежных движений.";return;}
    const a=movement.accounting;
    preview.textContent="Деньги: "+a.cash.amount+" "+a.cash.currency+" · Изменение себестоимости: "+(a.basis_unknown?"неизвестно":a.cost_change)+" · Результат: "+(a.realized_unknown?"неизвестно":a.realized);
    if(movement.linked){
      status.textContent=(movement.linked.generated?"Проведено: ":"Сверено: ")+movement.linked.operation_label+" · "+movement.linked.cash_account_label;
      action.textContent=movement.linked.generated?"Сторнировать и удалить сделку":"Снять связь";
      action.hidden=object.archived;return;
    }
    if(object.archived){status.textContent="Не сверено. Объект в архиве.";return;}
    if(future(movement)){status.textContent="Операция запланирована на "+displayDay(movement.trade.date)+". Провести её можно не раньше этой даты.";return;}
    status.textContent="Поиск по дате, валюте и сумме с комиссией…";
    const result=await journal("/"+movement.trade_index+"?revision="+portfolio.revision);
    if(request!==seq||!controls.isConnected)return;
    matches=result;
    matchSelect.replaceChildren(...matches.map((m,i)=>new Option(m.operation_label+" · "+m.cash_account_label+" · "+m.operation_id.slice(0,8),String(i))));
    const fixed=bindings.find(b=>b.broker_account===movement.trade.account&&b.currency===movement.cash_change.currency);
    const eligible=accounts.filter(a=>a.kind==="cash"&&a.currency===movement.cash_change.currency&&
      (!fixed||a.id===fixed.cash_account_id)&&!bindings.some(b=>b.cash_account_id===a.id&&
        (b.broker_account!==movement.trade.account||b.currency!==movement.cash_change.currency)));
    fundingSelect.replaceChildren(new Option("Выберите отдельный денежный счёт",""),...eligible.map(a=>new Option(a.label+" · "+a.balance+" "+a.currency,a.id)));
    if(fixed)fundingSelect.value=fixed.cash_account_id;
    const hasOpening=["buy","buy_total","sell","redemption","amortization"].includes(movement.trade.kind)&&portfolio.input.trades.some(t=>t.kind.startsWith("opening")&&t.account===movement.trade.account&&t.instrument===movement.trade.instrument&&t.price.currency===movement.trade.price.currency&&t.date<=movement.trade.date);
    const canPost=!hasOpening&&!a.realized_unknown;
    funding.hidden=!eligible.length||!canPost;post.hidden=!eligible.length||!canPost;post.disabled=!fundingSelect.value;
    if(!matches.length){status.textContent=canPost?"Совпадений нет. Можно провести сделку с подтверждённого денежного счёта. Заём автоматически не создаётся.":"Начальная позиция не проведена в денежном журнале. Запишите фактическое движение отдельно, затем выполните сверку.";return;}
    matchLabel.hidden=false;action.textContent="Связать с журналом";action.hidden=false;
    status.textContent="Если операция уже записана, используйте сверку. Новая проводка создаётся только явно.";
  }
  async function load() {
    const request=++seq, previous=tradeSelect.value;
    status.textContent="Загрузка…";action.hidden=true;matchLabel.hidden=true;
    const [snapshot,accountRows]=await Promise.all([journal(),fetch("/api/v1/cabinet/accounts").then(async r=>{
      if(!r.ok)throw new Error("Не удалось получить денежные счета.");
      return r.json();
    })]);
    if(request!==seq||!controls.isConnected)return;
    if(snapshot.revision!==portfolio.revision)throw new Error("Портфель изменился. Откройте карточку заново.");
    rows=snapshot.trades;bindings=snapshot.cash_bindings??[];accounts=accountRows;
    tradeSelect.replaceChildren(...rows.map(r=>new Option([displayDay(r.trade.date),r.trade.account,instrumentLabel(r.trade.instrument,portfolio.instrument_names),
      kinds[r.trade.kind],formatMoney(r.cash_change),r.linked?"сверено":"не сверено"].join(" · "),String(r.trade_index))));
    if(rows.some(r=>String(r.trade_index)===previous))tradeSelect.value=previous;
    tradeSelect.disabled=!rows.length;
    await showTrade();
  }
  panel.ontoggle=()=>{if(panel.open&&!busy)load().catch(failed);};
  refresh.onclick=()=>{if(!busy)load().catch(failed);};
  tradeSelect.onchange=()=>{if(!busy)showTrade().catch(failed);};
  fundingSelect.onchange=()=>{post.disabled=!fundingSelect.value;};
  post.onclick=async()=>{
    if(busy||!fundingSelect.value)return;
    const movement=rows.find(r=>String(r.trade_index)===tradeSelect.value);
    if(!movement||movement.linked||future(movement))return;
    const key=[movement.trade_index,portfolio.revision,fundingSelect.value].join(":");
    if(!pending||pending.key!==key)pending={key,id:crypto.randomUUID()};
    busy=true;post.disabled=true;tradeSelect.disabled=true;refresh.disabled=true;fundingSelect.disabled=true;action.disabled=true;
    try{
      await journal("/"+movement.trade_index+"/posting","POST",{id:pending.id,revision:portfolio.revision,cash_account_id:fundingSelect.value});
      pending=null;await load();
    }catch(error){status.textContent=error.message;}
    finally{busy=false;tradeSelect.disabled=!rows.length;refresh.disabled=false;fundingSelect.disabled=false;action.disabled=false;post.disabled=!fundingSelect.value;}
  };
  action.onclick=async()=>{
    if(busy)return;
    const movement=rows.find(r=>String(r.trade_index)===tradeSelect.value);
    const target=movement?.linked??matches[Number(matchSelect.value)];
    if(!movement||!target)return;
    if(movement.linked?.generated&&!confirm("Сторнировать денежные проводки и удалить сделку из портфеля? История проводок сохранится."))return;
    busy=true;action.disabled=true;tradeSelect.disabled=true;matchSelect.disabled=true;refresh.disabled=true;post.disabled=true;fundingSelect.disabled=true;
    try{
      const data=movement.linked?{link_id:target.link_id}:{operation_id:target.operation_id,cash_account_id:target.cash_account_id};
      if(movement.linked?.generated){
        await journal("/"+movement.trade_index+"/posting","DELETE",{revision:portfolio.revision,...data});
        location.reload();return;
      }
      await journal("/"+movement.trade_index,movement.linked?"DELETE":"POST",{revision:portfolio.revision,...data});
      await load();
    }catch(error){failed(error);}
    finally{busy=false;action.disabled=false;tradeSelect.disabled=!rows.length;matchSelect.disabled=false;refresh.disabled=false;fundingSelect.disabled=false;post.disabled=!fundingSelect.value;}
  };
  panel.hidden=false;
  if(panel.open)load().catch(failed);
}

export function clearPortfolio() {
  $("object-portfolio").hidden=true;
  $("portfolio-reconciliation").hidden=true;
  $("portfolio-reconciliation").ontoggle=null;
  $("portfolio-reconciliation-content").replaceChildren();
  $("portfolio-margin-panel").hidden=true;
  $("portfolio-margin-accounts").replaceChildren();
  $("portfolio-margin-form").elements.broker_account.replaceChildren();
  $("object-portfolio-value").replaceChildren();
  $("object-portfolio-form").elements.portfolio_id.replaceChildren();
  $("object-portfolio-link").removeAttribute("href");
}
export async function showPortfolio(object,api,report,reload) {
  clearPortfolio();
  if(object.kind!=="portfolio")return false;
  const panel=$("object-portfolio"),form=$("object-portfolio-form"),link=$("object-portfolio-link");
  panel.hidden=false;
  const path="/objects/"+object.id+"/portfolio";
  const {portfolio}=await api(path);
  form.hidden=Boolean(portfolio)||object.archived;
  link.hidden=!portfolio;
  if(portfolio) {
    link.href="/tools?portfolio="+encodeURIComponent(portfolio.id);
    const overview=$("object-portfolio-value");
    overview.replaceChildren(el("p","Расчёт портфеля на "+displayDay(portfolio.input.as_of)));
    const metrics=[];
    for(const money of Object.values(portfolio.result.valued_market_by_currency??{}))
      metrics.push([portfolio.result.positions.some(p=>p.currency===money.currency&&Number(p.quantity)!==0&&!p.mark_date)?
        "Известная стоимость бумаг":"Стоимость бумаг по котировкам",formatMoney(money),money.currency+" · без вычета маржи"]);
    for(const money of Object.values(portfolio.result.realized_by_currency??{}))
      metrics.push(["Реализованный результат",formatMoney(money),money.currency]);
    if(metrics.length)metricGrid(overview,metrics);
    if(portfolio.result.unknown_realized_currencies?.length)overview.append(el("p","Реализованный результат не определён: "+portfolio.result.unknown_realized_currencies.join(", ")+"."));
    if(portfolio.result.missing_marks)overview.append(el("p","Не оценено позиций: "+portfolio.result.missing_marks+". Стоимость неполная."));
    if(!portfolio.input.trades.length)overview.append(el("p","Пока нет сделок."));
    const positions=portfolio.result.positions.filter(p=>String(p.quantity)!=="0"&&Number(p.quantity)!==0);
    if(positions.length){
      const section=el("details","");section.open=true;section.append(el("summary","Открытые позиции ("+positions.length+")"));
      const scroll=el("div","");scroll.className="scroll";
      const table=el("table",""),head=el("thead",""),header=el("tr","");
      for(const name of ["Бумага / счёт","Количество","Себестоимость","Оценка","Нереализованный результат","Дата котировки"])header.append(el("th",name));
      head.append(header);table.append(head);
      const body=el("tbody","");
      for(const p of positions){
        const row=el("tr","");
        for(const value of [instrumentLabel(p.instrument,portfolio.instrument_names)+" · "+p.account,p.quantity,formatMoney(p.cost),formatMoney(p.market_value),formatMoney(p.unrealized),p.mark_date?displayDay(p.mark_date):"Нет котировки"])row.append(el("td",value));
        body.append(row);
      }
      table.append(body);scroll.append(table);section.append(scroll);overview.append(section);
    }
    showReconciliation(object,portfolio);
    await showMargins(object,portfolio,api,report);
    return true;
  }
  if(!object.archived) {
    const portfolios=await api("/portfolios?unlinked=true");
    form.elements.portfolio_id.replaceChildren(new Option("Создать новый пустой портфель",""),
      ...portfolios.map(p=>new Option(p.label,p.id)));
    form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector("button");
      button.disabled=true;
      try{
        await api(path,{portfolio_id:form.elements.portfolio_id.value||null});
        await reload();
        report("Портфель подключён.");
      }catch(e){report(e.message,true);}finally{button.disabled=false;}
    };
  }
  return false;
}

export function createPortfolioShelf(updateEmpty) {
  const panel=$("saved-portfolio-shelf"), list=$("saved-portfolio-list"), status=$("saved-portfolio-status"), more=$("saved-portfolio-more");
  let generation=0, cursor=null;
  function clear(){
    generation++;cursor=null;list.replaceChildren();more.hidden=true;more.disabled=false;more.onclick=null;
    status.textContent="";
  }
  async function load(api,alive,append=false){
    if(!append){clear();status.textContent="Загружаем портфели…";}
    const current=generation, active=()=>current===generation&&alive();
    const params=new URLSearchParams();
    if(append&&cursor){params.set("after_time",cursor.time);params.set("after_id",cursor.id);}
    more.disabled=true;
    try{
      const data=await api("/portfolios/standalone?"+params.toString());
      if(!active())return;
      for(const saved of data.portfolios){
        const card=el("a","");card.className="panel parameters object-card";
        card.href="/tools?portfolio="+encodeURIComponent(saved.id);
        const heading=el("div","");heading.className="object-card-header";
        const type=el("span","Инвестиционный портфель");type.className="object-card-type";
        const action=el("span","Открыть портфель");action.className="muted-copy";
        heading.append(type,action);
        card.append(heading,el("strong",saved.label),el("small","Обновлён "+displayDay(saved.updated_at.slice(0,10))));
        list.append(card);
      }
      cursor=data.next;
      more.textContent="Показать ещё портфели";more.hidden=!cursor;
      more.onclick=()=>load(api,alive,true);
      status.textContent=list.children.length?"":"Здесь появятся портфели, сохранённые в расчётах. Подключённые портфели уже видны в списке объектов.";
      updateEmpty();
    }catch(error){
      if(!active()||error.unauthorized||error.stale)return;
      status.textContent="Не удалось загрузить сохранённые портфели.";
      more.textContent="Повторить загрузку";more.hidden=false;
      more.onclick=()=>load(api,alive,append);
    }finally{
      if(active())more.disabled=false;
    }
  }
  return {clear,load,hasSaved:()=>!panel.hidden&&list.children.length>0};
}
