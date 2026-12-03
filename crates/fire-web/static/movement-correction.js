import {formatMoney} from "./object-cards.js";

// Present the exact existing record, without making a second financial model.
export function correctionContext(form,item,accountLabel=""){
  const context=form.querySelector("[data-correction-context]");
  const text=context.querySelector("[data-correction-original]");
  context.hidden=!item;
  text.textContent=item?[item.date.split("-").reverse().join("."),item.label,formatMoney(item),accountLabel].filter(Boolean).join(" · "):"";
}
export function movementFeedback(form,message="",error=false){
  const node=form.querySelector("[data-movement-feedback]");
  node.textContent=message;
  node.toggleAttribute("data-error",error);
}
// Clear only the old error when the user edits its input. Saving still runs
// the same client/server validation, and confirmation messages are retained.
export function clearErrorOnEdit(form){
  const node=form.querySelector("[data-movement-feedback]");
  const submit=form.querySelector('button[type="submit"]');
  const clear=()=>{if(node.hasAttribute("data-error")&&!submit.disabled)movementFeedback(form);};
  form.addEventListener("input",clear);
  form.addEventListener("change",clear);
}
export function sameMagnitude(a,b){
  const normalize=value=>String(value).replace(/^-/,"").replace(/(\.\d*?)0+$/,"$1").replace(/\.$/,"");
  return a!=null&&b!=null&&normalize(a)===normalize(b);
}
