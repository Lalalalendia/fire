// Import provenance is atomic and exact; balance reconciliation never posts anything.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const day="2024-02-29",beforeDay="2024-02-28",afterDay="2024-03-01";
const header="id;date;label;from;to;amount\n";
const income="one;"+day+";Зарплата;Доход;Карта;100,20";
const purchase="two;"+day+";Покупка;Карта;Расход;20,01";
for(const width of [375,1440]){
  const b=await browser(width,900);
  const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
  const api=(path,body,status=200)=>run(async(path,body,status)=>{
    const res=await fetch("/api/v1/cabinet"+path,body===null?undefined:{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(res.status!==status)throw Error(path+" HTTP "+res.status+" "+await res.text());
    return res.json();
  },path,body??null,status);
  const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
  const expectText=(id,text)=>b.wait("document.getElementById("+JSON.stringify(id)+").textContent.includes("+JSON.stringify(text)+")",text);
  const fields=values=>run(values=>{
    const f=document.querySelector("#statement-reconcile-form");
    for(const [name,value] of Object.entries(values)){
      f.elements[name].value=value;f.elements[name].dispatchEvent(new Event("input",{bubbles:true}));
    }
  },values);
  try{
    await b.navigate(origin+"/cabinet","!document.querySelector('#object-access').hidden");
    const login="reconcile-"+randomUUID().slice(0,12),password="synthetic import review password";
    await api("/register",{login,password},201);
    const account=async(kind,label,currency="RUB")=>(await api("/accounts",{kind,label,currency})).id;
    const cash=await account("cash","Карта"),credit=await account("income","Доход"),expense=await account("expense","Расход");
    const equity=await account("equity","Начало");
    await api("/operations",{id:randomUUID(),happened_on:beforeDay,label:"Начальный остаток",
      entries:[{account_id:cash,amount:"1000.00"},{account_id:equity,amount:"-1000.00"}]});
    const request={source:"Тестовый банк",currency:"RUB",csv:header+income,commit:false};
    const snapshot=await api("/export");
    const preview=await api("/import",request);
    assert.equal(preview.batch_id,null);assert.deepEqual(await api("/export"),snapshot);
    assert.deepEqual(await api("/import/batches"),[]);
    const first=await api("/import",{...request,preview_token:preview.preview_token,commit:true});
    assert.ok(first.batch_id);
    const retry=await api("/import",{...request,preview_token:preview.preview_token,commit:true});
    assert.equal(retry.new_count,0);assert.equal(retry.batch_id,first.batch_id);
    const mixed={...request,csv:header+income+"\n"+purchase};
    const mixedPreview=await api("/import",mixed);
    assert.equal(mixedPreview.existing_count,1);assert.equal(mixedPreview.new_count,1);
    const second=await api("/import",{...mixed,commit:true,preview_token:mixedPreview.preview_token});
    assert.notEqual(second.batch_id,first.batch_id);
    assert.equal((await api("/import/batches")).length,2);
    const members=(await api("/import/batches/"+second.batch_id)).operations;
    assert.deepEqual(members.map(x=>x.id),[second.operations[1].id],"Batch never claims an earlier posting");
    assert.equal((await api("/import/batches/"+first.batch_id)).operations[0].id,first.operations[0].id);
    const existingOnly=await api("/import",{...mixed,csv:header+purchase+"\n"+income});
    const existingReceipt=await api("/import",{...mixed,csv:header+purchase+"\n"+income,commit:true,preview_token:existingOnly.preview_token});
    assert.equal(existingReceipt.batch_id,null);
    assert.equal((await api("/import/batches")).length,2);
    // Later activity and a planned movement must not leak into actual period closing.
    await api("/operations",{id:randomUUID(),happened_on:afterDay,label:"Позднее поступление",
      entries:[{account_id:cash,amount:"10.01"},{account_id:credit,amount:"-10.01"}]});
    await api("/plans",{account_id:cash,due_on:day,label:"План",amount:"-500.00"});
    const input={account_id:cash,from:day,through:day,bank_opening:"1000.00",bank_closing:"1080.19"};
    const before=await api("/export");
    assert.equal(before.import_batches.length,2);assert.equal(before.import_batch_operations.length,2);
    const matched=await api("/import/reconcile",input);
    assert.equal(matched.matches,true);assert.equal(matched.closing.ledger,"1080.19");
    assert.equal(matched.movement.ledger,"80.19");
    const different=await api("/import/reconcile",{...input,bank_closing:"1080.20"});
    assert.equal(different.matches,false);assert.equal(different.closing.difference,"-0.01");
    assert.equal(different.movement.difference,"-0.01");
    await api("/import/reconcile",{...input,bank_opening:"1000.001"},422);
    await api("/import/reconcile",{...input,through:beforeDay},422);
    await api("/import/reconcile",{...input,account_id:expense},404);
    await api("/import/reconcile",{...input,account_id:randomUUID()},404);
    assert.deepEqual(await api("/export"),before);
    await b.navigate(origin+"/cabinet/ledger","!document.querySelector('#workspace').hidden");
    await click("#import-history > summary");await expectText("import-history-status","Последние 2 пакетов");
    await click('[data-import-batch="'+second.batch_id+'"]');await expectText("import-history-detail","Покупка");
    assert.ok(!(await b.evaluate("document.querySelector('#import-history-detail').textContent")).includes("Зарплата"));
    await b.capture(join(folder,width+"-import-history.png"),"#import-history-detail");
    await click("#statement-reconcile > summary");await fields(input);
    await click("#statement-reconcile-form button[type=submit]");await expectText("statement-reconcile-status","остатки совпадают");
    await b.capture(join(folder,width+"-statement-reconciled.png"),"#statement-reconcile-result");
    await fields({bank_closing:"1080.20"});
    await expectText("statement-reconcile-status","Выполните сверку заново");
    await click("#statement-reconcile-form button[type=submit]");await expectText("statement-reconcile-status","Обнаружено расхождение");
    assert.equal(await b.evaluate("document.querySelector('[data-reconcile-part=closing] [data-reconcile-value=difference] strong').textContent"),"-0,01 RUB");
    await b.capture(join(folder,width+"-statement-difference.png"),"#statement-reconcile-result");
    assert.deepEqual(await api("/export"),before);
    assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
    await click("#logout");
    await b.wait("!document.querySelector('#access').hidden && document.querySelector('#workspace').hidden","Logout");
    assert.equal(await b.evaluate("document.querySelector('#import-history-detail').children.length"),0);
    assert.equal(await b.evaluate("document.querySelector('#statement-reconcile-form').elements.bank_closing.value"),"");
    await api("/register",{login:"isolation-"+randomUUID().slice(0,12),password},201);
    assert.deepEqual(await api("/import/batches"),[]);
    await api("/import/batches/"+second.batch_id,null,404);
    await api("/import/reconcile",input,404);
    assert.deepEqual(b.errors,[]);
    console.log(width+"px import review: atomic batches, overlap and lost receipt identity, exact period balances, one-kopeck difference, no writes, logout and isolation passed.");
  }finally{await b.close();}
}
