import {formatMoney, metricGrid} from "/object-cards.js";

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
      section.append(el("p",position.instrument+" · "+(value?value.amount+" "+value.currency:"Нет котировки")));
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
// Bind the saved portfolio to existing cash entries. Never write another
// operation here. Rebuild the controls on each object load to avoid stale state.
function showReconciliation(object,portfolio) {
  const panel=$("portfolio-reconciliation"), content=$("portfolio-reconciliation-content");
  const controls=el("div","");controls.className="stack";
  const tradeLabel=el("label","Движение портфеля"), tradeSelect=el("select","");
  tradeLabel.append(tradeSelect);
  const matchLabel=el("label","Денежная операция"), matchSelect=el("select","");
  matchLabel.append(matchSelect);matchLabel.hidden=true;
  const action=el("button","Связать");action.type="button";action.className="secondary";action.hidden=true;
  const refresh=el("button","Обновить сверку");refresh.type="button";refresh.className="secondary";
  const status=el("p","");status.setAttribute("role","status");
  controls.append(tradeLabel,matchLabel,action,refresh,status);content.replaceChildren(controls);
  const root="/api/v1/cabinet/portfolios/"+encodeURIComponent(portfolio.id)+"/ledger";
  const kinds={buy:"Покупка",sell:"Продажа",income:"Доход",expense:"Расход"};
  let seq=0, rows=[], matches=[], busy=false;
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
    action.hidden=true;status.textContent=error.message;
  }
  async function showTrade() {
    const request=++seq, movement=rows.find(row=>String(row.trade_index)===tradeSelect.value);
    action.hidden=true;matchLabel.hidden=true;
    if(!movement){status.textContent="Нет денежных движений.";return;}
    if(movement.linked){
      status.textContent="Сверено: "+movement.linked.operation_label+" · "+movement.linked.cash_account_label;
      action.textContent="Снять связь";action.hidden=object.archived;return;
    }
    if(object.archived){status.textContent="Не сверено. Объект в архиве.";return;}
    status.textContent="Поиск по дате, валюте и сумме с комиссией…";
    const result=await journal("/"+movement.trade_index+"?revision="+portfolio.revision);
    if(request!==seq||!controls.isConnected)return;
    matches=result;
    matchSelect.replaceChildren(...matches.map((m,i)=>new Option(m.operation_label+" · "+m.cash_account_label+" · "+m.operation_id.slice(0,8),String(i))));
    if(!matches.length){status.textContent="Совпадений нет. Запишите фактическое движение в журнале.";return;}
    matchLabel.hidden=false;action.textContent="Связать с журналом";action.hidden=false;
    status.textContent="Выберите существующую операцию. Остатки денег не изменятся.";
  }
  async function load() {
    const request=++seq, previous=tradeSelect.value;
    status.textContent="Загрузка…";action.hidden=true;matchLabel.hidden=true;
    const snapshot=await journal();
    if(request!==seq||!controls.isConnected)return;
    if(snapshot.revision!==portfolio.revision)throw new Error("Портфель изменился. Откройте карточку заново.");
    rows=snapshot.trades;
    tradeSelect.replaceChildren(...rows.map(r=>new Option([r.trade.date,r.trade.account,r.trade.instrument,
      kinds[r.trade.kind],r.cash_change.amount+" "+r.cash_change.currency,r.linked?"сверено":"не сверено"].join(" · "),String(r.trade_index))));
    if(rows.some(r=>String(r.trade_index)===previous))tradeSelect.value=previous;
    tradeSelect.disabled=!rows.length;
    await showTrade();
  }
  panel.ontoggle=()=>{if(panel.open&&!busy)load().catch(failed);};
  refresh.onclick=()=>{if(!busy)load().catch(failed);};
  tradeSelect.onchange=()=>{if(!busy)showTrade().catch(failed);};
  action.onclick=async()=>{
    if(busy)return;
    const movement=rows.find(r=>String(r.trade_index)===tradeSelect.value);
    const target=movement?.linked??matches[Number(matchSelect.value)];
    if(!movement||!target)return;
    busy=true;action.disabled=true;tradeSelect.disabled=true;matchSelect.disabled=true;refresh.disabled=true;
    try{
      const data=movement.linked?{link_id:target.link_id}:{operation_id:target.operation_id,cash_account_id:target.cash_account_id};
      await journal("/"+movement.trade_index,movement.linked?"DELETE":"POST",{revision:portfolio.revision,...data});
      await load();
    }catch(error){failed(error);}
    finally{busy=false;action.disabled=false;tradeSelect.disabled=!rows.length;matchSelect.disabled=false;refresh.disabled=false;}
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
export async function showPortfolio(object,api,report) {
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
    overview.replaceChildren(el("p","Расчёт портфеля на "+portfolio.input.as_of));
    const metrics=[];
    for(const money of Object.values(portfolio.result.valued_market_by_currency??{}))
      metrics.push([portfolio.result.missing_marks?"Известная стоимость бумаг":"Стоимость бумаг по котировкам",formatMoney(money),money.currency+" · без вычета маржи"]);
    for(const money of Object.values(portfolio.result.realized_by_currency??{}))
      metrics.push(["Реализованный результат",formatMoney(money),money.currency]);
    if(metrics.length)metricGrid(overview,metrics);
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
        for(const value of [p.instrument+" · "+p.account,p.quantity,formatMoney(p.cost),formatMoney(p.market_value),formatMoney(p.unrealized),p.mark_date??"Нет котировки"])row.append(el("td",value));
        body.append(row);
      }
      table.append(body);scroll.append(table);section.append(scroll);overview.append(section);
    }
    showReconciliation(object,portfolio);
    await showMargins(object,portfolio,api,report);
    return true;
  }
  if(!object.archived) {
    const portfolios=await api("/portfolios");
    form.elements.portfolio_id.replaceChildren(new Option("Создать новый пустой портфель",""),
      ...portfolios.map(p=>new Option(p.label,p.id)));
    form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector("button");
      button.disabled=true;
      try{
        await api(path,{portfolio_id:form.elements.portfolio_id.value||null});
        await showPortfolio(object,api,report);
        $("object-valuation").hidden=true;
        $("object-state").textContent="Настроен";
        report("Портфель подключён.");
      }catch(e){report(e.message,true);}finally{button.disabled=false;}
    };
  }
  return false;
}
