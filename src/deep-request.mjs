// Only the same read-only, one-digit DeepSeek classifier can race a second connection.
// Audio is never retried. The clock runs across ASR and model and is not reset by HTTP 200 or whitespace.
import {PublicError,directDeepSeek} from './providers.mjs';
import {checkedURL} from './deep-transport.mjs';
const ms=t=>Math.round((performance.now()-t)*10)/10;
const transient=new Set([500,502,503,504]);
export function canHedge(cfg){
  return directDeepSeek(cfg)&&(cfg.DEEPSEEK_DECISION||'checked')==='checked'&&
    (cfg.CUSTOM_TEXT_INTENT_FORMAT||'slot')==='slot'&&(cfg.DEEPSEEK_THINKING||'disabled')==='disabled'&&
    (!cfg.DEEPSEEK_HEDGE||['on','early'].includes(cfg.DEEPSEEK_HEDGE));
}
export const defaults=Object.freeze({deadlineMs:5000,textDelayMs:800,voiceDelayMs:650,headersGraceMs:320,minRemainingMs:450});
export const timingPolicy=cfg=>canHedge(cfg)&&cfg.DEEPSEEK_HEDGE==='early'?{...defaults,voiceDelayMs:140}:defaults;
export function beginDeepRequest(transport,{hedge=false,signal,limits=defaults}={}){
  limits={...defaults,...limits};
  if(Object.keys(defaults).some(k=>!Number.isFinite(limits[k])||limits[k]<1||limits[k]>45000))
    throw new RangeError('Invalid timing limits');
  const born=performance.now();
  const aborted=new AbortController();
  const timeline={attempts:[],hedged:false};
  let audioCount=0,modelCount=0;
  async function send(url,opt){
    const target=checkedURL(url),asr=target.pathname==='/v1/tools/asr';
    if(opt.method!=='POST'||(asr?(++audioCount>1||modelCount>0):++modelCount>1))
      throw new PublicError('不允许重复提交',409);
    const budget=limits.deadlineMs-ms(born);
    if(budget<=0)throw new PublicError('本次请求已超时，未计时',504);
    const stage=asr?'转写':'模型';
    const control=AbortSignal.any([signal,aborted.signal,opt.signal].filter(Boolean));
    const body=asr?null:JSON.parse(opt.body);
    const checked=!asr&&body?.model==='deepseek-flash'&&
      body?.thinking?.type==='disabled'&&body?.temperature===0&&body?.max_tokens===4&&
      !body.stream&&!body.tools&&body.messages?.length===2;
    const eligible=!!(checked&&hedge&&transport.backup);
    const delay=audioCount?limits.voiceDelayMs:limits.textDelayMs;
    const startedAt=performance.now();
    const attemptRows=[];
    let settled=false,hedgeTimer,deadlineTimer,lastError,active=0,duplicate=false;
    const controls=[];
    return await new Promise((resolve,reject)=>{
      function finish(result,error){
        if(settled)return;
        settled=true;
        clearTimeout(hedgeTimer);clearTimeout(deadlineTimer);control.removeEventListener('abort',cancel);
        for(const [c,w] of controls){
          if(!c.signal.aborted&&w.endMs==null){
            w.error='cancelled';w.endMs=ms(born)-w.startMs;c.abort();
          }
        }
        if(error)reject(error);else resolve(result);
      }
      function cancel(){finish(null,new PublicError('请求已取消，未计时',499))}
      function backup(){
        if(duplicate||settled||!eligible||limits.deadlineMs-ms(born)<limits.minRemainingMs)return false;
        const first=attemptRows[0];
        // Do not resend a request that has a non-retryable result, even if its body is delayed.
        if(first?.http&&first.http!==200&&!transient.has(first.http))return false;
        duplicate=true;timeline.hedged=true;
        void attempt(true);return true;
      }
      function lost(err){
        if(settled)return;
        active--;lastError=err;
        if(!active&&!backup())finish(null,lastError);
      }
      async function attempt(isBackup){
        if(settled||control.aborted)return;
        const c=new AbortController();
        const w={stage:asr?'asr':'model',lane:isBackup?'backup':'primary',startMs:ms(born)};
        attemptRows.push(w);timeline.attempts.push(w);controls.push([c,w]);active++;
        let res;
        try{
          res=await (isBackup?transport.backup:transport.send)(url,{...opt,signal:AbortSignal.any([control,c.signal])},w);
        }catch{
          if(settled)return;
          if(control.aborted){cancel();return;}
          w.endMs??=ms(born)-w.startMs;w.error??='network';
          if(w.http&&w.http!==200&&!transient.has(w.http)){
            finish(null,new PublicError(stage+'请求失败（HTTP '+w.http+'）',502));return;
          }
          lost(new PublicError(stage+'网络中断，未获得结果',502));return;
        }
        if(settled)return;
        w.http=res.status;w.endMs??=ms(born)-w.startMs;
        if(transient.has(res.status)){
          lost(new PublicError(stage+'请求失败（HTTP '+res.status+'）',502));return;
        }
        // A completed authorization, quota, rate or input error must stop both paths.
        if(!res.ok){finish(res);return;}
        if(checked){
          try{
            const data=await res.clone().json(),choice=data.choices?.[0];
            if(data.model!=='deepseek-flash'||data.error||data.choices?.length!==1||
              choice.finish_reason!=='stop'||choice.message?.tool_calls||choice.message?.reasoning_content||
              typeof choice.message?.content!=='string'||!/^[017]$/.test(choice.message.content)||
              (data.usage?.completion_tokens!=null&&data.usage.completion_tokens!==1)||
              (data.usage?.completion_tokens_details?.reasoning_tokens??0)!==0)
              throw Error('Invalid decision');
          }catch{
            if(!settled)finish(null,new PublicError('模型响应不完整或格式错误，未计时',502));
            return;
          }
        }
        if(settled)return;
        // The normal checked prompt and intent validation still run after this. A zero is a refusal.
        w.selected=true;
        res.actualHeadersMs=w.headersMs==null?null:w.startMs-(startedAt-born)+w.headersMs;
        finish(res);
      }
      if(control.aborted){cancel();return}
      control.addEventListener('abort',cancel,{once:true});
      deadlineTimer=setTimeout(()=>{
        const status=attemptRows.at(-1);
        const where=status?.headersMs!=null&&status.bodyMs==null?'已连接但未收到正文':status?.sentMs==null?'连接超时':'响应超时';
        finish(null,new PublicError(stage+where+'，本次未计时',504));
      },budget);
      if(eligible){
        const checkProgress=()=>{
          const w=attemptRows[0];
          if(settled||duplicate||w?.endMs!=null)return;
          // Healthy responses often take 90–260 ms after headers. Give those headers
          // one bounded grace period. Blank lines never extend it or the shared deadline.
          if(w?.http===200&&w.headersMs!=null){
            const left=w.headersMs+limits.headersGraceMs-ms(startedAt);
            if(left>0){hedgeTimer=setTimeout(backup,Math.ceil(left));return;}
          }
          if(w?.bodyMs!=null)hedgeTimer=setTimeout(backup,150);
          else backup();
        };
        hedgeTimer=setTimeout(checkProgress,delay);
      }
      void attempt(false);
    });
  }
  return {send,stop(){aborted.abort()},snapshot(){
    return {elapsedMs:ms(born),hedged:timeline.hedged,attempts:timeline.attempts.map(w=>({...w}))};
  }};
}
