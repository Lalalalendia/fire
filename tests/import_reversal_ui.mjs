// Real browser/PostgreSQL: explicit, atomic and idempotent correction of imported rows.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const date="2024-02-29",header="id;date;label;from;to;amount\n";
const salary="one;"+date+";Доход;Доход;Карта;100,20";
const purchase="two;"+date+";Покупка;Карта;Расход;20,01";
const transfer="three;"+date+";Перевод;Карта;Копилка;50,00";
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
  const waitText=(id,text)=>b.wait("document.getElementById("+JSON.stringify(id)+")?.textContent.includes("+JSON.stringify(text)+")",text);
  try{
    await b.navigate(origin+"/cabinet","!document.querySelector('#object-access').hidden");
    const password="synthetic import reversal password";
    await api("/register",{login:"reversal-"+randomUUID().slice(0,12),password},201);
    const account=async(kind,label)=>(await api("/accounts",{kind,label,currency:"RUB"})).id;
    const cash=await account("cash","Карта"), savings=await account("cash","Копилка");
    const income=await account("income","Доход"),expense=await account("expense","Расход");
    const equity=await account("equity","Начало");
    await api("/operations",{id:randomUUID(),happened_on:"2024-02-28",label:"Начальный остаток",
      entries:[{account_id:cash,amount:"1000.00"},{account_id:equity,amount:"-1000.00"}]});
    const request={source:"Банк",currency:"RUB",csv:header+salary,commit:false};
    const post=async csv=>{
      const body={...request,csv};
      const preview=await api("/import",body);
      return api("/import",{...body,commit:true,preview_token:preview.preview_token});
    };
    const first=await post(header+salary);
    const mixed=await post(header+[salary,purchase,transfer].join("\n"));
    assert.equal(mixed.new_count,2);assert.equal(mixed.existing_count,1);
    const path=id=>"/import/batches/"+id+"/reverse";
    const original=first.operations[0].id;
    const existingPlan=(await api("/plans",{account_id:cash,due_on:date,label:"Поступление",amount:"100.20"})).ids[0];
    await api("/plans/"+existingPlan+"/match",{operation_id:original,amount:"100.20"});
    const before=await api("/export");
    await api(path(first.batch_id),{confirm:true},422);
    await api(path(mixed.batch_id),{confirm:false},422);
    assert.deepEqual(await api("/export"),before);
    await b.initScript("("+function(){
      const original=window.fetch.bind(window);
      const state=window.__reverse={calls:0,lost:false};
      window.fetch=async(input,init)=>{
        const url=new URL(typeof input==="string"?input:input.url,location.origin);
        if(init?.method==="POST"&&/^\/api\/v1\/cabinet\/import\/batches\/[^/]+\/reverse$/.test(url.pathname)){
          state.calls++;
          const response=await original(input,init);
          if(response.ok&&!state.lost){
            state.lost=true;await response.text();
            return new Response('{"reversed":',{status:200,headers:{"Content-Type":"application/json"}});
          }
          return response;
        }
        return original(input,init);
      };
    }.toString()+")()");
    await b.navigate(origin+"/cabinet/ledger","!document.querySelector('#workspace').hidden");
    await click("#import-history > summary");await waitText("import-history-status","Последние 2 пакетов");
    await click('[data-import-batch="'+mixed.batch_id+'"]');await waitText("import-batch-state","Пакет проведён");
    assert.ok(await b.evaluate("document.querySelector('#import-reverse-submit').disabled"));
    await click("#import-reverse-confirm");
    assert.ok(await b.evaluate("document.querySelector('#import-reverse-confirm').getBoundingClientRect().width<=32"),"Confirmation checkbox must not stretch to full control width");
    await b.capture(join(folder,width+"-import-reverse-confirm.png"),"#import-history-detail");
    await click("#import-reverse-submit");await waitText("import-reverse-status","Отмена не подтверждена");
    assert.equal(await b.evaluate("window.__reverse.calls"),1,"Never automatically repeat a mutation");
    const after=await api("/export");
    assert.equal(after.operations.length,before.operations.length+2);
    await click("#import-reverse-submit");await waitText("import-batch-state","Пакет отменён");
    assert.deepEqual(await api("/export"),after);
    const detail=await api("/import/batches/"+mixed.batch_id);
    assert.ok(detail.reversed_at);assert.equal(detail.operations.length,2);
    for(const row of detail.operations){
      assert.ok(row.reversal_operation_id);
      const opposite=after.entries.filter(e=>e.operation_id===row.reversal_operation_id);
      assert.equal(opposite.length,2);
      for(const entry of opposite){
        const prior=after.entries.find(e=>e.operation_id===row.id&&e.account_id===entry.account_id);
        assert.equal(entry.amount,prior.amount.startsWith("-")?prior.amount.slice(1):"-"+prior.amount);
      }
      assert.equal(after.operations.find(o=>o.id===row.reversal_operation_id).happened_on,date);
    }
    const balances=await api("/accounts");
    assert.equal(balances.find(a=>a.id===cash).balance,"1100.20");
    assert.equal(balances.find(a=>a.id===savings).balance,"0.00");
    assert.equal(balances.find(a=>a.id===expense).balance,"0.00");
    assert.equal(balances.find(a=>a.id===income).balance,"-100.20");
    const match=await api("/import/reconcile",{account_id:cash,from:date,through:date,bank_opening:"1000",bank_closing:"1100.20"});
    assert.equal(match.matches,true);
    const operations=await api("/operations");
    for(const row of detail.operations)
      assert.ok([row.id,row.reversal_operation_id].every(id=>operations.find(o=>o.id===id).reversed));
    const purchaseRow=detail.operations.find(o=>o.label==="Покупка");
    const outPlan=(await api("/plans",{account_id:cash,due_on:date,label:"Неисполненный расход",amount:"-20.01"})).ids[0];
    const inPlan=(await api("/plans",{account_id:cash,due_on:date,label:"Неисполненный доход",amount:"20.01"})).ids[0];
    await api("/plans/"+outPlan+"/match",{operation_id:purchaseRow.id,amount:"20.01"},422);
    await api("/plans/"+inPlan+"/match",{operation_id:purchaseRow.reversal_operation_id,amount:"20.01"},422);
    const beforeRejected=await api("/export");
    await api("/import",{...request,csv:header+purchase},422);
    await api("/import",{...request,csv:header+purchase,commit:true},422);
    assert.deepEqual(await api("/export"),beforeRejected);
    // Race a plan allocation against cancelling a new import. Exactly one wins.
    const extra=await post(header+"race;"+date+";Гонка;Доход;Карта;1,23");
    const racePlan=(await api("/plans",{account_id:cash,due_on:date,label:"Гонка",amount:"1.23"})).ids[0];
    const race=await run(async(batch,plan,operation)=>{
      const post=(path,body)=>fetch("/api/v1/cabinet"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(r=>r.status);
      return Promise.all([post("/import/batches/"+batch+"/reverse",{confirm:true}),
        post("/plans/"+plan+"/match",{operation_id:operation,amount:"1.23"})]);
    },extra.batch_id,racePlan,extra.operations[0].id);
    assert.deepEqual([...race].sort((a,b)=>a-b),[200,422]);
    await b.capture(join(folder,width+"-import-reversed.png"),"#import-history-detail");
    assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
    await click("#logout");
    await b.wait("!document.querySelector('#access').hidden && document.querySelector('#workspace').hidden","Logout");
    await api("/register",{login:"foreign-"+randomUUID().slice(0,12),password},201);
    await api(path(mixed.batch_id),{confirm:true},404);
    assert.deepEqual(await api("/import/batches"),[]);
    assert.deepEqual(b.errors,[]);
    console.log(width+"px import reversal: linked batch rollback, explicit confirmation, historical compensation, lost receipt, preserved overlap, reimport guard, plan race and isolation passed.");
  }finally{await b.close();}
}
