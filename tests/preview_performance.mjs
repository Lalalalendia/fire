// Read-only measurement on the deployed preview. No account or financial data is created.
import assert from "node:assert/strict";
import {writeFile,mkdir} from "node:fs/promises";
import {browser} from "./browser_driver.mjs";
import {verifyStaticCache} from "./static_cache.mjs";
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
// Test the deployed HTTP policy and complete module graph after timing samples.
await verifyStaticCache(origin,true);
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const baseline={
    source:"https://github.com/Lalalalendia/fire/actions/runs/47233747044",
    version:"0.1.5",commit:"b1528212142634123ef8be2f370463dcaa244823",
    medians:{"375":{cold_ms:1260,warm_ms:817,asset_transfer:79302},
        "1440":{cold_ms:1140,warm_ms:813,asset_transfer:79302}}
};
result.baseline=baseline;
result.comparison=[375,1440].map(width=>{
    const rows=result.samples.filter(row=>row.width===width);
    assert.equal(rows.length,3);
    const before=baseline.medians[String(width)];
    const after={cold_ms:median(rows.map(row=>row.cold.ready_ms)),warm_ms:median(rows.map(row=>row.warm.ready_ms)),
        cold_asset_transfer:median(rows.map(row=>row.cold.asset_transfer)),warm_asset_transfer:median(rows.map(row=>row.warm.asset_transfer))};
    return {width,before,after,cold_change_percent:Math.round((after.cold_ms/before.cold_ms-1)*100),
        warm_change_percent:Math.round((after.warm_ms/before.warm_ms-1)*100)};
});
for(const row of result.comparison)console.log("PREVIEW COMPARISON "+JSON.stringify(row));
const finalVersion=await (await request("/api/v1/version",200)).json();
assert.equal(finalVersion.commit,expectedSha,"Deployment unchanged throughout the measurement");
await mkdir("artifacts/preview-performance",{recursive:true});
await writeFile("artifacts/preview-performance/result.json",JSON.stringify(result,null,2));
