// Real browser/server, synthetic account. Inject failures at the response boundary.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const count=path=>run(path=>window.__recovery.calls.filter(row=>row.path===path).length,path);
    const arrange=(path,...modes)=>run((path,modes)=>window.__recovery.modes[path]=modes,path,modes);
    const calc="/api/v1/compare",allocation="/api/v1/tools/allocations",save="/api/v1/cabinet/comparisons";
    const ready="!document.querySelector('#result-body').hidden && document.querySelector('#strategy-cards').children.length===4";
    const settled=()=>b.wait("!document.querySelector('#strategy-form .primary').disabled","Comparison settled");
    const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
    const submit=selector=>run(selector=>document.querySelector(selector).requestSubmit(),selector);
    const message=id=>run(id=>document.getElementById(id).textContent,id);
    const setInput=(form,name,value)=>run((form,name,value)=>{
        const element=document.querySelector(form).elements[name];
        element.value=value;element.dispatchEvent(new Event("input",{bubbles:true}));
    },form,name,value);
    const privateCount=()=>run(async()=>{
        const res=await window.__recovery.original("/api/v1/cabinet/comparisons");
        if(!res.ok)throw Error("List HTTP "+res.status);
        return (await res.json()).length;
    });
    try{
        await b.navigate(origin+"/cabinet","!document.querySelector('#object-access').hidden");
        const login="recovery-"+randomUUID().slice(0,12);
        await run(async login=>{
            const res=await fetch("/api/v1/cabinet/register",{method:"POST",headers:{"Content-Type":"application/json"},
                body:JSON.stringify({login,password:"synthetic recovery password"})});
            if(!res.ok)throw Error("Registration HTTP "+res.status);
        },login);
        await b.initScript("("+
            function(){
                const original=window.fetch.bind(window),calls=[],modes={"/api/v1/compare":["truncated"]};
                const state=window.__recovery={original,calls,modes,held:null};
                window.fetch=async(input,init)=>{
                    const path=new URL(typeof input==="string"?input:input.url,location.origin).pathname;
                    if(!["/api/v1/compare","/api/v1/tools/allocations","/api/v1/cabinet/comparisons"].includes(path)||
                        init?.method!=="POST")return original(input,init);
                    const mode=modes[path]?.shift()??"normal";
                    calls.push({path,mode});
                    const json=(body,status=200)=>new Response(body,{status,headers:{"Content-Type":"application/json"}});
                    if(mode==="truncated")return json('{"variants":[{"strategy":"base');
                    if(mode==="wrong-shape")return json('{"variants":[]}');
                    if(mode==="offline")throw new TypeError("Failed to fetch");
                    if(mode==="gateway")return new Response("<html>502</html>",{status:502});
                    if(mode==="validation")return json('{"error":"Проверьте сумму"}',422);
                    if(mode==="hold"){
                        await new Promise(resolve=>state.held=resolve);
                        return json('{"variants":[');
                    }
                    if(mode==="lost-write"){
                        const real=await original(input,init);
                        if(!real.ok)throw Error("Synthetic write rejected");
                        await real.text();
                        return json('{"id":"');
                    }
                    return original(input,init);
                };
            }.toString()+")()");
        await b.navigate(origin+"/",ready);
        await settled();
        assert.equal(await count(calc),2,"Truncated demo retries exactly once");
        assert.ok(await b.evaluate(ready));
        assert.equal(await message("status"),"");
        const oldCards=await message("strategy-cards");
        await arrange(calc,"offline","gateway");
        await setInput("#strategy-form","opening","110000");
        await submit("#strategy-form");await settled();
        assert.equal(await count(calc),4);
        assert.match(await message("status"),/Сервер временно недоступен.*предыдущий расчёт/);
        assert.equal(await message("strategy-cards"),oldCards,"Previous valid result stays intact");
        assert.equal(await b.evaluate("document.querySelector('#strategy-form').elements.opening.value"),"110000");
        await arrange(calc,"wrong-shape","wrong-shape");
        await submit("#strategy-form");await settled();
        assert.equal(await count(calc),6);
        assert.match(await message("status"),/некорректный ответ/);
        assert.equal(await message("strategy-cards"),oldCards);
        await arrange(calc,"validation");
        await submit("#strategy-form");await settled();
        assert.equal(await count(calc),7,"422 must not retry");
        assert.match(await message("status"),/Проверьте сумму/);
        await arrange(calc,"hold");
        await submit("#strategy-form");
        await b.wait("Boolean(window.__recovery.held)","Held comparison");
        await setInput("#strategy-form","opening","120000");
        await run(()=>window.__recovery.held());
        await settled();
        assert.equal(await count(calc),8,"Obsolete response must not retry");
        assert.match(await message("status"),/Параметры изменились/);
        await submit("#strategy-form");await settled();
        assert.equal(await count(calc),9);
        assert.equal(await message("status"),"");
        assert.notEqual(await message("strategy-cards"),oldCards);
        await b.wait("!document.querySelector('#save-comparison').hidden","Save enabled for authenticated user");
        await setInput("#save-form","label","Проверка восстановления");
        await setInput("#strategy-form","reserve","45000");
        assert.ok(await b.evaluate("document.querySelector('#save-form button').disabled"),"QA-35: changed inputs disable stale save");
        assert.match(await message("save-status"),/Пересчитайте/);
        await submit("#save-form");  // The handler must guard the keyboard/requestSubmit path as well.
        assert.equal(await count(save),0);
        assert.equal(await privateCount(),0);
        await submit("#strategy-form");await settled();
        assert.ok(await b.evaluate("!document.querySelector('#save-form button').disabled"),"Fresh calculation can be saved");
        assert.equal(await message("save-status"),"");
        await arrange(allocation,"truncated");
        await submit("#allocation-form");
        await b.wait("!document.querySelector('#allocation-form button').disabled","Allocation settled");
        assert.equal(await count(allocation),2);
        assert.ok(await b.evaluate("document.querySelector('#allocation-rows').children.length>0"));
        await arrange(save,"validation");
        await setInput("#save-form","label","Проверка восстановления");
        await submit("#save-form");
        await b.wait("!document.querySelector('#save-form button').disabled","Rejected save settled");
        assert.equal(await count(save),1);
        assert.equal(await privateCount(),0);
        await arrange(save,"lost-write");
        await submit("#save-form");
        await b.wait("document.querySelector('#save-status a')?.getAttribute('href')==='/cabinet/ledger'","Unknown commit warning");
        assert.match(await message("save-status"),/Сохранение не подтверждено/);
        assert.equal(await count(save),2,"No automatic write retry");
        assert.equal(await privateCount(),1,"Actual record was committed once");
        const savedReserve=await run(async()=>{
            const list=await window.__recovery.original("/api/v1/cabinet/comparisons").then(r=>r.json());
            const row=await window.__recovery.original("/api/v1/cabinet/comparisons/"+list[0].id).then(r=>r.json());
            return Number(row.input.reserve.amount);
        });
        assert.equal(savedReserve,45000,"QA-35: persisted reserve is the new calculation, not the old snapshot");
        assert.ok(await b.evaluate("document.querySelector('#save-form button').disabled"));
        await submit("#save-form");
        assert.equal(await count(save),2,"Prevent duplicate while outcome is unknown");
        assert.equal(await privateCount(),1);
        assert.deepEqual(b.errors,[]);
        console.log(width+"px comparison recovery: truncated JSON, retry bound, offline/gateway, invalid schema, 422, stale response, allocation, committed-but-lost save passed.");
    }finally{await b.close();}
}
