import assert from "node:assert/strict";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const b=await browser(390,900);
const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
const set=(name,value)=>run((name,value)=>{
    const field=document.querySelector("#tool-form").elements[name];
    field.value=value;
    field.dispatchEvent(new Event("input",{bubbles:true}));
},name,value);
const waitResult=()=>b.wait("!!document.querySelector('#tool-output .tool-figures')&&document.querySelector('#tool-status').textContent===''", "calculator result");
const error=async(message)=>{
    await b.wait("document.querySelector('#tool-status').hasAttribute('data-error')","calculator validation error");
    assert.match(await run(()=>document.querySelector("#tool-status").textContent),message);
};
const choose=async name=>{
    await run(()=>document.querySelector("#calculator-catalogue").open=true);
    await b.trustedClick('[data-calculator="'+name+'"]');
};
const sent=path=>run(path=>window.qaCalls.filter(row=>row.path===path).map(row=>row.body),"/api/v1/tools/"+path);
try{
    await b.initScript(`(()=>{
        const original=window.fetch.bind(window);
        window.qaCalls=[];
        window.fetch=(url,options)=>{
            if(url.startsWith("/api/v1/tools/")&&options?.method==="POST")
                window.qaCalls.push({path:url,body:JSON.parse(options.body)});
            return original(url,options);
        };
    })()`);
    await b.navigate(origin+"/tools?tool=bond");await waitResult();
    const initialBond=(await sent("bond")).length;
    for(const value of ["0x10","1e2","1 00"]){
        await set("quantity",value);await error(/Количество.*целое число/);
    }
    assert.equal((await sent("bond")).length,initialBond,"Invalid notation never reaches the API");
    for(const value of ["1 000","1\u202f000"]){
        await set("quantity",value);await waitResult();
        assert.equal((await sent("bond")).at(-1).quantity,1000);
    }
    await choose("loan-schedule");await waitResult();
    const initialLoans=(await sent("loan-schedule")).length;
    await set("months","0x10");await error(/Количество платежей.*целое число/);
    await set("months","1e2");await error(/Количество платежей.*целое число/);
    assert.equal((await sent("loan-schedule")).length,initialLoans);
    await set("months","12");await waitResult();

    await choose("monthly-strategies");await waitResult();
    const initialStrategies=(await sent("monthly-strategies")).length;
    await set("share","   ");await error(/Доля.*введите процент числом/);
    await set("share","100,004");await error(/Доля.*от 0 до 100%/);
    await set("share","33,333");await error(/Доля.*двух знаков/);
    await set("share","33,33");
    await set("haircut","   ");await error(/Дисконт.*введите процент числом/);
    await set("haircut","−0,001");await error(/Дисконт.*от 0 до 100%/);
    await set("haircut","0,001");await error(/Дисконт.*двух знаков/);
    await set("haircut","10");
    await set("changes","1;;;100,004");await error(/Новый дисконт.*от 0 до 100%/);
    assert.equal((await sent("monthly-strategies")).length,initialStrategies);
    await set("changes","1;;;2,15");await waitResult();
    const stress=(await sent("monthly-strategies")).at(-1);
    assert.equal(stress.mixed_share_bps,3333);
    assert.equal(stress.liquidation_haircut_bps,1000);
    assert.equal(stress.changes[0].haircut_bps,215);

    await choose("bond");await waitResult();
    assert.equal(await run(()=>document.querySelector("[name=quantity]").value),"1\u202f000","Calculator draft survives switching");
    const initialFlows=(await sent("bond")).length;
    await set("flows","2027-01-30;75;0\n2027-02-30;75;1000");
    await error(/Строка 2.*Дата.*2027-02-30/);
    assert.equal((await sent("bond")).length,initialFlows);
    assert.equal(await run(()=>document.querySelector('[data-row-editor=flows] [aria-invalid=true]').value),"2027-02-30");
    await run(()=>{
        const e=document.querySelector('[data-row-editor=flows] [aria-invalid=true]');
        e.value="2027-02-28";
        e.dispatchEvent(new Event("input",{bubbles:true}));
    });await waitResult();
    assert.equal((await sent("bond")).at(-1).flows[1].date,"2027-02-28");

    await run(()=>history.back());
    await b.wait("location.search==='?tool=monthly-strategies' && document.querySelector('#tool-form').elements.selected_tool.value==='monthly-strategies'","previous calculator on browser Back");
    assert.equal(await run(()=>document.querySelector('#tool-form').elements.share.value),"33,33","Back preserves draft inputs");
    await run(()=>history.back());
    await b.wait("location.search==='?tool=loan-schedule' && document.querySelector('#tool-form').elements.selected_tool.value==='loan-schedule'","second previous calculator");
    await run(()=>history.forward());
    await b.wait("location.search==='?tool=monthly-strategies' && document.querySelector('#tool-form').elements.selected_tool.value==='monthly-strategies'","browser Forward restores calculator");
    await choose("loan-schedule");await waitResult();
    await set("issued_on","2026-04-30");
    await set("first_payment","2026-05-31");
    await waitResult();
    assert.equal((await sent("loan-schedule")).at(-1).as_of,undefined,"Blank assessment must not carry the sample date");
    await set("as_of","2024-02-15");
    await error(/Дата оценки остатка не может быть раньше даты выдачи/);
    assert.ok(await run(()=>document.querySelector('[name=as_of]').closest('details').open));
    await set("as_of","2026-05-30");await waitResult();
    assert.equal((await sent("loan-schedule")).at(-1).as_of,"2026-05-30");

    const submit=()=>run(()=>document.querySelector("#tool-form").requestSubmit());
    const report=()=>run(()=>document.querySelector("#tool-output").textContent);
    await choose("credit-chain");
    await set("principal","25000");await set("opening","65000");await set("reserve","0");
    await set("limit","10000");await set("fee","0");
    await set("installments","2024-06-30;25000;2024-06-29");
    await submit();await error(/строка 1.*срок оплаты картой/);
    await set("installments","2024-06-30;25000;2024-06-30");
    await submit();await waitResult();
    assert.match(await report(),/Первое превышение лимита: 30\.06\.2024/);
    assert.match(await report(),/остаток на конец дня/);

    await choose("margin");
    await set("tariffs","2026-12-01;5000;365;true;true;0;annual;36,5\n2026-12-01;5000;365;false;true;10000;fixed;22");
    await submit();await error(/строка 2.*Начислять в выходные.*2026-12-01/);
    await set("tariffs","2026-12-01;5000;365;true;true;0;annual;36,5\n2026-12-01;5000;365;true;true;10000;fixed;22");
    await set("balances","2026-12-01;8000\n2026-12-03;14000\n2026-12-05;0");
    await set("collateral","10000;0;0");
    await submit();await waitResult();
    assert.match(await report(),/На конец периода: 05\.12\.2026/);
    assert.match(await report(),/Минимальный запас за период-4\s000,00.*03\.12\.2026/);
    await b.navigate(origin+"/");
    assert.match(await run(()=>document.querySelector("main").textContent),/делитель равен 365 или 366/);
    assert.deepEqual(b.errors,[]);
    console.log("PASS QA-15–20, 49–51, 70–72: calculator validation, graphs and browser history");
}finally{await b.close();}
