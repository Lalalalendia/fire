import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const m=amount=>({amount:String(amount),currency:"RUB"}),start="2024-01-01";
const definitions=Array.from({length:4},(_,i)=>({instrument:"load-"+i,definition:{name:"Load issue "+i,nominal:m(1000),nominal_on:start,maturity:"2054-01-01",lot_size:1,
  terms:{kind:"regular",coupon:{kind:"fixed_amount",amount:m(50)},interval:{unit:"months",count:6}}}}));
const holdings=n=>definitions.map(d=>({instrument:d.instrument,currency:"RUB",quantity:String(n)}));
const issues=definitions.map(d=>({...d,quotes:[],withholding:{kind:"before_tax"}}));
const loan={principal:m(7200000),annual_percent:"0",issued_on:start,first_payment:"2024-02-01",payment_day:1,months:360,kind:"annuity",day_count:"actual_365_fixed"};
async function request(path,input,accepted=[200]){
  const t=performance.now(),res=await fetch(origin+path,input===undefined?{signal:AbortSignal.timeout(30000)}:
    {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal:AbortSignal.timeout(30000)});
  const raw=await res.text(),elapsed=performance.now()-t;
  assert.ok(accepted.includes(res.status),path+" HTTP "+res.status+" "+raw.slice(0,500));
  return {status:res.status,data:input===undefined?null:JSON.parse(raw),elapsed,bytes:Buffer.byteLength(raw)};
}
const post=(path,input,accepted)=>request("/api/v1/tools/"+path,input,accepted);
const income=n=>post("bond-income",{as_of:start,through:"2054-01-01",holdings:holdings(n),definitions});
const small=await income(1),large=await income(100000);
assert.equal(small.data.days.length,60);assert.equal(large.data.days.length,60);
assert.equal(large.data.positions.length,4);
assert.equal(Number(large.data.known_coupon_by_currency.RUB.amount),1200000000);
assert.equal(Number(large.data.known_redemption_by_currency.RUB.amount),400000000);
assert.ok(large.bytes<small.bytes*2);
const direct={loan,horizon_months:360,extra_budget:m(0),opening_cash:m(0),reserve:m(0),mixed_share_bps:5000,holdings:holdings(100),issues};
const result=await post("bond-mortgage",direct);
assert.equal(result.data.paths.length,4);
assert.ok(result.data.paths.every(p=>p.rows.length===360&&!p.first_shortfall));
assert.ok(result.bytes<8*1024*1024);
const target={loan,target_month:120,opening_cash:m(0),reserve:m(0),monthly_budget:m(20000),holdings:holdings(100),issues};
let success=0,busy=0,latencies=[];
for(let batch=0;batch<3;batch++){
  const pending=Array.from({length:4},(_,i)=>i%2===0?post("bond-mortgage",direct,[200,429]):post("bond-target",target,[200,429]));
  const ready=await request("/ready");
  assert.equal(ready.status,200);
  const replies=await Promise.all(pending);
  assert.ok(replies.some(r=>r.status===200));
  for(const r of replies){latencies.push(r.elapsed);if(r.status===429)busy++;else success++;}
}
const final=await post("bond-target",target);assert.equal(final.data.initial.verified,true);
latencies.sort((a,b)=>a-b);
console.log(JSON.stringify({marker:"BOND_06_RESOURCE_ACCEPTANCE",income_days:60,units_small:4,units_large:400000,small_bytes:small.bytes,large_bytes:large.bytes,
  direct_rows:1440,direct_bytes:result.bytes,small_ms:small.elapsed,large_ms:large.elapsed,direct_ms:result.elapsed,burst_success:success,burst_busy:busy,
  burst_p95_ms:latencies[Math.ceil(latencies.length*.95)-1]}));
