// Real browser/PostgreSQL: explicit column mapping, account UUIDs and transfer semantics.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const today=new Date().toISOString().slice(0,10),localDate=today.split("-").reverse().join(".");
const csv='Описание;Сумма;Валюта;Номер;Дата\n"Зарплата; премия";+1 000,20;RUB;row1;'+localDate+
  '\nПокупка;-20,01;RUB;row2;'+localDate;
for(const width of [375,1440]){
  const b=await browser(width,900);
  const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
  const api=(path,body,status=200)=>run(async(path,body,status)=>{
    const response=await fetch("/api/v1/cabinet"+path,body===null?undefined:{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(response.status!==status)throw Error(path+" HTTP "+response.status+" "+await response.text());
    return response.json();
  },path,body??null,status);
  const click=selector=>run(selector=>document.querySelector(selector).click(),selector);
  const status=message=>b.wait("document.querySelector('#import-status').textContent.includes("+JSON.stringify(message)+")",message);
  const fields=values=>run(values=>{
    const f=document.querySelector("#import-form");
    for(const [name,value] of Object.entries(values)){
      f.elements[name].value=value;f.elements[name].dispatchEvent(new Event("input",{bubbles:true}));
      f.elements[name].dispatchEvent(new Event("change",{bubbles:true}));
    }
  },values);
  try{
    await b.navigate(origin+"/cabinet","!document.querySelector('#object-access').hidden");
    await api("/register",{login:"mapped-"+randomUUID().slice(0,12),password:"synthetic mapped CSV password"},201);
    const account=async(kind,label,currency="RUB")=>(await api("/accounts",{kind,label,currency})).id;
    const statement=await account("cash","Карта"),other=await account("cash","Карта");
    const income=await account("income","Зарплата"),expense=await account("expense","Покупки");
    const usd=await account("cash","USD","USD");
    const mapping={delimiter:"semicolon",date_format:"day_month_year",id:3,date:4,label:0,amount:1,
      currency_column:2,statement_account:statement,income_account:income,expense_account:expense};
    const request={source:"Банк — карта 1234",currency:"RUB",csv,mapping,commit:false};
    const before=await api("/export");
    const headers=await api("/import/columns",{csv,delimiter:"semicolon"});
    assert.deepEqual(headers.columns,["Описание","Сумма","Валюта","Номер","Дата"]);
    const preview=await api("/import",request);
    assert.equal(preview.count,2);assert.equal(preview.new_count,2);
    assert.equal(preview.operations[0].to_id,statement);assert.equal(preview.operations[1].from_id,statement);
    assert.deepEqual(await api("/export"),before);
    await api("/import",{...request,commit:true},422);
    await api("/import",{...request,commit:true,preview_token:preview.preview_token,mapping:{...mapping,statement_account:other}},422);
    await api("/import",{...request,mapping:{...mapping,statement_account:usd}},422);
    await api("/import",{...request,mapping:{...mapping,amount:3}},422);
    await api("/import",{...request,mapping:{...mapping,expense_account:statement}},422);
    await api("/import",{...request,mapping:{...mapping,expense_account:null}},422);
    await api("/import",{...request,mapping:{...mapping,date_format:"iso"}},422);
    await api("/import",{...request,csv:csv.replace(";RUB;row2",";USD;row2")},422);
    await api("/import",{...request,csv:csv.replace("-20,01","-20,001")},422);
    await api("/import",{...request,csv:csv.replace(";row2;",";row1;")},422);
    assert.deepEqual(await api("/export"),before);
    await b.navigate(origin+"/cabinet/ledger","!document.querySelector('#workspace').hidden");
    await click("#import-panel > summary");
    await fields({mode:"bank",source:request.source,currency:"RUB",csv,map_date_format:"day_month_year"});
    await click("#import-read-columns");await status("Колонки прочитаны");
    await fields({map_id:"3",map_date:"4",map_label:"0",map_amount:"1",map_currency:"2",map_statement:statement,
      map_income:income,map_expense:expense});
    assert.equal(await b.evaluate("document.querySelector('#import-form').elements.map_statement.options.length"),3);
    await b.capture(join(folder,width+"-bank-csv-mapping.png"),"#import-mapping");
    await click("#import-form button[type=submit]");await status("Новых операций: 2");
    assert.deepEqual(await api("/export"),before);
    assert.match(await b.evaluate("document.querySelector('#import-rows').textContent"),/Зарплата; премия/);
    await b.capture(join(folder,width+"-bank-csv-preview.png"),"#import-status");
    await click("#apply-import");await status("Добавлено: 2. Уже в журнале: 0.");
    let balance=await api("/accounts");
    assert.equal(balance.find(x=>x.id===statement).balance,"980.19");
    assert.equal(balance.find(x=>x.id===other).balance,"0");
    assert.equal(balance.find(x=>x.id===expense).balance,"20.01");
    await click("#import-form button[type=submit]");await status("Уже в журнале: 2.");
    // A transfer is explicitly mapped to another cash account, not to an expense.
    const transfer={...request,csv:"Номер,Дата,Описание,Сумма\nrow3,"+today+",Перевод,-50.00",
      mapping:{...mapping,delimiter:"comma",date_format:"iso",id:0,date:1,label:2,amount:3,
        currency_column:null,expense_account:other}};
    const next=await api("/import",transfer);
    await api("/import",{...transfer,commit:true,preview_token:next.preview_token});
    balance=await api("/accounts");
    assert.equal(balance.find(x=>x.id===statement).balance,"930.19");
    assert.equal(balance.find(x=>x.id===other).balance,"50.00");
    assert.equal(balance.find(x=>x.id===expense).balance,"20.01");
    assert.equal((await api("/export")).operations.length,before.operations.length+3);
    assert.ok(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"));
    assert.deepEqual(b.errors,[]);
    console.log(width+"px mapped bank CSV: header columns, UUID despite duplicate labels, exact signed decimals, invalid mapping rollback, no duplicates, explicit transfer passed.");
  }finally{await b.close();}
}
