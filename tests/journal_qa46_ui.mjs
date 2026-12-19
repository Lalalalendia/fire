import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root="/api/v1/cabinet", day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
const today=day(0), tomorrow=day(1), old="2023-02-01";
const who={login:"qa-journal-"+randomUUID().slice(0,10),password:"synthetic ledger testing only"};
let cookie="";
async function request(path,body,expected=200) {
  const response=await fetch(origin+root+path,{
    headers:{Cookie:cookie,Origin:origin,"Content-Type":"application/json"},
    method:body===undefined?"GET":"POST", body:body===undefined?undefined:JSON.stringify(body),
  });
  assert.equal(response.status,expected,path);
  cookie=response.headers.get("set-cookie")?.split(";")[0]??cookie;
  return response.status===204?null:response.json();
}
await request("/register",who,201);
const cash=await request("/accounts",{kind:"cash",label:"Таблица А",currency:"RUB"});
const other=await request("/accounts",{kind:"cash",label:"Таблица Б",currency:"RUB"});
const exp=await request("/accounts",{kind:"expense",label:"Покупки",currency:"RUB"});
const inc=await request("/accounts",{kind:"income",label:"Доходы",currency:"RUB"});
const opening=await request("/accounts",{kind:"equity",label:"Остатки",currency:"RUB"});
const duplicate=()=>request("/accounts",{kind:"cash",label:"Повторяемое имя",currency:"RUB"});
const same1=await duplicate(),same2=await duplicate(), dup=[same1.id,same2.id].map(x=>x.slice(0,8));
const movement=async (label, debit, amount, credit=exp.id, date=today)=>{
  const id=randomUUID();
  await request("/operations",{id,label,happened_on:date,entries:[{account_id:debit,amount},{account_id:credit,amount:amount.startsWith("-")?amount.slice(1):"-"+amount}]});
  return id;
};
const exact=await movement("Первый старый расход",cash.id,"-5.01");
await movement("Инициализация",cash.id,"1000.01",opening.id,old);
const namedShort=await movement("Одно название",cash.id,"-27.13");
const namedLong=await movement("Одно название",cash.id,"-3500");
const reversed=await movement("Исправляемый расход",cash.id,"-0.01");
const compensate=await request("/operations/"+reversed+"/reverse",{confirm:true});
const plan=async(label,amount,due_on=today,occurrences=1)=>(await request("/plans",{account_id:cash.id,label,amount,due_on,occurrences})).ids[0];
const p=await plan("Сверка расходов","-102.03",day(2));
const linked=await plan("Ошибочная связь","-125.50",day(2));
for(let i=0;i<4;i++)await plan("Старые 100 "+i,"10.00",old,100);
const csv=(rows,account=other.id)=>({source:"QA CSV",currency:"RUB",commit:false,mapping:{
    delimiter:"semicolon",date_format:"iso",id:0,date:1,label:2,amount:3,
    statement_account:account,income_account:inc.id,expense_account:exp.id,
  },csv:"id;date;label;amount\n"+rows.join("\n")});
const bulk=csv(Array.from({length:201},(_,i)=>[i,today,"Поздняя строка "+i,"+0.01"].join(";")));
async function commit(data) {
  const preview=await request("/import",data);
  return request("/import",{...data,commit:true,preview_token:preview.preview_token});
}
await commit(bulk);
assert.ok(!(await request("/operations")).some(o=>o.id===exact));
const imported=await commit(csv(["unlink;"+today+";Из выписки;-125.50"],cash.id));
const source=imported.operations[0].id;
const matchPath="/plans/"+linked+"/match", unlinkPath="/plans/"+linked+"/unlink";
await request(matchPath,{operation_id:source,amount:"125.50"});
await request("/import/batches/"+imported.batch_id+"/reverse",{confirm:true},422);
await request("/calendar?as_of="+tomorrow+"&through="+tomorrow,undefined,422);
await request("/fx?date="+tomorrow+"&currency=RUB",undefined,422);
assert.match((await request("/import/reconcile",{account_id:cash.id,from:today,through:tomorrow,
  bank_opening:"0",bank_closing:"0"},422)).error,/дат/);
// A different payload must not silently reuse the first receipt.
const receipt={request_id:randomUUID(),label:"API идемпотентность",account_id:cash.id,amount:"1.00",due_on:today,occurrences:3};
const [first,second]=await Promise.all([request("/plans",receipt),request("/plans",receipt)]);
assert.deepEqual(first,second);assert.equal(new Set(first.ids).size,3);
await request("/plans",{...receipt,amount:"1.01"},409);
assert.equal((await request("/plans/view?plan="+first.ids[0])).plans[0].amount,"1.00");

const b=await browser(390,900);
const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(x=>JSON.stringify(x)).join(",")+")");
const selector=(id,field)=>"#"+id+" [name="+field+"]";
const fill=(id,fields)=>run((id,fields)=>{
  const f=document.getElementById(id);
  for(const [name,value] of Object.entries(fields)){
    f.elements[name].value=value;f.elements[name].dispatchEvent(new Event("input",{bubbles:true}));
  }
},id,fields);
const submit=id=>run(id=>document.getElementById(id).requestSubmit(),id);
const click=s=>run(s=>document.querySelector(s).click(),s);
const text=(id,match)=>b.wait("document.getElementById("+JSON.stringify(id)+").textContent.includes("+JSON.stringify(match)+")",match);
try{
  // Register + confirmed credentials before secondary refresh (QA-04).
  await b.initScript(`(()=>{window.__fail={};window.__lost={};const auth=window.fetch.bind(window);
    window.fetch=async (resource,opts)=>{
      const url=new URL(typeof resource==="string"?resource:resource.url,location.origin);
      const path=url.pathname;
      if(window.__fail[path]){
        window.__fail[path]--;
        return new Response("Unavailable",{status:502});
      }
      const result=await auth(resource,opts);
      if(opts?.method==="POST"&&window.__lost[path]){
        window.__lost[path]--;
        if(result.ok)throw Error("synthetic response loss after commit");
      }
      return result;
    };})();`);
  await b.navigate(origin+"/cabinet/ledger","!document.querySelector('#access').hidden");
  await b.wait("document.querySelector('#access button').disabled===false","ready registration");
  await run(()=>{
    window.__fail["/api/v1/cabinet/accounts"]=1;
    const mode=document.querySelector("#access [name=mode]");mode.value="register";mode.dispatchEvent(new Event("change"));
  });
  await fill("access",{login:who.login+"-new",password:who.password});
  await submit("access");
  await b.wait("!document.querySelector('#recovery-result').hidden&&document.querySelector('#recovery-code').value.length>0","recovery code on 502");
  await text("cabinet-status","Не удалось");
  assert.ok(await b.evaluate("!document.querySelector('#recovery-result').closest('[hidden]')"));
  // Switch back to the data fixture. Simulate a single failing optional section (QA-05).
  await run(()=>{
    window.__fail["/api/v1/cabinet/goals"]=1;
    const mode=document.querySelector("#access [name=mode]");mode.value="login";mode.dispatchEvent(new Event("change"));
  });
  await fill("access",who);
  await submit("access");
  await b.wait("!document.querySelector('#workspace').hidden&&document.querySelector('#operation-rows tr')","journal stays usable");
  await text("journal-load-status","цели");
  // A 400-entry legacy list cannot hide upcoming unpaid expenses (QA-24).
  await text("agenda-status","— 1.");
  // Distinguishable cash choices on both forms (QA-12).
  for(const [id,field] of [["operation-form","credit"],["plan-form","account_id"]]){
    const all=await run(s=>[...document.querySelector(s).options].map(o=>o.textContent),selector(id,field));
    for(const word of dup)assert.ok(all.some(x=>x.includes(word)));
  }
  // Lost successful responses from each mutation (QA-01–03).
  for(const [endpoint,form,fields,success] of [
    ["accounts","account-form",{label:"🙂".repeat(100),kind:"cash",currency:"RUB"},"Счёт добавлен"],
    ["plans","plan-form",{label:"Повтор серии",account_id:cash.id,due_on:today,occurrences:"3",direction:"in",amount:"4,21"},"План добавлен"],
    ["goals","goal-form",{label:"Повтор цели",currency:"RUB",starts_on:today,ends_on:tomorrow,target:"200,01"},"Цель добавлена"],
  ]){
    await run(path=>window.__lost["/api/v1/cabinet/"+path.toLowerCase()]=1,endpoint);
    await fill(form,fields);await submit(form);await text("cabinet-status","дубля не будет");
    await submit(form);await text("cabinet-status",success);
  }
  const doc=await request("/export");
  assert.equal(doc.accounts.filter(x=>x.label==="🙂".repeat(100)).length,1);
  assert.equal(doc.plans.filter(x=>x.label==="Повтор серии").length,3);
  assert.equal(doc.income_goals.filter(x=>x.label==="Повтор цели").length,1);
  // Unsupported CSVs leave existing data intact (QA-11).
  await fill("import-form",{csv:"row;label\n1;existing"});
  for(const size of [49153,1]){
    await run(size=>{
      const input=document.getElementById("import-file"),transfer=new DataTransfer();
      transfer.items.add(new File([new Uint8Array(size).fill(0xc0)],"bad.csv"));
      input.files=transfer.files;input.dispatchEvent(new Event("change",{bubbles:true}));
    },size);
    await text("import-status","Введённый текст сохранён");
    assert.equal(await b.evaluate("document.querySelector('#import-form [name=csv]').value"),"row;label\n1;existing");
  }
  // UTC facts and future-date controls (QA-14, QA-25, QA-42, QA-44).
  for(const [id,field] of [["operation-form","happened_on"],["calendar-form","as_of"],["valuation-form","date"],["statement-reconcile-form","through"]]){
    assert.equal(await b.evaluate("document.querySelector("+JSON.stringify(selector(id,field))+").max"),today);
  }
  await fill("calendar-form",{as_of:tomorrow});await text("calendar-status","в будущем");
  await fill("valuation-form",{date:tomorrow});await text("capital-total","в будущем");
  assert.equal(await b.evaluate("document.querySelector('#capital-rows').children.length"),0);
  // NBSP grouping accepted (QA-26).
  await run(()=>document.getElementById("statement-reconcile").open=true);
  await fill("statement-reconcile-form",{account_id:cash.id,from:today,through:today,bank_opening:"1\u00a0000,01",bank_closing:"1\u202f000,01"});
  await submit("statement-reconcile-form");await text("statement-reconcile-status","Обнаружено расхождение");
  // Status identifies correction rows rather than marking them as reversed (QA-41).
  await click("#operation-more");
  await text("operation-rows","(компенсация)");
  assert.match(await b.evaluate("document.querySelector('[data-operation-id="+JSON.stringify(compensate.reversal_operation_id)+"]').textContent"),/компенсация/);
  // Payment link, aged candidates, duplicate labels with different amounts (QA-22, QA-43, QA-46).
  await run(id=>location.hash="#plan-"+id,p);
  await b.wait("document.querySelector('#plan-view').value==='one'&&document.querySelectorAll('#plan-rows tr').length===1","deep linked payment");
  await click("#plan-"+p+" button");
  await b.wait("document.querySelector('.plan-match select')?.options.length>2","payment candidates");
  const opts=await b.evaluate("[...document.querySelector('.plan-match select').options].map(o=>[o.value,o.textContent])");
  assert.ok(opts.some(([id])=>id===exact));
  assert.match(opts.find(([id])=>id===namedShort)[1],/-27\.13/);
  assert.match(opts.find(([id])=>id===namedLong)[1],/-3500/);
  await click('#journal-shortcuts [href="#plan-heading"]');
  await b.wait("document.querySelector('#plan-view').value==='soon'","back to upcoming payments");
  // Fail a replacement filter: stale result is not shown (QA-27).
  await run(()=>{
    window.__fail["/api/v1/cabinet/plans/view"]=1;
    const v=document.getElementById("plan-view");v.value="all";v.dispatchEvent(new Event("change",{bubbles:true}));
  });
  await text("plan-result","Не удалось загрузить платежи");
  assert.equal(await b.evaluate("document.querySelectorAll('#plan-rows tr').length"),0);

  // Detach one link without erasing a fact, then reverse the imported batch (QA-45).
  await run(id=>location.hash="#plan-"+id,linked);
  await b.wait("!!document.querySelector('#plan-"+linked+" button')","fully paid link still manageable");
  await click("#plan-"+linked+" button");
  await text("plan-"+linked,"Снять связь");
  const prior=(await request("/plans/"+linked+"/links"))[0];
  await run(id=>Array.from(document.querySelectorAll("#plan-"+id+" button")).find(b=>b.textContent==="Снять связь").click(),linked);
  await run(id=>Array.from(document.querySelectorAll("#plan-"+id+" button")).find(b=>b.textContent==="Подтвердить снятие связи"&&!b.hidden).click(),linked);
  await text("cabinet-status","Связь снята");
  assert.equal((await request("/plans/view?plan="+linked)).plans[0].remaining,"125.50");
  assert.ok((await request("/export")).operations.some(o=>o.id===source));
  await request(matchPath,{operation_id:source,amount:"125.50"});
  await request(unlinkPath,{operation_id:source,revision:prior.revision,confirm:true},409);
  const current=(await request("/plans/"+linked+"/links"))[0];
  await request(unlinkPath,{operation_id:source,revision:current.revision,confirm:true});
  await request("/import/batches/"+imported.batch_id+"/reverse",{confirm:true});
  assert.deepEqual(b.errors,[]);
}finally{await b.close();}
console.log("Journal QA: lost receipts, registration, optional endpoints, CSV, dates, plan paging, detach and accurate reversal labels.");
