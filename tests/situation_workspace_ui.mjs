// Real end-to-end situation-first flow, with no synthetic replacement API.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const date="2026-01-01",money=amount=>({amount:String(amount),currency:"RUB"});
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
    const idle="document.querySelector('#cabinet-view-situations')?.getAttribute('aria-busy')!=='true'";
    const wait=(expression,description)=>b.wait(expression+" && "+idle,description);
    const api=(path,body=null,status=200)=>run(async(path,body,status)=>{
        const res=await fetch("/api/v1/cabinet"+path,body===null?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        const raw=await res.text();
        if(res.status!==status)throw Error(path+" HTTP "+res.status+" expected "+status+" "+raw.slice(0,2000));
        try{return JSON.parse(raw);}catch(error){throw Error(path+" returned invalid JSON: "+raw.slice(0,1000),{cause:error});}
    },path,body,status);
    const click=(selector,text=null)=>run((selector,text)=>{
        const target=[...document.querySelectorAll(selector)].find(e=>text===null||e.textContent===text);
        if(!target?.getClientRects().length||target.disabled)throw Error("Unavailable: "+selector+" "+text);
        target.click();
    },selector,text);
    const tile=async key=>{
        await wait(visible("#situation-tiles"),"Workspace ready");
        const selector='[data-situation-tile="'+key+'"]';
        if(await run(selector=>document.querySelector(selector).getAttribute("aria-expanded")!=="true",selector))await click(selector);
        await wait(visible("#situation-section-"+key),"Open "+key);
        assert.equal(await b.evaluate("document.querySelectorAll('#situation-tiles [aria-expanded=true]').length"),1);
        assert.ok(await run(()=>[...document.querySelectorAll("[data-section]")].filter(e=>e.id.startsWith("situation-section-")&&!e.hidden).length===1));
    };
    const fill=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        if(!form?.getClientRects().length)throw Error("Hidden form: "+selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements.namedItem(name);
            if(!field||field.disabled||!field.getClientRects().length)throw Error("Unavailable: "+name);
            field.value=value;field.dispatchEvent(new Event("input",{bubbles:true}));field.dispatchEvent(new Event("change",{bubbles:true}));
        }
    },selector,values);
    const submit=async(selector,values={})=>{
        await fill(selector,values);
        await run(selector=>{const form=document.querySelector(selector);if(!form.checkValidity())throw Error("Invalid form: "+selector);
            const save=form.querySelector('button[type="submit"]');if(save.disabled)throw Error("Disabled submit: "+selector);save.click();},selector);
    };
    const saved=message=>wait("document.querySelector('#objects-status').textContent.includes("+JSON.stringify(message)+")",message);
    const capture=async (name,selector=null)=>{
        assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),name+" overflow");
        assert.deepEqual(b.errors,[]);
        await b.capture(join(folder,width+"-situation-workspace-"+name+".png"),selector);
    };
    try{
        await b.navigate(origin+"/cabinet#situations",visible("#object-access"));
        const login="sit-space-"+randomUUID().slice(0,12),password="situation workspace fixture password";
        await api("/register",{login,password},201);
        const me=(await api("/people")).find(row=>row.is_self).id;
        await b.navigate(origin+"/cabinet?workspace-test=1#situations",visible("#situation-edit"));
        await submit("#situation-edit",{label:"Квартиры через залог",description:"",starts_on:date});
        await wait(visible("#situation-tiles"),"Created empty situation");
        const id=(await api("/situations")).situations[0].id,path="/situations/"+id;
        assert.equal((await api(path)).members.length,0);
        const initial=await api("/export");
        await capture("overview");
        await tile("people");
        await submit("#situation-new-person",{label:"Участник А",valid_from:date});await saved("Участник добавлен");
        await submit("#situation-new-person",{label:"Участник Б",valid_from:date});await saved("Участник добавлен");
        const people=await api("/people"),a=people.find(row=>row.label==="Участник А").id,bb=people.find(row=>row.label==="Участник Б").id;
        await tile("property");
        await submit("#situation-new-property",{label:"Моя квартира",person_id:me,valid_from:date});await saved("Продукт и его связи сохранены");
        let snapshot=await api(path);
        const home=snapshot.members.find(row=>row.label==="Моя квартира").id;
        await api("/objects/"+home+"/valuations",{valued_on:date,value:money(8000000)});
        await tile("loans");
        const loanFields={valid_from:date,issued_on:date,first_payment:"2026-02-01",currency:"RUB",
            term:"5",term_unit:"years",loan_kind:"annuity",day_count:"actual_365_fixed",loan_origin:"original"};
        await submit("#situation-new-loans",{kind:"secured_loan",label:"Мой залоговый кредит",person_id:me,
            ...loanFields,principal:"1500000",annual_percent:"21",property_mode:"existing",property_id:home});
        await saved("Продукт и его связи сохранены");snapshot=await api(path);
        const bank=snapshot.members.find(row=>row.label==="Мой залоговый кредит").id,bankData=await api("/objects/"+bank);
        assert.equal(bankData.mortgage_purpose,"collateral");assert.equal(bankData.property_object_id,home);
        assert.equal(bankData.result.payments.length,60);
        assert.ok(snapshot.links.some(row=>row.kind==="collateral"&&row.from_id===home&&row.to_id===bank));
        // Failed product (new property created earlier in same transaction) must roll back.
        const badHome=randomUUID(),badBank=randomUUID(),beforeBad=await api("/export");
        await api(path+"/workspace",{revision:snapshot.revision,action:{type:"product",id:badBank,kind:"mortgage",label:"Ошибка",
            person_id:a,valid_from:date,mortgage_purpose:"purchase",new_property:{id:badHome,label:"Не должна появиться"},
            settings:{type:"dated_loan",balance_on:date,terms:{...bankData.settings.terms,annual_percent:"201"}}}},422);
        assert.deepEqual(await api("/export"),beforeBad);
        // Select the real bank: no duplicate principal, currency, rate or borrower input.
        await tile("distribution");await fill("#situation-distribute",{bank_object_id:bank});
        await wait("document.querySelector('#situation-distribution-terms').textContent.includes('21%') && document.querySelectorAll('#situation-distribution-shares > div').length===1","Bank terms loaded");
        assert.ok(await run(()=>!document.querySelector("#situation-distribute [name=annual_percent]")));
        await click("#situation-distribute button","+ Добавить получателя");
        await run((a,bb)=>{
            const rows=document.querySelectorAll("#situation-distribution-shares > div");
            for(const [i,id,amount] of [[0,a,"750000"],[1,bb,"600000"]]){
                rows[i].querySelector("select").value=id;const input=rows[i].querySelector("input");
                input.value=amount;input.dispatchEvent(new Event("input",{bubbles:true}));
            }
        },a,bb);
        assert.ok(await run(()=>document.querySelector("#situation-distribution-rest").textContent.replaceAll(/\s/g,"").includes("150000")));
        await capture("distribution","#situation-distribute");
        await capture("distribution-shares","#situation-distribution-shares");
        const badDist=randomUUID(),revision=snapshot.revision,distAction={type:"distribute",id:badDist,bank_object_id:bank,bank_revision:bankData.revision,label:"Ошибка распределения"};
        const beforeDist=await api("/export");
        await api(path+"/workspace",{revision,action:{...distAction,shares:[{person_id:a,amount:"1500000.01"}]}},422);
        await api(path+"/workspace",{revision,action:{...distAction,bank_revision:bankData.revision+1,shares:[{person_id:a,amount:"1"}]}},409);
        await api(path+"/workspace",{revision:revision-1,action:{...distAction,shares:[{person_id:a,amount:"1"}]}},409);
        assert.deepEqual(await api("/export"),beforeDist);
        await submit("#situation-distribute");await saved("Распределённый кредит создан");snapshot=await api(path);
        const dist=snapshot.members.find(row=>row.kind==="distributed_loan").id;
        const distribution=await api("/distributed-loans/"+dist);
        const terms=distribution.terms.owner.loan;
        assert.equal(distribution.borrower_id,me);assert.equal(Number(terms.principal.amount),1500000);
        assert.equal(Number(terms.annual_percent),21);assert.equal(terms.balance_on,date);
        assert.equal(terms.day_count,"actual_365_fixed");
        const shares=new Map(terms.shares.map(row=>[row.participant_id,Number(row.principal.amount)]));
        assert.deepEqual(shares,new Map([[a,750000],[bb,600000],[me,150000]]));
        assert.equal(snapshot.links.filter(row=>row.kind==="allocates_to"&&row.from_id===dist).length,3);
        // Each participant buys a separate apartment and owns their own mortgage.
        await tile("loans");
        for(const [person,letter,principal] of [[a,"А","4000000"],[bb,"Б","3000000"]]){
            await submit("#situation-new-loans",{kind:"mortgage",label:"Ипотека "+letter,person_id:person,
                ...loanFields,principal,annual_percent:"8",property_mode:"new",property_label:"Квартира "+letter,funding_bank_id:bank});
            await saved("Продукт и его связи сохранены");
        }
        snapshot=await api(path);assert.equal(snapshot.members.length,10);
        assert.equal(snapshot.members.filter(row=>row.object_kind==="property").length,3);
        assert.equal(snapshot.members.filter(row=>row.object_kind==="mortgage").length,3);
        for(const [person,letter] of [[a,"А"],[bb,"Б"]]){
            const mortgage=snapshot.members.find(row=>row.label==="Ипотека "+letter),apartment=snapshot.members.find(row=>row.label==="Квартира "+letter);
            const product=await api("/objects/"+mortgage.id),property=await api("/objects/"+apartment.id);
            assert.equal(product.property_object_id,apartment.id);assert.equal(product.mortgage_purpose,"purchase");
            assert.equal(product.ownership[0].contract_person_id,person);assert.equal(property.ownership[0].contract_person_id,person);
            assert.ok(snapshot.links.some(row=>row.kind==="finances"&&row.from_id===bank&&row.to_id===apartment.id));
        }
        const total=(balance,key)=>Number(balance.totals.find(t=>t.currency==="RUB")[key]);
        const balanceQuery=new URLSearchParams({revision:String(snapshot.revision),on:date});
        const mine=await api(path+"/balance?"+balanceQuery);
        const participant=await api(path+"/balance?"+new URLSearchParams({...Object.fromEntries(balanceQuery),person_id:a}));
        const secondParticipant=await api(path+"/balance?"+new URLSearchParams({...Object.fromEntries(balanceQuery),person_id:bb}));
        assert.equal(total(mine,"bank_debt"),1500000);assert.equal(total(mine,"receivables"),1350000);
        assert.equal(total(mine,"assets"),8000000);
        assert.equal(total(participant,"bank_debt"),4000000);assert.equal(total(participant,"personal_debt"),750000);
        assert.equal(total(secondParticipant,"bank_debt"),3000000);assert.equal(total(secondParticipant,"personal_debt"),600000);
        assert.equal(total(mine,"economic_bank_debt"),150000);
        assert.equal(total(mine,"bank_debt")+total(participant,"bank_debt")+total(secondParticipant,"bank_debt"),8500000);
        assert.equal(mine.excluded.filter(x=>x.code==="bank_contract_deduplicated").length,1);
        await tile("analytics");
        await submit("#situation-balance-filter",{on:date,person_id:""});
        await wait("document.querySelector('#situation-balance-result').textContent.includes('Баланс на "+date+"')","Owner balance visible");
        const renderedTotals=await run(()=>document.querySelector("#situation-balance-result").textContent.replaceAll(/\s/g,""));
        assert.ok(renderedTotals.includes("1500000,00")&&renderedTotals.includes("1350000,00"));
        await capture("owner-balance","#situation-balance-result");
        // Attaching the same record must not duplicate it or increment revision.
        await api(path+"/workspace",{revision:snapshot.revision,action:{type:"attach",kind:"distributed_loan",id:dist,valid_from:date}});
        assert.equal((await api(path)).revision,snapshot.revision);
        await tile("structure");await capture("graph","#situation-graph");
        await tile("property");
        const propertyLink=await run(home=>[...document.querySelectorAll("#situation-section-property a")].find(a=>a.href.includes(home))?.getAttribute("href"),home);
        await b.navigate(origin+propertyLink,visible("#product-tiles"));
        assert.equal(await b.evaluate("document.querySelector('#object-back').textContent"),"← К ситуации");
        await click("#object-back");await wait(visible("#situation-new-property"),"Return to original situation and tile");
        assert.equal(await b.evaluate("document.querySelector('#cabinet-view-situations h2').textContent"),"Квартиры через залог");
        await tile("distribution");
        await click('#situation-section-distribution a[href*="distribution="]');
        await b.wait(visible("#dist-balances"),"Open real distributed-loan details");
        await click('#cabinet-view-distributed a',"← К ситуации");
        await wait(visible("#situation-section-distribution"),"Return from distributed loan");
        const after=await api("/export");assert.deepEqual(after.operations,initial.operations);assert.deepEqual(after.entries,initial.entries);
        assert.deepEqual(b.errors,[]);
        await capture("complete","#situation-section-distribution");
        console.log(width+"px situation-first: 3 people, 3 properties, 3 bank contracts, one distribution, atomic rollback, legal balance, no double count, return navigation PASS");
    }finally{await b.close();}
}
