// Real browser/API journey for the distributed-credit cabinet.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
  const b=await browser(width,900);
  const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
  const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
  const idle="document.querySelector('#cabinet-view-distributed')?.getAttribute('aria-busy')!=='true'";
  const waitForm=selector=>b.wait(visible(selector)+" && "+idle,"Available "+selector);
  const click=selector=>run(selector=>{
    const button=document.querySelector(selector);
    if(!button?.getClientRects().length||button.disabled)throw Error("Unavailable: "+selector);
    button.click();
  },selector);
  const clickText=(selector,text)=>run((selector,text)=>{
    const button=[...document.querySelectorAll(selector)].find(e=>e.textContent===text);
    if(!button?.getClientRects().length||button.disabled)throw Error("Unavailable: "+text);
    button.click();
  },selector,text);
  const submit=(selector,values)=>run((selector,values)=>{
    const form=document.querySelector(selector);
    if(!form?.getClientRects().length)throw Error("Missing form: "+selector);
    for(const [name,value] of Object.entries(values)){
      const field=form.elements.namedItem(name);
      if(!field||field.disabled||!field.getClientRects().length)throw Error("Unavailable input: "+name);
      if(field.type==="checkbox")field.checked=value;else field.value=value;
      field.dispatchEvent(new Event("input",{bubbles:true}));
      field.dispatchEvent(new Event("change",{bubbles:true}));
    }
    if(!form.checkValidity())throw Error("Invalid form: "+selector);
    form.querySelector('button[type="submit"]').click();
  },selector,values);
  const api=(path,body=null)=>run(async(path,body)=>{
    const options=body===null?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)};
    const res=await fetch("/api/v1/cabinet"+path,options);
    const data=await res.json();
    if(!res.ok)throw Error(path+" HTTP "+res.status+" "+JSON.stringify(data));
    return data;
  },path,body);
  const revision=n=>b.wait("document.querySelector('#cabinet-view-distributed')?.textContent.includes("+JSON.stringify("ревизия "+n+" ·")+") && "+idle,"Revision "+n);
  const checkLayout=async name=>{
    const layout=await run(()=>{
      const width=document.documentElement.clientWidth;
      return {width,scrollWidth:document.documentElement.scrollWidth,
        offenders:[...document.querySelectorAll("body *")].filter(el=>{
          if(el.closest(".scroll"))return false;
          const rect=el.getBoundingClientRect();
          return rect.width>0&&rect.right>width+1;
        }).slice(0,12).map(el=>({tag:el.tagName,id:el.id,className:String(el.className),right:Math.round(el.getBoundingClientRect().right)}))};
    });
    if(layout.scrollWidth>layout.width+1)await b.capture(join(folder,width+"-distributed-overflow-"+name+".png"));
    assert.ok(layout.scrollWidth<=layout.width+1,"Horizontal overflow "+name+" "+JSON.stringify(layout));
    assert.deepEqual(b.errors,[],"Browser errors "+name);
    await b.capture(join(folder,width+"-distributed-"+name+".png"));
  };
  const login="dist-ui-"+randomUUID().slice(0,12),password="synthetic distributed credit password";
  try{
    await b.navigate(origin+"/cabinet#distributed",visible("#object-access"));
    await submit("#object-access",{mode:"register",login,password});
    await b.wait(visible("#object-workspace")+" && "+visible("#object-recovery-result"),"Register");
    await click("#object-hide-code");
    // Only the existing directory and bank object are API fixtures.
    const me=(await api("/people"))[0].id;
    const a=(await api("/people",{label:"Участник А"})).id,bPerson=(await api("/people",{label:"Участник Б"})).id;
    const bank=randomUUID(),successor=randomUUID();
    await api("/objects",{id:bank,kind:"loan",label:"Тестовый кредит банка"});
    await api("/objects",{id:successor,kind:"loan",label:"Новый договор банка"});
    const availableBank=randomUUID();
    await api("/objects",{id:availableBank,kind:"loan",label:"Настроенный кредит в долларах"});
    await api("/objects/"+availableBank,{revision:1,label:"Настроенный кредит в долларах",archived:false,
      settings:{type:"dated_loan",loan_origin:"original",balance_on:"2026-01-01",terms:{
        principal:{amount:"1000",currency:"USD"},annual_percent:"12",issued_on:"2026-01-01",
        first_payment:"2026-02-01",months:12,kind:"annuity",day_count:"actual_365_fixed",
        rate_changes:[{effective_on:"2026-03-01",annual_percent:"13"}]}}});
    await b.navigate(origin+"/cabinet?dist-fixture=1#distributed",visible("#dist-create"));
    await waitForm("#dist-create");
    assert.deepEqual(await run(bank=>{
      const fields=document.querySelector("#dist-create").elements;
      fields.bank_object_id.value=bank;fields.bank_object_id.dispatchEvent(new Event("change",{bubbles:true}));
      const values=[fields.currency.value,fields.currency.disabled,Number(fields.principal.value),fields.principal.readOnly,
        Number(fields.annual_percent.value),fields.balance_on.value];
      return values;
    },availableBank),["USD",true,1000,true,12,"2026-01-01"]);
    await clickText("#dist-create button","+ Добавить участника");
    await run((a,b)=>{
      const rows=[...document.querySelectorAll("#dist-shares .event-editor")];
      if(rows.length!==2)throw Error("Expected two participants");
      for(const [i,id] of [a,b].entries()){
        rows[i].querySelector("select").value=id;
        rows[i].querySelector("input").value="1000000";
      }
    },a,bPerson);
    await submit("#dist-create",{bank_object_id:bank,label:"Распределение 2 млн",owner_id:me,currency:"RUB",
      principal:"2000000",annual_percent:"21",balance_on:"2026-01-01",day_count:"actual_365_fixed"});
    await revision(1);
    const list=await api("/distributed-loans");
    assert.equal(list.loans.length,1);
    const id=list.loans[0].id,path="/distributed-loans/"+id;
    let snapshot=await api(path);
    assert.equal(Number(snapshot.result.owner.loan.bank_principal.amount),2000000);
    assert.equal(snapshot.terms.owner.loan.shares.length,2);
    await checkLayout("01-created");
    const reload=async ready=>{
      const prior=await run(()=>performance.timeOrigin);
      await run(()=>{setTimeout(()=>location.reload(),25);return true;});
      await b.wait("performance.timeOrigin!=="+prior+" && "+ready,"Reload retains explicit distribution state");
    };
    assert.equal(await run(()=>new URL(location.href).searchParams.get("distribution")),id);
    await reload(visible("#dist-balances"));
    await clickText("#cabinet-view-distributed button","К списку");
    await waitForm("#dist-create");
    assert.equal(await run(()=>new URL(location.href).searchParams.has("distribution")),false);
    await reload(visible("#dist-create"));
    await clickText("#cabinet-view-distributed button","Открыть кредит");
    await revision(1);
    const future=new Date(Date.now()+86400000*2).toISOString().slice(0,10);
    assert.deepEqual(await run(future=>{
      const date=document.querySelector("#dist-payment [name=date]"), forecast=document.querySelector("#dist-forecast [name=date]");
      const original=date.value;date.value=future;forecast.value=future;
      const limits=[date.validity.rangeOverflow,forecast.validity.rangeOverflow];
      date.value=original;forecast.value=original;return limits;
    },future),[true,false]);
    for(const [person,n] of [[a,2],[bPerson,3]]){
      await submit("#dist-receipt",{participant_id:person,kind:"receipt",date:"2026-01-11",amount:"30000"});
      await revision(n);
    }
    snapshot=await api(path);
    assert.equal(Number(snapshot.result.owner.loan.bank_principal.amount),2000000);
    assert.equal(Number(snapshot.result.cash_held.amount),60000);
    await submit("#dist-payment",{date:"2026-01-11",["funding-"+a]:"30000",["funding-"+bPerson]:"30000",
      owner_funding:"300000",owner_principal_target:""});
    await waitForm("#dist-confirm-payment");
    assert.equal((await api(path)).revision,3,"Preview is read-only");
    await checkLayout("02-preview");
    await submit("#dist-confirm-payment",{principal:"348493.16",interest:"11506.85",confirmed:true});
    await b.wait("document.querySelector('#objects-status').textContent.includes('Банк применил другие суммы') && "+idle,"Reject incorrect bank split");
    assert.equal((await api(path)).revision,3);
    await submit("#dist-confirm-payment",{principal:"348493.15",interest:"11506.85",confirmed:true});
    await revision(4);
    snapshot=await api(path);
    assert.equal(Number(snapshot.result.owner.loan.bank_principal.amount),1651506.85);
    assert.equal(Number(snapshot.result.owner.owner_claims_total.amount),300000);
    assert.equal(Number(snapshot.result.cash_held.amount),0);

    const cashAccount=(await api("/accounts",{kind:"cash",label:"Счёт сверки",currency:"RUB"})).id;
    const expenseAccount=(await api("/accounts",{kind:"expense",label:"Банковский расход",currency:"RUB"})).id;
    const paymentFact=randomUUID();
    await api("/operations",{id:paymentFact,happened_on:"2026-01-11",label:"Подтверждённый банковский платёж",
      entries:[{account_id:cashAccount,amount:"-360000"},{account_id:expenseAccount,amount:"360000"}]});
    await clickText("#dist-cash-reconciliation button","Показать сверку денежных операций");
    await b.wait(visible("[data-cash-event='bank:0']")+" && "+idle,"Cash reconciliation list");
    await clickText("[data-cash-event='bank:0'] button","Найти операции журнала");
    await waitForm("[data-cash-event='bank:0'] [data-cash-confirm]");
    await submit("[data-cash-event='bank:0'] [data-cash-confirm]",{candidate:"0",confirmed:true});
    await b.wait("document.querySelector("+JSON.stringify("[data-cash-event='bank:0'] [data-cash-status]")+")?.dataset.cashStatus==='matched' && "+idle,"Cash match confirmed");
    assert.equal((await api(path+"/cash-matches?revision=4")).matched,1);
    assert.equal((await api(path)).revision,4);
    await checkLayout("02-cash-reconciliation");

    // Upload through the real file input; no statement API writes in this fixture.
    const csv="external_id,date,principal,interest,currency\r\nui-payment,2026-01-11,348493.15,11506.85,RUB\r\nui-unmatched,2026-01-12,5000,0,RUB\r\n";
    const upload=async()=>{
      await run(csv=>{
        const dt=new DataTransfer();
        dt.items.add(new File([csv],"statement.csv",{type:"text/csv"}));
        const input=document.querySelector("#dist-statement-import input[type=file]");
        input.files=dt.files;
        input.dispatchEvent(new Event("change",{bubbles:true}));
      },csv);
      await submit("#dist-statement-import",{source_ref:"Январская выписка"});
    };
    await upload();
    await b.wait("document.querySelector('#dist-statement-feedback').textContent.includes('Добавлено: 2') && "+idle,"Import two statement rows");
    assert.equal((await api(path)).revision,4);
    await upload();
    await b.wait("document.querySelector('#dist-statement-feedback').textContent.includes('Повторы: 2') && "+idle,"Idempotent file import");
    const candidate='[data-statement-id="ui-payment"]';
    assert.equal(await run(selector=>document.querySelector(selector+" [data-statement-status]").dataset.statementStatus,candidate),"candidate");
    await submit(candidate+" form",{payment_index:"0"});
    await b.wait("document.querySelector('[data-statement-id=ui-payment] [data-statement-status]')?.dataset.statementStatus==='matched' && "+idle,"Explicit bank match");
    assert.equal((await api(path)).revision,4);
    assert.equal((await api(path+"/statement-payments?revision=4")).rows.find(row=>row.payment.external_id==="ui-payment").matched_payment_index,0);
    assert.equal(await run(()=>document.querySelector('[data-statement-id=ui-unmatched] [data-statement-status]').dataset.statementStatus),"unmatched");
    await checkLayout("02-statement");

    await submit("#dist-receipt",{participant_id:a,kind:"receipt",date:"2026-01-11",amount:"50000"});
    await revision(5);
    await submit("#dist-reimburse",{participant_id:a,date:"2026-01-11",principal:"50000",interest:"0"});
    await revision(6);
    snapshot=await api(path);
    assert.equal(Number(snapshot.result.owner.loan.bank_principal.amount),1651506.85);
    assert.equal(Number(snapshot.result.owner.owner_claims_total.amount),250000);
    await clickText("#dist-statement-import button","Показать банковские операции");
    await b.wait("document.querySelector('[data-statement-id=ui-payment] [data-statement-status]')?.dataset.statementStatus==='candidate' && "+idle,"New revision requires new confirmation");
    assert.equal((await api(path+"/statement-payments?revision=4")).rows.find(row=>row.payment.external_id==="ui-payment").status,"matched");
    await submit("#dist-bank-check",{source_ref:"Подтверждённый банковский остаток",principal:"1651506.85",
      interest:"0",next_date:"",next_amount:""});
    await b.wait("document.querySelector('#dist-check-result')?.textContent.includes('Совпадает') && "+idle,"Bank statement match");
    const checks=await api(path+"/revisions/6/bank-checks");
    assert.equal(checks.checks.length,1);
    assert.equal(checks.checks[0].comparison.status,"match");

    await submit("#dist-forecast",{date:"2026-01-21",horizon:"2026-01-31",["funding-"+a]:"30000",
      ["funding-"+bPerson]:"30000",owner_funding:"100000",owner_principal_target:""});
    await b.wait("document.querySelector('#dist-forecast-result')?.textContent.includes('Экономия банковских процентов') && "+idle,"Forecast");
    assert.deepEqual(await api(path),snapshot,"Forecast must not mutate calculation");
    await checkLayout("03-forecast");

    await submit("#dist-private-agreement",{advance:"0:"+a,annual_percent:"21",due_on:"2026-01-20"});
    await revision(7);
    await submit("#dist-date",{date:"2026-01-21"});
    await revision(8);
    snapshot=await api(path);
    assert.equal(snapshot.terms.private_terms.agreements.length,1);
    assert.ok(Number(snapshot.result.private.overdue.amount)>100000);
    assert.equal(Number(snapshot.result.owner.loan.bank_principal.amount),1651506.85);
    assert.equal((await api(path+"/revisions/8/bank-checks")).checks.length,0);
    await clickText("#cabinet-view-distributed button","Загрузить ревизии");
    await b.wait("document.querySelector('#cabinet-view-distributed')?.textContent.includes('Просмотреть') && "+idle,"Historical revisions");
    await clickText("#cabinet-view-distributed button","Просмотреть");
    await b.wait("document.querySelector('#cabinet-view-distributed')?.textContent.includes('Ревизия 1 · 2026-01-01') && "+idle,"Read old revision");
    await checkLayout("04-history");
    assert.deepEqual((await api("/export")).operations.map(row=>row.id),[paymentFact],"Only the explicitly posted journal operation exists");

    await click("#object-logout");
    await b.wait(visible("#object-access")+" && document.querySelector('#cabinet-view-distributed').children.length===0","Logout clears private data");
    await submit("#object-access",{mode:"login",login,password});
    await b.wait(visible("#cabinet-view-distributed")+" && "+idle,"Return to cabinet");
    await clickText("#cabinet-view-distributed button","Открыть кредит");
    await revision(8);
    assert.deepEqual(await api(path),snapshot);
    await checkLayout("05-reopened");

    // Contract comparison does not register bank payments or refinance proceeds.
    await submit("#dist-refinance-preview",{refinance_on:"2026-01-21",quoted_payoff:"1661008.67",
      new_annual_percent:"12",new_day_count:"actual_365_fixed",owner_cash_fee:"1000",horizon:"2026-01-31"});
    await b.wait("document.querySelector('#dist-refinance-result')?.textContent.includes('Разница расходов с комиссией') && "+idle,"Refinance preview");
    assert.deepEqual(await api(path),snapshot);
    await submit("#dist-rate-preview",{effective_on:"2026-01-22",annual_percent:"12",horizon:"2026-01-31"});
    await waitForm("#dist-confirm-rate");
    assert.deepEqual(await api(path),snapshot,"Rate preview must not mutate calculation");
    await submit("#dist-confirm-rate",{confirmed:true});
    await revision(9);
    const changedRate=await api(path);
    assert.deepEqual(changedRate.result,snapshot.result);
    assert.equal(changedRate.terms.owner.loan.annual_percent,snapshot.terms.owner.loan.annual_percent);
    assert.equal(changedRate.terms.owner.loan.rate_changes.length,1);
    assert.equal(changedRate.terms.owner.loan.rate_changes[0].effective_on,"2026-01-22");
    assert.equal(Number(changedRate.terms.owner.loan.rate_changes[0].annual_percent),12);
    await checkLayout("06-contract");
    await submit("#dist-refinance-preview",{refinance_on:"2026-01-21",quoted_payoff:"1661008.67",
      new_annual_percent:"12",new_day_count:"actual_365_fixed",owner_cash_fee:"1000",horizon:"2026-01-31"});
    await waitForm("#dist-confirm-refinance");
    assert.deepEqual(await api(path),changedRate);
    await submit("#dist-confirm-refinance",{new_bank_object_id:successor,source_ref:"Подтверждённое закрытие",confirmed:true});
    await revision(10);
    const refinanced=await api(path);
    assert.equal(refinanced.bank_object_id,successor);
    assert.equal(Number(refinanced.result.owner.loan.bank_principal.amount),1661008.67);
    assert.equal(Number(refinanced.result.owner.loan.bank_interest.amount),0);
    assert.deepEqual(refinanced.result.owner.claims,changedRate.result.owner.claims);
    assert.deepEqual(refinanced.result.private.lots,changedRate.result.private.lots);
    assert.equal(refinanced.terms.owner.loan.refinancings.length,1);
    assert.equal(refinanced.terms.owner.loan.rate_changes.length,0);
    assert.equal((await api(path+"/revisions/9")).bank_object_id,bank);
    assert.equal((await api(path+"/contracts")).contracts.length,2);
    assert.equal(await run(()=>document.querySelector('#dist-statement-import [name="contract_index"]').value),"1");
    await run(()=>{
      const select=document.querySelector('#dist-statement-import [name="contract_index"]');
      select.value="0";select.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await clickText("#dist-statement-import button","Показать банковские операции");
    await b.wait("Boolean(document.querySelector('[data-statement-id=ui-payment]')) && "+idle,"Old contract statement remains available");
    await checkLayout("07-refinanced");
    await clickText("#cabinet-view-distributed button","К списку");
    await waitForm("#dist-create");
    assert.deepEqual(await run(()=>[...document.querySelector("#dist-create [name=bank_object_id]").options].map(option=>option.value)),[availableBank]);
    console.log(width+"px distributed cabinet: creation, receipts, bank confirmation, reimbursement, review, forecast, private agreement, history and logout PASS");
  }finally{await b.close();}
}
