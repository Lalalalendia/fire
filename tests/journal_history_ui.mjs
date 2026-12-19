import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root="/api/v1/cabinet";
const password="synthetic journal history test password", login="journal-"+randomUUID().slice(0,12);
const passwordInput={login,password};
const date="2024-02-29", earlier="2024-02-28";
let cookie;
async function request(path,body,status=200) {
  const headers={Origin:origin,"Content-Type":"application/json"};
  if(cookie) headers.Cookie=cookie;
  const response=await fetch(origin+root+path,{headers,method:body===undefined?"GET":"POST",
    body:body===undefined?undefined:JSON.stringify(body)});
  const text=await response.text();
  assert.equal(response.status,status,path+" "+text);
  return {data:JSON.parse(text),cookie:response.headers.get("set-cookie")?.split(";")[0]};
}
const api=async (...args)=>(await request(...args)).data;
cookie=(await request("/register",passwordInput,201)).cookie;
const account=async (label,kind)=>(await api("/accounts",{label,kind,currency:"RUB"})).id;
const a=await account("Карта A","cash"),b=await account("Карта B","cash");
const expense=await account("Покупки","expense"),income=await account("Доходы","income");
const equity=await account("Входящие остатки","equity");
const tx=async (label,account_id,against,amount,happened_on=date)=>
  (await api("/operations",{id:randomUUID(),label,happened_on,
    entries:[{account_id,amount},{account_id:against,amount:amount.startsWith("-")?amount.slice(1):"-"+amount}]})).id;
const opening=await tx("Был остаток",a,equity,"100.05",earlier);
const wrong=await tx("Ошиблась сумма",a,expense,"-12.40");
const excluded=await tx("Связанная оплата",a,expense,"-1.42");
const plan=(await api("/plans",{account_id:a,due_on:date,label:"Связанная оплата",amount:"-1.42"})).ids[0];
await api("/plans/"+plan+"/match",{operation_id:excluded,amount:"1.42"});
assert.equal((await api("/operations")).find(o=>o.id===excluded).can_reverse,false);
await api("/operations/"+excluded+"/reverse",{confirm:true},422);
await api("/operations/"+wrong+"/reverse",{confirm:false},422);
const template={source:"Общий Банк",currency:"RUB",commit:false,mapping:{
  delimiter:"semicolon",date_format:"iso",id:0,date:1,label:2,amount:3,
  statement_account:a,income_account:income,expense_account:expense
}};
const encoded=(id,label,amount)=>[id,date,label,amount].join(";");
const mapped=(rows,account_id=a)=>({...template,mapping:{...template.mapping,statement_account:account_id},
  csv:"id;date;label;amount\n"+rows.join("\n")});
const commit=async body=>{
  const preview=await api("/import",body);
  return api("/import",{...body,preview_token:preview.preview_token,commit:true});
};
// A previous installation used the same deterministic identifier as the
// classic CSV import. Seed that exact operation via the classic entry point.
const legacy={source:template.source,currency:"RUB",commit:false,
  csv:"id;date;label;from;to;amount\nlegacy;"+date+";Старый импорт;Доходы;Карта A;3.21"};
const legacyCommit=await commit(legacy);
const replay=await commit(mapped([encoded("legacy","Старый импорт","3.21")]));
assert.deepEqual([replay.existing_count,replay.operations[0].id],[1,legacyCommit.operations[0].id]);
await api("/operations/"+legacyCommit.operations[0].id+"/reverse",{confirm:true},422);
const importA=mapped([encoded("same-id","Выписка A","1.23")]);
const importB=mapped([encoded("same-id","Выписка B","4.56")],b);
const commitA=await commit(importA), commitB=await commit(importB);
assert.notEqual(commitA.operations[0].id,commitB.operations[0].id);
assert.equal((await commit(importA)).batch_id,commitA.batch_id);
assert.equal((await commit(importB)).batch_id,commitB.batch_id);
const classicB={source:template.source,currency:"RUB",commit:false,
  csv:"id;date;label;from;to;amount\nsame-id;"+date+";Выписка B;Доходы;Карта B;4.56"};
const classicReplay=await commit(classicB);
assert.equal(classicReplay.existing_count,1);
assert.equal(classicReplay.operations[0].id,commitB.operations[0].id);
await api("/import",{...classicB,csv:classicB.csv.replace("4.56","4.57")},409);

const formerScoped=await commit(mapped([encoded("legacy","Независимая запись","2.24")],b));
assert.notEqual(formerScoped.operations[0].id,legacyCommit.operations[0].id);
const bulk=await commit(mapped(Array.from({length:201},(_,i)=>encoded("more-"+i,"Из выписки "+i,"0.01")),b));
assert.equal(bulk.new_count,201);
const firstPage=await api("/operations");
assert.equal(firstPage.length,200);
assert.ok(!firstPage.some(o=>o.id===opening));
const secondPage=await api("/operations?before="+firstPage.at(-1).id);
assert.ok(secondPage.some(o=>o.id===opening));
assert.ok(secondPage.every(o=>!firstPage.some(f=>f.id===o.id)));

// A valid maximum individual amount can exceed the optional aggregate forecast's bounds.
await tx("Крупный остаток",b,equity,"1000000000000.00");
const browserRun=await browser(390,900);
try {
  const evaluate=(fn,...args)=>browserRun.evaluate("("+fn.toString()+")("+args.map(x=>JSON.stringify(x)).join(",")+")");
  await browserRun.navigate(origin+"/cabinet/ledger","!document.querySelector('#access').hidden");
  await evaluate(values=>{
    const f=document.querySelector("#access");
    f.elements.login.value=values.login;
    f.elements.password.value=values.password;
    f.requestSubmit();
  },passwordInput);
  await browserRun.wait("document.querySelectorAll('#operation-rows tr').length===200","journal after signing in");
  await browserRun.wait("document.querySelector('#calendar-status').textContent.includes('начальный остаток')","optional forecast failure separated from journal");
  await browserRun.trustedClick("#operation-more");
  await browserRun.wait("document.querySelector('#operation-rows').textContent.includes('Был остаток')","open older history");
  assert.ok(await browserRun.evaluate("document.querySelector('#operation-more').hidden"));
  const button='[data-reverse-operation="'+wrong+'"]';
  await browserRun.trustedClick(button);
  await browserRun.wait("document.querySelector('#operation-reverse').open","reversal prompt");
  await browserRun.trustedClick("#operation-reverse-cancel");
  await browserRun.wait("!document.querySelector('#operation-reverse').open","cancel reversal prompt");
  assert.equal((await api("/export")).manual_journal_reversals.length,0);
  await browserRun.trustedClick(button);
  await browserRun.trustedClick("#operation-reverse-submit");
  await browserRun.wait("document.querySelector('#operation-list-status').textContent.includes('Операция отменена')","reversal confirmed");
  const out=await api("/export");
  const entry=out.manual_journal_reversals.find(r=>r.operation_id===wrong);
  assert.ok(entry);
  assert.equal(out.operations.find(r=>r.id===entry.reversal_operation_id).happened_on,date);
  assert.equal(out.entries.find(r=>r.operation_id===entry.reversal_operation_id && r.account_id===a).amount,"12.40");
  assert.equal((await api("/operations/"+wrong+"/reverse",{confirm:true})).reversal_operation_id,entry.reversal_operation_id);
  await api("/operations/"+entry.reversal_operation_id+"/reverse",{confirm:true},422);
  const limit=(await api("/operations")).at(-1).id;
  const newest=await api("/operations");
  const older=await api("/operations?before="+limit);
  for(const id of [wrong,entry.reversal_operation_id]){
    const state=[...newest,...older].find(entry=>entry.id===id);
    assert.ok(state.reversed && !state.can_reverse);
  }
  assert.deepEqual(browserRun.errors,[]);
} finally { await browserRun.close(); }
console.log("Journal history: account-scoped bank IDs, v1 replay, optional calendar failure, 200+ rows and explicit append-only manual reversal passed.");
