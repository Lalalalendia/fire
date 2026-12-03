import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const origin = process.env.FIRE_TEST_ORIGIN || "http://127.0.0.1:8080";
const routes = ["/", "/tools", "/cabinet", "/cabinet/ledger",
    "/cabinet/objects/00000000-0000-0000-0000-000000000001"];
const pages = new Map();
for (const path of [...routes, "/styles.css"]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    let html = await response.text();
    // Layout probe only; functional tests run separately.
    if (path !== "/styles.css") html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
        .replace(/href="\/assets\/[a-f0-9]{64}\/styles\.css"/g, 'href="/styles.css"');
    pages.set(path, html);
}
pages.set("/fixture", `<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/styles.css"><body class="cabinet-layout">
<main class="page cabinet-page">
<div class="title"><h1>Ипотека</h1></div>
<section class="panel parameters stack">
<h2>Обзор кредита</h2>
<div class="loan-metrics"><div class="loan-metric"><small>Остаток основного долга</small><strong>999 999 999 999,99 ₽</strong></div><div class="loan-metric"><small>Платёж</small><strong>100 000,00 ₽</strong></div><div class="loan-metric"><small>Срок</small><strong>31.12.2050</strong></div></div>
<form class="grid"><label id="label">Первоначальная сумма<input id="amount" value="1000000"></label>
<label>Дата выдачи<input type="date"></label><label>Валюта<select id="currency"><option>RUB</option></select></label>
<button id="save" type="button" class="primary">Сохранить</button>
<button id="secondary" type="button" class="secondary">Добавить досрочный платёж</button></form>
<div class="scroll"><table><thead><tr><th>Дата</th><th>Основной долг</th><th>Проценты</th><th>Остаток</th></tr></thead>
<tbody><tr><td class="data">2050-12-31</td><td class="data">999 999 999 999,99</td><td class="data">999 999 999 999,99</td><td class="data">999 999 999 999,99</td></tr></tbody></table></div>
</section>
<section id="nested-portfolio" class="panel parameters stack">
  <h2>Портфель</h2><div class="stack"><details open><summary>Открытые позиции</summary>
  <div class="scroll"><table><thead><tr><th>Бумага / счёт</th><th>Количество</th><th>Себестоимость</th><th>Рыночная стоимость</th><th>Результат</th><th>Дата котировки</th></tr></thead>
  <tbody><tr><td class="data">ABC · Брокер</td><td>100</td><td class="data">999 999 999 999,99 ₽</td><td class="data">999 999 999 999,99 ₽</td><td class="data">999 999 999 999,99 ₽</td><td>2050-12-31</td></tr></tbody></table></div>
  </details></div>
</section></main><footer class="build-info">FIRE v0.1.1</footer></body></html>`);

const harness = `<!doctype html><html><meta charset="utf-8"><body data-result="pending">
<script type="module">
const paths=__PATHS__;
const check=(condition,message)=>{if(!condition)throw Error(message);};
try {
  for(const width of [375,1440]) {
    for(const path of paths) {
      const frame=document.createElement("iframe");
      frame.width=String(width);frame.height="850";frame.style.border="0";
      const loaded=new Promise(resolve=>frame.onload=resolve);
      frame.src=path;document.body.append(frame);await loaded;
      const doc=frame.contentDocument,win=frame.contentWindow;
      check(win.innerWidth===width,"Viewport "+width+" "+path);
      const auth=doc.querySelector(".auth-card");
      if(auth)auth.hidden=false;
      const css=selector=>win.getComputedStyle(doc.querySelector(selector));
      const page=doc.querySelector("main.page");
      const footer=doc.querySelector(".build-info");
      check(page&&footer,"Common page and footer "+path);
      check(doc.documentElement.scrollWidth<=doc.documentElement.clientWidth+1,
        "Horizontal page overflow "+width+" "+path);
      check(footer.getBoundingClientRect().top>=page.getBoundingClientRect().bottom-1,
        "Version footer overlaps content "+path);
      check(parseFloat(css("h1").fontSize)<=48,"Page heading too large "+path);
      if(path==="/fixture"){
        const min=width===375?44:40;
        for(const id of ["#amount","#currency","#save","#secondary"]){
          const rect=doc.querySelector(id).getBoundingClientRect();
          check(rect.height>=min,"Control height "+id+" at "+width);
        }
        check(parseFloat(css("#label").fontSize)===13,"Readable labels");
        check(parseFloat(css("#amount").fontSize)===(width===375?16:14),"Responsive input text");
        check(css("#amount").borderRadius===css("#save").borderRadius,"Shared control radius");
        check(css("table").fontVariantNumeric==="tabular-nums","Aligned numeric tables");
        check(css(".loan-metric strong").fontVariantNumeric==="tabular-nums","Aligned metric values");
        const cols=selector=>css(selector).gridTemplateColumns.split(" ").length;
        check(cols(".grid")===(width===375?1:2),"Form columns");
        check(cols(".loan-metrics")===(width===375?1:3),"Metric columns");
        const scroll=doc.querySelector(".scroll");
        if(width===375){
          check(scroll.scrollWidth>scroll.clientWidth,"Wide table scrolls internally");
          const nested=doc.querySelector("#nested-portfolio .scroll");
          check(nested.scrollWidth>nested.clientWidth,"Portfolio table scrolls inside disclosure");
          check(nested.getBoundingClientRect().right<=doc.documentElement.clientWidth,"Nested disclosure stays within viewport");
        }
      }
      frame.remove();
    }
  }
  document.body.dataset.result="passed";
}catch(error){document.body.dataset.result="failed";document.body.append(String(error.stack??error));}
</script></body></html>`.replace("__PATHS__", JSON.stringify([...routes, "/fixture"]));

const server=createServer((request,response)=>{
    const path=new URL(request.url,"http://127.0.0.1").pathname;
    const body=path==="/probe"?harness:pages.get(path);
    if(body===undefined){response.writeHead(404);response.end();return;}
    response.writeHead(200,{"Content-Type":path==="/styles.css"?"text/css; charset=utf-8":"text/html; charset=utf-8"});
    response.end(body);
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const profile=await mkdtemp(join(tmpdir(),"fire-design-ui-"));
try {
    const {stdout}=await promisify(execFile)(process.env.CHROME_BIN||"google-chrome",[
        "--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage",
        "--no-first-run","--user-data-dir="+profile,"--window-size=1600,1000",
        "--virtual-time-budget=15000","--dump-dom",
        "http://127.0.0.1:"+server.address().port+"/probe",
    ],{timeout:45000,maxBuffer:2*1024*1024});
    assert.match(stdout,/<body data-result="passed">/,stdout);
    console.log("Design foundation: 5 served templates and a component fixture at 375px and 1440px passed.");
} finally {
    await new Promise(resolve=>server.close(resolve));
    await rm(profile,{recursive:true,force:true});
}
