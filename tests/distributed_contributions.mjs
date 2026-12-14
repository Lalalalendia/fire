import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie,requestOrigin=origin,method}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=requestOrigin;}
    const res=await fetch(root+path,{method:method??(body===undefined?"GET":"POST"),headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    assert.equal(res.headers.get("cache-control"),"no-store");
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
async function account(){
    const login="share-"+randomUUID().slice(0,12);
    const cookie=(await call("/register",201,{body:{login,password:"fixture password for loan access"}})).cookie;
    return {login,cookie};
}
const owner=await account(),aUser=await account(),bUser=await account(),stranger=await account();
const cookie=owner.cookie;
const me=(await call("/people",200,{cookie})).data[0].id;
const person=async(label)=>(await call("/people",200,{cookie,body:{label}})).data.id;
const a=await person("Участник А"),b=await person("Секретное имя Б");
const extra=await person("Не участвует");
const bank=randomUUID(),id=randomUUID(),base="/distributed-loans",url=base+"/"+id;
const access=url+"/access",shared="/shared-distributed-loans";
await call("/objects",200,{cookie,body:{id:bank,kind:"loan",label:"Закрытое название банка"}});
const money=amount=>({amount:String(amount),currency:"RUB"});
const terms={
    owner:{
        owner_id:me,loan:{principal:money(2000000),
            shares:[{participant_id:a,principal:money(1000000)},{participant_id:b,principal:money(1000000)}],
            annual_percent:"21",rate_changes:[],balance_on:"2026-01-01",as_of:"2026-01-11",
            day_count:"actual_365_fixed",payments:[{
                date:"2026-01-01",bank_principal:money(300000),bank_interest:money(0),
                allocations:[{participant_id:a,principal:money(150000),interest:money(0)},
                    {participant_id:b,principal:money(150000),interest:money(0)}]
            }]
        },
        advances:[{bank_payment_index:0,participant_id:a,principal:money(150000),interest:money(0)},
            {bank_payment_index:0,participant_id:b,principal:money(150000),interest:money(0)}],
        reimbursements:[{date:"2026-01-06",participant_id:a,principal:money(50000),interest:money(0)}]
    },
    movements:[
        {id:"receipt-a",participant_id:a,date:"2026-01-06",amount:money(50000),kind:"receipt"},
        {id:"receipt-b-secret",participant_id:b,date:"2026-01-09",amount:money(12345),kind:"receipt"},
        {id:"receipt-a-interest",participant_id:a,date:"2026-01-11",amount:money(300),kind:"receipt"}
    ],
    private_terms:{agreements:[
        {bank_payment_index:0,participant_id:a,due_on:"2026-01-08",annual_percent:"21"},
        {bank_payment_index:0,participant_id:b,due_on:"2026-01-20",annual_percent:"10"}
    ],interest_payments:[{id:"interest-a",bank_payment_index:0,participant_id:a,date:"2026-01-11",amount:money(300)}]}
};
await call(base,200,{cookie,body:{id,bank_object_id:bank,label:"Закрытое название кредита",terms}});

const path=url+"/contribution-plan";
const read=async(on="2026-01-11")=>(await call(path+"?on="+on,200,{cookie})).data;
const entry=(participant_id,due_on,amount)=>({participant_id,due_on,amount:money(amount)});
const plan={starts_on:"2026-01-01",entries:[
    entry(a,"2026-01-20",30000),entry(a,"2026-01-05",30000),entry(a,"2026-01-10",30000),
    entry(b,"2026-01-15",40000)]};
const body=(plan,plan_revision=0,financial_revision=1)=>({plan,plan_revision,financial_revision});
await call(path,401);
await call(path,404,{cookie:aUser.cookie});
await call(path,404,{cookie:stranger.cookie,body:body(plan)});
await call(path,403,{cookie,requestOrigin:"https://other.invalid",body:body(plan)});
await call(path,409,{cookie,body:body(plan,0,99)});
assert.deepEqual(await read(),{financial_revision:1,plan_revision:0,plan:null,report:null});
await call(path,422,{cookie,body:body({...plan,entries:[...plan.entries,entry(a,"2026-01-05",1)]})});
await call(path,422,{cookie,body:body({...plan,entries:[entry(me,"2026-01-20",100)]})});
await call(path,422,{cookie,body:body({...plan,entries:[entry(extra,"2026-01-20",100)]})});
await call(path,422,{cookie,body:body({...plan,starts_on:"2026-01-06"})});
const initial=(await call(url,200,{cookie})).data;
await call(path,200,{cookie,body:body(plan)});
await call(path,409,{cookie,body:body(plan)});
let data=await read();
assert.equal(data.plan_revision,1);
assert.equal(data.financial_revision,1);
const personReport=(data,person)=>data.report.participants.find(row=>row.participant_id===person);
let pa=personReport(data,a),pb=personReport(data,b);
assert.equal(Number(pa.net_received.amount),50300);
assert.equal(Number(pa.due_through_snapshot.amount),60000);
assert.equal(Number(pa.overdue_at_snapshot.amount),9700);
assert.deepEqual(pa.rows.map(row=>row.status),["covered","overdue_at_snapshot","scheduled"]);
assert.deepEqual(pa.rows.map(row=>Number(row.covered_at_snapshot.amount)),[30000,20300,0]);
assert.equal(Number(pb.net_received.amount),12345);
assert.equal(Number(pb.rows[0].remaining_at_snapshot.amount),27655);
assert.equal(pb.rows[0].status,"due_soon");
assert.equal(personReport(await read("2026-01-20"),a).rows[2].status,"due_today");
assert.equal(personReport(await read("2026-01-21"),a).rows[2].status,"deadline_passed_unverified");
assert.deepEqual((await call(url,200,{cookie})).data,initial);

// One of two concurrent changes wins, without affecting the financial revision.
const race=await Promise.all([0,1].map(async()=> {
    const res=await fetch(root+path,{method:"POST",
        headers:{"Content-Type":"application/json",Origin:origin,Cookie:cookie},
        body:JSON.stringify(body(plan,1))});
    return res.status;
}));
assert.deepEqual(race.sort(),[200,409]);
assert.equal((await read()).plan_revision,2);
assert.deepEqual((await call(url,200,{cookie})).data,initial);

const grant=(await call(access,200,{cookie,body:{participant_id:a,
    recipient_login:aUser.login,share_label:"Моя доля"}})).data;
const sharedA=shared+"/"+grant.id+"/contribution-plan";
await call(sharedA,404,{cookie:aUser.cookie});
await call(shared+"/accept",200,{cookie:aUser.cookie,body:{code:grant.code}});
const individual=(await call(sharedA+"?on=2026-01-11",200,{cookie:aUser.cookie})).data;
assert.equal(individual.configured,true);
assert.equal(Number(individual.contributions.overdue_at_snapshot.amount),9700);
assert.equal(individual.contributions.rows.length,3);
assert.deepEqual(Object.keys(individual).sort(),[
    "as_of","reference_date","snapshot_stale","configured","starts_on","contributions"].sort());
for(const secret of [a,b,id,bank,me,"12345","27655","40000","participant_id","plan_revision","financial_revision"]){
    assert.ok(!JSON.stringify(individual).includes(secret),"Foreign contribution data");
}
await call(sharedA,404,{cookie:bUser.cookie});
await call(sharedA,405,{cookie:aUser.cookie,body:body(plan,2)});

const revised=structuredClone(terms);
revised.owner.loan.as_of="2026-01-12";
revised.movements.push({id:"refund-b",participant_id:b,date:"2026-01-12",amount:money(2345),kind:"refund"});
await call(url,200,{cookie,body:{revision:1,label:"Возврат участнику Б",terms:revised}});
await call(path,409,{cookie,body:body(plan,2,1)});
data=await read("2026-01-12");
assert.equal(data.financial_revision,2);
assert.equal(data.plan_revision,2);
assert.equal(Number(personReport(data,b).net_received.amount),10000);
assert.equal(Number(personReport(data,b).rows[0].remaining_at_snapshot.amount),30000);
await call(path,200,{cookie,body:body({starts_on:plan.starts_on,entries:[]},2,2)});
assert.equal((await read("2026-01-12")).report.participants.length,0);
const empty=(await call(sharedA+"?on=2026-01-12",200,{cookie:aUser.cookie})).data;
assert.equal(empty.configured,false);
assert.equal(empty.contributions,undefined);
await call(access+"/"+grant.id+"/revoke",200,{cookie,body:{}});
await call(sharedA,404,{cookie:aUser.cookie});
const exp=(await call("/export",200,{cookie})).data;
assert.equal(exp.distributed_contribution_plans.length,3);
assert.deepEqual(exp.distributed_contribution_plans.map(row=>row.financial_revision),[1,1,2]);
assert.deepEqual(exp.operations,[]);
assert.deepEqual((await call("/export",200,{cookie:aUser.cookie})).data.distributed_contribution_plans,[]);
console.log("Contribution plan: FIFO net receipts, arrears, revisions, refund, privacy, concurrent saves and export PASS");
