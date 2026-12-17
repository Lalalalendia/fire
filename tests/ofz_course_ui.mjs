// Real browser path: local import -> exact HTTP result -> audit, at both widths.
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const csv="\uFEFF# course fixture\r\nissue;TEST;1000;2\r\nflow;TEST;2027-03-01;50;0;5\r\nflow;TEST;2027-04-01;0;200;0\r\nflow;TEST;2027-05-01;40;800;4\r\nquote;TEST;1;450;10;5;0;10000;10000\r\nquote;TEST;2;450;10;5;0;10000;10000\r\nquote;TEST;3;340;0;5;0;10000;10000";
const iss={coupons:{columns:["isin","faceunit","coupondate","value"],data:[["TEST","SUR","2027-03-01",50],["TEST","SUR","2027-05-01",40]]},
    amortizations:{columns:["isin","faceunit","amortdate","value"],data:[["TEST","SUR","2027-04-01",200],["TEST","SUR","2027-05-01",800]]},
    "coupons.cursor":{columns:["INDEX","TOTAL","PAGESIZE"],data:[[0,2,100]]}};
for(const width of [375,1440]){
    const b=await browser(width,900);
    const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const set=values=>run(values=>{
        const f=document.querySelector("#tool-form");
        for(const [k,v] of Object.entries(values)){
            f.elements[k].value=v;
            f.elements[k].dispatchEvent(new Event("input",{bubbles:true}));
        }
    },values);
    const upload=(name,body)=>run((name,body)=>{
        const file=document.querySelector("#ofz-import-file"),d=new DataTransfer();
        d.items.add(new File([body],name));file.files=d.files;
        file.dispatchEvent(new Event("input",{bubbles:true}));
        file.dispatchEvent(new Event("change",{bubbles:true}));
    },name,body);
    const status=msg=>b.wait("document.querySelector('#ofz-import-status')?.textContent.includes("+JSON.stringify(msg)+")",msg);
    const snapshot=()=>run(()=>["issues","flows","quotes","budgets"].map(k=>document.querySelector("#tool-form").elements[k].value));
    const submit=()=>run(()=>document.querySelector("#tool-form").requestSubmit());
    try{
        await b.navigate(origin+"/tools?tool=ofz-strategies");
        await b.wait("document.querySelector('#ofz-import-file')!==null","OFZ editor ready");
        assert.deepEqual(await run(()=>[...document.querySelector('[name=currency]').options].map(x=>x.value)),["RUB"]);
        await set({principal:"0",rate:"0",loan_months:"12",horizon:"4",extra:"1000"});
        await run(()=>document.querySelector("#ofz-import-file").closest("details").open=true);
        await upload("fixture.csv",csv);
        await status("CSV импортирован");
        const imported=await snapshot();
        assert.equal(imported[0],"TEST;1000;2");
        assert.equal(imported[1].split("\n").length,3);
        await submit();
        await b.wait("document.querySelector('[data-ofz-summary]')!==null","Four strategies calculated");
        const results=await run(()=>[...document.querySelectorAll("[data-ofz-summary] tbody tr")].map(x=>[...x.cells].map(c=>c.textContent)));
        const expected=await run(()=>new Intl.NumberFormat("ru",{style:"currency",currency:"RUB"}).format(8358));
        assert.equal(results.length,4);
        for(const r of results){assert.equal(r[4],await run(()=>new Intl.NumberFormat("ru",{style:"currency",currency:"RUB"}).format(0)));assert.equal(r[5],expected);assert.equal(r[9],expected);}
        await b.capture(join(folder,width+"-ofz-strategies.png"),"#tool-output");
        await run(()=>document.querySelector('[data-ofz-path=invest]').open=true);
        await b.wait("document.querySelector('[data-ofz-path=invest]').textContent.includes('Выплаты')","Month audit ready");
        assert.match(await run(()=>document.querySelector('[data-ofz-path=invest]').textContent),/TEST/);
        await b.capture(join(folder,width+"-ofz-audit.png"),"[data-ofz-path=invest]");
        assert.equal(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true);
        await upload("invalid.csv","issue;TEST;1000;2\nflow;TEST;2027-03-01;50;0;0");
        await status("полный график");
        assert.deepEqual(await snapshot(),imported,"Invalid import leaves original data intact");
        await run(()=>document.querySelector("#ofz-iss-id").value="TEST");
        const unknown=structuredClone(iss);unknown.coupons.data[0][3]=null;
        await upload("unknown.json",JSON.stringify(unknown));await status("неизвестная сумма");
        assert.deepEqual(await snapshot(),imported);
        const incomplete=structuredClone(iss);incomplete["coupons.cursor"].data[0][1]=3;
        await upload("partial.json",JSON.stringify(incomplete));await status("не все страницы");
        assert.deepEqual(await snapshot(),imported);
        await upload("iss.json",JSON.stringify(iss));await status("График ISS импортирован");
        const fromIss=await snapshot();
        assert.equal(fromIss[1],"TEST;2027-03-01;50;0;0\nTEST;2027-04-01;0;200;0\nTEST;2027-05-01;40;800;0");
        assert.equal(fromIss[2],imported[2],"ISS must not invent or replace scenario quotes");
        assert.equal(await run(()=>document.querySelector("[data-ofz-summary]")===null),true,"Stale result cleared after import");
        await submit();
        await b.wait("document.querySelector('[data-ofz-summary]')!==null","Imported ISS recalculated");
        assert.deepEqual(b.errors,[]);
        console.log(width+"px OFZ UI PASS CSV, ISS fixture, incomplete data, audit, recalculation and viewport");
    }finally{await b.close();}
}
