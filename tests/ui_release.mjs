// Release acceptance uses actual pages, API, cookies and a dedicated synthetic cabinet.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
import {verifyStrategySavings} from "./strategy_savings_ui.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname),
    "UI acceptance must only use an isolated loopback test server");
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const version=await (await fetch(origin+"/api/v1/version")).json();
const now=new Date(),date=(offset,day=15)=>new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+offset,day)).toISOString().slice(0,10);
const today=now.toISOString().slice(0,10);
const money=amount=>({amount:String(amount),currency:"RUB"});
const results=[];
const password="synthetic UI acceptance password";
const visible=id=>"!document.getElementById("+JSON.stringify(id)+").hidden";
let earlierSavedComparison=null;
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
    const click=selector=>run(selector=>{const target=document.querySelector(selector);if(!target?.getClientRects().length||target.disabled)throw Error("Unavailable control: "+selector);target.click();},selector);
    const tile=key=>run(key=>{const b=document.querySelector(`[data-product-tile="${key}"]`);if(!b?.getClientRects().length)throw Error("Missing tile "+key);if(b.getAttribute("aria-expanded")!=="true")b.click();},key);
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements[name];if(!field)throw Error("Missing field: "+name);
            field.value=value;
            field.dispatchEvent(new Event("input",{bubbles:true}));
            field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        if(!form.checkValidity())throw Error("Invalid fields: "+[...form.querySelectorAll(":invalid")].map(f=>f.name).join(", "));
        form.requestSubmit();
    },selector,values);
    const status=message=>b.wait("document.querySelector('#objects-status').textContent.includes("+JSON.stringify(message)+")",message);
    const login="visual-"+randomUUID().slice(0,12);
    const workspace=visible("object-workspace");
    let header=null,stage="start";
    async function audit(name,selector=null){
        stage=name;
        const path=join(folder,width+"-"+name+".png");
        await b.capture(path,selector);
        const info=await run(()=>{
            // Mortgage links intentionally scroll. Compare the header in document coordinates.
            const rect=element=>{
                const r=element.getBoundingClientRect();
                return [r.x+window.scrollX,r.y+window.scrollY,r.width,r.height].map(n=>Math.round(n*10)/10);
            };
            const main=document.querySelector("main.page"),footer=document.querySelector(".build-info");
            return {
                title:document.querySelector("h1")?.textContent,
                header:[...document.querySelectorAll(".topbar,.topbar .brand,.topbar nav a")].map(rect),
                navigation:document.querySelectorAll('.topbar [aria-current="page"]').length,
                width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,
                overflowing:[...main.querySelectorAll("*")].filter(e=>e.getClientRects().length&&!e.closest(".scroll")&&e.getBoundingClientRect().right>document.documentElement.clientWidth+1).slice(0,12).map(e=>({tag:e.tagName,id:e.id,classes:typeof e.className==="string"?e.className:"svg",width:e.getBoundingClientRect().width})),
                footer:footer?.textContent,
                footerBelow:footer&&main&&footer.getBoundingClientRect().top>=main.getBoundingClientRect().bottom-1,
                errors:[...document.querySelectorAll("[data-error]")].filter(e=>e.getClientRects().length&&e.textContent.trim()).map(e=>e.textContent)
            };
        });
        results.push({viewportWidth:width,name,...info,screenshot:width+"-"+name+".png"});
        assert.equal(info.navigation,1,name+" active navigation");
        assert.equal(info.footer,version.label,name+" build identity");
        assert.ok(info.footerBelow,name+" footer overlaps main");
        assert.ok(info.scrollWidth<=info.width+1,name+" horizontal overflow "+JSON.stringify(info));
        assert.deepEqual(info.errors,[],name+" visible error");
        assert.deepEqual(b.errors,[],name+" uncaught browser error");
        if(header)assert.deepEqual(info.header,header,name+" top bar layout shifted");
        else header=info.header;
        console.log(width+"px "+name+" OK");
    }
    const detail=async(id,label,extra="true")=>{
        await b.navigate(origin+"/cabinet/objects/"+id,workspace+" && document.querySelector('#page-title').textContent==="+JSON.stringify(label)+" && ("+extra+")");
    };
    async function create(kind,label,settings=null){
        const id=randomUUID();
        await api("/objects",{id,kind,label});
        if(settings)await api("/objects/"+id,{revision:1,label,archived:false,settings});
        return id;
    }
    try{
        await b.navigate(origin+"/cabinet",visible("object-access"));
        await audit("01-login");
        await submit("#object-access",{mode:"register",login,password});
        await b.wait(workspace+" && !document.querySelector('#object-recovery-result').hidden","Registration");
        await click("#object-hide-code");
        if(earlierSavedComparison) {
            await assert.rejects(api("/object-strategies/saved/"+earlierSavedComparison),/HTTP 404/);
            assert.deepEqual(await api("/object-strategies/saved"),[]);
        }
        assert.equal(await b.evaluate("document.querySelector('#object-list').children.length"),0);
        assert.ok(await run(()=>!document.querySelector("#empty-objects").hidden
            &&document.querySelector("#empty-object-action > #new-object").getClientRects().length>0
            &&document.querySelector("#cabinet-help").hidden
            &&document.querySelectorAll(".starter-steps li").length===3));
        await audit("02-empty-cabinet");

        const cash=(await api("/accounts",{kind:"cash",label:"Основной счёт",currency:"RUB"})).id;
        const equity=(await api("/accounts",{kind:"equity",label:"Начальный остаток",currency:"RUB"})).id;
        await api("/operations",{id:randomUUID(),happened_on:today,label:"Начальный остаток",entries:[
            {account_id:cash,amount:"150000.01"},{account_id:equity,amount:"-150000.01"}]});
        await click("#new-object");
        await audit("03-create-dialog");
        await click('#object-kinds input[value="cash"]');
        assert.ok(await b.evaluate("document.querySelector('#create-kind-help').textContent.includes('Наличные')"));
        assert.equal((await api("/objects")).objects.length,0);
        await click('#object-kinds input[value="mortgage"]');
        assert.ok(await b.evaluate("document.querySelector('#create-kind-help').textContent.includes('досрочного погашения')"));
        assert.equal(await b.evaluate("document.querySelector('#create-object-form').elements.label.value"),"Ипотека");
        await submit("#create-object-form",{label:"Ипотека квартиры"});
        await b.wait("location.pathname.startsWith('/cabinet/objects/') && "+workspace+" && document.querySelector('#page-title').textContent==='Ипотека квартиры' && document.querySelector('#object-fields [name=principal]')!==null","Create directly opens object settings");
        await tile("terms");
        const loan=(await api("/objects")).objects[0].id;
        assert.equal(await b.evaluate("location.pathname"),"/cabinet/objects/"+loan);
        assert.equal((await api("/objects")).objects.length,1);
        assert.equal((await api("/objects/"+loan)).settings,null);
        const beforeHelp=await api("/export");
        const descriptions=await run(()=>{
            const fields=document.querySelector("#object-form").elements;
            const help=input=>document.getElementById(input.getAttribute("aria-describedby")).textContent;
            const original=help(fields.principal);
            fields.loan_origin.value="statement";
            fields.loan_origin.dispatchEvent(new Event("change",{bubbles:true}));
            return [original,help(fields.principal),help(fields.months),fields.principal.value,fields.months.value];
        });
        assert.match(descriptions[0],/выданная банком/);
        assert.match(descriptions[1],/без ранее начисленных процентов/);
        assert.match(descriptions[2],/Оставшийся срок/);
        assert.deepEqual(descriptions.slice(3),["",""]);
        await audit("04a-mortgage-from-statement");
        await run(()=>{
            const origin=document.querySelector('#object-form [name=loan_origin]');
            origin.value="original";origin.dispatchEvent(new Event("change",{bubbles:true}));
        });
        assert.deepEqual(await api("/export"),beforeHelp);
        await audit("04-mortgage-draft");
        await tile("terms");
        await submit("#object-form",{principal:"3000000",annual_percent:"12",months:"20",
            balance_on:date(-2),first_payment:date(-2)});
        await b.wait("Boolean(document.querySelector('#object-form-status[data-error]')?.textContent)","Invalid contract feedback next to save");
        assert.equal((await api("/objects/"+loan)).settings,null);
        assert.equal(await b.evaluate("document.querySelector('#object-form').elements.principal.value"),"3000000");
        await submit("#object-form",{first_payment:date(-1)});
        await status("Объект сохранён");
        await tile("prepayments");
        await run((on)=>{
            document.querySelector("#loan-prepayments button").click();
            const row=document.querySelector("#loan-prepayments .event-editor");
            const [date,amount,mode,state]=row.querySelectorAll("input,select");
            date.value=on;amount.value="10000";mode.value="срок";state.value="recorded";
            state.dispatchEvent(new Event("change",{bubbles:true}));
        },date(-1,20));
        await submit("#object-form",{});await status("Объект сохранён");
        await audit("05-mortgage-overview");
        const saved=await api("/objects/"+loan);
        assert.equal(saved.settings.loan_origin,"original");
        assert.equal(saved.settings.terms.months,240);
        assert.equal(saved.settings.terms.prepayments[0].status,"recorded");
        const chartHistory=saved.result.history;
        const chosen=chartHistory.forecast_balances.at(-1)[0];
        const expectedChartAmounts=[chartHistory.baseline_balances,chartHistory.forecast_balances].map(rows=>
            rows.filter(([on])=>on<=chosen).at(-1)[1].amount);
        const beforeChart=await api("/export");
        const chartAmounts=await run(on=>{
            const input=document.querySelector("#loan-chart-date");
            input.value=on;input.dispatchEvent(new Event("input",{bubbles:true}));
            return [...document.querySelectorAll(".loan-chart-values strong")].map(e=>e.textContent);
        },chosen);
        const rub=value=>{
            const [whole,fraction=""]=String(value).split(".");
            return whole.replace(/\B(?=(\d{3})+(?!\d))/g,"\u00a0")+","+fraction.padEnd(2,"0")+" ₽";
        };
        assert.deepEqual(chartAmounts,expectedChartAmounts.map(rub));
        assert.deepEqual(await api("/export"),beforeChart);
        await audit("05a-mortgage-balance-comparison");
        await b.capture(join(folder,width+"-05a-loan-chart.png"),".loan-chart");
        await click('#object-result a[href="#loan-prepayments"]');
        assert.equal(await b.evaluate("document.querySelector('#loan-editor').open"),true);
        assert.equal(await b.evaluate("document.querySelectorAll('#loan-prepayments .event-editor').length"),2);
        assert.equal(await b.evaluate("document.activeElement.type"),"date");
        await tile("result");await click('#object-result a[href="#loan-prepayments"]');
        assert.equal(await b.evaluate("document.querySelectorAll('#loan-prepayments .event-editor').length"),2);
        assert.deepEqual((await api("/objects/"+loan)).settings,saved.settings);
        await click("#loan-prepayments .event-editor:last-child button");
        assert.equal(await b.evaluate("document.querySelectorAll('#loan-prepayments .event-editor').length"),1);
        await audit("06-mortgage-terms");
        await b.capture(join(folder,width+"-06-contract-fields.png"),"#object-form");
        await tile("result");await click('#object-result a[href="#object-schedule"]');
        await submit("#schedule-form",{account_id:cash,starts_on:today});
        await status("График связан");
        assert.equal(await run(()=>document.querySelector('#object-result a[href="#object-schedule"]').textContent),"Настроить календарь");
        await tile("result");await click('#object-result a[href="#object-valuation"]');
        await submit("#object-valuation-form",{valued_on:today,amount:saved.result.history.estimated_principal.amount});
        await status("Остаток сохранён");
        assert.ok(await b.evaluate("document.querySelector('#object-valuation-history').textContent.includes('Суммы совпадают')"));
        await audit("07-mortgage-reconciliation");
        await b.capture(join(folder,width+"-07-reconciliation-details.png"),"#object-valuation");

        const deposit=await create("deposit","Вклад",{type:"deposit",terms:{principal:money(500000),
            annual_percent:"15",start:date(-1,1),maturity:date(6,1),payment:"monthly_payout",day_count:"actual_365_fixed"}});
        const savings=await create("savings","Накопительный счёт",{type:"deposit",terms:{principal:money(150000),
            annual_percent:"10",start:date(-1,1),maturity:date(2,1),payment:"monthly_capitalization",day_count:"actual_365_fixed"}});
        await api("/objects/"+deposit+"/schedule",{revision:2,account_id:cash,starts_on:today});
        const property=await create("property","Квартира");
        await api("/objects/"+property+"/valuations",{valued_on:today,value:money("8500000.01")});
        const billId=randomUUID();
        await api("/objects/"+property+"/bills",{id:billId,service:"Электричество",
            period_on:date(0,1),due_on:date(1,10),payer:"owner",account_id:cash,amount:money("1200.01")});
        const income=await create("income","Зарплата"),expense=await create("expense","Повседневные расходы");
        for(const [id,label,amount] of [[income,"Зарплата","95000.01"],[expense,"Продукты","-2500.02"]]){
            await api("/objects/"+id+"/movements",{id:randomUUID(),account_id:cash,date:today,label,amount,kind:"actual",occurrences:1});
        }
        const portfolio=await create("portfolio","Инвестиции");
        const portfolioId=(await api("/objects/"+portfolio+"/portfolio",{portfolio_id:null})).portfolio_id;
        await api("/portfolios",{id:portfolioId,revision:1,label:"Инвестиции",input:{
            as_of:today,trades:[{date:date(-1),account:"Брокер",instrument:"ABC",kind:"buy",quantity:"10",price:money("1234.56"),fee:money("0.01")},
                {date:date(-1),account:"Брокер",instrument:"XYZ",kind:"buy",quantity:"2",price:money(500),fee:money(0)}],
            marks:[{date:today,instrument:"ABC",price:money(1500)}]}});
        const margin=(await api("/objects/"+portfolio+"/margins",{broker_account:"Брокер",currency:"RUB"})).id;
        await api("/objects/"+margin,{revision:1,label:"Маржинальный долг",archived:false,settings:{
            type:"margin",terms:{start:date(-1),end:date(0),currency:"RUB",balances:[{date:date(-1),debt:money(10000)}],
                tariffs:[{effective_from:date(-1),free_limit:money(0),charge_on_excess:false,day_basis:365,charge_weekends:true,
                    tiers:[{from_debt:money(0),charge:{by:"fixed_per_day",value:money(10)}}]}]}}});
        const card=await create("credit_card","Кредитная карта",{type:"manual_debt",currency:"RUB",limit:"100000",
            annual_percent:"20",minimum_payment:"1000",due_on:date(1)});
        const installment=await create("installment","Рассрочка",{type:"manual_debt",currency:"RUB",limit:"50000",minimum_payment:"5000",due_on:date(1)});
        const cashObject=await create("cash","Наличные");
        const archivedLabel="Архивный объект с длинным названием для проверки переноса строки на экране телефона";
        const archived=await create("other",archivedLabel);
        await api("/objects/"+archived,{revision:1,label:archivedLabel,archived:true,settings:null});
        const family=(await api("/people",{label:"Член семьи"})).id;
        const self=(await api("/people")).find(person=>person.is_self).id;
        await detail(property,"Квартира",visible("ownership-panel"));await tile("manage");
        assert.ok(await b.evaluate("document.querySelector('#ownership-current').textContent.includes('Я 100%')"));
        await click("#ownership-editor > summary");
        const ownerFields={effective_on:today,contract_person_id:self,flow_person_id:family,
            ["share_"+self]:"49,99",["share_"+family]:"50"};
        await submit("#ownership-form",ownerFields);
        await b.wait("document.querySelector('#ownership-status[data-error]')?.textContent.includes('100%')","Ownership total rejected");
        assert.equal((await api("/objects/"+property)).ownership.length,1);
        await submit("#ownership-form",{["share_"+self]:"50"});
        const ownershipSaved="document.querySelector('#ownership-status').textContent==='Распределение сохранено.'";
        await b.wait(ownershipSaved,"Ownership split saved");
        assert.deepEqual(await run(()=>[...document.querySelectorAll("#ownership-current strong")].map(node=>node.textContent).slice(1)),["Я","Член семьи"]);
        await click("#ownership-editor > summary");
        const nextOwnership=date(2);
        await submit("#ownership-form",{effective_on:nextOwnership,["share_"+self]:"70",["share_"+family]:"30",flow_person_id:self});
        await b.wait(ownershipSaved,"Future ownership saved");
        assert.ok(await b.evaluate("document.querySelector('#ownership-current').textContent.includes('Я 50%')"));
        assert.ok(await run(on=>document.querySelector('#ownership-current').textContent.includes("Следующее распределение с "+on),
            nextOwnership.split("-").reverse().join(".")));
        await click("#ownership-history-panel > summary");
        assert.ok(await b.evaluate("document.querySelector('#ownership-history').textContent.includes('Я 70%')"));
        assert.equal((await api("/accounts")).find(item=>item.id===cash).person_id,self);
        await audit("07-ownership-current-and-scheduled");
        await b.capture(join(folder,width+"-07-ownership.png"),"#ownership-panel");
        await b.navigate(origin+"/cabinet",workspace);
        const overview=await run((draft,archived,property,credit)=>{
            const card=id=>document.querySelector('#object-list a[href="/cabinet/objects/'+id+'"]');
            const tabs=[...document.querySelectorAll('#cabinet-views a')];
            return {
                rows:new Set(tabs.map(tab=>tab.offsetTop)).size,
                active:tabs.filter(tab=>tab.hasAttribute('aria-current')).map(tab=>tab.dataset.view),
                tapHeight:Math.min(...tabs.map(tab=>tab.getBoundingClientRect().height)),
                logoutInHeading:document.querySelector('.objects-heading > #object-logout')?.hidden===false,
                archivedLabel:card(archived).querySelector('strong').textContent,
                archivedState:card(archived).querySelector('.object-card-state')?.textContent,
                draftState:card(draft).querySelector('.object-card-state')?.textContent,
                propertyState:Boolean(card(property).querySelector('.object-card-state')),
                propertyValue:card(property).querySelector('.object-card-fact strong').textContent,
                creditType:card(credit).querySelector('.object-card-type').textContent,
                creditValue:card(credit).querySelector('.object-card-missing').textContent,
                cardsFit:[...document.querySelectorAll('#object-list a')].every(item=>item.scrollWidth<=item.clientWidth+1),
            };
        },cashObject,archived,property,card);
        assert.ok(overview.rows<=(width===375?2:1),`${width}px cabinet tabs take too many rows`);
        assert.ok(overview.tapHeight>=(width===375?44:40));
        assert.deepEqual(overview.active,["objects"]);
        assert.equal(overview.archivedLabel,archivedLabel);
        assert.equal(overview.archivedState,"В архиве");
        assert.equal(overview.draftState,"Не настроен");
        assert.equal(overview.propertyValue,"8\u00a0500\u00a0000,01 ₽");
        assert.equal(overview.propertyState,false);
        assert.equal(overview.creditType,"");
        assert.equal(overview.creditValue,"Не указана");
        assert.ok(overview.logoutInHeading&&overview.cardsFit);
        assert.ok(await run(()=>document.querySelector("#empty-objects").hidden
            &&!document.querySelector("#cabinet-help").hidden
            &&document.querySelector("#object-list-heading > #new-object").getClientRects().length>0));
        await click("#cabinet-help summary");
        assert.ok(await b.evaluate("document.querySelector('#cabinet-help').open"));
        await click("#cabinet-help summary");
        await audit("08-object-list");
        await detail(expense,"Повседневные расходы",visible("object-movements"));await tile("movements");
        await submit("#object-movement-form",{date:today,direction:"out",kind:"actual",account_id:cash,
            amount:"300.01",label:"Частичная оплата электричества"});
        await status("Движение записано.");
        const payment=(await api("/operations")).find(row=>row.label==="Частичная оплата электричества");
        const bill=(await api("/objects/"+property+"/bills")).find(row=>row.id===billId);
        const planSelector="#plan-"+bill.plan_id;
        const billPaymentLink='#property-bill-rows a[href="/cabinet/ledger'+planSelector+'"]';
        await detail(property,"Квартира","Boolean(document.querySelector("+JSON.stringify(billPaymentLink)+"))");
        await tile("bills");await click(billPaymentLink);
        await b.wait("document.activeElement.id==="+JSON.stringify(planSelector.slice(1)),"Receipt opens its own plan in the ledger");
        assert.equal(await b.evaluate("document.querySelectorAll('.plan-match').length"),0);
        await click(planSelector+" button");
        await b.wait("Boolean(document.querySelector("+JSON.stringify(planSelector+" .plan-match")+" ))","Receipt payment candidates loaded");
        assert.equal(await run(selector=>getComputedStyle(document.querySelector(selector+" form button[type=submit]")).whiteSpace,planSelector),"nowrap");
        assert.ok(await run((selector,id)=>[...document.querySelector(selector+" select").options].some(option=>option.value===id
                && option.textContent.startsWith("Частичная оплата электричества")),planSelector,payment.id));
        await submit(planSelector+" form",{operation_id:payment.id,amount:"300.01"});
        await b.wait("document.querySelector('#cabinet-status').textContent.includes('Операция связана с планом.')","Partial payment matched");
        assert.equal(await b.evaluate("document.querySelector("+JSON.stringify(planSelector)+").cells[1].textContent"),"900.00 RUB");
        const partial=(await api("/plans")).find(row=>row.id===bill.plan_id);
        assert.equal(partial.matched,"300.01");
        assert.equal(partial.remaining,"900.00");
        await audit("08-bill-partial-payment");
        await b.capture(join(folder,width+"-08-linked-plan.png"),planSelector);
        await b.navigate(origin+"/cabinet",workspace);
        for(const view of ["summary","calendar","settings"]){
            await click('#cabinet-views [data-view="'+view+'"]');
            await b.wait(visible("cabinet-view-"+view),view);
            await audit("09-"+view);
            if(view==="summary"){
                await submit("#object-summary-form",{currency:"RUB"});
                await b.wait("document.querySelector('#object-capital-totals h3')?.textContent==='Сводка в RUB'","Reporting currency");
                assert.equal(await b.evaluate("document.querySelectorAll('#object-capital-totals .capital-card').length"),0);
                await audit("09-summary-currency");
                const share=async id=>(await api("/summary?date="+today+"&person_id="+id)).details
                    .find(item=>item.id===property).allocated.amount;
                assert.deepEqual([await share(self),await share(family)].sort(),["4250000.00","4250000.01"]);
                await submit("#object-summary-form",{person_id:family});
                await b.wait("document.querySelector('#object-capital-rows').textContent.includes('4\u00a0250\u00a0000,0')","Family's allocated property");
                await audit("09-summary-family-member");
            }
            if(view==="calendar"){
                await click("#calendar-actual > summary");
                await b.wait("document.querySelector('#calendar-actual-rows').rows.length===4","Load actual calendar entries");
                await click("#calendar-actual-add");
                await b.wait(visible("calendar-actual-editor"),"Open activity editor");
                await submit("#calendar-actual-editor",{object_id:income,account_id:cash,date:today,amount:"2",label:"Запись через календарь"});
                await status("Операция записана.");
                await run(()=>{
                    const row=[...document.querySelector("#calendar-actual-rows").rows].find(row=>row.textContent.includes("Запись через календарь"));
                    row.querySelector("button").click();
                });
                await b.wait(visible("calendar-actual-editor"),"Open correction from calendar");
                await submit("#calendar-actual-editor",{amount:"7"});
                await status("Исправление сохранено.");
                const forecast=(await api("/calendar?as_of="+today+"&through="+date(2))).forecast;
                assert.equal(forecast.days.flatMap(day=>day.events).find(event=>event.label.includes("Электричество")).amount.amount,"900.00");
                await audit("09-calendar-actual");
            }
        }
        const strategySettings=await api("/objects/"+loan);
        const existingCash=await api("/accounts");
        const financialExport=await api("/export");
        const strategyInput={loan,deposit,account:cash,horizon:date(2),allocation:"15000",reserve:"100000"};
        await click('#cabinet-views [data-view="scenarios"]');
        await b.wait(visible("object-strategy-form"),"Saved object scenario options");
        await submit("#object-strategy-form",strategyInput);
        await b.wait(visible("object-strategy-result"),"Saved object comparison");
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-rows').rows.length"),4);
        assert.deepEqual(await api("/objects/"+loan),strategySettings);
        assert.deepEqual(await api("/accounts"),existingCash);
        assert.deepEqual(await api("/export"),financialExport);
        await submit("#object-strategy-form",{save_label:"Ипотека или вклад"});
        await b.wait("document.querySelector('#object-strategy-message').textContent.includes('Расчёт сохранён')","Save scenario snapshot");
        const savedComparison=(await api("/object-strategies/saved"))[0];
        earlierSavedComparison=savedComparison.id;
        assert.equal(savedComparison.label,"Ипотека или вклад");
        const replay=await api("/object-strategies",{...strategyInput,save_id:savedComparison.id,save_label:savedComparison.label});
        assert.equal(replay.saved_id,savedComparison.id);
        assert.equal((await api("/object-strategies/saved")).length,1);
        const stored=await api("/object-strategies/saved/"+savedComparison.id);
        assert.deepEqual(stored.result.variants,replay.variants);
        assert.equal(stored.result.opening.amount,"242206.99");
        const payments=new Set(financialExport.object_plans.filter(row=>row.object_id===loan&&row.generated).map(row=>row.plan_id));
        const installments=financialExport.plans.filter(row=>payments.has(row.id)
            &&row.due_on>today&&row.due_on<=strategyInput.horizon).sort((a,b)=>a.due_on.localeCompare(b.due_on));
        assert.ok(installments.length>0);
        const scheduled=stored.result.variants.find(row=>row.strategy==="baseline").forecast.days.flatMap(day=>day.events);
        assert.deepEqual(scheduled.filter(event=>event.label==="Платёж по кредиту").map(event=>[event.date,event.amount.amount]),
            installments.map(row=>[row.due_on,row.amount.slice(1)]));
        for(const row of stored.result.variants){
            const events=row.forecast.days.flatMap(day=>day.events);
            assert.deepEqual(events.filter(event=>event.label.includes("Электричество")).map(event=>event.amount.amount),["900.00"]);
        }
        await assert.rejects(api("/object-strategies",{...strategyInput,loan:randomUUID()}),/HTTP 404/);
        await assert.rejects(api("/object-strategies",{...strategyInput,account:equity}),/HTTP 422/);
        const depositBefore=await api("/objects/"+deposit);
        await api("/objects/"+deposit,{revision:depositBefore.revision,label:depositBefore.label,archived:false,
            settings:{...depositBefore.settings,terms:{...depositBefore.settings.terms,annual_percent:"24"}}});
        const recalculated=await api("/object-strategies",strategyInput);
        assert.equal(recalculated.opening.amount,stored.result.opening.amount);
        assert.notDeepEqual(recalculated.variants,stored.result.variants);
        assert.deepEqual(await api("/object-strategies/saved/"+savedComparison.id),
            {...stored,object_source_state:"changed"});
        await click("#object-strategy-history > summary");
        await b.wait("document.querySelector('#object-strategy-history-list button')!==null","List saved scenarios");
        await click("#object-strategy-history-list button");
        await b.wait("document.querySelector('#object-strategy-period').textContent.startsWith('Ипотека или вклад')","Open saved comparison");
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-form').elements.save_label.value"),"");
        await audit("09-object-scenarios");
        for(const [id,label,name,ready] of [
            [deposit,"Вклад","10-deposit",visible("object-result")],
            [savings,"Накопительный счёт","11-savings",visible("object-result")],
            [portfolio,"Инвестиции","12-portfolio",visible("object-portfolio")],
            [margin,"Маржинальный долг","13-margin",visible("object-result")],
            [property,"Квартира","14-property",visible("property-bills")],
            [income,"Зарплата","15-income",visible("object-movements")],
            [expense,"Повседневные расходы","16-expense",visible("object-movements")],
            [card,"Кредитная карта","17-card",visible("object-result")],
            [installment,"Рассрочка","18-installment",visible("object-result")],
            [cashObject,"Наличные","19-cash-draft",visible("cash-account-unlinked")]
        ]){
            await detail(id,label,ready);
            await tile(id===portfolio?"portfolio":id===property?"bills":id===income||id===expense?"movements":id===cashObject?"cash":"result");
            await audit(name);
            if(id===deposit){
                await click('#object-result a[href="#object-form"]');
                const beforeTerms=await api("/export");
                const explanations=await run(()=>{
                    const input=document.querySelector('#object-form [name=payment]');
                    const help=document.getElementById(input.getAttribute("aria-describedby"));
                    const payout=help.textContent;
                    input.value="monthly_capitalization";input.dispatchEvent(new Event("change",{bubbles:true}));
                    return [payout,help.textContent];
                });
                assert.match(explanations[0],/не увеличивается/);
                assert.match(explanations[1],/на них тоже/);
                assert.deepEqual(await api("/export"),beforeTerms);
                await audit("10a-deposit-payment-help");
            }
            if(id===portfolio){
                assert.ok(await b.evaluate("document.querySelector('#object-portfolio-value .scroll').scrollWidth >= document.querySelector('#object-portfolio-value .scroll').clientWidth"),"Positions table present");
                if(width===375)assert.ok(await b.evaluate("document.querySelector('#object-portfolio-value .scroll').scrollWidth > document.querySelector('#object-portfolio-value .scroll').clientWidth"),"Wide positions table scrolls internally");
                await b.capture(join(folder,width+"-12-positions.png"),"#object-portfolio-value details");
                const brokerCash=(await api("/accounts",{kind:"cash",label:"Деньги у брокера",currency:"RUB"})).id;
                await api("/operations",{id:randomUUID(),happened_on:date(-2,1),label:"Пополнение брокерского счёта",entries:[
                    {account_id:brokerCash,amount:"13000"},{account_id:equity,amount:"-13000"}]});
                await tile("portfolio-trades");
                const fundingOption='#portfolio-reconciliation select[name=cash_account_id] option[value="'+brokerCash+'"]';
                await b.wait("Boolean(document.querySelector("+JSON.stringify(fundingOption)+"))","Dedicated cash account appears in portfolio");
                await run(account=>{
                    const select=document.querySelector("#portfolio-reconciliation select[name=cash_account_id]");
                    select.value=account;
                    select.dispatchEvent(new Event("change",{bubbles:true}));
                    [...document.querySelectorAll("#portfolio-reconciliation button")].find(button=>button.textContent==="Провести за собственные средства").click();
                },brokerCash);
                await b.wait("document.querySelector('#portfolio-reconciliation [role=status]').textContent.includes('Проведено: Покупка · ABC')","Purchase reaches the ledger");
                assert.equal((await api("/accounts")).find(row=>row.id===brokerCash).balance,"654.39");
                await audit("12-portfolio-posted");
                await b.capture(join(folder,width+"-12-posted-details.png"),"#portfolio-reconciliation");
                const revision=(await api("/portfolios/"+portfolioId)).revision;
                const confirmation=await run(()=>{
                    let message;
                    window.confirm=text=>{message=text;return true;};
                    [...document.querySelectorAll("#portfolio-reconciliation button")].find(button=>button.textContent==="Сторнировать и удалить сделку").click();
                    return message;
                });
                assert.match(confirmation,/История проводок сохранится/);
                await b.wait("!document.querySelector('#object-workspace').hidden && document.querySelector('#portfolio-reconciliation').open && !document.querySelector('#object-portfolio-value').textContent.includes('ABC')","Portfolio refreshed after reversal");
                const reversed=await api("/portfolios/"+portfolioId);
                assert.equal(reversed.revision,revision+1);
                assert.deepEqual(reversed.input.trades.map(trade=>trade.instrument),["XYZ"]);
                assert.equal((await api("/accounts")).find(row=>row.id===brokerCash).balance,"13000.00");
            }
            if(id===property){
                await b.wait("document.querySelector('#property-bill-rows').textContent.includes('900,00')","Remaining amount on the receipt");
                assert.ok(await b.evaluate("document.querySelector('#property-bill-rows').textContent.includes('Изменение защищено')"));
                await click("#bill-add");await audit("14-property-bill-editor");
                await b.capture(join(folder,width+"-14-bill-entry-fields.png"),"#bill-editor");
            }
            if(id===cashObject){
                await submit("#cash-account-connect",{account_id:cash});
                await status("Счёт подключён");
                assert.equal(await b.evaluate("document.querySelector('#cash-account-balance').textContent"),"242\u00a0206,99 ₽");
                assert.equal(await b.evaluate("document.querySelector('#cash-account-history').rows.length"),5);
                assert.equal(await b.evaluate("new URL(document.querySelector('#cash-account-actions [data-cash-movement=out]').href).searchParams.get('account_id')"),cash);
                await audit("19-cash-linked");
            }
            if(id===income){
                await run(()=>{
                    const row=[...document.querySelector("#object-movement-rows").rows].find(row=>row.textContent.includes("Зарплата"));
                    row.querySelector("button").click();
                });
                await b.wait(visible("object-movement-cancel"),"Edit posted movement");
                await submit("#object-movement-form",{label:"Зарплата по ведомости"});
                await status("Исправление сохранено.");
                await run(()=>{
                    const row=[...document.querySelector("#object-movement-rows").rows].find(row=>row.textContent.includes("Зарплата по ведомости"));
                    row.querySelector("summary").click();
                });
                await b.wait("[...document.querySelectorAll('#object-movement-rows details p')].some(p=>p.textContent.includes('Зарплата'))","Correction history");
                await audit("15-income-corrected");
            }
        }
        await b.navigate(origin+"/cabinet/ledger",visible("workspace"));
        const exported=await b.evaluate(`(async()=>{
            const link=document.querySelector('#workspace a[href$="/export"]');
            const response=await fetch(link.href);
            if(!response.ok)throw Error("Export HTTP "+response.status);
            return response.json();
        })()`);
        assert.equal(exported.plan_matches.filter(row=>row.plan_id===bill.plan_id&&row.operation_id===payment.id).length,1);
        const exportedStrategy=exported.object_strategies.find(row=>row.id===savedComparison.id);
        assert.deepEqual(exportedStrategy.snapshot.object_revisions,{loan:strategySettings.revision,deposit:depositBefore.revision});
        assert.equal(exportedStrategy.snapshot.deposit_template.annual_percent,"15");
        await audit("20-ledger");
        await b.navigate(origin+"/");await audit("21-strategies");
        await b.navigate(origin+"/tools");await audit("22-calculators");
        await b.navigate(origin+"/cabinet",workspace);
        await click("#object-logout");
        await b.wait(visible("object-access")+" && document.querySelector('#object-logout').hidden && document.querySelector('#object-list').children.length===0","Logout");
        await audit("23-logout");
        await submit("#object-access",{mode:"login",login,password});
        await b.wait(workspace+" && document.querySelector('#object-list').children.length>=10","Login again");
        assert.deepEqual(await api("/object-strategies/saved/"+savedComparison.id),
            {...stored,object_source_state:"changed"});
        assert.equal((await api("/accounts")).find(row=>row.id===cash).balance,"242206.99");
        await audit("24-returning-user");
        const loanPayment=(await api("/objects/"+expense+"/movements",{id:randomUUID(),account_id:cash,date:today,
            amount:"-0.01",kind:"actual",label:"Ранняя выплата по кредиту"})).ids[0];
        await api("/plans/"+installments[0].id+"/match",{operation_id:loanPayment,amount:"0.01"});
        await assert.rejects(api("/object-strategies",strategyInput),/HTTP 422 .*сопоставленные платежи/);
        assert.deepEqual(await api("/object-strategies/saved/"+savedComparison.id),
            {...stored,object_source_state:"changed"});
        const foreignCash=(await api("/accounts",{kind:"cash",label:"Резерв USD",currency:"USD"})).id;
        const foreignEquity=(await api("/accounts",{kind:"equity",label:"Начальный остаток USD",currency:"USD"})).id;
        await api("/operations",{id:randomUUID(),happened_on:today,label:"Доллары на отдельном счёте",entries:[
            {account_id:foreignCash,amount:"1.01"},{account_id:foreignEquity,amount:"-1.01"}]});
        await click('#cabinet-views [data-view="summary"]');
        await b.wait(visible("cabinet-view-summary"),"Open summary after login");
        await submit("#object-summary-form",{date:today,currency:"RUB",person_id:""});
        await b.wait("document.querySelector('#object-capital-totals').textContent.includes('Нет курса для USD')","Missing USD rate visible");
        assert.equal(await b.evaluate("document.querySelectorAll('#object-capital-totals .capital-card').length"),2);
        await audit("25-summary-missing-rate");
        const days=n=>new Date(Date.parse(today+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);
        const displayDate=iso=>iso.split("-").reverse().join(".");
        for(const [offset,label,amount] of [[1,"Поступление USD","1.00"],
            [2,"Платёж USD","-2.02"],[2,"Комиссия USD","-0.01"],[2,"Расход USD","-0.03"]]){
            await api("/plans",{account_id:foreignCash,due_on:days(offset),label,amount});
        }
        await click('#cabinet-views [data-view="calendar"]');
        await b.wait(visible("cabinet-view-calendar"),"Open forecast");
        await click('.calendar-filters > summary');
        // Keep the custom end date distinct from the month-end presets.
        const calendarThrough=days(4).endsWith("-01")?days(4):days(3);
        await submit("#object-calendar-form",{as_of:today,through:calendarThrough,person_id:""});
        const period=displayDate(today)+" — "+displayDate(calendarThrough);
        await b.wait("document.querySelector('.calendar-heading p').textContent.includes("+JSON.stringify(period)+")","Applied forecast dates");
        assert.equal(await b.evaluate("document.querySelectorAll('.calendar-presets [aria-pressed=true]').length"),0);
        const usdSelector='.calendar-forecast[data-currency="USD"]';
        const usd=await run(selector=>{
            const card=document.querySelector(selector);
            return {risk:card.querySelector(".calendar-risk").textContent,day:card.querySelector(".calendar-next-payment > p").textContent,
                payments:[...card.querySelectorAll(".calendar-payment-line")].map(row=>row.textContent).sort(),
                additional:card.querySelector(".calendar-next-payment details").open, closing:card.querySelectorAll(".capital-metrics strong")[1].textContent};
        },usdSelector);
        assert.deepEqual(usd,{risk:"Дефицит возможен с "+displayDate(days(2)),day:"Ближайшие платежи · "+displayDate(days(2)),
            payments:["Комиссия USD−0,01 $","Платёж USD−2,02 $","Расход USD−0,03 $"],additional:false,closing:"-0,05 $"});
        const usdRisk=await run(selector=>document.querySelector(selector+" .calendar-account-risk").textContent,usdSelector);
        assert.ok(usdRisk.includes("Нехватка 0,05 $")&&usdRisk.includes(displayDate(days(2))));
        await click(usdSelector+' .calendar-next-payment details > summary');
        assert.equal(await run(selector=>document.querySelector(selector+" .calendar-next-payment details").open,usdSelector),true);
        await click('.calendar-filters > summary');
        await audit("25-calendar-next-payment-and-risk");
        await b.capture(join(folder,width+"-25-calendar-usd.png"),usdSelector);
        await click('.calendar-presets [data-calendar-months="12"]');
        await b.wait("document.querySelector('.calendar-presets [data-calendar-months=\"12\"]').getAttribute('aria-pressed')==='true'","Applied calendar preset");
        await click('.calendar-filters > summary');
        await submit("#object-calendar-form",{person_id:family,as_of:today,through:calendarThrough});
        await b.wait("document.querySelector('.calendar-heading p').textContent.includes('Член семьи')","Applied calendar participant");
        assert.equal(await run(selector=>!!document.querySelector(selector),usdSelector),false);
        // One independent budget, two debts and two new placement templates.
        const groupCash=(await api("/accounts",{kind:"cash",label:"Счёт для сравнения",currency:"RUB"})).id;
        await api("/operations",{id:randomUUID(),happened_on:today,label:"Бюджет сравнения",entries:[
            {account_id:groupCash,amount:"1000.00"},{account_id:equity,amount:"-1000.00"}]});
        const firstPayment=days(30);
        async function groupLoan(label,amount,bound=groupCash){
            const id=await create("loan",label,{type:"dated_loan",balance_on:today,loan_origin:"original",
                terms:{principal:money(amount),annual_percent:"0",issued_on:today,first_payment:firstPayment,
                    months:12,kind:"annuity",day_count:"actual_365_fixed"}});
            await api("/objects/"+id+"/schedule",{revision:2,account_id:bound,starts_on:today});
            return id;
        }
        const firstLoan=await groupLoan("Первый кредит",1200), secondLoan=await groupLoan("Второй кредит",600);
        const firstDeposit=await create("deposit","Вклад А",{type:"deposit",terms:{principal:money(1),
            annual_percent:"0",start:today,maturity:days(180),payment:"at_maturity",day_count:"actual_365_fixed"}});
        const secondDeposit=await create("deposit","Вклад Б",{type:"deposit",terms:{principal:money(1),
            annual_percent:"0",start:today,maturity:days(200),payment:"monthly_capitalization",day_count:"actual_365_fixed"}});
        await api("/plans",{account_id:groupCash,due_on:days(20),label:"Общий расход сравнения",amount:"-350.00"});
        const groupInput={loan:firstLoan,deposit:firstDeposit,account:groupCash,extra_loans:[secondLoan],
            extra_deposits:[secondDeposit],horizon:firstPayment,allocation:"200",reserve:"50"};
        const groupBefore=await api("/export");
        const groupResult=await api("/object-strategies",groupInput);
        const cents=money=>BigInt(String(money.amount).split(".")[0])*100n+
            BigInt((String(money.amount).split(".")[1]??"").padEnd(2,"0"))*(String(money.amount).startsWith("-")?-1n:1n);
        assert.equal(groupResult.calculation_version,"saved-strategy-v2");
        assert.deepEqual(groupResult.scope,{loan_count:2,deposit_template_count:2});
        assert.equal(groupResult.variants.length,7);
        const baseline=groupResult.variants[0], reduced=groupResult.variants.find(v=>v.strategy==="reduce_term"&&v.target.id===secondLoan);
        assert.equal(cents(baseline.cash),50000n);
        assert.equal(cents(baseline.debt),165000n);
        assert.equal(cents(reduced.cash),30000n);
        assert.equal(cents(reduced.debt),145000n);
        assert.deepEqual(groupResult.variants.filter(v=>v.strategy==="deposit").map(v=>v.target.id),[firstDeposit,secondDeposit]);
        for(const row of groupResult.variants){
            assert.equal(cents(row.net),-115000n);
            const events=row.forecast.days.flatMap(day=>day.events);
            assert.equal(events.filter(e=>e.label==="Общий расход сравнения").length,1);
            assert.equal(events.filter(e=>e.label==="Платёж по кредиту").length,2);
        }
        await assert.rejects(api("/object-strategies",{...groupInput,extra_loans:[firstLoan]}),/HTTP 422/);
        await assert.rejects(api("/object-strategies",{...groupInput,extra_deposits:[firstDeposit]}),/HTTP 422/);
        await assert.rejects(api("/object-strategies",{...groupInput,extra_loans:[randomUUID()]}),/HTTP 404/);
        await assert.rejects(api("/object-strategies",{...groupInput,extra_loans:[loan]}),/HTTP 422/);
        assert.deepEqual(await api("/export"),groupBefore);

        await b.navigate(origin+"/cabinet",workspace);
        await click('#cabinet-views [data-view="scenarios"]');
        await b.wait(visible("object-strategy-form"),"Group strategy options");
        await run((primary,template,account)=>{
            const f=document.querySelector("#object-strategy-form").elements;
            f.loan.value=primary;f.loan.dispatchEvent(new Event("change",{bubbles:true}));
            f.account.value=account;f.account.dispatchEvent(new Event("change",{bubbles:true}));
            f.deposit.value=template;f.deposit.dispatchEvent(new Event("change",{bubbles:true}));
        },firstLoan,firstDeposit,groupCash);
        await click("#object-strategy-alternatives > summary");
        await click('input[name="extra_loans"][value="'+secondLoan+'"]');
        await click('input[name="extra_deposits"][value="'+secondDeposit+'"]');
        await submit("#object-strategy-form",{horizon:firstPayment,allocation:"200",reserve:"50"});
        await b.wait(visible("object-strategy-result")+" && document.querySelector('#object-strategy-rows').rows.length===7","Seven comparable variants");
        assert.ok(await b.evaluate("document.querySelector('#object-strategy-rows').textContent.includes('Сократить срок · Второй кредит')"));
        assert.ok(await b.evaluate("document.querySelector('#object-strategy-rows').textContent.includes('Открыть вклад · Вклад Б')"));
        assert.deepEqual(await api("/export"),groupBefore);
        await audit("26-group-strategies");
        await audit("26a-group-strategy-result","#object-strategy-summary");
        await submit("#object-strategy-form",{save_label:"Сравнение двух кредитов и вкладов"});
        await b.wait("document.querySelector('#object-strategy-message').textContent.includes('Расчёт сохранён')","Saved grouped scenario");
        const groupSaved=(await api("/object-strategies/saved")).find(row=>row.label==="Сравнение двух кредитов и вкладов");
        const groupSnapshot=await api("/object-strategies/saved/"+groupSaved.id);
        assert.deepEqual(groupSnapshot.selection.extra_loans,[secondLoan]);
        assert.deepEqual(groupSnapshot.selection.extra_deposits,[secondDeposit]);
        assert.deepEqual(groupSnapshot.result.variants,groupResult.variants);
        const exportedGroup=(await api("/export")).object_strategies.find(row=>row.id===groupSaved.id);
        assert.equal(exportedGroup.snapshot.extra_loans.length,1);
        assert.equal(exportedGroup.snapshot.extra_deposits.length,1);
        assert.equal(exportedGroup.snapshot.object_revisions.extra_loans[0].id,secondLoan);
        const beforeRename=await api("/objects/"+secondLoan);
        await api("/objects/"+secondLoan,{revision:beforeRename.revision,label:"Переименованный кредит",archived:false,settings:beforeRename.settings});
        assert.deepEqual(await api("/object-strategies/saved/"+groupSaved.id),{...groupSnapshot,object_source_state:"changed"});
        await b.navigate(origin+"/cabinet",workspace);
        await click('#cabinet-views [data-view="scenarios"]');
        await b.wait(visible("object-strategy-form"),"Reload saved group");
        await click("#object-strategy-history > summary");
        await b.wait("[...document.querySelectorAll('#object-strategy-history-list button')].some(b=>b.textContent.includes('Сравнение двух кредитов и вкладов'))","Saved group history");
        await run(()=>[...document.querySelectorAll("#object-strategy-history-list button")].find(b=>b.textContent.includes("Сравнение двух кредитов и вкладов")).click());
        await b.wait("document.querySelector('#object-strategy-period').textContent.startsWith('Сравнение двух кредитов и вкладов')","Historical result opens");
        assert.ok(await b.evaluate("document.querySelector('#object-strategy-rows').textContent.includes('Сократить срок · Второй кредит')"));
        assert.ok(await b.evaluate("document.querySelector('input[name=extra_loans]:checked')!==null"));
        assert.ok(await b.evaluate("document.querySelector('input[name=extra_deposits]:checked')!==null"));
        await audit("27-group-history");
        const renamed=await api("/objects/"+secondLoan);
        await assert.rejects(api("/objects/"+secondLoan,{revision:renamed.revision,label:renamed.label,archived:true,settings:renamed.settings}),/HTTP 422/);
        const template=await api("/objects/"+secondDeposit);
        await api("/objects/"+secondDeposit,{revision:template.revision,label:template.label,archived:true,settings:template.settings});
        await b.navigate(origin+"/cabinet",workspace);
        await click('#cabinet-views [data-view="scenarios"]');
        await b.wait(visible("object-strategy-form"),"Group choices after archive");
        await click("#object-strategy-history > summary");
        await b.wait("[...document.querySelectorAll('#object-strategy-history-list button')].some(b=>b.textContent.includes('Сравнение двух кредитов и вкладов'))","Archived group history");
        await run(()=>[...document.querySelectorAll("#object-strategy-history-list button")].find(b=>b.textContent.includes("Сравнение двух кредитов и вкладов")).click());
        await b.wait("document.querySelector('#object-strategy-message').textContent.includes('Выберите набор заново')","Incomplete historical selection warning");
        assert.ok(await b.evaluate("!document.querySelector('#object-strategy-form').checkValidity()"));
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-rows').rows.length"),7);
        assert.deepEqual(await api("/object-strategies/saved/"+groupSaved.id),{...groupSnapshot,object_source_state:"unavailable"});
        await audit("28-group-archived-history");
        // A solvent aggregate must not hide an insolvent payment account.
        const funding=(await api("/accounts",{kind:"cash",label:"Источник решения",currency:"RUB"})).id;
        const paymentAccount=(await api("/accounts",{kind:"cash",label:"Счёт платежей",currency:"RUB"})).id;
        await api("/operations",{id:randomUUID(),happened_on:today,label:"Два независимых остатка",entries:[
            {account_id:funding,amount:"1000.00"},{account_id:paymentAccount,amount:"100.00"},{account_id:equity,amount:"-1100.00"}]});
        const fundingLoan=await groupLoan("Кредит со счёта решения",1200,funding);
        const paymentLoan=await groupLoan("Кредит со счёта платежей",600,paymentAccount);
        const deadline=days(10);
        await api("/plans",{account_id:paymentAccount,due_on:deadline,label:"Расход со второго счёта",amount:"-150.00"});
        const scopedInput={loan:fundingLoan,deposit:firstDeposit,account:funding,extra_accounts:[paymentAccount],
            extra_loans:[paymentLoan],horizon:firstPayment,allocation:"200",reserve:"50"};
        const otherPerson=(await api("/people",{label:"Другой владелец"})).id;
        const otherCash=(await api("/accounts",{kind:"cash",label:"Деньги другого человека",currency:"RUB",person_id:otherPerson})).id;
        const scopeBefore=await api("/export");
        const scoped=await api("/object-strategies",scopedInput);
        assert.equal(scoped.calculation_version,"saved-strategy-v3");
        assert.deepEqual(scoped.accounts.map(a=>a.id),[funding,paymentAccount]);
        assert.equal(scoped.variants.length,6);
        const normal=scoped.variants[0], prepay=scoped.variants.find(v=>v.strategy==="reduce_term"&&v.target.id===paymentLoan);
        assert.equal(cents(normal.cash),80000n);
        assert.equal(cents(normal.debt),165000n);
        assert.equal(cents(normal.net),-85000n);
        assert.deepEqual(normal.forecast.first_shortfall,{});
        assert.equal(normal.account_forecasts[1].first_shortfall.RUB,deadline);
        assert.equal(cents(normal.account_forecasts[0].closing.RUB),90000n);
        assert.equal(cents(normal.account_forecasts[1].closing.RUB),-10000n);
        assert.equal(cents(prepay.account_forecasts[0].closing.RUB),70000n);
        assert.equal(cents(prepay.account_forecasts[1].closing.RUB),-10000n);
        assert.equal(cents(prepay.debt),145000n);
        assert.equal(cents(prepay.net),-85000n);
        for(const row of scoped.variants){
            const events=row.account_forecasts.flatMap(account=>account.days.flatMap(day=>day.events));
            assert.equal(events.filter(e=>e.label==="Расход со второго счёта").length,1);
            assert.equal(events.filter(e=>e.label==="Платёж по кредиту").length,2);
            assert.equal(cents(row.cash),row.account_forecasts.reduce((total,account)=>total+cents(account.closing.RUB),0n));
        }
        await assert.rejects(api("/object-strategies",{...scopedInput,extra_accounts:[]}),/HTTP 422/);
        await assert.rejects(api("/object-strategies",{...scopedInput,extra_accounts:[paymentAccount,funding]}),/HTTP 422/);
        await assert.rejects(api("/object-strategies",{...scopedInput,extra_accounts:[paymentAccount,randomUUID()]}),/HTTP 404/);
        await assert.rejects(api("/object-strategies",{...scopedInput,extra_accounts:[paymentAccount,foreignCash]}),/HTTP 422/);
        await assert.rejects(api("/object-strategies",{...scopedInput,extra_accounts:[paymentAccount,otherCash]}),/HTTP 422/);
        await assert.rejects(api("/object-strategies",{...scopedInput,allocation:"1000.01"}),/HTTP 422/);
        assert.deepEqual(await api("/export"),scopeBefore);

        await b.navigate(origin+"/cabinet",workspace);
        await click('#cabinet-views [data-view="scenarios"]');
        await b.wait(visible("object-strategy-form"),"Account-scoped strategy choices");
        await run((primary,template,account)=>{
            const f=document.querySelector("#object-strategy-form").elements;
            f.loan.value=primary;f.loan.dispatchEvent(new Event("change",{bubbles:true}));
            f.account.value=account;f.account.dispatchEvent(new Event("change",{bubbles:true}));
            f.deposit.value=template;f.deposit.dispatchEvent(new Event("change",{bubbles:true}));
        },fundingLoan,firstDeposit,funding);
        await click("#object-strategy-alternatives > summary");
        await click('input[name="extra_accounts"][value="'+paymentAccount+'"]');
        await click('input[name="extra_loans"][value="'+paymentLoan+'"]');
        await submit("#object-strategy-form",{horizon:firstPayment,allocation:"200",reserve:"50"});
        await b.wait(visible("object-strategy-result")+" && document.querySelector('#object-strategy-rows').rows.length===6","Account-scoped comparison");
        const displayDeadline=deadline.split("-").reverse().join(".");
        assert.ok(await b.evaluate("document.querySelector('#object-strategy-rows').textContent.includes('"+displayDeadline+" · Счёт платежей')"));
        assert.ok(await b.evaluate("document.querySelector('#object-strategy-message').textContent.includes('При дефиците')"));
        const riskOverview=await run(()=>({
            count:document.querySelectorAll(".strategy-result-card").length,
            risks:[...document.querySelectorAll(".strategy-result-card[data-risk=shortfall]")].map(e=>e.textContent),
            leader:document.querySelector(".strategy-result-card[data-leading]")!==null,
            collapsed:!document.querySelector("#object-strategy-full-details").open,
        }));
        assert.equal(riskOverview.count,scoped.variants.length);
        assert.equal(riskOverview.risks.length,scoped.variants.length);
        assert.ok(riskOverview.risks.every(text=>text.includes(displayDeadline+" · Счёт платежей")));
        assert.equal(riskOverview.leader,false);
        assert.equal(riskOverview.collapsed,true);
        await click("#object-strategy-full-details > summary");
        assert.ok(await b.evaluate("document.querySelector('#object-strategy-full-details').open"));
        await click("#object-strategy-full-details > summary");
        await click("#object-strategy-account-details > summary");
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-account-rows').rows.length"),12);
        await audit("29-account-scoped-strategy");
        await audit("29a-account-scoped-result","#object-strategy-summary");
        assert.deepEqual(await api("/export"),scopeBefore);
        await submit("#object-strategy-form",{save_label:"Раздельные счета"});
        await b.wait("document.querySelector('#object-strategy-message').textContent.includes('Расчёт сохранён')","Save account scope");
        const savedScope=(await api("/object-strategies/saved")).find(row=>row.label==="Раздельные счета");
        const storedScope=await api("/object-strategies/saved/"+savedScope.id);
        assert.deepEqual(storedScope.selection.extra_accounts,[paymentAccount]);
        assert.deepEqual(storedScope.result.variants,scoped.variants);
        const exportedScope=(await api("/export")).object_strategies.find(row=>row.id===savedScope.id);
        assert.deepEqual(exportedScope.snapshot.account_scope.loan_accounts,[0,1]);
        assert.equal(cents(exportedScope.snapshot.account_scope.extra_accounts[0].opening),10000n);
        await b.navigate(origin+"/cabinet",workspace);
        await click('#cabinet-views [data-view="scenarios"]');
        await b.wait(visible("object-strategy-form"),"Reload account scope");
        await click("#object-strategy-history > summary");
        await b.wait("[...document.querySelectorAll('#object-strategy-history-list button')].some(b=>b.textContent.includes('Раздельные счета'))","Account scope history");
        await run(()=>[...document.querySelectorAll("#object-strategy-history-list button")].find(b=>b.textContent.includes("Раздельные счета")).click());
        await b.wait("document.querySelector('#object-strategy-period').textContent.startsWith('Раздельные счета')","Historical accounts open");
        assert.equal(await b.evaluate("document.querySelector('input[name=extra_accounts]:checked').value"),paymentAccount);
        assert.equal(await b.evaluate("document.querySelector('input[name=extra_loans]:checked').value"),paymentLoan);
        await audit("30-account-scoped-history");
        // Explicit transfers are a shared assumption, not new journal operations.
        const transfer={date:days(9),from_account:funding,to_account:paymentAccount,amount:"100.01"};
        const transferInput={...scopedInput,transfers:[transfer]};
        const transferBefore=await api("/export");
        const transferred=await api("/object-strategies",transferInput);
        assert.equal(transferred.calculation_version,"saved-strategy-v4");
        for(let i=0;i<transferred.variants.length;i++){
            const row=transferred.variants[i], original=scoped.variants[i];
            assert.deepEqual(row.forecast,original.forecast);
            assert.deepEqual(row.net,original.net);
            assert.equal(cents(row.account_forecasts[0].closing.RUB),cents(original.account_forecasts[0].closing.RUB)-10001n);
            assert.equal(cents(row.account_forecasts[1].closing.RUB),cents(original.account_forecasts[1].closing.RUB)+10001n);
        }
        assert.deepEqual(transferred.variants[0].account_forecasts[1].first_shortfall,{});
        const delayed=await api("/object-strategies",{...transferInput,transfers:[{...transfer,date:deadline}]});
        assert.equal(delayed.variants[0].account_forecasts[1].first_shortfall.RUB,deadline);
        const excessive=await api("/object-strategies",{...transferInput,transfers:[{...transfer,amount:"1000.01"}]});
        assert.equal(excessive.variants[0].account_forecasts[0].first_shortfall.RUB,days(9));
        for(const invalid of [{...transfer,to_account:funding},{...transfer,to_account:otherCash},{...transfer,amount:"0"},{...transfer,amount:"0.001"},{...transfer,date:today}]){
            await assert.rejects(api("/object-strategies",{...transferInput,transfers:[invalid]}),/HTTP 422/);
        }
        await assert.rejects(api("/object-strategies",{...transferInput,transfers:Array(9).fill(transfer)}),/HTTP 422/);
        assert.deepEqual(await api("/export"),transferBefore);
        await click("#object-strategy-transfers > summary");
        await click("#object-strategy-add-transfer");
        await run(value=>{
            const row=document.querySelector("#object-strategy-transfer-rows > div");
            for(const field of row.querySelectorAll("[data-field]")){field.value=value[field.dataset.field];field.dispatchEvent(new Event("input",{bubbles:true}));}
        },transfer);
        await submit("#object-strategy-form",{horizon:firstPayment,allocation:"200",reserve:"50"});
        await b.wait(visible("object-strategy-result")+" && document.querySelector('#object-strategy-transfer-summary').textContent.includes('Источник решения → Счёт платежей')","Explicit transfer result");
        await click("#object-strategy-account-details > summary");
        await audit("30a-strategy-transfers");
        await audit("30aa-strategy-transfer-result","#object-strategy-summary");
        const transferRisks=await run(()=>[...document.querySelectorAll(".strategy-result-card")].map(e=>e.dataset.risk));
        assert.equal(transferRisks[0],"clear");
        assert.deepEqual(await api("/export"),transferBefore);
        await submit("#object-strategy-form",{save_label:"Сценарные переводы"});
        await b.wait("document.querySelector('#object-strategy-message').textContent.includes('Расчёт сохранён')","Saved transfer scenario");
        const savedTransfer=(await api("/object-strategies/saved")).find(row=>row.label==="Сценарные переводы");
        const storedTransfer=await api("/object-strategies/saved/"+savedTransfer.id);
        assert.deepEqual(storedTransfer.result.variants,transferred.variants);
        assert.deepEqual(storedTransfer.selection.transfers,[transfer]);
        await b.navigate(origin+"/cabinet",workspace);
        await click('#cabinet-views [data-view="scenarios"]');
        await b.wait(visible("object-strategy-form"),"Reload transfer scenario");
        await click("#object-strategy-history > summary");
        await b.wait("[...document.querySelectorAll('#object-strategy-history-list button')].some(b=>b.textContent.includes('Сценарные переводы'))","Saved transfer history");
        await run(()=>[...document.querySelectorAll("#object-strategy-history-list button")].find(b=>b.textContent.includes("Сценарные переводы")).click());
        await b.wait("document.querySelector('#object-strategy-period').textContent.startsWith('Сценарные переводы')","Historical transfer opens");
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-transfer-rows [data-field=to_account]').value"),paymentAccount);
        assert.equal(await b.evaluate("document.querySelector('#object-strategy-transfer-rows [data-field=amount]').value"),"100.01");
        await audit("30b-strategy-transfer-history");
        await verifyStrategySavings({b,api,create,funding,today,transferInput,transferred,cents,click,submit,firstPayment,visible,audit,origin,workspace,run});
        // New savings use one journal balance; the legacy fixed-sum card
        // exercised earlier in this test retains its original model.
        const savingsCash=(await api("/accounts",{kind:"cash",label:"Деньги на накопительном счёте",currency:"RUB"})).id;
        await api("/operations",{id:randomUUID(),happened_on:"2024-01-30",label:"Начальный остаток накоплений",entries:[
            {account_id:savingsCash,amount:"36500.00"},{account_id:equity,amount:"-36500.00"}]});
        const interestIncome=(await api("/accounts",{kind:"income",label:"Проценты банка",currency:"RUB"})).id;
        const interestReceipt=randomUUID();
        await api("/operations",{id:interestReceipt,happened_on:"2024-01-31",label:"Проценты по выписке",entries:[
            {account_id:savingsCash,amount:"9.99"},{account_id:interestIncome,amount:"-9.99"}]});
        const daily=await create("savings","Накопления с ежедневным остатком");
        const dailyPath="/objects/"+daily+"/daily-savings";
        const beforeDaily=await api("/summary?date="+today);
        await b.navigate(origin+"/cabinet/objects/"+daily,workspace);
        await b.wait(visible("daily-savings")+" && document.querySelector('#savings-form select[name=account_id]').options.length>1","Savings choices");
        await tile("savings-terms");
        const beforeSavingsHelp=await api("/export");
        assert.ok(await b.evaluate("document.querySelector('#savings-start-help').textContent.includes('остаток из журнала')"));
        const savingsHelp=await run(()=>{
            const input=document.querySelector('#savings-form [name=payment]');
            const help=document.querySelector('#savings-payment-help'),initial=help.textContent;
            input.value="monthly_payout";input.dispatchEvent(new Event("change",{bubbles:true}));
            const payout=help.textContent;
            input.value="monthly_capitalization";input.dispatchEvent(new Event("change",{bubbles:true}));
            return [initial,payout,help.textContent];
        });
        assert.match(savingsHelp[0],/на них тоже/);
        assert.match(savingsHelp[1],/отдельно/);
        assert.equal(savingsHelp[0],savingsHelp[2]);
        assert.deepEqual(await api("/export"),beforeSavingsHelp);
        await audit("31-savings-draft");
        await click("#savings-advanced > summary");
        await click("#savings-add-rate");
        await run(()=>{
            const change=document.querySelector("#savings-rates");
            change.querySelector('[data-field=effective_on]').value="2024-02-01";
            change.querySelector('[data-field=annual_percent]').value="0";
            document.querySelector('#savings-form [name=confirmed]').checked=true;
        });
        await submit("#savings-form",{account_id:savingsCash,balance_on:"2024-01-30",annual_percent:"10",payment:"monthly_capitalization",day_count:"actual_365_fixed"});
        await status("Условия накопительного счёта сохранены");
        await b.wait(visible("savings-forecast"),"Savings projection available");
        const dailyValue=await api(dailyPath);
        assert.equal(cents(dailyValue.balance),3650999n);
        assert.equal(cents(dailyValue.past_expected[0].interest),1000n);
        assert.equal(cents(dailyValue.pending_interest),0n);
        assert.equal(cents(dailyValue.forecast.balance),3650999n);
        const afterDaily=await api("/summary?date="+today);
        assert.deepEqual(afterDaily.totals,beforeDaily.totals);
        assert.equal(afterDaily.details.filter(row=>row.id===daily).length,1);
        assert.equal(cents(afterDaily.details.find(row=>row.id===daily).value),3650999n);
        assert.ok(await b.evaluate("document.querySelector('#object-valuation').hidden&&document.querySelector('#object-schedule').hidden&&document.querySelector('#object-movements').hidden"));
        assert.ok(await b.evaluate("document.querySelector('#savings-metrics').textContent.includes('Остаток по журналу')"));
        await tile("savings-forecast");await audit("32-savings-linked");
        await tile("savings-interest");
        await audit("33-savings-history");
        assert.equal(await b.evaluate("document.querySelector('#savings-interest-form [name=period_end]').value"),"2024-01-31");
        await click("#savings-find-receipts");
        await b.wait("[...document.querySelector('#savings-interest-form [name=operation_id]').options].some(o=>o.value==="+JSON.stringify(interestReceipt)+")","Interest receipt available");
        const beforeReceipt=await api("/export");
        await submit("#savings-interest-form",{operation_id:interestReceipt});
        await status("Выплата подтверждена без повторной записи денег");
        assert.ok(await b.evaluate("document.querySelector('#savings-past-rows').textContent.includes('Меньше расчёта')"));
        assert.ok(await b.evaluate("document.querySelector('#savings-past-rows').textContent.includes('−0,01')||document.querySelector('#savings-past-rows').textContent.includes('-0,01')"));
        const matched=await api(dailyPath);
        assert.equal(cents(matched.reconciliation[0].paid),999n);
        assert.equal(cents(matched.reconciliation[0].difference),-1n);
        const afterReceipt=await api("/export");
        assert.deepEqual(afterReceipt.operations,beforeReceipt.operations);
        assert.deepEqual(afterReceipt.entries,beforeReceipt.entries);
        await audit("35-savings-reconciled");
        await click('#savings-receipts button[data-operation="'+interestReceipt+'"]');
        await status("Связь снята, операция в журнале сохранена");
        assert.equal((await api(dailyPath)).reconciliation[0].status,"unconfirmed");
        assert.deepEqual(await api("/export"),beforeReceipt);

        const tomorrow=new Date(now.getTime()+86400000).toISOString().slice(0,10);
        await api("/plans",{account_id:savingsCash,due_on:tomorrow,label:"Плановое снятие с накоплений",amount:"-10"});
        await tile("savings-terms");
        await click("#savings-add-rate");
        await run(on=>{
            const change=document.querySelector("#savings-rates").lastElementChild;
            change.querySelector("[data-field=effective_on]").value=on;
            change.querySelector("[data-field=annual_percent]").value="10";
        },today);
        await click('#savings-form [name="include_interest_in_calendar"]');
        await submit("#savings-form",{});
        await status("Условия накопительного счёта сохранены");
        const cardForecast=await api(dailyPath);
        assert.equal(cents(cardForecast.balance),3650999n);
        assert.equal(cardForecast.forecast.calculation_version,"daily-savings-plans-v1");
        assert.equal(cardForecast.terms.include_interest_in_calendar,true);
        assert.ok(cardForecast.forecast.credits.some(row=>row.capitalized&&cents(row.interest)>0n));
        await tile("savings-forecast");await audit("36-savings-planned-forecast");
        await b.navigate(origin+"/cabinet",workspace);
        await b.wait("[...document.querySelectorAll('#object-list a')].some(a=>a.href.endsWith('/"+daily+"')&&a.textContent.includes('Остаток по журналу'))","Savings card uses ledger");
        await audit("34-savings-list");
        await click('#cabinet-views [data-view="calendar"]');
        await b.wait("document.querySelector('#object-calendar-rows').textContent.includes('Капитализация (прогноз)')","Savings interest in calendar");
        const calendarProjection=await api("/calendar?as_of="+today+"&through="+cardForecast.through);
        assert.ok(calendarProjection.forecast.days.some(day=>day.events.some(event=>event.label==="Плановое снятие с накоплений")));
        assert.ok(calendarProjection.forecast.days.some(day=>day.events.some(event=>event.label.startsWith("Капитализация (прогноз)"))));
        await audit("37-savings-calendar-projection");
        const totalsBefore=await api("/summary?date="+today);
        const operationsBefore=(await api("/export")).operations.length;
        const movementLink=async direction=>{
            await b.navigate(origin+"/cabinet/objects/"+daily+"#product-savings-cash",workspace+" && Boolean(document.querySelector('#savings-cash-actions')?.getClientRects().length)");
            const link=await run(direction=>document.querySelector('#savings-cash-actions [data-cash-movement="'+direction+'"]').href,direction);
            await b.navigate(link,visible("workspace")+" && document.activeElement===document.querySelector('#operation-form [name="+(direction==="in"?"credit":"debit")+"]')");
            assert.equal(await b.evaluate("document.querySelector('#movement-return').getAttribute('href')"),"/cabinet/objects/"+daily+"#product-savings-cash");
        };
        await movementLink("in");
        assert.deepEqual(await run(()=>[document.querySelector('#operation-form [name=credit]').value,document.querySelector('#operation-form [name=debit]').value]),["",savingsCash]);
        assert.equal((await api("/export")).operations.length,operationsBefore);
        await submit("#operation-form",{label:"Перевод на накопительный счёт",credit:cash,amount:"20.01"});
        await b.wait("document.querySelector('#cabinet-status').textContent.includes('Операция записана.')","Savings funded through the shared ledger");
        assert.equal((await api(dailyPath)).balance.amount,"36530.00");
        await audit("38-savings-funding");
        await movementLink("out");
        assert.deepEqual(await run(()=>[document.querySelector('#operation-form [name=credit]').value,document.querySelector('#operation-form [name=debit]').value]),[savingsCash,""]);
        await submit("#operation-form",{label:"Снятие с накопительного счёта",debit:cash,amount:"0.01"});
        await b.wait("document.querySelector('#cabinet-status').textContent.includes('Операция записана.')","Savings withdrawal through the shared ledger");
        assert.equal((await api(dailyPath)).balance.amount,"36529.99");
        assert.equal((await api("/export")).operations.length,operationsBefore+2);
        assert.deepEqual((await api("/summary?date="+today)).totals,totalsBefore.totals);

        const openingObject=await create("cash","Новый банковский счёт");
        const openingPath="/objects/"+openingObject+"/cash";
        await detail(openingObject,"Новый банковский счёт",visible("cash-account-unlinked"));await tile("cash");
        const beforeOpening=await api("/export");
        await audit("40-opening-balance-form");
        await submit("#cash-account-create",{currency:"EUR",opening_amount:"1,001"});
        await b.wait("Boolean(document.querySelector('#cash-account-status[data-error]')?.textContent)","Opening balance precision rejected next to form");
        assert.deepEqual(await api("/export"),beforeOpening);
        assert.equal(await b.evaluate("document.querySelector('#cash-account-create [name=opening_amount]').value"),"1,001");
        await submit("#cash-account-create",{opening_amount:"25 000,01"});
        await status("Счёт подключён");
        const createdOpening=await api(openingPath);
        assert.equal(createdOpening.account.balance,"25000.01");
        assert.equal(createdOpening.history.length,1);
        assert.equal(createdOpening.history[0].label,"Начальный остаток");
        assert.equal(await b.evaluate("document.querySelector('#cash-account-balance').textContent"),"25\u00a0000,01 €");
        assert.equal((await api("/export")).operations.length,beforeOpening.operations.length+1);
        await audit("41-opening-balance-created");
    }catch(error){
        await b.capture(join(folder,width+"-failure-"+stage+".png")).catch(()=>{});
        throw error;
    }finally{
        await writeFile(join(folder,"report.json"),JSON.stringify({version,results},null,2));
        await b.close();
    }
}
console.log("Release UI acceptance passed: "+results.length+" rendered states; screenshots contain synthetic test data only.");
