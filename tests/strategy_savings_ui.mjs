// Existing release-browser savings-strategy assertions, isolated to keep the suite bounded.
import assert from "node:assert/strict";

export async function verifyStrategySavings({b,api,create,funding,today,transferInput,transferred,cents,click,submit,firstPayment,visible,audit,origin,workspace,run}) {
    const interestObject=await create("savings","Накопления стратегии");
    await api("/objects/"+interestObject+"/daily-savings",{revision:1,account_id:funding,
        terms:{balance_on:today,annual_percent:"36.5",day_count:"actual_365_fixed",payment:"monthly_capitalization"}});
    const interestBefore=await api("/export");
    const interestComparison=await api("/object-strategies",{...transferInput,include_savings_interest:true});
    assert.equal(interestComparison.calculation_version,"saved-strategy-v5");
    assert.equal(interestComparison.savings_sources[0].object_id,interestObject);
    for(let i=0;i<interestComparison.variants.length;i++){
        const item=interestComparison.variants[i], original=transferred.variants[i];
        assert.ok(!item.savings[0].error);
        assert.equal(cents(item.cash),cents(original.cash)+cents(item.savings[0].added_interest));
        assert.equal(cents(item.net),cents(original.net)+cents(item.savings[0].added_interest));
    }
    const interestTotal=item=>cents(item.savings[0].added_interest)+cents(item.savings[0].pending_interest);
    assert.ok(interestTotal(interestComparison.variants[0])>interestTotal(interestComparison.variants.at(-1)));
    assert.deepEqual(await api("/export"),interestBefore);
    await click('#object-strategy-form [name="include_savings_interest"]');
    await submit("#object-strategy-form",{horizon:firstPayment,allocation:"200",reserve:"50"});
    await b.wait(visible("object-strategy-result")+" && document.querySelector('#object-strategy-savings-rows').rows.length===6","Savings interest comparison");
    assert.ok(await b.evaluate("document.querySelector('#object-strategy-savings-rows').textContent.includes('Накопления стратегии')"));
    await audit("30c-strategy-savings");
    await audit("30ca-strategy-savings-result","#object-strategy-summary");
    assert.deepEqual(await api("/export"),interestBefore);
    await submit("#object-strategy-form",{save_label:"Стратегии с процентами"});
    await b.wait("document.querySelector('#object-strategy-message').textContent.includes('Расчёт сохранён')","Saved interest strategy");
    const savedInterest=(await api("/object-strategies/saved")).find(row=>row.label==="Стратегии с процентами");
    const storedInterest=await api("/object-strategies/saved/"+savedInterest.id);
    assert.equal(storedInterest.selection.include_savings_interest,true);
    assert.deepEqual(storedInterest.result.variants,interestComparison.variants);
    await b.navigate(origin+"/cabinet",workspace);
    await click('#cabinet-views [data-view="scenarios"]');
    await b.wait(visible("object-strategy-form"),"Reload interest scenario");
    await click("#object-strategy-history > summary");
    await b.wait("[...document.querySelectorAll('#object-strategy-history-list button')].some(b=>b.textContent.includes('Стратегии с процентами'))","Interest strategy history");
    await run(()=>[...document.querySelectorAll("#object-strategy-history-list button")].find(b=>b.textContent.includes("Стратегии с процентами")).click());
    await b.wait("document.querySelector('#object-strategy-period').textContent.startsWith('Стратегии с процентами')","Historical interest opens");
    assert.equal(await b.evaluate("document.querySelector('#object-strategy-form [name=include_savings_interest]').checked"),true);
    assert.equal(await b.evaluate("document.querySelector('#object-strategy-savings-rows').rows.length"),6);
    await audit("30d-strategy-savings-history");
}
