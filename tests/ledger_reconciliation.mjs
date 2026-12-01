import assert from "node:assert/strict";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const password="synthetic ledger reconciliation password";
const owner="ledger-reconciliation-owner", stranger="ledger-reconciliation-stranger";
const uuid=number=>"752e142f-c749-4ed1-84b3-"+String(number).padStart(12,"0");
const cashCard=uuid(1), expense=uuid(2), opening=uuid(3), transfer=uuid(4);
const original=uuid(5), payment=uuid(6), foreignOpening=uuid(7), duplicateCard=uuid(8);
const date=(on,offset)=>new Date(Date.parse(on+"T00:00:00Z")+offset*86400000).toISOString().slice(0,10);

function minor(amount){
    const text=String(amount);
    assert.match(text,/^-?\d+(?:\.\d{1,2})?$/);
    const [whole,fraction=""]=text.replace(/^-/,"").split(".");
    return (text.startsWith("-")?-1n:1n)*(BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0")));
}
function decimal(cents){
    const magnitude=cents<0n?-cents:cents;
    return (cents<0n?"-":"")+magnitude/100n+"."+String(magnitude%100n).padStart(2,"0");
}

async function request(path,{body,cookie}={}){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const response=await fetch(origin+"/api/v1/cabinet"+path,{
        method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body),
    });
    return {status:response.status,data:await response.json(),cookie:response.headers.get("set-cookie")?.split(";")[0]};
}
async function call(path,status,options){
    const result=await request(path,options);
    assert.equal(result.status,status,path+" "+JSON.stringify(result.data));
    return result;
}
const register=name=>call("/register",201,{body:{login:name,password}});
const login=async name=>(await call("/login",200,{body:{login:name,password}})).cookie;
const cashPath="/objects/"+cashCard+"/cash", movementPath="/objects/"+expense+"/movements";
const correctionPath=movementPath+"/"+original+"/corrections";
const openingA=100001n, openingB=20000n, oldSpend=10002n, correctedSpend=9001n;
const transferred=30003n, planned=15001n, paid=5000n;
const expectedA=openingA-correctedSpend-transferred-paid, expectedB=openingB+transferred;
const expectedFamily=expectedA+expectedB, remaining=planned-paid;
const currencies=(report,field,code="RUB")=>minor(report.totals.find(item=>item.currency===code)[field]);
const entry=(account_id,cents)=>({account_id,amount:decimal(cents)});
const moneyCents=value=>minor(value.amount);

async function seed(){
    const {cookie}=await register(owner), {cookie:other}=await register(stranger);
    const d2=new Date().toISOString().slice(0,10), d1=date(d2,-1), d0=date(d2,-2), d3=date(d2,1);
    const send=(path,body,status=200)=>call(path,status,{body,cookie});
    const read=async path=>(await call(path,200,{cookie})).data;
    const self=(await read("/people")).find(person=>person.is_self).id;
    const family=(await send("/people",{label:"Семья"})).data.id;
    const account=async(label,kind,currency,person_id)=>(await send("/accounts",{label,kind,currency,person_id})).data.id;
    const a=await account("Счёт A","cash","RUB",self), b=await account("Счёт B","cash","RUB",family);
    const equity=await account("Начальный остаток","equity","RUB",self);
    const usd=await account("Резерв USD","cash","USD",self), usdEquity=await account("Начальный остаток USD","equity","USD",self);
    const post=(id,happened_on,label,entries)=>send("/operations",{id,happened_on,label,entries});
    const balance=async id=>minor((await read("/accounts")).find(row=>row.id===id).balance);
    await post(opening,d0,"Остатки",[entry(a,openingA),entry(b,openingB),entry(equity,-openingA-openingB)]);
    assert.equal(await balance(a),openingA);
    assert.equal(await balance(b),openingB);
    await send("/objects",{id:expense,kind:"expense",label:"Расходы"});
    const originalBody={id:original,account_id:a,date:d1,label:"Покупка",amount:decimal(-oldSpend),kind:"actual"};
    await Promise.all([send(movementPath,originalBody),send(movementPath,originalBody)]);
    await send(movementPath,{...originalBody,amount:"-1.00"},409);
    assert.equal(await balance(a),89999n);
    const transferEntries=[entry(a,-transferred),entry(b,transferred)];
    await post(transfer,d1,"Перевод внутри семьи",transferEntries);
    await post(transfer,d1,"Перевод внутри семьи",[...transferEntries].reverse());
    assert.equal(await balance(a),59996n);
    assert.equal(await balance(b),50003n);

    const correction={revision:1,account_id:a,date:d1,label:"Покупка уточнена",amount:decimal(-correctedSpend)};
    const races=await Promise.all([request(correctionPath,{body:correction,cookie}),
        request(correctionPath,{body:correction,cookie})]);
    assert.deepEqual(races.map(row=>row.status).sort(),[200,409]);
    await call(correctionPath,404,{cookie:other,body:correction});
    const confirmed=(await read(movementPath+"?from="+d1+"&through="+d1)).rows.find(row=>row.id===original);
    assert.equal(confirmed.revision,2);
    assert.equal(minor(confirmed.amount),-correctedSpend);
    assert.equal(await balance(a),60997n);
    await send(movementPath,{...originalBody,id:payment,date:d2,label:"Частичная оплата",amount:decimal(-paid)});
    const plan=(await send(movementPath,{...originalBody,id:uuid(9),date:d3,label:"Остаток к оплате",
        amount:decimal(-planned),kind:"planned"})).data.ids[0];
    const match={operation_id:payment,amount:decimal(paid)};
    await send("/plans/"+plan+"/match",match);
    await send("/plans/"+plan+"/match",match);
    await send(movementPath+"/"+payment+"/corrections",{...correction,date:d2},422);
    const forecastPath="/calendar?as_of="+d2+"&through="+d3;
    const forecastBeforeCard=await read(forecastPath);
    assert.equal(await balance(a),expectedA);
    assert.equal(await balance(b),expectedB);
    assert.equal(currencies(await read("/summary?date="+d2),"cash"),expectedFamily);
    await send("/objects",{id:cashCard,kind:"cash",label:"Денежный счёт"});
    const binding={action:"connect",account_id:a,revision:1};
    const linked=(await send(cashPath,binding)).data;
    assert.deepEqual((await send(cashPath,binding)).data,linked);
    await call(cashPath,404,{cookie:other,body:binding});
    await send("/objects",{id:duplicateCard,kind:"cash",label:"Повторная карточка"});
    await send("/objects/"+duplicateCard+"/cash",binding,422);
    const updated=(await send("/objects/"+cashCard,{revision:linked.revision,label:"Семейный счёт A",archived:false,settings:null})).data;
    assert.deepEqual(await read(forecastPath),forecastBeforeCard);
    const ownership=(revision,effective_on,share)=>({revision,effective_on,contract_person_id:self,flow_person_id:self,
        shares:[{person_id:self,share_bps:share},{person_id:family,share_bps:10000-share}]});
    const split=(await send("/objects/"+cashCard+"/ownership",ownership(updated.revision,d2,5000))).data;
    await send("/objects/"+cashCard+"/ownership",ownership(split.revision,d3,6000));
    assert.equal((await read("/objects/"+cashCard)).ownership[1].effective_on,d2);
    const revision=(await read("/objects/"+cashCard)).revision;
    await send("/objects/"+cashCard,{revision,label:"Семейный счёт A",archived:true,settings:null});
    assert.deepEqual(await read(forecastPath),forecastBeforeCard);

    await post(foreignOpening,d0,"Остаток USD",[entry(usd,100n),entry(usdEquity,-100n)]);
    await send("/plans",{account_id:usd,due_on:d3,label:"Отдельный платёж USD",amount:"-1.01"});
    const incomplete=(await read("/summary?date="+d2+"&currency=RUB")).report_currency;
    assert.equal(incomplete.complete,false);
    assert.ok(incomplete.missing_rates.includes("USD"));
    await send("/fx/manual",{base:"USD",quote:"RUB",starts_on:d2,ends_on:d2,rate:"91.23"});
}

async function verify(){
    const cookie=await login(owner), other=await login(stranger);
    const read=async path=>(await call(path,200,{cookie})).data;
    const card=await read(cashPath), account=card.account.id;
    const d2=card.account.linked_on, d1=date(d2,-1), d0=date(d2,-2), d3=date(d2,1);
    const people=await read("/people"), self=people.find(person=>person.is_self).id;
    const family=people.find(person=>person.label==="Семья").id;
    const cashAccounts=(await read("/accounts")).filter(row=>row.currency==="RUB"&&row.kind==="cash");
    const assets=async(on,person=null,extra="")=>read("/summary?date="+on+(person?"&person_id="+person:"")+extra);
    assert.equal(minor(card.account.balance),expectedA);
    assert.equal(minor(cashAccounts.find(row=>row.id===account).balance),expectedA);
    assert.equal(minor(cashAccounts.find(row=>row.id!==account).balance),expectedB);
    assert.equal(currencies(await assets(d0),"cash"),openingA+openingB);
    assert.equal(currencies(await assets(d1),"cash"),openingA+openingB-correctedSpend);
    assert.equal(currencies(await assets(d2),"cash"),expectedFamily);
    assert.equal(currencies(await assets(d2,self),"cash"),expectedA);
    assert.equal(currencies(await assets(d2,family),"cash"),expectedB);
    assert.ok(!(await assets(d1)).details.some(row=>row.id===cashCard));
    const share=async person=>moneyCents((await assets(d2,person)).details.find(row=>row.id===cashCard).allocated);
    assert.deepEqual([await share(self),await share(family)].sort(),[27998n,27999n]);
    const ownership=(await read("/objects/"+cashCard)).ownership;
    assert.equal(ownership[0].effective_on,d3);
    assert.equal(ownership[1].effective_on,d2);
    assert.equal(ownership[1].shares.find(row=>row.person_id===self).share_bps,5000);
    assert.ok((await read("/objects/"+cashCard)).archived);
    const corrections=await read(correctionPath);
    assert.equal(corrections.length,1);
    assert.equal(corrections[0].previous.date,d1);
    assert.equal(minor(corrections[0].previous.amount),-oldSpend);
    assert.ok(corrections[0].corrected_at.slice(0,10)>d1);
    const originalInLedger=(await read("/operations")).find(row=>row.id===original);
    assert.equal(originalInLedger.happened_on,d1);
    assert.equal(minor(originalInLedger.entries.find(row=>row.account_id===account).amount),-correctedSpend);
    const actualPath="/calendar/actual?from="+d0+"&through="+d2;
    const actual=await read(actualPath), transferLegs=actual.rows.filter(row=>row.id===transfer);
    assert.equal(transferLegs.length,2);
    assert.ok(transferLegs.every(row=>row.transfer&&!row.object_id));
    assert.equal(transferLegs.reduce((sum,row)=>sum+minor(row.amount),0n),0n);
    assert.equal(actual.rows.filter(row=>row.id===original).length,1);
    assert.equal(actual.rows.find(row=>row.id===payment).editable,false);
    const plans=await read("/plans");
    const rubPlan=plans.find(row=>row.label==="Остаток к оплате");
    assert.equal(minor(rubPlan.amount),-planned);
    assert.equal(minor(rubPlan.matched),paid);
    assert.equal(minor(rubPlan.remaining),remaining);
    const projected=(await read("/calendar?as_of="+d2+"&through="+d3)).forecast;
    assert.equal(moneyCents(projected.closing.RUB),expectedFamily-remaining);
    const next=projected.days.find(row=>row.currency==="RUB"&&row.date===d3);
    assert.equal(moneyCents(next.opening),expectedFamily);
    assert.equal(moneyCents(next.lowest),expectedFamily-remaining);
    assert.equal(next.events.length,1);
    assert.equal(moneyCents(next.events[0].amount),remaining);
    assert.equal(moneyCents(projected.closing.USD),-1n);
    assert.equal(projected.first_shortfall.USD,d3);
    assert.equal(projected.first_shortfall.RUB,undefined);
    const reporting=(await assets(d2,null,"&currency=RUB")).report_currency;
    assert.equal(reporting.complete,true);
    assert.equal(minor(reporting.totals.cash),expectedFamily+9123n);
    assert.equal(reporting.rates.find(row=>row.currency==="USD").provenance.source,"manual");
    const out=await read("/export");
    assert.ok(out.cash_objects.some(row=>row.account_id===account&&row.object_id===cashCard));
    assert.ok(out.movement_corrections.some(row=>row.operation_id===original));
    assert.equal(out.plan_matches.filter(row=>row.plan_id===rubPlan.id).length,1);
    assert.equal(out.operations.filter(row=>row.id===transfer).length,1);
    await call(cashPath,404,{cookie:other});
    await call(correctionPath,404,{cookie:other});
    assert.deepEqual((await call("/accounts",200,{cookie:other})).data,[]);
}

assert.ok(process.argv[2]===undefined||process.argv[2]==="restore");
if(process.argv[2]===undefined)await seed();
await verify();
console.log("Ledger reconciliation: 559.97 owner, 1060.00 family, 959.99 forecast; dates, retries, shares, currencies and isolation passed.");
