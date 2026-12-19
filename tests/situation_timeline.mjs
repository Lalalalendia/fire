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
    if(status===200)assert.equal(res.headers.get("cache-control"),"no-store");
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"sit-"+randomUUID().slice(0,12),password:"situation fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const me=(await call("/people",200,{cookie})).data[0].id;
const stranger=(await call("/people",200,{cookie:other})).data[0].id;
const person=async(label)=>(await call("/people",200,{cookie,body:{label}})).data.id;
// These participants have no user accounts or invitations.
const a=await person("Участник А"),b=await person("Участник Б");
const object=async(kind,label,session=cookie)=>{
    const id=randomUUID();
    await call("/objects",200,{cookie:session,body:{id,kind,label}});
    return id;
};
const property=await object("property","Недвижимость"),portfolio=await object("portfolio","Портфель");
const bank=await object("mortgage","Кредит под залог"),foreign=await object("loan","Чужой кредит",other);
const money=amount=>({amount:String(amount),currency:"RUB"});
const issue=randomUUID(),issueName="Тестовый выпуск в истории";
const {instrument}=(await call("/bonds",200,{cookie,body:{id:issue,definition:{
  name:issueName,nominal:money(1000),nominal_on:"2026-01-01",maturity:"2027-01-01",lot_size:1,
  terms:{kind:"regular",coupon:{kind:"fixed_amount",amount:money(60)},interval:{unit:"months",count:6}}
}}})).data;
const portfolioId=(await call("/objects/"+portfolio+"/portfolio",200,{cookie,body:{portfolio_id:null}})).data.portfolio_id;
await call("/portfolios",200,{cookie,body:{id:portfolioId,revision:1,label:"Портфель",input:{
    as_of:"2026-01-15",trades:[{date:"2026-01-01",account:"Брокер",instrument,kind:"buy",
        quantity:"2",price:money(100),fee:money(0)}],marks:[{date:"2026-01-15",instrument,price:money(120)}]
}}});
const margin=(await call("/objects/"+portfolio+"/margins",200,{cookie,body:{broker_account:"Брокер",currency:"RUB"}})).data.id;
assert.ok(!(await call("/objects",200,{cookie})).data.objects.some(row=>row.id===margin));
const dist=randomUUID();
await call("/distributed-loans",200,{cookie,body:{id:dist,bank_object_id:bank,label:"Выданные деньги",terms:{
    owner:{owner_id:me,loan:{principal:money(2000000),
        shares:[{participant_id:a,principal:money(1000000)},{participant_id:b,principal:money(1000000)}],
        annual_percent:"21",rate_changes:[],balance_on:"2026-01-01",as_of:"2026-01-01",
        day_count:"actual_365_fixed",payments:[]},advances:[],reimbursements:[]},movements:[]
}}});
const foreignDist=randomUUID();
await call("/distributed-loans",200,{cookie:other,body:{id:foreignDist,bank_object_id:foreign,label:"Чужой расчёт",terms:{
    owner:{owner_id:stranger,loan:{principal:money(1000),shares:[{participant_id:stranger,principal:money(1000)}],
        annual_percent:"0",rate_changes:[],balance_on:"2026-01-01",as_of:"2026-01-01",
        day_count:"actual_365_fixed",payments:[]},advances:[],reimbursements:[]},movements:[]
}}});
const account=async(label)=>(await call("/accounts",200,{cookie,body:{kind:"cash",label,currency:"RUB"}})).data.id;
const cash=await account("Брокерский счёт"),unrelatedCash=await account("Вне ситуации");
const funding=await object("income","Пополнение портфеля"),unrelated=await object("income","Не относится к ситуации");
const movement=async(object_id,account_id,date,label,amount,kind="actual",occurrences=1)=>{
    const id=randomUUID();
    await call("/objects/"+object_id+"/movements",200,{cookie,body:{id,account_id,date,label,
        amount:String(amount),kind,occurrences}});
    return id;
};
const deposit=await movement(funding,cash,"2026-01-01","Пополнение",1000);
const hidden=await movement(unrelated,unrelatedCash,"2026-01-01","Посторонний доход",999);
const currentPortfolio=(await call("/portfolios/"+portfolioId,200,{cookie})).data;
const input=structuredClone(currentPortfolio.input);
input.trades.push({date:"2026-01-05",account:"Брокер",instrument,kind:"income",
    quantity:"0",price:money(40),fee:money(0)});
await call("/portfolios",200,{cookie,body:{id:portfolioId,revision:currentPortfolio.revision,label:"Портфель",input}});
const revision=(await call("/portfolios/"+portfolioId,200,{cookie})).data.revision;
const posted=randomUUID();
await call("/portfolios/"+portfolioId+"/ledger/0/posting",200,{cookie,body:{
    id:posted,revision,cash_account_id:cash}});
const plans=(await call("/objects/"+funding+"/movements",200,{cookie,body:{
    id:randomUUID(),account_id:cash,date:"2026-01-15",label:"Будущие пополнения",amount:"100",
    kind:"planned",occurrences:103}})).data.ids;
assert.equal(plans.length,103);
for(const [date,value] of [["2026-01-01",8000000],["2026-01-15",8100000],["2026-01-20",8200000]]){
    await call("/objects/"+property+"/valuations",200,{cookie,body:{valued_on:date,value:money(value)}});
}
await call("/objects/"+margin,200,{cookie,body:{revision:1,label:"Маржинальное кредитование",archived:false,
    settings:{type:"margin",terms:{start:"2026-01-10",end:"2026-01-15",currency:"RUB",
        balances:[{date:"2026-01-10",debt:money(1000000)}],
        tariffs:[{effective_from:"2026-01-10",free_limit:money(0),charge_on_excess:false,day_basis:365,
            charge_weekends:true,tiers:[{from_debt:money(0),charge:{by:"annual_percent",value:"22"}}]}]}}}});
await call("/objects/"+bank,200,{cookie,body:{revision:1,label:"Кредит под залог",archived:false,
    settings:{type:"loan",balance_on:"2026-01-01",terms:{principal:money(2000000),annual_percent:"21",
        first_payment:"2026-02-01",months:36,kind:"annuity"}}}});
const url="/distributed-loans/"+dist;
const saved=(await call(url,200,{cookie})).data;
const terms=structuredClone(saved.terms);
terms.owner.loan.as_of="2026-01-11";
terms.owner.loan.payments=[{date:"2026-01-01",bank_principal:money(300000),bank_interest:money(0),
    allocations:[{participant_id:a,principal:money(150000),interest:money(0)},
        {participant_id:b,principal:money(150000),interest:money(0)}]}];
terms.owner.advances=[{bank_payment_index:0,participant_id:a,principal:money(150000),interest:money(0)},
    {bank_payment_index:0,participant_id:b,principal:money(150000),interest:money(0)}];
terms.owner.reimbursements=[{date:"2026-01-06",participant_id:a,principal:money(50000),interest:money(0)}];
terms.movements=[{id:"receipt-a",participant_id:a,date:"2026-01-06",amount:money(50000),kind:"receipt"},
    {id:"receipt-b",participant_id:b,date:"2026-01-09",amount:money(12345),kind:"receipt"}];
terms.owner.loan.rate_changes=[{effective_on:"2026-01-20",annual_percent:"18"}];
await call(url,200,{cookie,body:{revision:1,label:saved.label,terms}});
await call(url+"/contribution-plan",200,{cookie,body:{financial_revision:2,plan_revision:0,
    plan:{starts_on:"2026-01-01",entries:[{participant_id:a,due_on:"2026-01-20",amount:money(60000)}]}}});
await call(url+"/statement-payments",200,{cookie,body:{revision:2,source_ref:"Подтверждённая выписка",
    input:{format:"json",rows:[{external_id:"bank-payment",date:"2026-01-01",principal:money(300000),interest:money(0)}]}}});
await call(url+"/statement-matches",200,{cookie,body:{revision:2,external_id:"bank-payment",payment_index:0}});
const successor=await object("loan","Новый договор");

const base="/situations",id=randomUUID(),path=base+"/"+id,timeline=path+"/timeline";
const member=(kind,id,valid_from="2026-01-01",valid_until=null)=>({kind,id,valid_from,valid_until});
const definition={label:"Ситуация во времени",starts_on:"2026-01-01",members:[
    member("object",portfolio),member("object",funding),member("object",margin,"2026-01-10"),
    member("object",property,"2026-01-01","2026-01-20"),member("object",bank),
    member("object",successor,"2026-01-11"),member("distributed_loan",dist),
    member("person",me),member("person",a),member("person",b)
],links:[{id:randomUUID(),kind:"collateral",from_kind:"object",from_id:property,to_kind:"object",to_id:bank,
    valid_from:"2026-01-01",valid_until:"2026-01-20",note:"Залог"}]};
await call(base,200,{cookie,body:{id,definition}});
const query=(extra={})=>new URLSearchParams({revision:"1",from:"2026-01-01",through:"2026-01-31",...extra});
const get=async(extra={})=>(await call(timeline+"?"+query(extra),200,{cookie})).data;
await call(timeline+"?"+query(),401);
await call(timeline+"?"+query(),404,{cookie:other});
for(const invalid of [{from:"2026-02-01"},{through:"2040-01-01"},{category:"unknown"},
    {after_date:"2026-01-01"},{after_date:"2025-12-31",after_key:"x"}])
    await call(timeline+"?"+query(invalid),422,{cookie});
await call(timeline+"?"+query({revision:"99"}),404,{cookie});
const before=(await call("/export",200,{cookie})).data;
const first=await get();
assert.equal(first.source_history,"current_sources");
assert.equal(first.additive,false);
assert.equal(first.revision,1);
assert.equal(first.current_revision,1);
assert.equal(first.next_cursor,null);
assert.equal(new Set(first.rows.map(row=>row.key)).size,first.rows.length);
const ofKind=(rows,kind)=>rows.filter(row=>row.kind===kind);
const only=(rows,kind)=>{const matches=ofKind(rows,kind);assert.equal(matches.length,1,kind);return matches[0];};
const ledger=ofKind(first.rows,"ledger_operation");
assert.equal(ledger.length,2);
assert.deepEqual(new Set(ledger.map(row=>row.source_id)),new Set([deposit,posted]));
assert.deepEqual(new Set(ledger.find(row=>row.source_id===deposit).data.object_ids),new Set([portfolio,funding]));
const trade=ledger.find(row=>row.source_id===posted);
assert.equal(trade.data.portfolio_postings.length,1);
assert.match(trade.label,/Тестовый выпуск в истории/);
assert.doesNotMatch(trade.label,/bond:/);
assert.equal(trade.data.portfolio_postings[0].trade.kind,"buy");
assert.equal(trade.data.entries.find(row=>row.account_kind==="cash").amount,"-200.00");
assert.equal(only(first.rows,"portfolio_trade").data.trade.kind,"income");
assert.equal(only(first.rows,"portfolio_trade").category,"recorded");
assert.equal(only(first.rows,"portfolio_trade").data.instrument_name,issueName);
assert.equal(only(first.rows,"portfolio_mark").data.instrument_name,issueName);
assert.equal(only(first.rows,"portfolio_mark").date,"2026-01-15");
assert.ok(!JSON.stringify(first).includes(hidden));
assert.ok(!JSON.stringify(first).includes("Посторонний доход"));
assert.equal(ofKind(first.rows,"valuation").length,2);
assert.equal(ofKind(first.rows,"valuation")[1].date,"2026-01-15");
assert.equal(Number(only(first.rows,"margin_balance").data.debt.amount),1000000);
assert.equal(only(first.rows,"margin_tariff").category,"contract");
assert.equal(only(first.rows,"product_opening").data.related_distributed_contract,true);
assert.equal(only(first.rows,"distributed_opening").category,"snapshot");
assert.equal(only(first.rows,"bank_payment").data.advances.length,2);
assert.deepEqual(only(first.rows,"bank_payment").data.statement_matches,[{contract_index:0,external_id:"bank-payment"}]);
assert.equal(ofKind(first.rows,"participant_receipt").length,2);
assert.equal(Number(only(first.rows,"owner_reimbursement").data.principal.amount),50000);
assert.equal(Number(only(first.rows,"distributed_balance").data.bank_principal.amount),1700000);
assert.equal(only(first.rows,"rate_change").category,"planned");
assert.equal(only(first.rows,"contribution").category,"planned");
assert.equal(only(first.rows,"planned_movement").category,"planned");
assert.deepEqual(new Set(only(first.rows,"planned_movement").data.object_ids),new Set([portfolio,funding]));
assert.equal(only(first.rows,"member_removed").date,"2026-01-20");
assert.equal(only(first.rows,"link_ended").date,"2026-01-20");
assert.ok((await get({category:"ledger"})).rows.every(row=>row.category==="ledger"));
assert.deepEqual((await get({from:"2026-01-20",through:"2026-01-20",category:"snapshot"})).rows,[]);

const options={through:"2035-01-01",category:"planned"};
const page1=await get(options);
assert.equal(page1.rows.length,100);
assert.ok(page1.next_cursor);
const page2=await get({...options,after_date:page1.next_cursor.date,after_key:page1.next_cursor.key});
assert.equal(page2.next_cursor,null);
const all=[...page1.rows,...page2.rows];
assert.equal(ofKind(all,"planned_movement").length,103);
assert.equal(all.length,105);
assert.equal(new Set(all.map(row=>row.key)).size,all.length);
assert.deepEqual(all.map(row=>row.date),all.map(row=>row.date).sort());
assert.deepEqual((await call("/export",200,{cookie})).data,before,"Timeline must not write financial or situation data");

await call(url+"/refinance",200,{cookie,body:{revision:2,new_bank_object_id:successor,
    source_ref:"Закрытие банка",confirmed:true,request:{refinance_on:"2026-01-11",horizon:"2026-01-21",
        quoted_payoff:money("1709780.82"),new_annual_percent:"12",new_day_count:"actual_365_fixed",owner_cash_fee:money(1000)}}});
const after=await get();
assert.equal(only(after.rows,"refinance").data.quoted_payoff.amount,"1709780.82");
assert.equal(only(after.rows,"refinance").source_revision,3);
assert.equal(Number(only(after.rows,"distributed_balance").data.bank_interest.amount),0);
assert.equal(ofKind(after.rows,"rate_change").length,0,"Old future bank rate does not survive replacement");
assert.equal(ofKind(after.rows,"bank_payment").length,1);
assert.equal(ofKind(after.rows,"participant_receipt").length,2);
assert.equal(only(after.rows,"contribution").category,"planned");
await call(path,200,{cookie,body:{revision:1,definition:{...definition,
    members:definition.members.filter(row=>row.id!==dist)}}});
assert.equal((await get({revision:"2"})).rows.some(row=>row.source==="distributed_loan"),false);
const old=await get();
assert.equal(old.current_revision,2);
assert.equal(only(old.rows,"refinance").source_revision,3,"Old composition projects current financial records");
console.log("Situation timeline: exact ledger deduplication, portfolio metadata, dated scope, recorded/planned/snapshot separation, keyset paging, source revisions, refinance and read-only isolation PASS");
