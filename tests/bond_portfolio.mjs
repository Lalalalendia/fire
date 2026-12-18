import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const r=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
    const data=await r.json();
    assert.equal(r.status,status,path+" "+JSON.stringify(data).slice(0,800));
    return {data,cookie:r.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"bond-"+randomUUID().slice(0,12),password:"bond portfolio fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const money=amount=>({amount:String(amount),currency:"RUB"});
const id=randomUUID();
const definition={name:"Частная облигация",nominal:money(1000),nominal_on:"2027-01-01",
    maturity:"2028-12-31",lot_size:1,
    terms:{kind:"regular",coupon:{kind:"fixed_amount",amount:money(50)},interval:{unit:"months",count:6}}};
const request={id,definition};
await call("/bonds",401,{});
const saved=(await call("/bonds",200,{cookie,body:request})).data;
assert.equal(saved.revision,1);
assert.equal(saved.instrument,"bond:"+id);
assert.equal((await call("/bonds",200,{cookie,body:request})).data.revision,1);
assert.equal((await call("/bonds",200,{cookie})).data.bonds.length,1);
await call("/bonds/"+id,404,{cookie:other});
assert.deepEqual((await call("/bonds",200,{cookie:other})).data.bonds,[]);
const change={id,revision:1,definition:{...definition,terms:{...definition.terms,coupon:{kind:"fixed_amount",amount:money(60)}}}};
const second=(await call("/bonds",200,{cookie,body:change})).data;
assert.equal(second.revision,2);
assert.equal((await call("/bonds",200,{cookie,body:change})).data.revision,2);
await call("/bonds",409,{cookie,body:{...change,definition:{...definition,name:"Старая версия"}}});
assert.equal(Number((await call("/bonds/"+id+"?revision=1",200,{cookie})).data.definition.terms.coupon.amount.amount),50);
assert.equal(Number((await call("/bonds/"+id,200,{cookie})).data.definition.terms.coupon.amount.amount),60);
const partialId=randomUUID();
const partial={...definition,name:"Неизвестный купон",terms:{kind:"manual",payments:[]}};
await call("/bonds",200,{cookie,body:{id:partialId,definition:partial}});
const portfolioId=randomUUID();
const buy=(instrument,account,quantity)=>({date:"2027-01-01",account,instrument,kind:"buy",quantity:String(quantity),price:money(900),fee:money(0)});
const opening=(instrument,account,quantity,cost)=>({...buy(instrument,account,quantity),kind:cost===null?"opening_unknown":"opening",price:money(cost??0)});
const trades=[opening(saved.instrument,"Первый счёт",40,null),opening(saved.instrument,"Второй счёт",60,54000),buy("bond:"+partialId,"Первый счёт",2),buy("Обычная акция","Первый счёт",10)];
const input={as_of:"2027-01-01",trades,marks:[]};
await call("/portfolios",200,{cookie,body:{id:portfolioId,label:"Портфель",input}});
const path="/portfolios/"+portfolioId+"/bond-income?through=2028-12-31";
const old=(await call("/portfolios/"+portfolioId,200,{cookie})).data;
const openingUnknown=old.result.positions.find(p=>p.instrument===saved.instrument&&p.account==="Первый счёт");
assert.equal(openingUnknown.cost,null);
assert.equal(openingUnknown.unrealized,null);
assert.equal(Number(old.result.positions.find(p=>p.instrument===saved.instrument&&p.account==="Второй счёт").cost.amount),54000);
const journal=(await call("/portfolios/"+portfolioId+"/ledger",200,{cookie})).data;
assert.ok(journal.trades.every(row=>!row.trade.kind.startsWith("opening")));
await call("/portfolios/"+portfolioId+"/ledger/0?revision=1",422,{cookie});
const result=(await call(path,200,{cookie})).data;
assert.equal(result.portfolio_revision,1);
assert.equal(result.definition_revisions.find(x=>x.id===id).revision,2);
assert.equal(result.projection.complete,false);
assert.equal(result.projection.positions.length,2);
assert.equal(Number(result.projection.positions.find(p=>p.instrument===saved.instrument).quantity),100);
assert.equal(result.projection.days.length,4);
assert.equal(Number(result.projection.known_coupon_by_currency.RUB.amount),24000);
assert.equal(Number(result.projection.known_redemption_by_currency.RUB.amount),100000);
await call(path,404,{cookie:other});
const archived=(await call("/bonds",200,{cookie,body:{...change,revision:2,archived:true}})).data;
assert.equal(archived.revision,3);
assert.equal((await call("/bonds/"+id,200,{cookie})).data.archived,true);
const after=(await call(path,200,{cookie})).data;
assert.deepEqual(after.projection,result.projection);
assert.deepEqual((await call("/portfolios/"+portfolioId,200,{cookie})).data,old);
const exported=(await call("/export",200,{cookie})).data;
assert.equal(exported.bond_definitions.length,4);
assert.equal(exported.bond_definitions.filter(r=>r.id===id).length,3);
assert.ok(exported.bond_definitions.every(r=>!("profile_id" in r)));
assert.deepEqual((await call("/export",200,{cookie:other})).data.bond_definitions,[]);
console.log("BOND-02 cabinet PASS private immutable terms, revisions, incomplete data, shared positions, archive, export and fact isolation");
