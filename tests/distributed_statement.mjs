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
    login:"stmt-"+randomUUID().slice(0,12),password:"fixture password for bank statements"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const me=(await call("/people",200,{cookie})).data[0].id;
const person=async(label)=>(await call("/people",200,{cookie,body:{label}})).data.id;
const a=await person("Участник А"),b=await person("Участник Б");
const bank=randomUUID(),id=randomUUID(),base="/distributed-loans",url=base+"/"+id;
await call("/objects",200,{cookie,body:{id:bank,kind:"loan",label:"Банковский кредит"}});
const money=amount=>({amount:String(amount),currency:"RUB"});
const terms={
    owner:{
        owner_id:me,
        loan:{
            principal:money(2000000),
            shares:[{participant_id:a,principal:money(1000000)},{participant_id:b,principal:money(1000000)}],
            annual_percent:"21",rate_changes:[],balance_on:"2026-01-01",as_of:"2026-01-11",
            day_count:"actual_365_fixed",payments:[0,1].map(()=>({
                date:"2026-01-01",bank_principal:money(150000),bank_interest:money(0),
                allocations:[a,b].map(participant_id=>({
                    participant_id,principal:money(75000),interest:money(0)
                }))
            }))
        },
        advances:[0,1].flatMap(bank_payment_index=>[a,b].map(participant_id=>({
            bank_payment_index,participant_id,principal:money(75000),interest:money(0)
        }))),
        reimbursements:[]
    },
    movements:[]
};
await call(base,200,{cookie,body:{id,bank_object_id:bank,label:"Распределённый кредит",terms}});
const path=url+"/statement-payments",matchPath=url+"/statement-matches";
const row=(external_id,principal=150000,interest=0,date="2026-01-01")=>({
    external_id,date,principal:money(principal),interest:money(interest)
});
const body=(rows,revision=1)=>({revision,source_ref:"Банк, январь",input:{format:"json",rows}});
const rows=[row("bank-a"),row("bank-b"),row("split",140000,10000),
    row("new",20000,1000,"2026-01-15")];
const initial=(await call(url,200,{cookie})).data;
await call(path,401);
await call(path,404,{cookie:other});
await call(path,404,{cookie:other,body:body(rows)});
await call(path,403,{cookie,requestOrigin:"https://other.invalid",body:body(rows)});
await call(path,409,{cookie,body:body(rows,99)});
const inserted=(await call(path,200,{cookie,body:body(rows)})).data;
assert.equal(inserted.inserted,4);
assert.equal(inserted.duplicates,0);
const repeat=(await call(path,200,{cookie,body:body(rows)})).data;
assert.equal(repeat.inserted,0);
assert.equal(repeat.duplicates,4);

const csv="external_id,date,principal,interest,currency\r\nbank-a,2026-01-01,150000.00,0.00,RUB\r\n";
const csvRepeat=(await call(path,200,{cookie,body:{
    revision:1,source_ref:"Другой файл",input:{format:"csv",csv}
}})).data;
assert.equal(csvRepeat.duplicates,1);
await call(path,422,{cookie,body:{
    revision:1,source_ref:"Банк",input:{format:"csv",csv:"date,amount\n2026-01-01,150000"}
}});
await call(path,422,{cookie,body:body([row("dup"),row("dup")])});
await call(path,422,{cookie,body:body([row("negative",-1,10)])});
await call(path,409,{cookie,body:body([row("rollback"),row("bank-a",150001)])});
let listed=(await call(path,200,{cookie})).data;
assert.equal(listed.rows.length,4);
const find=(result,key)=>result.rows.find(item=>item.payment.external_id===key);
assert.equal(find(listed,"bank-a").source_ref,"Банк, январь");
assert.equal(find(listed,"bank-a").status,"ambiguous");
assert.deepEqual(find(listed,"bank-a").candidate_indices,[0,1]);
assert.equal(find(listed,"split").status,"unmatched");
assert.equal(find(listed,"new").status,"unmatched");
assert.equal(find(listed,"rollback"),undefined);

const confirm=(external_id,payment_index,revision=1)=>({external_id,payment_index,revision});
await call(matchPath,403,{cookie,requestOrigin:"https://other.invalid",body:confirm("bank-a",0)});
await call(matchPath,404,{cookie:other,body:confirm("bank-a",0)});
await call(matchPath,404,{cookie,body:confirm("missing",0)});
await call(matchPath,422,{cookie,body:confirm("split",0)});
await call(matchPath,422,{cookie,body:confirm("bank-a",-1)});
await call(matchPath,200,{cookie,body:confirm("bank-a",0)});
await call(matchPath,200,{cookie,body:confirm("bank-a",0)});
await call(matchPath,409,{cookie,body:confirm("bank-a",1)});
await call(matchPath,409,{cookie,body:confirm("bank-b",0)});
listed=(await call(path,200,{cookie})).data;
assert.equal(find(listed,"bank-a").status,"matched");
assert.equal(find(listed,"bank-a").matched_payment_index,0);
assert.equal(find(listed,"bank-b").status,"candidate");
assert.deepEqual(find(listed,"bank-b").available_candidate_indices,[1]);
await call(matchPath,200,{cookie,body:confirm("bank-b",1)});
const racing=await Promise.all([1,2].map(()=>call(path,200,{cookie,body:body([row("third")])})));
assert.deepEqual(racing.map(result=>result.data.inserted).sort(),[0,1]);
listed=(await call(path,200,{cookie})).data;
assert.equal(find(listed,"third").status,"occupied");
assert.deepEqual((await call(url,200,{cookie})).data,initial);

// Cursor is stable and all imports are independent of a calculation revision.
const bulk=Array.from({length:101},(_,index)=>row("z-"+String(index).padStart(3,"0"),100+index));
await call(path,200,{cookie,body:body(bulk)});
const first=(await call(path,200,{cookie})).data;
const second=(await call(path+"?revision=1&after="+encodeURIComponent(first.next_cursor),200,{cookie})).data;
assert.equal(first.rows.length,100);
assert.equal(first.rows.length+second.rows.length,106);
assert.equal(second.next_cursor,null);
assert.equal(new Set([...first.rows,...second.rows].map(item=>item.payment.external_id)).size,106);

await call(url,200,{cookie,body:{revision:1,label:"Новая ревизия",terms}});
await call(matchPath,409,{cookie,body:confirm("bank-a",0)});
await call(path,409,{cookie,body:body([row("bank-a")])});
const current=(await call(path,200,{cookie})).data;
assert.equal(current.revision,2);
assert.equal(find(current,"bank-a").status,"ambiguous");
const historical=(await call(path+"?revision=1",200,{cookie})).data;
assert.equal(find(historical,"bank-a").status,"matched");
await call(path+"?revision=99",404,{cookie});
await call(matchPath,200,{cookie,body:confirm("bank-a",0,2)});
const exported=(await call("/export",200,{cookie})).data;
assert.equal(exported.distributed_statement_payments.length,106);
assert.equal(exported.distributed_statement_matches.length,3);
assert.deepEqual(exported.operations,[]);
assert.deepEqual(exported.entries,[]);
const foreign=(await call("/export",200,{cookie:other})).data;
assert.deepEqual(foreign.distributed_statement_payments,[]);
assert.deepEqual(foreign.distributed_statement_matches,[]);
console.log("Bank statement import, exact matching, atomic deduplication and revision isolation: PASS");
