// Real private portfolio and tool page, using the existing calculation/save API.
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
    const input=values=>run(values=>{
        for(const [id,value] of Object.entries(values)){
            const field=document.getElementById("portfolio-"+id);
            field.value=value;
            field.dispatchEvent(new Event("input",{bubbles:true}));
            field.dispatchEvent(new Event("change",{bubbles:true}));
        }
    },values);
    const click=id=>run(id=>document.getElementById(id).click(),id);
    const money=(amount,currency="RUB")=>({amount,currency});
    const day="2026-12-01",id=randomUUID(),object=randomUUID();
    try{
        await b.navigate(origin+"/cabinet");
        await api("/register",{login:"editor-"+randomUUID().slice(0,12),password:"portfolio editor fixture password"});
        const initial={as_of:day,trades:[{date:day,account:"Брокер",instrument:"ABC",kind:"buy",quantity:"2",
            price:money("80.00"),fee:money("10.00")}],marks:[{date:day,instrument:"ABC",price:money("100.00")}]};
        await api("/portfolios",{id,label:"Тестовый портфель",input:initial});
        await api("/objects",{id:object,kind:"portfolio",label:"Инвестиции"});
        await api("/objects/"+object+"/portfolio",{portfolio_id:id});
        await b.navigate(origin+"/tools?portfolio="+id);
        await b.wait("document.querySelector('#portfolio-draft-count')?.textContent.includes('Операций: 1 · Котировок: 1')","Existing portfolio loaded");
        await b.wait("!document.querySelector('#portfolio-save-form').hidden","Authorized save available");
        const before=await api("/export"),saved=await api("/portfolios/"+id);
        assert.equal(await b.evaluate("document.getElementById('portfolio-account').value"),"Брокер");
        await input({instrument:"ABC",quantity:"1,5",price:"90,01",fee:"0,02"});
        await b.capture(join(folder,width+"-portfolio-trade-form.png"),"#portfolio-trade-editor");
        await click("portfolio-add-trade");
        assert.match(await b.evaluate("document.getElementById('portfolio-editor-status').textContent"),/добавлена в черновик/);
        assert.equal(await b.evaluate("document.querySelector('#tool-form [name=trades]').value.split('\\n').at(-1)"),day+";Брокер;ABC;buy;1.5;90.01;0.02;RUB");
        await input({kind:"income",price:"13,37",fee:"0"});
        assert.equal(await b.evaluate("document.getElementById('portfolio-quantity').parentElement.hidden"),true);
        assert.match(await b.evaluate("document.getElementById('portfolio-price').parentElement.textContent"),/Общая сумма/);
        await click("portfolio-add-trade");
        assert.equal(await b.evaluate("document.querySelector('#tool-form [name=trades]').value.split('\\n').at(-1)"),day+";Брокер;ABC;income;0;13.37;0;RUB");
        await input({kind:"sell",quantity:"0",price:"95"});
        await click("portfolio-add-trade");
        assert.equal(await b.evaluate("document.getElementById('portfolio-editor-status').hasAttribute('data-error')"),true);
        assert.match(await b.evaluate("document.getElementById('portfolio-draft-count').textContent"),/Операций: 3/);
        await input({quantity:"1",price:"95",fee:"0"});
        await click("portfolio-add-trade");
        await run(()=>document.getElementById("portfolio-quote-editor").open=true);
        await input({"mark-instrument":"ABC","mark-price":"101,23"});
        await click("portfolio-add-mark");
        assert.match(await b.evaluate("document.getElementById('portfolio-draft-count').textContent"),/Операций: 4 · Котировок: 2/);
        await input({quantity:"2,5",price:"91,02","mark-price":"103,70"});
        const switchTo=tool=>run(tool=>{
            document.getElementById("calculator-catalogue").open=true;
            document.querySelector('[data-calculator="'+tool+'"]').click();
        },tool);
        await switchTo("loan-payoff");
        assert.match(await b.evaluate("location.search"),new RegExp("portfolio="+id));
        assert.match(await b.evaluate("location.search"),/tool=loan-payoff/);
        await switchTo("portfolio");
        assert.equal(await b.evaluate("document.querySelector('#portfolio-draft-count').textContent"),"Операций: 4 · Котировок: 2");
        assert.equal(await b.evaluate("document.getElementById('portfolio-quantity').value"),"2,5");
        assert.equal(await b.evaluate("document.getElementById('portfolio-price').value"),"91,02");
        assert.equal(await b.evaluate("document.getElementById('portfolio-mark-price').value"),"103,70");
        assert.equal(await b.evaluate("document.getElementById('portfolio-quote-editor').open"),true);
        assert.deepEqual(await api("/export"),before);
        assert.deepEqual(await api("/portfolios/"+id),saved);
        await run(()=>document.getElementById("tool-form").requestSubmit());
        await b.wait("!document.querySelector('#portfolio-save-form').hidden && document.querySelector('#tool-output').textContent.includes('Позиции по счетам')","Draft recalculated");
        await b.capture(join(folder,width+"-portfolio-draft.png"),"#portfolio-draft-count");
        assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
        await run(()=>document.querySelector("#portfolio-save-form").requestSubmit());
        await b.wait("document.querySelector('#tool-status').textContent.includes('Портфель сохранён')","Saved explicitly");
        const result=await api("/portfolios/"+id),after=await api("/export");
        assert.equal(result.revision,saved.revision+1);
        assert.equal(result.input.trades.length,4);
        assert.equal(result.input.trades[1].quantity,"1.5");
        assert.equal(result.input.trades[1].price.amount,"90.01");
        assert.equal(result.input.trades[2].kind,"income");
        assert.equal(result.input.trades[2].quantity,"0");
        assert.equal(result.input.trades[2].price.amount,"13.37");
        assert.equal(result.input.marks.at(-1).price.amount,"101.23");
        assert.deepEqual(after.operations,before.operations);
        assert.deepEqual(after.entries,before.entries);
        await b.navigate(origin+"/tools?portfolio="+id);
        await b.wait("document.querySelector('#portfolio-draft-count')?.textContent.includes('Операций: 4 · Котировок: 2')","Saved draft reopened");
        await b.navigate(origin+"/tools?tool=loan-payoff&portfolio="+id);
        await b.wait("document.querySelector('#tool-form h2').textContent.includes('Полное погашение')","Reload selected calculator");
        await switchTo("portfolio");
        await b.wait("document.querySelector('#portfolio-draft-count').textContent.includes('Операций: 4 · Котировок: 2')","Saved draft recovered after reload");
        const fxId=randomUUID(),fxObject=randomUUID(),older="2026-11-24";
        const mark=(instrument,date,price)=>({instrument,date,price});
        const held=(instrument,currency)=>({instrument,account:"Брокер",date:older,kind:"opening",quantity:"1",
            price:money("1",currency),fee:money("0",currency)});
        await api("/portfolios",{id:fxId,label:"Валюта и дата оценки",input:{as_of:day,
            trades:[held("QA-RUB","RUB"),held("QA-USD","USD"),held("QA-NO-USD","USD"),held("QA-NO-EUR","EUR")],
            marks:[mark("QA-RUB",day,money("1100")),mark("QA-USD",older,money("12","USD"))]}});
        await api("/objects",{id:fxObject,kind:"portfolio",label:"Валюта и дата оценки"});
        await api("/objects/"+fxObject+"/portfolio",{portfolio_id:fxId});
        const report=await api("/summary?date="+day),reportRows=report.details.filter(row=>row.id===fxObject);
        assert.equal(reportRows.length,3);
        assert.deepEqual(reportRows.map(row=>[row.value?.currency??row.currency,row.valued_on,row.partial]).sort(),
            [["EUR",null,true],["RUB",day,false],["USD",older,true]]);
        assert.ok(!report.totals.some(row=>row.currency==="EUR"),"Missing EUR price is not a zero valuation");
        await b.navigate(origin+"/cabinet");
        await b.wait("Boolean(document.querySelector('[data-view=summary]')?.getClientRects().length)","Cabinet active");
        await run(()=>document.querySelector('[data-view=summary]').click());
        await b.wait("Boolean(document.querySelector('#object-summary-form [name=date]')?.value)","Report panel active");
        await run(day=>{
            const f=document.getElementById("object-summary-form");f.elements.date.value=day;f.requestSubmit();
        },day);
        await b.wait("document.querySelector('#object-capital-rows')?.textContent.includes('Валюта и дата оценки')","Mixed currency shown");
        const visibleRows=await run(()=>[...document.querySelectorAll("#object-capital-rows tr")].filter(r=>r.textContent.includes("Валюта и дата оценки")).map(r=>r.textContent));
        assert.ok(visibleRows.some(line=>line.includes(day)&&!line.includes("без оценки")));
        assert.ok(visibleRows.some(line=>line.includes(older)&&line.includes("часть позиций без оценки")));
        assert.ok(visibleRows.some(line=>line.includes("Нет котировок · EUR")));
        assert.deepEqual(b.errors,[]);
    }finally{await b.close();}
}
console.log("Portfolio editor: structured trades/quotes, exact decimals, validation, explicit save, no ledger mutation, mobile and desktop passed.");
