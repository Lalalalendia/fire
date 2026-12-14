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
const register=()=>call("/register",201,{body:{login:"existing-"+randomUUID().slice(0,12),password:"existing product scenario fixture"}});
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

const card=await object("cash","Счёт сценария");
const cash=(await post("/objects/"+card+"/cash",{revision:1,action:"create",currency:"RUB",
    opening_balance:{date:date(-5),amount:"20000"}})).account_id;
const bank=await object("mortgage","Датированная ипотека"),regular=await object("loan","Кредит с графиком");
const held=await object("property","Переоценка недвижимости"),sold=await object("property","Продажа недвижимости");
const secured=await object("property","Заложенная недвижимость"),shared=await object("property","Долевая недвижимость");
const stale=await object("property","Старая оценка"),outside=await object("property","Вне ситуации");
const valuation=(id,amount,day=today)=>post("/objects/"+id+"/valuations",{valued_on:day,value:money(amount)});
const loan=async(id,label,principal,annual_percent,first_payment,months)=>{
    const terms={principal:money(principal),annual_percent,issued_on:date(-5),first_payment,months,
        kind:"equal_principal",day_count:"actual_365_fixed",as_of:today};
    await post("/objects/"+id,{revision:1,label,archived:false,settings:{type:"dated_loan",
        loan_origin:"statement",balance_on:terms.issued_on,terms}});
    await valuation(id,principal);
    const current=(await get("/objects/"+id)).revision;
    await post("/objects/"+id+"/schedule",{revision:current,account_id:cash,starts_on:today});
};
await loan(bank,"Датированная ипотека",36500,"10",date(30),12);
await loan(regular,"Кредит с графиком",1200,"0",date(1),3);
for(const [id,value] of [[held,8000],[sold,6000],[secured,10000],[shared,5000],[outside,10000]])await valuation(id,value);
await valuation(stale,5000,date(-1));
await post("/objects/"+shared+"/ownership",{revision:(await get("/objects/"+shared)).revision,effective_on:today,
    contract_person_id:me,flow_person_id:me,shares:[{person_id:me,share_bps:5000},{person_id:a,share_bps:5000}]});
const id=randomUUID(),url="/situations/"+id,scenarioUrl=url+"/scenario-preview";
const member=(kind,id)=>({kind,id,valid_from:date(-5),valid_until:null});
const definition={label:"Изменение существующих продуктов",starts_on:date(-5),members:[
    ...[card,bank,regular,held,sold,secured,shared,stale].map(id=>member("object",id)),
    member("person",a)
],links:[{id:randomUUID(),kind:"collateral",from_kind:"object",from_id:secured,to_kind:"object",to_id:bank,
    valid_from:date(-5),valid_until:null,note:"Залог"}]};
await post("/situations",{id,definition});
const base={revision:1,as_of:today,through:date(10),changes:[]};
const initial=await post(scenarioUrl,base);
const catalog=initial.scenario.existing_sources;
assert.deepEqual(new Set(catalog.map(row=>row.id)),new Set([bank,regular,held,sold,secured]));
assert.equal(catalog.find(row=>row.id===secured).sale_blocked,true);
assert.equal(catalog.find(row=>row.id===sold).sale_blocked,false);
assert.equal(catalog.find(row=>row.id===bank).loan_account_eligible,true);
const req={...base,baseline_token:initial.scenario.baseline_token};
const amendLoan={kind:"loan",object_id:bank,rate_changes:[{effective_on:date(6),annual_percent:"0"}],
    prepayments:[{date:date(5),amount:money(1100),mode:"reduce_payment"}]};
const amendRegular={kind:"loan",object_id:regular,prepayments:[{date:date(2),amount:money(200),mode:"reduce_payment"}]};
const revalue={kind:"property",object_id:held,horizon_value:money(9000)};
const sell={kind:"property",object_id:sold,sale:{account_id:cash,date:date(8),proceeds:money(5500)}};
const amendments=[amendLoan,amendRegular,revalue,sell];
const before=await get("/export");
const result=await post(scenarioUrl,{...req,amendments});
assert.equal(result.scenario.scope,"cash_and_existing_products");
assert.deepEqual(result.projection,initial.projection);
const row=id=>result.scenario.existing_effects.find(row=>row.object_id===id);
const cents=value=>Math.round(Number(value.amount)*100);
const moneyCents=(object,field)=>cents(object[field]);
const first=row(bank),second=row(regular);
assert.equal(moneyCents(first.details,"opening_principal"),3650000);
assert.equal(moneyCents(first.details,"opening_accrued_interest"),5000);
assert.equal(moneyCents(first.details,"baseline_principal"),3650000);
assert.equal(moneyCents(first.details,"baseline_accrued_interest"),15000);
assert.equal(moneyCents(first.details,"alternative_principal"),3550000);
assert.equal(moneyCents(first.details,"alternative_accrued_interest"),0);
assert.equal(moneyCents(first,"cash_delta"),-110000);
assert.equal(moneyCents(first,"debt_delta"),-115000);
assert.equal(moneyCents(first,"capital_delta"),5000);
assert.equal(moneyCents(second.details,"baseline_principal"),80000);
assert.equal(moneyCents(second.details,"alternative_principal"),60000);
assert.equal(moneyCents(second,"cash_delta"),-20000);
assert.equal(moneyCents(second,"capital_delta"),0);
const regularPlan=initial.plans.find(plan=>plan.label==="Кредит с графиком");
assert.ok(regularPlan);
assert.deepEqual(second.details.replaced_plan_ids,[regularPlan.id]);
assert.ok(!result.scenario.alternative_plans.some(plan=>plan.id===regularPlan.id));
assert.equal(result.scenario.alternative_plans.filter(plan=>plan.due_on===date(1)).length,1);
assert.equal(moneyCents(row(held),"capital_delta"),100000);
assert.equal(moneyCents(row(sold),"assets_delta"),-600000);
assert.equal(moneyCents(row(sold),"cash_delta"),550000);
assert.equal(moneyCents(row(sold),"capital_delta"),-50000);
const total=result.scenario.existing_totals[0];
assert.equal(total.currency,"RUB");
assert.equal(moneyCents(total,"cash_delta"),420000);
assert.equal(moneyCents(total,"assets_delta"),-500000);
assert.equal(moneyCents(total,"debt_delta"),-135000);
assert.equal(moneyCents(total,"capital_delta"),55000);
assert.equal(cents(initial.projection.currencies[0].expected.closing),1960000);
assert.equal(cents(result.scenario.alternative.currencies[0].expected.closing),2380000);
assert.equal(cents(result.scenario.alternative.currencies[0].without_inflows.closing),1830000);
assert.deepEqual((await post(scenarioUrl,{...req,amendments})).scenario,result.scenario);
await call(scenarioUrl,409,{cookie,body:{...base,amendments}});
await call(scenarioUrl,404,{cookie:other,body:{...req,amendments}});
for(const bad of [
    [{...sell,object_id:secured}], [{...sell,object_id:shared}], [{...revalue,object_id:stale}],
    [{...sell,object_id:outside}], [{...revalue,sale:sell.sale}],
    [{...sell,sale:{...sell.sale,date:today}}], [{...sell,sale:{...sell.sale,account_id:randomUUID()}}],
    [{...revalue,horizon_value:money(9000,"USD")}], [revalue,revalue],
    [{...amendLoan,rate_changes:[{effective_on:today,annual_percent:"0"}]}],
    [{...amendLoan,prepayments:[{date:date(5),amount:money(100000),mode:"reduce_term"}]}],
    [{...amendLoan,object_id:sold}], [{kind:"loan",object_id:bank}]
])await call(scenarioUrl,422,{cookie,body:{...req,amendments:bad}});
await call(scenarioUrl,422,{cookie,body:{...req,amendments:[amendRegular],
    changes:[{kind:"omit_plan",plan_id:regularPlan.id}]}});
assert.deepEqual(await get("/export"),before,"Product amendments are read-only");
const savedId=randomUUID();
const saved=await post(url+"/scenarios",{id:savedId,scenario_revision:0,label:"Изменённые продукты",request:{...req,amendments}});
assert.deepEqual(saved.result,result);
assert.deepEqual(saved.assumptions.amendments.map(row=>row.object_id),amendments.map(row=>row.object_id));
await valuation(bank,"36500.01");
await call(scenarioUrl,409,{cookie,body:{...req,amendments}});
const changed=await post(scenarioUrl,base);
await call(scenarioUrl,422,{cookie,body:{...base,baseline_token:changed.scenario.baseline_token,amendments:[amendLoan]}});
assert.deepEqual((await get(url+"/scenarios/"+savedId)).result,result,"Saved results remain unchanged");
await valuation(bank,36500);
const expense=(await post("/accounts",{kind:"expense",label:"Часть платежа",currency:"RUB"})).id;
const op=randomUUID();
await post("/operations",{id:op,happened_on:today,label:"Частичная оплата",
    entries:[{account_id:cash,amount:"-50"},{account_id:expense,amount:"50"}]});
await post("/plans/"+regularPlan.id+"/match",{operation_id:op,amount:"50"});
const partial=await post(scenarioUrl,base);
await call(scenarioUrl,422,{cookie,body:{...base,baseline_token:partial.scenario.baseline_token,amendments:[amendRegular]}});
console.log("Existing products: exact interest and debt deltas, no duplicate schedule, ownership, collateral, stale valuation, matched plans, saved history and isolation PASS");
