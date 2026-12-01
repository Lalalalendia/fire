import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const today=new Date().toISOString().slice(0,10);
const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
const password="synthetic savings test password";
async function call(path,status,{body,cookie}={}){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch(origin+"/api/v1/cabinet"+path,{method:body===undefined?"GET":"POST",
        headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,path+" "+JSON.stringify(data).slice(0,500));
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=async()=>(await call("/register",201,{body:{login:"daily-"+randomUUID().slice(0,12),password}})).cookie;
const cookie=await register(),other=await register();
const send=async(path,body,status=200,session=cookie)=>(await call(path,status,{body,cookie:session})).data;
const get=async(path,status=200,session=cookie)=>(await call(path,status,{cookie:session})).data;
const money=amount=>({currency:"RUB",amount:String(amount)});
const cents=value=>{
    const [whole,fraction=""]=String(value.amount??value).split(".");
    return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"))*(whole.startsWith("-")?-1n:1n);
};
async function add(kind,label,settings=null){
    const id=randomUUID();
    await send("/objects",{id,kind,label});
    if(settings)await send("/objects/"+id,{revision:1,label,archived:false,settings});
    return id;
}
const mom=(await send("/people",{label:"Владелец накоплений"})).id;
const account=(await send("/accounts",{kind:"cash",label:"Накопления",currency:"RUB",person_id:mom})).id;
const source=(await send("/accounts",{kind:"cash",label:"Источник переводов",currency:"RUB",person_id:mom})).id;
const eq=(await send("/accounts",{kind:"equity",label:"Исходные деньги",currency:"RUB"})).id;
async function operation(date,entries){
    await send("/operations",{id:randomUUID(),happened_on:date,label:"Движение",entries:entries.map(([account_id,amount])=>({account_id,amount}))});
}
await operation("2024-01-30",[[account,"36500.00"],[source,"500.00"],[eq,"-37000.00"]]);
await operation("2024-01-31",[[account,"9.99"],[eq,"-9.99"]]);
await operation("2024-02-02",[[account,"100.01"],[source,"-100.01"]]);
await operation("2024-02-03",[[account,"-50.00"],[source,"50.00"]]);
await send("/plans",{account_id:account,due_on:tomorrow,label:"Запланированное снятие",amount:"-50.00"});
const id=await add("savings","Переменный остаток"),path="/objects/"+id+"/daily-savings";
const objectPath="/objects/"+id;
const terms={balance_on:"2024-01-30",annual_percent:"10",
    day_count:"actual_365_fixed",payment:"monthly_capitalization",
    rate_changes:[{effective_on:"2024-02-01",annual_percent:"0"}]};
const request={revision:1,account_id:account,terms};
const initial=await get(path);
assert.equal(initial.account,null);
assert.ok(initial.available.some(row=>row.id===account));
const report=async date=>get("/summary?date="+date);
const calendar=()=>get("/calendar?as_of="+today+"&through="+tomorrow);
const before=await report(today),beforeCalendar=await calendar();
const historical=await report("2024-01-31");
await get(path,404,other);
await send(path,request,404,other);
await send(path,{...request,account_id:randomUUID()},404);
await send(path,{...request,account_id:eq},404);
await send(path,{...request,revision:2},409);
await send(path,{...request,terms:{...terms,annual_percent:"101"}},422);
const linked=await send(path,request);
assert.equal(linked.revision,2);
assert.equal(linked.account_id,account);
await send(path,request,409);
const current=await get(path);
assert.equal(current.account.person_id,mom);
assert.equal(cents(current.balance),3656000n);
assert.equal(current.past_expected[0].date,"2024-01-31");
assert.equal(cents(current.past_expected[0].interest),1000n);
assert.equal(current.past_expected[0].capitalized,false);
assert.equal(cents(current.pending_interest),0n);
assert.equal(cents(current.forecast.balance),3656000n);
assert.equal(current.forecast.calculation_version,"daily-savings-ledger-v1");
assert.deepEqual((await report(today)).totals,before.totals);
assert.deepEqual((await report("2024-01-31")).totals,historical.totals);
assert.deepEqual(await calendar(),beforeCalendar);
const details=(await report(today)).details.filter(row=>row.id===id);
assert.equal(details.length,1);
assert.equal(details[0].kind,"savings");
assert.equal(cents(details[0].value),3656000n);
const person=(await get("/summary?date="+today+"&person_id="+mom)).details.find(row=>row.id===id);
assert.equal(cents(person.allocated),3656000n);
const card=(await get("/objects")).objects.find(row=>row.id===id);
assert.equal(card.configured,true);
assert.equal(cents(card.preview.cash),3656000n);
assert.equal(card.preview.initial,null);
const duplicate=await add("savings","Дубликат счёта");
const duplicatePath="/objects/"+duplicate+"/daily-savings";
assert.ok(!(await get(duplicatePath)).available.some(row=>row.id===account));
await send(duplicatePath,request,422);
await send("/objects/"+duplicate+"/valuations",{valued_on:today,value:money("1")});
await send(duplicatePath,{...request,account_id:source},422);
await send(objectPath+"/valuations",{valued_on:today,value:money("1")},422);
await send(objectPath+"/schedule",{revision:2,account_id:account,starts_on:today},422);
await send(objectPath+"/movements",{id:randomUUID(),account_id:account,date:tomorrow,label:"Дубль плана",amount:"10",kind:"planned"},422);
const legacySettings={type:"deposit",terms:{principal:money("10"),annual_percent:"0",start:"2024-01-01",maturity:"2024-02-01",payment:"at_maturity"}};
const legacy=await add("savings","Старый вклад",legacySettings);
await send("/objects/"+legacy+"/daily-savings",{...request,revision:2},422);
assert.deepEqual((await get("/objects/"+legacy)).settings,legacySettings);
await send(objectPath,{revision:2,label:"Накопления",archived:false,settings:legacySettings},422);
await send(path,{...request,revision:2,account_id:source},422);
const created=await add("savings","Новый денежный счёт");
const createPath="/objects/"+created+"/daily-savings";
const accountCount=(await get("/accounts")).length;
await send(createPath,{revision:1,new_account:{currency:"RUB"},terms:{...terms,annual_percent:"-1"}},422);
assert.equal((await get("/accounts")).length,accountCount);
const createdResult=await send(createPath,{revision:1,new_account:{currency:"RUB"},terms});
assert.equal((await get("/accounts")).length,accountCount+1);
await send(createPath,{revision:1,new_account:{currency:"RUB"},terms},409);
assert.equal((await get("/accounts")).length,accountCount+1);
assert.equal((await get(createPath)).account.id,createdResult.account_id);
const unchanged=await get("/export");
assert.equal(cents((await get(path+"?through="+today)).balance),3656000n);
await get(path+"?through=2024-02-01",422);
assert.deepEqual(await get("/export"),unchanged);
await operation(today,[[account,"25.01"],[source,"-25.01"]]);
assert.equal(cents((await get(path)).balance),3658501n);
const saved=await get(objectPath);
await send(objectPath,{revision:saved.revision,label:saved.label,archived:true,settings:saved.settings});
assert.equal(cents((await get(path)).balance),3658501n);
assert.equal((await report(today)).details.filter(row=>row.id===id).length,1);
await send(path,{...request,revision:saved.revision+1},409);
assert.ok((await get("/export")).cash_objects.some(row=>row.object_id===id&&row.account_id===account));
console.log("Daily savings: real ledger, exact historical accrual, one cash balance, transfers, no automatic posting, legacy and ownership protections passed.");
