// Read-only measurement on the deployed preview. No account or financial data is created.
import assert from "node:assert/strict";
import {writeFile,mkdir} from "node:fs/promises";
import {browser} from "./browser_driver.mjs";
const origin="https://fire-preview.onrender.com";
const expectedVersion=process.env.EXPECTED_VERSION;
const expectedSha=process.env.EXPECTED_SHA;
async function request(path,status){
    const res=await fetch(origin+path,{signal:AbortSignal.timeout(90000)});
    assert.equal(res.status,status,path);
    assert.equal(res.headers.get("cache-control"),"no-store",path);
    return res;
}
const version=await (await request("/api/v1/version",200)).json();
assert.equal(version.version,expectedVersion);
assert.equal(version.commit,expectedSha);
await request("/health",200);await request("/ready",200);await request("/api/v1/cabinet/people",401);
const result={version,route:"/cabinet",scope:"unauthenticated shell; external warm service; no financial writes",samples:[]};
for(const width of [375,1440]){
    for(let trial=0;trial<3;trial++){
        const b=await browser(width,900);
        try{
            await b.initScript("performance.setResourceTimingBufferSize(512);");
            const ready="document.querySelector('#object-access')?.hidden===false";
            const measure=()=>b.evaluate("("+
                function(){
                    const entries=performance.getEntriesByType("resource");
                    const assets=entries.filter(row=>/\.(js|css)$/.test(new URL(row.name).pathname));
                    const navigation=performance.getEntriesByType("navigation")[0];
                    const session=entries.find(row=>new URL(row.name).pathname==="/api/v1/cabinet/people");
                    return {ready_ms:Math.round(performance.now()),navigation_ttfb_ms:Math.round(navigation.responseStart),document_transfer:navigation.transferSize,
                        assets:assets.length,asset_transfer:assets.reduce((n,r)=>n+r.transferSize,0),auth_ms:session?Math.round(session.duration):null,auth_transfer:session?.transferSize??null,time_origin:performance.timeOrigin};
                }.toString()+")()");
            await b.navigate(origin+"/cabinet",ready);
            const cold=await measure();
            await b.navigate(origin+"/tools");
            await b.navigate(origin+"/cabinet",ready);
            const warm=await measure();
            assert.notEqual(cold.time_origin,warm.time_origin);
            assert.ok(cold.assets>=16&&warm.assets>=16);
            assert.ok(cold.document_transfer>0&&warm.document_transfer>0&&cold.auth_transfer>0&&warm.auth_transfer>0);
            if(expectedVersion==="0.1.6")assert.equal(warm.asset_transfer,0,"Repeated JS/CSS must come from browser cache");
            assert.deepEqual(b.errors,[]);
            result.samples.push({width,trial,cold,warm});
            console.log(JSON.stringify({version:version.version,width,trial,cold,warm}));
        }finally{await b.close();}
    }
}
await mkdir("artifacts/preview-performance",{recursive:true});
await writeFile("artifacts/preview-performance/result.json",JSON.stringify(result,null,2));
