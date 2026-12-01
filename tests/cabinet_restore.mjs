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
const property="487a4721-b149-4c91-be0b-9a7efebda6ac";
const portfolio="a546d471-d78d-4649-9b41-8ce22215a1ba";
const portfolioObject="b41865d3-df2a-4803-813d-e8f8a75048cd";
const purchase="ab72c6e7-b02c-46c7-9897-d2941cb7ce3a";
const strategies="/object-strategies";
const money=amount=>({currency:"RUB",amount});

async function call(path,status,{body,cookie}={}){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const response=await fetch(origin+"/api/v1/cabinet"+path,{method:body===undefined?"GET":"POST",
        headers,body:body===undefined?undefined:JSON.stringify(body)});
    assert.equal(response.status,status,path);
    return {
        data:await response.json(),
        cookie:response.headers.get("set-cookie")?.split(";")[0],
    };
}

async function seed(){
    const {cookie}=await call("/register",201,{body:{login:owner,password}});
    await call("/register",201,{body:{login:other,password}});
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
    await seedValuations(cookie,account);
}

async function seedValuations(cookie,account){
    const send=async(path,body)=>(await call(path,200,{cookie,body})).data;
    await send("/objects",{id:property,kind:"property",label:"Недвижимость для восстановления"});
    await send("/objects/"+property+"/valuations",{valued_on:"2024-02-28",value:money("99.99")});
    await send("/objects/"+property+"/valuations",{valued_on:date,value:money("100.01")});
    await send("/portfolios",{id:portfolio,label:"Портфель для восстановления",input:{as_of:date,
        trades:[{date,account:"Брокер",instrument:"FIXTURE",kind:"buy",quantity:"2",
            price:money("8.00"),fee:money("1.01")}],
        marks:[{date,instrument:"FIXTURE",price:money("12.01")}]}});
    await send("/objects",{id:portfolioObject,kind:"portfolio",label:"Сверенный портфель"});
    await send("/objects/"+portfolioObject+"/portfolio",{portfolio_id:portfolio});
    const add=async(kind,label)=>(await send("/accounts",{kind,label,currency:"RUB"})).id;
    const equity=await add("equity","Пополнение для сделки"), asset=await add("asset","Бумаги для сделки");
    await send("/operations",{id:randomUUID(),happened_on:date,label:"Пополнение для сделки",
        entries:[{account_id:account,amount:"17.01"},{account_id:equity,amount:"-17.01"}]});
    await send("/operations",{id:purchase,happened_on:date,label:"Покупка с комиссией",
        entries:[{account_id:account,amount:"-17.01"},{account_id:asset,amount:"17.01"}]});
    await send("/portfolios/"+portfolio+"/ledger/0",{revision:1,operation_id:purchase,cash_account_id:account});
}

async function verify(){
    const login=async name=>(await call("/login",200,{body:{login:name,password}})).cookie;
    const cookie=await login(owner);
    const accounts=(await call("/accounts",200,{cookie})).data.filter(row=>row.kind==="cash");
    assert.equal(accounts.length,1);
    assert.equal(accounts[0].balance,"12345.67");
    const objectPath="/objects/"+object+"/movements";
    const record=(await call(objectPath+"?from="+date+"&through="+date,200,{cookie})).data.rows[0];
    assert.equal(record.label,label);
    assert.equal(record.amount,"12345.67");
    assert.equal(record.account_id,accounts[0].id);
    const saved=(await call("/export",200,{cookie})).data;
    assert.equal(saved.operations.length,3);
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
    assert.equal(saved.object_strategies[0].id,strategyId);
    assert.deepEqual(saved.object_strategies[0].snapshot.object_revisions,{loan:2,deposit:2});
    await call(strategyPath,404,{cookie:otherCookie});
    const ledgerPath="/portfolios/"+portfolio+"/ledger";
    const reconciled=(await call(ledgerPath,200,{cookie})).data.trades[0];
    assert.equal(reconciled.cash_change.amount,"-17.01");
    assert.equal(reconciled.linked.operation_id,purchase);
    assert.equal(saved.portfolio_ledger_links[0].link_id,reconciled.linked.link_id);
    const report=async on=>(await call("/summary?date="+on,200,{cookie})).data;
    const value=(summary,id)=>summary.details.find(item=>item.id===id).value.amount;
    assert.equal(value(await report("2024-02-28"),property),"99.99");
    const current=await report(date);
    assert.equal(value(current,property),"100.01");
    assert.equal(value(current,portfolioObject),"24.02");
    await call(ledgerPath,404,{cookie:otherCookie});
}

const action=process.argv[2];
assert.ok(action==="seed"||action==="verify");
await (action==="seed"?seed():verify());
console.log(action==="seed"?"Synthetic cabinet prepared for backup."
    :"Restored PostgreSQL: login, exact balances, valuations, portfolio reconciliation, strategy, export and isolation passed.");
