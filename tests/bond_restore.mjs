import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root=origin+"/api/v1/cabinet",owner="bond-restore-owner",other="bond-restore-other",password="synthetic bond backup password";
const id="8d010203-0000-4000-8000-000000000001",portfolio="8d010203-0000-4000-8000-000000000002",loan="8d010203-0000-4000-8000-000000000003";
const day="2024-01-01",m=amount=>({amount:String(amount),currency:"RUB"}),instrument="bond:"+id;
async function call(path,status,{body,cookie}={}){
  const headers={};if(cookie)headers.Cookie=cookie;if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
  const res=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const data=await res.json();assert.equal(res.status,status,path+" "+JSON.stringify(data).slice(0,500));return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const def=cp=>({name:"Backup issue",nominal:m(1000),nominal_on:day,maturity:"2024-04-01",lot_size:1,
  terms:{kind:"manual",payments:[{date:"2024-01-20",coupon_per_unit:m(cp),redemption_per_unit:m(0)},{date:"2024-04-01",coupon_per_unit:m(cp),redemption_per_unit:m(1000)}]}});
async function check(cookie,otherCookie){
  const get=async(path,status=200)=>(await call(path,status,{cookie})).data;
  const revision1=await get("/bonds/"+id+"?revision=1"),latest=await get("/bonds/"+id);
  assert.equal(revision1.revision,1);assert.equal(Number(revision1.definition.terms.payments[0].coupon_per_unit.amount),50);
  assert.equal(latest.revision,2);assert.equal(latest.archived,true);
  const p=await get("/portfolios/"+portfolio);
  assert.equal(p.revision,1);assert.equal(Number(p.result.positions[0].quantity),3);assert.equal(Number(p.result.positions[0].cost.amount),2800);
  const income=await get("/portfolios/"+portfolio+"/bond-income?through=2024-04-01");
  assert.equal(income.projection.complete,true);assert.equal(Number(income.projection.known_coupon_by_currency.RUB.amount),360);
  assert.equal(Number(income.projection.known_redemption_by_currency.RUB.amount),3000);
  assert.equal(Number(income.cash_accounts[0].balance.amount),1000);
  const snap=await get("/portfolios/"+portfolio+"/bond-mortgage?loan="+loan);
  assert.equal(Number(snap.source.opening_principal.amount),4000);
  assert.equal(Number(snap.source.holdings[0].quantity),3);
  const before=await get("/export");
  assert.equal(before.bond_definitions.length,2);
  const target=(await call("/portfolios/"+portfolio+"/bond-target",200,{cookie,body:{loan,as_of:day,token:snap.token,
    target_month:1,monthly_budget:m(1000),reserve:m(100),include_cash:true,issues:[{instrument,quotes:[],withholding:{kind:"before_tax"}}]}})).data.result;
  assert.equal(Number(target.payoff.amount),3000);
  assert.equal(Number(target.initial.additional_initial_cash.amount),1920);
  assert.equal(target.initial.verified,true);
  assert.deepEqual(await get("/export"),before);
  await call("/bonds/"+id,404,{cookie:otherCookie});
  await call("/portfolios/"+portfolio+"/bond-mortgage?loan="+loan,404,{cookie:otherCookie});
  assert.deepEqual((await call("/export",200,{cookie:otherCookie})).data.bond_definitions,[]);
}
async function seed(){
  const {cookie}=await call("/register",201,{body:{login:owner,password}});
  const otherCookie=(await call("/register",201,{body:{login:other,password}})).cookie;
  const post=async(path,body)=>(await call(path,200,{cookie,body})).data;
  await post("/bonds",{id,definition:def(50)});await post("/bonds",{id,revision:1,definition:def(60),archived:true});
  await post("/portfolios",{id:portfolio,label:"Backup portfolio",input:{as_of:day,trades:[{date:day,account:"Broker",instrument,kind:"opening",quantity:"3",price:m(2800),fee:m(0)}],marks:[]}});
  const cash=await post("/accounts",{kind:"cash",label:"Broker cash",currency:"RUB"}),equity=await post("/accounts",{kind:"equity",label:"Initial capital",currency:"RUB"});
  await post("/operations",{id:randomUUID(),happened_on:day,label:"Opening cash",entries:[{account_id:cash.id,amount:"1000"},{account_id:equity.id,amount:"-1000"}]});
  await post("/portfolios/"+portfolio+"/cash-account",{revision:1,broker_account:"Broker",currency:"RUB",cash_account_id:cash.id});
  await post("/objects",{id:loan,kind:"mortgage",label:"Backup mortgage"});
  await post("/objects/"+loan,{revision:1,label:"Backup mortgage",archived:false,settings:{type:"dated_loan",balance_on:day,terms:{
    principal:m(4000),annual_percent:"0",issued_on:day,first_payment:"2024-02-01",payment_day:1,months:4,kind:"annuity",day_count:"actual_365_fixed"}}});
  await check(cookie,otherCookie);
}
const mode=process.argv[2];assert.ok(["seed","verify"].includes(mode));
if(mode==="seed")await seed();
else{
  const login=async name=>(await call("/login",200,{body:{login:name,password}})).cookie;
  await check(await login(owner),await login(other));
}
console.log("BOND-06 backup "+mode+" PASS: revisions, archive, basis, cash, mortgage target, ownership, no mutations.");
