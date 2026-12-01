import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"inst-"+randomUUID().slice(0,12),password:"instrument fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const self=(await call("/people",200,{cookie})).data[0].id;
const cash=(await call("/accounts",200,{cookie,body:{label:"Счёт",kind:"cash",currency:"RUB",person_id:self}})).data.id;
const money=amount=>({amount:String(amount),currency:"RUB"});
async function create(kind,settings){
    const id=randomUUID();
    await call("/objects",200,{cookie,body:{id,kind,label:kind}});
    if(settings)await call("/objects/"+id,200,{cookie,body:{revision:1,label:kind,archived:false,settings}});
    return id;
}
const card=await create("credit_card",{type:"manual_debt",currency:"RUB",limit:"100000",annual_percent:"20",minimum_payment:"1000",due_on:"2020-02-01"});
const cardRow=(await call("/objects/"+card,200,{cookie})).data;
assert.equal(cardRow.result.type,"manual_debt");
await call("/objects/"+card,422,{cookie,body:{revision:2,label:"card",archived:false,settings:{type:"manual_debt",currency:"RUB",limit:"-1"}}});
const payment={id:randomUUID(),account_id:cash,date:"2020-02-01",label:"Платёж",amount:"-1000",kind:"planned",occurrences:1};
await call("/objects/"+card+"/movements",200,{cookie,body:payment});
await call("/objects/"+card+"/movements",422,{cookie,body:{...payment,id:randomUUID(),kind:"actual"}});
const loan=await create("loan",{type:"loan",balance_on:"2020-01-01",terms:{principal:money(2000),annual_percent:"0",first_payment:"2020-02-01",months:2,kind:"annuity"}});
const bind={revision:2,account_id:cash,starts_on:"2020-02-01"};
const manual=(await call("/objects/"+loan+"/movements",200,{cookie,body:{...payment,id:randomUUID()}})).data.ids[0];
await call("/objects/"+loan+"/schedule",422,{cookie,body:bind});
await call("/objects/"+loan+"/movements/planned/"+manual+"/remove",200,{cookie,body:{}});
await call("/objects/"+loan+"/schedule",200,{cookie,body:bind});
await call("/objects/"+loan+"/movements",422,{cookie,body:{...payment,id:randomUUID()}});
await call("/objects",422,{cookie,body:{id:randomUUID(),kind:"margin",label:"Отдельная маржа"}});
const portfolio=await create("portfolio");
const id=(await call("/objects/"+portfolio+"/portfolio",200,{cookie,body:{portfolio_id:null}})).data.portfolio_id;
assert.equal((await call("/objects/"+portfolio+"/portfolio",200,{cookie,body:{portfolio_id:null}})).data.portfolio_id,id);
await call("/objects/"+portfolio+"/portfolio",404,{cookie:other});
const second=await create("portfolio");
await call("/objects/"+second+"/portfolio",409,{cookie,body:{portfolio_id:id}});
const input={as_of:"2020-02-01",trades:[{date:"2020-01-01",account:"Брокер",instrument:"ABC",kind:"buy",quantity:"2",price:money(100),fee:money(0)}],marks:[{date:"2020-02-01",instrument:"ABC",price:money(120)}]};
await call("/portfolios",200,{cookie,body:{id,revision:1,label:"Портфель",input}});
const linked=(await call("/objects/"+portfolio+"/portfolio",200,{cookie})).data.portfolio;
assert.equal(Number(linked.result.valued_market_by_currency.RUB.amount),240);
const marginsPath="/objects/"+portfolio+"/margins";
const createMargin={broker_account:"Брокер",currency:"RUB"};
await call(marginsPath,422,{cookie,body:{...createMargin,broker_account:"Нет счёта"}});
await call(marginsPath,404,{cookie:other,body:createMargin});
const margin=(await call(marginsPath,200,{cookie,body:createMargin})).data.id;
assert.equal((await call(marginsPath,200,{cookie,body:createMargin})).data.id,margin);
assert.equal((await call(marginsPath,200,{cookie})).data.margins.length,1);
assert.ok(!(await call("/objects",200,{cookie})).data.objects.some(o=>o.id===margin));
const marginSettings={type:"margin",terms:{start:"2020-01-01",end:"2020-01-02",currency:"RUB",
    balances:[{date:"2020-01-01",debt:money(100)}],
    tariffs:[{effective_from:"2020-01-01",free_limit:money(0),charge_on_excess:false,day_basis:365,charge_weekends:true,
    tiers:[{from_debt:money(0),charge:{by:"fixed_per_day",value:money(10)}}]}]}};
await call("/objects/"+margin,200,{cookie,body:{revision:1,label:"Маржа",archived:false,settings:marginSettings}});
const marginRow=(await call("/objects/"+margin,200,{cookie})).data;
assert.equal(Number(marginRow.result.value.total.amount),20);
assert.equal(marginRow.result.value.coverage,null);
assert.equal(marginRow.margin_link.portfolio_object_id,portfolio);
assert.equal(marginRow.margin_link.broker_account,"Брокер");
const incomplete=(await call("/summary?date=2020-02-01",200,{cookie})).data;
assert.equal(incomplete.details.find(d=>d.id===margin).value,null);
await call("/objects/"+margin+"/valuations",422,{cookie,body:{valued_on:"2020-02-01",value:{amount:"100",currency:"USD"}}});
await call("/objects/"+margin+"/valuations",200,{cookie,body:{valued_on:"2020-02-01",value:money(100)}});
const mom=(await call("/people",200,{cookie,body:{label:"Мама"}})).data.id;
await call("/objects/"+portfolio+"/ownership",200,{cookie,body:{revision:1,effective_on:"2020-01-01",
    contract_person_id:self,flow_person_id:self,shares:[{person_id:self,share_bps:3000},{person_id:mom,share_bps:7000}]}});
const personal=(await call("/summary?date=2020-02-01&person_id="+self,200,{cookie})).data;
assert.equal(Number(personal.details.find(d=>d.id===portfolio).allocated.amount),72);
assert.equal(Number(personal.details.find(d=>d.id===margin).allocated.amount),30);
await call("/objects/"+margin+"/ownership",422,{cookie,body:{revision:2,effective_on:"2020-01-01",contract_person_id:self,flow_person_id:self,shares:[{person_id:self,share_bps:10000}]}});
await call("/objects/"+portfolio,422,{cookie,body:{revision:2,label:"portfolio",archived:true,settings:null}});
await call("/objects/"+margin,422,{cookie,body:{revision:2,label:"Маржа",archived:true,settings:marginSettings}});
await call("/portfolios",422,{cookie,body:{id,revision:2,label:"Портфель",input:{...input,trades:input.trades.map(t=>({...t,account:"Другой счёт"}))}}});
assert.equal((await call("/export",200,{cookie})).data.margin_links.length,1);
const summary=(await call("/summary?date=2020-02-01",200,{cookie})).data;
assert.equal(Number(summary.details.find(d=>d.id===portfolio).value.amount),240);
assert.equal(summary.details.filter(d=>d.id===portfolio).length,1);
assert.equal(Number(summary.details.find(d=>d.id===margin).value.amount),100);
assert.equal(summary.details.filter(d=>d.id===margin).length,1);
assert.ok((await call("/objects",200,{cookie})).data.objects.find(o=>o.id===portfolio).configured);
assert.equal((await call("/export",200,{cookie})).data.portfolio_objects.length,1);
console.log("Manual card schedules, automatic/manual exclusion, margin calculations, unique portfolio link and portfolio valuation passed.");
