import {node,field,button,form,fields,table,today,money} from "./distributed-loan-controls.js";
import {formatMoney} from "./object-cards.js";

const kinds={replace_plan:"Изменить сумму / срок плана",omit_plan:"Исключить план из варианта",
  add_flow:"Добавить денежное событие",transfer:"Перевести между своими счетами"};
const shift=(day,delta)=>{const d=new Date(day+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+delta);return d.toISOString().slice(0,10);};
const empty=[["","Выберите"]];

function comparison(output,data){
  const baseline=data.projection,alternative=data.scenario.alternative;
  output.replaceChildren(node("h4","Сравнение сценариев"),node("p",data.complete?
    "Нет выявленных пробелов в выбранном контуре.":"Исходный прогноз неполный: проверьте ограничения в разделе ликвидности."));
  output.append(node("p","Изменений: "+data.scenario.changes.length+" · исходные остатки одинаковы · фактические записи не изменены."));
  const fmt=formatMoney,when=date=>date??"Нет";
  for(const row of baseline.currencies){
    const currency=row.expected.opening.currency;
    const variant=alternative.currencies.find(item=>item.expected.opening.currency===currency);
    const box=node("section",undefined,"panel stack");
    box.append(node("h4",currency),node("p","Исходные деньги: "+fmt(row.expected.opening)+" · резерв: "+fmt(row.expected.reserve)));
    table(box,["Показатель","База","Вариант"],[
      ["Остаток к концу",fmt(row.expected.closing),fmt(variant.expected.closing)],
      ["Минимальный остаток",fmt(row.expected.minimum),fmt(variant.expected.minimum)],
      ["Первый разрыв",when(row.expected.first_shortfall),when(variant.expected.first_shortfall)],
      ["Первый уход ниже резерва",when(row.expected.first_below_reserve),when(variant.expected.first_below_reserve)],
      ["Остаток без внешних поступлений",fmt(row.without_inflows.closing),fmt(variant.without_inflows.closing)],
      ["Разрыв без внешних поступлений",when(row.without_inflows.first_shortfall),when(variant.without_inflows.first_shortfall)]
    ]);output.append(box);
  }
  if(!baseline.currencies.length)output.append(node("p","Нет доступных денежных остатков."));
  if(baseline.accounts.length){
    output.append(node("h4","Результат по отдельным счетам"));
    table(output,["Счёт","База: остаток","Вариант: остаток","Разрыв базы","Разрыв варианта","Разрыв варианта без поступлений"],
      baseline.accounts.map(row=>{
        const next=alternative.accounts.find(item=>item.id===row.id).result;
        return [row.label,fmt(row.result.expected.closing),fmt(next.expected.closing),
          when(row.result.expected.first_shortfall),when(next.expected.first_shortfall),when(next.without_inflows.first_shortfall)];
      }));
  }
  if(data.scenario.transfers.length){
    output.append(node("p","Переводы между своими счетами сохраняют общий остаток. Если счёт-источник уходит в минус, такой вариант требует дополнительного финансирования."));
  }
}

function edits(parent,state,data,request,endpoint,output){
  const accounts=data.scenario.accounts,plans=data.plans;
  const byAccount=new Map(accounts.map(row=>[row.id,row]));
  const byPlan=new Map(plans.map(row=>[row.id,row]));
  const accountOptions=[...empty,...accounts.map(row=>[row.id,row.label+" · "+formatMoney(row.opening)])];
  const planOptions=[...empty,...plans.map(row=>[row.id,row.due_on+" · "+row.label+" · остаток "+
    formatMoney({amount:row.remaining,currency:row.currency})])];
  const token=data.scenario.baseline_token;
  const alive=()=>state.active()&&parent.isConnected;
  const rows=node("div",undefined,"stack");rows.id="situation-scenario-changes";
  const el=form(parent,"situation-scenario-edit","Изменения только в варианте",el=>state.run(async()=>{
    const changes=[...rows.children].map(row=>row.read());
    output.replaceChildren(node("p","Сравнение вариантов…"));
    try{
      const answer=await state.api(endpoint,{...request,baseline_token:token,changes});
      if(!alive())return;
      comparison(output,answer);
    }catch(error){
      if(alive())output.replaceChildren(node("p","Сравнение не выполнено. Если исходные данные изменились, загрузите базу заново."));
      throw error;
    }
  }));
  function stale(){
    output.replaceChildren(node("p","Вариант изменён. Нажмите «Сравнить сценарии»."));
  }
  function add(){
    if(rows.children.length>=100){state.report("Не более 100 изменений.",true);return;}
    const row=node("div",undefined,"event-editor stack");row.dataset.scenarioChange=crypto.randomUUID();
    const available=Object.entries(kinds).filter(([kind])=>kind==="add_flow"?accounts.length:
      kind==="transfer"?accounts.length>1:plans.length);
    if(!available.length)return;
    const kind=field(row,"kind","Изменение",{options:available,value:available[0][0]});
    const detail=node("div",undefined,"stack");row.append(detail);
    const dated=(name,title,value=request.as_of)=>{
      const date=field(detail,name,title,{type:"date",value});date.min=request.as_of;date.max=request.through;return date;
    };
    function build(){
      detail.replaceChildren();
      if(kind.value==="replace_plan"||kind.value==="omit_plan"){
        const plan=field(detail,"plan_id","Исходный план",{options:planOptions});
        if(kind.value==="omit_plan"){
          detail.append(node("p","Исключение не означает отмену юридического обязательства.","muted-copy"));
          row.read=()=>({kind:kind.value,plan_id:plan.value});return;
        }
        const date=dated("due_on","Новый срок"),amount=field(detail,"remaining","Новый неисполненный остаток");
        plan.addEventListener("change",()=>{
          const p=byPlan.get(plan.value);
          if(p){amount.value=p.remaining;date.value=p.due_on<request.as_of?request.as_of:p.due_on;}
        });
        row.read=()=>({kind:kind.value,plan_id:plan.value,due_on:date.value,
          remaining:money(amount.value,byPlan.get(plan.value)?.currency)});
      }else{
        const transfer=kind.value==="transfer";
        const source=field(detail,transfer?"from_account_id":"account_id",transfer?"Счёт-источник":"Денежный счёт",{options:accountOptions});
        const target=transfer?field(detail,"to_account_id","Счёт-получатель",{options:accountOptions}):null;
        const direction=transfer?null:field(detail,"direction","Направление",{options:[["in","Поступление"],["out","Расход"]],value:"out"});
        const date=dated("date","Дата"),amount=field(detail,"amount","Сумма");
        const label=field(detail,"label","Назначение");label.maxLength=120;
        row.read=()=>{
          const common={kind:kind.value,id:row.dataset.scenarioChange,date:date.value,
            amount:money(amount.value,byAccount.get(source.value)?.opening.currency),label:label.value};
          return transfer?{...common,from_account_id:source.value,to_account_id:target.value}:
            {...common,account_id:source.value,direction:direction.value};
        };
      }
    }
    kind.addEventListener("change",build);build();
    row.append(button("Убрать изменение",()=>{row.remove();stale();}));
    rows.append(row);stale();
  }
  rows.addEventListener("input",stale);rows.addEventListener("change",stale);
  el.append(node("p","Изменения не сохраняются и не проводят операции. Суммы планов — только ещё не исполненная часть.","muted-copy"),rows);
  if(accounts.length||plans.length)el.append(button("+ Добавить изменение",add));
  else el.append(node("p","Для альтернативы добавьте собственные денежные счета в ситуацию."));
  el.append(button("Сравнить сценарии",null,"submit"),button("Очистить вариант",()=>{
    rows.replaceChildren();comparison(output,data);
  }));
}

export function scenarioPanel(parent,state,snapshot){
  const panel=node("section",undefined,"panel parameters stack");panel.id="situation-scenario";
  const editor=node("div",undefined,"stack"),output=node("div",undefined,"stack");
  output.id="situation-scenario-result";
  const endpoint="/situations/"+encodeURIComponent(snapshot.id)+"/scenario-preview";
  const el=form(panel,"situation-scenario-base","База для сравнения",el=>state.run(async()=>{
    const v=fields(el),request={revision:snapshot.revision,as_of:v.as_of,through:v.through,changes:[]};
    if(v.person_id)request.person_id=v.person_id;
    editor.replaceChildren();output.replaceChildren(node("p","Загрузка исходных данных…"));
    try{
      const data=await state.api(endpoint,request);
      if(!state.active()||!panel.isConnected)return;
      if(data.revision!==snapshot.revision)throw Error("Версия состава изменилась.");
      comparison(output,data);
      edits(editor,state,data,request,endpoint,output);
    }catch(error){
      if(state.active()&&panel.isConnected)output.replaceChildren(node("p","Не удалось загрузить базу сценария."));
      throw error;
    }
  }));
  panel.prepend(node("h3","Альтернативные сценарии"),node("p","Сравните разные будущие денежные потоки из одного исходного состояния. Пока это модель денег и явных планов, а не пересчёт условий кредитов или рыночной стоимости активов.","muted-copy"));
  const asOf=[snapshot.starts_on,[snapshot.on,today()].sort()[0]].sort().at(-1);
  const date=field(el,"as_of","Дата исходного состояния",{type:"date",value:asOf});
  date.min=snapshot.starts_on;date.max=today();
  const through=field(el,"through","Горизонт сравнения",{type:"date",value:shift(asOf,90)});
  const select=field(el,"person_id","Чьи денежные счета",{options:[["","Мои счета"]],required:false});
  function limits(){
    const value=select.value;
    select.replaceChildren(new Option("Мои счета",""));
    for(const row of snapshot.members.filter(row=>row.kind==="person"&&row.valid_from<=date.value&&(!row.valid_until||date.value<row.valid_until)))
      select.append(new Option(row.label,row.id));
    select.value=[...select.options].some(option=>option.value===value)?value:"";
    through.min=date.value;through.max=shift(date.value,366);
    if(through.value<through.min||through.value>through.max)through.value=shift(date.value,90);
  }
  date.addEventListener("change",limits);limits();
  el.addEventListener("change",()=>{editor.replaceChildren();output.replaceChildren();});
  el.append(button("Загрузить исходный сценарий",null,"submit"));
  panel.append(editor,output);parent.append(panel);
}
