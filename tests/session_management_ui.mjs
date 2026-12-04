// Real Chromium and PostgreSQL; no token or password in screenshot artifacts.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const root=origin+"/api/v1/cabinet";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
    const b=await browser(width,900),login="session-ui-"+randomUUID().slice(0,12);
    const password="synthetic session UI password";
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const api=(path,body)=>run(async(path,body)=>{
        const res=await fetch("/api/v1/cabinet"+path,body===null?undefined:{
            method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        if(!res.ok)throw Error(path+" HTTP "+res.status);
        return res.json();
    },path,body??null);
    const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
    const waitVisible=id=>b.wait("Boolean(document.getElementById("+JSON.stringify(id)+")?.getClientRects().length)",id);
    const count=n=>b.wait("document.querySelectorAll('#session-list button').length==="+n,"Session count "+n);
    const other=async()=>{
        const res=await fetch(root+"/login",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},
            body:JSON.stringify({login,password})});
        assert.equal(res.status,200);return res.headers.get("set-cookie").split(";")[0];
    };
    const check=async(cookie,status)=>assert.equal((await fetch(root+"/accounts",{headers:{Cookie:cookie}})).status,status);
    const confirm=async value=>run(value=>{
        const form=document.querySelector("#session-revoke-form");form.elements.password.value=value;form.requestSubmit();
    },value);
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login,password});
        const second=await other(),third=await other();
        await b.navigate(origin+"/");
        await b.initScript(`(()=>{const original=window.fetch.bind(window);window.sessionCalls=[];
          window.fetch=(input,init)=>{const path=new URL(typeof input==="string"?input:input.url,location.origin).pathname;
            if(path.startsWith("/api/v1/cabinet/sessions"))window.sessionCalls.push(path);
            return original(input,init);};})()`);
        await b.navigate(origin+"/cabinet");
        await waitVisible("cabinet-view-objects");
        assert.deepEqual(await b.evaluate("window.sessionCalls"),[],"No session requests during initial render");
        await click('#cabinet-views [data-view="settings"]');
        await waitVisible("cabinet-view-settings");
        assert.deepEqual(await b.evaluate("window.sessionCalls"),[],"No eager list on settings");
        await click("#session-panel > summary");await count(3);
        assert.equal(await b.evaluate("document.querySelectorAll('#session-list [data-current=true]').length"),1);
        assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
        const before=await api("/export");
        await b.capture(join(folder,width+"-active-sessions.png"),"#session-panel");
        await click("#session-list [data-current=false]");
        await waitVisible("session-revoke-form");
        const dimensions=await b.evaluate("(()=>{const button=document.querySelector('#session-revoke-form button[type=submit]');const list=document.querySelector('#session-list');const actions=document.querySelector('#session-panel > .panel-heading');return {height:button.getBoundingClientRect().height,primary:button.classList.contains('primary'),gap:actions.getBoundingClientRect().top-list.getBoundingClientRect().bottom};})()");
        assert.ok(dimensions.height >= (width===375?44:40),"Confirmation uses a normal touch target");
        assert.ok(dimensions.primary,"Confirmation has the standard primary style");
        assert.ok(dimensions.gap>=8,"Session rows and list actions are separated");
        await confirm("wrong password");
        await b.wait("document.querySelector('#session-status').hasAttribute('data-error')","Wrong password stays in settings");
        await count(3);
        assert.ok(await b.evaluate("!document.querySelector('#session-revoke-form').hidden"));
        assert.equal(await b.evaluate("document.querySelector('#session-revoke-form input').value"),"");
        await b.capture(join(folder,width+"-session-password-error.png"),"#session-panel");
        await confirm(password);await count(2);
        // Revoke-others works irrespective of which other session was first.
        await click("#session-revoke-others");await confirm(password);await count(1);
        await check(second,401);await check(third,401);
        assert.deepEqual(await api("/export"),before);
        // Trusted browser activity (not programmatic clicks or background refresh)
        // requests renewal without blocking a normal navigation; repeated activity is throttled.
        await b.trustedClick('#cabinet-views [data-view="objects"]');
        await waitVisible("cabinet-view-objects");
        await b.wait("window.sessionCalls.includes('/api/v1/cabinet/sessions/renew')","Activity renewal");
        await b.trustedClick('#cabinet-views [data-view="settings"]');
        await waitVisible("cabinet-view-settings");
        assert.equal(await b.evaluate("window.sessionCalls.filter(x=>x.endsWith('/renew')).length"),1);
        await click("#session-panel > summary");await count(1);
        await click("#session-list [data-current=true]");await confirm(password);
        await waitVisible("object-access");
        assert.equal(await b.evaluate("document.querySelector('#session-list').children.length"),0);
        assert.equal(await b.evaluate("document.querySelector('#session-revoke-form input').value"),"");
        assert.equal(await b.evaluate("fetch('/api/v1/cabinet/sessions').then(r=>r.status)"),401);
        assert.deepEqual(b.errors,[]);
        console.log(width+"px session management: lazy list, password retry, revoke, activity renewal and logout passed.");
    }finally{await b.close();}
}
