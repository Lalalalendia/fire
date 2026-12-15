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
    if(status===200)assert.equal(res.headers.get("cache-control"),"no-store");
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"dist-scenario-"+randomUUID().slice(0,12),password:"distributed situation fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const get=async path=>(await call(path,200,{cookie})).data;
const post=async(path,body)=>(await call(path,200,{cookie,body})).data;
const me=(await get("/people"))[0].id;
const a=(await post("/people",{label:"Участник А"})).id,b=(await post("/people",{label:"Участник Б"})).id;
const object=async(kind,label)=>{
    const id=randomUUID();await post("/objects",{id,kind,label});return id;
};

const today=new Date().toISOString().slice(0,10);
const date=delta=>{
    const d=new Date(today+"T00:00:00Z");
    d.setUTCDate(d.getUTCDate()+delta);
    return d.toISOString().slice(0,10);
};
const money=(amount,currency="RUB")=>({amount:String(amount),currency});


const bank=await object("loan","Банковский кредит"),card=await object("cash","Счёт заёмщика");
const account=(await post("/objects/"+card+"/cash",{revision:1,action:"create",currency:"RUB",
    opening_balance:{date:today,amount:"400000"}})).account_id;
const outside=(await post("/accounts",{kind:"cash",label:"Вне ситуации",currency:"RUB"})).id;
const dist=randomUUID(),loanPath="/distributed-loans/"+dist;
const terms={owner:{owner_id:me,loan:{principal:money(2000000),
    shares:[{participant_id:a,principal:money(1000000)},{participant_id:b,principal:money(1000000)}],
    annual_percent:"21",balance_on:today,as_of:today,day_count:"actual_365_fixed",payments:[]},
    advances:[],reimbursements:[]},movements:[]};
await post("/distributed-loans",{id:dist,bank_object_id:bank,label:"Распределённый кредит",terms});
const plan=async(due_on,amount,label)=>(await post("/plans",{account_id:account,due_on,amount:String(amount),label})).ids[0];
const receiptPlan=await plan(date(10),60000,"План взносов участников");
const bankPlan=await plan(date(10),-60000,"План оплаты банку");
const sit=randomUUID(),path="/situations/"+sit,preview=path+"/scenario-preview";
const member=(kind,id)=>({kind,id,valid_from:today,valid_until:null});
await post("/situations",{id:sit,definition:{label:"Распределённый кредит и денежный счёт",starts_on:today,
    members:[member("object",bank),member("object",card),member("distributed_loan",dist),
        member("person",a),member("person",b)]}});
const base={revision:1,as_of:today,through:date(20),changes:[]};
const initial=await post(preview,base);
const source=initial.scenario.distributed_sources[0];
assert.equal(initial.scenario.distributed_sources.length,1);
assert.equal(source.id,dist);
assert.equal(source.revision,1);
assert.equal(source.people[a],"Участник А");
assert.equal(source.people[b],"Участник Б");
assert.equal(initial.scenario.distributed_baseline,null);
assert.deepEqual(initial.scenario.alternative,initial.projection);
const req={...base,baseline_token:initial.scenario.baseline_token};
const receipt=(participant_id,day,amount)=>({id:randomUUID(),participant_id,date:day,kind:"receipt",amount:money(amount)});
const day=date(10),later=date(20);
const receipts=[receipt(a,day,30000),receipt(b,day,30000)];
const funding=[{participant_id:a,amount:money(30000)},{participant_id:b,amount:money(30000)}];
const baselineStep={date:day,receipts,payment:{date:day,participant_funding:funding,owner_funding:money(0)},reimbursements:[]};
const altStep={...baselineStep,payment:{...baselineStep.payment,owner_funding:money(300000)}};
const repayStep={date:later,receipts:[receipt(a,later,50000),receipt(b,later,10000)],payment:null,
    reimbursements:[{date:later,participant_id:a,principal:money(50000),interest:money(0)}]};
const amendment={loan_id:dist,account_id:account,baseline_plan_ids:[receiptPlan,bankPlan],
    baseline:[baselineStep],alternative:[altStep,repayStep]};
const request={...req,distributed_amendments:[amendment]};
const before=await get("/export");
const result=await post(preview,request);
assert.equal(result.scenario.scope,"cash_and_distributed_products");
assert.deepEqual(result.projection,initial.projection);
assert.equal(result.scenario.distributed_effects.length,1);
const effect=result.scenario.distributed_effects[0],A=effect.baseline,B=effect.alternative;
const cents=value=>Math.round(Number(value.amount)*100);
const eq=(value,expected)=>assert.equal(cents(value),expected);
// Independent integer-cent oracle: actual-days 21% / 365, round once per interval.
const interest=(principal,days)=>Number((BigInt(principal)*21n*BigInt(days)+18250n)/36500n);
const initialPrincipal=200000000,firstInterest=interest(initialPrincipal,10);
assert.equal(firstInterest,1150685);
const basePrincipal=initialPrincipal-(6000000-firstInterest);
const altPrincipal=basePrincipal-30000000;
const baseInterest=interest(basePrincipal,10),altInterest=interest(altPrincipal,10);
eq(A.bank_principal,basePrincipal);eq(B.bank_principal,altPrincipal);
eq(A.bank_interest,baseInterest);eq(B.bank_interest,altInterest);
eq(A.personal_claims,0);eq(B.personal_claims,25000000);
eq(A.receivables,basePrincipal+baseInterest);
eq(B.receivables,altPrincipal+altInterest+25000000);
eq(A.held,0);eq(B.held,1000000);
eq(effect.cash_delta,-24000000);
eq(effect.bank_debt_delta,altPrincipal+altInterest-basePrincipal-baseInterest);
eq(effect.receivables_delta,altPrincipal+altInterest+25000000-basePrincipal-baseInterest);
eq(effect.held_liability_delta,1000000);eq(effect.capital_delta,0);
eq(effect.baseline_peak_held,6000000);eq(effect.alternative_peak_held,6000000);
eq(effect.alternative_points[0].position.personal_claims,30000000);
eq(effect.alternative_points[1].position.personal_claims,25000000);
eq(B.participants.cash.find(row=>row.participant_id===b).unapplied,1000000);
eq(B.participants.cash.find(row=>row.participant_id===a).reimbursed_owner,5000000);
assert.deepEqual(new Set(effect.replaced_plan_ids),new Set([receiptPlan,bankPlan]));
const plans=result.scenario.alternative_plans;
assert.equal(plans.length,3);
assert.ok(plans.every(row=>![receiptPlan,bankPlan].includes(row.id)));
assert.deepEqual(plans.filter(row=>row.due_on===day).map(row=>Number(row.amount)).sort((a,b)=>a-b),[-360000,60000]);
assert.equal(Number(plans.find(row=>row.due_on===later).amount),60000);
const baseProjection=result.scenario.distributed_baseline.currencies[0];
const alternative=result.scenario.alternative.currencies[0];
eq(baseProjection.expected.closing,40000000);
eq(alternative.expected.closing,16000000);
eq(baseProjection.expected.reserve,6000000);eq(alternative.expected.reserve,6000000);
eq(alternative.without_inflows.closing,4000000);
assert.equal(alternative.expected.first_below_reserve,day);
assert.equal(alternative.expected.first_shortfall,null);
assert.deepEqual((await post(preview,request)).scenario,result.scenario);
await call(preview,409,{cookie,body:{...base,distributed_amendments:[amendment]}});
await call(preview,404,{cookie:other,body:request});
for(const bad of [
    {...amendment,account_id:outside},{...amendment,loan_id:randomUUID()},
    {...amendment,baseline_plan_ids:[bankPlan]},{...amendment,baseline_plan_ids:[receiptPlan,bankPlan,bankPlan]},
    {...amendment,baseline:[]},{...amendment,alternative:[altStep,altStep]},
    {...amendment,alternative:[{...altStep,payment:{...altStep.payment,date:today}}]},
    {...amendment,alternative:[{...altStep,receipts:[{...receipts[0],kind:"refund"},receipts[1]]}]},
    {...amendment,alternative:[{...altStep,payment:{...altStep.payment,participant_funding:[{participant_id:a,amount:money(60000)}]}}]},
    {...amendment,alternative:[altStep,{...repayStep,reimbursements:[{...repayStep.reimbursements[0],principal:money(60000)}]}]}
])await call(preview,422,{cookie,body:{...req,distributed_amendments:[bad]}});
await call(preview,422,{cookie,body:{...req,distributed_amendments:[amendment,amendment]}});
await call(preview,422,{cookie,body:{...request,changes:[{kind:"omit_plan",plan_id:bankPlan}]}});
// All claims written down conditionally: the legal positions and liquidity
// remain the same. Both paths use identical assumptions.
const recovery=[{participant_id:a,recovery_bps:0},{participant_id:b,recovery_bps:0}];
const riskResult=await post(preview,{...req,distributed_amendments:[{...amendment,recovery_stress:recovery}]});
const riskEffect=riskResult.scenario.distributed_effects[0],risk=riskEffect.credit_risk;
eq(risk.baseline.impairment,basePrincipal+baseInterest);
eq(risk.alternative.impairment,altPrincipal+altInterest+25000000);
eq(risk.alternative.recoverable,0);
eq(risk.alternative_capital_adjustment,-cents(B.receivables));
eq(risk.capital_delta_under_same_assumptions,cents(A.receivables)-cents(B.receivables));
assert.deepEqual(riskEffect.baseline,A);assert.deepEqual(riskEffect.alternative,B);
assert.deepEqual(riskResult.scenario.alternative,result.scenario.alternative);
const half=await post(preview,{...req,distributed_amendments:[{...amendment,recovery_stress:[{participant_id:b,recovery_bps:5000}]}]});
const halfClaim=half.scenario.distributed_effects[0].credit_risk.alternative.participants[b];
eq(halfClaim.recoverable,Math.floor((cents(B.claims_by_participant[b])+1)/2));
for(const invalid of [[{participant_id:me,recovery_bps:0}],[{participant_id:a,recovery_bps:10001}],[recovery[0],recovery[0]]])
    await call(preview,422,{cookie,body:{...req,distributed_amendments:[{...amendment,recovery_stress:invalid}]}});
// Prospective rate changes and exact bank-to-bank refinancing on an independent
// path use the same baseline plan coverage. These are not new loan facts.
const rateStep={date:date(11),rate_change:{effective_on:date(11),annual_percent:"0"}};
const rateResult=await post(preview,{...req,distributed_amendments:[{...amendment,alternative:[baselineStep,rateStep]}]});
const reduced=rateResult.scenario.distributed_effects[0];
eq(reduced.alternative.bank_principal,basePrincipal);
eq(reduced.alternative.bank_interest,0);
eq(reduced.cash_delta,0);
eq(reduced.capital_delta,0);
assert.equal(reduced.alternative_points[1].rate_change.annual_percent,"0");
const refinanceDate=date(15),payoff=basePrincipal+interest(basePrincipal,5);
const refinanceStep={date:refinanceDate,refinance:{refinance_on:refinanceDate,horizon:later,
    quoted_payoff:money((payoff/100).toFixed(2)),new_annual_percent:"0",new_day_count:"actual_365_fixed",owner_cash_fee:money(1000)}};
const afterRefinance={date:later,payment:{date:later,owner_funding:money(1000),participant_funding:[]}};
const refiAmendment={...amendment,alternative:[baselineStep,refinanceStep,afterRefinance]};
const refiRequest={...req,distributed_amendments:[refiAmendment]};
const refi=await post(preview,refiRequest),refiEffect=refi.scenario.distributed_effects[0];
eq(refiEffect.alternative_points[1].refinance.new_principal,payoff);
eq(refiEffect.alternative_points[1].position.personal_claims,0);
eq(refiEffect.alternative.bank_principal,payoff-100000);
eq(refiEffect.alternative.bank_interest,0);
eq(refiEffect.alternative.personal_claims,100000);
eq(refiEffect.alternative.receivables,payoff);
eq(refiEffect.cash_delta,-200000);
eq(refiEffect.capital_delta,-100000);
assert.deepEqual(refi.scenario.alternative_plans.filter(p=>p.due_on===refinanceDate).map(p=>Number(p.amount)),[-1000]);
assert.deepEqual(refi.scenario.alternative_plans.filter(p=>p.due_on===later).map(p=>Number(p.amount)),[-1000]);
for(const bad of [
    {...rateStep,rate_change:{...rateStep.rate_change,effective_on:today}},
    {...refinanceStep,refinance:{...refinanceStep.refinance,quoted_payoff:money(((payoff+1)/100).toFixed(2))}},
    {...refinanceStep,refinance:{...refinanceStep.refinance,horizon:date(19)}},
    {...refinanceStep,receipts:[receipt(a,refinanceDate,10)]}
])await call(preview,422,{cookie,body:{...req,distributed_amendments:[{...amendment,alternative:[baselineStep,bad]}]}});
assert.deepEqual(await get("/export"),before,"Preview must not modify any loan, ledger or plan");
const refiSaved=await post(path+"/scenarios",{id:randomUUID(),scenario_revision:0,label:"Рефинансирование",request:refiRequest});
assert.deepEqual(refiSaved.result,refi);
assert.deepEqual((await get(path+"/scenarios/"+refiSaved.id)).result,refi);
// Saved scenario retains the exact calculation. Later plan matches invalidate the baseline.
const id=randomUUID(),saved=await post(path+"/scenarios",{id,scenario_revision:0,label:"Досрочное погашение",request});
assert.deepEqual(saved.result,result);
assert.deepEqual(saved.assumptions.distributed_amendments[0].baseline_plan_ids,amendment.baseline_plan_ids);

// Compose an ordinary loan with the same distributed borrower account.
const ordinary=await object("loan","Обычный кредит в общем финансировании");
await post("/objects/"+ordinary,{revision:1,label:"Обычный кредит в общем финансировании",archived:false,
    settings:{type:"dated_loan",loan_origin:"original",balance_on:today,terms:{
        principal:money(120000),annual_percent:"0",issued_on:today,first_payment:day,months:2,
        kind:"equal_principal",day_count:"actual_365_fixed",as_of:today}}});
await post("/objects/"+ordinary+"/valuations",{valued_on:today,value:money(120000)});
await post("/objects/"+ordinary+"/schedule",{revision:(await get("/objects/"+ordinary)).revision,
    account_id:account,starts_on:today});
const jointId=randomUUID(),jointPath="/situations/"+jointId,jointPreview=jointPath+"/scenario-preview";
await post("/situations",{id:jointId,definition:{label:"Общий контур двух кредитов",starts_on:today,
    members:[member("object",bank),member("object",card),member("distributed_loan",dist),
        member("person",a),member("person",b),member("object",ordinary)]}});
const jointGroup=randomUUID(),groupPath=jointPath+"/funding-groups/"+jointGroup;
await post(jointPath+"/funding-groups",{id:jointGroup,group_revision:0,situation_revision:1,label:"CFIN",
    members:[{object_id:ordinary,role:"contract",fees:[],fees_complete:true}]});
const fundingRequest={revision:1,as_of:today,amendments:[{object_id:ordinary,prepayments:[
    {date:date(1),amount:money(60000),mode:"reduce_term"}]}]};
const fundingReport=await post(groupPath+"/preview",fundingRequest),jointBase=await post(jointPreview,base);
const fundingPlan=jointBase.plans.find(p=>p.id!==receiptPlan&&p.id!==bankPlan&&p.due_on===day&&Number(p.amount)===-60000);
assert.ok(fundingPlan);
const jointRequest={...base,baseline_token:jointBase.scenario.baseline_token,distributed_amendments:[amendment],
    funding:{group_id:jointGroup,request:fundingRequest,preview_token:fundingReport.preview_token}};
const jointBefore=await get("/export");
const joint=await post(jointPreview,jointRequest);
assert.equal(joint.scenario.scope,"cash_and_combined_products");
assert.deepEqual(joint.scenario.distributed_effects,result.scenario.distributed_effects);
eq(joint.scenario.distributed_baseline.currencies[0].expected.closing,34000000);
eq(joint.scenario.alternative.currencies[0].expected.closing,4000000);
eq(joint.scenario.funding_effect.effects[0].cash_delta,-6000000);
assert.deepEqual(joint.scenario.funding_effect.verified_plan_ids,[fundingPlan.id]);
// The same amount and date are not sufficient authority to claim a
// different product's bank plan. Both adapters otherwise have a valid base.
await call(jointPreview,422,{cookie,body:{...jointRequest,distributed_amendments:[
    {...amendment,baseline_plan_ids:[receiptPlan,fundingPlan.id]}]}});
assert.deepEqual(await get("/export"),jointBefore);

// The new ordinary loan changes the shared account's plans, so the
// original baseline token is stale even before the partial bank match.
await call(preview,409,{cookie,body:request});
const beforeMatch=await post(preview,base);
const matchedRequest={...request,baseline_token:beforeMatch.scenario.baseline_token};
await post(preview,matchedRequest);
const expense=(await post("/accounts",{kind:"expense",label:"Банк",currency:"RUB"})).id;
const op=randomUUID();
await post("/operations",{id:op,happened_on:today,label:"Частичная оплата",
    entries:[{account_id:account,amount:"-50"},{account_id:expense,amount:"50"}]});
await post("/plans/"+bankPlan+"/match",{operation_id:op,amount:"50"});
await call(preview,409,{cookie,body:matchedRequest});
const fresh=await post(preview,base);
await call(preview,422,{cookie,body:{...request,baseline_token:fresh.scenario.baseline_token}});
assert.deepEqual((await get(path+"/scenarios/"+id)).result,result);
assert.equal((await get(loanPath)).revision,1);
console.log("Distributed situation scenarios: exact dated interest, separate claims, gross cash legs, reserve, historical isolation and stale/matched plan rejection PASS");
