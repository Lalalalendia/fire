import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie}={}){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const response=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json().catch(()=>null);
    assert.equal(response.status,status,path+" "+JSON.stringify(data));
    return {data,cookie:response.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"strategy-edge-"+randomUUID().slice(0,12),
    password:"synthetic strategy boundary password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const get=path=>call(path,200,{cookie}).then(x=>x.data);
const post=(path,body,status=200,session=cookie)=>call(path,status,{body,cookie:session}).then(x=>x.data);
const money=amount=>({currency:"RUB",amount:String(amount)});
function cents(m){
    assert.equal(m.currency,"RUB");
    const match=/^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(m.amount);
    assert.ok(match,JSON.stringify(m));
    return (match[1]? -1n:1n)*(BigInt(match[2])*100n+BigInt((match[3]||"").padEnd(2,"0")));
}
const now=Date.now(),day=n=>new Date(now+n*86400000).toISOString().slice(0,10);
const today=day(0),due=day(1);
const account=async(label,kind="cash",currency="RUB",session=cookie)=>
    (await post("/accounts",{kind,label,currency},200,session)).id;
const funding=await account("Источник решения"),payment=await account("Счёт графика");
const equity=await account("Входящие остатки","equity"),expense=await account("Погашение","expense");
const foreign=await account("Чужой денежный счёт","cash","RUB",other);
const usd=await account("USD","cash","USD");
await post("/operations",{id:randomUUID(),happened_on:today,label:"Начальные остатки",entries:[
    {account_id:funding,amount:"1100.01"},{account_id:payment,amount:"150.00"},{account_id:equity,amount:"-1250.01"}]});
async function create(kind,label,settings,session=cookie){
    const id=randomUUID();
    await post("/objects",{id,kind,label},200,session);
    await post("/objects/"+id,{revision:1,label,archived:false,settings},200,session);
    return id;
}
const loanSettings={type:"dated_loan",balance_on:today,loan_origin:"statement",terms:{
    principal:money(1200),annual_percent:"0",issued_on:today,first_payment:due,months:12,
    kind:"annuity",day_count:"actual_365_fixed",prepayments:[
        {date:due,amount:money(50),mode:"reduce_term",status:"planned"}]}};
const loan=await create("loan","Кредит с досрочным планом",loanSettings);
await post("/objects/"+loan+"/schedule",{revision:2,account_id:payment,starts_on:due});
const loanPath="/objects/"+loan;
const loanRevision=(await get(loanPath)).revision;
const depositSettings={type:"deposit",terms:{principal:money(500),annual_percent:"0",start:today,
    maturity:day(60),payment:"at_maturity",day_count:"actual_365_fixed"}};
const deposit=await create("deposit","Шаблон вклада",depositSettings);
const foreignLoan=await create("loan","Чужой кредит",loanSettings,other);
const input={loan,deposit,account:funding,extra_accounts:[payment],horizon:due,allocation:"1100.01",reserve:"0"};
const route="/object-strategies";
const events=forecast=>forecast.days.flatMap(d=>d.events).map(e=>[e.date,e.label,cents(e.amount)]);
const before=await get("/export");
const result=await post(route,input);
assert.equal(result.calculation_version,"saved-strategy-v3");
assert.equal(result.decision_on,due);
assert.equal(result.variants.length,4);
const base=result.variants.find(v=>v.strategy==="baseline");
// Independent integer arithmetic: 120000 / 12 = 10000 cents scheduled;
// a prior 5000-cent extra follows it, leaving debt 105000.
// The new decision uses only that remaining debt, not all 110001 cents.
assert.equal(cents(base.debt),105000n);
assert.equal(cents(base.cash),110001n);
assert.equal(cents(base.net),5001n);
// The forecast deliberately includes a zero-valued journal marker at as_of.
// Require the marker explicitly, so no extra monetary events can be hidden.
const journalStart=[today,"Остаток по журналу",0n];
assert.deepEqual(events(base.account_forecasts[0]),[journalStart]);
const obligations=[journalStart,[due,"Платёж по кредиту",10000n],[due,"Досрочный платёж",5000n]];
assert.deepEqual(events(base.account_forecasts[1]),obligations);
for(const mode of ["reduce_term","reduce_payment"]){
    const v=result.variants.find(v=>v.strategy===mode);
    assert.equal(cents(v.debt),0n);
    assert.equal(cents(v.cash),5001n);
    assert.equal(cents(v.net),5001n);
    assert.equal(cents(v.account_forecasts[0].closing.RUB),5001n);
    assert.equal(cents(v.account_forecasts[1].closing.RUB),0n);
    assert.deepEqual(events(v.account_forecasts[0]),[journalStart,[due,"Досрочный платёж",105000n]]);
    assert.deepEqual(events(v.account_forecasts[1]),obligations);
    assert.deepEqual(v.forecast.first_shortfall,{});
}
const partial=await post(route,{...input,allocation:"200.01"});
for(const mode of ["reduce_term","reduce_payment"]){
    const v=partial.variants.find(v=>v.strategy===mode);
    assert.equal(cents(v.debt),84999n);
    assert.equal(cents(v.cash),90000n);
    assert.equal(cents(v.net),5001n);
    assert.deepEqual(events(v.account_forecasts[0]),[journalStart,[due,"Досрочный платёж",20001n]]);
    assert.deepEqual(events(v.account_forecasts[1]),obligations);
}
await post(route,{...input,allocation:"1100.02"},422);
await post(route,{...input,extra_accounts:[]},422);
await post(route,{...input,extra_accounts:[payment,usd]},422);
await post(route,{...input,extra_accounts:[payment,foreign]},404);
await post(route,{...input,loan:foreignLoan},404);
assert.deepEqual(await get("/export"),before);
const save_id=randomUUID(),save_label="Граница досрочного взноса";
const saved=await post(route,{...input,save_id,save_label});
assert.equal(saved.saved_id,save_id);
const savedPath=route+"/saved/"+save_id,history=await get(savedPath);
assert.deepEqual(history.result.variants,result.variants);
assert.equal(history.object_source_state,"same");
const matchingName=await post(route,{...input,save_id:randomUUID(),save_label,allocation:"200.01"});
const snapshots=(await get(route+"/saved")).filter(row=>row.label===save_label);
assert.deepEqual(snapshots.map(row=>Number(row.allocation)).sort((a,b)=>a-b),[200.01,1100.01]);
assert.ok(snapshots.every(row=>row.currency==="RUB"&&row.created_at));
assert.ok(snapshots.some(row=>row.id===matchingName.saved_id));
// An unselected auto-loan is only a cash obligation, not a modeled debt.
const external=await create("loan","Кредит вне расчёта",{...loanSettings,terms:{...loanSettings.terms,prepayments:[]}});
await post("/objects/"+external+"/schedule",{revision:2,account_id:payment,starts_on:due});
const disclosed=await post(route,input);
const disclosedBaseline=disclosed.variants.find(v=>v.strategy==="baseline");
assert.equal(cents(disclosedBaseline.debt),cents(base.debt));
assert.equal(cents(disclosedBaseline.cash),cents(base.cash)-10000n);
assert.deepEqual(disclosed.other_loan_plans.map(row=>[row.label,row.date,cents(row.amount),row.account]),[
    ["Кредит вне расчёта",due,10000n,"Счёт графика"]
]);
await post("/objects/"+external+"/schedule/disable",{revision:3});
await post(route,{...input,save_id,save_label,allocation:"200.01"},409);
await post(loanPath,{revision:loanRevision-1,label:"Устаревшая редакция",archived:false,settings:loanSettings},409);
assert.deepEqual(await get(savedPath),history);
await call(savedPath,404,{cookie:other});

// Manual future plans on a selected credit are ambiguous and cannot coexist
// with generated scenario obligations even when no automatic binding exists.
const manual=await create("loan","Кредит с ручным планом",loanSettings);
await post("/objects/"+manual+"/movements",{id:randomUUID(),account_id:payment,date:due,
    label:"Ручной платёж",amount:"-0.01",kind:"planned"});
const manualBefore=await get("/export");
await post(route,{...input,loan:manual},422);
assert.deepEqual(await get("/export"),manualBefore);

// A one-cent early actual against a future scheduled payment must force
// reconciliation, rather than subtracting both the actual and full plan.
const plan=(await get("/plans")).find(p=>p.due_on===due&&p.label==="Кредит с досрочным планом");
assert.ok(plan);
const operation=randomUUID();
await post("/operations",{id:operation,happened_on:today,label:"Частичная оплата",entries:[
    {account_id:payment,amount:"-0.01"},{account_id:expense,amount:"0.01"}]});
await post("/plans/"+plan.id+"/match",{operation_id:operation,amount:"0.01"});
const matchedBefore=await get("/export");
await post(route,input,422);
assert.deepEqual(await get("/export"),matchedBefore);
assert.deepEqual(await get(savedPath),history);
const depositPath="/objects/"+input.deposit,currentDeposit=await get(depositPath);
await post(depositPath,{revision:currentDeposit.revision,label:"Изменённый вклад",archived:false,settings:currentDeposit.settings});
let changed=await get(savedPath);
assert.equal(changed.object_source_state,"changed");
assert.deepEqual(changed.selection,history.selection);
assert.deepEqual(changed.result,history.result);
await post(depositPath,{revision:currentDeposit.revision+1,label:currentDeposit.label,archived:true,settings:currentDeposit.settings});
changed=await get(savedPath);
assert.equal(changed.object_source_state,"unavailable");
assert.deepEqual(changed.result,history.result);
console.log("Strategy boundaries: same-day settlement, exact unused allocation, partial extra, account/tenant isolation, stale revisions, ambiguous plans, immutable snapshot passed.");
