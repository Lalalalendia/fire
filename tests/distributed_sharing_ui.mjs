import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
import {browser} from "./browser_driver.mjs";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const root=origin+"/api/v1/cabinet";
async function call(path,status,{body,cookie,requestOrigin=origin,method}={}){
    const headers={};
    if(cookie)headers.Cookie=cookie;
    if(body!==undefined){headers["Content-Type"]="application/json";headers.Origin=requestOrigin;}
    const res=await fetch(root+path,{method:method??(body===undefined?"GET":"POST"),headers,
        body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json().catch(()=>undefined);
    assert.equal(res.status,status,path+" "+JSON.stringify(data));
    assert.equal(res.headers.get("cache-control"),"no-store");
    return {data,cookie:res.headers.get("set-cookie")?.split(";")[0]};
}
async function account(){
    const login="share-"+randomUUID().slice(0,12);
    const cookie=(await call("/register",201,{body:{login,password:"fixture password for loan access"}})).cookie;
    return {login,cookie};
}
const owner=await account(),aUser=await account();
const cookie=owner.cookie;
const me=(await call("/people",200,{cookie})).data[0].id;
const person=async(label)=>(await call("/people",200,{cookie,body:{label}})).data.id;
const a=await person("Участник А"),b=await person("Секретное имя Б");
const bank=randomUUID(),id=randomUUID(),base="/distributed-loans",url=base+"/"+id;
const access=url+"/access",shared="/shared-distributed-loans";
await call("/objects",200,{cookie,body:{id:bank,kind:"loan",label:"Закрытое название банка"}});
const money=amount=>({amount:String(amount),currency:"RUB"});
const terms={
    owner:{
        owner_id:me,loan:{principal:money(2000000),
            shares:[{participant_id:a,principal:money(1000000)},{participant_id:b,principal:money(1000000)}],
            annual_percent:"21",rate_changes:[],balance_on:"2026-01-01",as_of:"2026-01-11",
            day_count:"actual_365_fixed",payments:[{
                date:"2026-01-01",bank_principal:money(300000),bank_interest:money(0),
                allocations:[{participant_id:a,principal:money(150000),interest:money(0)},
                    {participant_id:b,principal:money(150000),interest:money(0)}]
            }]
        },
        advances:[{bank_payment_index:0,participant_id:a,principal:money(150000),interest:money(0)},
            {bank_payment_index:0,participant_id:b,principal:money(150000),interest:money(0)}],
        reimbursements:[{date:"2026-01-06",participant_id:a,principal:money(50000),interest:money(0)}]
    },
    movements:[
        {id:"receipt-a",participant_id:a,date:"2026-01-06",amount:money(50000),kind:"receipt"},
        {id:"receipt-b-secret",participant_id:b,date:"2026-01-09",amount:money(12345),kind:"receipt"},
        {id:"receipt-a-interest",participant_id:a,date:"2026-01-11",amount:money(300),kind:"receipt"}
    ],
    private_terms:{agreements:[
        {bank_payment_index:0,participant_id:a,due_on:"2026-01-08",annual_percent:"21"},
        {bank_payment_index:0,participant_id:b,due_on:"2026-01-20",annual_percent:"10"}
    ],interest_payments:[{id:"interest-a",bank_payment_index:0,participant_id:a,date:"2026-01-11",amount:money(300)}]}
};
await call(base,200,{cookie,body:{id,bank_object_id:bank,label:"Закрытое название кредита",terms}});

const folder=process.env.FIRE_UI_ARTIFACTS||"artifacts/fire-ui";
await mkdir(folder,{recursive:true});
const idle="document.querySelector('#cabinet-view-distributed')?.getAttribute('aria-busy')!=='true'";
const visible=selector=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.getClientRects().length)";
const contains=(selector,value)=>"Boolean(document.querySelector("+JSON.stringify(selector)+")?.textContent.includes("+JSON.stringify(value)+"))";
function controls(browser){
    const run=(fn,...args)=>browser.evaluate("("+fn.toString()+")("+args.map(value=>JSON.stringify(value)).join(",")+")");
    const click=(selector,text)=>run((selector,text)=>{
        const el=[...document.querySelectorAll(selector)].find(e=>text===null||e.textContent===text);
        if(!el?.getClientRects().length||el.disabled)throw Error("Unavailable: "+selector);
        el.click();
    },selector,text??null);
    const submit=(selector,values)=>run((selector,values)=>{
        const form=document.querySelector(selector);
        if(!form?.getClientRects().length)throw Error("Missing form: "+selector);
        for(const [name,value] of Object.entries(values)){
            const field=form.elements.namedItem(name);
            if(!field||field.disabled||!field.getClientRects().length)throw Error("Unavailable field: "+name);
            field.value=value;
            field.dispatchEvent(new Event("input",{bubbles:true}));
            field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        if(!form.checkValidity())throw Error("Invalid form: "+selector);
        form.querySelector('button[type="submit"]').click();
    },selector,values);
    const wait=(expression,description)=>browser.wait(expression+" && "+idle,description);
    const login=async user=>{
        await browser.navigate(origin+"/cabinet#distributed",visible("#object-access"));
        await submit("#object-access",{mode:"login",login:user.login,password:"fixture password for loan access"});
        await wait(visible("#dist-accept"),"Authenticated credit overview");
    };
    const layout=async name=>{
        assert.equal(await run(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true,name+" overflow");
        assert.deepEqual(browser.errors,[],name+" browser errors");
        await browser.capture(join(folder,name+".png"));
    };
    return {run,click,submit,wait,login,layout};
}
const lender=await browser(1440,900);
let participant;
try{
    participant=await browser(375,900);
    const l=controls(lender),p=controls(participant);
    await l.login(owner);
    await l.click("#cabinet-view-distributed button","Открыть кредит");
    await l.wait(visible("#dist-invite"),"Owner invitation form");
    await l.wait(contains("#dist-calendar","Личные обязательства"),"Owner obligation calendar");
    assert.ok(await l.run(()=>document.querySelector("#dist-calendar").textContent.includes("Ближайший банковский платёж")));
    await l.wait(visible("#dist-contribution-plan"),"Contribution plan editor");
    const addSeries=async(person,date,amount,count)=>{
        await l.run((person,date,amount,count)=>{
            // Locate the series by its uniquely named amount field.
            const block=document.querySelector('#dist-contribution-plan input[name="series_amount"]').closest(".event-editor");
            block.querySelector("select").value=person;
            block.querySelector('input[type="date"]').value=date;
            block.querySelector('input[name="series_amount"]').value=amount;
            block.querySelector('input[type="number"]').value=count;
            [...block.querySelectorAll("button")].find(button=>button.textContent==="Добавить ежемесячную серию").click();
        },person,date,amount,count);
    };
    await addSeries(a,"2026-01-31","30000","3");
    await addSeries(a,"2026-01-10","60000","1");
    await addSeries(b,"2026-01-15","40000","1");
    await l.submit("#dist-contribution-plan",{starts_on:"2026-01-01"});
    await l.wait(contains("#dist-contributions","Версия графика: 1"),"Saved contribution plan");
    const savedPlan=(await call(url+"/contribution-plan?on=2026-01-11",200,{cookie})).data;
    assert.equal(savedPlan.plan.entries.length,5);
    assert.deepEqual(savedPlan.plan.entries.filter(row=>row.participant_id===a).map(row=>row.due_on).sort(),
        ["2026-01-10","2026-01-31","2026-02-28","2026-03-31"]);
    assert.equal(Number(savedPlan.report.participants.find(row=>row.participant_id===a).overdue_at_snapshot.amount),9700);
    assert.equal((await call(url,200,{cookie})).data.revision,1);
    await l.submit("#dist-invite",{participant_id:a,recipient_login:aUser.login,share_label:"Моя доля А"});
    await l.wait(visible("#dist-invite-code"),"One-time invitation");
    const code=await l.run(()=>document.querySelector("#dist-invite-code").value);
    assert.match(code,/^[A-Za-z0-9_-]{43}$/);
    const grant=(await call(access,200,{cookie})).data.rows[0];
    assert.equal(grant.status,"pending");
    await l.click("#dist-invitation-result button","Скрыть код");
    assert.equal(await l.run(()=>document.querySelector("#dist-invite-code")===null),true);
    await l.layout("1440-distributed-owner-access");

    await p.login(aUser);
    assert.equal(await p.run(()=>document.querySelector("#dist-invite")===null),true);
    await p.submit("#dist-accept",{code});
    await p.wait(contains("#dist-shared-detail","Всего должен"),"Accepted personal loan");
    const summary=await p.run(()=>document.querySelector("#dist-shared-detail").textContent.replace(/\s/g,""));
    assert.ok(summary.includes("955309,59"),"Individual debt");
    assert.ok(summary.includes("100419,18"),"Individual overdue");
    assert.ok(summary.includes("850000,00"),"Individual bank-backed debt");
    assert.ok(summary.includes("Вашиоперации"));
    for(const hidden of ["1700000","2000000","12345","СекретноеимяБ","Закрытоеназвание",code]){
        assert.ok(!summary.includes(hidden),"Shared UI exposes unrelated data");
    }
    assert.equal(await p.run(()=>document.querySelector("#dist-accept input").value), "");
    assert.equal(await p.run(()=>document.querySelector("#dist-payment")===null),true);
    await p.wait(contains("#dist-shared-calendar","Личные обязательства"),"Participant obligation calendar");
    assert.ok(await p.run(()=>document.querySelector("#dist-shared-calendar").textContent.includes("Просрочено на дату расчёта")));
    assert.equal(await p.run(()=>document.querySelector("#dist-shared-calendar").textContent.includes("Ближайший банковский платёж")),false);
    await p.wait(contains("#dist-shared-contributions","Мой график взносов"),"Individual contribution plan");
    const contributions=await p.run(()=>document.querySelector("#dist-shared-contributions").textContent.replace(/\s/g,""));
    assert.ok(contributions.includes("9700,00"));
    assert.ok(contributions.includes("2026-02-28"));
    assert.ok(!contributions.includes("40000,00"));
    assert.ok(!contributions.includes("12345"));
    assert.equal(await p.run(()=>document.querySelector("#dist-contribution-plan")===null),true);
    await p.layout("375-distributed-participant");
    await p.run(()=>{location.hash="settings";});
    await participant.wait("document.querySelector('#cabinet-view-distributed').children.length===0","Leaving view clears financial details");
    await p.run(()=>{location.hash="distributed";});
    await p.wait(visible("#dist-shared-panel"),"Return to shared view");
    assert.equal(await p.run(()=>document.querySelector("#dist-shared-detail").children.length),0);
    await p.click("#dist-shared-list button","Моя задолженность");
    await p.wait(contains("#dist-shared-detail","Всего должен"),"Reload own debt");

    await l.click("#dist-invite button","Показать выданные доступы");
    await l.wait(contains("#dist-access-list","Доступ открыт"),"Accepted grant status");
    const selector='[data-access-id="'+grant.id+'"]';
    await l.run(selector=>{
        const checkbox=document.querySelector(selector+" input[type=checkbox]");
        checkbox.checked=true;
        document.querySelector(selector+' button[type="submit"]').click();
    },selector);
    await l.wait(contains("#dist-access-list","Доступ отозван"),"Revoked grant status");
    await p.click("#dist-shared-detail button","Обновить мою задолженность");
    await p.wait(contains("#dist-shared-detail","Данные недоступны"),"Revocation clears visible balance");
    assert.equal(await p.run(()=>document.querySelector("#dist-shared-list").textContent.includes("Моя доля А")),false);
    assert.equal(await p.run(()=>document.querySelector("#dist-shared-detail").textContent.includes("Всего должен")),false);
    await call(shared+"/"+grant.id,404,{cookie:aUser.cookie});
    await p.click("#dist-accept button","Обновить доступы");
    await p.wait(contains("#dist-shared-list","Нет принятых приглашений"),"Empty shared list");
    await p.click("#object-logout");
    await participant.wait(visible("#object-access")+" && document.querySelector('#cabinet-view-distributed').children.length===0","Logout clears shared view");
    assert.equal((await call(url,200,{cookie})).data.revision,1);
    assert.deepEqual(lender.errors,[]);
    assert.deepEqual(participant.errors,[]);
    console.log("Distributed sharing browser journey: grant, acceptance, isolated balances, navigation cleanup, revoke and refresh PASS");
}finally{
    await Promise.all([lender.close(),participant?.close()]);
}
