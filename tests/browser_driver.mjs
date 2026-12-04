// Minimal Chromium DevTools driver. No browser automation package or network install.
import {spawn} from "node:child_process";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";

export async function browser(width,height) {
    const profile=await mkdtemp(join(tmpdir(),"fire-visual-"));
    const child=spawn(process.env.CHROME_BIN||"google-chrome",[
        "--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage",
        "--no-first-run","--no-default-browser-check","--remote-debugging-pipe",
        "--user-data-dir="+profile,"about:blank"
    ],{stdio:["ignore","ignore","ignore","pipe","pipe"]});
    let id=0,sessionId,buffer=Buffer.alloc(0),dead=false;
    const pending=new Map(),errors=[];
    const exited=new Promise(resolve=>{
        child.once("exit",()=>{dead=true;resolve();});
        child.once("error",()=>{dead=true;resolve();});
    });
    function failPending(message) {
        for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(new Error(message));}
        pending.clear();
    }
    child.on("exit",()=>failPending("Chromium exited"));
    child.on("error",error=>failPending(error.message));
    child.stdio[3].on("error",error=>failPending(error.message));
    child.stdio[4].on("data",chunk=>{
        buffer=Buffer.concat([buffer,chunk]);
        let end;
        while((end=buffer.indexOf(0))>=0){
            const data=JSON.parse(buffer.subarray(0,end).toString("utf8"));
            buffer=buffer.subarray(end+1);
            const entry=pending.get(data.id);
            if(entry){
                clearTimeout(entry.timer);pending.delete(data.id);
                if(data.error)entry.reject(new Error(data.error.message));
                else entry.resolve(data.result);
            }else if(data.sessionId===sessionId&&data.method==="Runtime.exceptionThrown"){
                const detail=data.params.exceptionDetails;
                errors.push(detail.exception?.description??detail.text);
            }
        }
    });
    function send(method,params={},session=sessionId) {
        if(dead)return Promise.reject(new Error("Chromium is not running"));
        return new Promise((resolve,reject)=>{
            const seq=++id;
            const timer=setTimeout(()=>{pending.delete(seq);reject(new Error("CDP timeout: "+method));},30000);
            pending.set(seq,{resolve,reject,timer});
            child.stdio[3].write(JSON.stringify({id:seq,method,params,...(session?{sessionId:session}:{})})+"\0");
        });
    }
    async function close(){
        try{if(!dead)await send("Browser.close",{},null);}catch{}
        if(!dead)await Promise.race([exited,delay(2000,undefined,{ref:false})]);
        if(!dead)child.kill();
        await exited;
        await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:100});
    }
    try{
        const {targetId}=await send("Target.createTarget",{url:"about:blank"},null);
        ({sessionId}=await send("Target.attachToTarget",{targetId,flatten:true},null));
        await send("Page.enable");await send("Runtime.enable");
        await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
        await send("Emulation.setTimezoneOverride",{timezoneId:"UTC"});
        async function evaluate(expression){
            const response=await send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
            if(response.exceptionDetails)throw new Error(response.exceptionDetails.exception?.description??response.exceptionDetails.text);
            return response.result.value;
        }
        async function wait(expression,description,timeout=15000){
            const until=Date.now()+timeout;let last;
            do{
                if(dead)throw new Error("Chromium stopped while waiting for "+description);
                try{if(await evaluate(expression))return;}catch(e){last=e.message;}
                await delay(80);
            }while(Date.now()<until);
            throw new Error("Timeout: "+description+(last?" ("+last+")":""));
        }
        return {
            evaluate,wait,errors,close,
            async initScript(source){
                await send("Page.addScriptToEvaluateOnNewDocument",{source});
            },
            async navigate(url,ready="true"){
                await send("Page.navigate",{url});
                await wait("location.href==="+JSON.stringify(url)+" && document.readyState==='complete' && ("+ready+")",url);
                await evaluate("document.fonts.ready.then(()=>true)");
            },
            async trustedClick(selector){
                const point=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
                await send("Input.dispatchMouseEvent",{type:"mousePressed",...point,button:"left",clickCount:1});
                await send("Input.dispatchMouseEvent",{type:"mouseReleased",...point,button:"left",clickCount:1});
            },
            async capture(path,selector=null){
                await evaluate(selector?"document.querySelector("+JSON.stringify(selector)+").scrollIntoView({block:'start'})":"window.scrollTo(0,0)");
                const {data}=await send("Page.captureScreenshot",{format:"png",fromSurface:true,captureBeyondViewport:false});
                await writeFile(path,Buffer.from(data,"base64"));
            }
        };
    }catch(error){await close();throw error;}
}
