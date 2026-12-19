// Test the production browser module, including historical result shapes.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
for(const width of [375,1440]){
    const b=await browser(width,900);
    try{
        await b.navigate(origin+"/");
        const checked=await b.evaluate(`(async()=>{
            const {summarizeStrategies,renderStrategyOverview}=await import("/object-strategy-summary.js");
            const money=amount=>({amount,currency:"RUB"});
            const forecast=(shortfall=null,reserve=null)=>({
                first_shortfall:shortfall?{RUB:shortfall}:{},first_below_reserve:reserve?{RUB:reserve}:{}
            });
            const variant=(name,net,projection=forecast())=>({
                strategy:name,net:money(net),cash:money("100.01"),debt:money("0"),locked_deposit:money("0"),forecast:projection
            });
            const data=variants=>({opening:money("1000"),variants});
            const check=(condition,message)=>{if(!condition)throw Error(message);};
            const high="1000000000000.02",low="1000000000000.01";
            const cases=data([variant("А",low),variant("Б",high),variant("В",high),
                variant("Г","2000000000000.00",forecast("2026-12-10","2026-12-09")),
                variant("Д","3000000000000.00",forecast(null,"2026-12-08"))]);
            const before=JSON.stringify(cases),rows=summarizeStrategies(cases);
            check(rows.map(r=>r.risk).join(",")==="clear,clear,clear,shortfall,reserve","Risk precedence");
            check(rows.filter(r=>r.leading).map(r=>r.variant.strategy).join(",")==="Б,В","Exact cent and tied leaders");
            const host=document.createElement("section");host.className="panel parameters stack";
            document.body.replaceChildren(host);
            renderStrategyOverview(host,cases,v=>v.strategy);
            check(host.querySelectorAll(".strategy-result-card").length===5,"Cards rendered");
            check(host.querySelectorAll("[data-leading]").length===2,"Both ties identified");
            check(host.querySelectorAll(".strategy-result-leading").length===2,"Only tied leaders have compact labels");
            check(host.querySelector(".strategy-result-verdict").textContent.includes("у 2 вариантов"),"Tie summarized by count");
            check(host.querySelectorAll(".strategy-result-metric small").length===10,"Two metrics per card");
            check([...host.querySelectorAll(".strategy-result-metric small")].map(e=>e.textContent).join("|")==="Чистый капитал|Деньги на счетах|".repeat(4)+"Чистый капитал|Деньги на счетах","Capital and cash differentiated");
            check(host.querySelector("[data-risk=shortfall]").textContent.includes("10.12.2026"),"First shortage visible");
            check(host.querySelector("[data-risk=reserve]").textContent.includes("08.12.2026"),"Reserve date visible");
            check(host.textContent.includes("1\\u00a0000\\u00a0000\\u00a0000\\u00a0000,02 ₽"),"Exact amount displayed");
            check(JSON.stringify(cases)===before,"Read-only presentation");
            const allTied=data([variant("А","100.01"),variant("Б","100.01"),variant("В","100.01")]);
            renderStrategyOverview(host,allTied,v=>v.strategy);
            check(host.querySelector("[data-all-leading]")!==null,"All equal results share a verdict");
            check(host.querySelectorAll("[data-leading]").length===3,"Equal ranks preserved");
            check(!host.querySelector(".strategy-result-leading"),"No repeated labels when all results tie");
            check(host.querySelector(".strategy-result-verdict").textContent.includes("во всех вариантах"),"All-equal explanation");
            const separate={...data([variant("А","900.00")]),accounts:[{label:"Основной"},{label:"Счёт платежей"}]};
            separate.variants[0].account_forecasts=[forecast(),forecast("2026-12-07","2026-12-07")];
            renderStrategyOverview(host,separate,v=>v.strategy);
            check(host.querySelector("[data-risk=shortfall]").textContent.includes("07.12.2026 · Счёт платежей"),"Pooled balance cannot mask account shortage");
            check(!host.querySelector("[data-leading]"),"No leader with shortage");
            separate.variants[0].account_forecasts.pop();
            check(summarizeStrategies(separate)[0].risk==="unknown","Missing account forecast not safe");
            const incomplete=data([variant("А","100.00"),{...variant("Б","200.00"),savings:[{error:"нет условий"}]}]);
            check(summarizeStrategies(incomplete).every(r=>!r.leading),"Partial savings calculation blocks leader");
            renderStrategyOverview(host,incomplete,v=>v.strategy);
            check(!host.querySelector(".strategy-result-verdict")&&!host.querySelector("[data-leading]"),"Incomplete overview does not suggest a leader");
            check(host.querySelector("[data-risk=unknown]").textContent.includes("Риск не определён"),"Unknown risk visible");
            const wrongCurrency=data([{...variant("А","100"),net:{amount:"100",currency:"USD"}}]);
            check(summarizeStrategies(wrongCurrency)[0].risk==="unknown","Currency mismatch not ranked");
            const negative=data([variant("А","-10.01"),variant("Б","-10.00")]);
            check(summarizeStrategies(negative)[1].leading,"Negative amounts compared exactly");
            renderStrategyOverview(host,cases,v=>v.strategy);
            check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,"No horizontal overflow");
            return true;
        })()`);
        assert.equal(checked,true);
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}
console.log("Strategy overview: exact cents, ties, reserve, separate-account shortage, incomplete data and responsive cards passed.");

// Exercise the actual authenticated history view with an immutable saved result.
{
    const b=await browser(390,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const api=(path,body=null)=>run(async(path,body)=>{
        const res=await fetch("/api/v1/cabinet"+path,body===null?undefined:{
            method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
        });
        if(!res.ok)throw Error(path+" HTTP "+res.status+" "+await res.text());
        return res.json();
    },path,body);
    const date=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
    const today=date(0),horizon=date(28),money=amount=>({currency:"RUB",amount:String(amount)});
    const route="/object-strategies";
    const add=async(kind,label,settings)=>{
        const id=randomUUID();
        await api("/objects",{id,kind,label});
        await api("/objects/"+id,{revision:1,label,archived:false,settings});
        return id;
    };
    const open=async()=>{
        await b.navigate(origin+"/cabinet");
        await b.wait("document.querySelector('#object-workspace').getClientRects().length>0","Authenticated cabinet");
        await b.trustedClick('#cabinet-views [data-view="scenarios"]');
        await b.wait("!document.querySelector('#object-strategy-form').hidden","Available comparison choices");
        await b.trustedClick("#object-strategy-history > summary");
        await b.wait("!!document.querySelector('#object-strategy-history-list button')","Saved strategy history");
        await b.trustedClick("#object-strategy-history-list button");
        await b.wait("document.querySelector('#object-strategy-results-heading').textContent==='Сохранённый снимок'","Explicit snapshot label");
    };
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login:"strategy-history-"+randomUUID().slice(0,12),password:"synthetic strategy history password"});
        const person_id=(await api("/people")).find(person=>person.is_self).id;
        const account=(await api("/accounts",{kind:"cash",label:"Исходный счёт",currency:"RUB",person_id})).id;
        const second=(await api("/accounts",{kind:"cash",label:"Счёт для перевода",currency:"RUB",person_id})).id;
        const equity=(await api("/accounts",{kind:"equity",label:"Начальный капитал",currency:"RUB"})).id;
        await api("/operations",{id:randomUUID(),happened_on:today,label:"Исходные деньги",entries:[
            {account_id:account,amount:"36500.00"},{account_id:equity,amount:"-36500.00"}]});
        const loan=await add("loan","Кредит",{type:"dated_loan",balance_on:today,loan_origin:"original",
            terms:{principal:money(12000),annual_percent:"0",issued_on:today,first_payment:date(90),months:12,kind:"annuity",day_count:"actual_365_fixed"}});
        const depositTerms={type:"deposit",terms:{principal:money(100),annual_percent:"0",
            start:today,maturity:date(120),payment:"at_maturity",day_count:"actual_365_fixed"}};
        const deposit=await add("deposit","Вклад",depositTerms);
        const id=randomUUID(),label="Сохранённое сравнение";
        const selection={loan,deposit,account,extra_accounts:[second],horizon,allocation:"1000",reserve:"0",
            transfers:[{date:date(7),from_account:account,to_account:second,amount:"100"}]};
        await api(route,{...selection,save_id:id,save_label:label});
        const saved=await api(route+"/saved/"+id);
        await api("/objects/"+deposit,{revision:2,label:"Вклад",archived:false,
            settings:{...depositTerms,terms:{...depositTerms.terms,annual_percent:"10"}}});
        await open();
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-form').elements.horizon.value"),horizon);
        assert.match(await b.evaluate("document.querySelector('#object-strategy-message').textContent"),/после сохранения/);
        const afterHorizon=Date.parse(horizon)+86400000;
        await b.initScript(`{
            const RealDate=Date, now=${afterHorizon};
            globalThis.Date=class extends RealDate{
                constructor(...args){super(...(args.length?args:[now]));}
                static now(){return now;}
            };
        }`);
        await b.navigate(origin+"/cabinet");
        await open();
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-form').elements.horizon.value"),"",
            "Expired horizon is not replaced by a default date");
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-transfer-rows input[type=date]').value"),"",
            "Expired transfer is preserved, but its date must be chosen again");
        assert.match(await b.evaluate("document.querySelector('#object-strategy-message').textContent"),/выберите дату вручную/);
        assert.match(await b.evaluate("document.querySelector('#object-strategy-period').textContent"),/Горизонт до/);
        assert.match(await b.evaluate("document.querySelector('#object-strategy-history-list button').textContent"),/период завершён/);
        assert.deepEqual((await api(route+"/saved/"+id)).result,saved.result);
        assert.deepEqual(b.errors,[]);
    }catch(error){
        console.error(await b.evaluate("document.querySelector('#object-strategy-message').textContent"),b.errors);
        throw error;
    }finally{await b.close();}
}
console.log("Strategy history: changed terms and expired dates shown without modifying the saved result.");
