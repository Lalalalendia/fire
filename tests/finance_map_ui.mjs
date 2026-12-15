// A real authenticated map: PostgreSQL fixtures, actual browser controls and no map writes.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const date=delta=>new Date(Date.now()+delta*86400000).toISOString().slice(0,10);
const today=date(0),start=date(-5),money=amount=>({amount:String(amount),currency:"RUB"});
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
    const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
    const click=selector=>run(selector=>{
        const el=document.querySelector(selector);
        if(!el||!el.getClientRects().length||el.disabled)throw Error("Unavailable: "+selector);
        el.click();
    },selector);
    const wait=(selector,message)=>b.wait(visible(selector),message);
    const fixture=async(kind,label,value)=>{
        const id=randomUUID();await api("/objects",{id,kind,label});
        if(value!==undefined)await api("/objects/"+id+"/valuations",{valued_on:today,value:money(value)});
        return id;
    };
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login:"map-"+randomUUID().slice(0,12),password:"synthetic map password"});
        const me=(await api("/people"))[0].id;
        const debtor=(await api("/people",{label:"Иван"})).id,unrelated=(await api("/people",{label:"Анна"})).id;
        const shared=(await api("/people",{label:"Павел"})).id;
        const apartment=await fixture("property","Моя квартира",7000000);
        const bank=await fixture("mortgage","Ипотека",920);
        const unknown=await fixture("property","Неоценённое имущество");
        const loan=randomUUID();
        await api("/distributed-loans",{id:loan,bank_object_id:bank,label:"Общий кредит",
            terms:{owner:{owner_id:me,loan:{principal:money(1000),shares:[{participant_id:debtor,principal:money(800)},{participant_id:shared,principal:money(200)}],
                annual_percent:"0",rate_changes:[],balance_on:start,as_of:today,day_count:"actual_365_fixed",
                payments:[{date:start,bank_principal:money(80),bank_interest:money(0),
                    allocations:[{participant_id:debtor,principal:money(80),interest:money(0)}]}]},
                advances:[{bank_payment_index:0,participant_id:debtor,principal:money(80),interest:money(0)}],reimbursements:[]},
                movements:[]}});
        const before=await api("/export");
        const plain=(await api("/distributed-loans")).loans;
        assert.equal(plain[0].map_bank_participants,undefined);
        const list=(await api("/distributed-loans?include_relations=true")).loans;
        assert.equal(Number(list[0].map_bank_participants.find(p=>p.participant_id===debtor).principal.amount),720);
        assert.equal(Number(list[0].map_owner_claims.find(p=>p.participant_id===debtor).principal.amount),80);
        await b.navigate(origin+"/");
        await b.navigate(origin+"/cabinet#map",visible("#cabinet-view-map"));
        await wait(".map-center .map-person","Map displayed");
        const edge='[data-map-edge="'+loan+":"+debtor+'"]';
        assert.equal(await b.evaluate("document.querySelector('.map-center .map-person').getAttribute('aria-expanded')"),"false");
        assert.ok(await run(edge=>document.querySelector(edge).textContent.includes("80,00 ₽"),edge));
        assert.equal(await b.evaluate("document.querySelector("+JSON.stringify(edge)+").dataset.mapDirection"),"in");
        assert.equal(await run(id=>document.querySelectorAll('[data-map-person="'+id+'"]').length>0,unrelated),true);
        assert.equal(await b.evaluate("document.querySelectorAll('[data-map-edge]').length"),2,"No fabricated relationship");
        assert.equal(await run(id=>document.querySelector('[data-map-edge="'+id+'"]').dataset.mapDirection,loan+":"+shared),"shared");
        assert.equal(await run(id=>document.querySelector('[data-map-edge="'+id+'"]')===null,loan+":"+unrelated),true);
        await click(".map-center .map-person");
        await wait('[data-map-object="'+apartment+'"]',"Assets opened");
        assert.equal(await run(id=>document.querySelector('[data-map-object="'+id+'"]').dataset.category,bank),"debt");
        assert.ok(await run(id=>document.querySelector('[data-map-object="'+id+'"]').textContent.includes("Не указано"),unknown));
        await click('[data-map-object="'+apartment+'"]');
        assert.ok(await b.evaluate("document.querySelector('#finance-map-inspector').textContent.includes('Моя квартира')"));
        assert.equal(await b.evaluate("document.querySelector('#finance-map-inspector a').getAttribute('href')"),"/cabinet/objects/"+apartment);
        await click(edge);
        assert.ok(await b.evaluate("document.querySelector('#finance-map-inspector').textContent.includes('80,00 ₽')"));
        assert.ok(await b.evaluate("document.querySelector('#finance-map-inspector').textContent.includes('720,00 ₽')"));
        await b.capture(join(folder,width+"-finance-world.png"),"#cabinet-view-map");
        assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
        await click('[data-map-person="'+debtor+'"]');
        await b.wait("document.querySelector('#finance-map-person').value==="+JSON.stringify(debtor)+" && document.querySelector("+JSON.stringify(edge)+")?.dataset.mapDirection==='out'","Debt direction reversed");
        assert.equal(await b.evaluate("document.querySelector('.map-center .map-person').getAttribute('aria-expanded')"),"true");
        await click(edge);
        await click("#finance-map-inspector a");
        await wait("#dist-balances","Exact linked loan opened");
        assert.ok(await b.evaluate("document.querySelector('#cabinet-view-distributed').textContent.includes('Общий кредит')"));
        assert.deepEqual(await api("/export"),before);
        await b.navigate(origin+"/cabinet#map",visible("#cabinet-view-map"));
        await click(".map-center .map-person");
        await click(".map-center button:not(.map-person)");
        await wait("#object-create","Existing create dialog");
        await click("#cancel-create");
        assert.deepEqual(await api("/export"),before);
        await click("#object-logout");
        await wait("#object-access","Logged out");
        assert.equal(await b.evaluate("document.querySelector('#cabinet-view-map').children.length"),0);
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}
console.log("Finance world: person selection, assets, liabilities, exact debt direction, read-only navigation, logout and both widths passed.");
