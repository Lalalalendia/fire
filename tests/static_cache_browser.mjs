// Real Chromium with a fresh profile, then a second document in the same profile.
// The measurements are observations, not flaky timing thresholds.
import assert from "node:assert/strict";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const ready="document.querySelector('#object-access')?.hidden===false";
for(const width of [375,1440]){
    const b=await browser(width,900);
    try{
        await b.initScript("performance.setResourceTimingBufferSize(512);");
        const measure=()=>b.evaluate(`(()=>{
            const assets=performance.getEntriesByType("resource")
                .filter(row=>new URL(row.name).pathname.startsWith("/assets/")&&/\\.(?:js|css)$/.test(row.name))
                .map(row=>({url:row.name,transfer:row.transferSize,body:row.decodedBodySize}));
            const navigation=performance.getEntriesByType("navigation")[0];
            const session=performance.getEntriesByType("resource").find(row=>new URL(row.name).pathname==="/api/v1/cabinet/people");
            return {assets,document:Math.round(navigation.transferSize),ready:Math.round(performance.now()),
                timeOrigin:performance.timeOrigin,session:session?.transferSize??null};
        })()`);
        await b.navigate(origin+"/cabinet",ready);
        const cold=await measure();
        assert.ok(cold.assets.length>=16,"The entry and imported modules were loaded");
        assert.ok(cold.assets.some(row=>row.url.endsWith("/styles.css")));
        assert.ok(cold.assets.some(row=>row.url.endsWith("/objects.js")));
        assert.ok(cold.assets.every(row=>row.body>0&&row.transfer>0),"Fresh profile transferred each asset");
        assert.ok(cold.document>0&&cold.session>0,"HTML and auth API were loaded from network");

        await b.navigate(origin+"/tools");
        await b.navigate(origin+"/cabinet",ready);
        const warm=await measure();
        assert.notEqual(warm.timeOrigin,cold.timeOrigin,"Fresh document, not BFCache");
        const byUrl=new Map(warm.assets.map(row=>[row.url,row]));
        for(const row of cold.assets){
            const cached=byUrl.get(row.url);
            assert.ok(cached,"Same versioned resource on revisit: "+row.url);
            assert.equal(cached.body,row.body,"Unchanged cached bytes");
            assert.equal(cached.transfer,0,"No transferred bytes on revisit: "+row.url);
        }
        assert.ok(warm.document>0&&warm.session>0,"HTML and auth API still use the network");
        assert.deepEqual(b.errors,[]);
        const sum=rows=>rows.reduce((total,row)=>total+row.transfer,0);
        console.log(width+"px cabinet cache: "+cold.assets.length+" JS/CSS resources; cold "+sum(cold.assets)+
            " transfer bytes -> warm "+sum(warm.assets)+"; observed ready "+cold.ready+"ms -> "+warm.ready+
            "ms; HTML/auth remain no-store.");
    }finally{await b.close();}
}
