// Explicit browser activity, never a heartbeat or an authentication bypass.
const root="/api/v1/cabinet";
const day=24*60*60*1000;
export function createSessionActivity(onExpired){
  let active=false,epoch=0,next=0,pending=null;
  function stop(){
    active=false;epoch++;next=0;
    pending?.abort();pending=null;
  }
  async function activity(event){
    if(!active||!event.isTrusted||document.visibilityState!=="visible"||
      event.target?.closest?.("[data-session-control],#object-logout,#logout,#object-access,#access")||
      pending||Date.now()<next)return;
    const generation=epoch,controller=new AbortController();
    pending=controller;next=Date.now()+60000;
    try{
      const response=await fetch(root+"/sessions/renew",{
        method:"POST",headers:{"Content-Type":"application/json"},body:"{}",
        cache:"no-store",signal:controller.signal
      });
      if(generation!==epoch)return;
      if(response.status===401){stop();onExpired();}
      else if(response.ok)next=Date.now()+day;
    }catch{
      // Network failure is not proof of logout. Retry only on later activity.
    }finally{
      if(pending===controller)pending=null;
    }
  }
  document.addEventListener("click",activity);
  document.addEventListener("keydown",activity);
  window.addEventListener("pagehide",stop);
  return {activate(){active=true;},stop};
}

const $=id=>document.getElementById(id);
const element=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
const format=new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"short"});
const date=value=>value?format.format(new Date(value)):"Неизвестно";
export function createSessionPanel(api,onSignedOut){
  const panel=$("session-panel"),list=$("session-list"),status=$("session-status");
  const refresh=$("session-refresh"),others=$("session-revoke-others"),form=$("session-revoke-form");
  const submit=form.querySelector('button[type="submit"]');
  let epoch=0,revision=0,rows=[],selection=null,busy=false;
  const alive=seq=>seq===revision&&panel.open;
  function message(text="",error=false){
    status.textContent=text;status.toggleAttribute("data-error",error);
  }
  function cancel(){
    selection=null;form.reset();form.hidden=true;
    $("session-revoke-intent").textContent="";
  }
  function controls(value){
    busy=value;refresh.disabled=value;submit.disabled=value;
    others.disabled=value||(!rows.some(row=>!row.current)&&rows.length<50);
    for(const button of list.querySelectorAll("button"))button.disabled=value;
  }
  function reset(){
    revision++;rows=[];cancel();list.replaceChildren();message();controls(false);
  }
  function close(){panel.open=false;reset();}
  function clear(){epoch++;close();}
  function choose(row){
    if(busy)return;
    selection=row?{scope:"session",session_id:row.id}:{scope:"others"};
    form.reset();form.hidden=false;
    $("session-revoke-intent").textContent=row?.current?"Завершить текущий сеанс и выйти из FIRE?":
      row?"Завершить выбранный сеанс?":"Завершить все сеансы, кроме текущего, в том числе не показанные в списке?";
    message();form.elements.password.focus();
  }
  function render(){
    list.replaceChildren(...rows.map(row=>{
      const item=element("div","");item.className="panel-heading";
      const text=element("div","");text.className="stack";
      text.append(element("strong",row.current?"Текущий сеанс":"Другой сеанс · "+row.id.slice(0,8)),
        element("span","Вход: "+date(row.created_at)),element("span","Действует до: "+date(row.expires_at)));
      const button=element("button",row.current?"Выйти из сеанса":"Завершить");
      button.type="button";button.className="secondary";button.dataset.sessionId=row.id;
      button.dataset.current=String(row.current);
      button.addEventListener("click",()=>choose(row));
      item.append(text,button);return item;
    }));
    if(!rows.length)list.append(element("p","Нет активных сеансов."));
  }
  async function load(confirmation=""){
    if(!panel.open)return;
    const seq=++revision;cancel();rows=[];list.replaceChildren();controls(true);
    message(confirmation||"Загружаем сеансы…");
    try{
      const data=await api("/sessions");
      if(!alive(seq))return;
      rows=data;render();message(confirmation);
    }catch(error){
      if(!alive(seq))return;
      if(error.unauthorized){onSignedOut();return;}
      message((confirmation?confirmation+" ":"")+"Не удалось обновить список. "+error.message,true);
    }finally{if(alive(seq))controls(false);}
  }
  panel.addEventListener("toggle",()=>{
    if(panel.open){if(!busy)void load();}else reset();
  });
  refresh.addEventListener("click",()=>{if(!busy)void load();});
  others.addEventListener("click",()=>choose(null));
  $("session-revoke-cancel").addEventListener("click",()=>{if(!busy)cancel();});
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(busy||!selection)return;
    const seq=revision,account=epoch,payload={...selection,password:form.elements.password.value};
    form.elements.password.value="";controls(true);message();
    try{
      const result=await api("/sessions/revoke",payload);
      if(result.current_revoked&&account===epoch){onSignedOut();return;}
      if(!alive(seq))return;
      await load("Завершено сеансов: "+result.revoked+".");
    }catch(error){
      if(!alive(seq))return;
      if(error.unauthorized){
        // A bad confirmation password is not a revoked login.
        try{await api("/sessions");}
        catch(check){if(alive(seq)&&check.unauthorized){onSignedOut();return;}}
        if(!alive(seq))return;
        message("Не удалось подтвердить пароль. Проверьте данные и повторите.",true);
      }else message(error.message,true);
    }finally{if(alive(seq))controls(false);}
  });
  return {clear,close};
}
