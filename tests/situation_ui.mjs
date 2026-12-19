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
    const idle="document.querySelector('#cabinet-view-situations')?.getAttribute('aria-busy')!=='true'";
    const wait=(expression,description)=>b.wait(expression+" && "+idle,description);
    const click=(selector,text=null)=>run((selector,text)=>{
        const el=[...document.querySelectorAll(selector)].find(e=>text===null||e.textContent===text);
        if(!el?.getClientRects().length||el.disabled)throw Error("Unavailable: "+selector+" "+text);
        el.click();
    },selector,text);
    const tile=async key=>{
        await wait(visible("#situation-tiles"),"Situation workspace");
        const selector='[data-situation-tile="'+key+'"]';
        if(await run(selector=>document.querySelector(selector).getAttribute("aria-expanded")!=="true",selector))await click(selector);
        await wait(visible("#situation-section-"+key),"Section "+key);
    };
    const date=async on=>{
        await click("#situation-date-tools > summary");
        await submit("#situation-date",{on});
    };
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements.namedItem(name);
            if(!field||field.disabled||!field.getClientRects().length)throw Error("Unavailable: "+name);
            if(field.type==="checkbox")field.checked=value;else field.value=value;
            field.dispatchEvent(new Event("input",{bubbles:true}));
            field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        if(!form.checkValidity())throw Error("Invalid form: "+selector);
        form.querySelector('button[type="submit"]').click();
    },selector,values);
    const api=(path,body=null)=>run(async(path,body)=>{
        const response=await fetch("/api/v1/cabinet"+path,body===null?undefined:{
            method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        const data=await response.json();
        if(!response.ok)throw Error(path+" "+response.status+" "+JSON.stringify(data));
        return data;
    },path,body);
    const layout=async name=>{
        assert.ok(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),name+" overflow");
        assert.deepEqual(b.errors,[]);
        await b.capture(join(folder,width+"-situation-"+name+".png"));
    };
    try{
        await b.navigate(origin+"/cabinet#situations",visible("#object-access"));
        const login="sit-ui-"+randomUUID().slice(0,12),password="situation fixture password";
        await submit("#object-access",{mode:"register",login,password});
        await b.wait(visible("#object-recovery-result"),"Registration");
        await click("#object-hide-code");
        const person=(await api("/people",{label:"Участник без аккаунта"})).id,asset=randomUUID();
        await api("/objects",{id:asset,kind:"property",label:"Квартира"});
        await api("/objects/"+asset+"/valuations",{valued_on:"2026-01-10",value:{amount:"8000000",currency:"RUB"}});
        await b.navigate(origin+"/cabinet?situation-fixture=1#situations",visible("#situation-edit"));
        await wait(visible("#situation-edit"),"Situation editor");
        assert.ok(await run(()=>!document.querySelector("#situation-link-rows")&&!document.querySelector("#situation-member-rows")&&
            !document.querySelector("#situation-edit [name=description]").closest("details").open&&
            /^\d{4}-\d{2}-\d{2}$/.test(document.querySelector("#situation-edit [name=starts_on]").value)));
        await layout("quick-create");
        await submit("#situation-edit",{label:"Моя финансовая ситуация",starts_on:"2026-01-01"});
        await wait(visible("#situation-tiles"),"Created situation");
        const list=await api("/situations"),id=list.situations[0].id,path="/situations/"+id;
        assert.equal(list.situations.length,1);
        assert.equal((await api(path)).members.length,0);
        assert.equal(await run(()=>document.activeElement?.textContent),"Добавить имущество");
        await click("#situation-quick-actions button","Добавить имущество");
        await wait(visible("#situation-new-property"),"Quick action opens property section");
        await tile("manage");
        await click("#situation-advanced > summary");
        const add=async(kind,id,from,until)=>{
            await click("#situation-edit button","+ Добавить продукт или человека");
            await run((kind,id,from,until)=>{
                const row=document.querySelector("#situation-member-rows > :last-child");
                const select=row.querySelector("[data-member-kind]");
                select.value=kind;select.dispatchEvent(new Event("change",{bubbles:true}));
                row.querySelector("[data-member-id]").value=id;
                row.querySelector("[data-member-from]").value=from;
                row.querySelector("[data-member-until]").value=until;
            },kind,id,from,until);
        };
        await add("object",asset,"2026-01-01","");
        await add("person",person,"2026-01-10","2026-02-01");
        await click("#situation-edit button","+ Добавить экономическую связь");
        await run((person,asset)=>{
            const row=document.querySelector("#situation-link-rows > :last-child");
            row.querySelector("[data-link-kind]").value="finances";
            const from=row.querySelector('[data-link-endpoint="from"]'),to=row.querySelector('[data-link-endpoint="to"]');
            from.value="person:"+person;from.dispatchEvent(new Event("change",{bubbles:true}));
            to.value="object:"+asset;to.dispatchEvent(new Event("change",{bubbles:true}));
            row.querySelector("[data-link-note]").value="Личное финансирование";
        },person,asset);
        await click("#situation-edit > details:first-of-type > summary");
        await submit("#situation-edit",{label:"Моя финансовая ситуация",description:"Два участника состава",starts_on:"2026-01-01"});
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Версия 2')","Advanced edit saved");
        const created=await api(path);
        assert.equal(created.members.length,2);
        assert.equal(created.links.length,1);
        assert.equal(created.links[0].kind,"finances");
        assert.equal(created.links[0].valid_from,"2026-01-10");
        assert.equal(created.links[0].valid_until,"2026-02-01");
        await tile("payments");await submit("#situation-timeline-filter",{from:"2026-01-01",through:"2026-02-01",category:"structure"});
        await wait("document.querySelector('#situation-timeline-result').textContent.includes('событий 5')","Timeline membership and link events");
        assert.equal(await run(()=>document.querySelectorAll('#situation-timeline-result [data-event-key]').length),5);
        assert.ok(await run(()=>document.querySelector("#situation-timeline-result").textContent.includes("Начало связи")));
        await tile("analytics");await submit("#situation-balance-filter",{on:"2026-01-10",person_id:""});
        await wait("document.querySelector('#situation-balance-result').textContent.includes('Баланс на 2026-01-10')","Personal balance calculated");
        assert.ok(await run(()=>document.querySelector("#situation-balance-result").textContent.replaceAll("\u00a0"," ").includes("8 000 000,00")));
        await submit("#situation-balance-filter",{on:"2026-01-10",person_id:person});
        await wait("document.querySelector('#situation-balance-result').textContent.includes('Баланс на 2026-01-10')","Participant balance calculated");
        assert.ok(await run(()=>document.querySelector("#situation-balance-result strong").textContent.includes(": 0,00")));
        await submit("#situation-liquidity-filter",{as_of:"2026-01-10",from:"2026-01-01",through:"2026-02-01",person_id:""});
        await wait("document.querySelector('#situation-liquidity-result').textContent.includes('Ликвидность с 2026-01-10 по 2026-02-01')","Liquidity filter");
        assert.ok(await run(()=>document.querySelector("#situation-liquidity-result").textContent.includes("Нет денежных счетов")));
        await layout("liquidity");
        await layout("balance");
        await tile("structure");await layout("created");
        await date("2026-01-10");
        await wait("document.querySelector('#situation-members').textContent.includes('Состав на 2026-01-10: 2 из 2')","Date inclusive");
        assert.ok(await run(()=>document.querySelector("#situation-links").textContent.includes("Действуют на 2026-01-10: 1 из 1")));
        await run(person=>{
            const select=document.querySelector("#situation-graph-focus");
            select.value="person:"+person;
            select.dispatchEvent(new Event("change",{bubbles:true}));
        },person);
        assert.equal(await run(()=>document.querySelectorAll("#situation-graph [data-graph-edge]").length),1);
        assert.equal(await run(()=>document.querySelector("#situation-graph [data-graph-edge]").dataset.direction),"out");
        assert.ok(await run(()=>document.querySelector("#situation-graph [data-graph-edge]").hasAttribute("marker-end")));
        await layout("relationship-graph");
        await run(asset=>{
            const target=[...document.querySelectorAll("#situation-graph [data-graph-node]")]
                .find(row=>row.dataset.graphNode==="object:"+asset);
            target.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
        },asset);
        assert.equal(await run(()=>document.querySelector("#situation-graph-focus").value),"object:"+asset);
        assert.equal(await run(()=>document.querySelector("#situation-graph [data-graph-edge]").dataset.direction),"in");
        await run(()=>{
            const filter=document.querySelector("#situation-graph-filter");
            filter.value="collateral";filter.dispatchEvent(new Event("change",{bubbles:true}));
        });
        assert.ok(await run(()=>document.querySelector("#situation-graph-frame").textContent.includes("Связей по выбранному фильтру нет")));
        assert.equal((await api(path)).revision,2);
        await date("2026-02-01");
        await wait("document.querySelector('#situation-members').textContent.includes('Состав на 2026-02-01: 1 из 2')","End exclusive");
        assert.ok(await run(()=>document.querySelector("#situation-links").textContent.includes("Действуют на 2026-02-01: 0 из 1")));
        assert.equal(await run(()=>document.querySelectorAll("#situation-graph [data-graph-edge]").length),0);
        assert.equal(await run(()=>document.querySelector("#situation-graph-focus").options.length),1);
        await tile("manage");await click("#situation-edit > details:first-of-type > summary");
        await submit("#situation-edit",{label:"Ситуация изменена",description:"Новая версия",starts_on:"2026-01-01",archived:false});
        await wait("document.querySelector('#cabinet-view-situations h2')?.textContent==='Ситуация изменена'","Saved revision");
        assert.equal((await api(path)).revision,3);
        assert.equal((await api(path)).links[0].id,created.links[0].id);
        await tile("manage");
        await click("#situation-edit > details:first-of-type > summary");
        await click("#situation-advanced > summary");
        await click("#situation-advanced button","+ Добавить продукт или человека");
        await run(()=>{
            const editor=document.querySelector("#situation-edit");
            editor.elements.label.value="Несохранённое название";
            editor.elements.description.value="Несохранённое описание";
            editor.elements.archived.checked=true;
            editor.querySelector("#situation-link-rows [data-link-note]").value="Несохранённая связь";
        });
        await click("#cabinet-view-situations button","Показать версии");
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Открытая версия')","No action to reload unchanged current version");
        assert.equal(await run(()=>document.querySelector("#situation-edit").elements.label.value),"Несохранённое название");
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Просмотреть версию 2')","History loaded");
        await click("#cabinet-view-situations button","Просмотреть версию 2");
        await wait("document.querySelector('#cabinet-view-situations h2')?.textContent==='Моя финансовая ситуация'","Historical version");
        assert.equal(await run(()=>document.querySelector("#situation-edit")),null);
        await click("#cabinet-view-situations button","Показать версии");
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Просмотреть версию 3')","History loaded for version 3");
        await click("#cabinet-view-situations button","Просмотреть версию 3");
        await wait(visible("#situation-edit"),"Return to editable current version");
        assert.deepEqual(await run(()=>{
            const editor=document.querySelector("#situation-edit");
            return [editor.elements.label.value,editor.elements.description.value,editor.elements.archived.checked,
                editor.querySelector("#situation-link-rows [data-link-note]").value,
                editor.querySelector("#situation-member-rows > :last-child [data-member-id]").value,
                editor.querySelector("#situation-advanced").open];
        }),["Несохранённое название","Несохранённое описание",true,"Несохранённая связь","",true]);
        const notSaved=await api(path);
        assert.equal(notSaved.revision,3);
        assert.equal(notSaved.label,"Ситуация изменена");
        await click("#cabinet-view-situations button","Показать версии");
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Просмотреть версию 2')","History loaded for version 2");
        await click("#cabinet-view-situations button","Просмотреть версию 2");
        await wait("document.querySelector('#cabinet-view-situations h2')?.textContent==='Моя финансовая ситуация'","Review history again");
        await tile("structure");
        assert.equal(await run(()=>document.querySelector("#situation-edit")===null),true);
        assert.ok(await run(()=>document.querySelector("#situation-links").textContent.includes("Личное финансирование")));
        await date("2026-01-10");
        await wait("document.querySelector('#situation-graph').textContent.includes('экономических связей: 1')","Historical graph");
        assert.equal(await run(()=>document.querySelector("#situation-edit")===null),true);
        await tile("property");
        await click('#situation-section-property a[href*="/cabinet/objects/"]');
        await b.wait(visible("#product-tiles"),"View linked property from historical situation");
        const backUrl=await run(()=>document.querySelector("#object-back").href);
        const backParams=new URL(backUrl).searchParams;
        for(const [key,value] of [["situation",id],["section","property"],["situation-on","2026-01-10"],["situation-revision","2"]])
            assert.equal(backParams.get(key),value);
        await click("#object-back");
        await wait(visible("#situation-section-property"),"Return to original historical property section");
        assert.ok(await run(()=>document.querySelector("#cabinet-view-situations").textContent.includes("Версия 2 · историческая")));
        assert.equal(await run(()=>new URL(location.href).searchParams.get("situation-on")),"2026-01-10");
        await tile("payments");await submit("#situation-timeline-filter",{from:"2026-01-01",through:"2026-02-01",category:"structure"});
        await wait("document.querySelector('#situation-timeline-result').textContent.includes('Исторический состав')","Historical timeline provenance");
        await layout("history");
        const historyUrl=await run(()=>location.href),beforeRefresh=await run(()=>performance.timeOrigin);
        const context=new URL(historyUrl).searchParams;
        assert.equal(context.get("section"),"payments");
        assert.equal(context.get("situation-on"),"2026-01-10");
        assert.equal(context.get("situation-revision"),"2");
        await run(()=>{setTimeout(()=>location.reload(),25);return true;});
        await wait("performance.timeOrigin!=="+beforeRefresh+" && "+visible("#situation-section-payments"),"Refresh keeps historical situation and section");
        assert.equal(await run(()=>location.href),historyUrl);
        assert.equal(await run(()=>document.querySelector("#situation-edit")===null),true);
        await run(()=>{location.hash="settings";});
        await b.wait("document.querySelector('#cabinet-view-situations').children.length===0","Leaving view clears data");
        await run(()=>{location.hash="situations";});
        await wait(visible("#situation-edit"),"Return to overview");
        await click("#cabinet-view-situations button","Открыть ситуацию");
        await wait("document.querySelector('#cabinet-view-situations h2')?.textContent==='Ситуация изменена'","Reopen saved situation");
        await click("#object-logout");
        await b.wait(visible("#object-access")+" && document.querySelector('#cabinet-view-situations').children.length===0","Logout clears private data");
        await submit("#object-access",{mode:"login",login,password});
        await wait(visible("#situation-edit"),"Login restores overview");
        assert.equal((await api(path)).revision,3);
        // Separate cash-only situation, using the same real cabinet.
        const today=new Date().toISOString().slice(0,10);
        const accountObject=randomUUID(),scenarioId=randomUUID(),existingProperty=randomUUID();
        await api("/objects",{id:accountObject,kind:"cash",label:"Счёт сценария"});
        const cash=(await api("/objects/"+accountObject+"/cash",{revision:1,action:"create",currency:"RUB",
            opening_balance:{date:today,amount:"1000"}})).account_id;
        const plan=(await api("/plans",{account_id:cash,due_on:today,label:"Исходный расход",amount:"-800"})).ids[0];
        await api("/objects",{id:existingProperty,kind:"property",label:"Существующая недвижимость"});
        await api("/objects/"+existingProperty+"/valuations",{valued_on:today,value:{amount:"1000",currency:"RUB"}});
        await api("/situations",{id:scenarioId,definition:{label:"Сравнение денежных вариантов",starts_on:today,
            members:[accountObject,existingProperty].map(id=>({kind:"object",id,valid_from:today,valid_until:null}))}});
        await click("#cabinet-view-situations button","Обновить");
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Сравнение денежных вариантов')","Scenario situation listed");
        await run(()=>{
            const card=[...document.querySelectorAll("#cabinet-view-situations section")].find(el=>
                el.querySelector("h3")?.textContent==="Сравнение денежных вариантов");
            card.querySelector("button").click();
        });
        await tile("risks");await wait(visible("#situation-scenario-base"),"Scenario editor");
        await submit("#situation-scenario-base",{as_of:today,through:today,person_id:""});
        await wait(visible("#situation-scenario-edit"),"Loaded scenario baseline");
        await click("#situation-scenario-edit button","+ Добавить изменение");
        await run(plan=>{
            const row=document.querySelector("#situation-scenario-changes > :last-child");
            const select=row.querySelector("[name=plan_id]");
            select.value=plan;select.dispatchEvent(new Event("change",{bubbles:true}));
            const amount=row.querySelector("[name=remaining]");amount.value="400";
            amount.dispatchEvent(new Event("input",{bubbles:true}));
        },plan);
        await submit("#situation-scenario-edit",{});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Ручные денежные изменения: 1')","Scenario comparison computed");
        assert.ok(await run(()=>document.querySelector("#situation-scenario-result").textContent.includes("600,00")));
        assert.equal((await api("/situations/"+scenarioId)).revision,1);
        await layout("scenario-comparison");
        await click("#situation-scenario-edit button","+ Добавить продукт в сценарий");
        await run(cash=>{
            const row=document.querySelector("#situation-scenario-products > :last-child");
            const assign=(name,value)=>{
                const input=row.querySelector("[name="+name+"]");
                input.value=value;input.dispatchEvent(new Event("change",{bubbles:true}));
            };
            assign("product_kind","asset_purchase");
            assign("product_account",cash);assign("product_label","Покупка в сценарии");
            assign("product_cost","100");assign("product_value","120");
        },cash);
        await submit("#situation-scenario-edit",{});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Экономика новых продуктов')","New product valuation");
        assert.ok(await run(()=>document.querySelector("#situation-scenario-result").textContent.includes("Эффект новых продуктов (RUB): 20,00")));
        assert.ok(await run(()=>document.querySelector("#situation-scenario-result").textContent.includes("Новые продукты: 1")));
        await layout("scenario-products");
        await wait(visible("#situation-scenario-save"),"Save controls available");
        await submit("#situation-scenario-save",{saved_id:"",label:"Проверенный вариант"});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Сохранён вариант')","Scenario saved");
        const savedUrl="/situations/"+scenarioId+"/scenarios";
        const named=(await api(savedUrl)).scenarios[0];
        assert.equal(named.revision,1);
        await run(()=>{
            const field=document.querySelector("#situation-scenario-products [name=product_value]");
            field.value="130";field.dispatchEvent(new Event("input",{bubbles:true}));
        });
        await submit("#situation-scenario-edit",{});
        await wait(visible("#situation-scenario-save"),"Second computed version");
        await submit("#situation-scenario-save",{saved_id:named.id,label:"Проверенный вариант"});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('версия 2')","Second scenario revision saved");
        await click("#situation-saved-scenarios button","Обновить список вариантов");
        await wait(visible("[data-saved-scenario]"),"Saved scenario listed");
        await click("[data-saved-scenario] button","Открыть сохранённый вариант");
        await wait(visible("#situation-saved-detail [name=saved_revision]"),"Saved revision opened");
        await run(()=>{
            const select=document.querySelector("#situation-saved-detail [name=saved_revision]");
            select.value="1";select.dispatchEvent(new Event("change",{bubbles:true}));
        });
        await click("#situation-saved-detail button","Открыть выбранную версию");
        await wait("document.querySelector('#situation-saved-detail h4')?.textContent.includes('версия 1')","Historical version opened");
        assert.ok(await run(()=>document.querySelector("#situation-saved-detail").textContent.includes("Эффект новых продуктов (RUB): 20,00")));
        const displayedPeriod="Период расчёта: "+today.split("-").reverse().join(".")+" — "+today.split("-").reverse().join(".");
        assert.equal(await run(()=>document.querySelector("#situation-saved-detail [data-scenario-period]").textContent),displayedPeriod);
        assert.equal((await api(savedUrl+"/"+named.id)).revision,2);
        await layout("scenario-history");
        await click("#situation-scenario-edit button","+ Изменить существующий продукт");
        await run(id=>{
            const row=document.querySelector("#situation-scenario-amendments > :last-child");
            const select=row.querySelector("[name=amend_object]");
            select.value=id;select.dispatchEvent(new Event("change",{bubbles:true}));
            const amount=row.querySelector("[name=amend_value]");amount.value="1250";
            amount.dispatchEvent(new Event("input",{bubbles:true}));
        },existingProperty);
        await submit("#situation-scenario-edit",{});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Экономика изменений существующих продуктов')","Existing product result");
        assert.ok(await run(()=>document.querySelector("#situation-scenario-result").textContent.includes("Эффект изменений существующих продуктов (RUB): 250,00")));
        await layout("existing-product");
        assert.equal((await api("/situations/"+scenarioId)).revision,1);

        const distBank=randomUUID(),dist=randomUUID(),distSit=randomUUID();
        const me=(await api("/people"))[0].id;
        const money=amount=>({amount:String(amount),currency:"RUB"});
        const horizon=new Date(new Date(today+"T00:00:00Z").getTime()+3*86400000).toISOString().slice(0,10);
        await api("/objects",{id:distBank,kind:"loan",label:"Кредит участников"});
        await api("/distributed-loans",{id:dist,bank_object_id:distBank,label:"Распределённый кредит в сценарии",terms:{
            owner:{owner_id:me,loan:{principal:money(1000),shares:[{participant_id:person,principal:money(1000)}],
                annual_percent:"0",balance_on:today,as_of:today,day_count:"actual_365_fixed",payments:[]},
                advances:[],reimbursements:[]},movements:[]}});
        await api("/situations",{id:distSit,definition:{label:"Сценарий распределённого кредита",starts_on:today,members:[
            ...[accountObject,distBank].map(id=>({kind:"object",id,valid_from:today,valid_until:null})),
            {kind:"person",id:person,valid_from:today,valid_until:null},
            {kind:"distributed_loan",id:dist,valid_from:today,valid_until:null}]}});
        await click("#cabinet-view-situations button","К списку");
        await wait("document.querySelector('#cabinet-view-situations').textContent.includes('Сценарий распределённого кредита')","Distributed scenario listed");
        await run(()=>{
            const card=[...document.querySelectorAll("#cabinet-view-situations section")].find(el=>
                el.querySelector("h3")?.textContent==="Сценарий распределённого кредита");
            card.querySelector("button").click();
        });
        await tile("risks");await wait(visible("#situation-scenario-base"),"Distributed scenario opened");
        await submit("#situation-scenario-base",{as_of:today,through:horizon,person_id:""});
        await wait(visible("#situation-scenario-edit"),"Distributed scenario baseline");
        await click("#situation-scenario-edit button","+ Сравнить распределённый кредит");
        await run((dist,cash)=>{
            const row=document.querySelector("#situation-distributed-amendments > :last-child");
            const assign=(name,value)=>{
                const input=row.querySelector("[name="+name+"]");
                input.value=value;input.dispatchEvent(new Event("change",{bubbles:true}));
            };
            assign("distributed_loan",dist);assign("distributed_account",cash);
            const panel=row.querySelector('[data-distributed-steps="alternative"]').parentElement;
            [...panel.querySelectorAll("button")].find(el=>el.textContent==="+ Добавить дату операций").click();
            assign("distributed_owner","100");
        },dist,cash);
        await submit("#situation-scenario-edit",{});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Распределённые кредиты: результаты')","Distributed scenario comparison");
        assert.ok(await run(()=>document.querySelector("#situation-scenario-result").textContent.includes("900,00")));
        assert.equal((await api("/distributed-loans/"+dist)).revision,1);
        await layout("distributed-scenario");
        await run(day=>{
            const panel=document.querySelector('[data-distributed-steps="alternative"]').parentElement;
            [...panel.querySelectorAll("button")].find(el=>el.textContent==="+ Рефинансировать кредит").click();
            const row=panel.querySelector('[data-distributed-contract="refinance"]');
            const assign=(name,value)=>{const input=row.querySelector("[name="+name+"]");input.value=value;input.dispatchEvent(new Event("input",{bubbles:true}));};
            assign("contract_date",day);assign("contract_rate","0");assign("contract_payoff","900");assign("contract_fee","10");
        },new Date(new Date(today+"T00:00:00Z").getTime()+2*86400000).toISOString().slice(0,10));
        await submit("#situation-scenario-edit",{});
        await wait("document.querySelector('#situation-scenario-result').textContent.includes('Альтернативные условия · изменения договора')","Refinance comparison");
        assert.ok(await run(()=>document.querySelector("#situation-scenario-result").textContent.includes("Рефинансирование")));
        assert.equal((await api("/distributed-loans/"+dist)).revision,1);
        await layout("distributed-refinance");
        assert.deepEqual(b.errors,[]);
        console.log(width+"px situations: create, date, edit, history, navigation and logout PASS");
    }finally{await b.close();}
}
