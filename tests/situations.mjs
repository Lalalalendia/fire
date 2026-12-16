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
const portfolioId=(await call("/objects/"+portfolio+"/portfolio",200,{cookie,body:{portfolio_id:null}})).data.portfolio_id;
await call("/portfolios",200,{cookie,body:{id:portfolioId,revision:1,label:"Портфель",input:{
    as_of:"2026-01-15",trades:[{date:"2026-01-01",account:"Брокер",instrument:"ABC",kind:"buy",
        quantity:"2",price:money(100),fee:money(0)}],marks:[{date:"2026-01-15",instrument:"ABC",price:money(120)}]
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
const catalog=async(kind,session=cookie,after=null)=>(await call("/situation-catalog?kind="+kind+(after?"&after="+after:""),200,{cookie:session})).data;
await call("/situation-catalog?kind=object",401);
const products=(await catalog("object")).rows;
assert.deepEqual(new Set(products.map(row=>row.id)),new Set([property,portfolio,bank,margin]));
assert.equal(products.find(row=>row.id===margin).portfolio_object_id,portfolio);
assert.equal(products.find(row=>row.id===margin).object_kind,"margin");
assert.deepEqual(new Set((await catalog("person")).rows.map(row=>row.id)),new Set([me,a,b]));
assert.equal((await catalog("distributed_loan")).rows[0].bank_object_id,bank);
assert.equal((await catalog("distributed_loan")).rows[0].id,dist);
assert.deepEqual((await catalog("object",other)).rows.map(row=>row.id),[foreign]);
assert.deepEqual((await catalog("object",cookie,products[0].id)).rows.map(row=>row.id),products.slice(1).map(row=>row.id));

const base="/situations",id=randomUUID(),url=base+"/"+id;
const member=(kind,id,valid_from="2026-01-01",valid_until=null)=>({kind,id,valid_from,valid_until});
const definition={label:"Кредитование за счёт активов",description:"Один проект, несколько продуктов и людей",
    starts_on:"2026-01-01",archived:false,members:[
        member("object",portfolio),member("object",margin,"2026-01-10"),member("object",property),
        member("object",bank,"2026-01-15"),member("distributed_loan",dist,"2026-01-15"),
        member("person",me),member("person",a,"2026-01-15","2026-02-01"),member("person",b,"2026-01-15")
    ]};
const before=(await call("/export",200,{cookie})).data;
const body={id,definition};
await call(base,401);
await call(base,403,{cookie,requestOrigin:"https://other.invalid",body});
for(const invalid of [
    {...definition,members:[member("object",foreign)]},
    {...definition,members:[member("person",stranger)]},
    {...definition,members:[member("distributed_loan",foreignDist)]}
]){
    await call(base,404,{cookie,body:{id,definition:invalid}});
    await call(url,404,{cookie});
}
for(const invalid of [
    {...definition,members:[member("person",a),member("person",a)]},
    {...definition,members:[member("object",bank,"2025-12-31")]},
    {...definition,members:[member("person",a,"2026-01-02","2026-01-02")]},
    {...definition,description:"x".repeat(2001)}
])await call(base,422,{cookie,body:{id,definition:invalid}});
assert.deepEqual((await call(base,200,{cookie})).data.situations,[]);
assert.deepEqual((await call(base,200,{cookie,body})).data,{id,revision:1});
await call(base,409,{cookie,body});
await call(url,404,{cookie:other});
await call(url+"/revisions",404,{cookie:other});
await call(url+"/revisions/1",404,{cookie:other});
await call(url,404,{cookie:other,body:{revision:1,definition}});
const load=async(date,revision=null)=>(await call(url+(revision===null?"":"/revisions/"+revision)+"?on="+date,200,{cookie})).data;
const active=rows=>new Set(rows.members.filter(row=>row.active_on_date).map(row=>row.id));
assert.equal((await load("2025-12-31")).members.filter(row=>row.active_on_date).length,0);
assert.deepEqual(active(await load("2026-01-01")),new Set([property,portfolio,me]));
assert.deepEqual(active(await load("2026-01-10")),new Set([property,portfolio,me,margin]));
const first=await load("2026-01-15");
assert.equal(first.members.length,8);
assert.equal(active(first).size,8);
assert.equal(first.members.find(row=>row.id===dist).bank_object_id,bank);
assert.equal(first.members.find(row=>row.id===margin).portfolio_object_id,portfolio);
assert.equal((await load("2026-02-01")).members.find(row=>row.id===a).active_on_date,false);

const second=randomUUID();
await call(base,200,{cookie,body:{id:second,definition:{...definition,label:"Другая ситуация",members:[member("object",portfolio)]}}});
assert.equal((await call(base,200,{cookie})).data.situations.length,2);
assert.deepEqual((await call(base,200,{cookie:other})).data.situations,[]);
const changed={...definition,label:"Изменённая ситуация",archived:true,members:definition.members.filter(row=>row.id!==b)};
const race=await Promise.all([0,1].map(async()=> {
    const res=await fetch(root+url,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Cookie:cookie},
        body:JSON.stringify({revision:1,definition:changed})});
    return res.status;
}));
assert.deepEqual(race.sort(),[200,409]);
const current=await load("2026-01-15");
assert.equal(current.revision,2);
assert.equal(current.archived,true);
assert.equal(current.members.length,7);
assert.equal((await load("2026-01-15",1)).members.length,8);
assert.equal((await load("2026-01-15",1)).current_revision,2);
assert.deepEqual((await call(url+"/revisions",200,{cookie})).data.revisions.map(row=>row.revision),[1,2]);
assert.deepEqual((await call(url+"/revisions?after=1",200,{cookie})).data.revisions.map(row=>row.revision),[2]);
await call(url+"/revisions/99",404,{cookie});
await call(url,404,{cookie,body:{revision:2,definition:{...changed,members:[member("object",foreign)]}}});
assert.equal((await load("2026-01-15")).revision,2);

const after=(await call("/export",200,{cookie})).data;
assert.equal(after.financial_situations.length,2);
assert.equal(after.financial_situation_revisions.length,3);
assert.equal(after.financial_situation_members.length,16);
for(const key of ["objects","people","distributed_loans","distributed_loan_revisions","portfolios","margin_links","operations","entries"])
    assert.deepEqual(after[key],before[key],key+" modified by situation composition");
const empty=(await call("/export",200,{cookie:other})).data;
for(const key of ["financial_situations","financial_situation_revisions","financial_situation_members"])
    assert.deepEqual(empty[key],[]);

// A source can be renamed/archived without breaking historical memberships.
await call("/people/"+a,200,{cookie,body:{label:"А переименован",archived:true}});
const historical=await load("2026-01-15",1);
assert.equal(historical.members.find(row=>row.id===a).label,"А переименован");
assert.equal(historical.members.find(row=>row.id===a).source_archived,true);
assert.equal(historical.members.find(row=>row.id===a).active_on_date,true);
console.log("Situations: typed references, nested margin, dated membership, version history, rollback, concurrency, export and profile isolation PASS");


const relation=(kind,from_kind,from_id,to_kind,to_id,valid_from="2026-01-15",valid_until=null,note="")=>({
    id:randomUUID(),kind,from_kind,from_id,to_kind,to_id,valid_from,valid_until,note
});
const relations=[
    relation("collateral","object",portfolio,"object",margin,"2026-01-10",null,"Портфель обеспечивает маржу"),
    relation("collateral","object",property,"object",bank),
    relation("finances","object",bank,"distributed_loan",dist),
    relation("allocates_to","distributed_loan",dist,"person",a,"2026-01-15","2026-02-01"),
    relation("allocates_to","distributed_loan",dist,"person",b),
    relation("repays","person",a,"distributed_loan",dist,"2026-01-15","2026-02-01"),
    relation("repays","object",portfolio,"object",margin,"2026-01-10"),
    relation("transfer","person",me,"person",b),
    relation("refinances","object",margin,"object",bank,"2026-03-01")
];
const outsider=await person("Человек вне распределённого кредита");
const graphId=randomUUID(),graphUrl=base+"/"+graphId;
const graph={...definition,label:"Связанная финансовая ситуация",
    members:[...definition.members,member("person",outsider)],links:relations};
const readGraph=async(on="2026-01-15",revision=null)=>(await call(graphUrl+
    (revision===null?"":"/revisions/"+revision)+"?on="+on,200,{cookie})).data;
const badLinks=[
    {...relations[0],from_id:margin,to_id:portfolio}, // reverse collateral
    {...relations[2],to_kind:"person",to_id:foreign}, // unknown typed endpoint
    {...relations[2],from_id:foreign}, // foreign reference
    {...relations[3],valid_from:"2026-01-14"}, // before participant membership
    {...relations[3],valid_until:null}, // outside bounded participant membership
    {...relations[3],valid_until:"2026-01-15"}, // empty interval
    {...relations[3],to_id:outsider,valid_until:null}, // not a real loan participant
    {...relations[2],kind:"transfer"}, // debt is not a cash transfer account
    {...relations[2],from_kind:"distributed_loan",from_id:dist}, // self link
    {...relations[0],note:"x".repeat(501)}
];
for(const link of badLinks){
    await call(base,422,{cookie,body:{id:graphId,definition:{...graph,links:[link]}}});
    await call(graphUrl,404,{cookie});
}
await call(base,422,{cookie,body:{id:graphId,definition:{...graph,links:[relations[0],relations[0]]}}});
await call(base,422,{cookie,body:{id:graphId,definition:{...graph,links:[relations[0],{...relations[0],id:randomUUID()}]}}});
// The HTTP body budget rejects this oversized JSON before the domain count check.
await call(base,413,{cookie,body:{id:graphId,definition:{...graph,links:Array.from({length:257},()=>({...relations[0],id:randomUUID()}))}}});
const financialBefore=(await call("/export",200,{cookie})).data;
await call(base,200,{cookie,body:{id:graphId,definition:graph}});
const initialGraph=await readGraph();
assert.equal(initialGraph.links.length,9);
assert.equal(initialGraph.links.filter(row=>row.active_on_date).length,8);
assert.equal((await readGraph("2026-01-09")).links.filter(row=>row.active_on_date).length,0);
assert.equal((await readGraph("2026-01-10")).links.filter(row=>row.active_on_date).length,2);
assert.equal((await readGraph("2026-02-01")).links.filter(row=>row.active_on_date).length,6);
assert.equal((await readGraph("2026-03-01")).links.filter(row=>row.active_on_date).length,7);
assert.equal(initialGraph.links.find(row=>row.id===relations[0].id).note,relations[0].note);
await call(graphUrl,404,{cookie:other});
await call(graphUrl+"/revisions/1",404,{cookie:other});
await call(graphUrl,404,{cookie:other,body:{revision:1,definition:graph}});
const omitted=structuredClone(graph);delete omitted.links;
await call(graphUrl,200,{cookie,body:{revision:1,definition:{...omitted,label:"Переименовано без изменения связей"}}});
assert.deepEqual((await readGraph()).links,initialGraph.links);
await call(graphUrl,422,{cookie,body:{revision:2,definition:{
    ...omitted,members:omitted.members.filter(row=>row.id!==a)
}}});
await call(graphUrl,422,{cookie,body:{revision:2,definition:{
    ...omitted,members:omitted.members.map(row=>row.id===a?{...row,valid_until:"2026-01-20"}:row)
}}});
assert.equal((await readGraph()).revision,2);
await call(graphUrl,409,{cookie,body:{revision:1,definition:{...graph,links:[]}}});
await call(graphUrl,200,{cookie,body:{revision:2,definition:{
    ...graph,members:graph.members.filter(row=>row.id!==a),
    links:relations.filter(row=>row.from_id!==a&&row.to_id!==a)
}}});
assert.equal((await readGraph()).links.length,7);
await call(graphUrl,200,{cookie,body:{revision:3,definition:{...graph,links:[]}}});
assert.equal((await readGraph()).links.length,0);
assert.deepEqual((await readGraph("2026-01-15",1)).links,initialGraph.links);
const exported=(await call("/export",200,{cookie})).data;
assert.equal(exported.financial_situation_links.length,25);
assert.deepEqual([...new Set(exported.financial_situation_links.map(row=>row.revision))],[1,2,3]);
assert.deepEqual((await call("/export",200,{cookie:other})).data.financial_situation_links,[]);
for(const k of ["objects","people","distributed_loans","distributed_loan_revisions","portfolios","operations","entries"])
    assert.deepEqual(exported[k],financialBefore[k],k+" changed by economic links");
// Historical references, a distributed loan and portfolio margin must not be cascaded away.
for(const object of [property,bank,portfolio]){
    const revision=(await call("/objects/"+object,200,{cookie})).data.revision;
    await call("/objects/"+object+"/remove",422,{cookie,body:{revision}});
}
assert.deepEqual((await call("/export",200,{cookie})).data.objects,exported.objects);

console.log("Situation links: six directed types, typed ownership, membership intervals, preserved omitted links, immutable revisions and no financial writes PASS");
