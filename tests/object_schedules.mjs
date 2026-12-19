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
const register=()=>call("/register",201,{body:{login:"sch-"+randomUUID().slice(0,12),password:"schedule fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const self=(await call("/people",200,{cookie})).data[0].id;
const mom=(await call("/people",200,{cookie,body:{label:"Мама"}})).data.id;
const stranger=(await call("/people",200,{cookie:other})).data[0].id;
const account=async(label,kind,person_id,currency="RUB")=>(await call("/accounts",200,{cookie,body:{label,kind,person_id,currency}})).data.id;
const cash=await account("Деньги","cash",self), family=await account("Счёт мамы","cash",mom);
const expense=await account("Погашение","expense",mom), usd=await account("USD","cash",self,"USD");
const money=amount=>({amount:String(amount),currency:"RUB"});
const loan={type:"loan",balance_on:"2020-01-01",terms:{principal:money(2000),annual_percent:"0",months:2,first_payment:"2020-02-01",kind:"annuity"}};
async function create(kind,label,settings){
    const id=randomUUID();
    await call("/objects",200,{cookie,body:{id,kind,label}});
    await call("/objects/"+id,200,{cookie,body:{revision:1,label,archived:false,settings}});
    return id;
}
const loanId=await create("loan","Кредит",loan);
const depositId=await create("deposit","Вклад",{type:"deposit",terms:{principal:money(1100),annual_percent:"0",start:"2020-01-01",maturity:"2020-03-01",payment:"monthly_payout"}});
const bind=(id,revision,account_id,status=200,starts_on="2020-02-01")=>call("/objects/"+id+"/schedule",status,{cookie,body:{revision,account_id,starts_on}});
await bind(loanId,2,usd,422);
await bind(loanId,2,family);
const expired=await bind(depositId,2,cash,422,"2020-03-02");
assert.match(JSON.stringify(expired.data),/Последняя выплата: 2020-03-01/);
await bind(depositId,2,cash);
await bind(loanId,3,family);
const plans=()=>call("/plans",200,{cookie}).then(x=>x.data);
let list=await plans();
assert.equal(list.length,3);
const first=list.find(p=>p.label==="Кредит"&&p.due_on==="2020-02-01");
assert.equal(Number(first.amount),-1000);
const second=list.find(p=>p.label==="Кредит"&&p.due_on==="2020-03-01");
const changed={...loan,terms:{...loan.terms,principal:money(3000)}};
await call("/objects/"+loanId,200,{cookie,body:{revision:4,label:"Кредит",archived:false,settings:changed}});
list=await plans();assert.equal(list.length,3);assert.ok(list.every(p=>p.id!==first.id&&p.id!==second.id));
const firstNew=list.find(p=>p.label==="Кредит"&&p.due_on==="2020-02-01");
assert.equal(Number(firstNew.amount),-1500);
const preview=async(id)=>(await call("/objects",200,{cookie})).data.objects.find(o=>o.id===id).preview;
assert.equal((await preview(loanId)).next_event.value.amount,"1500.00");
assert.equal((await preview(depositId)).next_event.direction,"in");
assert.equal((await preview(depositId)).next_event.value.amount,"1100.00");
const op=randomUUID();
await call("/operations",200,{cookie,body:{id:op,happened_on:"2020-02-01",label:"Часть платежа",entries:[{account_id:family,amount:"-500"},{account_id:expense,amount:"500"}]}});
await call("/plans/"+firstNew.id+"/match",200,{cookie,body:{operation_id:op,amount:"500"}});
assert.equal((await preview(loanId)).next_event.value.amount,"1000.00");
await call("/objects/"+loanId,422,{cookie,body:{revision:5,label:"Кредит",archived:false,settings:loan}});
await call("/objects/"+loanId,422,{cookie,body:{revision:5,label:"Кредит",archived:true,settings:changed}});
await call("/objects/"+loanId+"/movements/planned/"+firstNew.id+"/remove",404,{cookie,body:{}});
await bind(loanId,5,family,422,"2020-03-01");
await call("/objects/"+loanId+"/schedule",404,{cookie:other,body:{revision:5,account_id:cash,starts_on:"2020-02-01"}});
const cal=person=>call("/calendar?as_of=2020-02-01&through=2020-03-01"+(person?"&person_id="+person:""),200,{cookie}).then(x=>x.data.forecast);
assert.equal(Number((await cal(mom)).closing.RUB.amount),-3000);
assert.equal(Number((await cal(self)).closing.RUB.amount),1100);
assert.equal(Number((await cal()).closing.RUB.amount),-1900);
await call("/calendar?as_of=2020-02-01&through=2020-03-01&person_id="+stranger,404,{cookie});
const exported=(await call("/export",200,{cookie})).data;
assert.equal(exported.schedule_bindings.length,2);
assert.equal(exported.object_plans.length,3);
assert.ok(exported.object_plans.every(p=>p.generated));
// A partially reconciled plan blocks removal; unmatched generated plans disappear atomically.
await call("/objects/"+loanId+"/remove",422,{cookie,body:{revision:5}});
assert.deepEqual((await plans()).map(p=>p.id).sort(),list.map(p=>p.id).sort());
const unbind=(id,revision,status=200,session=cookie)=>
    call("/objects/"+id+"/schedule/disable",status,{cookie:session,body:{revision}});
await unbind(loanId,5,422);
await unbind(depositId,3,404,other);
assert.deepEqual((await plans()).map(p=>p.id).sort(),list.map(p=>p.id).sort());
await unbind(depositId,3);
assert.equal((await call("/objects/"+depositId,200,{cookie})).data.schedule_binding,null);
assert.equal((await plans()).length,2);
await bind(depositId,4,cash);
const depositRevision=(await call("/objects/"+depositId,200,{cookie})).data.revision;
const beforeDelete=await call("/export",200,{cookie});
const deleted=(await call("/objects/"+depositId+"/remove",200,{cookie,body:{revision:depositRevision}})).data;
assert.equal(deleted.removed_plans,1);
await call("/objects/"+depositId,404,{cookie});
assert.equal((await plans()).length,2);
const afterDelete=(await call("/export",200,{cookie})).data;
assert.deepEqual(afterDelete.operations,beforeDelete.data.operations);
assert.deepEqual(afterDelete.entries,beforeDelete.data.entries);
assert.ok(!afterDelete.schedule_bindings.some(row=>row.object_id===depositId));
const full=randomUUID();
await call("/operations",200,{cookie,body:{id:full,happened_on:"2020-02-02",label:"Остаток платежа",
    entries:[{account_id:family,amount:"-1000"},{account_id:expense,amount:"1000"}]}});
await call("/plans/"+firstNew.id+"/match",200,{cookie,body:{operation_id:full,amount:"1000"}});
const beforeDisable=(await call("/export",200,{cookie})).data;
await unbind(loanId,5);
const afterDisable=(await call("/export",200,{cookie})).data;
assert.deepEqual(afterDisable.operations,beforeDisable.operations);
assert.deepEqual(afterDisable.entries,beforeDisable.entries);
assert.deepEqual(afterDisable.plan_matches,beforeDisable.plan_matches);
assert.deepEqual(afterDisable.object_plans.map(p=>p.plan_id),[firstNew.id]);
assert.ok(!afterDisable.schedule_bindings.some(row=>row.object_id===loanId));

console.log("Object schedules: single plan source, date/currency/account binding, idempotent regeneration, protected partial reconciliation, person calendars, export passed.");
