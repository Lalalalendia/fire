// Real browser/PostgreSQL. Dashboard is read-only and uses both canonical endpoints.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
for(const width of [375,1440]){
  const b=await browser(width,900);
  const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
  const visible=id=>"Boolean(document.getElementById("+JSON.stringify(id)+")?.getClientRects().length)";
  const api=(path,body)=>run(async(path,body)=>{
    const res=await window.fetch("/api/v1/cabinet"+path,body===null?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!res.ok)throw Error(path+" HTTP "+res.status);
    return res.json();
  },path,body??null);
  const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
  const ready=()=>b.wait(visible("cabinet-view-today")+" && "+visible("daily-refresh"),"Daily overview ready");
  const section=name=>'#cabinet-view-today [data-daily-section="'+name+'"]';
  const content=selector=>run(selector=>document.querySelector(selector)?.textContent,selector);
  const callCount=()=>run(()=>window.__daily.calls.length);
  try{
    await b.navigate(origin+"/cabinet",visible("object-access"));
    await api("/register",{login:"daily-"+randomUUID().slice(0,12),password:"synthetic daily overview password"});
    await b.navigate(origin+"/");
    await b.initScript("("+function(){
      const original=window.fetch.bind(window);
      const state=window.__daily={calls:[],failCalendar:false};
      window.fetch=(input,init)=>{
        const path=new URL(typeof input==="string"?input:input.url,location.origin).pathname;
        if(["/api/v1/cabinet/summary","/api/v1/cabinet/calendar"].includes(path)){
          state.calls.push(path);
          if(state.failCalendar&&path.endsWith("/calendar"))return Promise.resolve(new Response('{"error":"Fixture outage"}',{status:503,headers:{"Content-Type":"application/json"}}));
        }
        return original(input,init);
      };
    }.toString()+")()");
    await b.navigate(origin+"/cabinet#today",visible("daily-refresh"));await ready();
    assert.equal(await callCount(),2);
    assert.ok(await b.evaluate("document.querySelectorAll('#cabinet-view-today [data-daily-empty]').length===2"));
    assert.ok(!(await content(section("capital"))).includes("0,00 ₽"),"No fabricated zero on empty cabinet");
    await b.capture(join(folder,width+"-daily-empty.png"),"#cabinet-view-today");
    const account=async(kind,label,currency="RUB")=>(await api("/accounts",{kind,label,currency})).id;
    const reserve=await account("cash","Резерв"),payment=await account("cash","Платёжный счёт"),equity=await account("equity","Начальный остаток");
    const usd=await account("cash","Долларовый счёт","USD"),usdEquity=await account("equity","Начальный USD","USD");
    const book=(account_id,counter,amount)=>api("/operations",{id:randomUUID(),happened_on:day(0),label:"Начальный остаток",
      entries:[{account_id,amount},{account_id:counter,amount:"-"+amount}]});
    await book(reserve,equity,"1000.01");await book(payment,equity,"0.01");await book(usd,usdEquity,"10.02");
    await api("/objects",{id:randomUUID(),kind:"property",label:"Квартира без оценки"});
    await api("/plans",{account_id:payment,label:"Ближайший платёж",due_on:day(1),amount:"-50.01"});
    await api("/plans",{account_id:payment,label:"Пополнение",due_on:day(2),amount:"25.00"});
    const before=await api("/export");
    await click("#daily-refresh");await ready();
    assert.equal(await callCount(),4);
    const metric=(name,currency,key)=>content(section(name)+' [data-daily-currency="'+currency+'"] [data-daily-metric="'+key+'"] strong');
    assert.equal(await metric("capital","RUB","cash"),"1\u00a0000,02 ₽");
    assert.equal(await metric("capital","RUB","net"),"1\u00a0000,02 ₽");
    assert.equal(await metric("capital","USD","cash"),"10,02 $");
    assert.equal(await metric("forecast","RUB","closing"),"975,01 ₽");
    assert.match(await content(section("capital")+" [data-daily-incomplete]"),/без оценки — 1/);
    const risk=await content('[data-daily-account="'+payment+'"]');
    assert.match(risk,/Платёжный счёт/);assert.match(risk,/50,00 ₽/);
    const events=await content("[data-daily-events]");
    assert.match(events,/Ближайший платёж.*50,01 ₽/);assert.match(events,/Пополнение.*25,00 ₽/);
    assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
    assert.deepEqual(await api("/export"),before);
    await b.capture(join(folder,width+"-daily-populated.png"),"#cabinet-view-today");
    await click('#cabinet-views [data-view="settings"]');
    await b.wait(visible("cabinet-view-settings"),"Settings");
    await click('#cabinet-views [data-view="today"]');await ready();
    assert.equal(await callCount(),4,"Returning to daily view uses the current snapshot");
    await run(()=>window.__daily.failCalendar=true);
    await click("#daily-refresh");await ready();
    assert.equal(await metric("capital","RUB","cash"),"1\u00a0000,02 ₽");
    assert.match(await content(section("forecast")+" [data-daily-error]"),/Не удалось получить прогноз/);
    assert.equal(await b.evaluate("document.querySelector('[data-daily-risks]')"),null);
    await b.capture(join(folder,width+"-daily-partial.png"),"#cabinet-view-today");
    await run(()=>window.__daily.failCalendar=false);
    await click("#daily-refresh");await ready();
    assert.equal(await metric("forecast","RUB","closing"),"975,01 ₽");
    assert.deepEqual(await api("/export"),before);
    await click("#object-logout");
    await b.wait(visible("object-access"),"Logout");
    assert.equal(await content("#cabinet-view-today"),"");
    assert.deepEqual(b.errors,[]);
    console.log(width+"px daily overview: empty state, exact multi-currency balances, individual shortfall, events, read-only snapshot, partial failure, refresh and logout passed.");
  }finally{await b.close();}
}
