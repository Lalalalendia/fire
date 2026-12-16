// A fresh synthetic user must reach a useful balance using only visible UI controls.
// API calls below are read-only assertions: registration, object creation and postings
// all happen through the same forms and navigation as for a real user.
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
    const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
    const click=selector=>run(selector=>{
        const target=document.querySelector(selector);
        if(!target||!target.getClientRects().length||target.disabled)throw Error("Unavailable control: "+selector);
        target.click();
    },selector);
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        if(!form?.getClientRects().length)throw Error("Unavailable form: "+selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements[name];
            if(!field||field.disabled||!field.getClientRects().length)throw Error("Unavailable field: "+name);
            field.value=value;
            field.dispatchEvent(new Event("input",{bubbles:true}));
            field.dispatchEvent(new Event("change",{bubbles:true}));
            if(field.value!==value)throw Error("Field rejected value: "+name);
        }
        if(!form.checkValidity())throw Error("Invalid form: "+selector);
        const button=form.querySelector('button[type="submit"]');
        if(!button||button.disabled||!button.getClientRects().length)throw Error("Unavailable submit: "+selector);
        button.click();
    },selector,values);
    const get=path=>run(async path=>{
        const response=await fetch("/api/v1/cabinet"+path);
        if(!response.ok)throw Error(path+" HTTP "+response.status);
        return response.json();
    },path);
    const status=message=>b.wait("document.querySelector('#objects-status').textContent.includes("+JSON.stringify(message)+")",message);
    const login="first-"+randomUUID().slice(0,12),password="synthetic first cabinet password";
    const day=new Date().toISOString().slice(0,10);
    const initial="25\u00a0000,01 ₽",final="50\u00a0000,00 ₽";
    let stage="start";
    async function snapshot(name,selector=null){
        stage=name;
        assert.ok(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),"Horizontal overflow: "+name);
        assert.deepEqual(b.errors,[],"Browser exceptions: "+name);
        assert.deepEqual(await run(()=>[...document.querySelectorAll("[data-error]")].filter(e=>e.getClientRects().length&&e.textContent.trim()).map(e=>e.textContent)),[]);
        await b.capture(join(folder,width+"-first-"+name+".png"),selector);
    }
    async function overview(expectedCount){
        await click("#object-back");
        await b.wait("location.pathname==='/cabinet' && "+visible("#object-workspace")+" && document.querySelectorAll('#object-list > a').length==="+expectedCount,"Return to overview");
    }
    async function create(kind,label,ready){
        await click("#new-object");
        await b.wait(visible("#object-create"),"Object chooser");
        await click('#object-kinds input[value="'+kind+'"]');
        await submit("#create-object-form",{label});
        await b.wait("location.pathname.startsWith('/cabinet/objects/') && "+visible("#object-workspace")+" && document.querySelector('#page-title').textContent==="+JSON.stringify(label)+" && "+visible(ready),"Created "+label);
        return b.evaluate("location.pathname.split('/').at(-1)");
    }
    async function view(name){
        await click('#cabinet-views [data-view="'+name+'"]');
        await b.wait(visible("#cabinet-view-"+name),"Open "+name);
    }
    try{
        await b.navigate(origin+"/cabinet",visible("#object-access"));
        await submit("#object-access",{mode:"register",login,password});
        await b.wait(visible("#object-workspace")+" && "+visible("#object-recovery-result"),"Register");
        assert.ok(await b.evaluate("document.querySelector('#object-recovery-code').value.length>0"));
        await click("#object-hide-code");
        assert.equal(await b.evaluate("document.querySelector('#object-recovery-code').value"),"");
        assert.equal(await b.evaluate("document.querySelector('#object-list').children.length"),0);
        assert.equal((await get("/export")).operations.length,0);
        await snapshot("01-empty");
        const empty=await get("/export");
        for(const [kind,label] of [["cash","Деньги и счета"],["loan","Кредит"],["mortgage","Ипотека"]]){
            await click('[data-create-kind="'+kind+'"]');
            await b.wait(visible("#object-create"),"Direct creation: "+kind);
            assert.deepEqual(await run(()=>{const f=document.querySelector("#create-object-form").elements;
                return [f.kind.value,f.label.value];}),[kind,label]);
            await click("#cancel-create");
            assert.deepEqual(await get("/export"),empty,"Opening or cancelling a shortcut must not write");
        }
        const cashObject=await create("cash","Мой банковский счёт","#cash-account-create");
        await snapshot("02-account-form","#cash-account-create");
        await submit("#cash-account-create",{currency:"RUB",opening_amount:"25 000,01",opening_date:day});
        await status("Счёт подключён");
        await b.wait(visible("#cash-account-linked"),"Opening balance shown");
        assert.equal(await b.evaluate("document.querySelector('#cash-account-balance').textContent"),initial);
        const opened=await get("/objects/"+cashObject+"/cash");
        const account=opened.account.id;
        assert.equal(opened.account.balance,"25000.01");
        assert.equal(opened.history.length,1);
        assert.equal(opened.history[0].label,"Начальный остаток");
        assert.equal((await get("/export")).operations.length,1);
        await snapshot("03-account-ready","#cash-account");

        await overview(1);
        const income=await create("income","Мои доходы","#object-movements");
        await overview(2);
        const expense=await create("expense","Мои расходы","#object-movements");
        await overview(3);
        async function post(object,direction,amount,label){
            await view("today");
            await click('[data-daily-add="'+direction+'"]');
            await b.wait(visible("#cabinet-view-calendar")+" && "+visible("#calendar-actual-editor"),"Quick transaction opens shared editor");
            const defaults=await run(()=>{const f=document.querySelector("#calendar-actual-editor").elements;
                return {object:f.object_id.value,direction:f.direction.value,date:f.date.value};});
            assert.deepEqual(defaults,{object,direction,date:day});
            await snapshot("04-quick-"+direction,"#calendar-actual-editor");
            await submit("#calendar-actual-editor",{account_id:account,amount,label});
            await status("Операция записана.");
            await b.wait("document.querySelector('#calendar-actual-rows').textContent.includes("+JSON.stringify(label)+") && !document.querySelector('#calendar-actual-editor').getClientRects().length","Recorded "+label);
        }
        // A fresh user uses both quick actions; the saved balance returns in Today.
        await post(income,"in","30 000,49","Первое поступление");
        assert.equal((await get("/accounts")).find(a=>a.id===account).balance,"55000.50");
        await view("today");
        assert.equal(await b.evaluate("document.querySelector('[data-daily-section=capital] [data-daily-metric=cash] strong').textContent"),"55\u00a0000,50 ₽");
        await post(expense,"out","5 000,50","Первая покупка");
        assert.equal((await get("/accounts")).find(a=>a.id===account).balance,"50000.00");
        assert.equal((await get("/export")).operations.length,3);
        const movements=await run(()=>[...document.querySelectorAll("#calendar-actual-rows tr")].map(r=>r.textContent));
        assert.ok(movements.some(t=>t.includes("Первое поступление")&&t.includes("30\u00a0000,49 ₽")));
        assert.ok(movements.some(t=>t.includes("Первая покупка")&&t.includes("-5\u00a0000,50 ₽")));
        await snapshot("04-calendar","#calendar-actual");
        await view("today");
        assert.equal(await b.evaluate("document.querySelector('[data-daily-section=capital] [data-daily-metric=cash] strong').textContent"),final);
        await view("summary");
        const capital=await run(()=>[...document.querySelectorAll("#object-capital-totals .capital-value")].map(e=>e.textContent));
        assert.deepEqual(capital,[final]);
        const totals=(await get("/summary?date="+day)).totals;
        assert.equal(totals.find(t=>t.currency==="RUB").cash,"50000.00");
        assert.equal(totals.find(t=>t.currency==="RUB").net,"50000.00");
        await snapshot("05-summary","#object-capital-totals");

        await click("#object-logout");
        await b.wait(visible("#object-access")+" && !document.querySelector('#object-list').children.length && !document.querySelector('#object-capital-totals').children.length","Logout clears private data");
        assert.equal(await run(async()=> (await fetch("/api/v1/cabinet/accounts")).status),401);
        await submit("#object-access",{mode:"login",login,password});
        await b.wait(visible("#object-workspace"),"Log in again");
        await view("objects");
        assert.equal(await b.evaluate("document.querySelector('#object-list').children.length"),3);
        await click('#object-list a[href="/cabinet/objects/'+cashObject+'"]');
        await b.wait(visible("#cash-account-linked"),"Reopen original account");
        assert.equal(await b.evaluate("document.querySelector('#cash-account-balance').textContent"),final);
        assert.equal((await get("/export")).operations.length,3);
        await snapshot("06-returning-user","#cash-account");
        await overview(3);
        const draft=await create("loan","Ошибочный кредит","#remove-object");
        await click("#remove-object");
        await b.wait(visible("#remove-object-dialog"),"Deletion confirmation");
        await snapshot("07-delete-confirmation","#remove-object-dialog");
        await click("#cancel-remove-object");
        await b.wait("!document.querySelector('#remove-object-dialog')","Cancel deletion");
        assert.equal((await get("/objects/"+draft)).id,draft);
        await click("#remove-object");
        await b.wait(visible("#remove-object-dialog"),"Reopen confirmation");
        await click("#confirm-remove-object");
        await b.wait("location.pathname==='/cabinet' && "+visible("#object-workspace")+" && document.querySelectorAll('#object-list > a').length===3","Deleted object disappears");
        assert.equal(await run(async id=>(await fetch("/api/v1/cabinet/objects/"+id)).status,draft),404);
        assert.equal((await get("/export")).operations.length,3);

        console.log(width+"px first user: registration, cash, income, expense, summary, logout, login passed.");
    }catch(error){
        // Never capture the registration recovery code or password.
        const privateForm=await run(()=>Boolean(document.querySelector("#object-recovery-result")?.getClientRects().length||document.querySelector("#object-access")?.getClientRects().length)).catch(()=>true);
        if(!privateForm)await b.capture(join(folder,width+"-first-failure-"+stage+".png")).catch(()=>{});
        throw error;
    }finally{await b.close();}
}
console.log("First user journey passed on both viewports without direct API writes.");

// Controlled network gates prove that the cabinet never waits for unused tabs.
await import("./cabinet_navigation_ui.mjs");

// Verify actual browser transfers, not merely the HTTP cache headers.
await import("./static_cache_browser.mjs");

// Read-only daily overview: canonical data, account risks and partial failures.
await import("./daily_overview_ui.mjs");

// Confirm an ambiguous committed operation by retrying the same identifier.
await import("./quick_operation_recovery_ui.mjs");
