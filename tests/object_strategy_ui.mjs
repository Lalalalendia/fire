// Test the production browser module, including historical result shapes.
import assert from "node:assert/strict";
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
