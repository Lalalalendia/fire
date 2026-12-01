import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
const date="2001-02-03";
async function call(path,status,{body,cookie}={}){
    const headers=cookie?{Cookie:cookie}:{};
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const response=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json();
    assert.equal(response.status,status,path+" "+JSON.stringify(data));
    return {data,cookie:response.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"fx-report-"+randomUUID().slice(0,12),password:"report currency fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const self=(await call("/people",200,{cookie})).data[0].id;
const family=(await call("/people",200,{cookie,body:{label:"Семья"}})).data.id;
async function account(kind,currency,person_id) {
    return (await call("/accounts",200,{cookie,body:{label:kind+" "+currency,kind,currency,person_id}})).data.id;
}
async function seed(currency,person,amount,counter,happened_on=date) {
    const cash=await account("cash",currency,person),equity=await account("equity",currency,person);
    await call("/operations",200,{cookie,body:{id:randomUUID(),label:"Остаток",happened_on,
        entries:[{account_id:cash,amount},{account_id:equity,amount:counter}]}});
    return cash;
}
await seed("RUB",self,"200","-200");
const usdCash=await seed("USD",self,"1.01","-1.01");
await seed("EUR",family,"10","-10");
const credit=randomUUID();
await call("/objects",200,{cookie,body:{id:credit,kind:"credit_card",label:"Карта USD"}});
await call("/objects/"+credit+"/valuations",200,{cookie,body:{valued_on:date,value:{currency:"USD",amount:"0.02"}}});
async function rate(base,value,start=date,end=date) {
    return (await call("/fx/manual",200,{cookie,body:{base,quote:"RUB",starts_on:start,ends_on:end,rate:value}})).data.id;
}
await rate("USD","89","2001-01-01","2001-12-31");
const dayRate=await rate("USD","90.50");
const report=async(person,session=cookie)=>(await call("/summary?date="+date+"&currency=RUB"+(person?"&person_id="+person:""),200,{cookie:session})).data;
const partial=(await report()).report_currency;
assert.equal(partial.complete,false);
assert.equal(partial.totals,null);
assert.deepEqual(partial.missing_rates,["EUR"]);
assert.equal(Number(partial.valued_subtotal.cash),291.41);
assert.equal(Number(partial.valued_subtotal.debt),1.81);
assert.equal(Number(partial.valued_subtotal.net),289.60);
assert.equal(partial.rates.find(r=>r.currency==="USD").provenance.id,dayRate);
assert.equal((await report(self)).report_currency.complete,true);
assert.equal((await report(family)).report_currency.complete,false);
await rate("EUR","98");
const full=await report();
assert.equal(full.report_currency.complete,true);
assert.equal(Number(full.report_currency.totals.assets),1271.41);
assert.equal(Number(full.report_currency.totals.net),1269.60);
assert.deepEqual(full.totals.map(t=>t.currency),["RUB","USD","EUR"]);
await call("/fx/manual/"+dayRate+"/reset",200,{cookie,body:{}});
assert.equal(Number((await report(self)).report_currency.totals.net),288.11);
assert.deepEqual((await report(null,other)).report_currency.rates,[]);
assert.equal((await call("/summary?date="+date,200,{cookie})).data.report_currency,null);

if(process.env.FIRE_TEST_CBR_FIXTURE==="1"){
    // The test quotes express 25 RUB per 100 KZT and 7 RUB per 1 USD.
    const leapDay="2004-02-29",nextDay="2004-03-01";
    const cash=await seed("KZT",self,"14.14","-14.14",leapDay);
    await seed("KZT",family,"-14.14","14.14",leapDay);
    function rounded(cents,numerator,denominator){
        const magnitude=(cents<0n?-cents:cents)*numerator;
        return (cents<0n?-1n:1n)*((2n*magnitude+denominator)/(2n*denominator));
    }
    function cents(amount){
        assert.match(amount,/^-?\d+(?:\.\d{1,2})?$/);
        const [units,fraction=""]=amount.replace(/^-/,"").split(".");
        return (amount.startsWith("-")?-1n:1n)*(100n*BigInt(units)+BigInt(fraction.padEnd(2,"0")));
    }
    const summary=async(person,currency,on=leapDay,allowOlder=false)=>(await call(
        "/summary?date="+on+"&currency="+currency+"&person_id="+person+"&allow_older="+allowOlder,200,{cookie}
    )).data.report_currency;
    const cross=rounded(1414n,25n,100n*7n);
    const positive=await summary(self,"USD");
    const negative=await summary(family,"USD");
    assert.equal(cents(positive.valued_subtotal.cash),cross+rounded(20000n,1n,7n)+101n);
    assert.equal(cents(negative.valued_subtotal.cash),rounded(-1414n,25n,100n*7n));
    const provenance=positive.rates.find(row=>row.currency==="KZT").provenance;
    assert.equal(provenance.source,"cbr");
    assert.equal(provenance.effective_on,leapDay);
    assert.equal(provenance.ids.length,2);
    const strict=await summary(self,"USD",nextDay);
    assert.ok(strict.missing_rates.includes("KZT"));
    const stale=await summary(self,"USD",nextDay,true);
    assert.equal(stale.rates.find(row=>row.currency==="KZT").provenance.effective_on,leapDay);
    assert.equal(stale.valued_subtotal.cash,positive.valued_subtotal.cash);
    const direct=await summary(self,"RUB");
    assert.equal(cents(direct.valued_subtotal.cash),20000n+rounded(101n,7n,1n)+rounded(1414n,25n,100n));
    const movement={id:randomUUID(),happened_on:leapDay,pay_from:cash,receive_to:usdCash,
        paid:"1.01",received:"0.05",fee:"0.25"};
    await call("/fx/exchange",200,{cookie,body:movement});
    await call("/fx/exchange",200,{cookie,body:movement});
    await call("/fx/exchange",409,{cookie,body:{...movement,fee:"0.26"}});
    const byId=new Map((await call("/accounts",200,{cookie})).data.map(row=>[row.id,row]));
    assert.equal(cents(byId.get(cash).balance),1414n-101n-25n);
    assert.equal(cents(byId.get(usdCash).balance),101n+5n);
    const valuation=(await call("/fx?currency=USD&date="+leapDay,200,{cookie})).data;
    assert.equal(cents(valuation.balances.find(row=>row.currency==="KZT").converted),rounded(-126n,25n,100n*7n));
    assert.equal(cents((await summary(self,"USD")).valued_subtotal.cash),
        rounded(1414n-101n-25n,25n,100n*7n)+rounded(20000n,1n,7n)+106n);
}
console.log("Capital in a reporting currency: dated rates, overrides, rounding, incomplete valuation, owner filters and original balances passed.");
