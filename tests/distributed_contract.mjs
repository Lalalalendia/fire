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

const path=url+"/contract-preview";
const rate={revision:1,kind:"rate",request:{change:{effective_on:"2026-01-12",annual_percent:"12"},horizon:"2026-01-21"}};
const refinance={revision:1,kind:"refinance",request:{refinance_on:"2026-01-11",horizon:"2026-01-21",
    quoted_payoff:money("1709780.82"),new_annual_percent:"12",new_day_count:"actual_365_fixed",owner_cash_fee:money(1000)}};
await call(path,401,{body:rate});
await call(path,404,{cookie:aUser.cookie,body:rate});
await call(path,403,{cookie,requestOrigin:"https://other.invalid",body:rate});
await call(path,409,{cookie,body:{...rate,revision:99}});
const before=(await call(url,200,{cookie})).data;
const rp=(await call(path,200,{cookie,body:rate})).data;
assert.equal(rp.kind,"rate");
assert.equal(rp.revision,1);
assert.equal(Number(rp.proposal.old_future_interest.amount),9780.82);
assert.equal(Number(rp.proposal.new_future_interest.amount),5589.04);
assert.equal(Number(rp.proposal.bank_interest_saved.amount),4191.78);
assert.equal(rp.proposal.terms.owner.loan.rate_changes.length,1);
assert.equal(rp.proposal.terms.owner.loan.as_of,"2026-01-11");
assert.deepEqual((await call(url,200,{cookie})).data,before);
const rf=(await call(path,200,{cookie,body:refinance})).data.proposal;
assert.equal(Number(rf.new_principal.amount),1709780.82);
assert.equal(Number(rf.new_future_interest.amount),5621.2);
assert.equal(Number(rf.net_savings.amount),3159.62);
assert.equal(Number(rf.personal_claims_at_transition.amount),250830.14);
assert.equal(Number(rf.held_participant_cash_at_transition.amount),12345);
assert.equal(Number(rf.participants.find(row=>row.participant_id===a).new_principal.amount),854890.41);
assert.equal(Number(rf.participants.find(row=>row.participant_id===a).personal_claim_at_transition.amount),100419.18);
assert.equal(Number(rf.participants.find(row=>row.participant_id===b).personal_claim_at_transition.amount),150410.96);
const invalid=structuredClone(refinance);
invalid.request.quoted_payoff=money("1709780.81");
await call(path,422,{cookie,body:invalid});
await call(path,422,{cookie,body:{...rate,request:{...rate.request,change:{effective_on:"2026-01-11",annual_percent:"12"}}}});
assert.deepEqual((await call(url,200,{cookie})).data,before);
const grant=(await call(access,200,{cookie,body:{participant_id:a,recipient_login:aUser.login,share_label:"Моя доля"}})).data;
await call(shared+"/accept",200,{cookie:aUser.cookie,body:{code:grant.code}});
await call(path,404,{cookie:aUser.cookie,body:refinance});
await call(path,404,{cookie:aUser.cookie,body:rate});
const saved=(await call(url,200,{cookie,body:{revision:1,label:"Новая ставка банка",terms:rp.proposal.terms}})).data;
assert.equal(saved.revision,2);
assert.deepEqual(saved.result,before.result);
assert.deepEqual((await call(url+"/revisions/1",200,{cookie})).data.result,before.result);
await call(path,409,{cookie,body:rate});
await call(path,422,{cookie,body:{...rate,revision:2}});
const revised=structuredClone(rp.proposal.terms);
revised.owner.loan.as_of="2026-01-21";
const later=(await call(url,200,{cookie,body:{revision:2,label:"Расчёт после изменения",terms:revised}})).data;
assert.equal(Number(later.result.owner.loan.bank_principal.amount),1700000);
assert.equal(Number(later.result.owner.loan.bank_interest.amount),15369.86);
assert.equal(Number(later.result.owner.owner_claims_total.amount),250000);
const exp=(await call("/export",200,{cookie})).data;
assert.equal(exp.distributed_loans.length,1);
assert.equal(exp.distributed_loan_revisions.length,3);
assert.deepEqual(exp.operations,[]);
console.log("Rate and refinance: exact payoff, future accrual, private obligations, authorization, read-only preview and revision save PASS");
