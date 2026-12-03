import {formatMoney} from "/object-cards.js";

// Present the exact existing record, without making a second financial model.
export function correctionContext(form,item,accountLabel=""){
  const context=form.querySelector("[data-correction-context]");
  const text=context.querySelector("[data-correction-original]");
  context.hidden=!item;
  text.textContent=item?[item.date,item.label,formatMoney(item),accountLabel].filter(Boolean).join(" · "):"";
}
export function movementFeedback(form,message="",error=false){
  const node=form.querySelector("[data-movement-feedback]");
  node.textContent=message;
  node.toggleAttribute("data-error",error);
}
export function sameMagnitude(a,b){
  const normalize=value=>String(value).replace(/^-/,"").replace(/(\.\d*?)0+$/,"$1").replace(/\.$/,"");
  return a!=null&&b!=null&&normalize(a)===normalize(b);
}
