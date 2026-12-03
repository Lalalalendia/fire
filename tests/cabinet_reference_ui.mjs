// A read-only help path must work for a new and a populated cabinet.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const api=(path,body)=>run(async(path,body)=>{
        const res=await fetch("/api/v1/cabinet"+path,body===null?undefined:{
            method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
        });
        if(!res.ok)throw Error(path+" HTTP "+res.status+" "+await res.text());
        return res.json();
    },path,body??null);
    const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
    const visible=id=>"!document.getElementById("+JSON.stringify(id)+").hidden";
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login:"reference-"+randomUUID().slice(0,12),password:"cabinet reference fixture password"});
        // Force a new document after direct API mutation; a hash-only navigation cannot reload state.
        await b.navigate(origin+"/");
        await b.navigate(origin+"/cabinet#settings",visible("object-workspace")+" && "+visible("cabinet-view-settings"));
        const before=await api("/export");
        assert.ok(await b.evaluate("!document.getElementById('reference-glossary').open && !document.getElementById('reference-workflow').open"));
        await click("#reference-glossary > summary");
        await click("#reference-workflow > summary");
        const reference=await b.evaluate("document.getElementById('cabinet-reference').textContent");
        for(const term of ["Факт","Начальный остаток","Чистый капитал","Основной долг","Капитализация","Резерв","Дефицит","Котировка"])
            assert.ok(reference.includes(term),"Missing "+term);
        assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
        await b.capture(join(folder,width+"-cabinet-reference.png"),"#cabinet-reference");
        for(const view of ["objects","summary","calendar","scenarios"]){
            await click('#reference-workflow a[href="#'+view+'"]');
            await b.wait(visible("cabinet-view-"+view),"Open "+view+" from help");
            await click('#cabinet-views [data-view="settings"]');
            await b.wait(visible("cabinet-view-settings"),"Return to help");
        }
        assert.deepEqual(await api("/export"),before);
        await api("/objects",{id:randomUUID(),kind:"cash",label:"Тестовый счёт"});
        const populated=await api("/export");
        // Force a new document after direct API mutation; a hash-only navigation cannot reload state.
        await b.navigate(origin+"/");
        await b.navigate(origin+"/cabinet#objects",visible("object-workspace")+" && "+visible("cabinet-help"));
        await click("#cabinet-help > summary");
        await click("[data-help-link]");
        await b.wait(visible("cabinet-view-settings"),"Reference link opens settings");
        await click("#reference-glossary > summary");
        assert.deepEqual(await api("/export"),populated);
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}
console.log("Cabinet reference: empty/populated, actual routes, disclosure, no mutations, 375/1440 passed.");
