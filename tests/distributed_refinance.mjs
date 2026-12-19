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

const nextBank=randomUUID();
await call("/objects",200,{cookie,body:{id:nextBank,kind:"loan",label:"Новый договор"}});
const grant=(await call(access,200,{cookie,body:{participant_id:a,
    recipient_login:aUser.login,share_label:"Моя доля"}})).data;
await call(shared+"/accept",200,{cookie:aUser.cookie,body:{code:grant.code}});
const sharePath=shared+"/"+grant.id;
const oldView=(await call(sharePath,200,{cookie:aUser.cookie})).data;
const plan={starts_on:"2026-01-01",entries:[{participant_id:a,due_on:"2026-01-20",amount:money(60000)}]};
const savedPlan=(await call(url+"/contribution-plan",200,{cookie,body:{financial_revision:1,plan_revision:0,plan}})).data;
const statement=url+"/statement-payments",matches=url+"/statement-matches";
const oldRow={external_id:"same-id",date:"2026-01-01",principal:money(300000),interest:money(0)};
const importRows=(revision,rows,contract_index)=>({revision,contract_index,source_ref:"Банк",input:{format:"json",rows}});
await call(statement,200,{cookie,body:importRows(1,[oldRow],0)});
await call(matches,200,{cookie,body:{revision:1,contract_index:0,external_id:"same-id",payment_index:0}});
const initial=(await call(url,200,{cookie})).data;
const request={refinance_on:"2026-01-11",horizon:"2026-01-21",quoted_payoff:money("1709780.82"),
    new_annual_percent:"12",new_day_count:"actual_365_fixed",owner_cash_fee:money(1000)};
const body={revision:1,new_bank_object_id:nextBank,source_ref:"Подтверждённое закрытие",confirmed:true,request};
const path=url+"/refinance";
await call(path,401,{body});
await call(path,403,{cookie,requestOrigin:"https://other.invalid",body});
await call(path,404,{cookie:aUser.cookie,body});
await call(path,422,{cookie,body:{...body,confirmed:false}});
await call(path,409,{cookie,body:{...body,revision:99}});
await call(path,409,{cookie,body:{...body,new_bank_object_id:bank}});
await call(path,422,{cookie,body:{...body,request:{...request,quoted_payoff:money("1709780.81")}}});
assert.deepEqual((await call(url,200,{cookie})).data,initial);
assert.equal((await call(url+"/contracts",200,{cookie})).data.contracts.length,1);
await call(url+"/contracts",404,{cookie:aUser.cookie});
const race=await Promise.all([0,1].map(async()=> {
    const res=await fetch(root+path,{method:"POST",
        headers:{"Content-Type":"application/json",Origin:origin,Cookie:cookie},body:JSON.stringify(body)});
    return res.status;
}));
assert.deepEqual(race.sort(),[200,409]);
let current=(await call(url,200,{cookie})).data;
assert.equal(current.revision,2);
assert.equal(current.bank_object_id,nextBank);
assert.equal(current.calculation_version,"dist-11b");
assert.equal(Number(current.result.owner.loan.bank_principal.amount),1709780.82);
assert.equal(Number(current.result.owner.loan.bank_interest.amount),0);
assert.deepEqual(current.result.owner.claims,initial.result.owner.claims);
assert.equal(Number(current.result.owner.owner_refinance_fees.amount),1000);
assert.deepEqual(current.result.private.lots,initial.result.private.lots);
assert.deepEqual(current.result.participants,initial.result.participants);
assert.equal(Number(current.result.net_account_outflow.amount)-Number(initial.result.net_account_outflow.amount),1000);
assert.deepEqual((await call(url+"/revisions/1",200,{cookie})).data,initial);
const contracts=(await call(url+"/contracts",200,{cookie})).data.contracts;
assert.deepEqual(contracts.map(row=>row.bank_object_id),[bank,nextBank]);
assert.deepEqual(contracts.map(row=>row.start_revision),[1,2]);
const newView=(await call(sharePath,200,{cookie:aUser.cookie})).data;
assert.equal(Number(newView.data.refinanced_bank_interest.amount),4890.41);
assert.equal(Number(newView.data.bank_principal.amount),854890.41);
assert.deepEqual(newView.data.total_obligation,oldView.data.total_obligation);
assert.deepEqual(newView.data.history,oldView.data.history);
assert.equal((await call(url+"/contribution-plan",200,{cookie})).data.plan_revision,savedPlan.plan_revision);
assert.equal((await call(sharePath+"/contribution-plan",200,{cookie:aUser.cookie})).data.configured,true);
assert.deepEqual((await call(statement,200,{cookie})).data.rows,[]);
assert.equal((await call(statement+"?revision=1",200,{cookie})).data.rows[0].status,"matched");
await call(statement+"?revision=1&contract_index=1",404,{cookie});
assert.equal((await call(statement+"?contract_index=0",200,{cookie})).data.rows[0].status,"candidate");
await call(statement,422,{cookie,body:importRows(2,[oldRow],1)});
const tamper=structuredClone(current.terms);
delete tamper.owner.loan.refinancings;
await call(url,422,{cookie,body:{revision:2,label:current.label,terms:tamper}});
const changedPayment=structuredClone(current.terms);
changedPayment.owner.loan.payments[0].date="2026-01-02";
await call(url,422,{cookie,body:{revision:2,label:current.label,terms:changedPayment}});
await call(base,409,{cookie,body:{id:randomUUID(),bank_object_id:bank,label:"Повтор старого договора",terms:initial.terms}});

const funds=structuredClone(current.terms);
funds.owner.loan.as_of="2026-01-21";
funds.movements.push({id:"after-refi",participant_id:a,date:"2026-01-21",amount:money(30000),kind:"receipt"});
await call(url,200,{cookie,body:{revision:2,label:current.label,terms:funds}});
const preview=(await call(url+"/payment-preview",200,{cookie,body:{revision:3,payment:{
    date:"2026-01-21",participant_funding:[{participant_id:a,amount:money(30000)},{participant_id:b,amount:money(12345)}],
    owner_funding:money(0),owner_principal_target:null}}})).data.proposal;
assert.equal(Number(preview.payment.bank_interest.amount),5621.2);
assert.equal(Number(preview.payment.bank_principal.amount),36723.8);
assert.equal(preview.advances.length,0);
await call(url,200,{cookie,body:{revision:3,label:current.label,terms:preview.terms}});
current=(await call(url,200,{cookie})).data;
assert.equal(Number(current.result.owner.loan.bank_principal.amount),1673057.02);
assert.equal(Number(current.result.owner.owner_claims_total.amount),250000);
const newRow={external_id:"same-id",date:"2026-01-21",principal:money("36723.80"),interest:money("5621.20")};
await call(statement,200,{cookie,body:importRows(4,[newRow],1)});
assert.equal((await call(statement,200,{cookie,body:importRows(4,[newRow],1)})).data.duplicates,1);
await call(statement,422,{cookie,body:importRows(4,[newRow],0)});
assert.deepEqual((await call(statement,200,{cookie})).data.rows[0].candidate_indices,[1]);
assert.deepEqual((await call(statement+"?contract_index=0",200,{cookie})).data.rows[0].candidate_indices,[0]);
await call(matches,422,{cookie,body:{revision:4,contract_index:1,external_id:"same-id",payment_index:0}});
await call(matches,200,{cookie,body:{revision:4,contract_index:0,external_id:"same-id",payment_index:0}});
await call(matches,200,{cookie,body:{revision:4,contract_index:1,external_id:"same-id",payment_index:1}});
const exported=(await call("/export",200,{cookie})).data;
assert.equal(exported.distributed_loan_contracts.length,2);
assert.equal(exported.distributed_statement_payments.length,2);
assert.equal(exported.distributed_statement_matches.length,3);
assert.deepEqual(exported.operations,[]);
assert.deepEqual((await call("/export",200,{cookie:aUser.cookie})).data.distributed_loan_contracts,[]);
console.log("Refinance lifecycle: atomic successor contract, immutable prior payments, personal obligations, access and bank statement namespaces PASS");

// QA-29/30/33: matching a configured contract, upcoming facts and bank choices.
const optionsPath=base+"/bank-options";
const options=async()=>(await call(optionsPath,200,{cookie})).data.banks;
assert.ok((await options()).every(row=>row.id!==bank&&row.id!==nextBank),
    "Neither a retired contract nor its active successor is available for a new allocation");
const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
const today=day(0),later=day(7);
const configured=randomUUID(),configuredPath="/objects/"+configured;
const usd=amount=>({amount:String(amount),currency:"USD"});
const configuredTerms={principal:usd(1000),annual_percent:"12",issued_on:today,
    first_payment:day(30),months:12,kind:"annuity",day_count:"actual_365_fixed",
    rate_changes:[{effective_on:day(3),annual_percent:"13"}]};
await call("/objects",200,{cookie,body:{id:configured,kind:"loan",label:"Договор USD"}});
await call(configuredPath,200,{cookie,body:{revision:1,label:"Договор USD",archived:false,
    settings:{type:"dated_loan",loan_origin:"original",balance_on:today,terms:configuredTerms}}});
const picked=(await options()).find(row=>row.id===configured);
assert.equal(Number(picked.opening.principal.amount),1000);
assert.equal(picked.opening.principal.currency,"USD");
assert.equal(Number(picked.opening.annual_percent),12);
assert.equal(Number(picked.opening.rate_changes[0].annual_percent),13);
const configuredId=randomUUID(),configuredLoan=base+"/"+configuredId;
const matching={id:configuredId,bank_object_id:configured,label:"Точное распределение USD",terms:{owner:{
    owner_id:me,loan:{principal:usd(1000),shares:[{participant_id:a,principal:usd(1000)}],
        annual_percent:"12",balance_on:today,as_of:today,day_count:"actual_365_fixed",
        rate_changes:configuredTerms.rate_changes,payments:[]},advances:[],reimbursements:[]},movements:[]}};
for(const alter of [
    loan=>{loan.principal=money(1000);loan.shares[0].principal=money(1000);},
    loan=>{loan.principal=usd(2000);loan.shares[0].principal=usd(2000);},
    loan=>{loan.annual_percent="21";},
    loan=>{loan.rate_changes=[];},
    loan=>{loan.rate_changes[0].annual_percent="19";},
]){
    const candidate=structuredClone(matching);alter(candidate.terms.owner.loan);
    const reject=(await call(base,422,{cookie,body:candidate})).data;
    assert.match(reject.error,/должны совпадать с банковским договором/);
    await call(configuredLoan,404,{cookie});
}
await call(base,200,{cookie,body:matching});
assert.ok((await options()).every(row=>row.id!==configured));
const plannedPayment={date:later,owner_funding:usd(50),participant_funding:[]};
const invalidPreview=(await call(configuredLoan+"/payment-preview",422,{cookie,
    body:{revision:1,payment:plannedPayment}})).data;
assert.match(invalidPreview.error,/не может быть в будущем/);
const todayPayment=(await call(configuredLoan+"/payment-preview",200,{cookie,
    body:{revision:1,payment:{...plannedPayment,date:today}}})).data.proposal;
const futureTerms=todayPayment.terms;
futureTerms.owner.loan.as_of=later;
futureTerms.owner.loan.payments[0].date=later;
const invalidWrite=(await call(configuredLoan,422,{cookie,
    body:{revision:1,label:matching.label,terms:futureTerms}})).data;
assert.match(invalidWrite.error,/не может быть в будущем/);
await call(configuredLoan+"/forecast",200,{cookie,body:{revision:1,
    forecast:{horizon:later,baseline:{steps:[]},alternative:{steps:[{payment:plannedPayment}]}}}});
const unchanged=(await call(configuredLoan,200,{cookie})).data;
assert.equal(unchanged.revision,1);
assert.deepEqual(unchanged.terms.owner.loan.payments,[]);
assert.equal(Number(unchanged.result.owner.loan.bank_principal.amount),1000);
console.log("QA-29/30/33: canonical bank terms, no future payment fact, future projection valid, all used contracts excluded PASS");
