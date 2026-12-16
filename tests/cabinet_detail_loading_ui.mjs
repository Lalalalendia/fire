// Hold real HTTP responses to prove that independent object panels overlap.
// A populated property exercises movements, utilities and valuation together.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const visible=id=>"Boolean(document.getElementById("+JSON.stringify(id)+")?.getClientRects().length)";
    const calls=()=>run(()=>window.__fireDetail.calls);
    const started=name=>b.wait("window.__fireDetail?.calls.includes("+JSON.stringify(name)+")","Started "+name);
    const release=name=>run(name=>window.__fireDetail.release(name),name);
    try{
        await b.navigate(origin+"/cabinet",visible("object-access"));
        const id=randomUUID(),login="detail-"+randomUUID().slice(0,12);
        await run(async(id,login)=>{
            async function post(path,body){
                const res=await fetch("/api/v1/cabinet"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
                if(!res.ok)throw Error(path+" HTTP "+res.status);
            }
            await post("/register",{login,password:"synthetic detail loading password"});
            await post("/objects",{id,kind:"property",label:"Тестовая квартира"});
        },id,login);
        await b.navigate(origin+"/");
        await b.initScript(`(()=>{
            const objectPath="/api/v1/cabinet/objects/"+${JSON.stringify(id)};
            const names=["people","object","accounts","movements","bills","bill-period","valuation"];
            const gates=new Map(names.map(name=>{
                let release;const wait=new Promise(resolve=>{release=resolve;});
                return [name,{wait,release}];
            }));
            const calls=[];
            window.__fireDetail={calls,release:name=>gates.get(name)?.release()};
            const original=window.fetch.bind(window);
            window.fetch=async(input,init)=>{
                const url=new URL(typeof input==="string"?input:input.url,location.origin);
                const name=url.pathname==="/api/v1/cabinet/people"?"people":
                    url.pathname===objectPath?"object":
                    url.pathname==="/api/v1/cabinet/accounts"?"accounts":
                    url.pathname===objectPath+"/movements"?"movements":
                    url.pathname===objectPath+"/bills"?(url.searchParams.has("period_on")?"bill-period":"bills"):
                    url.pathname===objectPath+"/valuations"?"valuation":null;
                if(name&&(init?.method??"GET")==="GET"){
                    calls.push(name);
                    const response=await original(input,init);
                    await gates.get(name).wait;
                    return response;
                }
                return original(input,init);
            };
        })()`);
        await b.navigate(origin+"/cabinet/objects/"+id);
        await started("people");await started("object");
        assert.ok(await b.evaluate(visible("cabinet-load")));
        assert.equal(await b.evaluate(visible("object-workspace")),false);
        await release("object");
        assert.equal(await b.evaluate("document.querySelector('#page-title').textContent"),"Мои финансы",
            "No object title before session verification");
        await release("people");
        await started("accounts");await started("valuation");
        assert.ok(await b.evaluate(visible("cabinet-toolbar")));
        assert.equal((await calls()).filter(name=>name==="accounts").length,1,"Shared accounts request");
        await release("accounts");
        await started("movements");await started("bills");await started("bill-period");
        assert.equal(await b.evaluate(visible("object-workspace")),false,"No half-initialized editable forms");
        for(const name of ["valuation","movements","bills","bill-period"])await release(name);
        await b.wait(visible("object-workspace")+" && "+visible("product-tiles"),"All property panels ready");
        for(const [key,panel] of [["movements","object-movements"],["bills","property-bills"],["property","object-valuation"]]){
            await run(key=>document.querySelector('[data-product-tile="'+key+'"]').click(),key);
            assert.ok(await b.evaluate(visible(panel)));
        }
        assert.equal(await b.evaluate("document.querySelector('#page-title').textContent"),"Тестовая квартира");
        assert.deepEqual((await calls()).sort(),["people","object","accounts","movements","bills","bill-period","valuation"].sort());
        assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
        assert.deepEqual(b.errors,[]);
        console.log(width+"px property detail: auth+object overlap; valuation, movements and bills overlap; exactly one accounts fetch, 7 total requests.");
    }finally{await b.close();}
}
