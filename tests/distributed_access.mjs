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
const request={participant_id:a,recipient_login:aUser.login,share_label:"Моя доля А"};
await call(access,401);
await call(shared,401);
await call(access,404,{cookie:aUser.cookie});
await call(access,404,{cookie:aUser.cookie,body:request});
await call(access,403,{cookie,requestOrigin:"https://other.invalid",body:request});
await call(access,404,{cookie,body:{...request,participant_id:extra}});
await call(access,404,{cookie,body:{...request,recipient_login:owner.login}});
await call(access,404,{cookie,body:{...request,recipient_login:"missing-"+randomUUID().slice(0,12)}});
const grant=(await call(access,200,{cookie,body:request})).data;
assert.equal(grant.code.length,43);
assert.ok(Date.parse(grant.expires_at)>Date.now());
const bGrant=(await call(access,200,{cookie,body:{participant_id:b,recipient_login:bUser.login,share_label:"Моя доля Б"}})).data;
await call(access,409,{cookie,body:request});
await call(access,409,{cookie,body:{...request,recipient_login:stranger.login}});
assert.deepEqual((await call(shared,200,{cookie:aUser.cookie})).data.rows,[]);
await call(shared+"/"+grant.id,404,{cookie:aUser.cookie});
await call(shared+"/accept",403,{cookie:aUser.cookie,requestOrigin:"https://other.invalid",body:{code:grant.code}});
await call(shared+"/accept",404,{cookie:stranger.cookie,body:{code:grant.code}});
await call(shared+"/accept",404,{cookie:bUser.cookie,body:{code:grant.code}});
assert.equal((await call(shared+"/accept",200,{cookie:aUser.cookie,body:{code:grant.code}})).data.id,grant.id);
await call(shared+"/accept",404,{cookie:aUser.cookie,body:{code:grant.code}});
await call(shared+"/accept",200,{cookie:bUser.cookie,body:{code:bGrant.code}});
const grants=(await call(access,200,{cookie})).data;
assert.equal(grants.rows.length,2);
assert.ok(grants.rows.every(row=>row.status==="accepted"));
for(const secret of [grant.code,bGrant.code,"invite_hash","recipient_profile_id"]){
    assert.ok(!JSON.stringify(grants).includes(secret),"grant list leaks "+secret);
}
assert.deepEqual((await call(shared,200,{cookie:aUser.cookie})).data.rows,[{id:grant.id,label:request.share_label}]);
const read=async(user,accessId)=> (await call(shared+"/"+accessId,200,{cookie:user.cookie})).data;
const va=await read(aUser,grant.id),vb=await read(bUser,bGrant.id),da=va.data,db=vb.data;
assert.equal(Number(da.initial_principal.amount),1000000);
assert.equal(Number(da.bank_principal.amount),850000);
assert.equal(Number(da.bank_interest.amount),4890.41);
assert.equal(Number(da.advance_principal.amount),100000);
assert.equal(Number(da.private_interest_due.amount),419.18);
assert.equal(Number(da.total_obligation.amount),955309.59);
assert.equal(Number(da.overdue.amount),100419.18);
assert.equal(Number(da.received.amount),50300);
assert.equal(Number(da.unapplied.amount),0);
assert.equal(Number(db.advance_principal.amount),150000);
assert.equal(Number(db.received.amount),12345);
assert.equal(Number(db.unapplied.amount),12345);
assert.equal(Number(db.overdue.amount),0);
assert.deepEqual(da.history.map(row=>row.kind),["bank_payment","receipt","reimbursement","receipt","private_interest"]);
assert.deepEqual(db.history.map(row=>row.kind),["bank_payment","receipt"]);
assert.equal(Number(da.history[0].owner_principal.amount),150000);
assert.equal(Number(da.history[0].own_principal.amount),0);
assert.equal(da.private_agreements.length,1);
assert.equal(db.private_agreements.length,1);
// Assert the public shape, not just absence of one known foreign value.
assert.deepEqual(Object.keys(va).sort(),["data","id","label"]);
assert.deepEqual(Object.keys(da).sort(),[
    "as_of","opening_date","initial_principal","bank_principal","bank_interest",
    "bank_principal_paid","bank_interest_paid","advance_principal","advance_bank_interest",
    "private_interest_due","private_interest_paid","total_obligation","overdue","undated_claims",
    "received","applied_to_bank","reimbursed_owner","refunded","unapplied","private_agreements","history"
].sort());
for(const secret of [id,bank,me,a,b,bUser.login,bGrant.id,bGrant.code,"Секретное имя Б",
    "Закрытое название","receipt-b-secret","12345","2000000","1700000","bank_payment_index",
    "participant_id","owner_id","terms","recipient_profile_id"]){
    assert.ok(!JSON.stringify(va).includes(secret),"participant response leaks "+secret);
}
await call(shared+"/"+bGrant.id,404,{cookie:aUser.cookie});
await call(shared+"/"+grant.id,404,{cookie:bUser.cookie});
await call(shared+"/"+grant.id,404,{cookie:stranger.cookie});
await call(shared+"/"+grant.id,405,{cookie:aUser.cookie,body:{}});
await call(url,404,{cookie:aUser.cookie});
await call(url+"/revisions/1",404,{cookie:aUser.cookie});
await call(url+"/statement-payments",404,{cookie:aUser.cookie});
await call(url+"/revisions/1/bank-checks",404,{cookie:aUser.cookie});
await call(url,404,{cookie:aUser.cookie,body:{revision:1,label:"Попытка",terms}});
await call(access+"/"+grant.id+"/revoke",404,{cookie:aUser.cookie,body:{}});
const exported=(await call("/export",200,{cookie})).data;
assert.equal(exported.distributed_loan_access.length,2);
assert.ok(!JSON.stringify(exported.distributed_loan_access).includes("invite_hash"));
assert.ok(!JSON.stringify(exported.distributed_loan_access).includes(grant.code));
const recipientExport=(await call("/export",200,{cookie:aUser.cookie})).data;
assert.deepEqual(recipientExport.distributed_loans,[]);
assert.deepEqual(recipientExport.distributed_loan_revisions,[]);
assert.deepEqual(recipientExport.distributed_loan_access,[]);

const changed=structuredClone(terms);changed.owner.loan.as_of="2026-01-12";
await call(url,200,{cookie,body:{revision:1,label:"Новая закрытая ревизия",terms:changed}});
const refreshed=await read(aUser,grant.id);
assert.equal(refreshed.data.as_of,"2026-01-12");
assert.ok(Number(refreshed.data.private_interest_due.amount)>419.18);
await call(access+"/"+grant.id+"/revoke",403,{cookie,requestOrigin:"https://other.invalid",body:{}});
await call(access+"/"+grant.id+"/revoke",200,{cookie,body:{}});
await call(access+"/"+grant.id+"/revoke",200,{cookie,body:{}});
await call(shared+"/"+grant.id,404,{cookie:aUser.cookie});
assert.deepEqual((await call(shared,200,{cookie:aUser.cookie})).data.rows,[]);
assert.equal((await read(bUser,bGrant.id)).id,bGrant.id);
const replacement=(await call(access,200,{cookie,body:request})).data;
assert.notEqual(replacement.id,grant.id);
await call(shared+"/accept",404,{cookie:aUser.cookie,body:{code:grant.code}});
const race=await Promise.all([0,1].map(async()=>{
    const res=await fetch(root+shared+"/accept",{method:"POST",
        headers:{"Content-Type":"application/json",Origin:origin,Cookie:aUser.cookie},
        body:JSON.stringify({code:replacement.code})});
    return res.status;
}));
assert.deepEqual(race.sort(),[200,404]);
await call(shared+"/"+replacement.id,200,{cookie:aUser.cookie});
await call(shared+"/"+grant.id,404,{cookie:aUser.cookie});
assert.equal((await call(url,200,{cookie})).data.revision,2);
assert.deepEqual((await call("/export",200,{cookie})).data.operations,[]);
console.log("Distributed participant access: targeted invitations, exact own balances, privacy, read-only views, revocation and concurrent acceptance PASS");
