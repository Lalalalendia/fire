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
const register=()=>call("/register",201,{body:{login:"liquidity-"+randomUUID().slice(0,12),password:"situation liquidity password"}});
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
const account=async(label,kind="cash",currency="RUB",person_id=me)=>
    (await post("/accounts",{kind,label,currency,person_id})).id;
const card=async(label,amount,currency="RUB",person_id=me)=>{
    const id=await object("cash",label);
    const result=await post("/objects/"+id+"/cash",{revision:1,action:"create",currency,person_id,
        opening_balance:{date:date(-5),amount:String(amount)}});
    return {id,account:result.account_id,revision:result.revision};
};
const x=await card("Первый счёт",1000),y=await card("Второй счёт",5000);
const usd=await card("Доллары",100,"USD"),shared=await card("Общие деньги",50000);
const personal=await card("Счёт участника",4000,"RUB",a);
await post("/objects/"+shared.id+"/ownership",{revision:shared.revision,effective_on:today,
    contract_person_id:me,flow_person_id:me,shares:[{person_id:me,share_bps:5000},{person_id:a,share_bps:5000}]});
const outside=await account("Счёт вне ситуации");
const equity=await account("Капитал","equity"),expense=await account("Расходы","expense");
const operation=async(label,day,entries)=>{
    const id=randomUUID();
    await post("/operations",{id,happened_on:day,label,
        entries:entries.map(([account_id,amount])=>({account_id,amount:String(amount)}))});
    return id;
};
await operation("Внутренний перевод",date(-2),[[x.account,-300],[y.account,300]]);
const paid=await operation("Частичная оплата",date(-1),[[x.account,-100],[expense,100]]);
await operation("Получено",date(-1),[[x.account,50],[equity,-50]]);
await operation("Не относится к ситуации",date(-1),[[outside,999999],[equity,-999999]]);
const plan=async(account_id,due_on,amount,label)=>
    (await post("/plans",{account_id,due_on,amount:String(amount),label})).ids[0];
const overdue=await plan(x.account,date(-1),-1000,"Просроченный платёж");
await post("/plans/"+overdue+"/match",{operation_id:paid,amount:"100"});
await plan(x.account,date(-1),8000,"Просроченное поступление");
await plan(x.account,date(1),-300,"Обязательство");
await plan(x.account,date(1),2000,"Ожидаемое поступление");
await plan(y.account,date(2),-6600,"Другой обязательный платёж");
await plan(usd.account,date(1),-110,"Долларовый платёж");
await plan(shared.account,date(1),-100,"Не наш единоличный счёт");
await plan(personal.account,date(1),-100,"Платёж участника");
await plan(outside,date(1),500000,"Постороннее поступление");
await plan(x.account,date(10),-100000,"За горизонтом");
const finished=await plan(x.account,date(-1),-100,"Неисполненный остаток ноль");
// The actual payment is already fully allocated; use a different posted fact.
const done=await operation("Исполненный план",date(-1),[[y.account,-100],[expense,100]]);
const donePlan=await plan(y.account,date(-1),-100,"Исполнено");
await post("/plans/"+donePlan+"/match",{operation_id:done,amount:"100"});
// Restore the second account to 5,300 without changing matched plan semantics.
await operation("Возврат расхода",date(-1),[[y.account,100],[expense,-100]]);
// The unrelated unfinished x plan must not influence the scenario.
const zeroFact=await operation("Отдельное исполнение",date(-1),[[x.account,-100],[expense,100]]);
await post("/plans/"+finished+"/match",{operation_id:zeroFact,amount:"100"});
await operation("Компенсация",date(-1),[[x.account,100],[expense,-100]]);
const extraExpense=await object("expense","Расход с внешнего счёта");
await post("/objects/"+extraExpense+"/movements",{id:randomUUID(),account_id:outside,
    date:date(1),label:"За границей контура",amount:"-25",kind:"planned",occurrences:1});
const bank=await object("loan","Кредит банка"),dist=randomUUID();
await post("/distributed-loans",{id:dist,bank_object_id:bank,label:"Распределённый кредит",terms:{
    owner:{owner_id:me,loan:{principal:money(200000),
        shares:[{participant_id:a,principal:money(200000)}],
        annual_percent:"0",balance_on:date(-5),as_of:today,day_count:"actual_365_fixed",payments:[]},
        advances:[],reimbursements:[]},movements:[{
            id:"held-200",participant_id:a,date:today,amount:money(200),kind:"receipt"
        }]
}});
await post("/distributed-loans/"+dist+"/contribution-plan",{financial_revision:1,plan_revision:0,
    plan:{starts_on:date(-5),entries:[{participant_id:a,due_on:date(1),amount:money(50000)}]}});
const future=await object("property","Будущий объект");
const id=randomUUID(),url="/situations/"+id,liquidity=url+"/liquidity";
const member=(kind,id,valid_from=date(-5),valid_until=null)=>({kind,id,valid_from,valid_until});
const definition={label:"Денежный контур",starts_on:date(-5),members:[
    ...[x.id,y.id,usd.id,shared.id,personal.id].map(id=>member("object",id,today)),
    member("object",extraExpense),member("object",bank),member("distributed_loan",dist),
    member("person",a),member("object",future,date(1))
]};
await post("/situations",{id,definition});
const query=(extra={})=>new URLSearchParams({revision:"1",as_of:today,from:date(-5),through:date(2),...extra});
const report=async(extra={})=>get(liquidity+"?"+query(extra));
await call(liquidity+"?"+query(),401);
await call(liquidity+"?"+query(),404,{cookie:other});
for(const invalid of [{as_of:date(1)},{from:date(1)},{from:date(-6)},{through:date(-1)},{through:date(367)}])
    await call(liquidity+"?"+query(invalid),422,{cookie});
await call(liquidity+"?"+query({revision:"99"}),404,{cookie});
await call(liquidity+"?"+query({person_id:randomUUID()}),404,{cookie});
const before=await get("/export");
const result=await report();
assert.equal(result.basis,"fixed_owned_cash_accounts");
assert.equal(result.complete,false);
const currency=(data,c)=>data.projection.currencies.find(row=>row.expected.opening.currency===c);
const amount=(position,k)=>Number(position[k].amount);
const rub=currency(result,"RUB"),dollar=currency(result,"USD");
assert.equal(amount(rub.expected,"opening"),5950);
assert.equal(amount(rub.expected,"closing"),150);
assert.equal(amount(rub.expected,"minimum"),150);
assert.equal(amount(rub.expected,"reserve"),200);
assert.equal(rub.expected.first_shortfall,null);
assert.equal(rub.expected.first_below_reserve,date(2));
assert.equal(amount(rub.without_inflows,"closing"),-1850);
assert.equal(rub.without_inflows.first_shortfall,date(2));
assert.equal(amount(dollar.expected,"opening"),100);
assert.equal(amount(dollar.expected,"closing"),-10);
assert.equal(dollar.expected.first_shortfall,date(1));
const xResult=result.projection.accounts.find(row=>row.id===x.account).result;
const yResult=result.projection.accounts.find(row=>row.id===y.account).result;
assert.equal(amount(xResult.expected,"opening"),650);
assert.equal(amount(xResult.expected,"minimum"),-550);
assert.equal(amount(xResult.expected,"closing"),1450);
assert.equal(xResult.expected.first_shortfall,today);
assert.equal(amount(yResult.expected,"closing"),-1300);
assert.equal(yResult.expected.first_shortfall,date(2));
assert.equal(result.projection.accounts.length,3);
assert.deepEqual(new Set(result.excluded_accounts.map(row=>row.id)),new Set([shared.account,personal.account]));
assert.equal(result.diagnostics.uncovered_plans,1);
assert.equal(result.diagnostics.distributed_loans,1);
assert.equal(result.diagnostics.membership_changes,1);
assert.ok(result.warnings.includes("held_funds_conservative_reserve"));
assert.equal(Number(result.plans.find(row=>row.id===overdue).remaining),900);
assert.equal(result.plans.length,6);
assert.ok(!result.plans.some(row=>[finished,donePlan].includes(row.id)));
const transfer=result.actual.find(row=>row.date===date(-2)&&row.currency==="RUB");
assert.equal(Number(transfer.gross_in),300);
assert.equal(Number(transfer.gross_out),300);
assert.equal(Number(transfer.offset),300);
assert.equal(Number(transfer.net),0);
assert.equal(result.actual.filter(row=>row.currency==="RUB").reduce((sum,row)=>sum+Number(row.net),0),5950);
const byDay=result.projection.days.find(row=>row.date===date(1)&&row.currency==="RUB");
assert.equal(Number(byDay.expected_inflows.amount),2000);
assert.equal(Number(byDay.outflows.amount),300);
assert.equal(Number(byDay.expected_closing.amount),6750);
assert.equal(Number(byDay.without_inflows_closing.amount),4750);
const participant=await report({person_id:a});
assert.equal(participant.projection.accounts.length,1);
assert.equal(participant.projection.accounts[0].id,personal.account);
assert.equal(amount(currency(participant,"RUB").expected,"closing"),3900);
assert.equal(amount(currency(participant,"RUB").expected,"reserve"),0);
assert.deepEqual(await get("/export"),before,"Liquidity must not write any records");
await post(url,{revision:1,definition:{...definition,members:definition.members.filter(row=>row.id!==x.id)}});
const old=await report();
assert.equal(old.current_revision,2);
assert.equal(amount(currency(old,"RUB").expected,"opening"),5950);
const revised=await report({revision:"2"});
assert.equal(amount(currency(revised,"RUB").expected,"opening"),5300);
console.log("Situation liquidity: exact cash boundary, partial plans, overdue policy, account/currency shortfalls, reserve, no implicit receipts, historical composition and isolation PASS");
