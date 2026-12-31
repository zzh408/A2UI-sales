import {randomUUID} from 'node:crypto';
import {updateMessages,choices} from './sales.mjs';
import FrameSocket from './ws.cjs';

export const modelbestModel='MiniCPM-o-5.5';
export const defaultProfile='duplex';
const endpoint='wss://api.modelbest.cn/v1/realtime?model='+modelbestModel+'&mode=audio';
const tools=Object.fromEntries(choices.map(c=>[c.tool,c.range]));
const fragments=profile=>profile==='stream'||profile==='duplex';
const sessionMs=60000;
export const modelbestInit={type:'session.init',payload:{
  fc_duplex:true,generate_audio:false,system:{
    segments:[{kind:'text',text:'超市销售走势图。听清范围就立即调用一次对应工具，无需口头回答。本月或这个月用 month，只看最近七天或近一周用 week。改口时以最新范围为准。无关、其他范围或不明确时不调用。'}],
    tools:Object.keys(tools).map(name=>({type:'function',function:{name,
      description:name==='month'?'本月每日销售走势':'最近七天销售走势',
      parameters:{type:'object',properties:{},additionalProperties:false}}}))
  }
}};
// Compile the choice grammar into two native, parameterless FC actions.
export const duplexInit={type:'session.init',payload:{
  fc_duplex:true,generate_audio:false,system:{
    segments:[{kind:'text',text:'只查超市销售额走势，可省略主题。听清就调用工具一次，不说话。改口按最新要求。其他指标、时段或冲突不调用。'}],
    tools:choices.map(({tool,label})=>({type:'function',function:{name:tool,description:label,
      parameters:{type:'object',properties:{},additionalProperties:false}}}))
  }
}};
// Same date windows and renderer, one tool with a required argument for comparison.
const explicitInit={type:'session.init',payload:{
  fc_duplex:true,generate_audio:false,system:{
    segments:[{kind:'text',text:'超市销售走势图。听清范围就立即调用一次 trend，无需口头回答。本月或这个月用 month，只看最近七天或近一周用 last7。改口时以最新范围为准。无关、其他范围或不明确时不调用。'}],
    tools:[{type:'function',function:{name:'trend',description:'显示所选日期范围的超市销售走势',
      parameters:{type:'object',properties:{range:{type:'string',enum:['month','last7']}},required:['range'],additionalProperties:false}}}]
  }
}};
export function toolRange(call,profile='compact'){
  let args=call?.arguments;
  if(typeof args==='string'){try{args=JSON.parse(args)}catch{return null}}
  if(!args||typeof args!=='object'||Array.isArray(args))return null;
  if(profile==='explicit'){
    return call.name==='trend'&&Object.keys(args).length===1&&['month','last7'].includes(args.range)?args.range:null;
  }
  return typeof call.name==='string'&&Object.hasOwn(tools,call.name)&&!Object.keys(args).length?tools[call.name]:null;
}
function fail(message,status=400){return Object.assign(Error(message),{status});}
export function openRealtime(url,key,profile,deflate=true){
  const auth=['map.realtime','map-api-key.'+key];
  return fragments(profile)?new FrameSocket(url,auth,{perMessageDeflate:deflate?{clientNoContextTakeover:true}:false,followRedirects:false})
    :new WebSocket(url,auth);
}
// Only the actual samples enter the gate. Never discard a short, energetic final consonant.
export function energy(pcm,count){
  if(!Number.isInteger(count)||count<1||count>16000||pcm.length<4*count)throw fail('Invalid sample count.');
  let sum=0,peak=0,active=0;
  for(let i=0;i<count;i++){
    const x=Math.abs(pcm.readFloatLE(i*4));
    if(!Number.isFinite(x)||x>2)throw fail('Invalid sample.');
    sum+=x*x;peak=Math.max(peak,x);if(x>=0.001)active++;
  }
  const rms=Math.sqrt(sum/count);
  return {rms,peak,active,quiet:rms<0.0006 && peak<0.003 && active<Math.min(640,Math.ceil(count*0.08))};
}
export function createModelbest(settings,days,connect=openRealtime,options={}){
  const {warm=false,gate=false,deflate=true,idleMs=10000,observe=()=>{}}=options;
  let active=null,spare=null;
  function drain(s){
    if(!s.onUpdate)return;
    if(s.error)s.onUpdate(null);
    else if(s.results.length)s.onUpdate(s.results.splice(0));
  }
  function publish(s,range,unit){
    // Filter by the input unit the model was consuming when the decision began.
    // Never let a late completion of an earlier choice win after a correction.
    if(s.finalOnly){
      if(unit<0 || unit<s.lastAudio || s.delivered)return;
      s.candidate={range,unit};
      if(!s.tailId || s.started<s.tailNumber)return;
      s.delivered=true;
    }
    s.results.push({range,messages:updateMessages(days,range,++s.revision),unit});
    s.wake?.();drain(s);
  }
  function seal(s,unit){
    if(s.tailId || unit<0)throw fail('Invalid final unit.');
    s.tailId='unit_'+unit;s.tailNumber=unit;
    if(s.indices.has(unit)){
      s.tailIndex=s.indices.get(unit);
      s.tailCommitted=s.committed.has(s.tailIndex);
    }
    if(s.finalOnly&&s.candidate)publish(s,s.candidate.range,s.candidate.unit);
  }
  function close(s){
    if(s.closed)return;
    s.closed=true;clearTimeout(s.timeout);clearTimeout(s.idle);s.cancel?.();
    if(spare===s)spare=null;
    s.wake?.();
    if(active===s)active=null;
    if(s.ws.readyState<2)s.ws.close();
  }
  function launch(){
      const profile=['explicit','compact','endcue','stream','duplex'].includes(settings.MINICPM_TOOL_PROFILE)
        ?settings.MINICPM_TOOL_PROFILE:defaultProfile;
      let ws;
      try{ws=connect(endpoint,settings.MODELBEST_API_KEY.trim(),profile,deflate);}catch{throw fail('ModelBest connection could not open.',502)}
      const s={ws,id:randomUUID(),revision:0,unit:0,results:[],seen:new Set(),error:null,ready:false,profile,
        prefix:'',replies:[],finalOnly:true,indices:new Map(),committed:new Set(),started:-1,lastAudio:-1,begins:new Map()};
      s.initialized=new Promise((resolve,reject)=>{
        const startup=setTimeout(()=>reject(fail('ModelBest session initialization timed out.',504)),18000);
        s.cancel=()=>{clearTimeout(startup);reject(fail('Session closed.',502))};
        const err=()=>{if(s.closed||s.error)return;s.error='ModelBest connection closed or failed. Check model access, balance and network.';s.wake?.();drain(s);if(s.ready&&spare===s)close(s);if(!s.ready){clearTimeout(startup);reject(fail(s.error,502));}};
        ws.addEventListener('error',err);ws.addEventListener('close',err);
        ws.addEventListener('open',()=>{try{ws.send(JSON.stringify(s.profile==='explicit'?explicitInit:s.profile==='duplex'?duplexInit:modelbestInit))}catch{err()}});
        ws.addEventListener('message',evt=>{
          let m;try{m=JSON.parse(evt.data)}catch{return;}
          if(m.type==='error'||m.type==='session.closed'){err();return;}
          if(m.type==='session.created'){s.ready=true;clearTimeout(startup);resolve();return;}
          if(spare===s&&m.type?.startsWith('response.')){close(s);return;}
          if(!s.ready||active!==s||s.error||s.closed)return;
          if(m.type==='response.unit.started'){
            const unit=/^unit_(\d+)$/.exec(m.input_id??'');
            if(unit && Number(unit[1])<s.unit){
              s.started=Number(unit[1]);
              if(Number.isSafeInteger(m.unit_index))s.indices.set(s.started,m.unit_index);
            }
            if(m.input_id===s.tailId && s.tailId)s.tailIndex=m.unit_index;
          }
          if(m.type==='response.unit.committed'&&Number.isSafeInteger(m.unit_index)&&s.committed.size<60)s.committed.add(m.unit_index);
          if(m.type==='response.unit.committed'&&Number.isInteger(s.tailIndex)&&m.unit_index===s.tailIndex){
            s.tailCommitted=true;
            if(s.finalOnly&&s.candidate)publish(s,s.candidate.range,s.candidate.unit);
            if(s.seen.size)s.wake?.();
          }
          if(m.type==='response.tool_call.begin'&&typeof m.tool_call_id==='string'&&s.begins.size<80)
            s.begins.set(m.tool_call_id,s.started);
          if(m.type!=='response.tool_call.done')return;
          const id=m.tool_call_id;
          if(typeof id!=='string'||!id.length||id.length>256||s.seen.has(id)||s.seen.size>=80)return;
          s.seen.add(id);
          const range=!m.error && toolRange(m.call,s.profile);
          if(range)publish(s,range,s.begins.get(id)??s.started);
          s.begins.delete(id);
          const reply=JSON.stringify({type:'input.tool_result',tool_call_id:id,content:range?'OK':'Invalid tool or arguments.'});
          // Other data messages may not interleave a fragmented WebSocket message.
          try{if(s.prefix)s.replies.push(reply);else ws.send(reply);}catch{err();}
        });
      });
      return s;
  }
  function prepare(){
    if(!warm||!settings.MODELBEST_API_KEY?.trim()||active)return false;
    if(spare&&!spare.closed&&!spare.error&&spare.ws.readyState<2)return true;
    if(spare)close(spare);
    const s=spare=launch();
    s.initialized.then(()=>{
      if(spare===s){
        s.idle=setTimeout(()=>close(s),idleMs);s.idle.unref?.();
      }
    },()=>close(s));
    return true;
  }
  async function handle(input,onUpdate){
    if(!settings.MODELBEST_API_KEY?.trim())throw fail('ModelBest API key is not configured.',503);
    if(input?.op==='start'){
      if(!Number.isSafeInteger(input.revision)||input.revision<2)throw fail('Invalid chart revision.');
      if(active)throw fail('A realtime session is already active.',409);
      if(spare&&(spare.closed||spare.ws.readyState>=2||spare.error))close(spare);
      const reuse=!spare?'cold':spare.ready?'ready':'in-flight';
      const s=active=spare||launch();spare=null;clearTimeout(s.idle);
      s.revision=input.revision-1;s.finalOnly=input.finalOnly===true;s.onUpdate=onUpdate;
      try{await s.initialized;if(s.error||s.closed||s.ws.readyState!==1)throw fail('Realtime session closed.',502)}
      catch(e){close(s);throw e}
      observe({reuse});
      s.timeout=setTimeout(()=>close(s),sessionMs);s.timeout.unref?.();
      return {session:s.id,fragments:fragments(s.profile),finalOnly:s.finalOnly,suffix:s.profile==='duplex'};
    }
    const s=active;
    if(!s||input?.session!==s.id)throw fail('Realtime session is not active.',410);
    if(input.op==='close'){close(s);return {closed:true};}
    if(s.error){close(s);throw fail(s.error,502);}
    if(input.op==='seal' && s.finalOnly && !s.prefix){
      seal(s,s.unit-1);return {accepted:true};
    }
    if(input.op==='part' && fragments(s.profile) && !s.tailId){
      const a=input.audio;
      if(s.unit>=55 || s.prefix.length>=81920 || typeof a!=='string'||a.length!==10240||!/^[A-Za-z0-9+/]+$/.test(a))
        throw fail('Invalid audio fragment.');
      // One RFC 6455 message still carries exactly one second. No partial JSON reaches the model.
      const head=s.prefix?'':'{"type":"input.append","input":{"input_id":"unit_'+s.unit+'","audio_base64":"';
      try{s.ws.send(head+a,{fin:false,binary:false});s.prefix+=a;}
      catch{close(s);throw fail('Audio fragment send failed.',502);}
      return {accepted:true};
    }
    if(input.op==='unit'||input.op==='suffix'){
      let audio=input.audio;
      if(input.op==='suffix'){
        const {offset,count}=input;
        // The browser only sends samples that have not crossed localhost. Padding
        // is synthesised here. The provider still receives exactly 16,000 samples.
        if(s.profile!=='duplex'||s.tailId||!Number.isInteger(offset)||!Number.isInteger(count)||
           offset<0||offset*16!==s.prefix.length*3||count<offset||count>16000||count-offset>=1920||
           (input.tail!==true&&count!==16000)||count===0||typeof audio!=='string'||
           Buffer.byteLength(audio)>10240)throw fail('Invalid audio suffix.');
        const last=Buffer.from(audio,'base64');
        if(last.length!==4*(count-offset)||last.toString('base64')!==audio)throw fail('Invalid audio samples.');
        audio=s.prefix+Buffer.concat([last,Buffer.alloc(4*(16000-count))]).toString('base64');
      }
      if(typeof audio!=='string'||audio.length!==85336||!/^[A-Za-z0-9+/]{85334}==$/.test(audio)||Buffer.from(audio,'base64').length!==64000)
        throw fail('Expected one second of 16 kHz mono Float32 LE PCM.');
      if(s.unit>=55)throw fail('Realtime audio limit reached.',429);
      const pcm=Buffer.from(audio,'base64');
      const stats=gate?energy(pcm,input.op==='suffix'?input.count:16000):null;
      const voiced=s.finalOnly && (stats?!stats.quiet:pcm.some(b=>b!==0));
      if(input.tail===true){
        // A fragmented message already on the wire must be completed with FIN.
        const skip=!!(gate&&s.finalOnly&&!s.tailId&&input.op==='suffix'&&!s.prefix&&s.unit>0&&s.lastAudio>=0&&stats.quiet);
        observe({skip,...(stats?{rms:+stats.rms.toFixed(6),active:stats.active,peak:+stats.peak.toFixed(6)}:{})});
        if(skip){seal(s,s.unit-1);return {accepted:true,skipped:true};}
      }
      if(s.tailId&&(input.tail===true||voiced))throw fail('Audio already sealed.');
      const input_id='unit_'+s.unit++;
      if(voiced){s.lastAudio=s.unit-1;s.candidate=null;}
      if(input.tail===true)seal(s,s.unit-1);
      try{
        if(s.profile==='endcue' && input.tail===true && !s.cued){
          // This event carries only the Stop action. No transcript or hint about the correct range.
          s.ws.send(JSON.stringify({type:'input.standalone_event',event_id:'stop',
            content:'用户已点击结束。听完本段即按完整语音选择工具，未听清时不调用。'}));
          s.cued=true;
        }
        if(s.prefix){
          if(!audio.startsWith(s.prefix))throw Error('Audio sequence mismatch');
          s.ws.send(audio.slice(s.prefix.length)+'"}}',{fin:true,binary:false});
          s.prefix='';
          for(const reply of s.replies.splice(0))s.ws.send(reply);
        }else s.ws.send(JSON.stringify({type:'input.append',input:{input_id,audio_base64:audio}}));
      }
      catch{close(s);throw fail('ModelBest audio send failed.',502);}
      return {accepted:true};
    }
    if(input.op==='poll'){
      // At most one outstanding read. An accepted tool call wakes it immediately.
      if(s.wake)throw fail('Already waiting for updates.',409);
      if(input.wait===true && !s.results.length)await new Promise(resolve=>{
        const timer=setTimeout(()=>s.wake?.(),1200);
        s.wake=()=>{clearTimeout(timer);s.wake=null;resolve()};
      });
      if(active!==s)throw fail('Realtime session is not active.',410);
      if(s.error){close(s);throw fail(s.error,502);}
      return {updates:s.results.splice(0),model:modelbestModel,tailCommitted:!!s.tailCommitted};
    }
    throw fail('Unknown realtime operation.');
  }
  handle.prepare=prepare;
  handle.shutdown=()=>{if(spare)close(spare);if(active)close(active)};
  return handle;
}
