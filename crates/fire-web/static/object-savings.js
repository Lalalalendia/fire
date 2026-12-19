import {formatMoney,metricGrid} from "./object-cards.js";
import {showMovementLinks} from "./object-cash.js";
import {clearInterest, renderInterest} from "./object-savings-interest.js";

const $=id=>document.getElementById(id);
const panel=$("daily-savings"),form=$("savings-form"),editor=$("savings-editor"),period=$("savings-period");
const rates=$("savings-rates");
const decimal=value=>String(value).trim().replace(/\s/g,"").replace(",",".");
let generation=0;

function row(values) {
  const tr=document.createElement("tr");
  for(const value of values){const td=document.createElement("td");td.textContent=value;tr.append(td);}
  return tr;
}

function addRate(change={},max="") {
  const line=document.createElement("div");line.className="event-editor grid";
  for(const [name,title,type,value] of [["effective_on","Дата","date",change.effective_on],["annual_percent","Ставка, %","text",change.annual_percent]]){
    const label=document.createElement("label");label.textContent=title;
    const input=document.createElement("input");input.dataset.field=name;input.type=type;input.required=true;
    input.value=value??"";if(type==="date"&&max)input.max=max;else input.inputMode="decimal";
    label.append(input);line.append(label);
  }
  const remove=document.createElement("button");remove.type="button";remove.className="secondary span";
  remove.textContent="Удалить";remove.onclick=()=>line.remove();line.append(remove);rates.append(line);
}

export function clearSavings() {
  generation++;
  clearInterest();
  panel.hidden=true;form.onsubmit=null;period.onsubmit=null;
  showMovementLinks($("savings-cash-actions"),null);
  form.reset();period.reset();editor.open=false;rates.replaceChildren();
  form.elements.account_id.replaceChildren();
  for(const id of ["savings-metrics","savings-forecast-metrics","savings-past-rows","savings-future-rows"])$(id).replaceChildren();
  $("savings-note").textContent="";
  $("savings-history").hidden=true;$("savings-history").open=false;
  $("savings-forecast").hidden=true;$("savings-journal").hidden=true;
  $("savings-no-account").hidden=true;
}
export async function showSavings(object,people,api,report,reload) {
  clearSavings();
  if(object.kind!=="savings"||object.settings&&object.settings.type!=="daily_savings")return;
  const scope=generation,active=()=>generation===scope;
  const path="/objects/"+object.id+"/daily-savings";
  let data=await api(path);
  if(!active())return;
  panel.hidden=false;
  const names=new Map(people.map(person=>[person.id,person.label]));
  const select=form.elements.account_id;
  const account=data.account;
  showMovementLinks($("savings-cash-actions"),object.archived?null:account?.id,object.id);
  select.replaceChildren(...(account?[]:[new Option("Создать новый счёт","new")]),...(account?[account]:data.available).map(a=>
    new Option([a.label,a.currency,names.get(a.person_id)].filter(Boolean).join(" · "),a.id)));
  select.value=account?.id??"new";
  select.disabled=Boolean(account);
  const activePeople=people.filter(person=>!person.archived);
  form.elements.person_id.replaceChildren(...activePeople.map(person=>new Option(person.label,person.id)));
  form.elements.person_id.value=activePeople.find(person=>person.is_self)?.id??activePeople[0]?.id??"";
  $("savings-new-person").hidden=activePeople.length<=1;
  function showNew(){
    const create=select.value==="new";
    $("savings-new-account").hidden=!create;
    $("savings-new-account").disabled=!create;
  }
  select.onchange=showNew;showNew();
  $("savings-no-account").hidden=Boolean(account)||data.available?.length>0;
  editor.hidden=object.archived||Boolean(account&&!account.eligible);
  editor.open=!account;
  form.elements.balance_on.max=data.as_of;
  const terms=data.terms??{};
  form.elements.balance_on.value=terms.balance_on??data.as_of;
  form.elements.annual_percent.value=terms.annual_percent??"";
  form.elements.payment.value=terms.payment??"monthly_capitalization";
  const calendarOptions=$("savings-calendar-options");
  calendarOptions.hidden=calendarOptions.disabled=!account;
  const includeInterest=form.elements.include_interest_in_calendar;
  const payout=form.elements.payout_account_id;
  const payoutNames=new Map((data.payout_accounts??[]).map(row=>[row.id,row.label]));
  includeInterest.checked=terms.include_interest_in_calendar===true;
  payout.replaceChildren(new Option("Выбрать счёт",""),...[...payoutNames].map(([id,label])=>new Option(label,id)));
  payout.value=terms.payout_account_id??"";
  function showPayout(){
    const show=Boolean(account)&&includeInterest.checked&&form.elements.payment.value==="monthly_payout";
    $("savings-payout-option").hidden=!show;
    payout.disabled=!show;payout.required=show;
  }
  function describePayment(){
    $("savings-payment-help").textContent=form.elements.payment.value==="monthly_capitalization"
      ?"Проценты прибавляются к остатку, и на них тоже начисляются проценты."
      :"Проценты выплачиваются отдельно, остаток накопительного счёта сам не увеличивается.";
    showPayout();
  }
  includeInterest.onchange=showPayout;
  form.elements.payment.onchange=describePayment;
  describePayment();
  form.elements.day_count.value=terms.day_count??"actual_365_fixed";
  form.elements.minimum_balance.value=terms.minimum_balance??"";
  form.elements.maximum_eligible.value=terms.maximum_eligible??"";
  form.elements.confirmed.checked=Boolean(account);
  for(const change of terms.rate_changes??[])addRate(change,data.as_of);
  $("savings-advanced").open=Boolean(terms.minimum_balance||terms.maximum_eligible||terms.rate_changes?.length);
  $("savings-add-rate").onclick=()=>addRate({},data.as_of);
  if(!account)$("savings-note").textContent="Подключите один денежный счёт. Для фиксированного вклада используйте отдельный тип «Вклад».";
  function render(model) {
    const metrics=$("savings-metrics");
    metrics.replaceChildren();
    if(!model.account)return;
    const entries=[["Остаток по журналу",formatMoney(model.balance),"На "+model.as_of]];
    if(model.pending_interest)entries.push(["Начислено, но не выплачено (расчёт)",formatMoney(model.pending_interest),"Не входит в фактический остаток"]);
    metricGrid(metrics,entries);
    $("savings-note").textContent=model.calculation_error
      ?"Расчёт недоступен: "+model.calculation_error
      :"История процентов расчётная. Подтверждённые поступления уже входят в остаток журнала; повторной капитализации факта нет.";
    $("savings-journal").hidden=false;
    renderInterest(model,object,api,report,active,async()=>{
      const next=await api(path+"?through="+encodeURIComponent(model.through));
      if(active()){data=next;render(data);}
    });
    $("savings-forecast").hidden=false;
    period.elements.through.min=model.as_of;period.elements.through.value=model.through;
    const preview=$("savings-forecast-metrics");preview.replaceChildren();
    const note=$("savings-plan-note");note.hidden=true;note.textContent="";
    $("savings-future-rows").replaceChildren();
    if(!model.forecast){
      if(model.forecast_error)preview.textContent="Прогноз недоступен: "+model.forecast_error;
      return;
    }
    metricGrid(preview,[["Остаток на конец прогноза",formatMoney(model.forecast.balance)],["Начислено к концу прогноза",formatMoney(model.forecast.pending_interest)]]);
    if(model.forecast.excludes_overdue_plans){
      note.hidden=false;note.textContent="Движения со сроком сегодня или раньше учитываются в начислении после фактического исполнения.";
    }
    const target=payoutNames.get(model.forecast.payout_account_id);
    $("savings-future-rows").replaceChildren(...model.forecast.credits.map(credit=>{
      const line=row([credit.date,formatMoney(credit.interest),
        credit.manual_plan?"Учтён отдельный план процентов":credit.capitalized?"Капитализация":target?"Выплата на "+target:"Отдельная выплата"]);
      if(!object.archived&&model.terms.include_interest_in_calendar&&model.forecast.payout_account_id
        &&!credit.manual_plan&&Number(credit.interest.amount)>0){
        const details=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent="Указать сумму банка";
        const edit=document.createElement("form"), label=document.createElement("label"), amount=document.createElement("input");
        edit.className="stack";
        label.textContent="Сумма из банка";amount.required=true;amount.inputMode="decimal";amount.value=credit.interest.amount;
        label.append(amount);
        const submit=document.createElement("button");submit.type="submit";submit.className="secondary";
        submit.textContent="Заменить прогноз";
        edit.append(label,submit);
        edit.onsubmit=async event=>{
          event.preventDefault();submit.disabled=true;
          try{
            await api("/plans",{account_id:model.forecast.payout_account_id,due_on:credit.date,
              label:"Проценты по плану · "+object.label.slice(0,120),amount:decimal(amount.value),
              savings_interest_for:model.account.id});
            data=await api(path+"?through="+encodeURIComponent(model.through));
            if(active()){render(data);report("Сумма процентов в прогнозе обновлена. Фактический остаток не изменён.");}
          }catch(error){if(active())report(error.message,true);}
          finally{submit.disabled=false;}
        };
        details.append(summary,edit);
        if(credit.existing_plans?.length){
          const existing=document.createElement("form"), choice=document.createElement("label"), pick=document.createElement("select"), link=document.createElement("button");
          existing.className="stack";choice.textContent="Проценты уже внесены в план?";
          pick.required=true;pick.append(new Option("Выбрать поступление",""),...credit.existing_plans.map(plan=>
            new Option(plan.label+" · "+formatMoney(plan.amount),plan.id)));
          choice.append(pick);link.type="submit";link.className="secondary";link.textContent="Использовать существующий план";
          existing.append(choice,link);
          existing.onsubmit=async event=>{
            event.preventDefault();link.disabled=true;
            try{
              await api("/plans/"+encodeURIComponent(pick.value)+"/savings-interest",{savings_interest_for:model.account.id});
              data=await api(path+"?through="+encodeURIComponent(model.through));
              if(active()){render(data);report("Проценты связаны с существующим планом. Второе поступление не добавлено.");}
            }catch(error){if(active())report(error.message,true);}
            finally{link.disabled=false;}
          };
          details.append(existing);
        }
        line.lastElementChild.append(details);
      }
      return line;
    }));
  }
  render(data);
  form.onsubmit=async event=>{
    event.preventDefault();
    const button=form.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const fields=form.elements;
      const rate_changes=[...rates.children].map(line=>({effective_on:line.querySelector('[data-field="effective_on"]').value,
        annual_percent:decimal(line.querySelector('[data-field="annual_percent"]').value)}));
      const optional=name=>fields[name].value.trim()?decimal(fields[name].value):null;
      const selection=select.value==="new"?{new_account:{currency:fields.currency.value,person_id:fields.person_id.value||null}}:{account_id:select.value};
      await api(path,{revision:object.revision,...selection,terms:{
        balance_on:fields.balance_on.value,annual_percent:decimal(fields.annual_percent.value),payment:fields.payment.value,
        day_count:fields.day_count.value,minimum_balance:optional("minimum_balance"),maximum_eligible:optional("maximum_eligible"),rate_changes,
        include_interest_in_calendar:Boolean(account)&&includeInterest.checked,
        payout_account_id:payout.disabled?null:payout.value}});
      if(active()){await reload();report("Условия накопительного счёта сохранены.");}
    }catch(error){if(active())report(error.message,true);}
    finally{button.disabled=false;}
  };
  period.onsubmit=async event=>{
    event.preventDefault();
    const button=period.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const model=await api(path+"?through="+encodeURIComponent(period.elements.through.value));
      if(active()){data=model;render(data);}
    }catch(error){if(active())report(error.message,true);}
    finally{button.disabled=false;}
  };
}
