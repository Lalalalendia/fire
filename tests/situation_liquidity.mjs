import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    if(status===200)assert.equal(res.headers.get("cache-control"),"no-store");
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"liquidity-"+randomUUID().slice(0,12),password:"situation liquidity password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const get=async path=>(await call(path,200,{cookie})).data;
const post=async(path,body)=>(await call(path,200,{cookie,body})).data;
const me=(await get("/people"))[0].id;
const a=(await post("/people",{label:"Участник А"})).id,b=(await post("/people",{label:"Участник Б"})).id;
const object=async(kind,label)=>{
    const id=randomUUID();await post("/objects",{id,kind,label});return id;
};

const today=new Date().toISOString().slice(0,10);
const date=delta=>{
    const d=new Date(today+"T00:00:00Z");
    d.setUTCDate(d.getUTCDate()+delta);
    return d.toISOString().slice(0,10);
};
const money=(amount,currency="RUB")=>({amount:String(amount),currency});
const account=async(label,kind="cash",currency="RUB",person_id=me)=>
    (await post("/accounts",{kind,label,currency,person_id})).id;
const card=async(label,amount,currency="RUB",person_id=me)=>{
    const id=await object("cash",label);
    const result=await post("/objects/"+id+"/cash",{revision:1,action:"create",currency,person_id,
        opening_balance:{date:date(-5),amount:String(amount)}});
    return {id,account:result.account_id,revision:result.revision};
};
const x=await card("Первый счёт",1000),y=await card("Второй счёт",5000);
const usd=await card("Доллары",100,"USD"),shared=await card("Общие деньги",50000);
const personal=await card("Счёт участника",4000,"RUB",a);
await post("/objects/"+shared.id+"/ownership",{revision:shared.revision,effective_on:today,
    contract_person_id:me,flow_person_id:me,shares:[{person_id:me,share_bps:5000},{person_id:a,share_bps:5000}]});
const outside=await account("Счёт вне ситуации");
const equity=await account("Капитал","equity"),expense=await account("Расходы","expense");
const operation=async(label,day,entries)=>{
    const id=randomUUID();
    await post("/operations",{id,happened_on:day,label,
        entries:entries.map(([account_id,amount])=>({account_id,amount:String(amount)}))});
    return id;
};
await operation("Внутренний перевод",date(-2),[[x.account,-300],[y.account,300]]);
const paid=await operation("Частичная оплата",date(-1),[[x.account,-100],[expense,100]]);
await operation("Получено",date(-1),[[x.account,50],[equity,-50]]);
await operation("Не относится к ситуации",date(-1),[[outside,999999],[equity,-999999]]);
const plan=async(account_id,due_on,amount,label)=>
    (await post("/plans",{account_id,due_on,amount:String(amount),label})).ids[0];
const overdue=await plan(x.account,date(-1),-1000,"Просроченный платёж");
await post("/plans/"+overdue+"/match",{operation_id:paid,amount:"100"});
await plan(x.account,date(-1),8000,"Просроченное поступление");
await plan(x.account,date(1),-300,"Обязательство");
await plan(x.account,date(1),2000,"Ожидаемое поступление");
await plan(y.account,date(2),-6600,"Другой обязательный платёж");
await plan(usd.account,date(1),-110,"Долларовый платёж");
await plan(shared.account,date(1),-100,"Не наш единоличный счёт");
await plan(personal.account,date(1),-100,"Платёж участника");
await plan(outside,date(1),500000,"Постороннее поступление");
await plan(x.account,date(10),-100000,"За горизонтом");
const finished=await plan(x.account,date(-1),-100,"Неисполненный остаток ноль");
// The actual payment is already fully allocated; use a different posted fact.
const done=await operation("Исполненный план",date(-1),[[y.account,-100],[expense,100]]);
const donePlan=await plan(y.account,date(-1),-100,"Исполнено");
await post("/plans/"+donePlan+"/match",{operation_id:done,amount:"100"});
// Restore the second account to 5,300 without changing matched plan semantics.
await operation("Возврат расхода",date(-1),[[y.account,100],[expense,-100]]);
// The unrelated unfinished x plan must not influence the scenario.
const zeroFact=await operation("Отдельное исполнение",date(-1),[[x.account,-100],[expense,100]]);
await post("/plans/"+finished+"/match",{operation_id:zeroFact,amount:"100"});
await operation("Компенсация",date(-1),[[x.account,100],[expense,-100]]);
const extraExpense=await object("expense","Расход с внешнего счёта");
await post("/objects/"+extraExpense+"/movements",{id:randomUUID(),account_id:outside,
    date:date(1),label:"За границей контура",amount:"-25",kind:"planned",occurrences:1});
const bank=await object("loan","Кредит банка"),dist=randomUUID();
await post("/distributed-loans",{id:dist,bank_object_id:bank,label:"Распределённый кредит",terms:{
    owner:{owner_id:me,loan:{principal:money(200000),
        shares:[{participant_id:a,principal:money(200000)}],
        annual_percent:"0",balance_on:date(-5),as_of:today,day_count:"actual_365_fixed",payments:[]},
        advances:[],reimbursements:[]},movements:[{
            id:"held-200",participant_id:a,date:today,amount:money(200),kind:"receipt"
        }]
}});
await post("/distributed-loans/"+dist+"/contribution-plan",{financial_revision:1,plan_revision:0,
    plan:{starts_on:date(-5),entries:[{participant_id:a,due_on:date(1),amount:money(50000)}]}});
const future=await object("property","Будущий объект");
const id=randomUUID(),url="/situations/"+id,liquidity=url+"/liquidity";
const member=(kind,id,valid_from=date(-5),valid_until=null)=>({kind,id,valid_from,valid_until});
const definition={label:"Денежный контур",starts_on:date(-5),members:[
    ...[x.id,y.id,usd.id,shared.id,personal.id].map(id=>member("object",id,today)),
    member("object",extraExpense),member("object",bank),member("distributed_loan",dist),
    member("person",a),member("object",future,date(1))
]};
await post("/situations",{id,definition});
const query=(extra={})=>new URLSearchParams({revision:"1",as_of:today,from:date(-5),through:date(2),...extra});
const report=async(extra={})=>get(liquidity+"?"+query(extra));
await call(liquidity+"?"+query(),401);
await call(liquidity+"?"+query(),404,{cookie:other});
for(const invalid of [{as_of:date(1)},{from:date(1)},{from:date(-6)},{through:date(-1)},{through:date(367)}])
    await call(liquidity+"?"+query(invalid),422,{cookie});
await call(liquidity+"?"+query({revision:"99"}),404,{cookie});
await call(liquidity+"?"+query({person_id:randomUUID()}),404,{cookie});
const before=await get("/export");
const result=await report();
assert.equal(result.basis,"fixed_owned_cash_accounts");
assert.equal(result.complete,false);
const currency=(data,c)=>data.projection.currencies.find(row=>row.expected.opening.currency===c);
const amount=(position,k)=>Number(position[k].amount);
const rub=currency(result,"RUB"),dollar=currency(result,"USD");
assert.equal(amount(rub.expected,"opening"),5950);
assert.equal(amount(rub.expected,"closing"),150);
assert.equal(amount(rub.expected,"minimum"),150);
assert.equal(amount(rub.expected,"reserve"),200);
assert.equal(rub.expected.first_shortfall,null);
assert.equal(rub.expected.first_below_reserve,date(2));
assert.equal(amount(rub.without_inflows,"closing"),-1850);
assert.equal(rub.without_inflows.first_shortfall,date(2));
assert.equal(amount(dollar.expected,"opening"),100);
assert.equal(amount(dollar.expected,"closing"),-10);
assert.equal(dollar.expected.first_shortfall,date(1));
const xResult=result.projection.accounts.find(row=>row.id===x.account).result;
const yResult=result.projection.accounts.find(row=>row.id===y.account).result;
assert.equal(amount(xResult.expected,"opening"),650);
assert.equal(amount(xResult.expected,"minimum"),-550);
assert.equal(amount(xResult.expected,"closing"),1450);
assert.equal(xResult.expected.first_shortfall,today);
assert.equal(amount(yResult.expected,"closing"),-1300);
assert.equal(yResult.expected.first_shortfall,date(2));
assert.equal(result.projection.accounts.length,3);
assert.deepEqual(new Set(result.excluded_accounts.map(row=>row.id)),new Set([shared.account,personal.account]));
assert.equal(result.diagnostics.uncovered_plans,1);
assert.equal(result.diagnostics.distributed_loans,1);
assert.equal(result.diagnostics.membership_changes,1);
assert.ok(result.warnings.includes("held_funds_conservative_reserve"));
assert.equal(Number(result.plans.find(row=>row.id===overdue).remaining),900);
assert.equal(result.plans.length,6);
assert.ok(!result.plans.some(row=>[finished,donePlan].includes(row.id)));
const transfer=result.actual.find(row=>row.date===date(-2)&&row.currency==="RUB");
assert.equal(Number(transfer.gross_in),300);
assert.equal(Number(transfer.gross_out),300);
assert.equal(Number(transfer.offset),300);
assert.equal(Number(transfer.net),0);
assert.equal(result.actual.filter(row=>row.currency==="RUB").reduce((sum,row)=>sum+Number(row.net),0),5950);
const byDay=result.projection.days.find(row=>row.date===date(1)&&row.currency==="RUB");
assert.equal(Number(byDay.expected_inflows.amount),2000);
assert.equal(Number(byDay.outflows.amount),300);
assert.equal(Number(byDay.expected_closing.amount),6750);
assert.equal(Number(byDay.without_inflows_closing.amount),4750);
const participant=await report({person_id:a});
assert.equal(participant.projection.accounts.length,1);
assert.equal(participant.projection.accounts[0].id,personal.account);
assert.equal(amount(currency(participant,"RUB").expected,"closing"),3900);
assert.equal(amount(currency(participant,"RUB").expected,"reserve"),0);
assert.deepEqual(await get("/export"),before,"Liquidity must not write any records");

const scenarioUrl=url+"/scenario-preview";
const baseRequest={revision:1,as_of:today,through:date(2),changes:[]};
await call(scenarioUrl,401,{body:baseRequest});
await call(scenarioUrl,404,{cookie:other,body:baseRequest});
const baseScenario=await post(scenarioUrl,baseRequest);
const token=baseScenario.scenario.baseline_token;
assert.match(token,/^[a-f0-9]{64}$/);
assert.deepEqual(baseScenario.projection,result.projection);
assert.deepEqual(baseScenario.scenario.alternative,result.projection);
assert.equal(baseScenario.scenario.saved,false);
assert.equal(baseScenario.scenario.contract_effects,false);
const req={...baseRequest,baseline_token:token};
const compare=changes=>post(scenarioUrl,{...req,changes});
const inflow=result.plans.find(row=>row.label==="Ожидаемое поступление").id;
const transferChange={kind:"transfer",id:randomUUID(),from_account_id:y.account,to_account_id:x.account,
    date:today,amount:money(1600),label:"Пополнение первого счёта"};
const transferOnly=await compare([transferChange]);
assert.deepEqual(transferOnly.scenario.alternative.currencies,result.projection.currencies,"Internal transfer cannot create pooled cash");
assert.deepEqual(transferOnly.scenario.alternative.days,result.projection.days);
const accountResult=(projection,id)=>projection.accounts.find(row=>row.id===id).result;
assert.equal(amount(accountResult(transferOnly.scenario.alternative,x.account).expected,"closing"),3050);
assert.equal(amount(accountResult(transferOnly.scenario.alternative,x.account).without_inflows,"closing"),1050);
assert.equal(amount(accountResult(transferOnly.scenario.alternative,y.account).without_inflows,"closing"),-2900);
const changes=[
    {kind:"replace_plan",plan_id:overdue,due_on:date(1),remaining:money(900)},
    {kind:"omit_plan",plan_id:inflow},
    {kind:"add_flow",id:randomUUID(),account_id:y.account,date:date(1),direction:"in",amount:money(3000),label:"Другой источник поступления"},
    {kind:"add_flow",id:randomUUID(),account_id:x.account,date:date(2),direction:"out",amount:money(100),label:"Дополнительный расход"},
    transferChange
];
const alternative=await compare(changes);
assert.deepEqual(alternative.projection,result.projection);
assert.equal(alternative.scenario.baseline_token,token);
assert.equal(alternative.scenario.changes.length,5);
const variant=alternative.scenario.alternative;
const vRub=variant.currencies.find(row=>row.expected.opening.currency==="RUB");
assert.equal(amount(vRub.expected,"closing"),1050);
assert.equal(amount(vRub.expected,"minimum"),1050);
assert.equal(amount(vRub.expected,"reserve"),200);
assert.equal(vRub.expected.first_shortfall,null);
assert.equal(vRub.expected.first_below_reserve,null);
assert.equal(amount(vRub.without_inflows,"closing"),-1950);
assert.equal(vRub.without_inflows.first_shortfall,date(2));
assert.deepEqual(variant.currencies.find(row=>row.expected.opening.currency==="USD"),dollar);
const xVariant=accountResult(variant,x.account),yVariant=accountResult(variant,y.account);
assert.equal(amount(xVariant.expected,"closing"),950);
assert.equal(amount(yVariant.expected,"closing"),100);
assert.equal(xVariant.expected.first_shortfall,null);
assert.equal(yVariant.expected.first_shortfall,null);
assert.equal(yVariant.without_inflows.first_shortfall,date(2));
assert.equal(amount(xVariant.without_inflows,"closing"),950);
assert.equal(amount(yVariant.without_inflows,"closing"),-2900);
assert.equal(Number(alternative.scenario.alternative_plans.find(row=>row.id===overdue).remaining),900);
assert.ok(!alternative.scenario.alternative_plans.some(row=>row.id===inflow));
assert.equal(alternative.scenario.transfers.length,1);
await call(scenarioUrl,409,{cookie,body:{...baseRequest,changes}});
await call(scenarioUrl,409,{cookie,body:{...req,baseline_token:"0".repeat(64),changes}});
for(const bad of [
    [{...changes[0],remaining:money("1.001")}],
    [{...changes[0],remaining:money(0)}],
    [{...changes[0],due_on:date(-1)}],
    [{...changes[0],due_on:date(3)}],
    [{...changes[0],plan_id:finished}],
    [changes[0],{kind:"omit_plan",plan_id:overdue}],
    [{...changes[2],account_id:shared.account}],
    [{...changes[2],account_id:outside}],
    [{...changes[2],account_id:personal.account}],
    [{...changes[2],amount:money(1,"USD")}],
    [{...changes[2],amount:money(-1)}],
    [{...changes[2],label:""}],
    [{...transferChange,to_account_id:y.account}],
    [{...transferChange,to_account_id:usd.account}],
    [changes[2],{...changes[3],id:changes[2].id}],
    Array.from({length:101},()=>({...changes[2],id:randomUUID()}))
])await call(scenarioUrl,422,{cookie,body:{...req,changes:bad}});
assert.deepEqual(await get("/export"),before,"Scenario preview must never mutate factual records");

const productRequest={revision:1,as_of:today,through:date(10),changes:[]};
const productBase=await post(scenarioUrl,productRequest);
const productReq={...productRequest,baseline_token:productBase.scenario.baseline_token};
const loanProduct={kind:"new_loan",id:randomUUID(),account_id:y.account,label:"Кредит с досрочным взносом",terms:{
    principal:money(36500),annual_percent:"10",issued_on:today,first_payment:date(30),months:12,
    kind:"equal_principal",day_count:"actual_365_fixed",rate_changes:[{effective_on:date(6),annual_percent:"20"}],
    prepayments:[{date:date(5),amount:money(1000),mode:"reduce_payment"}]}};
const regularLoan={kind:"new_loan",id:randomUUID(),account_id:y.account,label:"Кредит с равными долями",
    terms:{principal:money(1200),annual_percent:"0",issued_on:today,first_payment:date(1),months:3,
        kind:"equal_principal",day_count:"actual_365_fixed"}};
const heldAsset={kind:"asset_purchase",id:randomUUID(),account_id:y.account,label:"Оставшийся актив",
    purchase_on:date(1),cost:money(10000),horizon_value:money(11000)};
const soldAsset={kind:"asset_purchase",id:randomUUID(),account_id:y.account,label:"Проданный актив",
    purchase_on:date(2),cost:money(5000),sale:{date:date(8),proceeds:money(5500)}};
const products=[loanProduct,regularLoan,heldAsset,soldAsset];
const productResult=await post(scenarioUrl,{...productReq,products});
assert.deepEqual(productResult.projection,productBase.projection);
assert.equal(productResult.scenario.scope,"cash_and_new_products");
assert.equal(productResult.scenario.capital_basis,"incremental_new_products_only");
assert.equal(productResult.scenario.saved,false);
assert.equal(productResult.scenario.contract_effects,false);
const effects=productResult.scenario.products;
assert.equal(effects.length,4);
// 36,500 * 10% * 5/365 = 50 interest, 950 principal repaid.
// Remaining 35,550 * 20% * 5/365 = 97.40 accrued, rounded to kopecks.
const centsOf=value=>Math.round(Number(value.amount)*100);
const firstLoan=effects.find(row=>row.id===loanProduct.id);
assert.equal(centsOf(firstLoan.cash_effect),3550000);
assert.equal(centsOf(firstLoan.principal_at_horizon),3555000);
assert.equal(centsOf(firstLoan.accrued_interest_at_horizon),9740);
assert.equal(centsOf(firstLoan.details.interest_paid),5000);
assert.equal(centsOf(firstLoan.capital_effect),-14740);
const monthly=effects.find(row=>row.id===regularLoan.id);
assert.equal(centsOf(monthly.cash_effect),80000);
assert.equal(centsOf(monthly.principal_at_horizon),80000);
assert.equal(centsOf(monthly.capital_effect),0);
const held=effects.find(row=>row.id===heldAsset.id),sold=effects.find(row=>row.id===soldAsset.id);
assert.equal(centsOf(held.assets_at_horizon),1100000);
assert.equal(centsOf(held.capital_effect),100000);
assert.equal(centsOf(sold.assets_at_horizon),0);
assert.equal(centsOf(sold.capital_effect),50000);
const effect=productResult.scenario.capital_effects[0];
assert.equal(effect.currency,"RUB");
assert.equal(centsOf(effect.cash_effect),2680000);
assert.equal(centsOf(effect.assets_at_horizon),1100000);
assert.equal(centsOf(effect.principal_at_horizon),3635000);
assert.equal(centsOf(effect.accrued_interest_at_horizon),9740);
assert.equal(centsOf(effect.capital_effect),135260);
const generated=effects.flatMap(row=>row.generated_plan_ids);
assert.equal(generated.length,7);
assert.equal(new Set(generated).size,7);
const generatedPlans=productResult.scenario.alternative_plans.filter(row=>generated.includes(row.id));
assert.equal(generatedPlans.length,7);
assert.equal(generatedPlans.reduce((sum,row)=>sum+Math.round(Number(row.amount)*100),0),2680000);
const actualVariant=productResult.scenario.alternative;
assert.equal(centsOf(currency({projection:actualVariant},"RUB").expected.closing)-
    centsOf(currency(productBase,"RUB").expected.closing),2680000);
assert.deepEqual(currency({projection:actualVariant},"USD"),currency(productBase,"USD"));
assert.deepEqual((await post(scenarioUrl,{...productReq,products})).scenario,productResult.scenario,"deterministic product expansion");
await call(scenarioUrl,409,{cookie,body:{...productRequest,products}});
for(const bad of [
    [{...loanProduct,account_id:shared.account}],
    [{...loanProduct,terms:{...loanProduct.terms,principal:money(36500,"USD")}}],
    [{...loanProduct,terms:{...loanProduct.terms,annual_percent:"201"}}],
    [{...loanProduct,terms:{...loanProduct.terms,first_payment:today}}],
    [{...loanProduct,terms:{...loanProduct.terms,months:0}}],
    [{...loanProduct,terms:{...loanProduct.terms,issued_on:date(-1)}}],
    [{...loanProduct,terms:{...loanProduct.terms,prepayments:[{date:date(5),amount:money(40000),mode:"reduce_term"}]}}],
    [{...heldAsset,horizon_value:null}],
    [{...heldAsset,sale:soldAsset.sale}],
    [{...soldAsset,sale:{date:today,proceeds:money(5500)}}],
    [{...heldAsset,horizon_value:money(-1)}],
    [{...heldAsset,horizon_value:money(0,"USD")}],
    [heldAsset,heldAsset],
    [{...heldAsset,id:overdue}],
    Array.from({length:21},()=>({...heldAsset,id:randomUUID()}))
])await call(scenarioUrl,422,{cookie,body:{...productReq,products:bad}});
assert.deepEqual(await get("/export"),before,"Product simulations must not write new credits, assets or cash");
console.log("Situation product scenarios: dated interest, repayment, generated cash, assets, incremental capital, identity and isolation PASS");

const savedUrl=url+"/scenarios",scenarioId=randomUUID(),otherScenarioId=randomUUID();
assert.deepEqual((await get(savedUrl)).scenarios,[]);
const saveRequest={id:scenarioId,scenario_revision:0,label:"Кредит и покупка актива",
    request:{...productReq,products}};
await call(savedUrl,401,{body:saveRequest});
await call(savedUrl,404,{cookie:other,body:saveRequest});
await call(savedUrl,404,{cookie:other});
await call(savedUrl,409,{cookie,body:{...saveRequest,request:productRequest}});
await call(savedUrl,422,{cookie,body:{...saveRequest,label:" "}});
await call(savedUrl,422,{cookie,body:{...saveRequest,id:"00000000-0000-0000-0000-000000000000"}});
await call(savedUrl,422,{cookie,body:{...saveRequest,scenario_revision:-1}});
await call(savedUrl,422,{cookie,body:{...saveRequest,result:{fake:"client result"}}});
const saved=await post(savedUrl,saveRequest);
assert.equal(saved.saved,true);
assert.equal(saved.revision,1);
assert.equal(saved.situation_revision,1);
assert.equal(saved.label,"Кредит и покупка актива");
assert.deepEqual(saved.result,productResult,"Server persists its own recomputed result");
assert.deepEqual(saved.assumptions.products.map(row=>row.id),products.map(row=>row.id));
const savedPath=savedUrl+"/"+scenarioId;
await call(savedPath,404,{cookie:other});
await call(savedPath+"/revisions",404,{cookie:other});
await call(savedPath+"?revision=99",404,{cookie});
await call(savedUrl+"/"+randomUUID(),404,{cookie});
await call(savedUrl,409,{cookie,body:saveRequest});
const firstVersion=await get(savedPath+"?revision=1");
assert.deepEqual(firstVersion.result,productResult);
assert.equal(firstVersion.current_situation_revision,1);
assert.equal(firstVersion.latest_scenario_revision,1);
const alternativeProducts=products.map(row=>row.id===heldAsset.id?{...row,horizon_value:money(12000)}:row);
const secondRequest={...saveRequest,scenario_revision:1,label:"Вариант с ростом стоимости",
    request:{...productReq,products:alternativeProducts}};
const second=await post(savedUrl,secondRequest);
assert.equal(second.revision,2);
assert.equal(centsOf(second.result.scenario.capital_effects[0].capital_effect),235260);
assert.deepEqual((await get(savedPath+"?revision=1")).result,firstVersion.result);
assert.deepEqual((await get(savedPath)).result,second.result);
const thirdRequest={...secondRequest,scenario_revision:2,label:"Третья версия"};
const concurrent=await Promise.all([thirdRequest,{...thirdRequest,label:"Конкурирующая версия"}].map(body=>
    fetch(root+savedUrl,{method:"POST",headers:{Cookie:cookie,Origin:origin,"Content-Type":"application/json"},
        body:JSON.stringify(body)})));
assert.deepEqual(concurrent.map(response=>response.status).sort((a,b)=>a-b),[200,409]);
const third=await get(savedPath);
assert.equal(third.revision,3);
assert.deepEqual(third.result,second.result);
assert.deepEqual((await get(savedPath+"/revisions")).revisions.map(row=>row.revision),[3,2,1]);
const independent=await post(savedUrl,{id:otherScenarioId,scenario_revision:0,label:"Без новых продуктов",
    request:req});
assert.equal(independent.revision,1);
assert.deepEqual(independent.result.projection,independent.result.scenario.alternative);
const savedList=await get(savedUrl);
assert.equal(savedList.scenarios.length,2);
assert.deepEqual(new Set(savedList.scenarios.map(row=>row.id)),new Set([scenarioId,otherScenarioId]));
assert.equal(savedList.scenarios.find(row=>row.id===scenarioId).revision,3);
const afterSaved=await get("/export");
assert.equal(afterSaved.financial_situation_scenarios.length,4);
assert.deepEqual((await call("/export",200,{cookie:other})).data.financial_situation_scenarios,[]);
const {financial_situation_scenarios:ignoreSaved,...financialFacts}=afterSaved;
const {financial_situation_scenarios:ignoreBefore,...originalFacts}=before;
assert.deepEqual(financialFacts,originalFacts,"Saving variants cannot change factual records");



await post(url,{revision:1,definition:{...definition,members:definition.members.filter(row=>row.id!==x.id)}});
await call(scenarioUrl,409,{cookie,body:{...req,changes}});
const old=await report();
assert.equal(old.current_revision,2);
assert.equal(amount(currency(old,"RUB").expected,"opening"),5950);
const revised=await report({revision:"2"});
assert.equal(amount(currency(revised,"RUB").expected,"opening"),5300);
await call(savedUrl,409,{cookie,body:{...secondRequest,scenario_revision:3}});
const historical=await get(savedPath+"?revision=1");
assert.equal(historical.current_situation_revision,2);
assert.equal(historical.latest_scenario_revision,3);
assert.deepEqual(historical.result,firstVersion.result);
assert.deepEqual(historical.assumptions,firstVersion.assumptions);
assert.deepEqual((await get(savedPath)).result,second.result);
console.log("Saved scenarios: server recomputation, immutable versions, concurrent edit conflict, stale baseline, profile isolation, export and no financial writes PASS");
console.log("Situation liquidity: exact cash boundary, partial plans, overdue policy, account/currency shortfalls, reserve, no implicit receipts, historical composition and isolation PASS");
