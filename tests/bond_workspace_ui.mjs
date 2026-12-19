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
  const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(x=>JSON.stringify(x)).join(",")+")");
  const api=(path,body)=>run(async(path,body)=>{
    const res=await fetch("/api/v1/cabinet"+path,body==null?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!res.ok)throw Error(path+" HTTP "+res.status+" "+await res.text());return res.json();
  },path,body??null);
  const input=(prefix,values)=>run((prefix,values)=>{
    for(const [id,value] of Object.entries(values)){
      const n=document.getElementById(prefix+id);n.value=value;n.dispatchEvent(new Event("input",{bubbles:true}));
      n.dispatchEvent(new Event("change",{bubbles:true}));
    }
  },prefix,values);
  const click=id=>run(id=>document.getElementById(id).click(),id);
  try{
    await b.navigate(origin+"/cabinet");
    await api("/register",{login:"bond-ui-"+randomUUID().slice(0,12),password:"bond browser fixture password"});
    const id=randomUUID(),as_of="2027-01-01";
    await api("/portfolios",{id,label:"Облигации",input:{as_of,trades:[],marks:[]}});
    await b.navigate(origin+"/tools?portfolio="+id);
    await b.wait("!document.querySelector('#portfolio-save-form').hidden","Portfolio loaded");
    await run(()=>document.getElementById("bond-workspace").open=true);
    await b.wait("document.getElementById('bond-workspace-status').textContent.includes('Список выпусков обновлён')","Library loaded");
    await input("bond-",{name:"Тестовый выпуск",nominal:"1000",nominal_on:as_of,maturity:"2028-01-01",coupon:"50",interval:"6",as_of,settlement:as_of});
    await click("bond-preview");
    await b.wait("document.getElementById('bond-schedule-output').textContent.includes('2028-01-01')","Generated schedule");
    await click("bond-save");
    await b.wait("document.getElementById('bond-workspace-status').textContent.includes('версия 1')","Saved issue");
    const saved=(await api("/bonds")).bonds[0];
    assert.equal(saved.definition.name,"Тестовый выпуск");
    await input("bond-",{order_mode:"budget",budget:"9055",clean:"90",nkd:"0",commission:"0"});
    await click("bond-purchase-preview");
    await b.wait("document.getElementById('bond-purchase-output').textContent.includes('Стоимость покупки: 9000')","Purchase preview");
    await b.wait("document.getElementById('bond-transfer')","Transfer available");
    assert.match(await b.evaluate("document.getElementById('bond-purchase-output').textContent"),/Остаток бюджета: 55/);
    await input("portfolio-",{account:"Брокер"});
    await click("bond-transfer");
    await b.wait("document.getElementById('bond-workspace-status').textContent.includes('добавлена в черновик')","Purchase transferred");
    assert.equal(await b.evaluate("document.getElementById('portfolio-instrument').value"),saved.definition.name);
    assert.ok(await b.evaluate("document.querySelector('[name=trades]').value.includes("+JSON.stringify(saved.instrument)+")"));
    assert.equal(await b.evaluate("document.getElementById('portfolio-kind').value"),"buy_total");
    await input("portfolio-",{instrument:"Бумага без выпуска",kind:"redemption",quantity:"1",price:"1000"});
    await click("portfolio-add-trade");
    assert.match(await b.evaluate("document.getElementById('portfolio-editor-status').textContent"),/выберите выпуск из справочника/);
    await input("portfolio-",{kind:"buy",quantity:"2",price:"1000"});
    await click("portfolio-add-trade");
    await run(()=>document.getElementById("tool-form").requestSubmit());
    await b.wait("!document.querySelector('#portfolio-save-form').hidden && document.querySelector('#tool-output').textContent.includes('Позиции по счетам')","Position calculated");
    await run(()=>document.querySelector("#portfolio-save-form").requestSubmit());
    await b.wait("document.querySelector('#tool-status').textContent.includes('Портфель сохранён')","Position saved");
    const cash=await api("/accounts",{kind:"cash",label:"Денежный счёт",currency:"RUB"});
    await input("bond-",{through:"2028-01-01"});
    await click("bond-forecast");
    await b.wait("document.getElementById('bond-forecast-output').textContent.includes('Выплаты по месяцам')","Forecast and ladder");
    const text=await b.evaluate("document.getElementById('bond-forecast-output').textContent");
    assert.match(text,/Возврат номинала: 10000/);
    assert.match(text,/Купоны: 1000/);
    assert.match(text,/Прогноз неполный/);
    assert.match(text,/Не вошли в прогноз: 1/);
    assert.match(text,/Бумага без выпуска/);
    assert.match(text,/Тестовый выпуск/);
    assert.doesNotMatch(text,/bond:/);
    if(width===375)assert.equal(await b.evaluate("Array.from(document.querySelectorAll('#bond-forecast-output .scroll')).every(node=>node.scrollWidth<=node.clientWidth+1)"),true);
    await b.capture(join(folder,width+"-bond-forecast.png"),"#bond-forecast-output");
    assert.doesNotMatch(await b.evaluate("document.querySelector('#tool-output').textContent"),/bond:/);
    await b.wait("document.getElementById('bond-cash-account-0')","Cash account selection");
    await input("bond-",{"cash-account-0":cash.id});
    await click("bond-cash-bind-0");
    await b.wait("document.getElementById('bond-workspace-status').textContent.includes('Денежный счёт привязан')","Cash attached");
    const position=(await api("/portfolios/"+id)).result.positions[0];
    assert.equal(Number(position.cost.amount),9000);
    await b.capture(join(folder,width+"-bond-workspace.png"),"#bond-workspace");
    assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
    await input("bond-",{coupon:"60"});
    await click("bond-save");
    await b.wait("document.getElementById('bond-workspace-status').textContent.includes('версия 2')","Version 2");
    await input("bond-",{name:"Несохранённое имя"});
    await input("bond-",{issue:""});
    assert.equal(await b.evaluate("document.getElementById('bond-name').value"),"Несохранённое имя");
    assert.equal(await b.evaluate("document.getElementById('bond-issue').value"),saved.id);
    await click("bond-archive");
    assert.equal(await b.evaluate("document.getElementById('bond-name').value"),"Несохранённое имя");
    assert.match(await b.evaluate("document.getElementById('bond-workspace-status').textContent"),/сохраните изменения/i);
    assert.equal((await api("/bonds/"+saved.id)).archived,false);
    await click("bond-discard");
    assert.equal(await b.evaluate("document.getElementById('bond-name').value"),"Тестовый выпуск");
    await click("bond-archive");
    await b.wait("document.getElementById('bond-workspace-status').textContent.includes('Архив')","Archived");
    const archived=(await api("/bonds")).bonds[0];assert.equal(archived.revision,3);assert.equal(archived.archived,true);
    const mixed=await api("/portfolios/"+id);
    assert.equal(mixed.input.trades.length,2);
    // The mortgage tool requires a portfolio of bonds only, so restore that fixture.
    await api("/portfolios",{id,revision:mixed.revision,label:mixed.label,
      input:{...mixed.input,trades:mixed.input.trades.filter(row=>row.instrument===saved.instrument)}});
    await b.navigate(origin+"/tools?portfolio="+id);
    await b.wait("!document.querySelector('#portfolio-save-form').hidden","Bond-only portfolio reloaded");
    await run(()=>document.getElementById("bond-workspace").open=true);
    await b.wait("document.getElementById('bond-workspace-status').textContent.includes('Список выпусков обновлён')","Library reloaded");
    const mortgageId=randomUUID();
    await api("/objects",{id:mortgageId,kind:"mortgage",label:"Тестовая ипотека"});
    await api("/objects/"+mortgageId,{revision:1,label:"Тестовая ипотека",archived:false,settings:{type:"dated_loan",balance_on:as_of,
      terms:{principal:{amount:"10000",currency:"RUB"},annual_percent:"0",issued_on:as_of,first_payment:"2027-02-01",
        payment_day:1,months:4,day_count:"actual_365_fixed",kind:"annuity"}}});
    await run(()=>document.getElementById("bond-mortgage").open=true);
    await b.wait("document.getElementById('bond-mortgage-loan').options.length>1","Saved mortgage choices");
    await input("bond-mortgage-",{loan:mortgageId,horizon:"4"});
    await click("bond-mortgage-load");
    await b.wait("document.getElementById('bond-mortgage-source').textContent.includes('Дата исходного остатка')","Saved snapshot");
    await click("bond-mortgage-calculate");
    await b.wait("document.getElementById('bond-mortgage-result').textContent.includes('Сравнение четырёх стратегий')","Mortgage scenarios");
    assert.match(await b.evaluate("document.getElementById('bond-mortgage-result').textContent"),/Накопление до закрытия/);
    const candidateId=randomUUID(),candidate2Id=randomUUID();
    const candidateDefinition={name:"Новый выпуск для покрытия",nominal:{amount:"1000",currency:"RUB"},
      nominal_on:as_of,maturity:"2027-05-01",lot_size:1,terms:{kind:"manual",payments:[
        {date:"2027-01-20",coupon_per_unit:{amount:"100",currency:"RUB"},redemption_per_unit:{amount:"0",currency:"RUB"}},
        {date:"2027-05-01",coupon_per_unit:{amount:"0",currency:"RUB"},redemption_per_unit:{amount:"1000",currency:"RUB"}}]}};
    await api("/bonds",{id:candidateId,definition:candidateDefinition});
    await api("/bonds",{id:candidate2Id,definition:{...candidateDefinition,name:"Второй выпуск для покрытия"}});
    await click("bond-candidate-load");
    await b.wait("document.getElementById('bond-mortgage-candidate').options.length>2","Candidate library");
    for(const candidate of [candidateId,candidate2Id]){
      await input("bond-mortgage-",{candidate});
      await click("bond-candidate-add");
      await b.wait("document.getElementById('bond-candidate-remove-"+candidate+"')","Candidate selected");
    }
    await click("bond-mortgage-load");
    await b.wait("document.getElementById('bond-coverage-calculate').disabled===false","Candidate snapshot");
    const indexes=await b.evaluate("Array.from(document.querySelectorAll('[id^=bond-coverage-pick-]')).map((n,i)=>n.disabled?-1:i).filter(i=>i>=0)");
    assert.equal(indexes.length,2);
    await run(()=>document.getElementById("bond-coverage").open=true);
    for(const [j,idx] of indexes.entries()){
      await click("bond-coverage-pick-"+idx);
      await input("bond-coverage-",Object.fromEntries([["max-"+idx,"100"],["price-"+idx,j?"800":"900"],["nkd-"+idx,"0"],["fee-"+idx,"0"]]));
    }
    await input("bond-mortgage-",{coverage_percent:"100"});
    await click("bond-mortgage-compare_ratios");
    const geometry=await run(()=>Array.from(document.querySelectorAll("#bond-mortgage input[type=checkbox]"))
      .filter(n=>n.getClientRects().length&&n.getBoundingClientRect().width>0)
      .map(n=>({id:n.id,display:getComputedStyle(n.parentElement).display,
        width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height,
        caption:n.parentElement.textContent.trim()})));
    assert.ok(geometry.length>=5);
    for(const g of geometry){
      assert.equal(g.display,"flex",g.id);
      assert.ok(g.width>0&&g.width<=44&&g.height>0&&g.height<=44,g.id+" checkbox dimensions");
      assert.ok(g.caption.length>0,g.id+" label");
    }
    await click("bond-coverage-calculate");
    await b.wait("document.getElementById('bond-coverage-result').textContent.includes('Проверенные альтернативы')","Ratio coverage result");
    assert.match(await b.evaluate("document.getElementById('bond-coverage-result').textContent"),/Новый выпуск для покрытия/);
    assert.match(await b.evaluate("document.getElementById('bond-coverage-result').textContent"),/Второй выпуск для покрытия/);
    assert.equal(await b.evaluate("document.querySelectorAll('[id^=bond-coverage-variant-]').length"),6);
    assert.match(await b.evaluate("document.getElementById('bond-coverage-result').textContent"),/бюджет не ограничен/);
    await b.capture(join(folder,width+"-bond-coverage.png"),"#bond-coverage");
    await b.capture(join(folder,width+"-bond-coverage-result.png"),"#bond-coverage-result");
    await click("bond-coverage-variant-0");
    await b.wait("document.getElementById('bond-coverage-result').textContent.includes('Результат обратного расчёта') && !document.getElementById('bond-mortgage-compare_ratios').checked && !document.getElementById('bond-coverage-variant-0')","Open full ratio calculation");
    assert.equal(await b.evaluate("Array.from(document.querySelectorAll('[id^=bond-coverage-pick-]')).filter(n=>n.checked).length"),2);
    await run(()=>document.getElementById("bond-target").open=true);
    await input("bond-mortgage-",{target_month:"2",target_budget:"2500"});
    await click("bond-target-calculate");
    await b.wait("document.getElementById('bond-target-result').textContent.includes('Капитал к дате закрытия')","Target funding result");
    assert.match(await b.evaluate("document.getElementById('bond-target-result').textContent"),/Пройдена/);
    await b.capture(join(folder,width+"-bond-target.png"),"#bond-target");
    await b.capture(join(folder,width+"-bond-target-result.png"),"#bond-target-result");
    await b.capture(join(folder,width+"-bond-mortgage.png"),"#bond-mortgage");
    assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
    // Same name is intentional; the three controls must surface stable discriminators.
    const dollarId=randomUUID(),rubleId=randomUUID();
    for(const [id,code,currency] of [[dollarId,"QA-USD-01","USD"],[rubleId,"QA-RUB-02","RUB"]]){
      await api("/bonds",{id,definition:{name:"Один эмитент",external_code:code,
        nominal:{amount:"1000",currency},nominal_on:as_of,maturity:"2028-01-01",lot_size:1,
        terms:{kind:"regular",coupon:{kind:"fixed_amount",amount:{amount:"50",currency}},interval:{unit:"months",count:6}}
      }});
    }
    await click("bond-load");
    await b.wait("document.querySelector('#portfolio-mark-bond-choice').textContent.includes('QA-USD-01')","Updated picker");
    for(const field of ["bond-issue","portfolio-bond-choice","portfolio-mark-bond-choice"]){
      const labels=await run(field=>[...document.getElementById(field).options].map(o=>o.textContent),field);
      assert.ok(labels.some(label=>label.includes("QA-USD-01")&&label.includes("USD")));
      assert.ok(labels.some(label=>label.includes("QA-RUB-02")&&label.includes("RUB")));
    }
    await input("portfolio-",{"bond-choice":"bond:"+dollarId,"mark-bond-choice":"bond:"+dollarId});
    assert.equal(await b.evaluate("document.getElementById('portfolio-trade-currency').value"),"USD");
    assert.equal(await b.evaluate("document.getElementById('portfolio-mark-currency').value"),"USD");
    await input("portfolio-",{account:"Доллары",kind:"buy",quantity:"2",price:"99","mark-price":"101","trade-currency":"RUB","mark-currency":"RUB"});
    await click("portfolio-add-trade");await click("portfolio-add-mark");
    assert.match(await b.evaluate("document.getElementById('portfolio-editor-status').textContent"),/валют.*USD/i);
    assert.match(await b.evaluate("document.getElementById('portfolio-mark-status').textContent"),/валют.*USD/i);
    await input("portfolio-",{"trade-currency":"USD","mark-currency":"USD"});
    await click("portfolio-add-trade");await click("portfolio-add-mark");
    await run(()=>document.getElementById("tool-form").requestSubmit());
    await b.wait("!document.querySelector('#portfolio-save-form').hidden","Valid mixed-currency calculation");
    await run(()=>document.querySelector("#portfolio-save-form").requestSubmit());
    await b.wait("document.querySelector('#tool-status').textContent.includes('Портфель сохранён')","Saved USD position");
    const updated=await api("/portfolios/"+id);
    const dollarPosition=updated.result.positions.find(p=>p.instrument==="bond:"+dollarId);
    assert.equal(dollarPosition.cost.currency,"USD");assert.equal(Number(dollarPosition.cost.amount),198);
    assert.equal(dollarPosition.market_value.currency,"USD");assert.equal(Number(dollarPosition.market_value.amount),202);
    const mixedProjection=await api("/portfolios/"+id+"/bond-income?through=2028-01-01");
    assert.equal(Number(mixedProjection.projection.known_coupon_by_currency.USD.amount),200);
    assert.equal(Number(mixedProjection.projection.known_redemption_by_currency.USD.amount),2000);
    const exported=await api("/export");assert.equal(exported.operations.length,0);
    assert.deepEqual(b.errors,[]);
  }finally{await b.close();}
}
console.log("BOND-03 browser: create, preview, save, purchase calculation, position, forecast, revision and archive at 375/1440.");
