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
const login="integrated-"+randomUUID().slice(0,12),password="integrated situation fixture password";
const register=login=>call("/register",201,{body:{login,password}});
const cookie=(await register(login)).cookie,other=(await register(login+"-other")).cookie;
const get=async path=>(await call(path,200,{cookie})).data;
const post=async(path,body)=>(await call(path,200,{cookie,body})).data;
const me=(await get("/people"))[0].id;
const a=(await post("/people",{label:"Участник А"})).id,b=(await post("/people",{label:"Участник Б"})).id;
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
async function cashObject(label,amount,currency){
    const id=await object("cash",label);
    const result=await post("/objects/"+id+"/cash",{revision:1,action:"create",currency,
        opening_balance:{date:date(-2),amount:String(amount)}});
    return {id,cash:result.account_id};
}
const main=await cashObject("Счёт заёмщика",50000,"RUB"),usd=await cashObject("Валютный резерв",777,"USD");
const broker=await account("cash","Брокер"),equity=await account("equity","Начальный капитал");
const portfolio=await object("portfolio","Портфель"),portfolioId=randomUUID();
const trade=(day,kind,quantity,price,fee=0)=>({date:date(day),account:"Брокер",instrument:"ABC",kind,
    quantity:String(quantity),price:money(price),fee:money(fee)});
const mark=(day,price)=>({date:date(day),instrument:"ABC",price:money(price)});
await post("/portfolios",{id:portfolioId,label:"Портфель",input:{as_of:today,trades:[trade(-1,"buy",100,100)],marks:[mark(0,120)]}});
await post("/objects/"+portfolio+"/portfolio",{portfolio_id:portfolioId});
await post("/operations",{id:randomUUID(),happened_on:date(-2),label:"Пополнение",entries:[
    {account_id:broker,amount:"20000"},{account_id:equity,amount:"-20000"}]});
await post("/portfolios/"+portfolioId+"/ledger/0/posting",{id:randomUUID(),revision:1,cash_account_id:broker});
const margin=(await post("/objects/"+portfolio+"/margins",{broker_account:"Брокер",currency:"RUB"})).id;
const tariff={effective_from:date(-1),free_limit:money(0),charge_on_excess:false,day_basis:365,charge_weekends:true,
    tiers:[{from_debt:money(0),charge:{by:"fixed_per_day",value:money(10)}}]};
await post("/objects/"+margin,{revision:1,label:"Маржинальный долг",archived:false,
    settings:{type:"margin",terms:{start:date(-1),end:today,currency:"RUB",
        balances:[{date:date(-1),debt:money(1000)}],tariffs:[tariff],collateral:[]}}});
const valuation=(id,amount)=>post("/objects/"+id+"/valuations",{valued_on:today,value:money(amount)});
await valuation(margin,1000);
const property=await object("property","Заложенная недвижимость"),bank=await object("mortgage","Банк по ипотеке");
await valuation(property,20000);
const regular=await object("loan","Обычный кредит");
await post("/objects/"+regular,{revision:1,label:"Обычный кредит",archived:false,settings:{type:"dated_loan",
    loan_origin:"statement",balance_on:date(-2),terms:{principal:money(6000),annual_percent:"0",
        issued_on:date(-2),first_payment:date(1),months:3,kind:"equal_principal",day_count:"actual_365_fixed",as_of:today}}});
await valuation(regular,6000);
await post("/objects/"+regular+"/schedule",{revision:(await get("/objects/"+regular)).revision,
    account_id:main.cash,starts_on:today});
const dist=randomUUID();
await post("/distributed-loans",{id:dist,bank_object_id:bank,label:"Распределённая ипотека",terms:{
    owner:{owner_id:me,loan:{principal:money(10000),shares:[{participant_id:a,principal:money(6000)},{participant_id:b,principal:money(4000)}],
        annual_percent:"0",balance_on:today,as_of:today,day_count:"actual_365_fixed",payments:[]},advances:[],reimbursements:[]},movements:[]}});
const plan=async(account_id,day,amount,label)=>(await post("/plans",{account_id,due_on:date(day),amount:String(amount),label})).ids[0];
const feePlan=await plan(broker,1,-10,"Маржа: оплата начисления");
const receiptPlan=await plan(main.cash,1,1500,"Взносы участников"),bankPlan=await plan(main.cash,1,-1500,"Платёж по ипотеке");
const sit=randomUUID(),url="/situations/"+sit,preview=url+"/scenario-preview";
const member=(kind,id)=>({kind,id,valid_from:date(-2),valid_until:null});
await post("/situations",{id:sit,definition:{label:"Сквозной финансовый сценарий",starts_on:date(-2),
    members:[...[main.id,usd.id,portfolio,margin,property,bank,regular].map(id=>member("object",id)),
        member("person",a),member("person",b),member("distributed_loan",dist)],
    links:[{id:randomUUID(),kind:"collateral",from_kind:"object",from_id:property,to_kind:"object",to_id:bank,
        valid_from:date(-2),valid_until:null,note:"Обеспечение ипотеки"}]}});
const base={revision:1,as_of:today,through:date(3),changes:[]};
const initial=await post(preview,base);
assert.equal(initial.scenario.market_sources[0].id,portfolio);
assert.equal(initial.scenario.distributed_sources[0].id,dist);
assert.ok(initial.scenario.existing_sources.some(x=>x.id===property&&x.sale_blocked));
const movement=(day,repay,pay)=>({date:date(day),draw:money(0),repay_principal:money(repay),
    pay_fees:money(pay),capitalize_fees:money(0)});
const market={kind:"market",object_id:portfolio,market:{baseline:{trades:[],marks:[]},
    alternative:{trades:[trade(1,"sell",30,130,10),trade(2,"buy",10,100,5)],marks:[mark(3,110)]},
    margin:{opening_unpaid_fees:money(0),baseline_movements:[movement(1,0,10)],
        alternative_movements:[movement(1,500,10)],collateral_haircut_percent:"20",stress_drop_percent:"25"}}};
const day=date(1),receipts=[{id:randomUUID(),participant_id:a,date:day,kind:"receipt",amount:money(1000)},
    {id:randomUUID(),participant_id:b,date:day,kind:"receipt",amount:money(500)}];
const funding=[{participant_id:a,amount:money(1000)},{participant_id:b,amount:money(500)}];
const step={date:day,receipts,payment:{date:day,owner_funding:money(0),participant_funding:funding}};
const alt={...step,payment:{...step.payment,owner_funding:money(500)}};
const refiDate=date(2);
const distributed={loan_id:dist,account_id:main.cash,baseline_plan_ids:[receiptPlan,bankPlan],baseline:[step],
    alternative:[alt,{date:refiDate,refinance:{refinance_on:refiDate,horizon:date(3),quoted_payoff:money(8000),
        new_annual_percent:"0",new_day_count:"actual_365_fixed",owner_cash_fee:money(100)}}],
    recovery_stress:[{participant_id:a,recovery_bps:5000},{participant_id:b,recovery_bps:5000}]};
const request={...base,baseline_token:initial.scenario.baseline_token,
    changes:[{kind:"transfer",id:randomUUID(),from_account_id:main.cash,to_account_id:broker,date:date(3),amount:money(1000),label:"Пополнение брокера"}],
    products:[{kind:"asset_purchase",id:randomUUID(),account_id:main.cash,label:"Новый актив",purchase_on:date(2),cost:money(1000),horizon_value:money(1500)}],
    amendments:[market,{kind:"loan",object_id:regular,prepayments:[{date:date(2),amount:money(1000),mode:"reduce_payment"}]},
        {kind:"property",object_id:property,horizon_value:money(19000)}],distributed_amendments:[distributed]};
const before=await get("/export"),beforeBalance=await get(url+"/balance?revision=1&on="+today);
const result=await post(preview,request),s=result.scenario;
const cents=value=>Math.round(Number(value.amount)*100);
const eq=(value,expected)=>assert.equal(cents(value),expected);
const cashAt=(projection,id)=>projection.accounts.find(x=>x.id===id).result.expected;
const currencyAt=(projection,c)=>projection.currencies.find(x=>x.expected.opening.currency===c).expected;
assert.deepEqual(result.projection,initial.projection);
eq(cashAt(result.projection,main.cash).closing,4800000);
eq(cashAt(result.projection,broker).closing,999000);
eq(currencyAt(result.projection,"RUB").closing,5799000);
eq(cashAt(s.alternative,main.cash).closing,4440000);
eq(cashAt(s.alternative,broker).closing,1337500);
eq(currencyAt(s.alternative,"RUB").closing,5777500);
eq(currencyAt(s.alternative,"USD").closing,77700);
eq(currencyAt(s.alternative,"RUB").reserve,150000);
const m=s.existing_effects.find(row=>row.object_id===portfolio),d=s.distributed_effects[0];
eq(m.capital_delta,-31500);eq(m.details.margin.alternative.stressed_coverage_after_fees,476000);
eq(s.existing_effects.find(row=>row.object_id===regular).capital_delta,0);
eq(s.existing_effects.find(row=>row.object_id===property).capital_delta,-100000);
eq(s.existing_totals.find(row=>row.currency==="RUB").capital_delta,-131500);
eq(s.products[0].capital_effect,50000);
eq(d.cash_delta,-60000);eq(d.alternative.bank_principal,800000);eq(d.alternative.personal_claims,50000);
eq(d.alternative.receivables,850000);eq(d.credit_risk.alternative.impairment,425000);
eq(d.capital_delta,-10000);eq(d.credit_risk.capital_delta_under_same_assumptions,-10000);
assert.equal(cents(s.existing_totals[0].capital_delta)+cents(s.products[0].capital_effect)+cents(d.capital_delta),-91500);
assert.ok(!s.alternative_plans.some(row=>[feePlan,receiptPlan,bankPlan].includes(row.id)));
assert.equal(s.transfers.length,1);
assert.deepEqual(s.alternative_plans.filter(p=>p.due_on===refiDate&&p.label.startsWith("Распределённая ипотека ·")).map(p=>Number(p.amount)),[-100]);
const incoming=s.alternative_plans.find(p=>p.due_on===day&&p.label.startsWith("Распределённая ипотека ·")&&Number(p.amount)===1500);
const outgoing=s.alternative_plans.find(p=>p.due_on===day&&p.label.startsWith("Распределённая ипотека ·")&&Number(p.amount)===-2000);
assert.ok(incoming&&outgoing);
const stressCase={label:"Участник не платит",receipt_plan_ids:[incoming.id],expense_plan_ids:[outgoing.id],
    receipt_cut_bps:5000,receipt_delay_days:5,expense_increase_bps:1000};
const stressedRequest={...request,stress_cases:[stressCase]};
const stressed=await post(preview,stressedRequest),risk=stressed.scenario.stress_cases[0];
eq(risk.cash_effects[0].lost_receipts,75000);eq(risk.cash_effects[0].deferred_receipts,75000);
eq(risk.cash_effects[0].extra_expenses,20000);eq(risk.cash_effects[0].closing_cash_delta,-170000);
eq(currencyAt(risk.projection,"RUB").closing,5607500);eq(currencyAt(risk.projection,"USD").closing,77700);
eq(cashAt(risk.projection,main.cash).closing,4270000);
assert.deepEqual(stressed.scenario.alternative,s.alternative);
assert.deepEqual(stressed.scenario.distributed_effects,s.distributed_effects);
assert.deepEqual(await get("/export"),before);
assert.deepEqual(await get(url+"/balance?revision=1&on="+today),beforeBalance);
await call(preview,404,{cookie:other,body:stressedRequest});
await call(preview,422,{cookie,body:{...stressedRequest,stress_cases:[{...stressCase,receipt_plan_ids:[receiptPlan]}]}});
const saved=await post(url+"/scenarios",{id:randomUUID(),scenario_revision:0,label:"Полный вариант",request:stressedRequest});
assert.deepEqual(saved.result,stressed);
assert.deepEqual((await get(url+"/scenarios/"+saved.id)).result,stressed);
assert.equal(saved.calculation_version,"sit-10-v1");
await valuation(property,20001);
await call(preview,409,{cookie,body:stressedRequest});
assert.deepEqual((await get(url+"/scenarios/"+saved.id)).result,stressed);
await valuation(property,20000);

const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
    const idle="document.querySelector('#cabinet-view-situations')?.getAttribute('aria-busy')!=='true'";
    const wait=(expression,description)=>b.wait(expression+" && "+idle,description);
    const click=(selector,label=null)=>run((selector,label)=>{
        const el=[...document.querySelectorAll(selector)].find(e=>label===null||e.textContent===label);
        if(!el?.getClientRects().length||el.disabled)throw Error("Unavailable: "+selector+" "+label);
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
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Сквозной финансовый сценарий')","Logged in");
        await run(()=>[...document.querySelectorAll("#cabinet-view-situations section")].find(el=>
            el.querySelector("h3")?.textContent==="Сквозной финансовый сценарий").querySelector("button").click());
        await wait("Boolean(document.querySelector('#situation-tiles')?.getClientRects().length)","Situation workspace");
        await run(()=>document.querySelector('[data-situation-tile="structure"]').click());
        await wait(visible("#situation-graph"),"Graph");
        assert.ok(await run(()=>document.querySelector("#situation-graph").textContent.includes("экономических связей: 1")));
        const geometry=await run(()=>{
            const frame=document.querySelector("#situation-graph-frame"),graph=frame.querySelector("svg");
            const bounds=frame.getBoundingClientRect();
            const visible=[...graph.querySelectorAll("[data-graph-node]")].every(node=>{
                const r=node.getBoundingClientRect();return r.left>=bounds.left-1&&r.right<=bounds.right+1;
            });
            return {layout:graph.dataset.graphLayout,visible,scrolls:frame.scrollWidth>frame.clientWidth+1};
        });
        assert.equal(geometry.layout,width===375?"compact":"wide");
        assert.equal(geometry.visible,true,"Graph nodes fit horizontally");
        assert.equal(geometry.scrolls,false,"Graph does not need horizontal scrolling");
        await b.capture(join(folder,width+"-integrated-graph.png"),"#situation-graph");
        await click('[data-situation-tile="risks"]');
        await wait(visible("#situation-scenario-base"),"Risks and scenarios");
        await click("#situation-saved-scenarios button","Обновить список вариантов");
        await wait(visible('[data-saved-scenario="'+saved.id+'"]'),"Saved combined scenario");
        await click('[data-saved-scenario="'+saved.id+'"] button',"Открыть сохранённый вариант");
        await wait("document.querySelector('#situation-saved-detail').textContent.includes('Стресс-результат: Участник не платит')","Saved integrated results");
        assert.ok(await run(()=>["Портфель и маржа: результаты","Риск невозврата требований","Рефинансирование"].every(text=>
            document.querySelector("#situation-saved-detail").textContent.includes(text))));
        const tables=await run(()=>{
            const cells=[...document.querySelectorAll("#situation-saved-detail td.data")].filter(cell=>cell.getClientRects().length);
            return {count:cells.length,complete:cells.every(cell=>getComputedStyle(cell).whiteSpace==="nowrap"&&cell.scrollWidth<=cell.clientWidth+1),
                wide:[...document.querySelectorAll("#situation-saved-detail .scroll")].some(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1)};
        });
        assert.ok(tables.count>0);
        assert.equal(tables.complete,true,"Whole money and date cells");
        if(width===375)assert.equal(tables.wide,true,"Wide results scroll locally");
        await b.capture(join(folder,width+"-integrated-saved.png"),"#situation-saved-detail");
        await run(()=>{
            const detail=[...document.querySelectorAll("#situation-saved-detail details")].find(el=>
                el.querySelector("summary")?.textContent.includes("Портфель и маржа: результаты"));
            detail.open=true;detail.dataset.reviewMarket="";
        });
        await b.capture(join(folder,width+"-integrated-market-detail.png"),"[data-review-market]");
        await b.capture(join(folder,width+"-integrated-saved-stress.png"),"#situation-saved-detail [data-stress-result]");
        await submit("#situation-scenario-base",{as_of:today,through:date(3),person_id:""});
        await wait(visible("#situation-scenario-edit"),"Scenario basis");
        await submit("#situation-scenario-edit",{});
        await wait(visible("#situation-stress-variant"),"Stress controls on calculated variant");
        await click("#situation-stress-variant button","+ Добавить стресс-вариант");
        await run(id=>{
            const check=[...document.querySelectorAll("#situation-stress-variant [data-stress-direction]")].find(el=>el.value===id);
            check.checked=true;check.dispatchEvent(new Event("change",{bubbles:true}));
        },receiptPlan);
        await submit("#situation-stress-variant",{stress_label:"Проверка из кабинета",stress_cut:"100",stress_delay:"0",stress_increase:"0"});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Стресс-результат: Проверка из кабинета')","Alternative stress computed");
        await wait(visible("#situation-scenario-save"),"Stress save controls");
        assert.equal(await run(()=>document.querySelector("#situation-scenario-save button[type=submit]").disabled),false);
        await b.capture(join(folder,width+"-integrated-stress.png"),"#situation-scenario-result [data-stress-result]");
        await submit("#situation-scenario-save",{saved_id:"",label:"UI стресс "+width});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Сохранён вариант')","Stress saved");
        assert.equal(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true);
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}
assert.deepEqual((await get(url+"/scenarios/"+saved.id)).result,stressed);
assert.equal((await get("/distributed-loans/"+dist)).revision,1);
console.log("Integrated situation: exact mixed products, two currencies, transfer, refinance, recovery, stress of generated plans, immutable history, full cabinet path PASS");
