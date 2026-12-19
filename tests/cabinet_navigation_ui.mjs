// Real browser, real server, synthetic sessions; fetch gates model slow responses
// deterministically, without asserting flaky wall-clock timings.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
for(const width of [320,375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const visible=id=>"Boolean(document.getElementById("+JSON.stringify(id)+")?.getClientRects().length)";
    const click=selector=>run(selector=>{
        const target=document.querySelector(selector);
        if(!target?.getClientRects().length)throw Error("Unavailable: "+selector);
        target.click();
    },selector);
    const calls=()=>run(()=>window.__fireNavigation.calls);
    const started=name=>b.wait("window.__fireNavigation?.calls.includes("+JSON.stringify(name)+")","Started "+name);
    const received=name=>b.wait("window.__fireNavigation?.received.includes("+JSON.stringify(name)+")","Received "+name);
    const release=name=>run(name=>window.__fireNavigation.release(name),name);
    const view=name=>click('#cabinet-views [data-view="'+name+'"]');
    const ready=name=>b.wait(visible("cabinet-view-"+name),"Visible "+name);
    const loading=()=>b.wait(visible("cabinet-load")+" && "+visible("cabinet-toolbar"),"Visible loading and navigation");
    const active=()=>run(()=>document.querySelector('#cabinet-views [aria-current="page"]')?.dataset.view);
    try{
        await b.navigate(origin+"/cabinet",visible("object-access"));
        const login="nav-"+randomUUID().slice(0,12),password="synthetic navigation password";
        await run(async(login,password)=>{
            const res=await fetch("/api/v1/cabinet/register",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({login,password})});
            if(!res.ok)throw Error("Registration HTTP "+res.status);
        },login,password);
        await b.navigate(origin+"/");
        await b.initScript(`(()=>{
            const original=window.fetch.bind(window), names=new Set(["people","objects","summary","calendar"]);
            const gates=new Map([...names].map(name=>{
                let release; const wait=new Promise(resolve=>{release=resolve;});
                return [name,{wait,release}];
            }));
            const calls=[],received=[];
            window.__fireNavigation={calls,received,release:name=>gates.get(name)?.release()};
            window.fetch=async(input,init)=>{
                const path=new URL(typeof input==="string"?input:input.url,location.origin).pathname;
                const name=path.startsWith("/api/v1/cabinet/")?path.slice("/api/v1/cabinet/".length):"";
                if((init?.method??"GET")==="GET"&&names.has(name)){
                    calls.push(name);
                    const response=await original(input,init);
                    received.push(name);
                    await gates.get(name).wait;
                    return response;
                }
                return original(input,init);
            };
        })()`);
        await b.navigate(origin+"/cabinet");
        await started("people");
        assert.ok(await b.evaluate(visible("cabinet-load")));
        assert.equal(await b.evaluate(visible("cabinet-toolbar")),false,"No private navigation before authentication");
        await release("people");
        await started("objects");
        await loading();
        const splitLabels=await run(()=>[...document.querySelectorAll("#cabinet-views a")].flatMap(a=>{
            const text=document.createRange();text.selectNodeContents(a);
            return text.getClientRects().length!==1||a.scrollWidth>a.clientWidth+1?[a.textContent]:[];
        }));
        assert.deepEqual(splitLabels,[],"Cabinet tab names stay on one line");
        assert.deepEqual(await calls(),["people","objects"],"No summary or calendar for empty objects");
        await view("settings");
        await ready("settings");
        assert.equal(await active(),"settings");
        await received("objects");
        await release("objects");
        await view("objects");
        await ready("objects");
        assert.deepEqual(await calls(),["people","objects"]);
        await view("summary");
        await started("summary");
        await loading();
        assert.equal(await active(),"summary");
        await view("calendar");
        await started("calendar");
        await loading();
        assert.equal(await active(),"calendar");
        await release("calendar");
        await ready("calendar");
        await received("summary");
        await release("summary");
        await b.wait("document.querySelector('#object-capital-totals').children.length>0","Summary completed while calendar remains active");
        assert.equal(await active(),"calendar");
        assert.ok(await b.evaluate(visible("cabinet-view-calendar")));
        await view("summary");await ready("summary");
        await view("objects");await ready("objects");
        await view("calendar");await ready("calendar");
        assert.deepEqual(await calls(),["people","objects","summary","calendar"],"Revisits do not fetch again");
        assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
        assert.deepEqual(b.errors,[]);

        // A previously successful response must not be rendered after logout.
        await b.navigate(origin+"/");
        await b.navigate(origin+"/cabinet");
        await started("people");await release("people");
        await received("objects");
        await loading();
        await click("#object-logout");
        await b.wait(visible("object-access"),"Logout with pending response");
        await release("objects");
        await b.wait("!document.querySelector('#object-workspace').getClientRects().length && !document.querySelector('#cabinet-toolbar').getClientRects().length","No private UI");
        assert.equal(await b.evaluate("document.querySelector('#object-list').children.length"),0);
        assert.equal(await b.evaluate("document.querySelector('#object-capital-totals').children.length"),0);
        assert.deepEqual(b.errors,[]);
        console.log(width+"px cabinet navigation: early shell, lazy requests, in-flight switch, reuse and logout passed.");
    }finally{await b.close();}
}

// Object detail requests have their own dependency-graph regression test.
await import("./cabinet_detail_loading_ui.mjs");
