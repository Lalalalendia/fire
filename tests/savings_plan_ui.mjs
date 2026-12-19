import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const today=new Date().toISOString().slice(0,10);
const next=new Date(Date.now()+86400000);
const monthEnd=new Date(Date.UTC(next.getUTCFullYear(),next.getUTCMonth()+1,0)).toISOString().slice(0,10);
const b=await browser(375,850);
const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(x=>JSON.stringify(x)).join(",")+")");
const api=(path,body)=>run(async(path,body)=>{
  const response=await fetch("/api/v1/cabinet"+path,body?{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
  }:undefined);
  if(!response.ok)throw Error(path+" "+response.status+" "+await response.text());
  return response.json();
},path,body??null);

try {
  await b.navigate(origin+"/cabinet");
  await api("/register",{login:"intplan-"+randomUUID().slice(0,12),password:"savings plan fixture"});
  const [source,payout,equity]=await Promise.all(
    [["Накопления","cash"],["Карта","cash"],["Начало","equity"]].map(([label,kind])=>api("/accounts",{kind,label,currency:"RUB"}))
  );
  const id=randomUUID(), path="/objects/"+id+"/daily-savings";
  await api("/objects",{id,kind:"savings",label:"Тестовый накопительный счёт"});
  await api("/operations",{id:randomUUID(),happened_on:today,label:"Начальный остаток",entries:[
    {account_id:source.id,amount:"36500"},{account_id:equity.id,amount:"-36500"}]});
  await api(path,{revision:1,account_id:source.id,terms:{balance_on:today,annual_percent:"10",
    payment:"monthly_payout",include_interest_in_calendar:true,payout_account_id:payout.id}});
  await api("/plans",{account_id:payout.id,due_on:monthEnd,amount:"50000",label:"Зарплата"});
  const calendar="/calendar?as_of="+today+"&through="+monthEnd;
  const before=await api(calendar);
  const eventLabels=x=>x.forecast.days.flatMap(day=>day.events.map(e=>e.label));
  assert.ok(eventLabels(before).some(label=>label.includes("Выплата процентов (прогноз)")));
  await b.navigate(origin+"/cabinet/objects/"+id, "Boolean(document.querySelector('[data-product-tile=savings-forecast]'))");
  await b.trustedClick('[data-product-tile=savings-forecast]');
  await b.trustedClick("#savings-future-rows details summary");
  await run(()=>{
    const form=document.querySelector("#savings-future-rows details form");
    form.querySelector("input").value="7,77";
  });
  await b.trustedClick("#savings-future-rows details form button");
  await b.wait("document.querySelector('#savings-future-rows').textContent.includes('Учтён отдельный план процентов')","selected interest amount");
  const after=await api(calendar);
  assert.ok(eventLabels(after).some(label=>label.includes("Проценты по плану")));
  assert.ok(eventLabels(after).includes("Зарплата"));
  assert.ok(!eventLabels(after).some(label=>label.includes("Выплата процентов (прогноз)")));
  assert.equal(Number(after.forecast.closing.RUB.amount??after.forecast.closing.RUB),86507.77);
  assert.equal(Number((await api(path)).balance.amount),36500);
  assert.deepEqual(b.errors,[]);
  console.log("Savings forecast: month-end salary is retained; explicit interest replaces only that projection; journal unchanged.");
} finally { await b.close(); }
