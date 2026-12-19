// Contextual movements use the existing journal, not a second accounting API.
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
    const account=async(kind,label,currency="RUB")=>(await api("/accounts",{kind,label,currency})).id;
    const day=new Date().toISOString().slice(0,10),object=randomUUID();
    const update=values=>run(values=>{
        const form=document.querySelector("#operation-form");
        for(const [name,value] of Object.entries(values)){
            const field=form.elements[name];field.value=value;
            field.dispatchEvent(new Event("input",{bubbles:true}));
            field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        form.requestSubmit();
    },values);
    const status=message=>b.wait("document.querySelector('#cabinet-status').textContent.includes("+JSON.stringify(message)+")",message);
    const options=name=>run(name=>[...document.querySelector("#operation-form").elements[name].options].map(option=>option.value),name);
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login:"movement-"+randomUUID().slice(0,12),password:"ledger movement fixture password"});
        const source=await account("cash","Основной"),cash=await account("cash","Копилка"),
            income=await account("income","Доход"),expense=await account("expense","Расход"),
            equity=await account("equity","Начальные остатки"),usd=await account("cash","USD","USD"),
            debt=await account("debt","Долг");
        await api("/operations",{id:randomUUID(),happened_on:day,label:"Начальный остаток",
            entries:[{account_id:source,amount:"100"},{account_id:equity,amount:"-100"}]});
        await api("/objects",{id:object,kind:"cash",label:"Копилка"});
        await api("/objects/"+object+"/cash",{action:"connect",revision:1,account_id:cash});
        const objectPath="/cabinet/objects/"+object;
        const openCard=()=>b.navigate(origin+objectPath+"#product-cash","Boolean(document.querySelector('#cash-account-actions')?.getClientRects().length)");
        const openMovement=async direction=>{
            await openCard();
            const link=await run(direction=>document.querySelector('#cash-account-actions [data-cash-movement="'+direction+'"]').href,direction);
            assert.equal(new URL(link).searchParams.get("object_id"),object);
            await b.navigate(link,"document.querySelector('#workspace').classList.contains('movement-context')");
        };
        const before=await api("/export");
        await openMovement("in");
        assert.deepEqual((await options("credit")).filter(Boolean).sort(),[source,income].sort());
        assert.deepEqual((await options("debit")).filter(Boolean),[cash]);
        assert.equal(await b.evaluate("document.querySelector('#operation-form [name=debit]').parentElement.hidden"),true);
        assert.equal(await b.evaluate("document.querySelector('#operation-form [name=label]').value"),"Пополнение счёта");
        assert.equal(await b.evaluate("document.activeElement.name"),"credit");
        assert.equal(await b.evaluate("document.querySelector('#movement-return').getAttribute('href')"),objectPath+"#product-cash");
        assert.equal(await b.evaluate("document.querySelector('#account-form').getClientRects().length"),0);
        assert.deepEqual(await api("/export"),before);
        await update({credit:source,amount:"0"});
        await status("Укажите положительную сумму");
        assert.deepEqual(await api("/export"),before);
        assert.equal(await b.evaluate("document.querySelector('#operation-form [name=amount]').value"),"0");
        await run(source=>{
            const form=document.querySelector("#operation-form");
            form.elements.credit.value=source;
            form.elements.credit.dispatchEvent(new Event("change",{bubbles:true}));
            form.elements.amount.value="20,01";
            form.elements.amount.dispatchEvent(new Event("input",{bubbles:true}));
        },source);
        assert.equal(await b.evaluate("document.querySelector('#cabinet-status').textContent"),"");
        assert.deepEqual(await api("/export"),before);
        // Hiding an old validation error must not bypass validation.
        await update({credit:source,amount:"0"});
        await status("Укажите положительную сумму");
        assert.deepEqual(await api("/export"),before);
        await run(()=>{
            const field=document.querySelector('#operation-form [name=amount]');
            field.value="20,01";field.dispatchEvent(new Event("input",{bubbles:true}));
        });
        assert.equal(await b.evaluate("document.querySelector('#cabinet-status').textContent"),"");
        assert.match(await b.evaluate("document.querySelector('#movement-explanation').textContent"),/не доход и не расход/);
        await b.capture(join(folder,width+"-movement-in.png"),"#operation-form");
        await run(()=>document.querySelector("#operation-form").requestSubmit());
        await status("Операция записана.");
        assert.equal((await api("/objects/"+object+"/cash")).account.balance,"20.01");
        assert.equal((await api("/export")).operations.length,before.operations.length+1);
        assert.equal(await b.evaluate("document.querySelector('#operation-form [name=debit]').value"),cash);
        assert.equal(await b.evaluate("document.querySelector('#operation-form [name=amount]').value"),"");
        await run(()=>{
            const field=document.querySelector('#operation-form [name=amount]');
            field.dispatchEvent(new Event("input",{bubbles:true}));
        });
        assert.equal(await b.evaluate("document.querySelector('#cabinet-status').textContent"),"Операция записана.");
        await run(()=>document.querySelector("#movement-return").click());
        await b.wait("location.pathname==="+JSON.stringify(objectPath)+"&&location.hash==='#product-cash'&&Boolean(document.querySelector('#cash-account-actions')?.getClientRects().length)","Return to updated account");
        assert.match(await b.evaluate("document.querySelector('#cash-account-balance').textContent"),/20,01/);
        await openMovement("out");
        assert.deepEqual((await options("debit")).filter(Boolean).sort(),[source,expense].sort());
        assert.deepEqual((await options("credit")).filter(Boolean),[cash]);
        await update({debit:source,amount:"0,01"});
        await status("Операция записана.");
        const accounts=await api("/accounts");
        assert.equal(accounts.find(a=>a.id===cash).balance,"20.00");
        assert.equal(accounts.find(a=>a.id===source).balance,"80.00");
        assert.ok([income,expense].every(id=>Number(accounts.find(a=>a.id===id).balance)===0));
        assert.equal((await api("/export")).operations.length,before.operations.length+2);
        await b.capture(join(folder,width+"-movement-out-saved.png"),"#operation-form");
        assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
        await b.navigate(origin+"/cabinet/ledger?movement=in&account_id="+randomUUID()+"&object_id=https://example.com");
        await status("Счёт из ссылки недоступен.");
        assert.equal(await b.evaluate("document.querySelector('#workspace').classList.contains('movement-context')"),false);
        assert.equal(await b.evaluate("document.querySelector('#operation-form [name=debit]').value"),"");
        await b.navigate(origin+"/cabinet/ledger#operation-form","!document.querySelector('#workspace').hidden");
        await b.wait("document.querySelector('#operation-form [name=credit]').options.length>1","Full journal loaded");
        assert.equal(await b.evaluate("document.querySelector('#operation-form [name=kind]').value"),"expense");
        assert.equal(await b.evaluate("document.querySelector('#operation-form [name=debit]').parentElement.firstChild.textContent"),"Категория расхода");
        assert.deepEqual((await options("debit")).filter(Boolean),[]);
        await run(source=>{
            const form=document.querySelector("#operation-form");
            form.elements.credit.value=source;
            form.elements.credit.dispatchEvent(new Event("change",{bubbles:true}));
        },source);
        assert.ok((await options("debit")).includes(expense)&&!(await options("debit")).includes(debt));
        await run(()=>{
            const mode=document.querySelector("#operation-form [name=kind]");
            mode.value="advanced";
            mode.dispatchEvent(new Event("change",{bubbles:true}));
        });
        assert.ok((await options("credit")).includes(usd)&&(await options("debit")).includes(debt));
        assert.equal(await b.evaluate("document.querySelector('#operation-context').hidden"),true);
        assert.equal((await api("/export")).operations.length,before.operations.length+2);
        await update({kind:"expense",label:"Продукты",credit:source,debit:"new-category",category_label:"Еда",amount:"25,50"});
        await status("Операция записана.");
        const category=(await api("/accounts")).find(a=>a.label==="Еда"&&a.kind==="expense");
        assert.equal(category.balance,"25.50");
        const posted=(await api("/operations")).find(o=>o.label==="Продукты");
        assert.equal(posted.entries.find(e=>e.account_id===source).unmatched_amount,"25.50");
        const transfer=(await api("/operations")).find(o=>o.entries.some(e=>e.account_id===source&&e.amount==="-20.01"));
        const planInput={due_on:day,account_id:source,amount:"-50",occurrences:1};
        await api("/plans",{...planInput,label:"План на продукты"});
        await api("/plans",{...planInput,label:"Другой план"});
        const plans=await api("/plans");
        const plan=plans.find(p=>p.label==="План на продукты"), other=plans.find(p=>p.label==="Другой план");
        await b.navigate(origin+"/cabinet/ledger","Boolean(document.querySelector('#plan-"+plan.id+" button'))");
        assert.equal(await b.evaluate("document.querySelectorAll('.plan-match').length"),0);
        const openMatch=async which=>{
            await run(which=>document.querySelector("#plan-"+which+" button[aria-expanded=false]").click(),which);
            await b.wait("Boolean(document.querySelector('#plan-"+which+" .plan-match'))","Candidates for selected plan");
        };
        await openMatch(plan.id);
        assert.match(await b.evaluate("document.querySelector('#operation-rows tr td').textContent"),/^\d{2}\.\d{2}\.\d{4}$/);
        const changeFact=(which,id)=>run((which,id)=>{
            const form=document.querySelector("#plan-"+which+" form");
            form.elements.operation_id.value=id;
            form.elements.operation_id.dispatchEvent(new Event("change",{bubbles:true}));
            return form.elements.amount.value;
        },which,id);
        assert.equal(await changeFact(plan.id,transfer.id),"20.01","Choosing another fact recalculates the safe amount");
        assert.equal(await changeFact(plan.id,posted.id),"25.50","A 50 ₽ plan gets no more than the 25.50 ₽ fact");
        await run(id=>document.querySelector("#plan-"+id+" form").requestSubmit(),plan.id);
        await status("Операция связана с планом.");
        const factAfter=(await api("/operations")).find(o=>o.id===posted.id).entries.find(e=>e.account_id===source);
        assert.equal(Number(factAfter.unmatched_amount),0);
        assert.deepEqual(factAfter.matched_plan_ids,[plan.id]);
        const stillOffered=(which,id)=>run((which,id)=>[...document.querySelector("#plan-"+which+" select").options].some(o=>o.value===id),which,id);
        await openMatch(plan.id);
        assert.equal(await stillOffered(plan.id,posted.id),false);
        await openMatch(other.id);
        assert.equal(await stillOffered(other.id,posted.id),false,"An exhausted fact is not available even to another plan");
        assert.equal((await api("/plans")).find(p=>p.id===plan.id).remaining,"24.50");
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}
console.log("Movement context: scoped choices, exact transfer, no income/expense, return, invalid link, full journal and responsive UI passed.");
