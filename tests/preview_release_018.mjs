// Public, stateless comparison, using exactly the built-in demo values.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
import {verifyStaticCache} from "./static_cache.mjs";
const origin="https://fire-preview.onrender.com";
const version=await (await fetch(origin+"/api/v1/version",{signal:AbortSignal.timeout(30000)})).json();
assert.equal(version.version,"0.1.8");
assert.match(process.env.EXPECTED_SHA??"",/^[a-f0-9]{40}$/);
assert.equal(version.commit,process.env.EXPECTED_SHA);
for(const [path,status] of [["/health",200],["/ready",200],["/api/v1/cabinet/people",401],
    ["/api/v1/cabinet/sessions",401],["/api/v1/cabinet/summary?date=2026-12-04",401]]){
    const res=await fetch(origin+path,{signal:AbortSignal.timeout(30000)});
    assert.equal(res.status,status,path);assert.equal(res.headers.get("cache-control"),"no-store",path);
}
await verifyStaticCache(origin,true);
for(const [path,body] of [
    ["/api/v1/cabinet/import",null],
    ["/api/v1/cabinet/import/batches",undefined],
    ["/api/v1/cabinet/import/batches/00000000-0000-0000-0000-000000000001",undefined],
    ["/api/v1/cabinet/import/batches/00000000-0000-0000-0000-000000000001/reverse",{confirm:true}],
    ["/api/v1/cabinet/import/columns",{csv:"ID;Date;Description;Amount",delimiter:"semicolon"}],
    ["/api/v1/cabinet/import/reconcile",{account_id:"00000000-0000-0000-0000-000000000001",from:"2026-12-01",through:"2026-12-01",bank_opening:"0.00",bank_closing:"0.00"}]
]){
    // Supply syntactically valid import input to test authentication, not JSON validation.
    const requestBody=body===null?{source:"anonymous smoke",currency:"RUB",csv:"id;date;label;from;to;amount",commit:false}:body;
    const init=body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json","Origin":origin},body:JSON.stringify(requestBody)};
    const res=await fetch(origin+path,{...init,signal:AbortSignal.timeout(30000)});
    assert.equal(res.status,401,path);assert.equal(res.headers.get("cache-control"),"no-store",path);
}
console.log("Import routes: anonymous 401, no-store");
const money=amount=>({amount,currency:"RUB"});
const input={start:"2026-12-01",horizon:"2027-03-31",opening:money("100000"),reserve:money("20000"),allocation:money("70000"),
    loan:{principal:money("360000"),annual_percent:"15",first_payment:"2026-12-31",months:36,kind:"annuity"},
    deposit_annual_percent:"12",deposit_maturity:"2026-12-31",deposit_payment:"at_maturity",deposit_day_count:"actual_365_fixed",
    cash_events:[{date:"2026-12-11",direction:"out",amount:money("60000"),label:"Обязательный платёж"},
        {date:"2027-01-15",direction:"in",amount:money("80000"),label:"Поступление"}]};
const directory=await mkdtemp(join(tmpdir(),"fire-preview-compare-"));
const errors=[];
const digests=[];
try{
    for(const encoding of ["identity","compressed"]){
        for(let trial=0;trial<3;trial++){
            const output=join(directory,"body"),headers=join(directory,"headers");
            try{
                const {stdout}=await promisify(execFile)("curl",["--silent","--show-error","--max-time","60",
                    ...(encoding==="compressed"?["--compressed"]:["-H","Accept-Encoding: identity"]),
                    "-D",headers,"-o",output,"-w","%{http_code}",
                    "-H","Content-Type: application/json","--data-binary",JSON.stringify(input),origin+"/api/v1/compare"]);
                const header=await readFile(headers,"utf8");
                const body=await readFile(output);
                const metadata={encoding,trial,status:Number(stdout),bytes:body.length,
                    headers:header.split(/\r?\n/).filter(line=>/^(content-(type|encoding|length)|transfer-encoding|cache-control|vary|server):/i.test(line))};
                console.log("COMPARE HTTP "+JSON.stringify(metadata));
                assert.equal(Number(stdout),200);
                const result=JSON.parse(body.toString("utf8"));
                assert.deepEqual(result.variants.map(row=>row.strategy).sort(),["baseline","deposit","reduce_payment","reduce_term"].sort());
                const digest=createHash("sha256").update(body).digest("hex");
                digests.push(digest);
                console.log("COMPARE JSON "+JSON.stringify({encoding,trial,variants:result.variants.length,digest}));
            }catch(error){errors.push({encoding,trial,error:error.message});}
        }
    }
    const b=await browser(1440,900);
    try{
        await b.navigate(origin+"/","Boolean(document.querySelector('#status'))");
        await b.wait("!document.querySelector('#result-body').hidden || document.querySelector('#status').hasAttribute('data-error')","Automatic demo calculation",30000);
        const ui=await b.evaluate("({cards:document.querySelector('#strategy-cards').children.length,hidden:document.querySelector('#result-body').hidden,status:document.querySelector('#status').textContent,failed:document.querySelector('#status').hasAttribute('data-error')})");
        console.log("COMPARE BROWSER "+JSON.stringify(ui));
        assert.equal(ui.failed,false,ui.status);
        assert.equal(ui.hidden,false);
        assert.equal(ui.cards,4);
        assert.deepEqual(b.errors,[]);
    }catch(error){errors.push({browser:error.message});}
    finally{await b.close();}
    console.log("COMPARE ERRORS "+JSON.stringify(errors));
    assert.deepEqual(errors,[]);
    assert.equal(new Set(digests).size,1,"All public demo responses have identical contents");
    console.log("COMPARE VALID RESPONSES "+digests.length);
    for(const width of [375,1440]){
        const b=await browser(width,900);
        try{
            await b.initScript(`(()=>{
                const original=window.fetch.bind(window);
                window.__smokeCompare=0;
                window.fetch=async(input,init)=>{
                    const path=new URL(typeof input==="string"?input:input.url,location.origin).pathname;
                    if(path==="/api/v1/compare"&&init?.method==="POST"){
                        window.__smokeCompare++;
                        if(window.__smokeCompare===1)return new Response('{"variants":[',{
                            status:200,headers:{"Content-Type":"application/json"}});
                    }
                    return original(input,init);
                };
            })()`);
            await b.navigate(origin+"/","!document.querySelector('#result-body').hidden && document.querySelector('#strategy-cards').children.length===4");
            assert.equal(await b.evaluate("window.__smokeCompare"),2);
            assert.equal(await b.evaluate("document.querySelector('#status').hasAttribute('data-error')"),false);
            assert.deepEqual(b.errors,[]);
            await b.navigate(origin+"/cabinet#today","!document.querySelector('#object-access').hidden");
            assert.equal(await b.evaluate("document.querySelector('#object-workspace').hidden"),true);
            assert.equal(await b.evaluate("document.querySelector('#cabinet-view-today').children.length"),0);
            console.log(width+"px live preview: truncated demo recovered; private daily view hidden for guest.");
        }finally{await b.close();}
    }
    const final=await (await fetch(origin+"/api/v1/version",{signal:AbortSignal.timeout(30000)})).json();
    assert.equal(final.commit,process.env.EXPECTED_SHA);
    console.log("LIVE FIRE 0.1.8 verified "+final.commit);
}finally{await rm(directory,{recursive:true,force:true});}
