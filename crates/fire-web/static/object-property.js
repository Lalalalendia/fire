import {formatMoney} from "./object-cards.js";
const $=id=>document.getElementById(id);
const el=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
const currencies=["RUB","BYN","KZT","USD","EUR"];
const propertyTypes={apartment:"Квартира",house:"Дом",land:"Земельный участок",commercial:"Коммерческая недвижимость",other:"Другая недвижимость"};
const purposes={purchase:"Ипотека на покупку",collateral:"Кредит под залог недвижимости"};
export const mortgageTitle=purpose=>purposes[purpose]??"Ипотека · назначение не указано";
function field(parent,name,title,value="",options=null){
  const label=el("label",title),input=el(options?"select":"input");
  input.name=name;
  if(options)for(const [key,text] of options)input.append(new Option(text,key));
  input.value=value??"";label.append(input);parent.append(label);return input;
}
function submitButton(form,title){const b=el("button",title);b.type="submit";b.className="primary span";form.append(b);return b;}
function localStatus(form){const p=el("p");p.className="span muted-copy";p.setAttribute("role","status");p.setAttribute("aria-live","polite");form.append(p);return p;}
function displayStatus(status,text,error=false){status.textContent=text;status.toggleAttribute("data-error",error);}
function formAction(form,button,status,action){
  form.addEventListener("submit",async e=>{
    e.preventDefault();if(button.disabled)return;button.disabled=true;displayStatus(status,"");
    try{await action();}
    catch(error){displayStatus(status,error.message,true);}
    finally{button.disabled=false;}
  });
}
function link(id,section,title){
  const a=el("a",title);a.className="secondary";const params=new URLSearchParams(location.search),situation=params.get("situation");
  const context=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(situation??"")?"?"+new URLSearchParams({situation,section:params.get("section")??"property"}):"";
  a.href="/cabinet/objects/"+encodeURIComponent(id)+context+"#product-"+section;return a;
}
function decimal(value){const s=value.trim().replace(/\s/g,"").replace(",",".");if(!s)return null;if(!/^\d+(?:\.\d{1,2})?$/.test(s)||Number(s)<=0)throw Error("Укажите положительное число с точностью до двух знаков.");return s;}
function detailsPanel(panel,object,api,report,reload){
  panel.append(el("h2","Характеристики недвижимости"));
  const d=object.property_details??{};
  const form=el("form");form.className="grid";form.id="property-details-form";
  const type=field(form,"property_type","Тип недвижимости",d.property_type??"apartment",Object.entries(propertyTypes));
  const address=field(form,"address","Адрес / описание",d.address??"");address.maxLength=240;address.parentElement.className="span";
  const area=field(form,"area","Площадь, м²",d.area_m2??"");area.inputMode="decimal";
  const price=field(form,"price","Цена приобретения (необязательно)",d.purchase_price?.amount??"");price.inputMode="decimal";
  const currency=field(form,"currency","Валюта цены покупки",d.purchase_price?.currency??"RUB",currencies.map(c=>[c,c]));
  form.append(el("p","Цена приобретения — справочная характеристика. Текущую оценку для капитала укажите отдельно; покупка и аренда записываются через финансовые операции."));
  form.lastElementChild.className="span muted-copy";
  const save=submitButton(form,"Сохранить характеристики"),status=localStatus(form);
  if(object.archived)for(const control of form.elements)control.disabled=true;
  formAction(form,save,status,async()=>{
    const amount=decimal(price.value);
    await api("/objects/"+object.id+"/property-details",{revision:object.revision,details:{
      property_type:type.value,address:address.value,area_m2:decimal(area.value),
      purchase_price:amount?{amount,currency:currency.value}:null
    }});
    await reload();report("Характеристики недвижимости сохранены.");
  });
  panel.append(form);
  if(object.linked_mortgages?.length){
    const related=el("div");related.className="product-property-links";related.append(el("h3","Связанные кредиты"));
    for(const credit of object.linked_mortgages)related.append(link(credit.id,"property",credit.label+" · "+mortgageTitle(credit.purpose)+(credit.archived?" · архив":"")));
    panel.append(related);
  }
}
function mortgagePanel(panel,object,api,report,reload){
  const linked=object.linked_property;
  panel.append(el("h2","Недвижимость и назначение кредита"),
    el("p","Недвижимость — самостоятельный актив. Связь с кредитом не создаёт вторую копию квартиры, не меняет остаток долга и не добавляет денежную операцию."));
  if(linked){
    const summary=el("div");summary.className="panel parameters stack";
    summary.append(el("h3",linked.label+(linked.archived?" · архив":"")));
    if(linked.details?.area_m2)summary.append(el("p","Площадь: "+linked.details.area_m2+" м²"));
    if(linked.details?.address)summary.append(el("p",linked.details.address));
    if(linked.valuation)summary.append(el("strong","Оценка на "+linked.valuation.date+": "+formatMoney(linked.valuation.value)));
    else summary.append(el("p","Текущая стоимость не указана."));
    const actions=el("div");actions.className="product-property-links";
    actions.append(link(linked.id,"property","Характеристики и стоимость"),link(linked.id,"movements","Аренда и расходы"),link(linked.id,"bills","ЖКХ и квитанции"));
    summary.append(actions);panel.append(summary);
  }
  if(object.archived){panel.append(el("p","Архивный кредит. Связь доступна только для просмотра."));return ()=>{};}
  const form=el("form");form.className="grid";form.id="mortgage-link-form";
  const purpose=field(form,"purpose","Назначение",object.mortgage_purpose??"",[["","Выберите назначение"],...Object.entries(purposes)]);purpose.required=true;
  const mode=field(form,"mode","Недвижимость",linked?"existing":"none",[["none","Пока не связывать"],["existing","Выбрать существующий объект"],["new","Создать недвижимость"]]);
  const existing=field(form,"property_id","Объект недвижимости","",[["","Выберите недвижимость"]]);
  existing.parentElement.className="span";
  if(linked)existing.add(new Option(linked.label+(linked.archived?" · архив":""),linked.id,true,true));
  const more=el("button","Показать ещё");more.type="button";more.className="secondary span";more.hidden=true;form.append(more);
  const name=field(form,"property_label","Название нового объекта","");name.required=true;name.maxLength=120;name.parentElement.className="span";
  let loaded=false,cursor=null,loading=false,pendingId=null;
  const save=submitButton(form,"Сохранить связь"),status=localStatus(form);
  function modeChanged(){
    const useExisting=mode.value==="existing",useNew=mode.value==="new";
    existing.parentElement.hidden=existing.disabled=!useExisting;existing.required=useExisting;
    name.parentElement.hidden=name.disabled=!useNew;
    more.hidden=!useExisting||!cursor;
    if(useExisting&&!loaded)load().catch(error=>displayStatus(status,error.message,true));
  }
  async function load(){
    if(loading)return;loading=true;more.disabled=true;
    try{
      const data=await api("/properties"+(cursor?"?after="+encodeURIComponent(cursor):""));
      for(const row of data.rows)if(![...existing.options].some(o=>o.value===row.id))existing.add(new Option(row.label,row.id));
      cursor=data.next_cursor;loaded=true;more.hidden=mode.value!=="existing"||!cursor;
      if(data.rows.length===0&&!linked&&existing.options.length===1)displayStatus(status,"Нет недвижимости. Можно создать новый объект.");
    }finally{loading=false;more.disabled=false;}
  }
  more.onclick=()=>load().catch(error=>displayStatus(status,error.message,true));
  mode.onchange=modeChanged;
  formAction(form,save,status,async()=>{
    if(!purpose.value)throw Error("Выберите назначение кредита.");
    if(mode.value==="existing"&&!existing.value)throw Error("Выберите объект недвижимости.");
    if(mode.value==="none"&&linked&&!confirm("Убрать связь? Недвижимость и её история останутся в кабинете."))return;
    if(mode.value==="new")pendingId??=crypto.randomUUID();
    await api("/objects/"+object.id+"/mortgage-link",{revision:object.revision,purpose:purpose.value,
      property_id:mode.value==="existing"?existing.value:null,
      new_property:mode.value==="new"?{id:pendingId,label:name.value}:null});
    await reload();report("Связь с недвижимостью сохранена.");
  });
  // Loading choices is deferred until the user actually opens the tile.
  existing.parentElement.hidden=existing.disabled=mode.value!=="existing";existing.required=mode.value==="existing";
  name.parentElement.hidden=name.disabled=mode.value!=="new";
  panel.append(form);
  return modeChanged;
}
export function renderPropertyPanel(object,api,report,reload){
  let panel=$("product-property-panel");
  if(!panel){panel=el("section");panel.id="product-property-panel";panel.className="panel parameters stack";$("object-detail").append(panel);}
  panel.replaceChildren();
  panel.hidden=!["property","mortgage"].includes(object.kind);
  if(object.kind==="property")detailsPanel(panel,object,api,report,reload);
  else if(object.kind==="mortgage")return mortgagePanel(panel,object,api,report,reload);
  return ()=>{};
}
