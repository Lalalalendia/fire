// Historical inputs from three provided workbooks, not current market quotes.
// No external requests, macros, or cached erroneous results are used as oracles.
import assert from "node:assert/strict";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const m=cents=>({amount:(cents/100).toFixed(2),currency:"RUB"});
const cents=money=>Math.round(Number(money.amount)*100);
async function post(path,input,status=200){
  const res=await fetch(origin+"/api/v1/tools/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal:AbortSignal.timeout(30000)});
  const data=await res.json();assert.equal(res.status,status,path+" "+JSON.stringify(data).slice(0,500));return data;
}
const asDate=ms=>new Date(ms).toISOString().slice(0,10);
function backwardDates(first,last,period){
  const dates=[];
  for(let t=Date.parse(last);t>=Date.parse(first);t-=period*86400000)dates.push(asDate(t));
  dates.reverse();assert.equal(dates[0],first);return dates;
}
function definition(name,start,dates,coupon,nominal=100000){
  return {name,nominal:m(nominal),nominal_on:start,maturity:dates.at(-1),lot_size:1,
    terms:{kind:"manual",payments:dates.map((date,i)=>({date,coupon_per_unit:m(coupon),redemption_per_unit:m(i===dates.length-1?nominal:0)}))}};
}
function independentYield(cost,settlement,dates,coupon,nominal,qty){
  const pv=rate=>dates.reduce((sum,date,i)=>sum+(coupon+(i===dates.length-1?nominal:0))*qty/
    Math.pow(1+rate,(Date.parse(date)-Date.parse(settlement))/86400000/365),-cost);
  let lo=-0.99,hi=100;
  for(let i=0;i<100;i++){const mid=(lo+hi)/2;if(pv(mid)>0)lo=mid;else hi=mid;}
  return (lo+hi)*50;
}
// Calculator, sheet Лист1: C2,C4,C7:C15,C21 and B24:B39.
const start="2023-11-19",dates=backwardDates("2023-12-15","2027-09-10",91);
assert.equal(dates.length,16);
const qty=35,nominal=100000,clean=94800,nkd=669,coupon=922;
const dirty=(clean+nkd)*qty,fee=Math.floor((dirty*4+5000)/10000);
assert.equal(fee,1337);assert.equal(dirty+fee,3342752);
const p=await post("bond-purchase-preview",{definition:definition("RU000A1057D4",start,dates,coupon),
  settlement:start,quantity:qty,clean_price_percent:"94.8",commission:m(fee),accrued_coupon_per_unit:m(nkd)});
assert.equal(cents(p.valuation.purchase_cost),3342752);
assert.equal(cents(p.valuation.coupon_total),516320);
assert.equal(cents(p.valuation.redemption_total),3500000);
assert.equal(cents(p.valuation.gross_profit),673568);
assert.equal(p.schedule.payments.length,16);
assert.ok(Math.abs(Number(p.valuation.annual_yield_percent)-independentYield(dirty+fee,start,dates,coupon,nominal,qty))<0.000002);
const netEach=Math.floor((coupon*qty*87+50)/100);
assert.equal(netEach*dates.length,449200); // Round each aggregate receipt; not fractional cents.
console.log("BOND-06 calculator: cost 33427.52, gross coupons 5163.20, full nominal 35000, dated IRR independently checked; historical simple annual yield is not IRR.");
// Screen, sheet 1 row 318: historical positive quote. Old M318 includes G318
// twice (once divided by 100). Correct full dirty consideration is charged once.
const screenStart="2021-08-18",screenDates=["2021-09-08"];
const screen=await post("bond-purchase-preview",{definition:definition("КОБР-46",screenStart,screenDates,1501),
  settlement:screenStart,quantity:1,clean_price_percent:"100.025",commission:m(73),accrued_coupon_per_unit:m(1127)});
assert.equal(cents(screen.valuation.clean_price),100025);
assert.equal(cents(screen.valuation.purchase_cost),101225);
assert.notEqual(cents(screen.valuation.purchase_cost),101236);
console.log("BOND-06 screener: corrected historical cost 1012.25 versus M318 1012.36.");
// Super workbook: five complete cached sets of terms. Sixth sheet has no SECID
// and broken coupons; it is deliberately not interpreted as zero income.
const commonStart="2024-04-08";
const rows=[
  ["SU26239RMFS2",20,72,1286,3441,"2024-07-31","2031-07-23",15,586,1466306],
  ["SU26240RMFS0",20,63,1035,3490,"2024-08-14","2036-07-30",25,512,1281212],
  ["SU26218RMFS6",20,79,279,4238,"2024-09-25","2031-09-17",15,634,1586214],
  ["SU26221RMFS0",66,72,105,3839,"2024-10-02","2033-03-23",18,1904,4760834],
  ["SU26229RMFS3",66,91,2840,3565,"2024-05-15","2025-11-12",4,2477,6195917],
];
let cost=0,annual=0,principal=0,quantity=0,gross=0;
const holdings=[],definitions=[],expected=new Map();
for(const [id,n,price,accrued,cp,first,last,count,fee,expectedCost] of rows){
  const ds=backwardDates(first,last,182);assert.equal(ds.length,count);
  const d=definition(id,commonStart,ds,cp);
  const dirty=(1000*price+accrued)*n;
  assert.equal(fee,Math.floor((dirty*4+5000)/10000));
  const result=await post("bond-purchase-preview",{definition:d,settlement:commonStart,quantity:n,
    clean_price_percent:String(price),commission:m(fee),accrued_coupon_per_unit:m(accrued)});
  assert.equal(cents(result.valuation.purchase_cost),expectedCost);
  assert.equal(cents(result.valuation.coupon_total),cp*n*count);
  assert.equal(cents(result.valuation.redemption_total),100000*n);
  cost+=expectedCost;annual+=2*cp*n;principal+=100000*n;quantity+=n;gross+=cp*n*count;
  holdings.push({instrument:id,currency:"RUB",quantity:String(n)});definitions.push({instrument:id,definition:d});
  ds.forEach((date,i)=>{const r=expected.get(date)||[0,0];r[0]+=cp*n;r[1]+=i===ds.length-1?100000*n:0;expected.set(date,r);});
}
assert.deepEqual([cost,quantity,principal,annual,gross],[15290483,192,19200000,1424088,9550592]);
const income=await post("bond-income",{as_of:commonStart,through:"2036-07-30",holdings,definitions});
assert.equal(income.complete,true);
assert.equal(cents(income.known_coupon_by_currency.RUB),gross);
assert.equal(cents(income.known_redemption_by_currency.RUB),principal);
assert.equal(income.days.length,expected.size);
for(const day of income.days)assert.deepEqual([cents(day.known_coupon),cents(day.known_redemption)],expected.get(day.date));
const missing={instrument:"unknown-sixth",currency:"RUB",quantity:"66"};
const partial=await post("bond-income",{as_of:commonStart,through:"2036-07-30",holdings:[...holdings,missing],definitions});
assert.equal(partial.complete,false);assert.equal(partial.positions.find(p=>p.instrument===missing.instrument).status,"missing_definition");
assert.equal(cents(partial.known_coupon_by_currency.RUB),gross);
console.log("BOND-06 Excel: seven historical purchase inputs; five holdings and every dated coupon/redemption checked; invalid sixth issue not invented.");
