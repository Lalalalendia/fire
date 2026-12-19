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
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"cap-"+randomUUID().slice(0,12),password:"capital fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const self=(await call("/people",200,{cookie})).data[0].id;
const mom=(await call("/people",200,{cookie,body:{label:"Мама"}})).data.id;
const stranger=(await call("/people",200,{cookie:other})).data[0].id;
async function create(kind,label,settings){
    const id=randomUUID();
    await call("/objects",200,{cookie,body:{id,kind,label}});
    if(settings)await call("/objects/"+id,200,{cookie,body:{revision:1,label,archived:false,settings}});
    return id;
}
const money=amount=>({amount:String(amount),currency:"RUB"});
const property=await create("property","Квартира");
const deposit=await create("deposit","Вклад",{type:"deposit",terms:{principal:money(1000000),annual_percent:"0",start:"2020-01-01",maturity:"2021-01-01"}});
const loan=await create("loan","Кредит",{type:"loan",balance_on:"2020-01-01",terms:{principal:money(300000),annual_percent:"0",months:12,first_payment:"2020-02-01"}});
const missing=await create("property","Квартира без оценки");
async function assign(id,revision,share,contract=self,date="2020-01-01"){
    const shares=[{person_id:self,share_bps:share},{person_id:mom,share_bps:10000-share}].filter(s=>s.share_bps);
    await call("/objects/"+id+"/ownership",200,{cookie,body:{revision,effective_on:date,contract_person_id:contract,flow_person_id:mom,shares}});
}
await assign(property,1,5000);
await assign(deposit,2,3000,mom);
await assign(loan,2,0);
const valued=(id,amount,valued_on,status=200,session=cookie)=>call("/objects/"+id+"/valuations",status,{cookie:session,body:{valued_on,value:money(amount)}});
await valued(property,6000000,"2020-01-01");
await valued(property,7000000,"2020-03-01");
await valued(property,-1,"2020-03-01",422);
await valued(property,1,"2020-03-01",404,other);
await valued(loan,300000,"2020-02-01");
const report=async(date,person)=> (await call("/summary?date="+date+(person?"&person_id="+person:""),200,{cookie})).data;
let full=await report("2020-02-01");
let total=full.totals.find(t=>t.currency==="RUB");
assert.equal(Number(total.assets),7000000);assert.equal(Number(total.debt),300000);assert.equal(Number(total.net),6700000);
assert.equal(full.missing,1);assert.equal(full.stale,2);
assert.ok(full.details.some(d=>d.id===missing&&d.value===null));
const personal=(await report("2020-02-01",self)).totals[0];
assert.equal(Number(personal.assets),3300000);assert.equal(Number(personal.debt),0);
assert.equal(Number(personal.contract_debt),300000);
const family=(await report("2020-02-01",mom)).totals[0];
assert.equal(Number(family.assets),3700000);assert.equal(Number(family.debt),300000);
assert.equal(Number(family.contract_debt),0);
assert.equal(Number((await report("2020-03-01")).totals[0].assets),8000000);
await assign(property,2,3000,self,"2020-03-01");
assert.equal(Number((await report("2020-02-01",self)).totals[0].assets),3300000);
assert.equal(Number((await report("2020-03-01",self)).totals[0].assets),2400000);
const cent=await create("property","Копейка");
await valued(cent,"0.01","2020-01-01");
await assign(cent,1,5000);
const a=(await report("2020-02-01",self)).details.find(x=>x.id===cent).allocated.amount;
const b=(await report("2020-02-01",mom)).details.find(x=>x.id===cent).allocated.amount;
assert.equal(Number(a)+Number(b),0.01);
const cash=(await call("/accounts",200,{cookie,body:{label:"Деньги",kind:"cash",currency:"RUB",person_id:mom}})).data.id;
const eq=(await call("/accounts",200,{cookie,body:{label:"Начальный остаток",kind:"equity",currency:"RUB"}})).data.id;
await call("/operations",200,{cookie,body:{id:randomUUID(),label:"Остаток",happened_on:"2020-02-01",entries:[{account_id:cash,amount:"100"},{account_id:eq,amount:"-100"}]}});
const after=await report("2020-02-01",mom);
assert.equal(Number(after.totals[0].cash),100);
await call("/summary?date=2020-02-01&person_id="+stranger,404,{cookie});
assert.deepEqual((await call("/summary?date=2020-02-01",200,{cookie:other})).data.totals,[]);
assert.equal((await call("/objects/"+property+"/valuations",200,{cookie})).data.length,2);
assert.equal((await call("/export",200,{cookie})).data.object_valuations.length,4);
const cards=new Map((await call("/objects",200,{cookie})).data.objects.map(o=>[o.id,o.preview]));
assert.deepEqual(cards.get(property).valuation,{date:"2020-03-01",value:money("7000000.00")});
assert.deepEqual(cards.get(loan).valuation,{date:"2020-02-01",value:money("300000.00")});
assert.equal(cards.get(deposit).valuation,null);
assert.deepEqual(cards.get(deposit).initial,{date:"2020-01-01",value:money(1000000)});
assert.equal(cards.get(missing).valuation,null);
assert.equal(cards.get(missing).initial,null);
assert.deepEqual((await call("/objects",200,{cookie:other})).data.objects,[]);
const today=new Date().toISOString().slice(0,10);
const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
const priorTotal=await report("2020-03-01");
await call("/objects/"+property,200,{cookie,body:{revision:3,label:"Квартира",archived:true,settings:null}});
assert.deepEqual(await report("2020-03-01"),priorTotal, "Archive must not change earlier capital");
assert.ok(!(await report(today)).details.some(row=>row.id===property));
await call("/objects/"+property,200,{cookie,body:{revision:4,label:"Квартира",archived:false,settings:null}});
assert.deepEqual(await report("2020-03-01"),priorTotal);
assert.ok((await report(today)).details.some(row=>row.id===property));
assert.ok((await call("/export",200,{cookie})).data.object_archive_days.some(row=>row.object_id===property&&row.effective_on===today&&row.archived===false));
const cashObject=await create("cash","Семейный счёт");
const cashPath="/objects/"+cashObject+"/cash";
const objCash=async(body,status=200,session=cookie)=>(await call(cashPath,status,{cookie:session,body})).data;
const planPath="/calendar?as_of="+today+"&through="+tomorrow;
await call("/plans",200,{cookie,body:{account_id:cash,due_on:tomorrow,label:"Оплата",amount:"-100.02"}});
await call("/operations",200,{cookie,body:{id:randomUUID(),label:"Пополнение",happened_on:today,
    entries:[{account_id:cash,amount:"0.01"},{account_id:eq,amount:"-0.01"}]}});
const forecast=(await call(planPath,200,{cookie})).data;
const beforeLink=await report(today);
assert.equal((await objCash()).account,null);
assert.ok((await objCash()).available.some(a=>a.id===cash));
await objCash({action:"connect",account_id:eq,revision:1},404);
await objCash({action:"connect",account_id:cash,revision:2},409);
await objCash({action:"connect",account_id:cash,revision:1},404,other);
const linked=await objCash({action:"connect",account_id:cash,revision:1});
assert.equal(linked.revision,2);
assert.deepEqual(await objCash({action:"connect",account_id:cash,revision:1}),linked);
const details=await objCash();
assert.equal(details.account.balance,"100.01");
assert.equal(details.account.person_id,mom);
assert.deepEqual(details.history.map(e=>e.amount),["0.01","100.00"]);
assert.deepEqual((await report(today)).totals,beforeLink.totals);
assert.equal((await report(today,mom)).details.find(row=>row.id===cashObject).allocated.amount,"100.01");
assert.deepEqual((await call(planPath,200,{cookie})).data,forecast);
const second=await create("cash","Другая карточка");
const secondPath="/objects/"+second+"/cash";
assert.ok(!(await call(secondPath,200,{cookie})).data.available.some(a=>a.id===cash));
await call(secondPath,422,{cookie,body:{action:"connect",account_id:cash,revision:1}});
await call(secondPath,404,{cookie,body:{action:"create",currency:"EUR",person_id:stranger,revision:1}});
assert.equal((await call(secondPath,200,{cookie})).data.account,null);
const newAccount=(await call(secondPath,200,{cookie,body:{action:"create",currency:"EUR",revision:1}})).data.account_id;
await call(secondPath,422,{cookie,body:{action:"create",currency:"EUR",revision:1}});
assert.equal((await call("/accounts",200,{cookie})).data.filter(a=>a.currency==="EUR").length,1);
assert.equal((await call("/accounts",200,{cookie})).data.find(a=>a.id===newAccount).label,"Другая карточка");
const forecastWithNewAccount=(await call(planPath,200,{cookie})).data;
await assign(cashObject,2,5000,mom,today);
const sharedSelf=await report(today,self),sharedMom=await report(today,mom);
const cashDetail=report=>report.details.find(row=>row.id===cashObject);
assert.deepEqual([cashDetail(sharedSelf).allocated.amount,cashDetail(sharedMom).allocated.amount].sort(),["50.00","50.01"]);
assert.equal(Number(sharedSelf.totals.find(t=>t.currency==="RUB").cash),0);
assert.equal(Number(sharedMom.totals.find(t=>t.currency==="RUB").cash),100.01);
assert.equal(cashDetail(await report("2020-02-01",mom)),undefined);
assert.deepEqual((await call(planPath,200,{cookie})).data,forecastWithNewAccount);
const card=(await call("/objects",200,{cookie})).data.objects.find(o=>o.id===cashObject);
assert.equal(card.configured,true);
assert.deepEqual(card.preview.cash,money("100.01"));
await call("/objects/"+cashObject,200,{cookie,body:{revision:3,label:"Семейный счёт",archived:true,settings:null}});
assert.ok(cashDetail(await report(today,mom)));
assert.equal((await objCash()).history.length,2);
assert.ok((await call("/export",200,{cookie})).data.cash_objects.some(o=>o.object_id===cashObject&&o.account_id===cash));
assert.deepEqual((await call("/export",200,{cookie:other})).data.cash_objects,[]);
console.log("Capital: dated snapshots, exact shares, contractual debt, ledger cash links, forecast, history and isolation passed.");


// A new cash card can be funded atomically without any manual accounting fields.
const openingObject=await create("cash","Исходные наличные");
const openingPath="/objects/"+openingObject+"/cash";
const opening=async(body,status=200,session=cookie)=>(await call(openingPath,status,{cookie:session,body})).data;
const openingDate="2024-02-29";
const openingRequest={action:"create",revision:1,currency:"KZT",person_id:mom,
    opening_balance:{date:openingDate,amount:"10000.01"}};
const snapshot=async()=>(await call("/export",200,{cookie})).data;
await call("/goals",200,{cookie,body:{label:"Доход не равен остатку",currency:"KZT",
    starts_on:openingDate,ends_on:today,target:"20000"}});
const beforeOpening=await snapshot();
for(const patch of [{date:tomorrow},{amount:"-1"},{amount:"0.001"},{amount:"1000000000000.01"}]){
    await opening({...openingRequest,opening_balance:{...openingRequest.opening_balance,...patch}},422);
    assert.deepEqual(await snapshot(),beforeOpening);
}
await opening({...openingRequest,person_id:stranger},404);
await opening({...openingRequest,revision:2},409);
await opening(openingRequest,404,other);
assert.deepEqual(await snapshot(),beforeOpening);
const concurrent=await Promise.all([0,1].map(async()=>fetch(root+openingPath,{
    method:"POST",headers:{Cookie:cookie,Origin:origin,"Content-Type":"application/json"},
    body:JSON.stringify(openingRequest),
})));
assert.deepEqual(concurrent.map(response=>response.status).sort(),[200,422]);
const successful=await concurrent.find(response=>response.ok).json();
const opened=await opening();
assert.equal(successful.revision,2);
assert.equal(opened.account.id,successful.account_id);
assert.equal(opened.account.person_id,mom);
assert.equal(opened.account.balance,"10000.01");
assert.equal(opened.history.length,1);
assert.equal(opened.history[0].happened_on,openingDate);
// The initial transaction predates the object linkage: the historical cash
// aggregate still shows the underlying account as a separate detail.
const openingHistorical=await report(openingDate,mom);
const underlying=openingHistorical.details.find(x=>x.id===opened.account.id);
assert.equal(underlying.unlinked_account,true);
assert.deepEqual(underlying.allocated,{amount:"10000.01",currency:"KZT"});
assert.equal(Number(openingHistorical.totals.find(x=>x.currency==="KZT").cash),10000.01);
const linkedOpeningReport=await report(today,mom);
assert.equal(linkedOpeningReport.details.find(x=>x.id===opened.account.id),undefined);
assert.deepEqual(linkedOpeningReport.details.find(x=>x.id===openingObject).allocated,underlying.allocated);
assert.equal(opened.history[0].label,"Начальный остаток");
const afterOpening=await snapshot();
assert.equal(afterOpening.accounts.length,beforeOpening.accounts.length+2);
assert.equal(afterOpening.operations.length,beforeOpening.operations.length+1);
const openingEntries=afterOpening.entries.filter(e=>e.operation_id===opened.history[0].id);
assert.equal(openingEntries.length,2);
assert.deepEqual(openingEntries.map(e=>e.amount).sort(),["-10000.01","10000.01"]);
assert.ok(openingEntries.every(e=>e.currency==="KZT"));
const counter=afterOpening.accounts.find(a=>a.id!==opened.account.id&&openingEntries.some(e=>e.account_id===a.id));
assert.equal(counter.kind,"equity");
assert.equal(counter.system_key,"cash:opening");
assert.ok(!(await call("/accounts",200,{cookie})).data.some(a=>a.id===counter.id));
assert.equal(Number((await call("/goals",200,{cookie})).data.find(g=>g.currency==="KZT").earned),0);
assert.equal((await report(today,mom)).totals.find(t=>t.currency==="KZT").cash,"10000.01");
assert.equal(Number((await report("2024-02-28")).totals.find(t=>t.currency==="KZT").cash),0);
await opening(openingRequest,422);
await opening({...openingRequest,opening_balance:{date:openingDate,amount:"10000.02"}},422);
assert.deepEqual(await snapshot(),afterOpening);
const zero=await create("cash","Пустой счёт");
const beforeZero=await snapshot();
const zeroPath="/objects/"+zero+"/cash";
await call(zeroPath,200,{cookie,body:{action:"create",revision:1,currency:"KZT",opening_balance:{date:today,amount:"0"}}});
const emptyAccount=(await call(zeroPath,200,{cookie})).data;
assert.equal(Number(emptyAccount.account.balance),0);
assert.deepEqual(emptyAccount.history,[]);
const afterZero=await snapshot();
assert.equal(afterZero.accounts.length,beforeZero.accounts.length+1);
assert.deepEqual(afterZero.entries,beforeZero.entries);
assert.deepEqual(afterZero.operations,beforeZero.operations);
console.log("Opening balances: atomic creation, concurrent replay, exact cents, ownership, zero, rejection and no income passed.");

// A draft could already contain a fact before its actual issue date. Preserve
// the original statement in history/export but never value a not-yet-issued
// mortgage from it once the contract has been configured.
{
    const id=await create("mortgage","Ипотека с выдачи");
    await valued(id,"123456.78","2020-01-03");
    const path="/objects/"+id,issued="2020-02-01";
    await call(path,200,{cookie,body:{revision:1,label:"Ипотека с выдачи",archived:false,
        settings:{type:"dated_loan",loan_origin:"original",balance_on:issued,terms:{
            principal:money(500000),annual_percent:"8",issued_on:issued,
            first_payment:"2020-03-01",months:12,kind:"annuity",day_count:"actual_365_fixed"
        }}}});
    const rejected=await valued(id,"123456.77","2020-01-04",422);
    assert.match(rejected.data.error,/раньше даты выдачи/);
    const before=(await report("2020-01-05")).details.find(row=>row.id===id);
    assert.equal(before,undefined,"A not-yet-issued contract is not an unknown asset or debt");
    assert.equal((await report(issued)).details.find(row=>row.id===id).value.amount,"500000");
    await valued(id,"499999.99",issued);
    assert.equal((await report(issued)).details.find(row=>row.id===id).value.amount,"499999.99");
    assert.ok((await call(path+"/valuations",200,{cookie})).data.some(row=>row.valued_on==="2020-01-03"&&row.value.amount==="123456.78"));
    assert.ok((await call("/export",200,{cookie})).data.object_valuations.some(row=>row.object_id===id&&row.valued_on==="2020-01-03"));
    console.log("QA-40: note saved as draft retained in history/export, rejected on new pre-issue write and excluded from capital.");
}
