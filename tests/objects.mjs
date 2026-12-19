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
const password="fixture password for object tests";
const account=async()=>call("/register",201,{body:{login:"obj-"+randomUUID().slice(0,12),password}});
const a=await account(),b=await account();
const cookie=a.cookie, other=b.cookie;
await call("/objects",401);
const persons=(await call("/people",200,{cookie})).data;
assert.equal(persons.length,1);assert.equal(persons[0].is_self,true);
const me=persons[0].id;
const mom=(await call("/people",200,{cookie,body:{label:"Мама"}})).data.id;
const dad=(await call("/people",200,{cookie,body:{label:"Папа"}})).data.id;
const stranger=(await call("/people",200,{cookie:other})).data[0].id;
assert.deepEqual((await call("/objects",200,{cookie})).data.objects,[]);
const create=async(kind,label)=> {
    const id=randomUUID();
    await call("/objects",200,{cookie,body:{id,kind,label}});
    return id;
};
const loan=await create("mortgage","Ипотека"), loan2=await create("loan","Другой кредит");
const deposit=await create("deposit","Вклад"), deposit2=await create("deposit","Второй вклад");
const property=await create("property","Квартира");
let item=(await call("/objects/"+loan,200,{cookie})).data;
assert.equal(item.settings,null);
assert.deepEqual(item.ownership[0].shares,[{person_id:me,share_bps:10000}]);
await call("/objects/"+loan,404,{cookie:other});
assert.deepEqual((await call("/objects",200,{cookie:other})).data.objects,[]);
await call("/objects",403,{cookie,requestOrigin:"https://other.invalid",body:{id:randomUUID(),kind:"loan",label:"Чужой источник"}});
const money=amount=>({amount:String(amount),currency:"RUB"});
const loanSettings={type:"loan",balance_on:"2027-01-01",terms:{principal:money(120000),annual_percent:"0",
    months:12,first_payment:"2027-02-01",kind:"annuity"}};
const update=async(id,revision,label,settings,archived=false)=>call("/objects/"+id,200,{cookie,body:{revision,label,settings,archived}});
await update(loan,1,"Ипотека",loanSettings);
await update(loan2,1,"Другой кредит",{...loanSettings,terms:{...loanSettings.terms,principal:money(240000)}});
item=(await call("/objects/"+loan,200,{cookie})).data;
assert.equal(item.result.payments.length,12);
assert.equal(Number(item.result.payments[0].payment.amount),10000);
assert.equal(Number(item.result.payments.at(-1).remaining.amount),0);
assert.equal(Number((await call("/objects/"+loan2,200,{cookie})).data.result.total.amount),240000);
await call("/objects/"+loan,409,{cookie,body:{revision:1,label:"Старое изменение",archived:false,settings:loanSettings}});
const depositSettings={type:"deposit",terms:{principal:money(100000),annual_percent:"4",start:"2020-01-01",
    maturity:"2020-02-01",payment:"at_maturity",day_count:"actual_by_calendar_year"}};
await update(deposit,1,"Вклад",depositSettings);
await update(deposit2,1,"Второй вклад",{...depositSettings,terms:{...depositSettings.terms,principal:money(200000),day_count:"actual_365_fixed"}});
assert.equal((await call("/objects/"+deposit,200,{cookie})).data.result.value.interest_earned.amount,"338.80");
assert.equal((await call("/objects/"+deposit2,200,{cookie})).data.result.value.interest_earned.amount,"679.45");
const assign=(id,body,status=200)=>call("/objects/"+id+"/ownership",status,{cookie,body});
const assignment={revision:1,effective_on:"2026-12-01",contract_person_id:me,flow_person_id:mom,
    shares:[{person_id:me,share_bps:5000},{person_id:mom,share_bps:5000}]};
await assign(property,{...assignment,shares:[{person_id:me,share_bps:8000}]},422);
await assign(property,{...assignment,shares:[{person_id:me,share_bps:5000},{person_id:me,share_bps:5000}]},422);
await assign(property,{...assignment,shares:[{person_id:stranger,share_bps:10000}]},404);
await assign(property,assignment);
item=(await call("/objects/"+property,200,{cookie})).data;
assert.equal(item.ownership.length,2);
assert.equal(item.ownership[0].flow_person_id,mom);
assert.equal(item.ownership[0].shares.reduce((a,s)=>a+s.share_bps,0),10000);
await assign(deposit,{...assignment,revision:2,contract_person_id:mom,
    shares:[{person_id:me,share_bps:3000},{person_id:mom,share_bps:7000}]});
await assign(property,{...assignment,revision:2,effective_on:"2027-01-01",
    shares:[{person_id:me,share_bps:3333},{person_id:mom,share_bps:3333},{person_id:dad,share_bps:3334}]});
item=(await call("/objects/"+property,200,{cookie})).data;
assert.equal(item.ownership.length,3);
assert.equal(item.ownership[0].shares.length,3);
await assign(property,{...assignment,revision:3,effective_on:"2026-12-15"},422);
await update(property,3,"Квартира",null,true);
assert.equal((await call("/objects/"+property,200,{cookie})).data.archived,true);
const data=(await call("/export",200,{cookie})).data;
assert.equal(data.people.length,3);assert.equal(data.objects.length,5);
assert.ok(data.ownership_sets.length>=8);assert.ok(data.object_shares.length>=10);
assert.deepEqual((await call("/export",200,{cookie:other})).data.objects,[]);
for(const path of ["/cabinet","/cabinet/objects/"+loan,"/cabinet/ledger","/objects.js","/object-settings.js"]){
    const response=await fetch(origin+path);assert.equal(response.status,200,path);
    const body=await response.text();
    assert.ok(body.length>100,path);
    if(path.startsWith("/cabinet")){
        assert.match(body,/rel="icon" type="image\/svg\+xml" href="\/assets\/[a-f0-9]{64}\/favicon\.svg"/,path);
        assert.ok(body.includes('class="page cabinet-page"'),path);
        assert.ok(body.includes('class="panel parameters compact auth-card"'),path);
        if(path!=="/cabinet/ledger"){
            for(const view of ["today","objects","summary","calendar","settings"]){
                assert.ok(body.includes('data-view="'+view+'"'),view);
                assert.ok(body.includes('id="cabinet-view-'+view+'"'),view);
            }
            assert.ok(body.indexOf('id="cabinet-view-objects"')<body.indexOf('id="cabinet-view-summary"'));
            assert.ok(body.includes('id="object-kinds" class="object-kind-grid"'));
            assert.ok(!body.includes('<select name="kind" required></select>'));
            assert.ok(body.includes('aria-labelledby="create-title"'));
            assert.ok(body.includes('id="object-kind-scroll" class="create-scroll"'));
            assert.ok(body.includes('class="create-footer"'));
            assert.match(body, /<\/fieldset>\s*<\/div>\s*<div class="create-footer">\s*<label id="create-name"/);
            for(const kind of ["mortgage","loan","deposit","portfolio","credit_card","installment","property","income","expense","cash","savings","margin","other"]){
                assert.ok(body.includes('id="object-icon-'+kind+'"'),kind);
            }
        }
    }
}
// The same navigation is server-rendered, without a late authentication
// request changing the order, labels or positions of its links.
let canonicalHeader;
const buildResponse=await fetch(origin+"/api/v1/version");
assert.equal(buildResponse.status,200);
const build=await buildResponse.json();
if(process.env.FIRE_EXPECTED_COMMIT)assert.equal(build.commit,process.env.FIRE_EXPECTED_COMMIT);
for(const [path,active] of [["/cabinet","/cabinet"],["/cabinet/objects/"+loan,"/cabinet"],
    ["/cabinet/ledger","/cabinet/ledger"],["/","/"],["/tools","/tools"]]){
    const response=await fetch(origin+path);
    assert.equal(response.status,200,path);
    const html=await response.text();
    const footer=html.match(/<footer class="build-info"[^>]*>([^<]+)<\/footer>/);
    assert.ok(footer,path);
    assert.equal(footer[1],build.label,path);
    const header=html.match(/<header class="topbar">[\s\S]*?<\/header>/)?.[0];
    assert.ok(header,path);
    assert.ok(header.includes('href="'+active+'" aria-current="page"'),path);
    assert.equal((header.match(/aria-current="page"/g)||[]).length,1,path);
    assert.deepEqual([...header.matchAll(/<a href="([^"]+)"/g)].map(m=>m[1]),
        ["/cabinet","/cabinet/ledger","/","/tools"],path);
    const normalized=header.replace(' aria-current="page"',"");
    canonicalHeader??=normalized;
    assert.equal(normalized,canonicalHeader,path);
}
// New deposit overview preserves the full existing schedule and exposes only calculated values.
const activeId=await create("deposit","Вклад с актуальным расчётом");
const now=new Date(),dateOffset=n=>new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+n)).toISOString().slice(0,10);
const terms={principal:money(10000),annual_percent:"36.5",start:dateOffset(1),maturity:dateOffset(11),payment:"monthly_payout",day_count:"actual_365_fixed"};
await update(activeId,1,"Вклад с актуальным расчётом",{type:"deposit",terms});
let overview=(await call("/objects/"+activeId,200,{cookie})).data.result;
assert.equal(overview.current,null);
assert.equal(overview.next_payout[0],terms.maturity);
assert.equal(Number(overview.next_payout[1].amount),10100);
await update(activeId,2,"Вклад с актуальным расчётом",{type:"deposit",terms:{...terms,start:dateOffset(-5),maturity:dateOffset(5)}});
overview=(await call("/objects/"+activeId,200,{cookie})).data.result;
assert.equal(Number(overview.current.interest_earned.amount),50);
assert.equal(Number(overview.current.locked_value.amount),10050);
assert.equal(Number(overview.value.interest_earned.amount),100);
assert.equal(Number(overview.next_payout[1].amount),10100);
assert.equal((await fetch(origin+"/object-cards.js")).status,200);
// All directly creatable product kinds can be removed, including archived drafts.
for(const kind of ["cash","loan","mortgage","deposit","savings","credit_card","installment","portfolio","property","income","expense","other"]){
    const id=await create(kind,"Удаляемый "+kind);
    const path="/objects/"+id+"/remove";
    await call(path,401,{body:{revision:1}});
    await call(path,403,{cookie,requestOrigin:"https://other.invalid",body:{revision:1}});
    await call(path,404,{cookie:other,body:{revision:1}});
    await call(path,409,{cookie,body:{revision:2}});
    if(kind==="loan")await update(id,1,"Удаляемый loan",loanSettings);
    if(kind==="property")await update(id,1,"Удаляемый property",null,true);
    const revision=kind==="loan"||kind==="property"?2:1;
    assert.equal((await call(path,200,{cookie,body:{revision}})).data.removed,true);
    await call("/objects/"+id,404,{cookie});
    await call(path,404,{cookie,body:{revision}});
    const exported=(await call("/export",200,{cookie})).data;
    assert.ok(!exported.objects.some(row=>row.id===id));
    assert.ok(!exported.ownership_sets.some(row=>row.object_id===id));
}

console.log("Objects: empty cabinet, independent loans/deposits, draft types, dated shares, isolation, export, routes and shared navigation passed.");

/* Property links use the same object and capital accounting; no duplicate asset is created. */
{
    const owner=(await account()).cookie,outsider=(await account()).cookie;
    const add=async(kind,label,purpose,session=owner)=>{
        const id=randomUUID();await call("/objects",200,{cookie:session,body:{id,kind,label,mortgage_purpose:purpose}});return id;
    };
    const get=async(id,session=owner)=>(await call("/objects/"+id,200,{cookie:session})).data;
    const link=(id,body,status=200,session=owner)=>call("/objects/"+id+"/mortgage-link",status,{cookie:session,body});
    const details=(id,body,status=200,session=owner)=>call("/objects/"+id+"/property-details",status,{cookie:session,body});
    const mort=await add("mortgage","Покупка","purchase"),pledge=await add("mortgage","Залог","collateral");
    const foreign=await add("property","Чужой дом",undefined,outsider);
    const ordinary=await add("loan","Обычный кредит");
    await call("/objects",422,{cookie:owner,body:{id:randomUUID(),kind:"loan",label:"Некорректный",mortgage_purpose:"collateral"}});
    assert.equal((await get(mort)).mortgage_purpose,"purchase");
    await link(mort,{revision:1,purpose:"purchase",property_id:foreign},404);
    await link(mort,{revision:1,purpose:"purchase",property_id:ordinary},404);
    await link(mort,{revision:1,purpose:"unknown"},422);
    await link(mort,{revision:1,purpose:"purchase"},404,outsider);
    const home=randomUUID();
    await link(mort,{revision:1,purpose:"purchase",new_property:{id:home,label:"Квартира"}});
    assert.equal((await get(mort)).linked_property.id,home);
    assert.equal((await get(home)).linked_mortgages.length,1);
    const data={property_type:"apartment",address:"Тестовый адрес",area_m2:"54.25",purchase_price:{amount:"6000000",currency:"RUB"}};
    await details(home,{revision:1,details:{...data,area_m2:"-1"}},422);
    await details(home,{revision:1,details:{...data,purchase_price:{amount:"1.001",currency:"RUB"}}},422);
    await details(home,{revision:1,details:data},404,outsider);
    await details(ordinary,{revision:1,details:data},422);
    await details(home,{revision:1,details:data});
    await details(home,{revision:1,details:data},409);
    assert.equal((await get(home)).property_details.area_m2,"54.25");
    await call("/objects/"+home+"/valuations",200,{cookie:owner,body:{valued_on:"2020-01-01",value:{amount:"7000000",currency:"RUB"}}});
    const before=(await call("/summary?date=2026-01-01",200,{cookie:owner})).data;
    await link(pledge,{revision:1,purpose:"collateral",property_id:home});
    assert.equal((await get(home)).linked_mortgages.length,2);
    const after=(await call("/summary?date=2026-01-01",200,{cookie:owner})).data;
    assert.deepEqual(after.totals,before.totals);
    assert.equal(after.details.filter(d=>d.id===home).length,1);
    assert.equal(Number(after.totals.find(t=>t.currency==="RUB").assets),7000000);
    assert.deepEqual((await call("/properties",200,{cookie:owner})).data.rows.map(x=>x.id),[home]);
    assert.deepEqual((await call("/properties",200,{cookie:outsider})).data.rows.map(x=>x.id),[foreign]);
    await call("/objects/"+home,200,{cookie:owner,body:{revision:(await get(home)).revision,
        label:"Квартира",archived:true,settings:null}});
    await link(mort,{revision:(await get(mort)).revision,purpose:"collateral",property_id:home});
    assert.equal((await get(mort)).mortgage_purpose,"collateral");
    assert.equal((await get(mort)).linked_property.archived,true);
    const newMort=await add("mortgage","Несвязанный кредит","purchase");
    await link(newMort,{revision:1,purpose:"purchase",property_id:home},422);
    assert.equal((await get(newMort)).linked_property,null);
    await call("/objects/"+home,200,{cookie:owner,body:{revision:(await get(home)).revision,
        label:"Квартира",archived:false,settings:null}});
    const exported=(await call("/export",200,{cookie:owner})).data;
    assert.equal(exported.operations.length,0);assert.equal(exported.entries.length,0);
    assert.equal(exported.objects.find(o=>o.id===mort).property_object_id,home);
    assert.equal(exported.objects.find(o=>o.id===pledge).mortgage_purpose,"collateral");
    await call("/objects/"+home+"/remove",422,{cookie:owner,body:{revision:(await get(home)).revision}});
    await link(mort,{revision:1,purpose:"purchase",property_id:null},409);
    await call("/objects/"+mort+"/remove",200,{cookie:owner,body:{revision:(await get(mort)).revision}});
    assert.equal((await get(home)).linked_mortgages.length,1);
    await link(pledge,{revision:(await get(pledge)).revision,purpose:"collateral",property_id:null});
    assert.equal((await get(home)).linked_mortgages.length,0);
    assert.equal((await get(home)).property_details.address,"Тестовый адрес");
    console.log("Property links: purpose, ownership isolation, decimal validation, revision, export, no duplicate capital, protected deletion PASS");
}
