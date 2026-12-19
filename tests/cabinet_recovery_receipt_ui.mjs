// Successful registration must expose its recovery receipt before secondary data loads.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const b=await browser(375,900);
const visible=id=>`Boolean(document.getElementById(${JSON.stringify(id)})?.getClientRects().length)`;
try {
    await b.initScript(`(()=>{
        const original=window.fetch.bind(window);
        let release, registered=false, failing=false;
        const gate=new Promise(resolve=>{release=resolve;});
        window.finishCabinetLoad=release;
        window.fetch=async (input,init)=>{
            const url=new URL(input instanceof Request?input.url:input,location.origin);
            if(registered&&!failing&&url.pathname==="/api/v1/cabinet/people"){
                failing=true;
                await gate;
                return new Response("Temporarily unavailable",{status:502});
            }
            const response=await original(input,init);
            if(url.pathname==="/api/v1/cabinet/register"&&response.status===201)registered=true;
            return response;
        };
    })()`);
    await b.navigate(origin+"/cabinet",visible("object-access"));
    await b.evaluate(`(()=>{
        const form=document.querySelector("#object-access");
        form.elements.mode.value="register";
        form.elements.mode.dispatchEvent(new Event("change",{bubbles:true}));
        form.elements.login.value=${JSON.stringify("receipt-"+randomUUID().slice(0,12))};
        form.elements.password.value="synthetic receipt test password";
        form.requestSubmit();
    })()`);
    const receipt=visible("object-recovery-result");
    await b.wait(receipt+" && !"+visible("object-workspace"),"Recovery receipt is visible while cabinet is loading",5000);
    assert.ok(await b.evaluate("document.querySelector('#object-recovery-code').value.length>0"));
    await b.evaluate("window.finishCabinetLoad()");
    await b.wait(visible("cabinet-load-retry"),"Cabinet offers retry after 502");
    assert.ok(await b.evaluate(receipt));
    await b.evaluate("document.querySelector('#cabinet-load-retry').click()");
    await b.wait(visible("object-workspace"),"Cabinet loaded after retry");
    assert.ok(await b.evaluate(receipt),"Retry does not erase the only recovery receipt");
    await b.evaluate("document.querySelector('#object-hide-code').click()");
    assert.equal(await b.evaluate("document.querySelector('#object-recovery-code').value"),"");
    assert.equal(await b.evaluate(receipt),false);
    assert.deepEqual(b.errors,[]);
    console.log("Registration receipt survives slow data, a 502, and a successful cabinet retry.");
} finally {
    await b.close();
}
