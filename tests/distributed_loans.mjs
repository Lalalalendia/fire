import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie,requestOrigin=origin}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=requestOrigin;}
    const res=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{
    login:"dist-"+randomUUID().slice(0,12),password:"fixture password for distributed loans"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const me=(await call("/people",200,{cookie})).data[0].id;
const stranger=(await call("/people",200,{cookie:other})).data[0].id;
const person=async(label)=>(await call("/people",200,{cookie,body:{label}})).data.id;
const a=await person("Участник А"),b=await person("Участник Б");
const createObject=async(kind,label,session=cookie)=>{
    const id=randomUUID();
    await call("/objects",200,{cookie:session,body:{id,kind,label}});
    return id;
};
const bank=await createObject("loan","Банковский кредит");
const deposit=await createObject("deposit","Вклад");
const foreignBank=await createObject("loan","Чужой кредит",other);
const bank2=await createObject("mortgage","Другой кредит");
const base="/distributed-loans";
const money=amount=>({amount:String(amount),currency:"RUB"});
const terms={
    owner:{
        owner_id:me,
        loan:{
            principal:money(2000000),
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
        reimbursements:[]
    },
    movements:[]
};
const id=randomUUID();
const request={id,bank_object_id:bank,label:"Распределённый кредит",terms};
const url=base+"/"+id;
await call(base,401);
await call(base,403,{cookie,requestOrigin:"https://other.invalid",body:request});
await call(base,404,{cookie,body:{...request,bank_object_id:foreignBank}});
await call(base,422,{cookie,body:{...request,bank_object_id:deposit}});
const wrongBorrower=structuredClone(request);
wrongBorrower.terms.owner.owner_id=a;
wrongBorrower.terms.owner.advances=wrongBorrower.terms.owner.advances.filter(row=>row.participant_id!==a);
await call(base,422,{cookie,body:wrongBorrower});
const foreign=structuredClone(request);
foreign.terms.owner.loan.shares[1].participant_id=stranger;
foreign.terms.owner.loan.payments[0].allocations[1].participant_id=stranger;
foreign.terms.owner.advances[1].participant_id=stranger;
await call(base,404,{cookie,body:foreign});

const created=(await call(base,200,{cookie,body:request})).data;
assert.equal(created.revision,1);
assert.equal(Number(created.result.owner.loan.bank_principal.amount),1700000);
assert.equal(Number(created.result.owner.loan.bank_interest.amount),9780.82);
assert.equal(Number(created.result.owner.owner_claims_total.amount),300000);
assert.equal(Number(created.result.owner.owner_net_cash_outflow.amount),300000);
assert.equal((await call(url,200,{cookie})).data.calculation_version,"dist-01c");
await call(base,409,{cookie,body:{...request,id:randomUUID()}});
await call(url,404,{cookie:other});
await call(url+"/revisions",404,{cookie:other});
await call(url+"/revisions/1",404,{cookie:other});
assert.deepEqual((await call(base,200,{cookie:other})).data.loans,[]);

const changed=structuredClone(terms);
changed.movements.push({id:"received-a",participant_id:a,date:"2026-01-05",amount:money(50000),kind:"receipt"});
changed.owner.reimbursements.push({date:"2026-01-06",participant_id:a,principal:money(50000),interest:money(0)});
const update={revision:1,label:"После возврата",terms:changed};
const updated=(await call(url,200,{cookie,body:update})).data;
assert.equal(updated.revision,2);
assert.equal(Number(updated.result.owner.loan.bank_principal.amount),1700000);
assert.equal(Number(updated.result.owner.owner_claims_total.amount),250000);
assert.equal(Number(updated.result.owner.owner_net_cash_outflow.amount),250000);
assert.equal(Number(updated.result.owner.claims.find(row=>row.participant_id===a).principal.amount),100000);
await call(url,409,{cookie,body:update});
await call(url,404,{cookie:other,body:{...update,revision:2}});
const initial=(await call(url+"/revisions/1",200,{cookie})).data;
assert.equal(initial.label,request.label);
assert.equal(Number(initial.result.owner.owner_claims_total.amount),300000);
const history=(await call(url+"/revisions",200,{cookie})).data;
assert.deepEqual(history.revisions.map(row=>row.revision),[1,2]);
assert.deepEqual((await call(url+"/revisions?after=1",200,{cookie})).data.revisions.map(row=>row.revision),[2]);
await call(url+"/revisions/99",404,{cookie});
const invalid=structuredClone(changed);
invalid.owner.loan.shares[0].principal=money(900000);
invalid.owner.loan.shares[1].principal=money(1100000);
await call(url,422,{cookie,body:{...update,revision:2,terms:invalid}});
assert.equal((await call(url,200,{cookie})).data.revision,2);
const unordered=structuredClone(changed);
unordered.owner.loan.shares.reverse();
const concurrent=await Promise.all([1,2].map(async n=>{
    const response=await fetch(root+url,{method:"POST",
        headers:{"Content-Type":"application/json",Origin:origin,Cookie:cookie},
        body:JSON.stringify({revision:2,label:"Ревизия "+n,terms:unordered})});
    return response.status;
}));
assert.deepEqual(concurrent.sort(),[200,409]);
assert.equal((await call(url,200,{cookie})).data.revision,3);

await call(base,200,{cookie,body:{...request,id:randomUUID(),bank_object_id:bank2,label:"Второй кредит"}});
const list=(await call(base,200,{cookie})).data;
assert.equal(list.loans.length,2);
assert.equal(list.loans.find(row=>row.id===id).revision,3);
assert.equal(Number(list.loans.find(row=>row.id===id).bank_principal.amount),1700000);
assert.equal((await call("/objects/"+bank,200,{cookie})).data.revision,1);
const exported=(await call("/export",200,{cookie})).data;
assert.equal(exported.distributed_loans.length,2);
assert.equal(exported.distributed_loan_people.length,4);
assert.equal(exported.distributed_loan_revisions.length,4);
assert.deepEqual(exported.operations,[]);
assert.deepEqual(exported.entries,[]);
const foreignExport=(await call("/export",200,{cookie:other})).data;
assert.deepEqual(foreignExport.distributed_loans,[]);
assert.deepEqual(foreignExport.distributed_loan_people,[]);
assert.deepEqual(foreignExport.distributed_loan_revisions,[]);
console.log("Distributed loan storage, revision history, profile isolation, and export: PASS");
