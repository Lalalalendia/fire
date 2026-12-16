import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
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
const login="funding-"+randomUUID().slice(0,12),password="funding group synthetic password";
const register=login=>call("/register",201,{body:{login,password}});
const cookie=(await register(login)).cookie,other=(await register(login+"-other")).cookie;
const get=async path=>(await call(path,200,{cookie})).data;
const post=async(path,body)=>(await call(path,200,{cookie,body})).data;
const today=new Date().toISOString().slice(0,10);
const date=delta=>{
    const d=new Date(today+"T00:00:00Z");
    d.setUTCDate(d.getUTCDate()+delta);
    return d.toISOString().slice(0,10);
};
const money=(amount,currency="RUB")=>({amount:String(amount),currency});
const cents=value=>Math.round(Number(value.amount)*100);
const eq=(value,expected)=>assert.equal(cents(value),expected);
const object=async(kind,label)=>{
    const id=randomUUID();await post("/objects",{id,kind,label});return id;
};
const loan=async(kind,label,principal,issued_on,first_payment,months,origin="original",currency="RUB")=>{
    const id=await object(kind,label);
    const terms={principal:money(principal,currency),annual_percent:"0",issued_on,first_payment,months,
        kind:"equal_principal",day_count:"actual_365_fixed",as_of:today};
    await post("/objects/"+id,{revision:1,label,archived:false,settings:{type:"dated_loan",
        loan_origin:origin,balance_on:issued_on,terms}});
    await post("/objects/"+id+"/valuations",{valued_on:today,value:money(principal,currency)});
    return id;
};
const first=await loan("loan","Первый кредит",1200,date(-10),date(5),2);
const second=await loan("mortgage","Вторая ипотека",2400,date(-3),date(12),4);
const statement=await loan("loan","Кредит без истории выдачи",500,date(-3),date(10),1,"statement","USD");
const property=await object("property","Квартира");
await post("/objects/"+property+"/valuations",{valued_on:today,value:money(4000)});
const outside=await object("loan","Вне состава");
const card=await object("credit_card","Кредитная карта CFIN"),installment=await object("installment","Рассрочка CFIN");
await post("/objects/"+card+"/valuations",{valued_on:today,value:money(250)});
await post("/objects/"+installment+"/valuations",{valued_on:today,value:money(100)});
const cashA=await object("cash","Исходный счёт CFIN"),cashB=await object("cash","Счёт рефинансирования CFIN");
const accountA=(await post("/objects/"+cashA+"/cash",{revision:1,action:"create",currency:"RUB",
    opening_balance:{date:date(-15),amount:"2000"}})).account_id;
const accountB=(await post("/objects/"+cashB+"/cash",{revision:1,action:"create",currency:"RUB",
    opening_balance:{date:date(-15),amount:"1000"}})).account_id;
for(const id of [first,second]){
    const current=(await get("/objects/"+id)).revision;
    await post("/objects/"+id+"/schedule",{revision:current,account_id:accountA,starts_on:today});
}
const sit=randomUUID(),url="/situations/"+sit,endpoint=url+"/funding-groups";
const definition={label:"Составная покупка",starts_on:date(-15),
    members:[first,second,statement,property,cashA,cashB,card,installment].map(id=>({kind:"object",id,valid_from:date(-15),valid_until:null}))};
await post("/situations",{id:sit,definition});
assert.deepEqual((await get(endpoint)).groups,[]);
const contract=id=>({object_id:id,role:"contract",fees:[],fees_complete:true});
const memberA={...contract(first),fees:[{date:date(-10),amount:money(50)}]};
const memberB=contract(second),asset={object_id:property,role:"asset"};
const groupId=randomUUID(),path=endpoint+"/"+groupId;
const save={id:groupId,group_revision:0,situation_revision:1,label:"Финансирование квартиры",description:"Два отдельных договора",
    members:[memberA,memberB,asset]};
const beforeGroup=await get("/export");
for(const invalid of [{...save,members:[memberA,memberA]},{...save,members:[contract(outside)]},
    {...save,members:[{object_id:property,role:"contract"}]},{...save,members:[asset]},
    {...save,members:[{...memberA,fees:[{date:date(-10),amount:money(50,"USD")}]}]}])
    await call(endpoint,422,{cookie,body:invalid});
await call(endpoint,404,{cookie:other,body:save});
await call(endpoint,409,{cookie,body:{...save,situation_revision:2}});
assert.deepEqual(await get("/export"),beforeGroup);
const group=await post(endpoint,save);
assert.equal(group.revision,1);assert.equal(group.members.length,3);
assert.equal((await get(endpoint)).groups[0].id,groupId);
assert.deepEqual(await get(path),group);
await call(path,404,{cookie:other});await call(path+"/revisions",404,{cookie:other});
const afterGroup=await get("/export");
for(const name of ["objects","operations","entries","plans","object_valuations","financial_situation_members"])
    assert.deepEqual(afterGroup[name],beforeGroup[name],name+" unchanged by grouping");
assert.equal(afterGroup.financial_funding_group_versions.length,1);
assert.equal(afterGroup.financial_funding_group_members.length,3);
const preview=path+"/preview",request={revision:1,as_of:today};
const result=await post(preview,request),r=result.baseline.totals[0];
assert.equal(result.accounting_effect,"none");
assert.equal(result.liquidity_effect,"not_applied");
eq(r.original_draws,360000);eq(r.principal,360000);eq(r.accrued_interest,0);
eq(r.scheduled_payments,365000);eq(r.remaining_payments,360000);eq(r.known_fees,5000);
assert.equal(Number(r.weighted_annual_percent),0);
assert.equal(r.full_schedule_rate.status,"unique");
assert.ok(r.full_schedule_rate.annual_percent>0);
assert.ok(Math.abs(r.remaining_schedule_rate.annual_percent)<1e-8);
assert.equal(result.reconciliation.length,2);
assert.ok(result.reconciliation.every(row=>row.status==="principal_matches"));
eq(result.asset_coverage.asset_value,400000);eq(result.asset_coverage.equity,40000);
assert.equal(Number(result.asset_coverage.debt_to_value_percent),90);
const stressed=await post(preview,{...request,stress_cases:[{label:"Падение и ставка",asset_drop_bps:2500,
    rate_shock:{contract_ids:[first],effective_on:date(1),increase_bps:1000}}]});
assert.equal(stressed.stress_results.length,1);
const stressResult=stressed.stress_results[0];
eq(stressResult.asset_result.stressed_value,300000);
eq(stressResult.asset_result.stressed_equity,-60000);
eq(stressResult.asset_result.bank_debt,360000);
assert.equal(Number(stressResult.asset_result.stressed_debt_to_value_percent),120);
assert.ok(cents(stressResult.rate_results[0].interest_delta)>0);
assert.deepEqual(stressed.baseline,result.baseline);
assert.equal(stressed.alternative,null);
await call(preview,422,{cookie,body:{...request,stress_cases:[{label:"Неверная ставка",
    rate_shock:{contract_ids:[outside],effective_on:date(1),increase_bps:1000}}]}});
const firstPayment=result.baseline.events.find(row=>row.contract_id===first&&row.kind==="regular_payment");
const secondPayment=result.baseline.events.find(row=>row.contract_id===second&&row.kind==="regular_payment");
assert.equal(firstPayment.date,date(5));assert.equal(secondPayment.date,date(12));
eq(firstPayment.cash,-60000);eq(secondPayment.cash,-60000);
for(const period of ["days","weeks","months","years"])
    assert.equal(result.baseline[period].reduce((sum,row)=>sum+cents(row.payments),0),365000);
const alternate={...request,amendments:[{object_id:first,prepayments:[{date:date(1),amount:money(600),mode:"reduce_term"}]}]};
const compared=await post(preview,alternate);
eq(compared.alternative.totals[0].principal,360000);
eq(compared.deltas[0].remaining_payments_delta,0);
assert.equal(compared.alternative.contracts.find(row=>row.id===first).last_payment,date(5));
assert.equal(compared.alternative.events.filter(row=>row.contract_id===first&&row.kind==="regular_payment").length,1);
assert.ok(compared.alternative.events.some(row=>row.kind==="prepayment"&&row.date===date(1)&&cents(row.cash)===-60000));
for(const invalid of [{...request,amendments:[{object_id:outside,rate_changes:[{effective_on:date(1),annual_percent:"5"}]}]},
    {...request,amendments:[{object_id:first,rate_changes:[{effective_on:today,annual_percent:"5"}]}]},
    {...request,amendments:[{object_id:first,prepayments:[{date:date(1),amount:money(1300),mode:"reduce_term"}]}]}])
    await call(preview,422,{cookie,body:invalid});
const allocation={contract_ids:[first,second],strategy:"smallest_payoff",mode:"reduce_term",
    budgets:[{date:date(1),amount:money(1200)}],recycle_through:date(120)};
const allocated=await post(preview,{...request,allocation});
eq(allocated.allocation_days[0].used,120000);
assert.equal(allocated.allocation_days[0].payments[0].contract_id,first);
eq(allocated.alternative.totals[0].remaining_payments,360000);
eq(allocated.allocation_days.find(day=>day.date===date(5)).recycled_budget,60000);
for(const day of allocated.allocation_days)
    assert.equal(cents(day.explicit_budget)+cents(day.recycled_budget),cents(day.used)+cents(day.unused));
await call(preview,422,{cookie,body:{...alternate,allocation}});
const refiDate=date(15);
const refinance={on:refiDate,targets:[{contract_id:first,quote:money(600)},{contract_id:second,quote:money(1800)}],
    successor:{id:randomUUID(),label:"Общий новый кредит",basis:"origination",fees_complete:true,
        fees:[{date:refiDate,amount:money(100)}],
        terms:{principal:money(2400),annual_percent:"0",issued_on:refiDate,first_payment:date(45),months:2,
            kind:"equal_principal",day_count:"actual_365_fixed"}}};
const refi=await post(preview,{...request,refinance});
eq(refi.refinance_settlement.new_principal,240000);eq(refi.refinance_settlement.settled_principal,240000);
eq(refi.alternative.totals[0].original_draws,360000);
eq(refi.alternative.totals[0].remaining_payments,370000);
eq(refi.deltas[0].remaining_payments_delta,10000);
eq(refi.deltas[0].remaining_fees_delta,10000);
const refiDay=refi.alternative.days.find(row=>row.date===refiDate);
eq(refiDay.draws,0);eq(refiDay.payments,10000);eq(refiDay.closing_principal,240000);
eq(refiDay.internal_principal_paid,240000);
assert.equal(refi.alternative.events.filter(row=>row.kind==="refinance_payoff").length,2);
assert.equal(refi.alternative.events.filter(row=>row.kind==="refinance_opening").length,1);
const scenarioUrl=url+"/scenario-preview",cashRequest={revision:1,as_of:today,through:date(50)};
const cashBase=await post(scenarioUrl,cashRequest);
const funding={group_id:groupId,preview_token:refi.preview_token,request:{...request,refinance},successor_account_id:accountB};
const cashVariant={...cashRequest,baseline_token:cashBase.scenario.baseline_token,funding};
const cashResult=await post(scenarioUrl,cashVariant);
assert.equal(cashResult.scenario.scope,"cash_and_combined_financing");
assert.deepEqual(cashResult.projection,cashBase.projection);
const closing=(projection,account)=>cents(projection.accounts.find(row=>row.id===account).result.expected.closing);
assert.equal(closing(cashBase.projection,accountA),-40000);
assert.equal(closing(cashBase.projection,accountB),100000);
assert.equal(closing(cashResult.scenario.alternative,accountA),80000);
assert.equal(closing(cashResult.scenario.alternative,accountB),-30000);
assert.equal(cashResult.scenario.alternative.accounts.find(row=>row.id===accountB).result.expected.first_shortfall,date(45));
const cashEffect=cashResult.scenario.funding_effect;
assert.equal(cashEffect.verified_plan_ids.length,4);
assert.equal(cashEffect.replaced_plan_ids.length,4);
assert.equal(cashEffect.generated_plan_ids.length,4);
assert.ok(cashResult.scenario.alternative_plans.every(row=>Number(row.amount)<0));
assert.equal(cashResult.scenario.alternative_plans.filter(row=>row.account_id===accountB)
    .reduce((sum,row)=>sum+Math.round(Number(row.amount)*100),0),-130000);
const simpleCash=await post(scenarioUrl,{...cashVariant,funding:{group_id:groupId,
    preview_token:compared.preview_token,request:alternate}});
assert.equal(simpleCash.scenario.scope,"cash_and_combined_financing");
assert.equal(simpleCash.scenario.funding_effect.replaced_plan_ids.length,2);
assert.equal(closing(simpleCash.scenario.alternative,accountA),-40000);
await call(scenarioUrl,409,{cookie,body:{...cashVariant,funding:{...funding,preview_token:"0".repeat(64)}}});
await call(scenarioUrl,409,{cookie,body:{...cashVariant,baseline_token:"0".repeat(64)}});
await call(scenarioUrl,422,{cookie,body:{...cashVariant,funding:{...funding,successor_account_id:null}}});
await call(scenarioUrl,422,{cookie,body:{...cashVariant,funding:{...funding,successor_account_id:randomUUID()}}});
await call(scenarioUrl,422,{cookie,body:{...cashVariant,changes:[{kind:"omit_plan",plan_id:cashBase.plans[0].id}]}});
await call(scenarioUrl,404,{cookie:other,body:cashVariant});
const joint=await post(scenarioUrl,{...cashVariant,amendments:[{kind:"property",object_id:property,horizon_value:money(3000)}]});
assert.equal(joint.scenario.scope,"cash_and_combined_products");
assert.deepEqual(joint.scenario.funding_effect,cashEffect);
eq(joint.scenario.existing_effects[0].assets_delta,-100000);
assert.deepEqual(joint.scenario.alternative,cashResult.scenario.alternative);
await call(scenarioUrl,422,{cookie,body:{...cashVariant,amendments:[{
    kind:"loan",object_id:first,rate_changes:[],prepayments:[{date:date(1),amount:money(600),mode:"reduce_term"}]
}]}});

const chainFirst=randomUUID(),chainLast=randomUUID();
const chainTerms=(id,amount,on,firstDay,fee)=>({id,label:"Цепочка "+id,basis:"origination",fees_complete:true,
    fees:[{date:on,amount:money(fee)}],terms:{principal:money(amount),annual_percent:"0",issued_on:on,
        first_payment:firstDay,months:2,kind:"equal_principal",day_count:"actual_365_fixed"}});
const refinance_chain=[
    {on:date(1),targets:[{contract_id:first,amount:money(600),mode:"reduce_payment"}],
        successor:chainTerms(chainFirst,600,date(1),date(31),10)},
    {on:date(3),targets:[{contract_id:first,amount:money(600)},{contract_id:chainFirst,amount:money(600)}],
        successor:chainTerms(chainLast,1200,date(3),date(35),20)}
];
const chainRequest={...request,refinance_chain},chain=await post(preview,chainRequest);
assert.equal(chain.refinance_chain.length,2);
assert.equal(chain.refinance_chain[0].targets[0].full_close,false);
eq(chain.refinance_chain[0].targets[0].remaining_principal,60000);
eq(chain.alternative.totals[0].original_draws,360000);
eq(chain.alternative.totals[0].remaining_payments,363000);
eq(chain.alternative.totals[0].refinanced_principal,180000);
const chainCash={...cashVariant,funding:{group_id:groupId,request:chainRequest,preview_token:chain.preview_token,
    successor_accounts:{[chainFirst]:accountA,[chainLast]:accountB}}};
const chainProjection=await post(scenarioUrl,chainCash);
assert.equal(closing(chainProjection.scenario.alternative,accountA),79000);
assert.equal(closing(chainProjection.scenario.alternative,accountB),38000);
assert.ok(chainProjection.scenario.alternative_plans.every(row=>Number(row.amount)<0));
await call(scenarioUrl,422,{cookie,body:{...chainCash,funding:{...chainCash.funding,successor_accounts:{[chainFirst]:accountA}}}});
await call(preview,422,{cookie,body:{...request,refinance_chain:[...refinance_chain].reverse()}});
// One ordered strategy: rate change, partial settlement, full successor
// settlement, then funded prepayment. Exact cents are independent of FIRE.
const composedFirst=randomUUID(),composedLast=randomUUID();
const strategy={
    amendments:[{object_id:first,rate_changes:[{effective_on:date(1),annual_percent:"36.5"}]}],
    refinance_chain:[
        {on:date(2),targets:[{contract_id:first,amount:money("602.40"),mode:"reduce_payment"}],
            successor:chainTerms(composedFirst,"602.40",date(2),date(31),10)},
        {on:date(3),targets:[{contract_id:first,amount:money("600.60")},
            {contract_id:composedFirst,amount:money("602.40")}],
            successor:chainTerms(composedLast,1203,date(3),date(35),20)}
    ],
    allocation:{contract_ids:[composedLast],strategy:"highest_rate",mode:"reduce_term",
        budgets:[{date:date(4),amount:money("601.50")}],recycle_through:date(120)}
};
const composedRequest={...request,strategy},composed=await post(preview,composedRequest);
assert.equal(composed.strategy_allocation_after,date(3));
eq(composed.refinance_chain[0].settled_interest,240);
eq(composed.refinance_chain[1].settled_interest,60);
eq(composed.alternative.totals[0].original_draws,360000);
eq(composed.alternative.totals[0].remaining_interest,300);
eq(composed.alternative.totals[0].remaining_payments,363300);
eq(composed.allocation_days[0].used,60150);
eq(composed.alternative.totals[0].principal,360000);
assert.equal(composed.alternative.contracts.find(row=>row.id===composedLast).last_payment,date(35));
assert.ok(composed.alternative.events.filter(row=>row.kind.startsWith("refinance_")).every(row=>cents(row.cash)===0));
const composedCash={...cashVariant,funding:{group_id:groupId,request:composedRequest,preview_token:composed.preview_token,
    successor_accounts:{[composedFirst]:accountA,[composedLast]:accountB}}};
const composedProjection=await post(scenarioUrl,composedCash);
assert.equal(closing(composedProjection.scenario.alternative,accountA),79000);
assert.equal(closing(composedProjection.scenario.alternative,accountB),-22300);
const tooEarly=structuredClone(composedRequest);
tooEarly.strategy.allocation.budgets[0].date=date(3);
await call(preview,422,{cookie,body:tooEarly});
const wrongClosure=structuredClone(composedRequest);
wrongClosure.strategy.amendments[0].rate_changes.push({effective_on:date(4),annual_percent:"10"});
await call(preview,422,{cookie,body:wrongClosure});
await call(preview,422,{cookie,body:{...composedRequest,allocation:strategy.allocation}});
const wrong=structuredClone(refinance);wrong.targets[0].quote=money(601);
await call(preview,422,{cookie,body:{...request,refinance:wrong}});
await call(preview,422,{cookie,body:{...request,refinance,amendments:[{object_id:first,
    rate_changes:[{effective_on:date(16),annual_percent:"10"}]}]}});
await call(preview,404,{cookie:other,body:request});
assert.deepEqual(await get("/export"),afterGroup,"previews must not write facts or assumptions");
const calculationId=randomUUID(),calculations=path+"/calculations",calculation=calculations+"/"+calculationId;
const saveCalculation={id:calculationId,revision:0,label:"Вариант рефинансирования",preview_token:refi.preview_token,
    request:{...request,refinance}};
assert.match(refi.preview_token,/^[0-9a-f]{64}$/);
assert.equal((await post(preview,{...request,refinance})).preview_token,refi.preview_token);
assert.deepEqual((await get(calculations)).calculations,[]);
await call(calculations,404,{cookie:other,body:saveCalculation});
await call(calculations,409,{cookie,body:{...saveCalculation,request}});
await call(calculations,422,{cookie,body:{...saveCalculation,result:refi}});
const stored=await post(calculations,saveCalculation);
assert.equal(stored.revision,1);assert.deepEqual(stored.result,refi);
assert.equal(stored.assumptions.refinance.on,refinance.on);
assert.deepEqual(stored.assumptions.refinance.targets,refinance.targets);
assert.equal(stored.assumptions.refinance.successor.id,refinance.successor.id);
assert.deepEqual(stored.assumptions.refinance.successor.terms.principal,refinance.successor.terms.principal);
assert.equal(stored.assumptions.refinance.successor.terms.months,refinance.successor.terms.months);
assert.deepEqual(await get(calculation),stored);
await call(calculation,404,{cookie:other});await call(calculations,404,{cookie:other});
await call(calculation+"/revisions",404,{cookie:other});
await call(calculations,409,{cookie,body:saveCalculation});
const savedExport=await get("/export");
for(const name of ["objects","operations","entries","plans","object_valuations","financial_funding_group_members"])
    assert.deepEqual(savedExport[name],afterGroup[name],name+" unchanged by saved calculation");
assert.equal(savedExport.financial_funding_calculations.length,1);
await post("/objects/"+first+"/valuations",{valued_on:today,value:money(1100)});
const discrepancy=await post(preview,request);
assert.equal(discrepancy.reconciliation.find(row=>row.id===first).status,"principal_mismatch");
await call(calculations,409,{cookie,body:{...saveCalculation,revision:1}});
assert.deepEqual(await get(calculation),stored,"stored result never recomputed");
const secondStored=await post(calculations,{...saveCalculation,revision:1,label:"Новый расчёт",request,
    preview_token:discrepancy.preview_token});
assert.equal(secondStored.revision,2);
assert.deepEqual((await get(calculation+"/revisions")).revisions.map(v=>v.revision),[2,1]);
assert.deepEqual(await get(calculation+"?revision=1"),stored);
await post("/objects/"+first+"/valuations",{valued_on:today,value:money(1200)});
const secondGroup=await post(endpoint,{...save,id:randomUUID(),label:"Аналитическое подмножество",members:[memberB,contract(statement)]});
const multi=await post(endpoint+"/"+secondGroup.id+"/preview",{revision:1,as_of:today});
assert.equal(multi.baseline.totals.length,2);
assert.equal(multi.baseline.totals.find(t=>t.currency==="USD").full_schedule_rate.status,"incomplete_history");
eq(multi.baseline.totals.find(t=>t.currency==="USD").original_draws,0);
eq(multi.baseline.totals.find(t=>t.currency==="USD").statement_opening_principal,50000);
assert.equal(multi.asset_coverage,null);
const updated=await post(endpoint,{...save,group_revision:1,label:"Финансирование квартиры v2"});
assert.equal(updated.revision,2);
await call(endpoint,409,{cookie,body:{...save,group_revision:1}});
assert.deepEqual(await get(path+"?revision=1"),group);
assert.deepEqual((await get(path+"/revisions")).revisions.map(v=>v.revision),[2,1]);
await post(url,{revision:1,definition:{...definition,label:"Составная покупка v2"}});
await call(endpoint,409,{cookie,body:{...save,group_revision:2}});
const extraId=randomUUID(),extraPath=endpoint+"/"+extraId;
const extraGroup={id:extraId,group_revision:0,situation_revision:2,label:"Смешанные долги",
    members:[memberA,memberB,asset],exposures:[{kind:"object",id:card},{kind:"object",id:installment}]};
await call(endpoint,422,{cookie,body:{...extraGroup,exposures:[{kind:"object",id:first}]}});
await call(endpoint,422,{cookie,body:{...extraGroup,exposures:[{kind:"object",id:outside}]}});
await post(endpoint,extraGroup);
const extraResult=await post(extraPath+"/preview",request);
eq(extraResult.baseline.totals[0].debt,360000);
eq(extraResult.debt_exposure_totals[0].other_bank_debt,35000);
eq(extraResult.debt_exposure_totals[0].bank_debt_subtotal,395000);
assert.equal(extraResult.debt_exposure_complete,true);
assert.equal(extraResult.asset_coverage,null,"do not report dated-only coverage for mixed group");
const mixedStress=await post(extraPath+"/preview",{...request,stress_cases:[{label:"Смешанный долг",asset_drop_bps:2500}]});
eq(mixedStress.stress_results[0].asset_result.bank_debt,395000);
eq(mixedStress.stress_results[0].asset_result.stressed_equity,-95000);
const priorExtra=await post(extraPath+"/preview",{revision:1,as_of:date(-1)});
assert.equal(priorExtra.debt_exposure_complete,false);
assert.ok(priorExtra.exposures.every(row=>!row.same_date));
await call(extraPath+"/preview",422,{cookie,body:{revision:1,as_of:date(-1),
    stress_cases:[{label:"Нет оценок",asset_drop_bps:2500}]}});
const originalBalance=await get(url+"/balance?revision=2&on="+today);
assert.equal(Number(originalBalance.totals.find(t=>t.currency==="RUB").bank_debt),3950);
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
    const idle="document.querySelector('#cabinet-view-situations')?.getAttribute('aria-busy')!=='true'";
    const wait=(expression,description)=>b.wait(expression+" && "+idle,description);
    const click=(selector,label)=>run((selector,label)=>{
        const el=[...document.querySelectorAll(selector)].find(e=>e.textContent===label);
        if(!el||el.disabled)throw Error("Unavailable: "+label);
        el.click();
    },selector,label);
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements.namedItem(name);field.value=value;
            field.dispatchEvent(new Event("input",{bubbles:true}));field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        if(!form.checkValidity())throw Error("Invalid form: "+selector);
        form.querySelector('button[type="submit"]').click();
    },selector,values);
    try{
        await b.navigate(origin+"/cabinet#situations",visible("#object-access"));
        await submit("#object-access",{mode:"login",login,password});
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Составная покупка v2')","Logged in");
        await run(()=>[...document.querySelectorAll("#cabinet-view-situations section")].find(el=>
            el.querySelector("h3")?.textContent==="Составная покупка v2").querySelector("button").click());
        await wait(visible("#situation-funding"),"Funding panel");
        await click("#situation-funding button","+ Создать группу финансирования");
        await wait(visible("#funding-group-edit"),"Group editor");
        await run(ids=>{
            const form=document.querySelector("#funding-group-edit");
            for(const id of ids){const input=form.elements.namedItem("member_"+id);input.checked=true;
                input.dispatchEvent(new Event("change",{bubbles:true}));}
        },[first,second,property]);
        await submit("#funding-group-edit",{label:"Группа UI "+width,description:"Разные графики"});
        await wait(visible("#funding-preview"),"Group saved");
        await submit("#funding-preview",{as_of:today});
        await wait(visible('#funding-result [data-funding-summary="RUB"]'),"Summary");
        assert.ok(await run(()=>document.querySelector("#funding-result").textContent.includes("Средневзвешенная годовая ставка")));
        assert.ok(await run(()=>{const summary=document.querySelector('[data-funding-summary="RUB"]');
            const editor=document.querySelector("#funding-alternative");
            return summary.querySelector(".loan-metrics").textContent.includes("Осталось выплатить")&&
                !summary.querySelector("details").open&&Boolean(summary.compareDocumentPosition(editor)&Node.DOCUMENT_POSITION_FOLLOWING);
        }));
        assert.ok(await run(()=>!document.querySelector('[data-funding-summary="RUB"]').textContent.includes("-0%")));
        await b.capture(join(folder,width+"-funding-summary.png"),'#funding-result [data-funding-summary="RUB"]');
        await run(()=>{
            const field=document.querySelector("#funding-result [name=funding_period]");
            field.value="events";field.dispatchEvent(new Event("change",{bubbles:true}));
        });
        assert.ok(await run(days=>days.every(day=>document.querySelector("#funding-result [data-funding-calendar]").textContent.includes(day)),[date(5),date(12)]));
        await b.capture(join(folder,width+"-funding-calendar.png"),"#funding-result [data-funding-calendar]");
        await submit("#funding-stress",{stress_label:"Падение на четверть",stress_drop:"25"});
        await wait(visible("[data-funding-stress-result]"),"Asset stress calculated");
        await b.capture(join(folder,width+"-funding-stress.png"),"[data-funding-stress-result]");
        await click("#funding-alternative button","+ Добавить изменение");
        await submit("#funding-alternative",{funding_contract:first,funding_change_kind:"prepayment",funding_change_date:date(1),funding_change_value:"600",funding_change_mode:"reduce_term"});
        await wait("document.querySelector('#funding-result').textContent.includes('Альтернативный график')","Alternative");
        await b.capture(join(folder,width+"-funding-chart.png"),"#funding-result [data-funding-chart]");
        await click("#situation-funding button","Добавить распределение к варианту");
        await wait(visible("#funding-allocation-combined"),"Composed allocation editor");
        await submit("#funding-allocation-combined",{allocation_strategy:"highest_rate",allocation_date:date(2),
            allocation_amount:"100",allocation_currency:"RUB"});
        await wait("document.querySelector('[data-funding-allocation-result]')?.textContent.includes('после фиксированных этапов')","Composed strategy calculated");
        await b.capture(join(folder,width+"-funding-composed.png"),"[data-funding-allocation-result]");
        await click("#situation-funding button","Распределить досрочные платежи");
        await wait(visible("#funding-allocation"),"Allocation editor");
        await submit("#funding-allocation",{allocation_strategy:"smallest_payoff",allocation_date:date(1),
            allocation_amount:"1200",allocation_currency:"RUB",allocation_recycle:date(120)});
        await wait(visible("#funding-result [data-funding-allocation-result]"),"Allocation calculated");
        await b.capture(join(folder,width+"-funding-allocation.png"),"#funding-result [data-funding-allocation-result]");
        await click("#situation-funding button","Подготовить рефинансирование");
        await wait(visible("#funding-refinance"),"Refinancing editor");
        await run(ids=>{
            const form=document.querySelector("#funding-refinance");
            for(const id of ids){const input=form.elements.namedItem("refinance_target_"+id);input.checked=true;
                input.dispatchEvent(new Event("change",{bubbles:true}));}
        },[first,second]);
        await submit("#funding-refinance",{refinance_on:refiDate,refinance_first:date(45),
            refinance_months:"2",refinance_kind:"equal_principal",refinance_fee:"100",
            ["refinance_quote_"+first]:"600",["refinance_quote_"+second]:"1800"});
        await wait(visible("#funding-result [data-funding-refinance-result]"),"Refinancing calculated");
        await b.capture(join(folder,width+"-funding-refinance.png"),"#funding-result [data-funding-refinance-result]");
        await submit("#funding-liquidity",{funding_through:date(50)});
        await wait(visible("[name=funding_successor_account]"),"Successor account");
        await run(account=>{
            const select=document.querySelector("[name=funding_successor_account]");select.value=account;
            select.dispatchEvent(new Event("change",{bubbles:true}));
        },accountB);
        await click("#situation-funding button","Сравнить денежные потоки");
        await wait(visible("[data-funding-liquidity-result]"),"Verified CFIN liquidity");
        await b.capture(join(folder,width+"-funding-liquidity.png"),"[data-funding-liquidity-result]");
        await click("#situation-funding button","Добавить следующий этап рефинансирования");
        await wait(visible("#funding-refinance-2"),"Next refinance step available");
        await click("#situation-funding button","Сохранить текущий расчёт");
        await submit("#funding-save-calculation",{label:"Расчёт UI "+width});
        await wait("document.querySelector('#situation-funding').textContent.includes('Сохранено: Расчёт UI "+width+"')","Calculation saved");
        await click("#situation-funding button","Открыть расчёт");
        await wait(visible("#funding-result [data-funding-saved-snapshot]"),"Immutable snapshot opened");
        await b.capture(join(folder,width+"-funding-saved.png"),"#funding-result [data-funding-refinance-result]");
        await click("#situation-funding button","+ Создать группу финансирования");
        await wait(visible("#funding-group-edit"),"Additional debt editor");
        await run(ids=>{
            const form=document.querySelector("#funding-group-edit");
            for(const id of ids)form.elements.namedItem("exposure_object_"+id).checked=true;
        },[card,installment]);
        await submit("#funding-group-edit",{label:"Остатки UI "+width,description:"Без фиктивного графика"});
        await wait("document.querySelector('#situation-funding').textContent.includes('Остатки UI "+width+"') && "+visible("#funding-preview"),"Exposure group saved");
        await submit("#funding-preview",{as_of:today});
        await wait(visible("[data-funding-exposure]"),"Exposure-only report");
        assert.ok(await run(()=>document.querySelector("[data-funding-exposure]").textContent.includes("Кредитная карта CFIN")));
        assert.equal(await run(()=>Boolean(document.querySelector("#funding-alternative"))),false);
        await b.capture(join(folder,width+"-funding-exposures.png"),"[data-funding-exposure]");
        assert.equal(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true);
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}
assert.deepEqual(await get(url+"/balance?revision=2&on="+today),originalBalance);
console.log("CFIN: immutable groups, date-specific schedule, exact currency and cash totals, XIRR, alternative isolation, source reconciliation, 375/1440 browser PASS");

// Existing owner-paid fees must reconcile independently from generated
// installment plans, even when both debit on the same date.
const feeLoan=await loan("loan","Кредит с будущей комиссией",1000,date(-10),date(5),2);
const feeCash=await object("cash","Счёт комиссии CFIN");
const feeAccount=(await post("/objects/"+feeCash+"/cash",{revision:1,action:"create",currency:"RUB",
    opening_balance:{date:date(-15),amount:"1500"}})).account_id;
await post("/objects/"+feeLoan+"/schedule",{revision:(await get("/objects/"+feeLoan)).revision,
    account_id:feeAccount,starts_on:today});
const feeSit=randomUUID(),feeUrl="/situations/"+feeSit,feeGroup=randomUUID();
await post("/situations",{id:feeSit,definition:{label:"Сверка комиссии",starts_on:date(-15),
    members:[feeLoan,feeCash].map(id=>({kind:"object",id,valid_from:date(-15),valid_until:null}))}});
const feeGroupUrl=feeUrl+"/funding-groups/"+feeGroup;
await post(feeUrl+"/funding-groups",{id:feeGroup,group_revision:0,situation_revision:1,label:"Комиссия",
    members:[{...contract(feeLoan),fees:[{date:date(5),amount:money(50)}]}]});
const feeRequest={revision:1,as_of:today,amendments:[{object_id:feeLoan,prepayments:[
    {date:date(1),amount:money(500),mode:"reduce_term"}]}]};
const feePreview=await post(feeGroupUrl+"/preview",feeRequest);
const feeBase={revision:1,as_of:today,through:date(20)},feeScenario=feeUrl+"/scenario-preview";
const withoutFee=await post(feeScenario,feeBase);
const fundingFee={group_id:feeGroup,request:feeRequest,preview_token:feePreview.preview_token};
await call(feeScenario,422,{cookie,body:{...feeBase,baseline_token:withoutFee.scenario.baseline_token,funding:fundingFee}});
const feeMovementPath="/objects/"+feeLoan+"/movements";
const feeMovement={id:randomUUID(),account_id:feeAccount,date:date(5),label:"Комиссия 50",amount:"-50",kind:"planned"};
const beforeFeeMovement=await get("/export");
for(const invalid of [feeMovement,{...feeMovement,separate_fee:true,amount:"50"},
    {...feeMovement,separate_fee:true,account_id:accountA},{...feeMovement,separate_fee:true,occurrences:2},
    {...feeMovement,separate_fee:true,kind:"actual"}])
    await call(feeMovementPath,422,{cookie,body:invalid});
await call("/objects/"+card+"/movements",422,{cookie,body:{...feeMovement,separate_fee:true}});
await call(feeMovementPath,404,{cookie:other,body:{...feeMovement,separate_fee:true}});
assert.deepEqual(await get("/export"),beforeFeeMovement);
const feePlan=(await post(feeMovementPath,{...feeMovement,separate_fee:true})).ids[0];
assert.deepEqual((await post(feeMovementPath,{...feeMovement,separate_fee:true})).ids,[feePlan]);
const feeRows=(await get(feeMovementPath+"?from="+today+"&through="+date(60))).rows;
assert.equal(feeRows.filter(row=>row.generated).length,2);
assert.equal(feeRows.find(row=>row.id===feePlan).generated,false);
const withFee=await post(feeScenario,feeBase);
const feeRefresh=await post(feeGroupUrl+"/preview",feeRequest);
const feeVariant={...feeBase,baseline_token:withFee.scenario.baseline_token,
    funding:{...fundingFee,preview_token:feeRefresh.preview_token}};
const feeBefore=await get("/export");
const feeResult=await post(feeScenario,feeVariant);
const feeEffect=feeResult.scenario.funding_effect;
assert.deepEqual(feeEffect.verified_fee_plan_ids,[feePlan]);
assert.equal(feeEffect.verified_plan_ids.length,2);
assert.equal(feeEffect.replaced_plan_ids.length,1);
assert.ok(!feeEffect.replaced_plan_ids.includes(feePlan));
assert.equal(feeResult.scenario.alternative_plans.filter(row=>row.id===feePlan).length,1);
eq(feeEffect.effects[0].baseline_cash,-55000);
eq(feeEffect.effects[0].alternative_cash,-105000);
eq(feeResult.projection.accounts.find(row=>row.id===feeAccount).result.expected.closing,95000);
eq(feeResult.scenario.alternative.accounts.find(row=>row.id===feeAccount).result.expected.closing,45000);
assert.deepEqual(await get("/export"),feeBefore);
await post("/objects/"+feeLoan+"/movements",{
    id:randomUUID(),account_id:feeAccount,date:date(5),label:"Несогласованная комиссия",amount:"-1",kind:"planned",separate_fee:true
});
const extraFeeBase=await post(feeScenario,feeBase);
const extraFeePreview=await post(feeGroupUrl+"/preview",feeRequest);
await call(feeScenario,422,{cookie,body:{...feeVariant,baseline_token:extraFeeBase.scenario.baseline_token,
    funding:{...fundingFee,preview_token:extraFeePreview.preview_token}}});
console.log("CFIN fees: exact separate linked owner-paid fees, unchanged fee plans, no duplicate outflow and missing/extra rejection PASS");
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const selector="#object-movement-form",label="Комиссия UI "+width;
    try{
        await b.navigate(origin+"/cabinet","Boolean(document.querySelector('#object-access')?.getClientRects().length)");
        await run((login,password)=>{
            const form=document.querySelector("#object-access");
            form.elements.mode.value="login";form.elements.login.value=login;form.elements.password.value=password;
            form.requestSubmit();
        },login,password);
        await b.wait("!document.querySelector('#object-workspace').hidden","Logged in");
        await b.navigate(origin+"/cabinet/objects/"+feeLoan,"document.querySelector('#object-movement-form button[type=submit]')?.textContent==='Добавить комиссию' && document.querySelector('#object-movement-form [name=account_id]')?.value==="+JSON.stringify(feeAccount));
        assert.ok(await run(selector=>{
            const f=document.querySelector(selector);
            return Boolean(f.getClientRects().length)&&["kind","direction","account_id","occurrences"].every(name=>f.elements[name].disabled);
        },selector));
        await b.capture(join(folder,width+"-funding-fee.png"),selector);
        await run((selector,label,date)=>{
            const f=document.querySelector(selector);f.elements.label.value=label;f.elements.amount.value="1.25";f.elements.date.value=date;f.requestSubmit();
        },selector,label,date(6));
        await b.wait("document.querySelector('#object-movement-rows').textContent.includes("+JSON.stringify(label)+")","Fee recorded");
        const rows=(await get(feeMovementPath+"?from="+today+"&through="+date(60))).rows;
        const row=rows.find(row=>row.label===label);
        assert.equal(Number(row.amount),-1.25);assert.equal(row.generated,false);assert.equal(row.account_id,feeAccount);
        assert.equal(rows.filter(row=>row.generated).length,2);
        await post(feeMovementPath+"/planned/"+row.id+"/remove",{});
        assert.ok(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}

// Joint risk: ordered rate/refinance/allocation strategy, explicit card
// debt path, 25% property decline, and a 50% income cut plus delay.
// Use a fresh baseline after adding two real planned (not executed) flows.
const income=(await post("/plans",{account_id:accountA,due_on:date(7),amount:"200",label:"Доход для стресс-теста CFIN"})).ids[0];
const cardPayment=(await post("/objects/"+card+"/movements",{
    id:randomUUID(),account_id:accountA,date:date(10),label:"Платёж карты CFIN",amount:"-100",kind:"planned"
})).ids[0];
const riskBase=await post(scenarioUrl,cashRequest),riskFunding=await post(preview,composedRequest);
const statementStep=amount=>({date:date(10),interest:money(0),fees:money(0),payment:money(amount)});
const riskRequest={...composedCash,baseline_token:riskBase.scenario.baseline_token,
    funding:{...composedCash.funding,preview_token:riskFunding.preview_token},
    amendments:[
        {kind:"property",object_id:property,horizon_value:money(3000)},
        {kind:"statement_debt",object_id:card,statement:{account_id:accountA,input:{
            as_of:today,through:date(50),opening_principal:money(250),opening_charges:money(0),
            baseline:{rate:null,steps:[statementStep(100)]},
            alternative:{rate:null,steps:[statementStep(150)]}
        }}}
    ]};
const riskBefore=await get("/export");
const combinedRisk=await post(scenarioUrl,riskRequest);
assert.equal(combinedRisk.scenario.scope,"cash_and_combined_products");
assert.equal(closing(combinedRisk.projection,accountA),-30000);
assert.equal(closing(combinedRisk.scenario.alternative,accountA),84000);
assert.equal(closing(combinedRisk.scenario.alternative,accountB),-22300);
eq(combinedRisk.scenario.existing_effects.find(row=>row.object_id===property).assets_delta,-100000);
const cardEffect=combinedRisk.scenario.existing_effects.find(row=>row.object_id===card);
eq(cardEffect.details.alternative.closing_debt,10000);
eq(cardEffect.cash_delta,-5000);eq(cardEffect.debt_delta,-5000);
assert.deepEqual(cardEffect.details.replaced_plan_ids,[cardPayment]);
const generated=combinedRisk.scenario.alternative_plans.find(row=>row.account_id===accountB&&row.due_on===date(4));
assert.ok(generated);assert.equal(Number(generated.amount),-601.5);
const riskStress={...riskRequest,stress_cases:[{
    label:"Одновременный неблагоприятный сценарий",receipt_plan_ids:[income],expense_plan_ids:[generated.id],
    receipt_cut_bps:5000,receipt_delay_days:50,expense_increase_bps:1000
}]};
const allRisk=await post(scenarioUrl,riskStress),riskCase=allRisk.scenario.stress_cases[0];
assert.deepEqual(allRisk.scenario.alternative,combinedRisk.scenario.alternative);
eq(riskCase.cash_effects[0].lost_receipts,10000);
eq(riskCase.cash_effects[0].deferred_receipts,10000);
eq(riskCase.cash_effects[0].extra_expenses,6015);
assert.equal(closing(riskCase.projection,accountA),64000);
assert.equal(closing(riskCase.projection,accountB),-28315);
assert.deepEqual(await get("/export"),riskBefore);
const riskSaved=await post(url+"/scenarios",{id:randomUUID(),scenario_revision:0,label:"CFIN: совместный стресс",request:riskStress});
assert.deepEqual(riskSaved.result,allRisk);
assert.deepEqual((await get(url+"/scenarios/"+riskSaved.id)).result,allRisk);
console.log("CFIN integrated: ordered rates, partial/full refinance, allocation, statement debt, asset loss, income shock, unchanged facts and saved scenario PASS");
