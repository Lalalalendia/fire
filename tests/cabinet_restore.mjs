import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const date="2024-02-29";
const owner="restore-fixture-owner", other="restore-fixture-other";
const password="synthetic backup exercise password";
const object="c841f81f-905c-45a5-aed4-1e4a062f3e07";
const label="Поступление для проверки восстановления";
const strategyId="1dc83f99-4442-4c64-bfa7-888f3fea35ee";
const groupId="1dc83f99-4442-4c64-bfa7-888f3fea35ef";
const scopeId="1dc83f99-4442-4c64-bfa7-888f3fea35f0";
const transferId="1dc83f99-4442-4c64-bfa7-888f3fea35f1";
const savingsStrategyId="1dc83f99-4442-4c64-bfa7-888f3fea35f2";
const property="487a4721-b149-4c91-be0b-9a7efebda6ac";
const secured="487a4721-b149-4c91-be0b-9a7efebda6af";
const dailySavings="487a4721-b149-4c91-be0b-9a7efebda6ad";
const openingCash="487a4721-b149-4c91-be0b-9a7efebda6ae";
const portfolio="a546d471-d78d-4649-9b41-8ce22215a1ba";
const portfolioObject="b41865d3-df2a-4803-813d-e8f8a75048cd";
const purchase="ab72c6e7-b02c-46c7-9897-d2941cb7ce3a";
const payout="ab72c6e7-b02c-46c7-9897-d2941cb7ce3b";
const expense="ab72c6e7-b02c-46c7-9897-d2941cb7ce3c";
const strategies="/object-strategies";
const money=amount=>({currency:"RUB",amount});

async function call(path,status,{body,cookie,method=body===undefined?"GET":"POST"}={}){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const response=await fetch(origin+"/api/v1/cabinet"+path,{method,
        headers,body:body===undefined?undefined:JSON.stringify(body)});
    assert.equal(response.status,status,path);
    return {
        data:status===204?null:await response.json(),
        cookie:response.headers.get("set-cookie")?.split(";")[0],
    };
}

async function seed(){
    const {cookie}=await call("/register",201,{body:{login:owner,password}});
    await call("/register",201,{body:{login:other,password}});
    const imported=(await call("/register",201,{body:{login:"restore-fixture-import",password}})).cookie;
    await call("/accounts",200,{cookie:imported,body:{kind:"cash",label:"Карта",currency:"RUB"}});
    await call("/accounts",200,{cookie:imported,body:{kind:"income",label:"Доход",currency:"RUB"}});
    const batch={source:"Проверка резервной копии",currency:"RUB",csv:"id;date;label;from;to;amount\nrow1;"+date+";Доход;Доход;Карта;123,45",commit:true};
    const receipt=(await call("/import",200,{cookie:imported,body:batch})).data;
    assert.ok(receipt.batch_id);
    await call("/import/batches/"+receipt.batch_id+"/reverse",200,{cookie:imported,body:{confirm:true}});
    const account=(await call("/accounts",200,{cookie,
        body:{kind:"cash",label:"Счёт для восстановления",currency:"RUB"}})).data.id;
    await call("/objects",200,{cookie,body:{id:object,kind:"income",label:"Разовые доходы"}});
    await call("/objects/"+object+"/movements",200,{cookie,body:{
        account_id:account,id:randomUUID(),date,label,amount:"12345.67",kind:"actual",
    }});
    const now=Date.now();
    const day=offset=>new Date(now+offset*86400000).toISOString().slice(0,10);
    async function add(kind,label,settings){
        const id=randomUUID();
        await call("/objects",200,{cookie,body:{id,kind,label}});
        await call("/objects/"+id,200,{cookie,body:{revision:1,label,archived:false,settings}});
        return id;
    }
    const loan=await add("loan","Кредит для восстановления",{type:"dated_loan",balance_on:day(0),loan_origin:"statement",
        terms:{principal:money("60000"),annual_percent:"0",issued_on:day(0),first_payment:day(29),
            months:12,kind:"annuity",day_count:"actual_365_fixed"}});
    const deposit=await add("deposit","Вклад для восстановления",{type:"deposit",terms:{
        principal:money("5000"),annual_percent:"0",start:day(0),maturity:day(60),payment:"at_maturity",
    }});
    const {data}=await call(strategies,200,{cookie,body:{loan,deposit,account,horizon:day(1),
        allocation:"1000",reserve:"0",save_id:strategyId,save_label:"Кредит и вклад"}});
    assert.equal(data.saved_id,strategyId);
    const secondLoan=await add("loan","Второй кредит для восстановления",{type:"dated_loan",balance_on:day(0),loan_origin:"statement",
        terms:{principal:money("12000"),annual_percent:"0",issued_on:day(0),first_payment:day(29),
            months:12,kind:"annuity",day_count:"actual_365_fixed"}});
    const secondDeposit=await add("deposit","Второй вклад для восстановления",{type:"deposit",terms:{
        principal:money("100"),annual_percent:"0",start:day(0),maturity:day(90),payment:"at_maturity",
    }});
    const grouped=await call(strategies,200,{cookie,body:{loan,deposit,account,horizon:day(1),
        extra_loans:[secondLoan],extra_deposits:[secondDeposit],allocation:"1000",reserve:"0",
        save_id:groupId,save_label:"Несколько договоров"}});
    assert.equal(grouped.data.saved_id,groupId);
    assert.equal(grouped.data.variants.length,7);
    const secondary=(await call("/accounts",200,{cookie,body:{
        kind:"cash",label:"Дополнительный счёт восстановления",currency:"RUB"}})).data.id;
    await call("/plans",200,{cookie,body:{account_id:secondary,due_on:day(1),label:"Расход второго счёта",amount:"-150.00"}});
    const scoped=await call(strategies,200,{cookie,body:{loan,deposit,account,horizon:day(1),
        extra_accounts:[secondary],allocation:"1000",reserve:"0",save_id:scopeId,save_label:"Раздельные счета"}});
    assert.equal(scoped.data.calculation_version,"saved-strategy-v3");
    assert.equal(scoped.data.variants[0].account_forecasts[1].closing.RUB.amount,"-150.00");
    const transfer=await call(strategies,200,{cookie,body:{loan,deposit,account,horizon:day(1),
        extra_accounts:[secondary],allocation:"1000",reserve:"0",save_id:transferId,save_label:"Сценарный перевод",
        transfers:[{date:day(1),from_account:account,to_account:secondary,amount:"150.01"}]}});
    assert.equal(transfer.data.calculation_version,"saved-strategy-v4");
    assert.deepEqual(transfer.data.variants[0].forecast,scoped.data.variants[0].forecast);
    assert.equal(transfer.data.variants[0].account_forecasts[1].closing.RUB.amount,"0.01");
    await seedValuations(cookie,account);
    await call("/objects",200,{cookie,body:{id:dailySavings,kind:"savings",label:"Накопления для восстановления"}});
    const linked=(await call("/objects/"+dailySavings+"/daily-savings",200,{cookie,body:{
        revision:1,new_account:{currency:"RUB"},terms:{balance_on:"2024-01-30",annual_percent:"10",
            rate_changes:[{effective_on:"2024-02-01",annual_percent:"0"}],day_count:"actual_365_fixed",
            payment:"monthly_capitalization"},
    }})).data.account_id;
    const eq=(await call("/accounts",200,{cookie,body:{kind:"equity",label:"Исходные накопления",currency:"RUB"}})).data.id;
    const income=(await call("/accounts",200,{cookie,body:{kind:"income",label:"Проценты для восстановления",currency:"RUB"}})).data.id;
    const interestReceipt=randomUUID();
    await call("/operations",200,{cookie,body:{id:randomUUID(),happened_on:"2024-01-30",label:"Исходные накопления",
        entries:[{account_id:linked,amount:"36500.00"},{account_id:eq,amount:"-36500.00"}]}});
    await call("/operations",200,{cookie,body:{id:interestReceipt,happened_on:"2024-01-31",label:"Проценты по выписке",
        entries:[{account_id:linked,amount:"9.99"},{account_id:income,amount:"-9.99"}]}});
    await call("/objects/"+dailySavings+"/daily-savings/interest",200,{cookie,body:{
        operation_id:interestReceipt,account_id:linked,period_end:"2024-01-31"}});
    await call("/plans",200,{cookie,body:{account_id:linked,due_on:day(30),label:"Пополнение после восстановления",amount:"20.01"}});
    const scenario=await call(strategies,200,{cookie,body:{loan,deposit,account:linked,horizon:day(1),
        allocation:"1000",reserve:"0",include_savings_interest:true,save_id:savingsStrategyId,save_label:"Накопления в стратегии"}});
    assert.equal(scenario.data.calculation_version,"saved-strategy-v5");
    assert.equal(scenario.data.savings_sources[0].object_id,dailySavings);
    assert.equal(scenario.data.variants[0].cash.amount,"36509.99");
    assert.equal(Number(scenario.data.variants[0].savings[0].added_interest.amount),0);
    await call("/objects",200,{cookie,body:{id:openingCash,kind:"cash",label:"Начальный остаток восстановления"}});
    await call("/objects/"+openingCash+"/cash",200,{cookie,body:{
        action:"create",revision:1,currency:"EUR",opening_balance:{date,amount:"123.45"},
    }});
}

async function seedValuations(cookie,account){
    const send=async(path,body)=>(await call(path,200,{cookie,body})).data;
    await send("/objects",{id:property,kind:"property",label:"Недвижимость для восстановления"});
    await send("/objects/"+property+"/property-details",{revision:1,details:{property_type:"apartment",address:"Тестовый адрес восстановления",area_m2:"54.25",purchase_price:money("90.00")}});
    await send("/objects",{id:secured,kind:"mortgage",label:"Залог для восстановления",mortgage_purpose:"collateral"});
    await send("/objects/"+secured+"/mortgage-link",{revision:1,purpose:"collateral",property_id:property});
    await send("/objects/"+property+"/valuations",{valued_on:"2024-02-28",value:money("99.99")});
    await send("/objects/"+property+"/valuations",{valued_on:date,value:money("100.01")});
    await send("/portfolios",{id:portfolio,label:"Портфель для восстановления",input:{as_of:date,
        trades:[{date,account:"Брокер",instrument:"FIXTURE",kind:"buy",quantity:"2",price:money("8.00"),fee:money("1.01")},
            {date,account:"Брокер",instrument:"FIXTURE",kind:"income",quantity:"0",price:money("3.00"),fee:money("0.50")},
            {date,account:"Брокер",instrument:"FIXTURE",kind:"expense",quantity:"0",price:money("0.25"),fee:money("0.00")}],
        marks:[{date,instrument:"FIXTURE",price:money("12.01")}]}});
    await send("/objects",{id:portfolioObject,kind:"portfolio",label:"Сверенный портфель"});
    await send("/objects/"+portfolioObject+"/portfolio",{portfolio_id:portfolio});
    const add=async(kind,label)=>(await send("/accounts",{kind,label,currency:"RUB"})).id;
    const equity=await add("equity","Пополнение для сделки"), asset=await add("asset","Бумаги для сделки");
    await send("/operations",{id:randomUUID(),happened_on:date,label:"Пополнение для сделки",
        entries:[{account_id:account,amount:"17.01"},{account_id:equity,amount:"-17.01"}]});
    await send("/operations",{id:purchase,happened_on:date,label:"Покупка с комиссией",
        entries:[{account_id:account,amount:"-17.01"},{account_id:asset,amount:"17.01"}]});
    const ledger="/portfolios/"+portfolio+"/ledger";
    await send(ledger+"/0",{revision:1,operation_id:purchase,cash_account_id:account});
    const posted=await send(ledger+"/1/posting",{id:payout,revision:1,cash_account_id:account});
    await send(ledger+"/2/posting",{id:expense,revision:1,cash_account_id:account});
    await call(ledger+"/1/posting",204,{cookie,method:"DELETE",body:{revision:1,link_id:posted.link_id}});
}

async function verify(){
    const login=async name=>(await call("/login",200,{body:{login:name,password}})).cookie;
    const cookie=await login(owner);
    const imported=await login("restore-fixture-import");
    const batches=(await call("/import/batches",200,{cookie:imported})).data;
    assert.equal(batches.length,1);assert.equal(batches[0].count,1);
    const batch=(await call("/import/batches/"+batches[0].id,200,{cookie:imported})).data;
    assert.equal(batch.operations.length,1);assert.equal(batch.operations[0].label,"Доход");
    const importExport=(await call("/export",200,{cookie:imported})).data;
    assert.equal(importExport.import_batches[0].id,batch.id);
    assert.equal(importExport.import_batch_operations[0].operation_id,batch.operations[0].id);
    assert.ok(batch.reversed_at);
    assert.equal(importExport.import_batch_operations[0].reversal_operation_id,batch.operations[0].reversal_operation_id);
    assert.equal(importExport.operations.length,2);
    assert.equal(Number((await call("/accounts",200,{cookie:imported})).data.find(row=>row.kind==="cash").balance),0);
    const repeated=(await call("/import/batches/"+batch.id+"/reverse",200,{cookie:imported,body:{confirm:true}})).data;
    assert.equal(repeated.already_reversed,true);
    await call("/import/batches/"+batch.id,404,{cookie});
    const accounts=(await call("/accounts",200,{cookie})).data.filter(row=>row.kind==="cash");
    assert.equal(accounts.length,4);
    const primary=accounts.find(row=>row.label==="Счёт для восстановления");
    const secondary=accounts.find(row=>row.label==="Дополнительный счёт восстановления");
    assert.equal(primary.balance,"12345.42");
    assert.equal(Number(secondary.balance),0);
    const objectPath="/objects/"+object+"/movements";
    const record=(await call(objectPath+"?from="+date+"&through="+date,200,{cookie})).data.rows[0];
    assert.equal(record.label,label);
    assert.equal(record.amount,"12345.67");
    assert.equal(record.account_id,primary.id);
    const saved=(await call("/export",200,{cookie})).data;
    assert.deepEqual((await call("/export",200,{cookie})).data,saved);
    for(const [name,keys] of [["accounts",["id"]],["operations",["id"]],["objects",["id"]],
        ["object_strategies",["id"]],["ownership_sets",["object_id","revision"]],
        ["object_shares",["object_id","ownership_revision","person_id"]]]){
        const compare=(a,b)=>{for(const key of keys){if(a[key]===b[key])continue;return a[key]<b[key]?-1:1;}return 0;};
        assert.deepEqual(saved[name],[...saved[name]].sort(compare),name+" export primary-key order");
    }
    assert.equal(saved.operations.length,9);
    assert.ok(saved.objects.some(item=>item.id===object));
    assert.equal(saved.object_actuals[0].operation_id,record.id);
    const otherCookie=await login(other);
    assert.deepEqual((await call("/accounts",200,{cookie:otherCookie})).data,[]);
    await call(objectPath+"?from="+date+"&through="+date,404,{cookie:otherCookie});
    const strategyPath=strategies+"/saved/"+strategyId;
    const strategy=(await call(strategyPath,200,{cookie})).data;
    assert.equal(strategy.label,"Кредит и вклад");
    assert.equal(strategy.result.opening.amount,"12345.67");
    assert.equal(strategy.result.variants[0].cash.amount,"12345.67");
    assert.equal(strategy.result.variants[3].cash.amount,"11345.67");
    assert.equal(Number(strategy.result.variants[3].locked_deposit.amount),1000);
    const original=saved.object_strategies.find(row=>row.id===strategyId);
    assert.deepEqual(original.snapshot.object_revisions,{loan:2,deposit:2});
    await call(strategyPath,404,{cookie:otherCookie});
    const group=(await call(strategies+"/saved/"+groupId,200,{cookie})).data;
    assert.equal(group.label,"Несколько договоров");
    assert.equal(group.result.calculation_version,"saved-strategy-v2");
    assert.equal(group.result.variants.length,7);
    assert.equal(Number(group.result.variants[0].debt.amount),72000);
    assert.equal(group.result.variants[3].target.label,"Второй кредит для восстановления");
    assert.equal(Number(group.result.variants[3].debt.amount),71000);
    const groupRecord=saved.object_strategies.find(row=>row.id===groupId);
    assert.deepEqual(groupRecord.snapshot.object_revisions.extra_loans,[{id:group.selection.extra_loans[0],revision:2}]);
    assert.deepEqual(groupRecord.snapshot.object_revisions.extra_deposits,[{id:group.selection.extra_deposits[0],revision:2}]);
    await call(strategies+"/saved/"+groupId,404,{cookie:otherCookie});
    const scoped=(await call(strategies+"/saved/"+scopeId,200,{cookie})).data;
    assert.equal(scoped.result.calculation_version,"saved-strategy-v3");
    assert.deepEqual(scoped.selection.extra_accounts,[secondary.id]);
    assert.equal(scoped.result.variants[0].cash.amount,"12195.67");
    assert.equal(scoped.result.variants[0].account_forecasts[1].closing.RUB.amount,"-150.00");
    const recordScope=saved.object_strategies.find(row=>row.id===scopeId);
    assert.deepEqual(recordScope.snapshot.account_scope.loan_accounts,[0]);
    assert.equal(recordScope.snapshot.accounts[1].id,secondary.id);
    await call(strategies+"/saved/"+scopeId,404,{cookie:otherCookie});
    const transferred=(await call(strategies+"/saved/"+transferId,200,{cookie})).data;
    assert.equal(transferred.result.calculation_version,"saved-strategy-v4");
    assert.deepEqual(transferred.result.variants[0].forecast,scoped.result.variants[0].forecast);
    assert.equal(transferred.result.variants[0].account_forecasts[1].closing.RUB.amount,"0.01");
    assert.equal(transferred.selection.transfers[0].to_account,secondary.id);
    const transferRecord=saved.object_strategies.find(row=>row.id===transferId);
    assert.equal(transferRecord.snapshot.account_scope.transfers[0].amount.amount,"150.01");
    await call(strategies+"/saved/"+transferId,404,{cookie:otherCookie});
    const ledgerPath="/portfolios/"+portfolio+"/ledger";
    const portfolioLedger=(await call(ledgerPath,200,{cookie})).data;
    const [reconciled,posted]=portfolioLedger.trades;
    assert.equal(reconciled.cash_change.amount,"-17.01");
    assert.equal(reconciled.linked.operation_id,purchase);
    assert.ok(saved.portfolio_ledger_links.some(link=>link.link_id===reconciled.linked.link_id));
    assert.equal(posted.cash_change.amount,"-0.25");
    assert.equal(posted.linked.generated,true);
    assert.equal(posted.linked.operation_id,expense);
    assert.equal(portfolioLedger.cash_bindings[0].cash_account_id,primary.id);
    const reversed=saved.portfolio_trade_postings.find(row=>row.operation_id===payout);
    assert.equal(reversed.accounting.cash.amount,"2.50");
    const payoutCash=saved.entries.filter(row=>row.account_id===primary.id
        &&[payout,reversed.reversal_operation_id].includes(row.operation_id));
    assert.deepEqual(payoutCash.map(row=>row.amount).sort(),["-2.50","2.50"]);
    const report=async on=>(await call("/summary?date="+on,200,{cookie})).data;
    const value=(summary,id)=>summary.details.find(item=>item.id===id).value.amount;
    assert.equal(value(await report("2024-02-28"),property),"99.99");
    const current=await report(date);
    assert.equal(value(current,property),"100.01");
    assert.equal(current.details.filter(row=>row.id===property).length,1);
    const restoredProperty=(await call("/objects/"+property,200,{cookie})).data;
    const restoredSecured=(await call("/objects/"+secured,200,{cookie})).data;
    assert.equal(restoredProperty.property_details.area_m2,"54.25");
    assert.equal(restoredProperty.property_details.address,"Тестовый адрес восстановления");
    assert.equal(restoredProperty.linked_mortgages[0].id,secured);
    assert.equal(restoredSecured.mortgage_purpose,"collateral");
    assert.equal(restoredSecured.linked_property.id,property);
    assert.equal(saved.objects.find(row=>row.id===secured).property_object_id,property);
    assert.equal(value(current,portfolioObject),"24.02");
    await call(ledgerPath,404,{cookie:otherCookie});
    const dailyPath="/objects/"+dailySavings+"/daily-savings";
    const daily=(await call(dailyPath,200,{cookie})).data;
    assert.equal(daily.balance.amount,"36509.99");
    assert.equal(daily.past_expected[0].interest.amount,"10.00");
    assert.equal(daily.reconciliation[0].paid.amount,"9.99");
    assert.equal(daily.reconciliation[0].difference.amount,"-0.01");
    assert.equal(daily.reconciliation[0].status,"under");
    assert.ok(saved.savings_interest_links.some(row=>row.object_id===dailySavings&&row.period_end==="2024-01-31"));
    assert.equal(Number(daily.pending_interest.amount),0);
    assert.equal(daily.forecast.balance.amount,"36530.00");
    assert.equal(daily.forecast.calculation_version,"daily-savings-plans-v1");
    assert.ok(saved.cash_objects.some(row=>row.object_id===dailySavings&&row.account_id===daily.account.id));
    const savingsReport=await report(daily.as_of);
    assert.equal(savingsReport.details.filter(row=>row.id===dailySavings).length,1);
    assert.equal(value(savingsReport,dailySavings),"36509.99");
    const interestScenario=(await call(strategies+"/saved/"+savingsStrategyId,200,{cookie})).data;
    assert.equal(interestScenario.result.calculation_version,"saved-strategy-v5");
    assert.equal(interestScenario.selection.include_savings_interest,true);
    assert.equal(interestScenario.result.savings_sources[0].object_id,dailySavings);
    assert.equal(interestScenario.result.variants[0].cash.amount,"36509.99");
    const interestRecord=saved.object_strategies.find(row=>row.id===savingsStrategyId);
    assert.equal(interestRecord.snapshot.account_scope.savings[0].history.balance_on,"2024-01-30");
    assert.equal(interestRecord.snapshot.savings_sources[0].account_id,daily.account.id);
    await call(strategies+"/saved/"+savingsStrategyId,404,{cookie:otherCookie});
    await call(dailyPath,404,{cookie:otherCookie});
    const openingPath="/objects/"+openingCash+"/cash";
    const opening=(await call(openingPath,200,{cookie})).data;
    assert.equal(opening.account.balance,"123.45");
    assert.equal(opening.history.length,1);
    assert.equal(opening.history[0].happened_on,date);
    assert.equal(opening.history[0].label,"Начальный остаток");
    assert.ok(saved.accounts.some(a=>a.kind==="equity"&&a.system_key==="cash:opening"&&a.currency==="EUR"));
    assert.deepEqual(saved.entries.filter(e=>e.operation_id===opening.history[0].id).map(e=>e.amount).sort(),["-123.45","123.45"]);
    await call(openingPath,404,{cookie:otherCookie});
}

const action=process.argv[2];
assert.ok(action==="seed"||action==="verify");
await (action==="seed"?seed():verify());
console.log(action==="seed"?"Synthetic cabinet prepared for backup."
    :"Restored PostgreSQL: login, exact balances, valuations, portfolio reconciliation, strategy, export and isolation passed.");
