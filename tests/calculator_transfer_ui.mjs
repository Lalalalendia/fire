import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const b=await browser(390,900);
const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
const setTool=(name,value)=>run((name,value)=>{
    const field=document.querySelector("#tool-form").elements[name];
    field.value=value;
    field.dispatchEvent(new Event("input",{bubbles:true}));
},name,value);
const waitResult=()=>b.wait("!!document.querySelector('#tool-output .tool-figures')&&document.querySelector('#tool-status').textContent===''", "calculator result");
const submitTool=()=>run(()=>document.querySelector("#tool-form").requestSubmit());
const submitComparison=async count=>{
    await run(()=>document.querySelector("#strategy-form").requestSubmit());
    await b.wait("!document.querySelector('#strategy-form .primary').disabled && document.querySelectorAll('#strategy-cards button').length==="+count,"comparison strategy cards");
    assert.equal(await run(()=>document.querySelector("#status").textContent),"");
};
const snapshot=()=>run(()=>{
    const f=document.querySelector("#strategy-form");
    return {start:f.elements.start.value,horizon:f.elements.horizon.value,firstPayment:f.elements.firstPayment.value,
        depositMaturity:f.elements.depositMaturity.value,bond:!document.querySelector("#bond-comparison").hidden,
        currency:f.elements.currency.value,allocation:f.elements.allocation.value,opening:f.elements.opening.value,
        reserve:f.elements.reserve.value,principal:f.elements.principal.value,
        flows:Array.from(document.querySelector("#events").children,row=>Object.fromEntries(
            Array.from(row.querySelectorAll("[data-field]"),field=>[field.dataset.field,field.value]))),
        notice:document.querySelector("#transfer-notice").textContent};
});
const transfer=async kind=>{
    await b.trustedClick("#tool-output button.tool-transfer");
    await b.wait("new URLSearchParams(location.search).has("+JSON.stringify(kind)+") && document.querySelector('#transfer-notice')?.textContent","transfer initialized");
    return await b.evaluate("location.href");
};

try{
    await b.initScript(`(()=>{
        const original=window.fetch.bind(window);
        window.qa={requests:0,failures:[]};
        window.fetch=(url,options)=>{
            if(url==="/api/v1/tools/bond"&&options?.method==="POST"){
                window.qa.requests++;
                const status=window.qa.failures.shift();
                if(status)return Promise.resolve(new Response("<html>502 Bad Gateway</html>",{
                    status,headers:{"Content-Type":"text/html"}}));
            }
            return original(url,options);
        };
    })()`);

    await b.navigate(origin+"/tools?tool=credit-chain");
    await submitTool();await waitResult();
    const previous=await transfer("flows");
    const defaults=await snapshot();
    assert.equal(defaults.start,"2024-06-30");
    assert.equal(defaults.horizon,"2024-11-30");
    assert.equal(defaults.opening,"65000");
    assert.equal(defaults.allocation,"0");
    assert.equal(defaults.principal,"0");
    assert.deepEqual(defaults.flows.map(e=>e.amount),["25000","50000","25000"]);
    await submitComparison(4);
    await b.navigate(previous);
    assert.deepEqual(await snapshot(),defaults);

    await b.navigate(origin+"/tools?tool=credit-chain");
    await setTool("events","2024-06-30;in;0;Дата покупки\n2024-07-14;in;2500;Дата покупки\n2024-07-14;in;2000;Обычный перевод");
    await submitTool();await waitResult();await transfer("flows");
    assert.deepEqual((await snapshot()).flows.slice(0,3).map(e=>[e.label,e.amount]),
        [["Дата покупки","0"],["Дата покупки","2500"],["Обычный перевод","2000"]]);
    await submitComparison(4);
    await b.navigate(previous,"document.querySelector('#status').textContent.includes('Не удалось')");
    assert.deepEqual((await snapshot()).flows,[],"Superseded transfer link never falls back to example payments");

    await b.navigate(origin+"/tools?tool=bond");
    await waitResult();
    const baseBond=await transfer("bond");
    const bond=await snapshot();
    assert.equal(Number(bond.allocation),2000);
    assert.equal(bond.horizon,"2027-12-01");
    assert.equal(bond.bond,true);
    assert.deepEqual(bond.flows,[],"No unrelated demo cash flows");
    assert.match(bond.notice,/заполнены примером/);
    await submitComparison(5);
    assert.match((await snapshot()).notice,/заполнены примером/,"Assumption stays visible with results");
    await b.navigate(baseBond);
    assert.deepEqual(await snapshot(),bond);

    await b.navigate(origin+"/tools?tool=bond");
    await setTool("settlement","2027-01-10");
    await waitResult();
    await transfer("bond");
    const later=await snapshot();
    assert.equal(later.start,"2027-01-10");
    assert.equal(later.firstPayment,"2027-02-09");
    assert.equal(later.depositMaturity,"2027-02-09");
    await submitComparison(5);

    await b.navigate(origin+"/tools?tool=bond");
    await waitResult();
    await run(()=>{window.qa.failures=[502,200];});
    await setTool("quantity","3");
    await b.wait("document.querySelector('#tool-status').textContent.includes('Сервер временно недоступен')","friendly HTML gateway failure");
    await submitTool();
    await b.wait("document.querySelector('#tool-status').textContent.includes('некорректный ответ')","friendly HTML protocol failure");
    await submitTool();await waitResult();

    const requests=await run(()=>window.qa.requests);
    await setTool("settlement","");
    await b.wait("document.querySelector('#tool-status').textContent.includes('Дата расчётов')","missing date validation");
    await delay(550);
    assert.equal(await run(()=>window.qa.requests),requests,"Incomplete required form sends no request");
    await setTool("settlement","2026-12-01");await waitResult();

    await b.navigate(origin+"/tools?tool=monthly-strategies");
    await waitResult();
    await setTool("share","");
    await b.wait("document.querySelector('#tool-status').textContent.includes('Доля досрочно')","missing mixed share validation");
    await setTool("share","50");await waitResult();
    assert.deepEqual(b.errors,[]);
    console.log("CALCULATOR-TRANSFER PASS credit date and amounts, exact label collision, both refreshes and stale link, no mock flows, dated bond, Russian errors and required field recovery");
}finally{await b.close();}
