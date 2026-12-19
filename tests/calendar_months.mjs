import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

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
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
const register=()=>call("/register",201,{body:{login:"cal-"+randomUUID().slice(0,12),password:"calendar month fixture password"}});
const cookie=(await register()).cookie,other=(await register()).cookie;
const self=(await call("/people",200,{cookie})).data[0].id;
const family=(await call("/people",200,{cookie,body:{label:"Семья"}})).data.id;
const stranger=(await call("/people",200,{cookie:other})).data[0].id;
const account=async(label,kind,currency,person_id)=>(await call("/accounts",200,{cookie,body:{label,kind,currency,person_id}})).data.id;
const rub=await account("Деньги","cash","RUB",self);
const usd=await account("Доллары","cash","USD",family);
const equity=await account("Начальный остаток","equity","RUB",self);
const usdEquity=await account("Начальный остаток USD","equity","USD",family);
const expense=await account("Расход","expense","RUB",self);
async function operation(label,happened_on,entries){
    const id=randomUUID();
    await call("/operations",200,{cookie,body:{id,label,happened_on,entries}});
    return id;
}
await operation("Остаток","2024-01-01",[{account_id:rub,amount:"1000"},{account_id:equity,amount:"-1000"}]);
await operation("Остаток USD","2024-01-01",[{account_id:usd,amount:"2"},{account_id:usdEquity,amount:"-2"}]);
async function plan(account_id,due_on,label,amount){
    return (await call("/plans",200,{cookie,body:{account_id,due_on,label,amount}})).data.ids[0];
}
const overdue=await plan(rub,"2024-01-28","Старый платёж","-150.01");
const paid=await operation("Часть платежа","2024-01-28",[{account_id:rub,amount:"-50"},{account_id:expense,amount:"50"}]);
await call("/plans/"+overdue+"/match",200,{cookie,body:{operation_id:paid,amount:"50"}});
const future=await plan(rub,"2024-01-31","Обязательный платёж","-950");
const later=await operation("Платёж после даты факта","2024-01-31",[{account_id:rub,amount:"-950"},{account_id:expense,amount:"950"}]);
await call("/plans/"+future+"/match",200,{cookie,body:{operation_id:later,amount:"950"}});
await plan(rub,"2024-01-31","Зарплата","200");
await plan(rub,"2024-03-01","Возврат вклада","200.01");
await plan(usd,"2024-03-03","Платёж USD","-2.01");
const query="/calendar?as_of=2024-01-29&through=2024-03-03";
const data=(await call(query,200,{cookie})).data;
function minor(value){
    const text=String(value.amount), negative=text.startsWith("-");
    const [whole,fraction=""]=text.replace(/^-/,"").split(".");
    return (negative?-1n:1n)*(BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0")));
}
assert.equal(data.months.length,6);
const rows=data.months.filter(m=>m.currency==="RUB");
const [jan,feb,mar]=rows;
assert.equal(jan.from,"2024-01-29");
assert.equal(jan.through,"2024-01-31");
assert.equal(minor(jan.opening),95000n);
assert.equal(minor(jan.incoming),20000n);
assert.equal(minor(jan.outgoing),105001n);
assert.equal(minor(jan.minimum),-10001n);
assert.equal(minor(jan.closing),9999n);
assert.equal(jan.first_shortfall,"2024-01-31");
assert.equal(jan.event_count,3);
assert.equal(feb.through,"2024-02-29");
assert.equal(feb.event_count,0);
assert.deepEqual(feb.opening,jan.closing);
assert.deepEqual(feb.closing,jan.closing);
assert.equal(feb.first_shortfall,null);
assert.equal(mar.through,"2024-03-03");
assert.equal(minor(mar.closing),30000n);
assert.deepEqual(mar.closing,data.forecast.closing.RUB);
const dollars=data.months.filter(m=>m.currency==="USD");
assert.equal(dollars[2].first_shortfall,"2024-03-03");
assert.equal(minor(dollars[2].closing),-1n);
assert.deepEqual(dollars[2].closing,data.forecast.closing.USD);
assert.equal(data.forecast.days.find(d=>d.date==="2024-01-29"&&d.currency==="RUB").events.find(e=>e.label.includes("Старый платёж")).amount.amount,"100.01");
assert.ok((await call(query+"&person_id="+self,200,{cookie})).data.months.every(m=>m.currency==="RUB"));
assert.ok((await call(query+"&person_id="+family,200,{cookie})).data.months.every(m=>m.currency==="USD"));
await call(query+"&person_id="+stranger,404,{cookie});
assert.deepEqual((await call(query,200,{cookie:other})).data.months,[]);
await call("/calendar?as_of=2024-03-03&through=2024-01-29",422,{cookie});
const one=(await call("/calendar?as_of=2024-01-29&through=2024-01-29",200,{cookie})).data;
assert.equal(one.months.length,2);
assert.equal(one.months.find(m=>m.currency==="RUB").event_count,1);
assert.equal(minor(one.months.find(m=>m.currency==="RUB").closing),84999n);

// Extra money in the same currency cannot cover a specific account automatically.
const spare=await account("Запас на другом счёте","cash","RUB",self);
await operation("Запас","2024-01-01",[{account_id:spare,amount:"500"},{account_id:equity,amount:"-500"}]);
const beforeRead=(await call("/export",200,{cookie})).data;
const masked=(await call(query,200,{cookie})).data;
assert.equal(masked.forecast.first_shortfall.RUB,undefined);
const accountForecast=masked.account_forecasts.find(row=>row.account_id===rub);
assert.equal(accountForecast.shortfall.date,"2024-01-31");
assert.equal(minor(accountForecast.shortfall.amount),10001n);
assert.equal(minor(accountForecast.shortfall.opening),84999n);
assert.equal(minor(accountForecast.shortfall.closing),9999n);
assert.deepEqual(accountForecast.shortfall.events.map(e=>[e.direction,minor(e.amount)]),[["out",95000n],["in",20000n]]);
assert.equal(masked.account_forecasts.find(row=>row.account_id===spare).shortfall,null);
assert.equal(minor(masked.account_forecasts.find(row=>row.account_id===spare).closing),50000n);
for(const [currency,closing] of Object.entries(masked.forecast.closing)){
    assert.equal(masked.account_forecasts.filter(row=>row.currency===currency).reduce((sum,row)=>sum+minor(row.closing),0n),minor(closing));
}
assert.deepEqual((await call(query+"&person_id="+family,200,{cookie})).data.account_forecasts.map(row=>row.account_id),[usd]);
assert.deepEqual((await call(query,200,{cookie:other})).data.account_forecasts,[]);
assert.deepEqual((await call("/export",200,{cookie})).data,beforeRead);
const negative=await account("Отрицательный остаток","cash","RUB",self);
await operation("Отрицательный остаток","2024-01-28",[{account_id:negative,amount:"-0.01"},{account_id:equity,amount:"0.01"}]);
const negativeForecast=(await call(query,200,{cookie})).data.account_forecasts.find(row=>row.account_id===negative);
assert.equal(negativeForecast.shortfall.date,"2024-01-29");
assert.equal(minor(negativeForecast.shortfall.amount),1n);
assert.deepEqual(negativeForecast.shortfall.events,[]);

// Real served template and scripts; read-only fixtures from the PostgreSQL test.
const pages=new Map();
for(const path of ["/cabinet","/object-calendar.js","/object-cards.js","/cabinet-date.js","/styles.css"]){
    const res=await fetch(origin+path);assert.equal(res.status,200,path);
    pages.set(path,await res.text());
}
const script=`<script type="module">
import { renderCalendar, showCalendar, clearCalendar } from "/object-calendar.js";
const {fixture,masked}=__FIXTURE__, check=(condition,message)=>{if(!condition)throw Error(message);};
try {
    const $=id=>document.getElementById(id);
    $("object-workspace").hidden=false;
    $("object-access").hidden=true;
    for(const view of document.querySelectorAll(".cabinet-view"))view.hidden=view.id!=="cabinet-view-calendar";
    $("object-overview").hidden=false;
    const queries=[], errors=[];
    await showCalendar([{id:"me",label:"Я",is_self:true},{id:"family",label:"Семья"}],
        async path=>{queries.push(path);return fixture;},message=>errors.push(message));
    const rows=$("object-calendar-rows");
    check(rows.children.length===3,"Three month sections including empty February");
    check(rows.children[0].open&&!rows.children[1].open,"Only first month expanded initially");
    check(document.getElementById("calendar-presets-hint").textContent.includes("включая текущий"),"Shortcut period semantics are visible");
    check(rows.children[0].querySelector("summary").textContent.includes("3 движения"),"Russian event plural");
    check(rows.children[0].textContent.includes("31.01.2024"),"Daily deficit date");
    check(rows.children[0].textContent.includes("Риск дефицита"),"Intraday deficit despite positive ending");
    check(rows.children[0].textContent.includes("100,01 ₽"),"Unmatched overdue amount");
    check(rows.children[1].textContent.includes("Нет неисполненных движений"),"Empty month preserves balances");
    check(rows.children[2].textContent.includes("03.03.2024"),"Currency-specific deficit");
    check(!rows.textContent.includes("Остаток на дату факта"),"Synthetic opening excluded from events");
    const rubForecast=document.querySelector('.calendar-forecast[data-currency="RUB"]');
    const next=rubForecast.querySelector(".calendar-next-payment").textContent;
    check(next.includes("29.01.2024")&&next.includes("срок 2024-01-28")&&next.includes("−100,01 ₽"),"Overdue payment keeps original deadline and unmatched amount");
    check(rubForecast.querySelector(".calendar-risk").textContent.includes("31.01.2024"),"Overview shows the first deficit date");
    const form=$("object-calendar-form");
    form.elements.person_id.value="family";
    await form.onsubmit(new Event("submit",{cancelable:true}));
    check(queries.at(-1).includes("person_id=family"),"Person filter propagated");
    const before=queries.length;
    document.querySelector('[data-calendar-months="1"]').click();
    await new Promise(resolve=>setTimeout(resolve,0));
    check(queries.length===before+1,"Period shortcut submits");
    check(form.elements.through.value.slice(0,7)===form.elements.as_of.value.slice(0,7),"End-of-month shortcut");
    check(errors.length===0,"No UI errors");
    check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,"No page overflow");
    renderCalendar(masked);
    const pooled=document.querySelector('.calendar-forecast[data-currency="RUB"]');
    check(pooled.textContent.includes("По общему остатку дефицита нет"),"Pooled balance remains distinct");
    const accountRisk=pooled.querySelector(".calendar-account-risk");
    check(accountRisk.textContent.includes("Деньги")&&accountRisk.textContent.includes("Нехватка 100,01 ₽ · 31.01.2024"),"Account and exact shortage visible");
    check(accountRisk.textContent.includes("В начале дня: 849,99 ₽")&&accountRisk.textContent.includes("в конце: 99,99 ₽"),"Intraday rather than closing balance");
    check(!accountRisk.querySelector("details").open,"Event details initially collapsed");
    accountRisk.querySelector("summary").click();
    check(accountRisk.querySelector("details").open&&accountRisk.textContent.includes("Обязательный платёж")&&accountRisk.textContent.includes("Зарплата"),"Same-day movements disclosed");
    check(!pooled.querySelector('.calendar-account-risk[data-account="'+masked.account_forecasts.find(row=>row.label==="Запас на другом счёте").account_id+'"]'),"No false risk for spare account");
    check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,"Account warnings fit viewport");
    renderCalendar({...fixture,months:[],forecast:{days:[],closing:{},minimum:{},first_shortfall:{}}});
    check($("object-calendar-table").hidden,"Empty forecast hides month list");
    renderCalendar({...fixture,months:fixture.months.map((month,index)=>({...month,event_count:index===0?1:0}))});
    check(/^1 движение ·/.test(rows.children[0].querySelector("summary .muted-copy").textContent),"Singular Russian event count");
    clearCalendar();
    check(!$("object-calendar-totals").children.length&&!rows.children.length,"Clear private calendar state");
    document.body.dataset.result="passed";
}catch(error){document.body.dataset.result="failed";document.body.append(String(error.stack??error));}
</script>`.replace("__FIXTURE__",JSON.stringify({fixture:data,masked}).replace(/</g,"\\u003c"));
pages.set("/cabinet",pages.get("/cabinet")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"")
    .replace(/href="\/assets\/[a-f0-9]{64}\/styles\.css"/g,'href="/styles.css"')
    .replace("</body>",script+"</body>"));
const server=createServer((req,res)=>{
    const path=new URL(req.url,"http://127.0.0.1").pathname;
    if(!pages.has(path)){res.writeHead(404);res.end();return;}
    res.writeHead(200,{"Content-Type":path.endsWith(".js")?"text/javascript; charset=utf-8":path.endsWith(".css")?"text/css; charset=utf-8":"text/html; charset=utf-8"});
    res.end(pages.get(path));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
try{
    for(const width of [375,1440]){
        const profile=await mkdtemp(join(tmpdir(),"fire-calendar-ui-"));
        try{
            const {stdout}=await promisify(execFile)(process.env.CHROME_BIN||"google-chrome",[
                "--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--no-first-run",
                "--user-data-dir="+profile,"--window-size="+width+",900","--virtual-time-budget=7000","--dump-dom",
                "http://127.0.0.1:"+server.address().port+"/cabinet"
            ],{timeout:30000,maxBuffer:2*1024*1024});
            assert.match(stdout,/<body[^>]*data-result="passed"/,stdout);
        }finally{await rm(profile,{recursive:true,force:true});}
    }
}finally{await new Promise(resolve=>server.close(resolve));}
console.log("Calendar months: exact PostgreSQL fixtures, overdue and partial matches, separate currencies, leap month, browser period and person filters passed.");
