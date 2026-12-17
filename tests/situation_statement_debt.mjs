import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie}={}){
    const headers={};if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    if(status===200)assert.equal(res.headers.get("cache-control"),"no-store");
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const login="stmt-"+randomUUID().slice(0,12),password="statement debt fixture password";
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
const accountObject=await object("cash","Счёт выписок");
const cash=(await post("/objects/"+accountObject+"/cash",{revision:1,action:"create",currency:"RUB",
    opening_balance:{date:date(-1),amount:"2000"}})).account_id;
const card=await object("credit_card","Кредитная карта по выписке");
const installment=await object("installment","Рассрочка по выписке");
const legacy=await object("loan","Кредит без датированных условий");
const value=(id,amount)=>post("/objects/"+id+"/valuations",{valued_on:today,value:money(amount)});
await value(card,1050);await value(installment,400);await value(legacy,500);
const plan=async(id,day,amount)=>(await post("/objects/"+id+"/movements",{
    id:randomUUID(),account_id:cash,date:date(day),label:"Платёж по выписке",amount:String(-amount),kind:"planned"
})).ids[0];
const cardPlans=[await plan(card,10,300),await plan(card,20,300)];
const installmentPlans=[await plan(installment,10,200),await plan(installment,20,200)];
const legacyPlan=await plan(legacy,15,100);
const situation=randomUUID(),url="/situations/"+situation,preview=url+"/scenario-preview";
await post("/situations",{id:situation,definition:{label:"Долги по выпискам",starts_on:date(-1),
    members:[accountObject,card,installment,legacy].map(id=>({kind:"object",id,valid_from:date(-1),valid_until:null}))}});
const base={revision:1,as_of:today,through:date(20),changes:[]};
const initial=await post(preview,base);
const eligible=initial.scenario.existing_sources.filter(row=>row.statement_debt_eligible);
assert.deepEqual(new Set(eligible.map(row=>row.id)),new Set([card,installment,legacy]));
assert.deepEqual(new Set(eligible.find(row=>row.id===card).statement_debt_plans.map(row=>row.id)),new Set(cardPlans));
const step=(day,interest,fees,payment)=>({date:date(day),interest:money(interest),fees:money(fees),payment:money(payment)});
const path=(steps,rate=null)=>({rate,steps});
const amend=(id,principal,charges,baseline,alternative)=>({kind:"statement_debt",object_id:id,
    statement:{account_id:cash,input:{as_of:today,through:date(20),opening_principal:money(principal),
        opening_charges:money(charges),baseline,alternative}}});
const cardAmend=amend(card,1000,50,path([step(10,40,10,300),step(20,20,0,300)]),
    path([step(10,0,10,500),step(20,0,0,300)]));
const installmentAmend=amend(installment,400,0,path([step(10,0,0,200),step(20,0,0,200)]),
    path([step(10,0,0,100),step(20,0,0,200)]));
const legacyAmend=amend(legacy,500,0,path([step(15,0,0,100)]),path([step(15,0,0,100)]));
const req={...base,baseline_token:initial.scenario.baseline_token,amendments:[cardAmend,installmentAmend,legacyAmend]};
const before=await get("/export");
const result=await post(preview,req),effects=result.scenario.existing_effects;
const effect=id=>effects.find(row=>row.object_id===id);
const a=effect(card),b=effect(installment),l=effect(legacy);
eq(a.details.baseline.closing_debt,52000);eq(a.details.alternative.closing_debt,26000);
eq(a.details.baseline.interest,6000);eq(a.details.alternative.fees,1000);
eq(a.cash_delta,-20000);eq(a.debt_delta,-26000);eq(a.capital_delta,6000);
eq(b.details.baseline.closing_debt,0);eq(b.details.alternative.closing_debt,10000);
eq(l.details.alternative.closing_debt,40000);
assert.deepEqual(new Set(a.details.replaced_plan_ids),new Set(cardPlans));
assert.deepEqual(new Set(b.details.replaced_plan_ids),new Set(installmentPlans));
assert.deepEqual(l.details.replaced_plan_ids,[]);
assert.ok(result.scenario.alternative_plans.some(row=>row.id===legacyPlan));
assert.ok(result.scenario.alternative_plans.every(row=>![...cardPlans,...installmentPlans].includes(row.id)));
eq(result.projection.currencies[0].expected.closing,90000);
eq(result.scenario.alternative.currencies[0].expected.closing,80000);
eq(result.scenario.existing_totals[0].cash_delta,-10000);
eq(result.scenario.existing_totals[0].debt_delta,-16000);
eq(result.scenario.existing_totals[0].capital_delta,6000);
assert.deepEqual(result.projection,initial.projection);
assert.deepEqual(await post(preview,req),result);
const auto=structuredClone(cardAmend);
auto.statement.input.alternative.rate={annual_percent:"36.5",effective_on:date(1),day_count:"actual_365_fixed"};
const automatic=await post(preview,{...req,amendments:[auto]});
eq(automatic.scenario.existing_effects[0].details.alternative.closing_debt,27570);
eq(automatic.scenario.existing_effects[0].details.alternative.interest,1570);
const rules=structuredClone(cardAmend);
for(const [key,payment] of [["baseline",300],["alternative",500]]){
    rules.statement.input[key]={
        rate:{annual_percent:"36.5",effective_on:date(1),day_count:"actual_365_fixed"},
        steps:[step(10,0,0,payment),step(20,0,0,300)],
        grace:{pay_by:date(10),required_payment:money(400)},
        minimums:[{after:today,due_on:date(10),rule:{kind:"percent_of_statement",
            statement_balance:money(1000),percent_bps:5000,floor:money(100)}}]
    };
}
const policy=await post(preview,{...req,amendments:[rules]});
const ruleEffect=policy.scenario.existing_effects[0];
assert.equal(ruleEffect.details.baseline.grace.met,false);
assert.equal(ruleEffect.details.alternative.grace.met,true);
eq(ruleEffect.details.baseline.interest,1760);eq(ruleEffect.details.alternative.interest,550);
eq(ruleEffect.details.baseline.closing_debt,46760);eq(ruleEffect.details.alternative.closing_debt,25550);
eq(ruleEffect.details.baseline.minimums[0].shortfall,20000);
eq(ruleEffect.details.alternative.minimums[0].shortfall,0);
eq(ruleEffect.capital_delta,1210);
const overlap=structuredClone(rules);
overlap.statement.input.baseline.minimums.push(overlap.statement.input.baseline.minimums[0]);
await call(preview,422,{cookie,body:{...req,amendments:[overlap]}});
await call(preview,404,{cookie:other,body:req});
for(const edit of [
    a=>a.statement.input.opening_charges=money(49),
    a=>a.statement.input.baseline.steps[0].payment=money(299),
    a=>a.statement.input.alternative.steps[0].payment=money(2000),
    a=>a.statement.input.alternative.steps[0].payment=money(300,"USD"),
    a=>a.statement.input.alternative.steps.push(a.statement.input.alternative.steps[0]),
    a=>a.statement.account_id=randomUUID(),
    a=>a.statement.input.through=date(19),
    a=>a.object_id=randomUUID()
]){
    const bad=structuredClone(cardAmend);edit(bad);
    await call(preview,422,{cookie,body:{...req,amendments:[bad]}});
}
await call(preview,422,{cookie,body:{...req,amendments:[cardAmend,cardAmend]}});
await call(preview,422,{cookie,body:{...req,changes:[{kind:"omit_plan",plan_id:cardPlans[0]}]}});
assert.deepEqual(await get("/export"),before);
const saved=await post(url+"/scenarios",{id:randomUUID(),scenario_revision:0,label:"Сравнение выписок",request:req});
assert.deepEqual(saved.result,result);
assert.deepEqual((await get(url+"/scenarios/"+saved.id)).result,result);

const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
    const idle="document.querySelector('#cabinet-view-situations')?.getAttribute('aria-busy')!=='true'";
    const wait=(expression,description)=>b.wait(expression+" && "+idle,description);
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements.namedItem(name);field.value=value;
            field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        if(!form.checkValidity())throw Error("Invalid form: "+selector);
        form.querySelector('button[type="submit"]').click();
    },selector,values);
    try{
        await b.navigate(origin+"/cabinet#situations",visible("#object-access"));
        await submit("#object-access",{mode:"login",login,password});
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Долги по выпискам')","Login");
        await run(()=>[...document.querySelectorAll("#cabinet-view-situations section")].find(el=>
            el.querySelector("h3")?.textContent==="Долги по выпискам").querySelector("button").click());
        await wait("Boolean(document.querySelector('#situation-tiles')?.getClientRects().length)","Situation workspace");
        await run(()=>document.querySelector('[data-situation-tile="risks"]').click());
        await wait(visible("#situation-scenario-base"),"Statement situation open");
        await submit("#situation-scenario-base",{as_of:today,through:date(20),person_id:""});
        await wait(visible("#situation-scenario-edit"),"Statement baseline");
        await run(card=>{
            [...document.querySelectorAll("#situation-scenario-edit button")].find(el=>el.textContent==="+ Изменить существующий продукт").click();
            const row=document.querySelector("#situation-scenario-amendments > :last-child");
            const assign=(root,name,value)=>{const f=root.querySelector("[name="+name+"]");f.value=value;f.dispatchEvent(new Event("change",{bubbles:true}));};
            assign(row,"amend_object",card);assign(row,"statement_principal","1000");assign(row,"statement_charges","50");
            const base=row.querySelector('[data-statement-path="baseline"]').children;
            const alt=row.querySelector('[data-statement-path="alternative"]').children;
            assign(base[0],"statement_interest","40");assign(base[0],"statement_fees","10");
            assign(base[1],"statement_interest","20");
            assign(alt[0],"statement_fees","10");assign(alt[0],"statement_payment","500");
        },card);
        await submit("#situation-scenario-edit",{});
        await wait(visible("[data-statement-debt-result]"),"Statement debt comparison");
        assert.ok(await run(()=>document.querySelector("[data-statement-debt-result]").textContent.includes("260,00")));
        await run(()=>document.querySelector("[data-statement-debt-result]").open=true);
        assert.equal(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true);
        assert.deepEqual(b.errors,[]);
        await b.capture(join(folder,width+"-statement-debt.png"),"[data-statement-debt-result]");
        await run(day=>{
            const row=document.querySelector("#situation-scenario-amendments > :last-child");
            const assign=(root,name,value)=>{const f=root.querySelector("[name="+name+"]");f.value=value;f.dispatchEvent(new Event("change",{bubbles:true}));};
            for(const key of ["baseline","alternative"]){
                const list=row.querySelector('[data-statement-path="'+key+'"]'),panel=list.parentElement;
                for(const line of list.children){assign(line,"statement_interest","0");assign(line,"statement_fees","0");}
                assign(panel,"statement_rate","36.5");assign(panel,"statement_grace_amount","400");assign(panel,"statement_grace_due",day);
                panel.querySelector("details").open=true;
                [...panel.querySelectorAll("button")].find(el=>el.textContent==="+ Минимальный платёж").click();
                assign(panel,"minimum_amount","500");assign(panel,"minimum_due",day);
            }
        },date(10));
        await submit("#situation-scenario-edit",{});
        await wait("document.querySelector('[data-statement-debt-result]')?.textContent.includes('Не выполнено')","Grace rule evaluated");
        await run(()=>document.querySelector("[data-statement-debt-result]").open=true);
        await b.capture(join(folder,width+"-statement-debt-grace.png"),"[data-statement-debt-result]");
    }finally{await b.close();}
}
const expense=(await post("/accounts",{kind:"expense",label:"Часть платежа",currency:"RUB"})).id,operation=randomUUID();
await post("/operations",{id:operation,happened_on:today,label:"Частичная оплата",
    entries:[{account_id:cash,amount:"-50"},{account_id:expense,amount:"50"}]});
await post("/plans/"+cardPlans[0]+"/match",{operation_id:operation,amount:"50"});
await call(preview,409,{cookie,body:req});
const fresh=await post(preview,base);
await call(preview,422,{cookie,body:{...req,baseline_token:fresh.scenario.baseline_token}});
assert.deepEqual((await get(url+"/scenarios/"+saved.id)).result,result);
console.log("Statement debt: exact charges, conditional rate, linked plan replacement, saved history, stale and matched rejection, 375/1440 browser PASS");
