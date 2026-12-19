import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const now=new Date(),day=offset=>new Date(now.getTime()+offset*86400000).toISOString().slice(0,10);
const today=day(0), decision=day(1);
const monthEnd=(date,offset)=>new Date(Date.UTC(Number(date.slice(0,4)),Number(date.slice(5,7))+offset,0)).toISOString().slice(0,10);
const horizon=monthEnd(decision,1), firstMonth=monthEnd(decision,0);
const money=amount=>({currency:"RUB",amount:String(amount)});
function cents(money){
    const value=String(money.amount);
    const [whole,fraction=""]=value.split(".");
    return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"))*(value.startsWith("-")?-1n:1n);
}
async function call(path,status,{body,cookie}={}){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch(origin+"/api/v1/cabinet"+path,{method:body===undefined?"GET":"POST",
        headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,path+" "+JSON.stringify(data).slice(0,400));
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=async()=>(await call("/register",201,{body:{login:"strategy-interest-"+randomUUID().slice(0,12),password:"synthetic strategy interest password"}})).cookie;
const cookie=await register(),other=await register();
const send=async(path,body,status=200,session=cookie)=>(await call(path,status,{body,cookie:session})).data;
const get=async(path,status=200,session=cookie)=>(await call(path,status,{cookie:session})).data;
const account=(await send("/accounts",{kind:"cash",label:"Источник накоплений",currency:"RUB"})).id;
const payout=(await send("/accounts",{kind:"cash",label:"Получатель выплаты",currency:"RUB"})).id;
const equity=(await send("/accounts",{kind:"equity",label:"Начальный капитал",currency:"RUB"})).id;
await send("/operations",{id:randomUUID(),happened_on:today,label:"Исходные деньги",entries:[
    {account_id:account,amount:"36500.00"},{account_id:equity,amount:"-36500.00"}]});
async function create(kind,label,settings){
    const id=randomUUID();
    await send("/objects",{id,kind,label});
    if(settings)await send("/objects/"+id,{revision:1,label,archived:false,settings});
    return id;
}
const loan=await create("loan","Договор для сравнения",{type:"dated_loan",balance_on:today,loan_origin:"original",
    terms:{principal:money("12000"),annual_percent:"0",issued_on:today,first_payment:day(90),months:12,kind:"annuity",day_count:"actual_365_fixed"}});
const deposit=await create("deposit","Шаблон вклада",{type:"deposit",terms:{principal:money("100"),annual_percent:"0",
    start:today,maturity:day(120),payment:"at_maturity",day_count:"actual_365_fixed"}});
const savings=await create("savings","Действующие накопления");
const savingsPath="/objects/"+savings+"/daily-savings";
const terms={balance_on:today,annual_percent:"36.5",day_count:"actual_365_fixed",payment:"monthly_capitalization"};
await send(savingsPath,{revision:1,account_id:account,terms});
const path="/object-strategies";
const selection={loan,deposit,account,horizon,allocation:"3650",reserve:"0"};
const snapshot=await get("/export");
const without=await send(path,selection);
const result=await send(path,{...selection,include_savings_interest:true});
assert.equal(without.calculation_version,"saved-strategy-v1");
assert.equal(result.calculation_version,"saved-strategy-v5");
assert.equal(result.savings_sources[0].object_id,savings);

// Independent integer oracle: 36.5% / 365 = 1/1000 per day.
// Accumulate exact cent-numerators, round only at month end, and credit
// after that day's ordinary movements. No FIRE interest implementation is reused.
function oracle(variant,capitalization,manualDates=new Set()){
    let balance=3650000n,numerator=0n,added=0n;
    const source=variant.account_forecasts?.[0]??variant.forecast;
    const events=new Map(source.days.map(row=>[row.date,row.events]));
    const credits=[];
    for(let d=new Date(decision+"T00:00:00Z");d.toISOString().slice(0,10)<=horizon;d.setUTCDate(d.getUTCDate()+1)){
        const date=d.toISOString().slice(0,10);
        numerator+=balance;
        for(const event of events.get(date)??[])balance+=(event.direction==="in"?1n:-1n)*cents(event.amount);
        if(date!==monthEnd(date,0))continue;
        const interest=(numerator+500n)/1000n;
        const manual=manualDates.has(date);
        credits.push({date,interest,manual});
        if(!manual){
            added+=interest;
            if(capitalization)balance+=interest;
        }
        numerator=0n;
    }
    return {added,credits,pending:(numerator+500n)/1000n};
}
function verify(result,without,capitalization,manualDates){
    assert.equal(result.variants.length,without.variants.length);
    for(let i=0;i<result.variants.length;i++){
        const expected=oracle(without.variants[i],capitalization,manualDates);
        const row=result.variants[i],interest=row.savings[0];
        assert.equal(interest.error,undefined);
        assert.equal(cents(interest.added_interest),expected.added);
        assert.equal(cents(interest.pending_interest),expected.pending);
        assert.deepEqual(interest.credits.map(x=>({date:x.date,interest:cents(x.interest),manual:x.manual_plan})),expected.credits);
        assert.equal(cents(row.cash),cents(without.variants[i].cash)+expected.added);
        assert.equal(cents(row.net),cents(without.variants[i].net)+expected.added);
        assert.deepEqual(row.debt,without.variants[i].debt);
        assert.deepEqual(row.locked_deposit,without.variants[i].locked_deposit);
    }
}
verify(result,without,true);
assert.ok(cents(result.variants[0].savings[0].added_interest)>cents(result.variants[3].savings[0].added_interest));
assert.deepEqual(await get("/export"),snapshot);
const save_id=randomUUID();
const saved=await send(path,{...selection,include_savings_interest:true,save_id,save_label:"Капитализация"});
const historical=await get(path+"/saved/"+save_id);
assert.deepEqual(historical.result.variants,saved.variants);
await get(path+"/saved/"+save_id,404,other);
await send(savingsPath,{revision:2,account_id:account,terms:{...terms,payment:"monthly_payout",payout_account_id:payout,include_interest_in_calendar:true}});
await send(path,{...selection,include_savings_interest:true},422);
const external={...selection,extra_accounts:[payout]};
const manual={date:firstMonth,from_account:account,to_account:payout,amount:"3650"};
const transfers={...external,transfers:[manual]};
const noInterest=await send(path,transfers);
const withInterest=await send(path,{...transfers,include_savings_interest:true});
verify(withInterest,noInterest,false);
for(let i=0;i<withInterest.variants.length;i++){
    const row=withInterest.variants[i];
    assert.equal(cents(row.account_forecasts[0].closing.RUB),cents(noInterest.variants[i].account_forecasts[0].closing.RUB));
    assert.equal(cents(row.account_forecasts[1].closing.RUB),cents(noInterest.variants[i].account_forecasts[1].closing.RUB)+cents(row.savings[0].added_interest));
    assert.equal(row.savings[0].credits[0].manual_plan,false);
}
await send("/plans",{account_id:payout,due_on:firstMonth,label:"Зарплата",amount:"1000"});
const salaryWithout=await send(path,transfers);
const salaryWith=await send(path,{...transfers,include_savings_interest:true});
verify(salaryWith,salaryWithout,false);
await send("/plans",{account_id:payout,due_on:firstMonth,label:"Ручная выплата процентов",amount:"20.01",savings_interest_for:account});
const manualBefore=await get("/export");
const manualWithout=await send(path,transfers);
const manualWith=await send(path,{...transfers,include_savings_interest:true});
verify(manualWith,manualWithout,false,new Set([firstMonth]));
assert.equal(manualWith.variants[0].savings[0].credits[0].manual_plan,true);
assert.deepEqual(await get("/export"),manualBefore);
const excessive=await send(path,{...external,include_savings_interest:true,transfers:[{...manual,date:decision,amount:"36500.01"}]});
assert.ok(excessive.variants[0].savings[0].error);
assert.equal(excessive.variants[0].savings[0].pending_interest,null);
assert.equal(excessive.variants[0].account_forecasts[0].first_shortfall.RUB,decision);
assert.deepEqual(await get(path+"/saved/"+save_id),historical);
await send(path,{...external,include_savings_interest:true},404,other);
console.log("Strategy savings: exact independent month-end oracle, historical snapshot, transfer, external payout, manual suppression, deficit and ownership passed.");
