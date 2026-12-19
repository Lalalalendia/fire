// Real product tiles and mortgage/property navigation, on an isolated PostgreSQL cabinet.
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
        const res=await fetch("/api/v1/cabinet"+path,body===null?undefined:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        if(!res.ok)throw Error(path+" HTTP "+res.status+" "+await res.text());return res.json();
    },path,body??null);
    const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
    const click=selector=>run(selector=>{const target=document.querySelector(selector);if(!target?.getClientRects().length||target.disabled)throw Error("Hidden control: "+selector);target.click();},selector);
    const open=key=>click('[data-product-tile="'+key+'"]');
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);if(!form?.getClientRects().length)throw Error("Hidden form "+selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements[name];if(!field||field.disabled||!field.getClientRects().length)throw Error("Hidden field "+name);
            field.value=value;field.dispatchEvent(new Event("input",{bubbles:true}));field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        if(!form.checkValidity())throw Error("Invalid form: "+selector);
        form.querySelector('button[type="submit"]').click();
    },selector,values);
    const status=message=>b.wait("document.querySelector('#objects-status').textContent.includes("+JSON.stringify(message)+")",message);
    const detail=id=>b.navigate(origin+"/cabinet/objects/"+id,visible("#product-tiles")+" && "+visible("#object-workspace"));
    async function add(kind,label,settings=null,purpose=null){
        const id=randomUUID();await api("/objects",{id,kind,label,mortgage_purpose:purpose});
        if(settings)await api("/objects/"+id,{revision:1,label,archived:false,settings});
        return id;
    }
    const money=amount=>({amount:String(amount),currency:"RUB"});
    const today=new Date().toISOString().slice(0,10);
    const term={type:"loan",balance_on:"2026-01-01",terms:{principal:money(100000),annual_percent:"10",months:24,first_payment:"2026-02-01",kind:"annuity"}};
    const dep={type:"deposit",terms:{principal:money(100000),annual_percent:"10",start:"2026-01-01",maturity:"2028-01-01",payment:"monthly_payout",day_count:"actual_365_fixed"}};
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login:"tiles-"+randomUUID().slice(0,12),password:"product workspace test password"});
        const loan=await add("mortgage","Ипотека покупки",null,"purchase");
        await detail(loan);
        assert.equal(await b.evaluate("document.querySelectorAll('#product-tiles [aria-expanded=true]').length"),0);
        const before=await api("/export");
        assert.equal(await b.evaluate("document.querySelectorAll('#object-detail > [data-product-inactive]').length>0"),true);
        assert.equal(await b.evaluate("document.querySelector('#object-form').getClientRects().length"),0);
        await b.capture(join(folder,width+"-tiles-mortgage-draft.png"),"#product-shell");
        await open("terms");
        await submit("#object-form",{principal:"1000000",annual_percent:"10",months:"10",balance_on:"2026-01-01",first_payment:"2026-02-01"});
        await status("Объект сохранён");
        await open("prepayments");
        await click('#loan-prepayments [data-add-event="prepayments"]');
        await run(()=>{
            const [date,amount]=document.querySelector("#loan-prepayments .event-editor").querySelectorAll("input");
            date.value="2027-01-01";amount.value="10000";amount.dispatchEvent(new Event("input",{bubbles:true}));
        });
        await submit("#object-form",{});await status("Объект сохранён");
        assert.equal((await api("/objects/"+loan)).settings.terms.prepayments.length,1);
        await open("property");
        await submit("#mortgage-link-form",{purpose:"purchase",mode:"new",property_label:"Квартира для ипотеки"});
        await status("Связь с недвижимостью сохранена");
        const linked=(await api("/objects/"+loan)).linked_property;
        assert.ok(linked?.id);
        await b.capture(join(folder,width+"-tiles-mortgage-property.png"),"#product-property-panel");
        await click('#product-property-panel a[href$="#product-property"]');
        await b.wait(visible("#property-details-form"),"Linked property editor");
        await submit("#property-details-form",{property_type:"apartment",address:"Тестовый дом",area:"54,25",price:"6000000",currency:"RUB"});
        await status("Характеристики недвижимости сохранены");
        await click("#property-valuation-editor > summary");
        await submit("#object-valuation-form",{valued_on:today,amount:"7000000",currency:"RUB"});
        await status("Оценка сохранена");
        assert.equal(await b.evaluate("document.querySelector('#product-overview-valuation').textContent"),
            await b.evaluate("document.querySelector('#object-valuation-history .capital-value').textContent"),
            "The overview updates with the valuation history immediately, without reloading");
        assert.equal((await api("/objects/"+linked.id)).property_details.area_m2,"54.25");
        assert.equal((await api("/objects/"+loan)).linked_property.valuation.value.amount,"7000000.00");
        await open("bills");assert.ok(await b.evaluate(visible("#property-bills")));
        await open("movements");assert.ok(await b.evaluate(visible("#object-movements")));
        const portfolio=await add("portfolio","Портфель");
        const portfolioId=(await api("/objects/"+portfolio+"/portfolio",{portfolio_id:null})).portfolio_id;
        await api("/portfolios",{id:portfolioId,revision:1,label:"Портфель",input:{as_of:today,trades:[{date:today,account:"Брокер",instrument:"ABC",kind:"buy",quantity:"1",price:money(100),fee:money(0)}],marks:[{date:today,instrument:"ABC",price:money(100)}]}});
        const margin=(await api("/objects/"+portfolio+"/margins",{broker_account:"Брокер",currency:"RUB"})).id;
        const cases=[
            [loan,["terms","prepayments","result","schedule","property","valuation","movements","manage"]],
            [await add("mortgage","Залоговый кредит",term,"collateral"),["terms","result","property","manage"]],
            [await add("loan","Кредит",term),["terms","result","valuation","manage"]],
            [await add("deposit","Вклад",dep),["terms","result","schedule","manage"]],
            [await add("savings","Накопительный"),["savings-terms","manage"]],
            [await add("credit_card","Кредитная карта"),["terms","valuation","movements","manage"]],
            [await add("installment","Рассрочка"),["terms","valuation","movements","manage"]],
            [portfolio,["portfolio","portfolio-trades","portfolio-margin","manage"]],
            [margin,["terms","valuation","movements","manage"]],
            [linked.id,["property","bills","movements","manage"]],
            [await add("income","Доход"),["movements","manage"]],
            [await add("expense","Расход"),["movements","manage"]],
            [await add("cash","Счёт"),["cash","manage"]],
            [await add("other","Прочее"),["movements","manage"]],
        ];
        for(const [id,keys] of cases){
            await detail(id);
            const stored=await api("/export");
            const tiles=await run(()=>[...document.querySelectorAll("#product-tiles button")].map(b=>b.dataset.productTile));
            for(const key of keys)assert.ok(tiles.includes(key),id+" missing "+key);
            assert.equal(await b.evaluate("document.querySelectorAll('#product-tiles [aria-expanded=true]').length"),0);
            for(const key of keys){
                await open(key);
                assert.equal(await b.evaluate("document.querySelectorAll('#product-tiles [aria-expanded=true]').length"),1);
                assert.equal(await b.evaluate("location.hash"),"#product-"+key);
                assert.ok(await run(()=>[...document.querySelectorAll("#object-detail > [data-product-inactive]")].every(panel=>!panel.getClientRects().length)));
                assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),key+" overflow");
            }
            await click("#product-section-heading button");
            assert.equal(await b.evaluate("document.querySelectorAll('#product-tiles [aria-expanded=true]').length"),0);
            assert.equal(await b.evaluate("location.hash"),"");
            assert.deepEqual(await api("/export"),stored,"Opening tiles does not write");
        }
        const manualTerms={type:"manual_debt",currency:"RUB",limit:"10000",annual_percent:"29.9",
            minimum_payment:"500",due_on:"2027-01-19",grace_until:"2027-03-19"};
        const card=await add("credit_card","Сводка и замена выписки",manualTerms);
        const cardHistory="/objects/"+card+"/valuations";
        await api(cardHistory,{valued_on:today,value:money(9000)});
        await detail(card);await open("result");
        assert.ok(await run(()=>document.querySelector("#object-result").textContent.includes("29.9%")));
        assert.ok(await run(()=>document.querySelector("#object-result").textContent.includes("2027-03-19")));
        await open("valuation");
        assert.ok(await run(()=>document.querySelector("#valuation-note").textContent.includes("9\u00a0000,00")));
        assert.equal(await run(()=>document.querySelector("#object-valuation-form button[type=submit]").textContent),"Заменить остаток на эту дату");
        await run(async(cardHistory,today)=>{
            const r=await fetch("/api/v1/cabinet"+cardHistory,{method:"POST",
                headers:{"Content-Type":"application/json"},body:JSON.stringify({valued_on:today,value:{amount:"8900",currency:"RUB"}})});
            if(r.status!==422)throw Error("Unconfirmed replacement: "+r.status);
        },cardHistory,today);
        await submit("#object-valuation-form",{valued_on:today,amount:"8900",currency:"RUB"});
        await status("Оценка сохранена");
        assert.equal(Number((await api(cardHistory))[0].value.amount),8900);

        const long=await add("mortgage","Ипотека · 1,5 млн · 21% · 30 лет",null,"purchase");
        await detail(long);await open("terms");
        await submit("#object-form",{principal:"1500000",annual_percent:"21",months:"30",term_unit:"years",balance_on:"2026-12-18",first_payment:"2027-01-18"});
        await status("Объект сохранён");
        const longResult=(await api("/objects/"+long)).result;
        assert.equal(longResult.calculation_model,"dated-loan-v5");
        assert.equal(longResult.payments.length,360);
        assert.equal(Number(longResult.payments[0].payment.amount),26293.75);
        assert.equal(Number(longResult.payments[0].remaining_interest.amount),459.67);
        assert.equal(Number(longResult.payments.at(-1).remaining.amount),0);
        assert.ok(await b.evaluate("document.querySelector('#object-result').textContent.includes('без капитализации')"));
        await b.capture(join(folder,width+"-tiles-long-annuity.png"),"#product-shell");
        const after=await api("/export");
        assert.deepEqual(after.operations,before.operations);assert.deepEqual(after.entries,before.entries);
        assert.deepEqual(b.errors,[]);
        console.log(width+"px product tiles: 13 object kinds, separate collateral purpose, dated loan, property and read-only navigation PASS");
    }finally{await b.close();}
}
