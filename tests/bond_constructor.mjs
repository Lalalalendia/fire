import assert from "node:assert/strict";

const origin=process.env.FIRE_TEST_ORIGIN||"http://127.0.0.1:8080";
assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(origin).hostname));
const m=amount=>({amount:String(amount),currency:"RUB"});
const cents=money=>Math.round(Number(money.amount)*100);
async function post(path,input,status=200){
    const r=await fetch(origin+"/api/v1/tools/"+path,{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),
        signal:AbortSignal.timeout(30000)});
    const result=await r.json();
    assert.equal(r.status,status,JSON.stringify(result).slice(0,600));
    return result;
}
const definition={
    name:"Облигация без биржевого кода",nominal:m(1000),nominal_on:"2023-11-19",
    maturity:"2027-09-10",lot_size:1,
    terms:{kind:"regular",coupon:{kind:"fixed_amount",amount:m(9.22)},interval:{unit:"days",count:91}},
};
const req={definition,as_of:"2023-11-19"};
const schedule=await post("bond-schedule",req);
assert.equal(schedule.complete,true);
assert.equal(schedule.payments.length,16);
assert.equal(schedule.next_coupon,"2023-12-15");
assert.equal(schedule.payments.at(-1).date,"2027-09-10");
assert.equal(cents(schedule.known_redemption_total_per_unit),100000);
assert.equal(cents(schedule.known_coupon_total_per_unit),14752);
const purchase={
    definition,settlement:req.as_of,quantity:35,clean_price_percent:"94.8",
    commission:m("13.27"),accrued_coupon_per_unit:m("6.69"),
};
const preview=await post("bond-purchase-preview",purchase);
const original=await post("bond",{
    settlement:purchase.settlement,quantity:purchase.quantity,nominal:definition.nominal,
    clean_price_percent:purchase.clean_price_percent,commission:purchase.commission,
    accrued_coupon_per_unit:purchase.accrued_coupon_per_unit,projected_coupon:true,
    flows:schedule.payments.map(({date,coupon_per_unit,redemption_per_unit})=>({date,coupon_per_unit,redemption_per_unit})),
});
assert.deepEqual(preview.valuation,original);
const partial={...definition,terms:{kind:"manual",payments:[]}};
const empty=await post("bond-schedule",{definition:partial,as_of:req.as_of});
assert.equal(empty.complete,false);
assert.equal(empty.accrued_coupon_per_unit,null);
assert.deepEqual(empty.payments,[]);
const unknown={...definition,overrides:[{date:schedule.next_coupon,payment:{coupon_per_unit:null,redemption_per_unit:m(0)}}]};
const unknownSchedule=await post("bond-schedule",{definition:unknown,as_of:req.as_of});
assert.equal(unknownSchedule.complete,false);
assert.equal(unknownSchedule.payments[0].coupon_per_unit,null);
assert.ok((await post("bond-purchase-preview",{...purchase,definition:unknown},422)).error);
assert.ok((await post("bond-schedule",{...req,definition:{...definition,terms:{...definition.terms,interval:{unit:"days",count:0}}}},422)).error);
console.log("BOND-01 API PASS generated dates, independent redemption, existing valuation, unknown data and validation");

const orderInput={definition:{...definition,lot_size:3},settlement:req.as_of,
    clean_price_percent:"94.805",commission:m("13.27"),accrued_coupon_per_unit:m("6.69")};
const byBudget=await post("bond-order",{...orderInput,size:{kind:"budget",budget:m("3000")}});
assert.equal(byBudget.quantity,3);
assert.equal(byBudget.lots,1);
assert.equal(cents(byBudget.purchase_cost),287749);
assert.equal(cents(byBudget.budget_remaining),12251);
const exact=await post("bond-order",{...orderInput,size:{kind:"quantity",quantity:3}});
const exactPreview=await post("bond-purchase-preview",{...orderInput,quantity:3});
assert.deepEqual(exact.purchase_cost,exactPreview.valuation.purchase_cost);
const tooLittle=await post("bond-order",{...orderInput,size:{kind:"budget",budget:m("100")}});
assert.equal(tooLittle.quantity,0);assert.equal(cents(tooLittle.purchase_cost),0);
assert.equal(cents(tooLittle.budget_remaining),10000);
await post("bond-order",{...orderInput,size:{kind:"quantity",quantity:2}},422);
const unknownOrder=await post("bond-order",{...orderInput,definition:partial,size:{kind:"quantity",quantity:1}});
assert.equal(unknownOrder.quantity,1);
console.log("BOND-03 order PASS exact lot sizing, commission, incomplete schedule and budget remainder");
