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
const login="market-sit-"+randomUUID().slice(0,12),password="market situation fixture password";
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
const object=async(kind,label)=>{
    const id=randomUUID();await post("/objects",{id,kind,label});return id;
};
const account=async(kind,label)=>(await post("/accounts",{kind,label,currency:"RUB"})).id;
const cash=await account("cash","Брокер"),equity=await account("equity","Начальный капитал");
const portfolio=await object("portfolio","Портфель сценария"),portfolioId=randomUUID();
const trade=(day,kind,quantity,price,fee=0)=>({date:date(day),account:"Брокер",instrument:"ABC",kind,
    quantity:String(quantity),price:money(price),fee:money(fee)});
const mark=(day,price)=>({date:date(day),instrument:"ABC",price:money(price)});
const input={as_of:today,trades:[trade(-1,"buy",100,100)],marks:[mark(0,120)]};
await post("/portfolios",{id:portfolioId,label:"Портфель сценария",input});
await post("/objects/"+portfolio+"/portfolio",{portfolio_id:portfolioId});
await post("/operations",{id:randomUUID(),happened_on:date(-2),label:"Пополнение",entries:[
    {account_id:cash,amount:"20000"},{account_id:equity,amount:"-20000"}]});
await post("/portfolios/"+portfolioId+"/ledger/0/posting",{id:randomUUID(),revision:1,cash_account_id:cash});
const margin=(await post("/objects/"+portfolio+"/margins",{broker_account:"Брокер",currency:"RUB"})).id;
const tariff={effective_from:date(-1),free_limit:money(0),charge_on_excess:false,day_basis:365,charge_weekends:true,
    tiers:[{from_debt:money(0),charge:{by:"fixed_per_day",value:money(10)}}]};
await post("/objects/"+margin,{revision:1,label:"Маржинальный долг",archived:false,
    settings:{type:"margin",terms:{start:date(-1),end:today,currency:"RUB",
        balances:[{date:date(-1),debt:money(1000)}],tariffs:[tariff],collateral:[]}}});
const valuation=amount=>post("/objects/"+margin+"/valuations",{valued_on:today,value:money(amount)});
await valuation(1000);
const plan=(await post("/plans",{account_id:cash,due_on:date(1),label:"Оплата маржи",amount:"-10"})).ids[0];
const sit=randomUUID(),url="/situations/"+sit,preview=url+"/scenario-preview";
const members=[portfolio,margin].map(id=>({kind:"object",id,valid_from:date(-2),valid_until:null}));
await post("/situations",{id:sit,definition:{label:"Инвестиционный сценарий",starts_on:date(-2),members}});
const base={revision:1,as_of:today,through:date(3),changes:[]};
const initial=await post(preview,base);
assert.equal(initial.scenario.market_sources.length,1);
assert.equal(initial.scenario.market_sources[0].id,portfolio);
assert.equal(initial.scenario.market_sources[0].margin.id,margin);
const movement=(day,repay,pay)=>({date:date(day),draw:money(0),repay_principal:money(repay),
    pay_fees:money(pay),capitalize_fees:money(0)});
const amendment={kind:"market",object_id:portfolio,market:{
    baseline:{trades:[],marks:[]},
    alternative:{trades:[trade(1,"sell",30,130,10),trade(2,"buy",10,100,5)],marks:[mark(3,110)]},
    margin:{opening_unpaid_fees:money(0),baseline_movements:[movement(1,0,10)],
        alternative_movements:[movement(1,500,10)],collateral_haircut_percent:"20",stress_drop_percent:"25"}
}};
const request={...base,baseline_token:initial.scenario.baseline_token,amendments:[amendment]};
const before=await get("/export");
const result=await post(preview,request),effect=result.scenario.existing_effects[0],details=effect.details;
const cents=value=>Math.round(Number(value.amount)*100);
assert.equal(details.kind,"market");
assert.equal(cents(effect.cash_delta),238500);
assert.equal(cents(effect.assets_delta),-320000);
assert.equal(cents(effect.debt_delta),-50000);
assert.equal(cents(effect.capital_delta),-31500);
assert.equal(cents(details.margin.baseline.closing_principal),100000);
assert.equal(cents(details.margin.alternative.closing_principal),50000);
assert.equal(cents(details.margin.alternative.closing_unpaid_fees),2000);
assert.equal(cents(details.margin.alternative.stressed_coverage_after_fees),476000);
assert.equal(cents(result.projection.currencies[0].expected.closing),999000);
assert.equal(cents(result.scenario.alternative.currencies[0].expected.closing),1237500);
assert.deepEqual(details.replaced_plan_ids,[plan]);
assert.ok(!result.scenario.alternative_plans.some(row=>row.id===plan));
assert.deepEqual(result.scenario.alternative_plans.map(row=>[row.due_on,Number(row.amount)]).sort(),
    [[date(1),-510],[date(1),3890],[date(2),-1005]].sort());
assert.deepEqual(await get("/export"),before);
const missing=structuredClone(request);missing.amendments[0].market.margin.baseline_movements=[];
await call(preview,422,{cookie,body:missing});
await call(preview,422,{cookie,body:{...request,changes:[{kind:"omit_plan",plan_id:plan}]}});
await call(preview,422,{cookie,body:{...request,amendments:[amendment,amendment]}});
await call(preview,422,{cookie,body:{...request,amendments:[{...amendment,object_id:randomUUID()}]}});
const wrong=structuredClone(request);wrong.amendments[0].market.alternative.trades[0].account="Другой";
await call(preview,422,{cookie,body:wrong});
await call(preview,404,{cookie:other,body:request});
await call(preview,409,{cookie,body:{...request,baseline_token:"stale"}});
const saved=await post(url+"/scenarios",{id:randomUUID(),scenario_revision:0,label:"Результат",request});
assert.deepEqual(saved.result,result);
await valuation(1001);
await call(preview,409,{cookie,body:request});
assert.deepEqual((await get(url+"/scenarios/"+saved.id)).result,result);
await valuation(1000);

// Combined financing and broker scenario on independent cash accounts.
const ordinary=await object("loan","Обычный кредит для CFIN"),ordinaryCash=await object("cash","Счёт обычного кредита");
const ordinaryAccount=(await post("/objects/"+ordinaryCash+"/cash",{revision:1,action:"create",currency:"RUB",
    opening_balance:{date:date(-2),amount:"2000"}})).account_id;
await post("/objects/"+ordinary,{revision:1,label:"Обычный кредит для CFIN",archived:false,
    settings:{type:"dated_loan",loan_origin:"original",balance_on:date(-1),terms:{
        principal:money(1000),annual_percent:"0",issued_on:date(-1),first_payment:date(2),months:2,
        kind:"equal_principal",day_count:"actual_365_fixed",as_of:today}}});
await post("/objects/"+ordinary+"/valuations",{valued_on:today,value:money(1000)});
await post("/objects/"+ordinary+"/schedule",{revision:(await get("/objects/"+ordinary)).revision,
    account_id:ordinaryAccount,starts_on:today});
const jointSit=randomUUID(),jointPath="/situations/"+jointSit,jointPreview=jointPath+"/scenario-preview";
await post("/situations",{id:jointSit,definition:{label:"CFIN и брокер",starts_on:date(-2),
    members:[...members,...[ordinary,ordinaryCash].map(id=>({kind:"object",id,valid_from:date(-2),valid_until:null}))]}});
const jointGroup=randomUUID(),groups=jointPath+"/funding-groups",groupPath=groups+"/"+jointGroup;
await post(groups,{id:jointGroup,group_revision:0,situation_revision:1,label:"CFIN: отдельный кредит",
    members:[{object_id:ordinary,role:"contract",fees:[],fees_complete:true}]});
const fundingRequest={revision:1,as_of:today,amendments:[{object_id:ordinary,prepayments:[
    {date:date(1),amount:money(500),mode:"reduce_term"}]}]};
const fundingReport=await post(groupPath+"/preview",fundingRequest);
const funding={group_id:jointGroup,request:fundingRequest,preview_token:fundingReport.preview_token};
const storedFunding=await post(groupPath+"/calculations",{id:randomUUID(),revision:0,label:"CFIN: досрочный взнос",
    request:fundingRequest,preview_token:fundingReport.preview_token});
const jointBase=await post(jointPreview,base),jointRequest={...base,baseline_token:jointBase.scenario.baseline_token,
    funding,amendments:[amendment]};
const jointBefore=await get("/export");
const joint=await post(jointPreview,jointRequest);
assert.equal(joint.scenario.scope,"cash_and_combined_products");
const close=(projection,id)=>cents(projection.accounts.find(a=>a.id===id).result.expected.closing);
assert.equal(close(joint.projection,ordinaryAccount),150000);
assert.equal(close(joint.scenario.alternative,ordinaryAccount),100000);
assert.equal(close(joint.scenario.alternative,cash),1237500);
assert.deepEqual(joint.scenario.existing_effects,result.scenario.existing_effects);
assert.equal(cents(joint.scenario.funding_effect.effects[0].cash_delta),-50000);
assert.ok(joint.scenario.funding_effect.verified_plan_ids.every(id=>!details.replaced_plan_ids.includes(id)));
assert.deepEqual(await get("/export"),jointBefore);
const jointSaved=await post(jointPath+"/scenarios",{id:randomUUID(),scenario_revision:0,label:"CFIN и маржа",request:jointRequest});
assert.deepEqual(jointSaved.result,joint);
assert.equal(storedFunding.result.preview_token,fundingReport.preview_token);

// Real cabinet: open the same fixed scenario and create an alternative sale
// with the explicitly matched base fee and the same fee in the alternative.
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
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
        await b.navigate(origin+"/cabinet#situations","Boolean(document.querySelector('#object-access')?.getClientRects().length)");
        await submit("#object-access",{mode:"login",login,password});
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Инвестиционный сценарий')","Logged in");
        await run(()=>[...document.querySelectorAll("#cabinet-view-situations section")].find(el=>
            el.querySelector("h3")?.textContent==="Инвестиционный сценарий").querySelector("button").click());
        await wait("Boolean(document.querySelector('#situation-tiles')?.getClientRects().length)","Situation workspace");
        await run(()=>document.querySelector('[data-situation-tile="risks"]').click());
        await wait("Boolean(document.querySelector('#situation-scenario-base')?.getClientRects().length)","Situation open");
        await submit("#situation-scenario-base",{as_of:today,through:date(3),person_id:""});
        await wait("Boolean(document.querySelector('#situation-scenario-edit')?.getClientRects().length)","Baseline loaded");
        await run((portfolio,day)=>{
            const button=(root,text)=>[...root.querySelectorAll("button")].find(el=>el.textContent===text);
            button(document.querySelector("#situation-scenario-edit"),"+ Сравнить портфель и маржу").click();
            const row=document.querySelector("#situation-market-amendments > :last-child");
            const assign=(root,name,value)=>{const f=root.querySelector("[name="+name+"]");f.value=value;f.dispatchEvent(new Event("change",{bubbles:true}));};
            assign(row,"market_object",portfolio);
            function event(key){
                const list=row.querySelector('[data-market-events="'+key+'"]');
                button(list.parentElement,"+ Добавить операцию").click();
                return list.lastElementChild;
            }
            const base=event("margin-baseline"),alt=event("margin-alternative"),sale=event("alternative");
            assign(base,"market_pay","10");assign(alt,"market_pay","10");assign(alt,"market_repay","500");
            assign(sale,"market_kind","sell");assign(sale,"market_symbol","ABC");assign(sale,"market_quantity","30");
            assign(sale,"market_price","130");assign(sale,"market_fee","10");assign(sale,"market_date",day);
        },portfolio,date(1));
        await submit("#situation-scenario-edit",{});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Портфель и маржа: результаты')","Market comparison");
        assert.ok(await run(()=>document.querySelector("#situation-scenario-result").textContent.includes("Эффект изменений существующих продуктов (RUB): 290,00")));
        assert.equal(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true);
        assert.deepEqual(b.errors,[]);
        await b.capture(join(folder,width+"-market-scenario.png"),"#situation-scenario-result");
        await run(()=>[...document.querySelectorAll("#cabinet-view-situations button")].find(el=>el.textContent==="К списку").click());
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('CFIN и брокер')","Combined situation list");
        await run(()=>[...document.querySelectorAll("#cabinet-view-situations section")].find(el=>
            el.querySelector("h3")?.textContent==="CFIN и брокер").querySelector("button").click());
        await wait("Boolean(document.querySelector('#situation-tiles')?.getClientRects().length)","Situation workspace");
        await run(()=>document.querySelector('[data-situation-tile="risks"]').click());
        await wait("Boolean(document.querySelector('#situation-scenario-base')?.getClientRects().length)","Combined situation open");
        await submit("#situation-scenario-base",{as_of:today,through:date(3),person_id:""});
        await wait("Boolean(document.querySelector('[data-scenario-funding-editor]')?.getClientRects().length)","Funding selector");
        const fundingClick=label=>run(label=>[...document.querySelectorAll("[data-scenario-funding-editor] button")].find(el=>el.textContent===label).click(),label);
        await fundingClick("Загрузить группы финансирования");
        await wait("Boolean(document.querySelector('[name=scenario_funding_group]')?.getClientRects().length)","Funding groups loaded");
        await run(id=>{const el=document.querySelector("[name=scenario_funding_group]");el.value=id;el.dispatchEvent(new Event("change",{bubbles:true}));},jointGroup);
        await fundingClick("Найти расчёты группы");
        await wait("Boolean(document.querySelector('[name=scenario_funding_calculation]')?.getClientRects().length)","Funding calculations loaded");
        await run(id=>{const el=document.querySelector("[name=scenario_funding_calculation]");el.value=id;el.dispatchEvent(new Event("change",{bubbles:true}));},storedFunding.id);
        await fundingClick("Подключить расчёт");
        await wait("document.querySelector('[data-scenario-funding-editor]').textContent.includes('Подключён: CFIN: досрочный взнос')","Saved CFIN attached");
        await submit("#situation-scenario-edit",{});
        await wait("Boolean(document.querySelector('[data-scenario-funding-result]')?.getClientRects().length)","Funding applied to cash forecast");
        assert.equal(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true);
        assert.deepEqual(b.errors,[]);
        await b.capture(join(folder,width+"-cfin-scenario-composition.png"),"#situation-scenario-result");
    }finally{await b.close();}
}
console.log("Market scenarios: exact gross cash replacement, fee and debt conservation, position delta, saved history, stale and ownership guards, 375/1440 browser PASS");
