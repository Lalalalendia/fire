const $=id=>document.getElementById(id);
const el=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
export function clearPortfolio() {
  $("object-portfolio").hidden=true;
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
