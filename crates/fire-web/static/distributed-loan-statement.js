import {formatMoney} from "./object-cards.js";
import {node,field,button,form,loanPath} from "./distributed-loan-controls.js";

const statuses={matched:"Сопоставлено",candidate:"Есть совпадение",ambiguous:"Несколько совпадений",
  occupied:"Платёж уже сопоставлен",unmatched:"Нет в расчёте"};
const maxRequest=64*1024;
async function readFile(file){
  if(!file||!file.size||file.size>maxRequest)throw Error("Выберите непустой CSV или JSON не более 64 КиБ.");
  let text;
  try{text=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());}
  catch{throw Error("Файл должен быть в кодировке UTF-8.");}
  if(/\.csv$/i.test(file.name))return {format:"csv",csv:text};
  if(!/\.json$/i.test(file.name))throw Error("Поддерживаются только CSV и JSON.");
  let rows;
  try{rows=JSON.parse(text);}catch{throw Error("Некорректный JSON.");}
  if(!Array.isArray(rows)||!rows.length||rows.length>200)
    throw Error("JSON должен содержать массив из 1–200 банковских операций.");
  // Decimal money must survive parsing without conversion to floating point.
  if(rows.some(row=>typeof row?.principal?.amount!=="string"||typeof row?.interest?.amount!=="string"))
    throw Error("В JSON суммы amount должны быть строками.");
  return {format:"json",rows};
}
export function statementPanel(parent,state){
  const s=state.snapshot,base=loanPath(s.id),path=base+"/statement-payments";
  const output=node("div",undefined,"stack");output.id="dist-statement-rows";
  const feedback=node("p");feedback.id="dist-statement-feedback";feedback.setAttribute("role","status");
  let next=null;
  const rollovers=s.terms.owner.loan.refinancings??[];
  let selected=rollovers.length;
  const available=()=>state.active()&&output.isConnected;
  const load=async(after=null)=>{
    const contract=selected;
    const query=new URLSearchParams({revision:String(s.revision),contract_index:String(contract)});
    if(after!==null)query.set("after",after);
    const page=await state.api(path+"?"+query);
    if(!available())return;
    if(page.revision!==s.revision||page.contract_index!==contract||selected!==contract)throw Error("Ревизия или договор изменились. Обновите кредит.");
    next=page.next_cursor;
    output.replaceChildren(node("p","Договор №"+(contract+1)+" · ревизия "+s.revision+"."));
    if(!page.rows.length)output.append(node("p","Банковские операции не загружены."));
    for(const row of page.rows){
      const p=row.payment,card=node("div",undefined,"event-editor stack");
      card.dataset.statementId=p.external_id;
      card.append(node("strong",p.external_id),node("p",p.date+" · "+row.source_ref),
        node("p","Основной долг: "+formatMoney(p.principal)+" · проценты: "+formatMoney(p.interest)));
      const status=node("p",statuses[row.status]??row.status);status.dataset.statementStatus=row.status;
      card.append(status);
      if(row.status==="matched"){
        card.append(node("p","Подтверждённый платёж №"+(row.matched_payment_index+1)));
      }else if(row.available_candidate_indices.length){
        const confirm=node("form",undefined,"stack");
        confirm.method="post";
        const options=[["","Выберите фактический платёж"],...row.available_candidate_indices.map(index=>{
          const p=s.terms.owner.loan.payments[index];
          return [String(index),"№"+(index+1)+" · "+p.date+" · "+formatMoney(p.bank_principal)+" / "+formatMoney(p.bank_interest)];
        })];
        field(confirm,"payment_index","Платёж из истории FIRE",{options});
        confirm.append(button("Подтвердить совпадение",null,"submit"));
        confirm.addEventListener("submit",event=>{
          event.preventDefault();
          state.run(async()=>{
            const value=confirm.elements.payment_index.value;
            if(value==="")throw Error("Выберите платёж вручную.");
            await state.api(base+"/statement-matches",{revision:s.revision,contract_index:contract,external_id:p.external_id,payment_index:Number(value)});
            if(!available())return;
            await load(after);
            if(available())state.report("Совпадение подтверждено. Остатки не изменены.");
          });
        });
        card.append(confirm);
      }else{
        card.append(node("p",row.status==="occupied"?"Все точные совпадения уже связаны с другими операциями.":"Проверьте банковскую историю. Импорт сам не создаёт платежи.","muted-copy"));
      }
      output.append(card);
    }
    const nav=node("div",undefined,"panel-heading");
    if(after!==null)nav.append(button("К началу",()=>state.run(()=>load())));
    if(next!==null){const cursor=next;nav.append(button("Следующие операции",()=>state.run(()=>load(cursor))));}
    if(nav.children.length)output.append(nav);
  };
  const el=form(parent,"dist-statement-import","Импорт банковской выписки",el=>state.run(async()=>{
    const source=el.elements.source_ref.value.trim(),file=el.elements.file.files[0];
    const input=await readFile(file);
    const body={revision:s.revision,contract_index:selected,source_ref:source,input};
    if(new TextEncoder().encode(JSON.stringify(body)).length>maxRequest)
      throw Error("Запрос превышает 64 КиБ. Разделите выписку на меньшие файлы.");
    const result=await state.api(path,body);
    if(!available())return;
    feedback.textContent="Добавлено: "+result.inserted+" · Повторы: "+result.duplicates;
    el.reset();
    contractField.value=String(selected);
    await load();
  }));
  el.append(node("p","Загрузите нормализованный файл UTF-8. До 200 операций за раз; идентификаторы должны быть получены из банка. Произвольные выписки банков пока не поддерживаются.","muted-copy"));
  el.append(node("code","external_id,date,principal,interest,currency"));
  const options=Array.from({length:rollovers.length+1},(_,index)=>[
    String(index),"Договор №"+(index+1)+" · "+(index===rollovers.length?"текущий":"завершён")
  ]);
  const contractField=field(el,"contract_index","Банковский договор",{options,value:String(selected)});
  contractField.addEventListener("change",()=>{
    selected=Number(contractField.value);output.replaceChildren();feedback.textContent="";
  });
  field(el,"source_ref","Источник / номер выписки").maxLength=120;
  const file=field(el,"file","Файл CSV или JSON",{type:"file"});
  file.accept=".csv,.json,text/csv,application/json";
  el.append(button("Импортировать выписку",null,"submit"),
    button("Показать банковские операции",()=>state.run(()=>load())));
  el.parentElement.append(feedback,output);
}
