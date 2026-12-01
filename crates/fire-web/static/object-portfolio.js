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
export function clearPortfolio() {
  $("object-portfolio").hidden=true;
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
    const rows=[el("p",portfolio.label+" · "+portfolio.input.as_of)];
    for(const money of Object.values(portfolio.result.valued_market_by_currency??{}))
      rows.push(el("strong","Рыночная стоимость: "+money.amount+" "+money.currency));
    if(portfolio.result.missing_marks)rows.push(el("p","Нет котировок: "+portfolio.result.missing_marks));
    if(!portfolio.input.trades.length)rows.push(el("p","Пока нет сделок."));
    $("object-portfolio-value").replaceChildren(...rows);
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
