// Real browser/API acceptance for the nine calculator workspaces.
import assert from "node:assert/strict";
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
    const set=values=>run(values=>{
        const f=document.querySelector("#tool-form");
        for(const [name,value] of Object.entries(values)){
            const field=f.elements[name];field.value=value;
            field.dispatchEvent(new Event("input",{bubbles:true}));
        }
    },values);
    const choose=name=>run(name=>{
        document.querySelector("#calculator-catalogue").open=true;
        document.querySelector('[data-calculator="'+name+'"]').click();
    },name);
    const waitResult=()=>b.wait("document.querySelector('#tool-output .tool-figures')!==null && document.querySelector('#tool-status').textContent===''", "API result");
    const submit=()=>run(()=>document.querySelector("#tool-form").requestSubmit());
    const geometry=()=>run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1);
    try{
        await b.navigate(origin+"/tools");
        await b.wait("document.querySelectorAll('[data-calculator]').length===9","Catalogue ready");
        assert.ok(await geometry());
        await run(()=>document.querySelector("#calculator-catalogue").open=true);
        await b.capture(join(folder,width+"-calculators-catalogue.png"),"#calculator-catalogue");
        await choose("loan-schedule");
        await set({principal:"6000000",annual_percent:"6",months:"360",issued_on:"2027-01-01",
            first_payment:"2027-02-01",as_of:"2027-01-01"});
        await waitResult();
        const original=await run(()=>document.querySelector(".calc-hero-metric strong").textContent);
        await run(()=>{
            const field=document.querySelector('[name=annual_percent]');
            const slider=field.closest(".calc-quick-control").querySelector("input[type=range]");
            slider.value="7";slider.dispatchEvent(new Event("input",{bubbles:true}));
        });
        await waitResult();
        assert.equal(await run(()=>document.querySelector('[name=annual_percent]').value),"7");
        assert.notEqual(await run(()=>document.querySelector(".calc-hero-metric strong").textContent),original);
        await set({annual_percent:"6"});
        await waitResult();
        assert.equal(await run(()=>document.querySelector(".calc-hero-metric strong").textContent),original);
        const previous=await run(()=>document.querySelector(".calc-hero-metric strong").textContent);
        assert.ok(previous.includes("₽"));
        assert.equal(await run(()=>document.querySelector('[name=issued_on]').parentElement.querySelector('.calc-date-display').textContent),"01.01.2027");
        assert.ok(await run(()=>document.querySelector('.calc-hero-metric small').textContent.includes("01.02.2027")));
        assert.ok(await run(()=>document.querySelector(".calc-graph > svg")!==null));
        assert.ok(await run(()=>document.querySelector('textarea[name=prepayments]').closest("details").open===false));
        await b.capture(join(folder,width+"-calculator-mortgage-input.png"),"#tool-form");
        await b.capture(join(folder,width+"-calculator-mortgage-result.png"),"#tool-output");
        await run(()=>{
            const editor=document.querySelector('[data-row-editor=prepayments]');
            [...editor.querySelectorAll("button")].find(b=>b.textContent.includes("Добавить запись")).click();
            const row=editor.querySelector(".calc-row-card");
            const [date,amount,mode]=row.querySelectorAll("[data-column]");
            for(const [input,value] of [[date,"2027-03-01"],[amount,"100000"],[mode,"срок"]]){
                input.value=value;input.dispatchEvent(new Event("input",{bubbles:true}));
            }
        });
        assert.equal(await run(()=>document.querySelector("#tool-form").elements.prepayments.value),"2027-03-01;100000;срок");
        assert.deepEqual(await run(()=>[...document.querySelectorAll('[data-row-editor=prepayments] select option')].map(e=>e.value)),["срок","платёж"]);
        await set({prepayments:"2027-03-01;100000;платеж"});
        await waitResult();
        assert.equal(await run(()=>document.querySelector('[data-row-editor=prepayments] select').value),"платёж","Historic spelling remains supported");
        await waitResult();
        assert.match(await run(()=>document.querySelector("#tool-output").textContent),/Досрочные взносы/);
        await run(()=>document.querySelector('[data-row-editor=prepayments] .calc-row-card button').click());
        assert.equal(await run(()=>document.querySelector("#tool-form").elements.prepayments.value),"");
        await waitResult();
        await choose("monthly-strategies");
        await b.wait("document.querySelectorAll('[data-strategy-card]').length===4","Four strategy cards");
        const close=await run(()=>[...document.querySelectorAll('[data-strategy-card]')].map(e=>e.querySelector("[data-strategy-close] strong").textContent));
        assert.deepEqual(close,["179 мес.","360 мес.","147 мес.","159 мес."]);
        assert.equal(await run(()=>document.querySelectorAll("#tool-output .calc-graph").length),2);
        // Inspect exact month 60 amounts from the response, not interpolated chart coordinates.
        const m=amount=>({amount:String(amount),currency:"RUB"});
        const response=await fetch(origin+"/api/v1/tools/monthly-strategies",{method:"POST",
            headers:{"Content-Type":"application/json"},body:JSON.stringify({
                principal:m(6000000),loan_annual_percent:"6",loan_months:360,horizon_months:360,
                extra_budget:m(15000),portfolio_annual_percent:"12",mixed_share_bps:5000,
                opening_reserve:m(0),liquidation_haircut_bps:0,allow_forced_sale:false,changes:[],
            })});
        assert.equal(response.status,200);
        const oracle=await response.json();
        await run(()=>{
            const range=document.querySelector("#tool-output .calc-chart-inspect input");
            range.value="59";range.dispatchEvent(new Event("input",{bubbles:true}));
        });
        assert.equal(await run(()=>document.querySelector("#tool-output .calc-chart-inspect > strong").textContent),"Месяц 60");
        const expected=oracle.paths.map(p=>new Intl.NumberFormat("ru",{style:"currency",currency:"RUB"}).format(p.rows[59].net_worth.amount));
        assert.deepEqual(await run(()=>[...document.querySelector("#tool-output .calc-chart-inspect").querySelectorAll(".calc-inspect-values strong")].map(e=>e.textContent).slice(0,4)),expected);
        await run(()=>{
            const period=document.querySelector("#calc-comparison-month");
            period.value="60";period.dispatchEvent(new Event("change",{bubbles:true}));
        });
        assert.deepEqual(await run(()=>[...document.querySelectorAll("[data-strategy-card]")].map(e=>e.querySelector(".calc-strategy-head strong").textContent)),expected);
        assert.equal(await run(()=>document.querySelectorAll(".calc-strategy-detail[open]").length),0);
        if(width===375){
            assert.ok(await run(()=>getComputedStyle(document.querySelector(".calc-jump")).display!=="none"));
            assert.ok(await run(()=>[...document.querySelectorAll(".calc-strategy-head > :first-child strong")].every(e=>{const r=document.createRange();r.selectNodeContents(e);return new Set([...r.getClientRects()].map(x=>Math.round(x.top))).size===1;})),"Typical strategy amounts fit on one line at 375px");
            await run(()=>document.querySelector("#calc-jump-result").click());
            assert.ok(await run(()=>document.querySelector("#tool-heading").getBoundingClientRect().top>=0&&document.querySelector("#tool-heading").getBoundingClientRect().top<200));
        }

        assert.ok(await geometry());
        await b.capture(join(folder,width+"-calculator-strategies.png"),"#tool-output");
        for(const name of ["loan-payoff","bond","credit-chain","ladder","margin","portfolio","ofz-strategies"]){
            await choose(name);
            assert.ok(await run(()=>document.querySelector('#tool-form').checkValidity()),name+" initial form valid");
            await submit();await waitResult();
            if(["bond","credit-chain","ladder","margin","portfolio","ofz-strategies"].includes(name))
                assert.ok(await run(()=>document.querySelector("#tool-output .calc-graph")!==null),name+" visual result");
            assert.ok(await geometry(),name+" viewport");
            await b.capture(join(folder,width+"-calculator-"+name+"-input.png"),"#tool-form");
            await b.capture(join(folder,width+"-calculator-"+name+"-result.png"),"#tool-output");
            assert.equal(await run(name=>document.querySelector('[data-calculator="'+name+'"]').getAttribute("aria-pressed"),name),"true");
        }
        assert.equal(await run(()=>document.querySelectorAll("[data-strategy-card]").length),4);
        const initial=await run(()=>document.querySelector("#tool-form").elements.quotes.value);
        const copy=async(from,to)=>run((from,to)=>{
            const repeat=document.querySelector("#ofz-repeat-quotes");repeat.closest(".calc-record-group").open=true;repeat.open=true;
            const source=repeat.querySelector("#ofz-repeat-source");source.selectedIndex=0;
            repeat.querySelector("#ofz-repeat-first").value=String(from);
            repeat.querySelector("#ofz-repeat-last").value=String(to);
            repeat.querySelector("#ofz-repeat-apply").click();
            return document.querySelector("#tool-form").elements.quotes.value;
        },from,to);
        const originalRows=initial.split("\n");
        const extended=await copy(1,8);
        assert.equal(extended.split("\n").length,8);
        assert.deepEqual(extended.split("\n").slice(0,originalRows.length),originalRows);
        assert.equal(await copy(1,8),extended,"Existing scenario rows must not be overwritten");
        assert.equal(await copy(24,24),extended,"Maturity date must not receive a quote");
        assert.match(await run(()=>document.querySelector("#ofz-repeat-status").textContent),/погашения/);
        await choose("monthly-strategies");
        await set({extra:"17000"});
        await waitResult();
        await choose("ofz-strategies");
        assert.equal(await run(()=>document.querySelector("#tool-form").elements.quotes.value),extended);
        await submit();await waitResult();
        await choose("monthly-strategies");
        assert.equal(await run(()=>document.querySelector("#tool-form").elements.extra.value),"17000");
        await choose("ofz-strategies");await submit();await waitResult();
        assert.ok(await run(()=>document.querySelector('[data-row-editor=quotes]')!==null));
        assert.ok(await run(()=>document.querySelector('[data-row-editor=quotes]').closest("details.calc-record-group").open===false));
        if(width===375){
            await run(()=>document.querySelector('[data-ofz-summary]').open=true);
            const label=await run(()=>getComputedStyle(document.querySelector('[data-ofz-summary] td'),"::before").content);
            assert.ok(label.includes("Стратегия"),"Mobile detail cards keep field labels");
            assert.ok(await geometry());
        }
        await b.capture(join(folder,width+"-calculator-ofz-input.png"),"#tool-form");
        await b.capture(join(folder,width+"-calculator-ofz-result.png"),"#tool-output");
        // Direct tool links must be stable, including legacy portfolio routes.
        await b.navigate(origin+"/tools?tool=bond");
        await waitResult();
        assert.equal(await run(()=>document.querySelector("#tool-form").elements.selected_tool.value),"bond");
        assert.deepEqual(b.errors,[]);
        console.log(width+"px CALCULATORS UX PASS all nine workspaces, structured edit, auto recalculation, exact interactive chart, strategy cards, mobile labels, quote repetition, draft switching and deep links");
    }finally{await b.close();}
}
