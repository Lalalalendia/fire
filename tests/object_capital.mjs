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
console.log("Capital: dated property and debt snapshots, optional value, exact family shares, contract debt, cash ownership, history and isolation passed.");
