import {formatMoney,metricGrid} from "./object-cards.js";
import {calendarPanel} from "./distributed-loan-calendar.js";
import {node,field,button,form,fields,table,pages,loanPath} from "./distributed-loan-controls.js";

const shared="/shared-distributed-loans";
const statusNames={pending:"Ожидает принятия",accepted:"Доступ открыт",expired:"Срок истёк",revoked:"Доступ отозван"};

export const loadShared=api=>pages(api,shared,"rows");

export function ownerAccessPanel(parent,state){
  const s=state.snapshot,path=loanPath(s.id)+"/access";
  const people=s.terms.owner.loan.shares.filter(row=>row.participant_id!==s.borrower_id&&
    state.people.some(person=>person.id===row.participant_id&&!person.archived));
  const output=node("div",undefined,"stack");output.id="dist-access-list";
  const secret=node("div",undefined,"stack");secret.id="dist-invitation-result";
  const available=()=>state.active()&&output.isConnected;
  const refresh=async()=>{
    output.replaceChildren();
    const rows=await pages(state.api,path,"rows");
    if(!available())return;
    if(!rows.length)output.append(node("p","Доступ ещё никому не выдан."));
    for(const row of rows){
      const card=node("div",undefined,"event-editor stack");
      card.dataset.accessId=row.id;
      card.append(node("strong",state.name(row.participant_id)+" · "+row.recipient_login),
        node("p",row.share_label),node("p",statusNames[row.status]??row.status));
      if(row.status==="pending")card.append(node("p","Код действует до "+row.expires_at.slice(0,10)+" (UTC)."));
      if(row.status!=="revoked"&&row.status!=="expired"){
        const revoke=node("form",undefined,"stack");revoke.method="post";
        const label=node("label","Подтверждаю отзыв доступа","inline-field"),check=node("input");
        check.type="checkbox";check.required=true;label.prepend(check);revoke.append(label);
        revoke.append(button("Отозвать доступ",null,"submit"));
        revoke.addEventListener("submit",event=>{
          event.preventDefault();
          state.run(async()=>{
            if(!check.checked)throw Error("Подтвердите отзыв.");
            secret.replaceChildren();
            await state.api(path+"/"+encodeURIComponent(row.id)+"/revoke",{});
            if(!available())return;
            await refresh();
            if(available())state.report("Доступ отозван.");
          });
        });
        card.append(revoke);
      }
      output.append(card);
    }
  };
  const el=form(parent,"dist-invite","Доступ участников",el=>state.run(async()=>{
    const v=fields(el);
    secret.replaceChildren();
    const grant=await state.api(path,{participant_id:v.participant_id,
      recipient_login:v.recipient_login.trim(),share_label:v.share_label.trim()});
    if(!available())return;
    el.reset();
    secret.append(node("strong","Одноразовый код приглашения"),
      node("p","Передайте код лично указанному получателю. Он действует до "+grant.expires_at.slice(0,10)+" (UTC). Код больше не показывается после закрытия или обновления."));
    const code=field(secret,"","Код",{value:grant.code});code.id="dist-invite-code";
    code.readOnly=true;code.autocomplete="off";code.spellcheck=false;
    secret.append(button("Выделить код",()=>code.select()),
      button("Скрыть код",()=>secret.replaceChildren()));
    await refresh();
  }));
  el.append(node("p","Участник должен сначала зарегистрировать собственный аккаунт FIRE. Проверьте его логин лично. Не передавайте свой пароль.","muted-copy"));
  if(people.length){
    field(el,"participant_id","Участник",{options:[["","Выберите участника"],...people.map(row=>[row.participant_id,state.name(row.participant_id)])]});
    const login=field(el,"recipient_login","Зарегистрированный логин получателя");
    login.maxLength=40;login.autocomplete="off";login.spellcheck=false;
    field(el,"share_label","Название, видимое участнику").maxLength=120;
    el.append(node("p","Не включайте в название сведения о других участниках.","muted-copy"),
      button("Создать приглашение",null,"submit"));
  }else{
    el.append(node("p","Нет активных участников, которым можно выдать доступ."));
  }
  el.append(button("Показать выданные доступы",()=>state.run(async()=>{
    secret.replaceChildren();await refresh();
  })));
  el.parentElement.append(secret,output);
}

function renderPersonal(parent,view){
  const d=view.data;
  parent.append(node("h4",view.label),node("p","Сохранённый расчёт на "+d.as_of+" · не выписка банка","muted-copy"));
  metricGrid(parent,[
    ["Первоначальная доля",formatMoney(d.initial_principal)],
    ["Всего должен",formatMoney(d.total_obligation)],
    ["Основной долг (банковская часть)",formatMoney(d.bank_principal)],
    ["Неоплаченные банковские проценты",formatMoney(d.bank_interest)],
    ["Личный аванс заёмщика",formatMoney(d.advance_principal)],
    ["Возврат оплаченных за вас банковских процентов",formatMoney(d.advance_bank_interest)],
    ["Неоплаченные внутренние проценты",formatMoney(d.private_interest_due)],
    ["Просрочено по личным соглашениям",formatMoney(d.overdue)],
    ["Личные требования без срока",formatMoney(d.undated_claims)],
    ["Получено от вас",formatMoney(d.received)],
    ["Ваши деньги направлены в банк",formatMoney(d.applied_to_bank)],
    ["Возмещено заёмщику",formatMoney(d.reimbursed_owner)],
    ["Оплачено внутренних процентов",formatMoney(d.private_interest_paid)],
    ["Возвращено вам",formatMoney(d.refunded)],
    ["Ваши деньги пока не применены",formatMoney(d.unapplied)]
  ]);
  if(d.refinanced_bank_interest){
    parent.append(node("p","Банковские проценты, включённые в тело при рефинансировании: "+formatMoney(d.refinanced_bank_interest)));
  }
  if(d.private_agreements.length){
    parent.append(node("h4","Личные соглашения"));
    table(parent,["Дата","Срок возврата","Ставка","Тело","Проценты за вас","Внутренние проценты","Просрочено"],
      d.private_agreements.map(row=>[row.opened_on,row.due_on??"Не указан",row.annual_percent+"%",
        formatMoney(row.principal),formatMoney(row.bank_interest_advanced),
        formatMoney(row.private_interest_due),formatMoney(row.overdue)]));
  }
  parent.append(node("h4","Ваши операции"));
  if(!d.history.length){parent.append(node("p","Операций пока нет."));return;}
  const rows=d.history.map(row=>{
    if(row.kind==="bank_payment")return [row.date,"Применено банком",
      formatMoney(row.principal),formatMoney(row.interest),
      formatMoney(row.own_principal)+" / "+formatMoney(row.own_interest),
      formatMoney(row.owner_principal)+" / "+formatMoney(row.owner_interest)];
    if(row.kind==="reimbursement")return [row.date,"Возмещение заёмщику",
      formatMoney(row.principal),formatMoney(row.interest),"—","—"];
    const kind={receipt:"Получено от вас",refund:"Возвращено вам",private_interest:"Внутренние проценты"}[row.kind]??row.kind;
    return [row.date,kind,formatMoney(row.amount),"—","—","—"];
  });
  table(parent,["Дата","Операция","Тело / сумма","Проценты","Ваши средства: тело / проценты",
    "Средства заёмщика: тело / проценты"],rows);
}

export function sharedPanel(parent,state){
  const panel=node("section",undefined,"panel parameters stack");panel.id="dist-shared-panel";
  panel.append(node("h3","Кредиты, которыми со мной поделились"),
    node("p","Только ваши обязательства. Изменять операции может владелец расчёта.","muted-copy"));
  const list=node("div",undefined,"stack"),detail=node("div",undefined,"stack");
  list.id="dist-shared-list";detail.id="dist-shared-detail";
  const available=()=>state.active()&&panel.isConnected;
  const refresh=async()=>{
    detail.replaceChildren();list.replaceChildren(node("p","Обновление…"));
    state.shared=await loadShared(state.api);
    if(available())renderList();
  };
  const open=async(id)=>{
    detail.replaceChildren(node("p","Обновление…"));
    try{
      const data=await state.api(shared+"/"+encodeURIComponent(id));
      if(!available())return;
      detail.replaceChildren();
      detail.append(button("Обновить мою задолженность",()=>state.run(()=>open(id))),
        button("Закрыть задолженность",()=>detail.replaceChildren()));
      renderPersonal(detail,data);
      calendarPanel(detail,state,{accessId:id,onDenied:async()=>{
        if(!available())return;
        detail.replaceChildren(node("p","Данные недоступны. Обновите список доступов."));
        list.replaceChildren();
        try{state.shared=await loadShared(state.api);if(available())renderList();}catch{}
      }});
    }catch(error){
      if(available()){
        detail.replaceChildren(node("p","Данные недоступны. Обновите список доступов."));
        // Drop the stale list as well; do not retain financial details on error.
        list.replaceChildren();
        try{state.shared=await loadShared(state.api);if(available())renderList();}catch{}
      }
      throw error;
    }
  };
  function renderList(){
    list.replaceChildren();
    if(!state.shared.length)list.append(node("p","Нет принятых приглашений."));
    for(const row of state.shared){
      const card=node("div",undefined,"event-editor stack");card.dataset.sharedId=row.id;
      card.append(node("strong",row.label),button("Моя задолженность",()=>state.run(()=>open(row.id))));
      list.append(card);
    }
  }
  const el=form(panel,"dist-accept","Принять приглашение",el=>state.run(async()=>{
    const code=fields(el).code.trim();
    el.reset();
    if(!/^[A-Za-z0-9_-]{43}$/.test(code))throw Error("Проверьте код приглашения.");
    const grant=await state.api(shared+"/accept",{code});
    if(!available())return;
    await refresh();
    if(available())await open(grant.id);
  }));
  const code=field(el,"code","Одноразовый код",{type:"password"});
  code.maxLength=43;code.autocomplete="off";code.spellcheck=false;
  el.append(button("Принять доступ",null,"submit"),
    button("Обновить доступы",()=>state.run(refresh)));
  panel.append(list,detail);parent.append(panel);renderList();
}
