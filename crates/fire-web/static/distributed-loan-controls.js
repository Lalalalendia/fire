// Shared DOM controls and exact decimal input for the distributed-credit cabinet.
export const node=(tag,text,className)=>{
  const el=document.createElement(tag);
  if(text!==undefined)el.textContent=text;
  if(className)el.className=className;
  return el;
};
export function field(parent,name,title,{options,type="text",value="",required=true}={}){
  const label=node("label",title),input=node(options?"select":"input");
  input.name=name;input.required=required;
  if(options){
    for(const [key,text] of options)input.append(new Option(text,key));
  }else{
    input.type=type;
    if(type==="text"&&/amount|principal|interest|funding|percent/.test(name))input.inputMode="decimal";
  }
  input.value=value;label.append(input);parent.append(label);return input;
}
export function button(text,action,type="button"){
  const el=node("button",text,type==="submit"?"primary":"secondary");
  el.type=type;if(action)el.addEventListener("click",action);return el;
}
export function form(parent,id,title,action){
  const panel=node("section",undefined,"panel parameters stack");
  panel.append(node("h3",title));
  const el=node("form",undefined,"stack");el.id=id;el.method="post";
  el.addEventListener("submit",event=>{event.preventDefault();action(el);});
  panel.append(el);parent.append(panel);return el;
}
export const fields=el=>Object.fromEntries(new FormData(el));
export const today=()=>new Intl.DateTimeFormat("sv",{dateStyle:"short"}).format(new Date());
export function decimal(raw,places=2){
  const value=String(raw).trim().replace(/\s/g,"").replace(",",".").replace(/(\.\d*?)0+$/,"$1").replace(/\.$/,"");
  if(!/^\d+(\.\d+)?$/.test(value)||(value.split(".")[1]??"").length>places)
    throw Error("Проверьте сумму или точность числа.");
  return value;
}
export const money=(raw,currency)=>({amount:decimal(raw),currency});
export function cents(raw){
  const [whole,fraction=""]=decimal(raw).split(".");
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"));
}
export function table(parent,head,rows){
  const scroll=node("div",undefined,"scroll"),table=node("table"),thead=node("thead"),tr=node("tr");
  for(const label of head)tr.append(node("th",label));
  thead.append(tr);table.append(thead);
  const tbody=node("tbody");
  for(const row of rows){
    const tr=node("tr");
    for(const value of row){
      const td=node("td");
      if(value instanceof Node)td.append(value);else{
        td.textContent=value??"—";
        // Dates and formatted money must not split inside narrow columns.
        if(typeof value==="string"&&(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)||
          /^-?[0-9][0-9\s]*,[0-9]{2,}\s+(?:[A-Z]{3}|[₽$€])$/.test(value)))td.classList.add("data");
      }
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);scroll.append(table);parent.append(scroll);return table;
}
export async function pages(api,path,key){
  const rows=[];let cursor=null;const seen=new Set();
  do{
    const page=await api(path+(cursor?"?after="+encodeURIComponent(cursor):""));
    rows.push(...page[key]);cursor=page.next_cursor;
    if(cursor&&seen.has(cursor))throw Error("Повтор курсора списка.");
    if(cursor)seen.add(cursor);
  }while(cursor);
  return rows;
}
export const loanPath=id=>"/distributed-loans/"+encodeURIComponent(id);
