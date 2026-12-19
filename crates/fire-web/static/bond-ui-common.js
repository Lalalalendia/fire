// BOND-03: private definitions and read-only previews over the existing tools/portfolio.
const el=(tag,text="",className="")=>{
  const n=document.createElement(tag);n.textContent=text;if(className)n.className=className;return n;
};
const button=(id,label,fn)=>{
  const b=el("button",label,"secondary");b.type="button";b.id=id;b.addEventListener("click",fn);return b;
};
const money=(amount,currency)=>({amount,currency});
const fmt=m=>m==null?"Неизвестно":m.amount+" "+m.currency;
const bondYieldNote=r=>Number(r.remaining_nominal.amount)!==0
  ?"Номинал погашен не полностью."
  :r.annual_yield_percent===null
    ?"За пределами диапазона от −99,99% до 10 000% годовых."
    :r.projected_coupon?"Часть выплат прогнозная":"До налогов";
const decimal=(raw,label,optional=false)=>{
  const s=raw.trim().replace(",",".");
  if(optional&&!s)return null;
  if(!/^\d+(?:\.\d+)?$/.test(s))throw Error("Проверьте поле: "+label);
  return s;
};
const integer=(s,label,max)=>{
  if(!/^\d+$/.test(s)||Number(s)<1||Number(s)>max)throw Error("Проверьте поле: "+label);
  return Number(s);
};
const day=s=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw Error("Укажите дату.");
  return s;
};
const today=()=>new Date().toISOString().slice(0,10);
const nextYear=s=>{
  const d=new Date(day(s)+"T00:00:00Z");
  d.setUTCFullYear(d.getUTCFullYear()+1);
  return d.toISOString().slice(0,10);
};
async function request(path,body){
  const response=await fetch(path,body===undefined?undefined:{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
  });
  const result=await response.json().catch(()=>({}));
  if(response.status===401)throw Error("Для личного справочника войдите в кабинет.");
  if(response.status===409)throw Error("Исходные данные изменились. Загрузите их заново.");
  if(!response.ok)throw Error(result.error??("Ошибка HTTP "+response.status));
  return result;
}
const cabinet=(path,body)=>request("/api/v1/cabinet"+path,body);
const tool=(path,body)=>request("/api/v1/tools/"+path,body);
function table(headers,rows){
  const wrap=el("div","","scroll"),t=el("table"),head=el("thead"),tr=el("tr");
  for(const name of headers){const th=el("th",name);th.scope="col";tr.append(th);}
  head.append(tr);t.append(head);
  const body=el("tbody");
  for(const row of rows){
    const r=el("tr");
    row.forEach((value,i)=>{const td=el("td",String(value??"—"));td.dataset.columnLabel=headers[i];r.append(td);});
    body.append(r);
  }
  t.append(body);wrap.append(t);return wrap;
}
function cents(m){
  const [whole,fraction=""]=String(m.amount).split(".");
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0").slice(0,2));
}
function minorText(n,currency){return String(n/100n)+"."+String(n%100n).padStart(2,"0")+" "+currency;}

const instrumentNames=new Map(), instrumentDetails=new Map();
const rememberInstrumentDetails=details=>{
  for(const [key,data] of Object.entries(details??{}))instrumentDetails.set(key,{...instrumentDetails.get(key),...data});
};
const instrumentOption=(key,name)=>{
  const data=instrumentDetails.get(key);
  return [name,data?.code,data?.currency,data?.maturity?displayDay(data.maturity):null,data?.archived?"Архив":null].filter(Boolean).join(" · ");
};
const instrumentLabel=(key,names=instrumentNames)=>{
  if(!key?.startsWith("bond:"))return key;
  return (names instanceof Map?names.get(key):names?.[key])??"Выпуск без названия из справочника";
};
const rememberInstruments=names=>{
  for(const [key,name] of Object.entries(names??{}))instrumentNames.set(key,name);
};
const ledgerLabel=label=>(label??"").replace(/ · (bond:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i,
  (_,key)=>" · "+instrumentLabel(key));
const displayDay=date=>date?.split("-").reverse().join(".")??"—";

export {bondYieldNote,instrumentNames,instrumentDetails,instrumentLabel,instrumentOption,rememberInstruments,rememberInstrumentDetails,displayDay,ledgerLabel,el,button,money,fmt,decimal,integer,day,today,nextYear,cabinet,tool,table,cents,minorText};
