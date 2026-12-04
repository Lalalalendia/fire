// Real browser/PostgreSQL. The test fault happens AFTER the write is committed.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
for(const width of [375,1440]){
  const b=await browser(width,900);
  const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
  const visible=id=>"Boolean(document.getElementById("+JSON.stringify(id)+")?.getClientRects().length)";
  const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
  const api=(path,body)=>run(async(path,body)=>{
    const response=await fetch("/api/v1/cabinet"+path,body===null?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!response.ok)throw Error(path+" "+response.status);return response.json();
  },path,body??null);
  const ready=()=>b.wait(visible("daily-refresh") + " && "+visible("cabinet-view-today"),"Today ready");
  const editor=()=>b.wait(visible("calendar-actual-editor"),"Quick editor");
  const error=()=>b.wait("Boolean(document.querySelector('#calendar-actual-editor [data-movement-feedback][data-error]')?.textContent)&&!document.querySelector('#calendar-actual-editor button[type=submit]').disabled","Unconfirmed operation");
  const fields=(values)=>run(values=>{
    const f=document.querySelector("#calendar-actual-editor");
    for(const [name,value] of Object.entries(values)){
      f.elements[name].value=value;f.elements[name].dispatchEvent(new Event("input",{bubbles:true}));
    }
    f.requestSubmit();
  },values);
  try{
    await b.navigate(origin+"/cabinet",visible("object-access"));
    await api("/register",{login:"quick-"+randomUUID().slice(0,12),password:"synthetic quick operation password"});
    // Registration through the API changes the cookie, not the existing document.
    await b.navigate(origin+"/");
    await b.navigate(origin+"/cabinet#today",visible("daily-refresh"));await ready();
    await click('[data-daily-add="in"]');
    await b.wait("document.querySelector('#objects-status').textContent.includes('Создайте объект')","Empty quick entry explains prerequisites");
    assert.equal(await b.evaluate(visible("calendar-actual-editor")),false);
    assert.equal((await api("/export")).operations.length,0);
    const object=randomUUID();
    await api("/objects",{id:object,kind:"income",label:"Доход"});
    const account=(await api("/accounts",{kind:"cash",label:"Счёт",currency:"RUB"})).id;
    await b.navigate(origin+"/");
    await b.initScript("("+function(){
      const original=window.fetch.bind(window);
      const state=window.__quick={ids:[],lost:false};
      window.fetch=async(input,init)=>{
        const url=new URL(typeof input==="string"?input:input.url,location.origin);
        if(init?.method==="POST"&&/^\/api\/v1\/cabinet\/objects\/[^/]+\/movements$/.test(url.pathname)){
          const body=JSON.parse(init.body);state.ids.push(body.id);
          const response=await original(input,init);
          if(response.ok&&!state.lost){
            state.lost=true;await response.text();
            return new Response('{"ids":["',{status:200,headers:{"Content-Type":"application/json"}});
          }
          return response;
        }
        return original(input,init);
      };
    }.toString()+")()");
    await b.navigate(origin+"/cabinet#today",visible("daily-refresh"));await ready();
    await click('[data-daily-add="in"]');await editor();
    assert.equal(await b.evaluate("document.querySelector('#calendar-actual-editor').elements.object_id.value"),object);
    await fields({account_id:account,amount:"123.45",label:"Проверка подтверждения"});await error();
    assert.match(await b.evaluate("document.querySelector('#calendar-actual-editor [data-movement-feedback]').textContent"),/Запись не подтверждена/);
    assert.equal((await api("/export")).operations.length,1);
    assert.equal(await b.evaluate("window.__quick.ids.length"),1,"Never automatically retry a write");
    await click("#calendar-actual-cancel");await editor();
    await fields({amount:"124.45"});await error();
    assert.equal(await b.evaluate("window.__quick.ids.length"),1,"Changed payload must not create another write");
    await fields({amount:"123.45"});
    await b.wait("document.querySelector('#objects-status').textContent.includes('Операция записана.') && document.querySelector('#calendar-actual-editor').hidden","Same-ID explicit confirmation");
    const ids=await b.evaluate("window.__quick.ids");
    assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
    assert.equal((await api("/export")).operations.length,1);
    assert.equal((await api("/accounts")).find(a=>a.id===account).balance,"123.45");
    await click('[data-view="today"]');await ready();
    assert.equal(await b.evaluate("document.querySelector('[data-daily-section=capital] [data-daily-metric=cash] strong').textContent"),"123,45 ₽");
    assert.deepEqual(b.errors,[]);
    console.log(width+"px quick operation: empty prerequisites, committed lost receipt, unchanged ID retry, no duplicate, refreshed daily balance passed.");
  }finally{await b.close();}
}
