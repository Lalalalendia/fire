import {bondYieldNote} from "./bond-ui-common.js";
// Shared interaction and presentation for calculator screens. No financial models here.
const el=(tag,text="",className="")=>{
  const n=document.createElement(tag);n.textContent=text;if(className)n.className=className;return n;
};
export function displayDate(value){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value??"");
  return m?m[3]+"."+m[2]+"."+m[1]:value;
}
export function exactWhole(value,label){
  const entered=String(value??"").trim();
  if(!/^(?:[0-9]+|[0-9]{1,3}(?:[ \u00a0\u202f][0-9]{3})+)$/.test(entered))
    throw Error("Поле «"+label+"»: введите целое число, например 1000 или 1 000.");
  const number=Number(entered.replace(/\s/g,""));
  if(!Number.isSafeInteger(number))throw Error("Поле «"+label+"»: число слишком велико.");
  return number;
}
export function exactPercentBps(value,label){
  const entered=String(value??"").trim();
  const match=/^([-−]?)([0-9]+)(?:[,.]([0-9]+))?$/.exec(entered);
  const caption="Поле «"+label+"»: ";
  if(!match)throw Error(caption+"введите процент числом.");
  const [,sign,whole,digits=""]=match,integer=Number(whole);
  if(sign||integer>100||(integer===100&&/[1-9]/.test(digits)))
    throw Error(caption+"допустимы значения от 0 до 100%.");
  if(digits.length>2)throw Error(caption+"не более двух знаков после запятой.");
  return integer*100+Number(digits.padEnd(2,"0"));
}
function invalidDateCell(value){
  if(!value)return false;
  if(!/^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value))return true;
  const d=new Date(value+"T00:00:00Z");
  return !Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value;
}
function dateControl(input){
  const shell=el("span","","calc-date-control"),label=el("span","","calc-date-display");
  label.setAttribute("aria-hidden","true");
  const refresh=()=>{
    label.textContent=displayDate(input.value);
    label.hidden=!input.value;
  };
  input.before(shell);shell.append(input,label);
  input.addEventListener("input",refresh);input.addEventListener("change",refresh);refresh();
  return refresh;
}
const button=(text,action,style="secondary")=>{
  const b=el("button",text,style);b.type="button";b.addEventListener("click",action);return b;
};
const catalog={
  "loan-schedule":["Кредит и ипотека","Платёж, проценты, график и досрочные взносы","Кредит"],
  "loan-payoff":["Полное погашение","Сумма к закрытию на выбранную дату","Кредит"],
  "monthly-strategies":["Ипотека или инвестиции","Четыре стратегии на общем бюджете","Стратегии"],
  "ofz-strategies":["Ипотека и ОФЗ","Покупки, купоны, лоты и закрытие долга","Стратегии"],
  bond:["Облигации","Стоимость покупки и доходность по выплатам","Инвестиции"],
  ladder:["Вклады и облигации","Календарь поступлений и запас денег","Инвестиции"],
  portfolio:["Портфель","Сделки, доходы и стоимость позиций","Инвестиции"],
  "credit-chain":["Карта и рассрочка","Сроки выплат, лимит и кассовые разрывы","Кредит"],
  margin:["Маржинальный кредит","Стоимость финансирования и обеспечение","Инвестиции"],
};
export function mountCalculatorCatalog(form){
  const kind=form.elements.selected_tool;
  const panel=el("details","","panel calc-catalogue");
  panel.id="calculator-catalogue";
  const heading=el("summary","Все калькуляторы");
  const tiles=el("div","","calc-tiles");
  const nodes=new Map();
  for(const [key,[title,description,category]] of Object.entries(catalog)){
    const tile=button("",()=>{
      if(kind.value!==key){kind.value=key;kind.dispatchEvent(new Event("change",{bubbles:true}));}
      panel.open=false;
      document.querySelector("#tool-form h2").focus({preventScroll:true});
      form.scrollIntoView({block:"start",behavior:"auto"});
    },"calc-tile");
    tile.dataset.calculator=key;
    tile.append(el("small",category),el("strong",title),el("span",description));
    nodes.set(key,tile);tiles.append(tile);
  }
  panel.append(heading,tiles);
  const workspace=document.querySelector(".calc-workspace");
  const jump=el("div","","calc-jump");
  jump.setAttribute("role","group");jump.setAttribute("aria-label","Переход между параметрами и результатами");
  const go=target=>{
    const section=document.querySelector(target);
    section.focus({preventScroll:true});section.scrollIntoView({block:"start"});
  };
  document.querySelector("#tool-heading").tabIndex=-1;
  jump.append(button("Параметры",()=>go("#tool-form h2")),button("Результат",()=>go("#tool-heading")));
  jump.firstElementChild.id="calc-jump-input";jump.lastElementChild.id="calc-jump-result";
  workspace.before(panel,jump);
  const title=form.querySelector("h2");title.tabIndex=-1;
  const subtitle=el("p","","calc-subtitle");title.after(subtitle);
  // Preserve native select as a fallback and the canonical selected_tool field.
  kind.parentElement.hidden=true;
  const update=()=>{
    const [name,description]=catalog[kind.value];
    title.textContent=name;subtitle.textContent=description;
    heading.textContent="Выбрать калькулятор · "+name;
    for(const [key,tile] of nodes)tile.setAttribute("aria-pressed",String(key===kind.value));
  };
  panel.open=!matchMedia("(max-width: 900px)").matches&&!new URLSearchParams(location.search).has("tool")&&!new URLSearchParams(location.search).has("portfolio");
  update();return update;
}
const sections={
  "loan-schedule":[["Основные условия",["principal","annual_percent","months","currency","issued_on","first_payment","kind"]],["Досрочное погашение",["prepayments"]],["Дополнительные условия договора",["rate_changes","payment_day","day_count","as_of"],true]],
  "loan-payoff":[["Остаток и дата погашения",["principal","annual_percent","currency","balance_on","payoff_on"]],["Платежи после расчёта остатка",["payments"]],["Дополнительные условия",["outstanding_interest","rate_changes","day_count"],true]],
  "monthly-strategies":[["Ипотека",["principal","loan_rate","loan_months","currency"]],["Инвестиции и бюджет",["extra","return","horizon","share"]],["Резерв и стресс-тест",["reserve","haircut","forced","changes"],true]],
  "ofz-strategies":[["Ипотека и бюджет",["principal","rate","loan_months","start","horizon","extra","share","currency"]],["Облигации",["issues","flows","quotes"]],["Резерв и стресс-тест",["reserve","forced","coupon_to_loan","budgets"],true]],
  bond:[["Покупка",["settlement","nominal","quantity","clean","currency"]],["Выплаты",["flows","projected"]],["Расходы на покупку",["accrued","commission"],true]],
  ladder:[["Период и деньги",["start","horizon","opening","reserve","currency"]],["Вклады",["deposits"]],["Облигации",["bonds"]],["Другие денежные движения",["events"],true]],
  portfolio:[["Оценка",["as_of","currency"]]],
  "credit-chain":[["Рассрочка и деньги",["purchase_on","principal","opening","reserve","currency"]],["Кредитная карта",["limit","fee","grace"]],["График платежей",["installments"]],["Другие условия",["minimums","events"],true]],
  margin:[["Период и валюта",["start","end","currency"]],["Долг",["balances"]],["Тарифы брокера",["tariffs"]],["Обеспечение",["collateral"],true]],
};
const col=(label,type="text",value="",choices)=>({label,type,value,choices});
const choose=(label,choices,value)=>col(label,"select",value,choices);
const date=label=>col(label,"date");
const num=(label,value="0")=>col(label,"decimal",value);
const optNum=label=>col(label,"decimal","");
const direction=choose("Движение",[["in","Поступление"],["out","Расход"]],"out");
const editors={
  "loan-schedule":{
    prepayments:["Досрочные взносы",[date("Дата"),num("Сумма"),choose("Что изменить",[["срок","Сократить срок"],["платёж","Уменьшить платёж"]],"срок")]],
    rate_changes:["Изменения ставки",[date("Дата начала"),num("Новая ставка, %")]],
    day_changes:["Изменения дня платежа",[date("Дата вступления"),num("День месяца","1")]],
    holidays:["Нерабочие даты",[date("Дата")]],extra_working_days:["Дополнительные рабочие даты",[date("Дата")]],
  },
  "loan-payoff":{
    rate_changes:["Изменения ставки",[date("Дата начала"),num("Новая ставка, %")]],
    payments:["Промежуточные платежи",[date("Дата"),num("Сумма")]],
  },
  "monthly-strategies":{
    changes:["Изменения по месяцам",[num("Месяц","1"),optNum("Бюджет на этот месяц"),optNum("Новая доходность, %"),optNum("Новый дисконт, %")]],
  },
  "ofz-strategies":{
    issues:["Выпуски",[col("Код выпуска"),num("Остаток номинала","1000"),num("Бумаг в лоте","1")]],
    flows:["Выплаты",[col("Код выпуска"),date("Дата выплаты"),num("Купон на бумагу"),num("Погашение на бумагу"),num("Удержание на бумагу")]],
    quotes:["Сценарные цены",[col("Код выпуска"),num("Месяц","1"),num("Чистая цена"),num("НКД"),num("Комиссия на лот"),num("Расход продажи на лот"),num("Лимит покупки лотов","100"),num("Лимит продажи лотов","100")]],
    budgets:["Изменения бюджета",[num("Месяц","1"),num("Весь бюджет месяца")]],
  },
  bond:{flows:["Купоны и погашение",[date("Дата"),num("Купон на бумагу"),num("Погашение на бумагу")]]},
  ladder:{
    deposits:["Вклады",[date("Открытие"),date("Погашение"),num("Сумма"),num("Ставка, %"),choose("Выплата",[["at_maturity","В конце срока"],["monthly_payout","Ежемесячно"],["monthly_capitalization","Капитализация"]],"at_maturity"),choose("База дней",[["","По умолчанию"],["actual_365_fixed","Всегда 365"],["actual_by_calendar_year","Календарный год"]],"")]],
    bonds:["Облигации и выплаты",[date("Покупка"),num("Номинал","1000"),num("Количество","1"),num("Цена, %","100"),num("НКД"),num("Комиссия"),date("Дата выплаты"),num("Купон"),num("Погашение")]],
    events:["Денежные движения",[date("Дата"),direction,num("Сумма"),col("Назначение")]],
  },
  "credit-chain":{
    installments:["Платежи рассрочки",[date("Дата"),num("Сумма"),date("Оплата картой до (необязательно)")]],
    minimums:["Минимальные платежи",[date("Срок выписки"),date("Дата взноса"),num("Сумма")]],
    events:["Денежные движения",[date("Дата"),direction,num("Сумма"),col("Назначение")]],
  },
  margin:{
    balances:["Изменения долга",[date("Дата"),num("Остаток")]],
    tariffs:["Ступени тарифа",[date("Дата начала"),num("Бесплатный лимит"),choose("База дней",[["360","360"],["365","365"],["366","366"]],"365"),choose("Начислять в выходные",[["true","Да"],["false","Нет"]],"true"),choose("Только на превышение",[["true","Да"],["false","Нет"]],"true"),num("Порог долга"),choose("Вид платы",[["annual","Годовая ставка"],["fixed","Фиксированная в день"]],"annual"),num("Ставка или плата")]],
    collateral:["Обеспечение",[num("Рыночная стоимость"),num("Дисконт, %"),num("Снижение цены, %")]],
  },
};
function rowEditor(raw,spec){
  const [title,columns]=spec,datesOnly=["holidays","extra_working_days"].includes(raw.name);
  const wrapper=el("section","","calc-row-editor");
  wrapper.dataset.rowEditor=raw.name;
  const header=el("div","","calc-row-header"),count=el("span");
  header.append(el("h3",title),count);
  const list=el("div","","calc-row-list"),pages=el("div","","calc-row-header"),message=el("p","","calc-subtitle");
  message.setAttribute("role","status");
  const advanced=el("details","","calc-raw");
  advanced.append(el("summary","Пакетный ввод"),raw.parentElement);
  raw.required=false;
  let items=[],page=0,last=null,comments=[],malformed=false;
  const pageSize=4;
  function refresh(){
    if(last===raw.value)return;
    last=raw.value;comments=[];
    const lines=datesOnly?last.trim().split(/\s+/):last.split(/\r?\n/);
    items=lines.map(s=>s.trim()).filter(Boolean).filter(s=>{
      if(s.startsWith("#")&&["issues","flows","quotes","budgets"].includes(raw.name)&&document.querySelector("#tool-form").elements.selected_tool.value==="ofz-strategies"){
        comments.push(s);return false;
      }return true;
    }).map(line=>line.split(";").map(s=>s.trim()));
    malformed=items.some(row=>row.length>columns.length);
    items=items.map(row=>{
      const normalized=[...row,...Array(Math.max(0,columns.length-row.length)).fill("")];
      if(raw.name==="prepayments"&&normalized[2]==="платеж")normalized[2]="платёж";
      return normalized;
    });
    page=0;draw();
  }
  function showIssue(){
    let issue=malformed?"В пакетном вводе есть лишние столбцы. Исправьте их, чтобы продолжить редактирование.":"";
    if(!issue)items.some((row,index)=>columns.some((column,j)=>{
      if(column.type!=="date"||!invalidDateCell(row[j]))return false;
      issue="Строка "+(index+1)+", поле «"+column.label+"»: неверная дата «"+row[j]+"». Укажите существующую дату в формате ГГГГ-ММ-ДД.";
      return true;
    }));
    if(issue)wrapper.dataset.invalid=issue;
    else delete wrapper.dataset.invalid;
    message.textContent=issue||(items.length?"":"Пока нет записей. Добавьте нужные данные.");
  }
  function save(){
    last=[...comments,...items.map(r=>r.join(";"))].join("\n");
    raw.value=last;
    showIssue();
    raw.dispatchEvent(new Event("input",{bubbles:true}));
  }
  function draw(){
    list.replaceChildren();pages.replaceChildren();
    const n=items.length;
    count.textContent=n+" "+({one:"запись",few:"записи",many:"записей",other:"записи"})[new Intl.PluralRules("ru").select(n)];
    showIssue();
    add.disabled=malformed;
    if(malformed){advanced.open=true;return;}
    const totalPages=Math.max(1,Math.ceil(items.length/pageSize));page=Math.min(page,totalPages-1);
    items.slice(page*pageSize,(page+1)*pageSize).forEach((row,index)=>{
      const i=page*pageSize+index,card=el("div","","calc-row-card");
      const top=el("div","","calc-row-header");
      top.append(el("strong","Запись "+(i+1)),button("Удалить",()=>{items.splice(i,1);save();draw();},"link"));
      const grid=el("div","","calc-field-grid");
      columns.forEach((column,j)=>{
        const label=el("label",column.label),control=document.createElement(column.choices?"select":"input");
        if(column.choices){
          control.append(...column.choices.map(([v,t])=>new Option(t,v)));
          if(!column.choices.some(([v])=>v===row[j]))control.append(new Option(row[j]||"Не задано",row[j]));
        }else{
          // Keep the original value visible and editable when the date input would discard it.
          const badDate=column.type==="date"&&invalidDateCell(row[j]);
          control.type=column.type==="date"&&!badDate?"date":"text";
          if(badDate)control.setAttribute("aria-invalid","true");
          if(column.type==="decimal")control.inputMode="decimal";
        }
        control.value=row[j];
        control.dataset.column=String(j);
        control.addEventListener("input",()=>{
          if(/[;\r\n]/.test(control.value)){
            control.setCustomValidity("Не используйте точку с запятой или перенос строки.");return;
          }
          control.setCustomValidity("");row[j]=control.value;
          if(column.type==="date"){
            if(invalidDateCell(control.value))control.setAttribute("aria-invalid","true");
            else control.removeAttribute("aria-invalid");
          }
          save();
        });
        label.append(control);if(control.type==="date")dateControl(control);grid.append(label);
      });
      card.append(top,grid);list.append(card);
    });
    if(totalPages>1){
      const prev=button("Назад",()=>{page--;draw();}),next=button("Далее",()=>{page++;draw();});
      prev.disabled=page===0;next.disabled=page===totalPages-1;
      pages.append(prev,el("span",(page+1)+" / "+totalPages),next);
    }
  }
  const add=button("+ Добавить запись",()=>{
    const previous=items.at(-1),values=columns.map(c=>c.value);
    if(previous&&columns[0].label==="Код выпуска")values[0]=previous[0];
    items.push(values);page=Math.floor((items.length-1)/pageSize);save();draw();
    list.lastElementChild?.querySelector("input,select")?.focus();
  });
  wrapper.append(header,message,list,pages,add,advanced);
  raw.addEventListener("input",refresh);
  refresh();return {wrapper,refresh};
}
// Optional quick controls never replace the exact, named contractual input.
const quickRanges={
  "loan-schedule":{annual_percent:[0,40,.1,"%"],months:[1,600,1,"мес."]},
  "loan-payoff":{annual_percent:[0,40,.1,"%"]},
  "monthly-strategies":{loan_rate:[0,40,.1,"%"],loan_months:[1,600,1,"мес."],horizon:[1,600,1,"мес."],return:[-30,40,.1,"%"],share:[0,100,1,"%"]},
  "ofz-strategies":{rate:[0,40,.1,"%"],loan_months:[1,600,1,"мес."],horizon:[1,600,1,"мес."],share:[0,100,1,"%"]},
};
function addQuickRange(label,control,range){
  const [min,max,step,unit]=range,slider=document.createElement("input");
  slider.type="range";slider.min=String(min);slider.max=String(max);slider.step=String(step);
  slider.className="calc-quick-range";
  const caption=label.textContent.trim();
  slider.setAttribute("aria-label","Быстрая настройка: "+caption);
  const update=()=>{
    const v=Number(control.value.trim().replace(/\s/g,"").replace(",","."));
    slider.disabled=!control.value.trim()||!Number.isFinite(v)||v<min||v>max;
    if(!slider.disabled)slider.value=String(v);
    slider.setAttribute("aria-valuetext",slider.value+" "+unit);
  };
  slider.addEventListener("input",event=>{
    event.stopPropagation();control.value=slider.value;update();
    control.dispatchEvent(new Event("input",{bubbles:true}));
  });
  control.addEventListener("input",update);update();
  // Do not put two labelable controls inside the same label.
  const box=el("div","","calc-quick-control");
  box.append(label,slider);return box;
}
export function arrangeCalculatorFields(name,fields,controls){
  const byName=new Map(controls.map(label=>[label.querySelector("input,select,textarea").name,label]));
  const refreshers=[];
  const place=(label,grid)=>{
    const control=label.querySelector("input,select,textarea");
    const spec=control.tagName==="TEXTAREA"?editors[name]?.[control.name]:null;
    if(spec){
      const editor=rowEditor(control,spec);refreshers.push(editor.refresh);
      if(name==="ofz-strategies"&&["flows","quotes"].includes(control.name)){
        const details=el("details","","calc-row-editor calc-record-group");
        details.append(el("summary",control.name==="flows"?"График купонов и погашений":"Цены и лимиты покупки / продажи"),editor.wrapper);
        grid.append(details);
      }else grid.append(editor.wrapper);
    }else{
      if(control.type==="checkbox"||control.tagName==="TEXTAREA")label.classList.add("calc-wide");
      if(control.type==="date")refreshers.push(dateControl(control));
      const range=quickRanges[name]?.[control.name];
      grid.append(range?addQuickRange(label,control,range):label);
    }
  };
  fields.replaceChildren();
  for(const [title,keys,advanced] of sections[name]){
    const section=el(advanced?"details":"section","","calc-field-section");
    section.append(el(advanced?"summary":"h3",title));
    if(name==="margin"&&keys.includes("tariffs"))section.append(el("p","У ступеней с одной датой начала общие условия: бесплатный лимит, база дней, начисление в выходные и расчёт только на превышение.","calc-subtitle"));
    const grid=el("div","","calc-field-grid");
    for(const key of keys){
      const label=byName.get(key);if(label){place(label,grid);byName.delete(key);}
    }
    section.append(grid);fields.append(section);
  }
  // Existing portfolio editor owns its raw inputs; no duplicate editor.
  for(const label of byName.values())place(label,fields);
  return ()=>refreshers.forEach(refresh=>refresh());
}
export function arrangeCalendar(name,settings,controls){
  const refreshers=[];
  settings.className="calc-field-grid";
  for(const label of controls){
    const control=label.querySelector("input,select,textarea"),spec=editors[name]?.[control.name];
    if(spec){const editor=rowEditor(control,spec);settings.append(editor.wrapper);refreshers.push(editor.refresh);}
    else{
      if(control.type==="date")refreshers.push(dateControl(control));
      settings.append(label);
    }
  }
  return ()=>refreshers.forEach(refresh=>refresh());
}
const names={prepay:"Досрочное погашение",invest:"Инвестировать",accumulate_and_close:"Накопить и закрыть",mixed:"Смешанная стратегия"};
const palette=["#06674e","#4169a1","#a56b20","#7554a6"];
const svg=(tag,attrs={})=>{
  const n=document.createElementNS("http://www.w3.org/2000/svg",tag);
  for(const [key,value] of Object.entries(attrs))n.setAttribute(key,String(value));return n;
};
function graph(title,series,format,currency,labels=[],labelBasis){
  const panel=el("section","","panel calc-graph"),head=el("h3",title);
  const values=series.flatMap(s=>s.values.filter(x=>x!==null&&Number.isFinite(x)));
  if(!values.length)return null;
  const low=Math.min(0,...values),top=Math.max(0,...values),zeroOnly=low===0&&top===0;
  const high=zeroOnly?.5:top,span=zeroOnly?1:high-low;
  const count=Math.max(1,...series.map(s=>s.values.length)),len=Math.max(2,count);
  const width=matchMedia("(max-width: 480px)").matches?340:640;
  const left=64,right=width-16,plotWidth=right-left;
  const chart=svg("svg",{viewBox:"0 0 "+width+" 240",role:"img","aria-label":title});
  const short=n=>new Intl.NumberFormat("ru",{notation:"compact",maximumFractionDigits:1}).format(n);
  for(const i of zeroOnly?[2]:[0,1,2,3,4]){
    const y=20+180*i/4,n=high-span*i/4;
    chart.append(svg("line",{x1:left,y1:y,x2:right,y2:y,stroke:"var(--line)"}));
    const label=svg("text",{x:left-7,y:y+4,"text-anchor":"end","font-size":13,fill:"var(--muted)"});
    label.textContent=short(n);chart.append(label);
  }
  const legend=el("div","","calc-legend");
  series.forEach((s,i)=>{
    const color=palette[i%palette.length];let d="",open=false;
    s.values.forEach((v,j)=>{
      if(v===null){open=false;return;}
      d+=(open?"L":"M")+(left+plotWidth*j/(len-1)).toFixed(2)+" "+(20+180*(high-v)/span).toFixed(2)+" ";open=true;
    });
    chart.append(svg("path",{d,fill:"none",stroke:color,"stroke-width":3,"stroke-linejoin":"round","stroke-linecap":"round"}));
    if(count===1&&s.values[0]!==null)chart.append(svg("circle",{cx:left,cy:20+180*(high-s.values[0])/span,r:4,fill:color}));
    const caption=el("span",s.label);const swatch=svg("svg",{viewBox:"0 0 16 6",width:16,height:8,"aria-hidden":"true"});
    swatch.append(svg("path",{d:"M1 3H15",stroke:color,"stroke-width":3}));caption.prepend(swatch);legend.append(caption);
  });
  const period=i=>displayDate(labels[i])??("Месяц "+(i+1));
  for(const [x,text] of [[left,period(0)],[right,period(count-1)]]){
    const n=svg("text",{x,y:222,fill:"var(--muted)","font-size":13,"text-anchor":x===left?"start":"end"});n.textContent=text;chart.append(n);
  }
  // Inspect server-returned amounts, not interpolated values or chart coordinates.
  const cursor=svg("line",{x1:left,x2:left,y1:20,y2:200,stroke:"var(--muted)","stroke-dasharray":"3 4"});
  chart.append(cursor);
  const points=series.map((_,i)=>svg("circle",{r:4,fill:palette[i%palette.length],stroke:"var(--surface)","stroke-width":1.5}));
  chart.append(...points);
  const range=document.createElement("input");range.type="range";range.min="0";range.max=String(count-1);range.step="1";range.value=String(count-1);
  range.setAttribute("aria-label","Период: "+title);
  range.disabled=count===1;
  const inspect=el("div","","calc-chart-inspect"),caption=el("strong"),items=el("div","","calc-inspect-values");
  inspect.append(caption,range,items);
  const render=()=>{
    const i=Number(range.value),x=left+plotWidth*i/(len-1);
    cursor.setAttribute("x1",x);cursor.setAttribute("x2",x);
    caption.textContent=period(i);range.setAttribute("aria-valuetext",period(i));
    items.replaceChildren();
    series.forEach((s,j)=>{
      const v=s.values[i],known=v!==undefined&&v!==null&&Number.isFinite(v);
      points[j].setAttribute("visibility",known?"visible":"hidden");
      if(known){points[j].setAttribute("cx",x);points[j].setAttribute("cy",20+180*(high-v)/span);}
      items.append(metric(s.label,known?format(s.raw?.[i]??{amount:String(v),currency}):"Нет оценки"));
    });
  };
  range.addEventListener("input",render);
  chart.addEventListener("click",event=>{
    if(count===1)return;
    const rect=chart.getBoundingClientRect();
    const x=(event.clientX-rect.left)*width/rect.width;
    range.value=String(Math.max(0,Math.min(count-1,Math.round((x-left)/plotWidth*(len-1)))));
    render();
  });
  render();
  panel.append(head,el("p","Валюта: "+currency+(labelBasis?" · "+labelBasis:labels.length?" · по порядку событий":" · месяцы"),"calc-subtitle"),chart,legend,inspect);
  return panel;
}
const number=v=>v==null?null:Number(v.amount);
function metric(title,value,sub){
  const n=el("div","","calc-hero-metric");
  n.append(el("span",title),el("strong",value));if(sub)n.append(el("small",sub));return n;
}
const moneySeries=(label,raw)=>({label,raw,values:raw.map(number)});
function chartRows(title,rows,keys,format,currency,labelBasis){
  if(!rows.length)return null;
  return graph(title,keys.map(([label,key])=>moneySeries(label,rows.map(row=>row[key]))),format,currency,rows.map(row=>row.date),labelBasis);
}
function cashOverview(forecast,c,format){
  const rows=forecast.days.filter(d=>d.currency===c);
  if(!rows.length)return null;
  return chartRows("Деньги: остаток и минимум внутри дня",rows,[["Остаток к концу дня","closing"],["Минимум внутри дня","lowest"]],format,c);
}
function heroMetrics(entries){
  const hero=el("section","","panel calc-hero");
  hero.append(...entries.map(([label,value,sub])=>metric(label,value,sub)));
  return hero;
}
function portfolioOverview(r,format){
  const groups=new Map();
  for(const p of r.positions){
    if(!p.market_value)continue;
    const c=p.market_value.currency,group=groups.get(c)??[];
    group.push(p);groups.set(c,group);
  }
  const panels=[];
  for(const [currency,positions] of groups){
    const sorted=positions.slice().sort((a,b)=>Math.abs(number(b.market_value))-Math.abs(number(a.market_value)));
    const panel=el("section","","panel calc-graph");
    panel.append(el("h3","Оценённые позиции · "+currency),
      el("p","Только позиции с известной ценой; валюты не суммируются. До 12 крупнейших по модулю оценки.","calc-subtitle"));
    const max=Math.max(1,...sorted.map(p=>Math.abs(number(p.market_value))));
    for(const p of sorted.slice(0,12)){
      const row=el("div","","calc-position");
      row.append(metric(p.instrument+" · "+p.account,format(p.market_value),p.mark_date??"Дата цены неизвестна"));
      const bar=document.createElement("progress");bar.max=max;bar.value=Math.abs(number(p.market_value));
      bar.setAttribute("aria-label","Модуль оценки позиции "+p.instrument+" · "+p.account);
      row.append(bar);panel.append(row);
    }
    panels.push(panel);
  }
  if(r.missing_marks)panels.unshift(el("p","Позиций без оценки: "+r.missing_marks+". Они не включены в стоимость оценённых позиций.","conditional"));
  return panels;
}
export function calculatorOverview(name,result,format,input){
  if(name==="loan-schedule"&&result.payments.length){
    const first=result.payments[0],last=result.payments.at(-1),hero=el("section","","panel calc-hero");
    hero.append(metric("Первый регулярный платёж",format(first.payment),displayDate(first.date)),
      metric("Проценты за весь срок",format(result.total_interest)),metric("Последний платёж",displayDate(last.date),"По рассчитанному графику"));
    return [hero,chartRows("Как уменьшается основной долг",result.payments,[["Остаток долга","remaining"]],format,first.payment.currency),chartRows("Состав регулярного платежа",result.payments,[["Основной долг","principal"],["Проценты","interest"]],format,first.payment.currency)].filter(Boolean);
  }
  if(name==="loan-payoff"){
    const hero=el("section","","panel calc-hero");
    hero.append(metric("Сумма к закрытию",format(result.total)),metric("Основной долг",format(result.principal)),metric("Неуплаченные проценты",format(result.interest)));
    return [hero];
  }
  if(name==="bond"){
    const r=result,complete=Number(r.remaining_nominal.amount)===0,c=r.purchase_cost.currency;
    const amounts=r.cash_events.map(e=>({currency:c,amount:(e.direction==="out"?"-":"")+e.amount.amount}));
    return [heroMetrics([["Годовая доходность по графику",r.annual_yield_percent===null?"Не рассчитана":r.annual_yield_percent+" %",bondYieldNote(r)],
      ["Стоимость покупки",format(r.purchase_cost)], [complete?"Прибыль до налогов":"Денежный результат по графику",format(r.gross_profit)]]),
      graph("Покупка и выплаты", [moneySeries("Денежный поток",amounts)],format,c,r.cash_events.map(e=>e.date))].filter(Boolean);
  }
  if(name==="credit-chain"){
    const r=result,c=r.fees.currency;
    return [heroMetrics([["Первый дефицит",r.forecast.first_shortfall[c]??"Нет в графике"],["Максимальный долг по карте",format(r.largest_card_balance),r.first_limit_breach?"Первое превышение лимита: "+displayDate(r.first_limit_breach):"Включая события внутри дня"],["Комиссии",format(r.fees)]]),
      chartRows("Долг рассрочки и карты",r.debt,[["Рассрочка","installment_debt"],["Карта","card_debt"],["Общий долг","combined_debt"]],format,c,"остаток на конец дня"),cashOverview(r.forecast,c,format)].filter(Boolean);
  }
  if(name==="ladder"){
    const r=result,c=input?.opening?.[0]?.currency??Object.keys(r.calendar.closing)[0];
    if(!c)return [];
    return [heroMetrics([["Свободные деньги к горизонту",format(r.calendar.closing[c])],["Первый кассовый разрыв",r.calendar.first_shortfall[c]??"Нет в графике"],["Первый день ниже резерва",r.calendar.first_below_reserve[c]??"Нет в графике"]]),cashOverview(r.calendar,c,format)].filter(Boolean);
  }
  if(name==="margin"){
    const r=result,c=r.total.currency;
    const end=displayDate(r.daily.at(-1)?.date);
    const worst=r.minimum_coverage_on?displayDate(r.minimum_coverage_on):null;
    const coverage=[["Стоимость финансирования",format(r.total)],["Запас обеспечения",format(r.coverage),"На конец периода: "+end],["Запас в стресс-сценарии",format(r.stressed_coverage),"На конец периода: "+end]];
    if(worst)coverage.push(["Минимальный запас за период",format(r.minimum_coverage),worst],
      ["Минимальный запас в стресс-сценарии",format(r.minimum_stressed_coverage),worst]);
    return [heroMetrics(coverage),
      chartRows("Долг по дням",r.daily,[["Долг","debt"]],format,c),chartRows("Плата брокеру по дням",r.daily,[["Начислено","charged"]],format,c)].filter(Boolean);
  }
  if(name==="portfolio")return portfolioOverview(result,format);
  if(!["monthly-strategies","ofz-strategies"].includes(name))return [];
  const commonEnd=Math.min(...result.paths.map(p=>p.rows.length));
  const comparison=el("section","","panel calc-comparison");
  comparison.append(el("h3","Сравнение на одной дате"),el("p","Финансовый капитал за вычетом долга, без стоимости жилья. Это результат заданного сценария, не обещание доходности.","calc-subtitle"));
  const periodLabel=el("label","Месяц сравнения");
  const period=document.createElement("select");period.id="calc-comparison-month";
  for(let m=1;m<=commonEnd;m++){
    const row=result.paths[0].rows[m-1];
    period.add(new Option(row.date?m+" мес. · "+displayDate(row.date):m+" мес.",String(m)));
  }
  period.value=String(commonEnd);periodLabel.append(period);comparison.append(periodLabel);
  const cards=el("div","","calc-strategy-cards");
  cards.setAttribute("aria-label","Результаты четырёх стратегий на выбранную дату");
  const dates=new Set(result.paths.map(p=>p.rows.at(-1).date??p.rows.at(-1).month));
  function renderComparison(){
    const m=Number(period.value);
    const previousOpen=new Set([...cards.querySelectorAll("article:has(details[open])")].map(c=>c.dataset.strategyCard));
    cards.replaceChildren();
    for(const [i,p] of result.paths.entries()){
      const row=p.rows[m-1],card=el("article","","calc-strategy-card");
      card.dataset.strategyCard=p.strategy;
      const title=el("h3",(i+1)+". "+names[p.strategy]);
      const close=p.closed_month===null?"Не закрыта в прогнозе":p.closed_month===0?"Долга нет":p.closed_month+" мес.";
      const closeMetric=metric("Закрытие по прогнозу",close);closeMetric.dataset.strategyClose="";
      const head=el("div","","calc-strategy-head");
      head.append(metric("Чистый капитал",format(row.net_worth)),closeMetric);
      const detail=el("details","","calc-strategy-detail");
      detail.open=previousOpen.has(p.strategy);
      const metrics=el("div","","calc-field-grid");
      metrics.append(metric("Остаток долга",format(row.debt)),metric(name==="ofz-strategies"?"Деньги":"Портфель",format(row.cash??row.portfolio)),
        metric("Резерв",format(row.reserve)));
      if(name==="ofz-strategies")metrics.append(metric("Рыночная оценка",format(row.market_value)),metric("Доступно для закрытия",format(row.liquidation_available)));
      else metrics.append(metric("Капитал после продажи",format(row.liquidation_net_worth)));
      detail.append(el("summary","Долг, активы и резерв"),metrics);
      card.append(title,head,detail);
      if(p.first_shortfall!==null)card.append(el("p","Дефицит в прогнозе: месяц "+p.first_shortfall,"conditional"));
      cards.append(card);
    }
  }
  period.addEventListener("change",renderComparison);renderComparison();
  comparison.append(cards);
  if(dates.size>1)comparison.append(el("p","Пути остановились на разных датах. Сравнение ограничено последним общим месяцем; полный график каждого пути ниже.","conditional"));
  const currency=result.scheduled_payment.currency;
  const paths=key=>result.paths.map(p=>moneySeries(names[p.strategy],p.rows.map(r=>r[key])));
  const header=el("section","","panel calc-hero calc-budget");
  header.append(metric("Общий месячный бюджет",format(result.normal_budget)),metric("Обычный платёж",format(result.scheduled_payment)));
  return [header,comparison,graph("Чистый капитал по месяцам",paths("net_worth"),format,currency),graph("Остаток ипотечного долга",paths("debt"),format,currency)].filter(Boolean);
}
