import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
for(const width of [375,1440]){
  const b=await browser(width,900), run=(f,...a)=>b.evaluate("("+f.toString()+")("+a.map(v=>JSON.stringify(v)).join(",")+")");
  const input={as_of:"2026-12-01",trades:[],marks:[]}, standalone=randomUUID(), bound=randomUUID(), object=randomUUID();
  const api=(path,body,status)=>run(async(path,body,status)=>{
    const r=await fetch("/api/v1/cabinet"+path,body===null?undefined:{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const result=r.status===204?null:await r.json();if(r.status!==status)throw Error(path+" "+r.status+" "+JSON.stringify(result));return result;
  },path,body??null,status??200);
  const credentials=()=>({login:"portfolio-home-"+randomUUID().slice(0,12),password:"synthetic portfolio fixture password"});
  try{
    await b.navigate(origin+"/cabinet");
    await api("/register",credentials(),201);
    await api("/portfolios",{id:standalone,label:"Сохранённый набор облигаций",input});
    await api("/portfolios",{id:bound,label:"Внутреннее имя связанного портфеля",input});
    await api("/objects",{id:object,kind:"portfolio",label:"Портфель как объект"});
    await api("/objects/"+object+"/portfolio",{portfolio_id:bound});
    for(let i=0;i<24;i++)await api("/portfolios",{id:randomUUID(),label:"Другой портфель "+i,input});

    const first=await api("/portfolios/standalone");
    assert.equal(first.portfolios.length,24);
    assert.ok(first.next);
    const rest=await api("/portfolios/standalone?"+new URLSearchParams({after_time:first.next.time,after_id:first.next.id}));
    assert.deepEqual(rest.portfolios.map(p=>p.id),[standalone]);
    assert.ok(!first.portfolios.some(p=>p.id===bound));
    assert.ok((await api("/portfolios")).some(p=>p.id===bound),"Legacy portfolio selector remains compatible");
    await api("/portfolios/standalone?after_id="+bound,null,422);
    const connectObject=randomUUID();
    await api("/objects",{id:connectObject,kind:"portfolio",label:"Вторая карточка"});
    await api("/accounts",{kind:"cash",label:"Тестовый счёт",currency:"RUB"});
    const report=await api("/summary?date="+input.as_of), empty=report.details.find(row=>row.id===object);
    assert.equal(empty.empty_portfolio,true);
    assert.equal(empty.partial,false);
    assert.equal(report.missing,1,"Only the actually unlinked object has no valuation");
    await b.navigate(origin+"/cabinet/objects/"+connectObject,"document.querySelector('#object-portfolio-form select')?.options.length>1");
    assert.ok(await run(id=>Array.from(document.querySelector("#object-portfolio-form select").options).some(o=>o.value===id),standalone));
    assert.ok(!await run(id=>Array.from(document.querySelector("#object-portfolio-form select").options).some(o=>o.value===id),bound));
    // Keep the remaining existing shelf assertions about the object count unchanged.
    const extraBefore=await api("/export");
    const before=extraBefore;

    await b.navigate(origin+"/cabinet","document.querySelector('#saved-portfolio-list')?.children.length===24");
    assert.equal(await b.evaluate("document.querySelector('#object-list').children.length"),2);
    assert.equal(await b.evaluate("document.querySelector('#new-saved-portfolio').getAttribute('href')"),"/tools?tool=portfolio&new=1");
    assert.doesNotMatch(await b.evaluate("document.querySelector('#saved-portfolio-list').textContent"),/Внутреннее имя связанного/);
    await run(()=>document.querySelector("#saved-portfolio-more").click());
    await b.wait("document.querySelector('#saved-portfolio-list').children.length===25 && document.querySelector('#saved-portfolio-more').hidden","Second portfolio page");
    assert.equal(await b.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
    await b.capture(join(folder,width+"-saved-portfolios.png"),"#saved-portfolio-shelf");
    await run(id=>document.querySelector('#saved-portfolio-list a[href="/tools?portfolio='+id+'"]').click(),standalone);
    await b.wait("document.querySelector('#portfolio-save-form')?.elements.label.value==='Сохранённый набор облигаций'","Existing portfolio opened without creating a copy");
    assert.deepEqual(await api("/export"),before);
    await run(()=>document.querySelector('nav a[href="/cabinet"]').click());
    await b.wait("Boolean(document.querySelector('#new-saved-portfolio')?.getClientRects().length)","Return to objects");
    await run(()=>document.querySelector("#new-saved-portfolio").click());
    await b.wait("Boolean(document.querySelector('#portfolio-draft-count')?.textContent.includes('Операций: 0 · Котировок: 0'))","New portfolio is empty, without the sample trades");
    await run(()=>document.querySelector("#tool-form").requestSubmit());
    await b.wait("!document.querySelector('#portfolio-save-form').hidden","Empty portfolio can be saved");
    await run(()=>{const f=document.querySelector("#portfolio-save-form");f.elements.label.value="Новый пустой портфель";f.requestSubmit();});
    await b.wait("document.querySelector('#tool-status').textContent.includes('Портфель сохранён')","Saved new portfolio");
    const id=await b.evaluate("new URLSearchParams(location.search).get('portfolio')");
    assert.ok(id&&id!==standalone&&id!==bound);
    await b.navigate(origin+"/cabinet","document.querySelector('#saved-portfolio-list')?.textContent.includes('Новый пустой портфель')");
    assert.ok((await api("/portfolios")).some(p=>p.id===id));
    const after=await api("/export");
    assert.equal(after.portfolios.length,before.portfolios.length+1);
    assert.deepEqual(after.objects,before.objects);
    assert.deepEqual(after.operations,before.operations);
    const future="2099-01-01",futurePortfolio=randomUUID(),futureObject=randomUUID();
    const m=amount=>({amount,currency:"RUB"});
    await api("/portfolios",{id:futurePortfolio,label:"Будущая сделка",input:{as_of:future,marks:[],
      trades:[{date:future,account:"Брокер",instrument:"ABC",kind:"buy",quantity:"1",price:m("1"),fee:m("0")}]}});
    await api("/objects",{id:futureObject,kind:"portfolio",label:"Будущая сделка"});
    await api("/objects/"+futureObject+"/portfolio",{portfolio_id:futurePortfolio});
    await b.navigate(origin+"/cabinet/objects/"+futureObject,"!document.querySelector('#portfolio-reconciliation').hidden");
    await run(()=>document.querySelector("#portfolio-reconciliation").open=true);
    await b.wait("document.querySelector('#portfolio-reconciliation-content').textContent.includes('Провести её можно не раньше')","Future posting message");
    assert.ok(await b.evaluate("Array.from(document.querySelectorAll('#portfolio-reconciliation-content button')).find(b=>b.textContent.includes('Провести за')).hidden"));
    assert.deepEqual((await api("/export")).operations,after.operations);
    await api("/logout",{},204);
    await api("/register",credentials(),201);
    assert.deepEqual(await api("/portfolios/standalone"),{portfolios:[],next:null});
    await b.navigate(origin+"/cabinet","document.querySelector('#saved-portfolio-status')?.textContent.includes('Здесь появятся портфели')");
    assert.equal(await b.evaluate("document.querySelector('#saved-portfolio-list').children.length"),0);
    assert.deepEqual(b.errors,[]);
    console.log(width+"px portfolios in objects: pagination, distinct linked card, reopen without writes, new clean draft and account isolation passed.");
  }finally{await b.close();}
}
