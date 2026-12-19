import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFile} from "node:child_process";
import {createServer} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=origin;}
    const res=await fetch(root+path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"bill-"+randomUUID().slice(0,12),password:"property fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const object=randomUUID();
await call("/objects",200,{cookie,body:{id:object,kind:"property",label:"Квартира"}});
const path="/objects/"+object+"/bills";
const cash=(await call("/accounts",200,{cookie,body:{label:"Деньги",kind:"cash",currency:"RUB"}})).data.id;
const money=amount=>({amount:String(amount),currency:"RUB"});
const simple={id:randomUUID(),service:"Интернет",period_on:"2020-01-01",due_on:"2020-02-01",amount:money(700)};
await call(path,200,{cookie,body:simple});
const tenant={...simple,id:randomUUID(),service:"Вода",payer:"tenant",paid_on:"2020-02-01",amount:money(850)};
await call(path,200,{cookie,body:tenant});
await call(path,422,{cookie,body:{...tenant,id:randomUUID(),account_id:cash}});
const details={currency:"RUB",quantity:{type:"meter",previous:"1250",current:"1470"},unit_price:"5.80",fixed:money("100.23")};
const electric={...simple,id:randomUUID(),service:"Электричество",amount:null,payer:"owner",details,unit:"кВт·ч",account_id:cash};
await call(path,200,{cookie,body:electric});
await call(path,200,{cookie,body:electric});
let rows=(await call(path,200,{cookie})).data;
let bill=rows.find(b=>b.id===electric.id);
assert.equal(Number(bill.amount),1376.23);assert.equal(Number(bill.computed_amount),1376.23);assert.equal(bill.amount_overridden,false);
assert.equal(rows.length,3);assert.equal(rows.find(b=>b.id===tenant.id).plan_id,null);
let plans=(await call("/plans",200,{cookie})).data;
assert.equal(plans.length,1);assert.equal(Number(plans[0].amount),-1376.23);
await call(path,200,{cookie,body:{...electric,revision:1,amount:money("1400")}});
bill=(await call(path,200,{cookie})).data.find(b=>b.id===electric.id);
assert.equal(Number(bill.amount),1400);assert.equal(Number(bill.computed_amount),1376.23);assert.equal(bill.amount_overridden,true);
assert.equal(bill.revision,2);
plans=(await call("/plans",200,{cookie})).data;
assert.equal(plans.length,1);assert.equal(Number(plans[0].amount),-1400);
const expense=(await call("/accounts",200,{cookie,body:{label:"ЖКХ",kind:"expense",currency:"RUB"}})).data.id;
const op=randomUUID();
await call("/operations",200,{cookie,body:{id:op,label:"Оплата",happened_on:"2020-02-01",entries:[{account_id:cash,amount:"-1000"},{account_id:expense,amount:"1000"}]}});
await call("/plans/"+bill.plan_id+"/match",200,{cookie,body:{operation_id:op,amount:"1000"}});
await call(path,422,{cookie,body:{...electric,revision:2,amount:money("1500")}});
await call(path+"/"+electric.id+"/remove",422,{cookie,body:{}});
await call(path,404,{cookie:other});
await call(path,404,{cookie:other,body:{...simple,id:randomUUID()}});
await call(path+"/"+simple.id+"/remove",200,{cookie,body:{}});
const remaining=(await call(path,200,{cookie})).data.find(b=>b.id===electric.id).remaining;
assert.equal(Number(remaining),400);
const forecast=(await call("/calendar?as_of=2020-02-01&through=2020-02-01",200,{cookie})).data.forecast;
assert.equal(Number(forecast.closing.RUB.amount),-1400);
const exported=(await call("/export",200,{cookie})).data;
assert.equal(exported.property_bills.length,2);
assert.equal(exported.object_plans.length,1);
// Monthly totals are exact across payer types and independent of list limits.
const month=period=>call(path+"?period_on="+period,200,{cookie}).then(x=>x.data);
let overview=await month("2020-01-01");
assert.equal(overview.count,2);
assert.equal(overview.rows.find(b=>b.id===electric.id).locked,true);
assert.equal(overview.rows.find(b=>b.id===tenant.id).locked,false);
assert.deepEqual(overview.totals,[{currency:"RUB",count:2,charged:"2250.00",matched:"1000.00",remaining:"400.00",
    unlinked:"0",tenant_paid:"850.00",tenant_pending:"0"}]);
const extra=await call(path,200,{cookie,body:{...simple,id:randomUUID(),service:"Газ",payer:"owner",amount:money("1.01")}});
await call(path,200,{cookie,body:{...simple,id:randomUUID(),service:"Вода, февраль",period_on:"2020-02-01",payer:"tenant",amount:money("2.02")}});
await call(path,200,{cookie,body:{...simple,id:randomUUID(),service:"Иностранная квитанция",amount:{amount:"3.03",currency:"USD"}}});
overview=await month("2020-01-01");
assert.equal(overview.count,4);
const rub=overview.totals.find(t=>t.currency==="RUB"),usd=overview.totals.find(t=>t.currency==="USD");
assert.equal(rub.charged,"2251.01");
assert.equal(rub.unlinked,"1.01");
assert.equal(rub.matched,"1000.00");
assert.equal(usd.charged,"3.03");
assert.equal(usd.unlinked,"3.03");
assert.equal((await month("2020-02-01")).totals[0].tenant_pending,"2.02");
assert.deepEqual(await month("2020-03-01"),{period_on:"2020-03-01",count:0,totals:[],rows:[]});
await call(path+"?period_on=2020-01-02",422,{cookie});
await call(path+"?period_on=2020-01-01",404,{cookie:other});
assert.equal((await call("/export",200,{cookie})).data.operations.length,1);
assert.equal((await call("/plans",200,{cookie})).data.length,1);
await call(path+"/"+extra.data.id+"/remove",200,{cookie,body:{}});
const bulkMonth="2019-12-01";
for(let start=0;start<201;start+=8){
    await Promise.all(Array.from({length:Math.min(8,201-start)},(_,i)=>call(path,200,{cookie,body:{
        ...simple,id:randomUUID(),service:"Контроль лимита "+(start+i),period_on:bulkMonth,amount:money("0.01")
    }})));
}
const bulk=await month(bulkMonth);
assert.equal(bulk.count,201);
assert.equal(bulk.rows.length,200);
assert.equal(bulk.totals[0].charged,"2.01");
assert.equal(bulk.totals[0].unlinked,"2.01");


// Browser fixture uses actual served markup, scripts and isolated PostgreSQL records.
const pages=new Map();
for(const name of ["/cabinet","/object-bills.js","/object-assets.js","/object-cards.js","/cabinet-date.js","/styles.css"]){
    const res=await fetch(origin+name);assert.equal(res.status,200,name);
    pages.set(name,await res.text());
}
const valuationPath="/objects/"+object+"/valuations";
await call(valuationPath,200,{cookie,body:{valued_on:"2020-01-01",value:money("6000000.01")}});
const script=String.raw`<script type="module">
import {showBills,clearBills} from "/object-bills.js";
import {showAssetValuation} from "/object-assets.js";
const object={id:"PROPERTY_ID_PLACEHOLDER",kind:"property",archived:false},path="/objects/"+object.id+"/bills";
const $=id=>document.getElementById(id);
const check=(condition,message)=>{if(!condition)throw Error(message);};
const notices=[],calls=[];
const api=async(path,body)=>{
  calls.push({path,body});
  const response=await fetch("/test-api"+path,body===undefined?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json();if(!response.ok)throw Error(data.error??"API error "+response.status);return data;
};
const report=(message,error=false)=>{notices.push({message,error});};
try {
  $("object-workspace").hidden=false;$("object-access").hidden=true;$("object-overview").hidden=true;
  $("cabinet-views").hidden=true;$("object-detail").hidden=false;$("object-form").hidden=true;
  const people=await api("/people");
  await showBills(object,people,api,report,async()=>{});
  await showAssetValuation(object,api,report);
  const form=$("property-bill-form"), f=form.elements, period=$("bill-period-form"), editor=$("bill-editor");
  const save=()=>form.onsubmit(new Event("submit",{cancelable:true}));
  const choose=async month=>{period.elements.month.value=month;await period.onsubmit(new Event("submit",{cancelable:true}));};
  check(!editor.open,"Receipt form starts collapsed");
  check(!$("property-valuation-editor").open,"Valuation form starts collapsed");
  check($("object-valuation-history").textContent.includes("6\u00a0000\u00a0000,01"),"Exact property valuation");
  await choose("2020-01");
  const rows=$("property-bill-rows");
  check($("bill-month-summary").textContent.includes("1\u00a0000,00"),"Matched amount shown");
  const electric=[...rows.children].find(r=>r.textContent.includes("Электричество"));
  check(electric.textContent.includes("Изменение защищено"),"Partially matched bill protected");
  check(!electric.querySelector("button"),"No edit/remove action for matched bill");
  check(electric.textContent.includes("400,00"),"Remaining amount");
  const tenant=[...rows.children].find(r=>r.textContent.includes("Вода"));
  check(tenant.textContent.includes("Оплачено арендатором"),"Direct tenant payment labelled");
  await choose("2020-03");
  check($("bill-month-summary").textContent.includes("квитанций нет"),"Empty month");
  $("bill-add").click();
  check(editor.open&&f.period.value==="2020-03","New bill uses selected month");
  check(!$("bill-details").open&&!$("bill-payment-details").open,"Advanced fields initially collapsed");
  check($("bill-calculation-fields").disabled&&f.amount.required,"Simple amount required");
  f.service.value="Интернет: браузер";f.amount.value="700,01";f.due_on.value="2020-04-01";
  check(form.checkValidity(),"Only ordinary required fields");
  await save();
  check(!editor.open,"Close editor after save");
  check($("bill-month-summary").textContent.includes("700,01"),"Exact month total");
  const simple=[...rows.children].find(r=>r.textContent.includes("Интернет: браузер"));
  check(simple.textContent.includes("Без денежного плана"),"No cash operation fabricated");
  simple.querySelector("button").click();
  check(editor.open&&f.amount.value==="700.01","Edit saved receipt");
  f.amount.value="701,02";await save();
  check($("bill-month-summary").textContent.includes("701,02"),"Revision updated");
  await choose("2020-04");$("bill-add").click();
  f.service.value="Электричество";f.due_on.value="2020-05-01";f.calculate.checked=true;
  f.calculate.dispatchEvent(new Event("change"));$("bill-details").open=true;
  $("bill-use-history").click();
  check(f.previous.value==="1470"&&f.unit_price.value==="5.80","Previous reading and tariff");
  check(!f.amount.required&&!$("bill-calculation-fields").disabled,"Calculated mode enabled");
  f.current.value="1471";f.amount.value="";
  f.payer.value="tenant";f.payer.dispatchEvent(new Event("change"));
  check(f.account_id.disabled&&!f.paid_on.disabled,"Tenant does not use household account");
  f.paid_on.value="2020-05-01";
  await save();
  check($("bill-month-summary").textContent.includes("106,03"),"Calculation from core");
  check(rows.textContent.includes("Оплачено арендатором"),"Tenant direct payment remains separate");
  const computed=[...rows.children].find(r=>r.textContent.includes("Электричество"));
  computed.querySelector("button").click();
  check(f.amount.value===""&&f.calculate.checked,"Calculated charge was not converted to manual amount");
  f.unit_price.value="10.80";await save();
  check($("bill-month-summary").textContent.includes("111,03"),"Editing tariff recalculates the payable amount");
  const generated=calls.filter(c=>c.body&&c.path===path);
  check(generated.length===4&&generated.every(c=>c.body.account_id===null),"No implicit plans");
  const created=generated.filter(c=>c.body.revision===null);
  for(const entry of created)await api(path+"/"+entry.body.id+"/remove",{});
  check(!notices.some(n=>n.error),"No errors");
  check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,"No page overflow");
  clearBills();check(!rows.children.length&&!$("bill-month-summary").children.length,"Clear private bill state");
  document.body.dataset.result="passed";
}catch(error){document.body.dataset.result="failed";document.body.append(String(error.stack??error));}
</script>`.replace('PROPERTY_ID_PLACEHOLDER',object);
pages.set("/cabinet",pages.get("/cabinet")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"")
    .replace(/href="\/assets\/[a-f0-9]{64}\/styles\.css"/g,'href="/styles.css"')
    .replace("</body>",script+"</body>"));
const server=createServer(async(req,res)=>{
    const name=new URL(req.url,"http://127.0.0.1").pathname;
    if(name.startsWith("/test-api/")){
        const target=req.url.slice("/test-api".length);
        const headers={Cookie:cookie};
        let body;
        if(req.method==="POST"){
            const chunks=[];for await(const chunk of req)chunks.push(chunk);
            body=Buffer.concat(chunks).toString();
            headers.Origin=origin;headers["Content-Type"]="application/json";
        }
        try{
            const answer=await fetch(root+target,{method:req.method,headers,body});
            res.writeHead(answer.status,{"Content-Type":"application/json"});
            res.end(await answer.text());
        }catch(e){res.writeHead(500);res.end(JSON.stringify({error:e.message}));}
        return;
    }
    if(!pages.has(name)){res.writeHead(404);res.end();return;}
    res.writeHead(200,{"Content-Type":name.endsWith(".js")?"text/javascript; charset=utf-8":name.endsWith(".css")?"text/css; charset=utf-8":"text/html; charset=utf-8"});
    res.end(pages.get(name));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
try{
    for(const width of [375,1440]){
        const profile=await mkdtemp(join(tmpdir(),"fire-property-ui-"));
        try{
            const {stdout}=await promisify(execFile)(process.env.CHROME_BIN||"google-chrome",[
                "--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--no-first-run",
                "--user-data-dir="+profile,"--window-size="+width+",900","--virtual-time-budget=15000","--dump-dom",
                "http://127.0.0.1:"+server.address().port+"/cabinet"
            ],{timeout:45000,maxBuffer:2*1024*1024});
            assert.match(stdout,/<body[^>]*data-result="passed"/,stdout);
        }finally{await rm(profile,{recursive:true,force:true});}
    }
}finally{await new Promise(resolve=>server.close(resolve));}
console.log("Property bills: monthly exact totals, payer isolation, actual-payment locks, valuation and browser entry/edit flow passed.");
