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

const calendar=url+"/calendar";
const q=on=>calendar+"?on="+on;
const read=async on=>(await call(q(on),200,{cookie})).data;
await call(calendar,401);
await call(calendar,404,{cookie:aUser.cookie});
await call(calendar,404,{cookie:stranger.cookie});
await call(q("2026-01-10"),422,{cookie});
let view=await read("2026-01-11");
assert.equal(view.as_of,"2026-01-11");
assert.equal(view.reference_date,"2026-01-11");
assert.equal(view.snapshot_stale,false);
assert.equal(view.revision,1);
assert.deepEqual(view.bank,{evidence:"missing",next_payment:null});
assert.equal(Number(view.private_overdue_at_snapshot.amount),100419.18);
assert.equal(Number(view.private_undated.amount),0);
assert.deepEqual(view.private_deadlines.map(row=>[row.participant_id,row.status]),[
    [a,"overdue_at_snapshot"],[b,"scheduled"]]);
assert.equal(Number(view.private_deadlines[0].remaining_at_snapshot.amount),100419.18);
assert.equal(Number(view.private_deadlines[1].remaining_at_snapshot.amount),150410.96);
assert.equal((await read("2026-01-12")).private_deadlines[1].status,"scheduled");
view=await read("2026-01-13");
assert.equal(view.snapshot_stale,true);
assert.equal(view.private_deadlines[1].status,"due_soon");
assert.equal(view.private_deadlines[1].days_until,7);
assert.equal((await read("2026-01-20")).private_deadlines[1].status,"due_today");
view=await read("2026-01-21");
assert.equal(view.private_deadlines[1].status,"deadline_passed_unverified");
assert.equal(Number(view.private_overdue_at_snapshot.amount),100419.18);
assert.equal(Number(view.private_deadlines[1].remaining_at_snapshot.amount),150410.96);

const checkPath=url+"/revisions/1/bank-checks";
const check={source_ref:"Банк 11 января",observed:{as_of:"2026-01-11",principal:money(1700000),
    accrued_interest:money("9780.82"),next_payment:{date:"2026-01-15",amount:money(60000)}}};
const record=async value=>call(checkPath,200,{cookie,body:{id:randomUUID(),...value}});
await record(check);
view=await read("2026-01-11");
assert.equal(view.bank.evidence,"recorded");
assert.equal(view.bank.check_status,"match");
assert.equal(view.bank.next_payment.status,"due_soon");
assert.equal(Number(view.bank.next_payment.participant_cash_held.amount),12345);
assert.equal(Number(view.bank.next_payment.minimum_unfunded.amount),47655);
assert.equal((await read("2026-01-15")).bank.next_payment.status,"due_today");
assert.equal((await read("2026-01-16")).bank.next_payment.status,"deadline_passed_unverified");
// A newer observation without a next payment must not silently reuse the old one.
const withoutNext=structuredClone(check);
delete withoutNext.observed.next_payment;
await record(withoutNext);
assert.equal((await read("2026-01-11")).bank.next_payment,null);
// A discrepancy stays visible; aggregate cash coverage is never an allocation guarantee.
const mismatch=structuredClone(check);
mismatch.observed.principal=money(1699999);
mismatch.observed.next_payment.amount=money(10000);
await record(mismatch);
view=await read("2026-01-11");
assert.equal(view.bank.check_status,"mismatch");
assert.equal(Number(view.bank.next_payment.minimum_unfunded.amount),0);
assert.equal(view.bank.next_payment.status,"due_soon");

const grant=(await call(access,200,{cookie,body:{participant_id:a,
    recipient_login:aUser.login,share_label:"Моя доля"}})).data;
const grantB=(await call(access,200,{cookie,body:{participant_id:b,
    recipient_login:bUser.login,share_label:"Доля Б"}})).data;
const sharedA=shared+"/"+grant.id+"/calendar?on=2026-01-21";
await call(sharedA,401);
await call(sharedA,404,{cookie:aUser.cookie});
await call(shared+"/accept",200,{cookie:aUser.cookie,body:{code:grant.code}});
await call(shared+"/accept",200,{cookie:bUser.cookie,body:{code:grantB.code}});
const individual=(await call(sharedA,200,{cookie:aUser.cookie})).data;
assert.deepEqual(Object.keys(individual).sort(),[
    "as_of","reference_date","snapshot_stale","private_overdue_at_snapshot",
    "private_undated","private_deadlines"].sort());
assert.equal(individual.private_deadlines.length,1);
assert.equal(individual.private_deadlines[0].status,"overdue_at_snapshot");
assert.equal(Number(individual.private_overdue_at_snapshot.amount),100419.18);
assert.deepEqual(Object.keys(individual.private_deadlines[0]).sort(),[
    "opened_on","due_on","remaining_at_snapshot","days_until","status"].sort());
for(const secret of [a,b,id,bank,me,grantB.id,"bank","150410","12345","Банк 11 января"]){
    assert.ok(!JSON.stringify(individual).includes(secret),"Foreign calendar data");
}
await call(sharedA,404,{cookie:bUser.cookie});
await call(sharedA,404,{cookie:stranger.cookie});
const before=(await call(url,200,{cookie})).data;
assert.equal(before.revision,1);
assert.equal(before.terms.owner.loan.payments.length,1);
assert.equal(Number(before.result.owner.loan.bank_principal.amount),1700000);
await call(access+"/"+grant.id+"/revoke",200,{cookie,body:{}});
await call(sharedA,404,{cookie:aUser.cookie});

// Changed financial revision invalidates the bank reminder, retains dated and undated private debts.
const revised=structuredClone(terms);
revised.owner.loan.as_of="2026-01-12";
revised.private_terms.agreements[1].due_on=null;
await call(url,200,{cookie,body:{revision:1,label:"Новая ревизия",terms:revised}});
view=await read("2026-01-12");
assert.equal(view.revision,2);
assert.equal(view.bank.evidence,"missing");
assert.equal(view.private_deadlines.length,1);
assert.equal(Number(view.private_undated.amount),150452.05);
assert.ok(Number(view.private_overdue_at_snapshot.amount)>100419.18);

// Legacy personal advances without terms are undated, not silently discarded.
const legacy=structuredClone(terms);
delete legacy.private_terms;
const legacyBank=randomUUID(),legacyId=randomUUID();
await call("/objects",200,{cookie,body:{id:legacyBank,kind:"loan",label:"Старый кредит"}});
await call(base,200,{cookie,body:{id:legacyId,bank_object_id:legacyBank,label:"Без сроков",terms:legacy}});
const legacyCalendar=(await call(base+"/"+legacyId+"/calendar?on=2026-01-11",200,{cookie})).data;
assert.equal(Number(legacyCalendar.private_undated.amount),250000);
assert.equal(Number(legacyCalendar.private_overdue_at_snapshot.amount),0);
assert.deepEqual(legacyCalendar.private_deadlines,[]);
assert.deepEqual((await call("/export",200,{cookie})).data.operations,[]);
console.log("Distributed calendar: exact deadlines, stale snapshot, bank evidence, funding gap, private-only sharing and no financial writes PASS");
