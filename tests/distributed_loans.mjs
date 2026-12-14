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

const checksFor=revision=>url+"/revisions/"+revision+"/bank-checks";
const check={
    id:randomUUID(),source_ref:"Выписка 11 января",
    observed:{as_of:"2026-01-11",principal:money(1700000),accrued_interest:money("9780.82"),
        next_payment:{date:"2026-01-25",amount:money(60000)}}
};
await call(checksFor(1),401);
await call(checksFor(1),404,{cookie:other});
await call(checksFor(1),404,{cookie:other,body:check});
await call(checksFor(99),404,{cookie,body:check});
await call(checksFor(1),403,{cookie,requestOrigin:"https://other.invalid",body:check});
await call(checksFor(1),422,{cookie,body:{...check,observed:{...check.observed,as_of:"2026-01-12"}}});
const matching=(await call(checksFor(1),200,{cookie,body:check})).data;
assert.equal(matching.comparison.status,"match");
assert.equal(matching.check_version,"dist-bank-v1");
assert.equal(Number(matching.comparison.principal_delta.amount),0);
assert.equal(Number(matching.comparison.interest_delta.amount),0);
assert.equal(Number(matching.comparison.observed.next_payment.amount.amount),60000);
await call(checksFor(1),409,{cookie,body:check});
assert.equal((await call(checksFor(3),200,{cookie})).data.checks.length,0);

const mismatch=(await call(checksFor(3),200,{cookie,body:{
    ...check,id:randomUUID(),observed:{...check.observed,principal:money("1699999.77"),
        accrued_interest:money("9781.05")}
}})).data;
assert.equal(mismatch.comparison.status,"mismatch");
assert.equal(Number(mismatch.comparison.principal_delta.amount),-0.23);
assert.equal(Number(mismatch.comparison.interest_delta.amount),0.23);
const partial=(await call(checksFor(3),200,{cookie,body:{
    ...check,id:randomUUID(),observed:{as_of:check.observed.as_of,principal:money(1700000)}
}})).data;
assert.equal(partial.comparison.status,"principal_only");
assert.equal(partial.comparison.interest_delta,null);

const before=(await call(url,200,{cookie})).data;
assert.equal(before.revision,3);
assert.equal(Number(before.result.owner.loan.bank_principal.amount),1700000);
assert.equal(Number(before.result.owner.owner_claims_total.amount),250000);
const revised=(await call(url,200,{cookie,body:{revision:3,label:"Новая ревизия",terms:changed}})).data;
assert.equal(revised.revision,4);
assert.equal((await call(checksFor(4),200,{cookie})).data.checks.length,0);
assert.equal((await call(checksFor(3),200,{cookie})).data.checks.length,2);
assert.equal((await call(checksFor(1),200,{cookie})).data.checks.length,1);
const reconciledExport=(await call("/export",200,{cookie})).data;
assert.equal(reconciledExport.distributed_loan_bank_checks.length,3);
assert.deepEqual(reconciledExport.operations,[]);
assert.deepEqual((await call("/export",200,{cookie:other})).data.distributed_loan_bank_checks,[]);
console.log("Distributed bank reconciliation, historical evidence and isolation: PASS");

const withReceipt=structuredClone(changed);
withReceipt.movements.push({id:"next-receipt-a",participant_id:a,date:"2026-01-11",
    amount:money(100000),kind:"receipt"});
const receiptRevision=(await call(url,200,{cookie,body:{revision:4,label:"Новый взнос",terms:withReceipt}})).data;
assert.equal(receiptRevision.revision,5);
const previewPath=url+"/payment-preview";
const proposalRequest={revision:5,payment:{date:"2026-01-11",
    participant_funding:[{participant_id:a,amount:money(100000)}],
    owner_funding:money(100000),owner_principal_target:b}};
await call(previewPath,401,{body:proposalRequest});
await call(previewPath,404,{cookie:other,body:proposalRequest});
await call(previewPath,403,{cookie,requestOrigin:"https://other.invalid",body:proposalRequest});
await call(previewPath,409,{cookie,body:{...proposalRequest,revision:4}});
await call(previewPath,422,{cookie,body:{...proposalRequest,payment:{
    ...proposalRequest.payment,owner_funding:money(0)}}});
const preview=(await call(previewPath,200,{cookie,body:proposalRequest})).data;
assert.equal(preview.revision,5);
const proposed=preview.proposal;
assert.equal(Number(proposed.payment.bank_interest.amount),9780.82);
assert.equal(Number(proposed.payment.bank_principal.amount),190219.18);
assert.equal(Number(proposed.result.owner.loan.bank_principal.amount),1509780.82);
assert.equal(Number(proposed.result.owner.owner_claims_total.amount),350000);
assert.equal(Number(proposed.result.cash_held.amount),0);
assert.equal(Number(proposed.advances.find(row=>row.participant_id===b).principal.amount),95109.59);
assert.equal(Number(proposed.advances.find(row=>row.participant_id===b).interest.amount),4890.41);
// Preview has no side effects; confirmation is an explicit revision save.
const still=(await call(url,200,{cookie})).data;
assert.equal(still.revision,5);
assert.equal(Number(still.result.owner.loan.bank_principal.amount),1700000);
const applied=(await call(url,200,{cookie,body:{revision:5,label:"Банк подтвердил платёж",
    terms:proposed.terms}})).data;
assert.equal(applied.revision,6);
assert.deepEqual(applied.result,proposed.result);
await call(previewPath,409,{cookie,body:proposalRequest});
assert.deepEqual((await call("/export",200,{cookie})).data.operations,[]);
console.log("Distributed payment preview, funding, confirmation and revision checks: PASS");

const privateTerms=structuredClone(proposed.terms);
privateTerms.private_terms={
    agreements:[{bank_payment_index:0,participant_id:a,due_on:"2026-01-08",annual_percent:"21"}],
    interest_payments:[{id:"private-interest-a",bank_payment_index:0,participant_id:a,
        date:"2026-01-11",amount:money(300)}]
};
privateTerms.movements.push({id:"private-receipt-a",participant_id:a,date:"2026-01-11",
    amount:money(300),kind:"receipt"});
const privateWrite={revision:6,label:"Личные авансы и проценты",terms:privateTerms};
const savedPrivate=(await call(url,200,{cookie,body:privateWrite})).data;
assert.equal(savedPrivate.revision,7);
assert.equal(Number(savedPrivate.result.owner.loan.bank_principal.amount),1509780.82);
assert.equal(Number(savedPrivate.result.owner.owner_claims_total.amount),350000);
assert.equal(Number(savedPrivate.result.private.private_interest_due.amount),419.18);
assert.equal(Number(savedPrivate.result.private.private_interest_paid.amount),300);
assert.equal(Number(savedPrivate.result.private.remaining_claims.amount),350419.18);
assert.equal(Number(savedPrivate.result.private.overdue.amount),100419.18);
assert.equal(Number(savedPrivate.result.private.undated_claims.amount),250000);
assert.equal(Number(savedPrivate.result.private.owner_net_cash_outflow_after_interest.amount),349700);
assert.equal(Number(savedPrivate.result.cash_held.amount),0);
assert.equal((await call(url,200,{cookie})).data.calculation_version,"dist-05");
const privateList=(await call(base,200,{cookie})).data.loans.find(row=>row.id===id);
assert.equal(Number(privateList.private_overdue.amount),100419.18);
assert.equal(Number(privateList.private_claims_total.amount),350419.18);
assert.equal((await call(url+"/revisions/6",200,{cookie})).data.calculation_version,"dist-01c");
assert.equal((await call(url+"/revisions/6",200,{cookie})).data.result.private,undefined);

const missing=structuredClone(privateTerms);
delete missing.private_terms;
await call(url,422,{cookie,body:{revision:7,label:"Неявное удаление",terms:missing}});
const excess=structuredClone(privateTerms);
excess.private_terms.interest_payments[0].amount=money(720);
await call(url,422,{cookie,body:{revision:7,label:"Лишние проценты",terms:excess}});
assert.equal((await call(url,200,{cookie})).data.revision,7);

const nextPreview=(await call(previewPath,200,{cookie,body:{revision:7,payment:{
    date:"2026-01-11",owner_funding:money(100),owner_principal_target:a}
}})).data.proposal;
assert.equal(Number(nextPreview.result.private.private_interest_due.amount),419.18);
assert.equal(Number(nextPreview.result.private.remaining_claims.amount),350519.18);
assert.equal(nextPreview.terms.private_terms.agreements.length,1);
assert.deepEqual(nextPreview.terms.private_terms.interest_payments,privateTerms.private_terms.interest_payments);
const privateExport=(await call("/export",200,{cookie})).data;
assert.equal(privateExport.distributed_loan_revisions.find(row=>row.loan_id===id&&row.revision===7)
    .calculation_version,"dist-05");
assert.deepEqual(privateExport.operations,[]);
console.log("Private advances, interest, overdue dates, legacy revisions and cash conservation: PASS");

const forecastPath=url+"/forecast";
const forecastStep=ownerAmount=>({
    payment:{
        date:"2026-01-21",owner_funding:money(ownerAmount),
        participant_funding:[a,b].map(participant_id=>({participant_id,amount:money(30000)}))
    },
    receipts:[a,b].map(participant_id=>({
        id:"forecast-"+participant_id,participant_id,date:"2026-01-21",
        amount:money(30000),kind:"receipt"
    }))
});
const forecastBody={revision:7,forecast:{
    horizon:"2026-01-31",
    baseline:{steps:[forecastStep(0)]},
    alternative:{steps:[forecastStep(100000)]}
}};
await call(forecastPath,401,{body:forecastBody});
await call(forecastPath,404,{cookie:other,body:forecastBody});
await call(forecastPath,403,{cookie,requestOrigin:"https://other.invalid",body:forecastBody});
await call(forecastPath,409,{cookie,body:{...forecastBody,revision:6}});
const forecastBefore=(await call(url,200,{cookie})).data;
const comparison=(await call(forecastPath,200,{cookie,body:forecastBody})).data.comparison;
assert.equal(Number(comparison.baseline.closing.bank_principal.amount),1458467.23);
assert.equal(Number(comparison.alternative.closing.bank_principal.amount),1358467.23);
assert.equal(Number(comparison.bank_interest_saved.amount),575.34);
assert.equal(Number(comparison.bank_principal_reduced.amount),100000);
assert.equal(Number(comparison.additional_owner_outflow.amount),100000);
assert.equal(Number(comparison.additional_personal_claims.amount),100000);
assert.equal(comparison.alternative.points.length,3);
assert.equal(comparison.alternative.closing.date,"2026-01-31");
assert.equal(comparison.alternative.closing.participants.length,2);
assert.deepEqual((await call(url,200,{cookie})).data,forecastBefore);
const invalidForecast=structuredClone(forecastBody);
invalidForecast.forecast.alternative.steps[0].receipts=[];
await call(forecastPath,422,{cookie,body:invalidForecast});
const forecastExport=(await call("/export",200,{cookie})).data;
assert.equal(Math.max(...forecastExport.distributed_loan_revisions
    .filter(row=>row.loan_id===id).map(row=>row.revision)),7);
assert.deepEqual(forecastExport.operations,[]);
console.log("Distributed forecast comparison, dated participant schedules and read-only isolation: PASS");
