// Real HTTP responses in both guest and cabinet modes, including the module graph.
// No private data is cached and stale/unknown asset identifiers cannot be cache poisoned.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";

export async function verifyStaticCache(origin,cabinet){
    const pages=[["/","app.js"],["/tools","tools.js"]];
    if(cabinet)pages.push(["/cabinet","objects.js"],["/cabinet/ledger","cabinet.js"],
        ["/cabinet/objects/00000000-0000-0000-0000-000000000001","objects.js"]);
    const cache="private, max-age=31536000, immutable";
    const seen=new Map();
    const prefix=path=>path.match(/^\/assets\/([a-f0-9]{64})\/([a-z0-9.-]+)$/);
    let revision=null,bytes=0;
    async function check(path){
        if(seen.has(path))return;
        const match=prefix(path);
        assert.ok(match,"Versioned asset: "+path);
        const [,hash,name]=match;
        revision??=hash;
        assert.equal(hash,revision,"All modules share a content revision");
        const response=await fetch(origin+path);
        assert.equal(response.status,200,path);
        assert.equal(response.headers.get("cache-control"),cache,path);
        assert.equal(response.headers.get("x-content-type-options"),"nosniff",path);
        assert.equal(response.headers.has("set-cookie"),false,path);
        const mime=response.headers.get("content-type");
        assert.equal(mime,name.endsWith(".js")?"text/javascript; charset=utf-8":
            name.endsWith(".css")?"text/css; charset=utf-8":"image/svg+xml",path);
        const body=await response.text();
        assert.ok(body.length>0,path);
        seen.set(path,body);bytes+=Buffer.byteLength(body);
        const legacy=await fetch(origin+"/"+name);
        assert.equal(legacy.status,200,name);
        assert.equal(legacy.headers.get("cache-control"),"no-store",name);
        assert.equal(await legacy.text()===body,true,"Legacy and immutable bytes differ: "+name);
        if(name.endsWith(".js")){
            for(const item of body.matchAll(/^\s*import\b[^\n]*?\bfrom\s*["']([^"']+)["']/gm)){
                assert.match(item[1],/^\.\/[a-z0-9-]+\.js$/,"Import stays within versioned graph");
                await check(new URL(item[1],origin+path).pathname);
            }
        }
    }
    for(const [page,entry] of pages){
        const res=await fetch(origin+page);
        assert.equal(res.status,200,page);
        assert.equal(res.headers.get("cache-control"),"no-store",page);
        const html=await res.text();
        const refs=[...html.matchAll(/(?:href|src)="(\/assets\/[a-f0-9]{64}\/[a-z0-9.-]+)"/g)].map(m=>m[1]);
        assert.equal(refs.length,3,page);
        assert.deepEqual(refs.map(path=>prefix(path)[2]).sort(),["favicon.svg","styles.css",entry].sort(),page);
        for(const ref of refs)await check(ref);
    }
    const names=[...seen.keys()].map(path=>prefix(path)[2]);
    assert.equal(names.length,cabinet?53:11,"Entire module graph, not just entry scripts");
    const wrong=(revision[0]==="a"?"b":"a")+revision.slice(1);
    const rejected=["/assets/"+wrong+"/styles.css","/assets/"+revision+"/objects.html",
        "/assets/"+revision+"/does-not-exist.js"];
    if(!cabinet)rejected.push("/assets/"+revision+"/objects.js");
    for(const path of rejected){
        const res=await fetch(origin+path);
        assert.equal(res.status,404,path);
        assert.equal(res.headers.get("cache-control"),"no-store",path);
    }
    for(const path of ["/health","/ready","/api/v1/version"]){
        const res=await fetch(origin+path);
        assert.equal(res.status,200,path);
        assert.equal(res.headers.get("cache-control"),"no-store",path);
    }
    if(cabinet){
        const res=await fetch(origin+"/api/v1/cabinet/accounts");
        assert.equal(res.status,401);
        assert.equal(res.headers.get("cache-control"),"no-store");
    }
    // Independent reconstruction from all served bytes in cabinet mode.
    if(cabinet){
        const order=["favicon.svg","styles.css","app.js","loan-tools.js","portfolio-editor.js","bond-workspace.js","bond-ui-common.js","bond-mortgage-ui.js","ofz-tools.js","calculator-ui.js","tools.js",
            "cabinet.js","cabinet-date.js","ledger-plans.js","journal-operations.js","calendar-activity.js","ledger-movement.js","movement-correction.js",
            "distributed-loan-calendar.js","distributed-loan-contributions.js","distributed-loan-contract.js","distributed-loan-controls.js","distributed-loan-payment.js","distributed-loan-review.js","distributed-loan-statement.js","distributed-loan-sharing.js","distributed-loans.js","object-assets.js",
            "object-bills.js","object-calendar.js","object-cards.js","object-workspace.js","object-property.js","object-cash.js","object-loan-chart.js",
            "object-movements.js","object-portfolio.js","object-savings-interest.js","object-savings.js",
            "object-settings.js","object-strategies.js","object-strategy-summary.js","objects.js","situations.js","situation-workspace.js","situation-scenarios.js","situation-graph.js","situation-scenario-editors.js","situation-funding.js","session-controls.js","object-daily.js","statement-import.js","statement-review.js"];
        const digest=createHash("sha256");
        for(const [i,name] of order.entries()){
            const mime=name.endsWith(".js")?"text/javascript; charset=utf-8":
                name.endsWith(".css")?"text/css; charset=utf-8":"image/svg+xml";
            for(const part of [name,mime,seen.get("/assets/"+revision+"/"+name)]){
                const data=Buffer.from(part),length=Buffer.alloc(8);
                length.writeBigUInt64BE(BigInt(data.length));digest.update(length);digest.update(data);
            }
            digest.update(Buffer.from([i>=11?1:0]));
        }
        assert.equal(digest.digest("hex"),revision,"Revision identifies actual delivered bytes");
    }
    console.log("Static cache "+(cabinet?"cabinet":"guest")+": "+seen.size+" immutable resources, "+bytes+" bytes, current graph and no-store API verified.");
}
