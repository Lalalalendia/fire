import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const b=await browser(375,900);
const run=(fn,...args)=>b.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
const set=values=>run(values=>{
  const form=document.querySelector("#tool-form");
  for(const [name,value] of Object.entries(values)){
    form.elements[name].value=value;
    form.elements[name].dispatchEvent(new Event("input",{bubbles:true}));
  }
},values);
const submit=()=>run(()=>document.querySelector("#tool-form").requestSubmit());
const output=text=>b.wait("document.querySelector('#tool-output').textContent.includes("+JSON.stringify(text)+")",text);
const api=(path,body,status)=>run(async(path,body,status)=>{
  const response=await fetch("/api/v1/cabinet"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(response.status!==status)throw Error(path+" "+response.status+" "+await response.text());
},path,body,status);

try{
  await b.navigate(origin+"/tools?tool=ofz-strategies");
  const quotes=await b.evaluate("document.querySelector('#tool-form').elements.quotes.value");
  await set({horizon:"3"});await submit();
  await output("Котировки после горизонта остаются в редакторе");
  assert.equal(await b.evaluate("document.querySelectorAll('[data-ofz-summary] tbody tr').length"),4);
  assert.equal(await b.evaluate("document.querySelector('#tool-form').elements.quotes.value"),quotes);
  await set({horizon:"24"});await submit();await output("Четыре стратегии");
  assert.equal(await b.evaluate("document.querySelector('#tool-form').elements.quotes.value"),quotes);

  await b.navigate(origin+"/tools?tool=bond");
  await set({settlement:"2026-12-01",nominal:"1000",quantity:"2",clean:"100",accrued:"0",commission:"0",flows:"2026-12-02;75;1000"});
  await submit();await output("За пределами диапазона от −99,99% до 10 000% годовых.");
  assert.match(await b.evaluate("document.querySelector('#tool-output .calc-hero').textContent"),/Не рассчитана.*10 000% годовых.*150,00/s);
  await set({flows:"2026-12-02;0,01;1000"});await submit();await output("0.365665");

  await b.navigate(origin+"/tools?tool=ladder");
  await set({opening:"100000",reserve:"0",deposits:"",bonds:"",events:""});
  await submit();await output("Нет движений");
  let row=await run(()=>[...document.querySelector("#tool-output tbody tr").cells].map(x=>x.textContent));
  assert.equal(row.length,5);assert.equal(row[1],row[3]);assert.equal(row[1],row[4]);assert.match(row[1],/100\s000,00/);
  await set({events:"2026-12-01;out;25000;Контрольный расход"});await submit();await output("Контрольный расход");
  row=await run(()=>[...document.querySelector("#tool-output tbody tr").cells].map(x=>x.textContent));
  assert.match(row[1],/100\s000,00/);assert.match(row[4],/75\s000,00/);assert.doesNotMatch(row[2],/Начальный остаток/);

  await b.navigate(origin+"/cabinet");
  await api("/register",{login:"audit2-bond-"+randomUUID().slice(0,12),password:"local synthetic audit2 password fixture"},201);
  const object=randomUUID(),id=randomUUID(),as_of="2026-12-19";
  await api("/portfolios",{id,label:"QA55 портфель",input:{as_of,trades:[],marks:[]}},200);
  await api("/objects",{id:object,kind:"portfolio",label:"QA55 объект"},200);
  await api("/objects/"+object+"/portfolio",{portfolio_id:id},200);
  await b.navigate(origin+"/cabinet/objects/"+object,"Boolean(document.querySelector('#object-portfolio-link:not([hidden])[href]'))");
  const editorUrl=await b.evaluate("document.getElementById('object-portfolio-link').href");
  assert.equal(editorUrl,origin+"/tools?portfolio="+id);
  await b.navigate(editorUrl);
  await b.wait("document.getElementById('portfolio-save-form')?.elements.label.value==='QA55 портфель'","Saved portfolio loaded");
  assert.deepEqual(await run(()=>{const date=document.querySelector('#tool-form [name=as_of]');return [date.value,date.parentElement.querySelector('.calc-date-display').textContent];}),[as_of,"19.12.2026"]);
  assert.deepEqual(b.errors,[]);
  console.log("QA52–55 PASS: shorter OFZ horizon preserves quotes, extreme yield explains range, opening funds are not zero, saved date matches its label.");
}finally{await b.close();}
