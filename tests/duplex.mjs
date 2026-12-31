// Integrated MiniCPM UI regression. Synthetic audio, never the microphone.
// Live runs can preconnect DeepSeek TLS but never submit audio or a decision there.
import {chromium} from 'playwright';
import {channel,verifyPlot} from './browser.mjs';
import {readFileSync,writeFileSync,appendFileSync,mkdirSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {listen,readSettings} from '../server.mjs';
import {openRealtime} from '../src/modelbest.mjs';
import {directDeepSeek,deepASR} from '../src/providers.mjs';
const [mode,id]=process.argv.slice(2),live=mode==='live';
assert.ok(['mock','live'].includes(mode)&&/^[a-z0-9-]{2,24}$/.test(id));
const cfg=live?readSettings():{MODELBEST_API_KEY:'demo'};
assert.ok(cfg.MODELBEST_API_KEY&&(!cfg.MINICPM_TOOL_PROFILE||cfg.MINICPM_TOOL_PROFILE==='duplex'));
assert.ok(!live||(directDeepSeek(cfg)&&deepASR(cfg)));
const settings={...cfg,MINICPM_TOOL_PROFILE:'duplex',MINICPM_PREWARM:'page'};
const variants={R:{ws:true,warm:true}};
const path=name=>'evidence/results/'+name+'.jsonl';
mkdirSync('evidence/results',{recursive:true});
const out=path(id);
writeFileSync(out,'',{flag:'wx'});
const save=o=>{appendFileSync(out,JSON.stringify(o)+'\n');if(o.event!=='start')console.log(o.trial,o.arm,o.range,o.event,o.connect,o.total,o.think,o.problem??'')};
const round=x=>Number.isFinite(x)?Math.round(x*10)/10:null,now=()=>performance.now();
const readWav=r=>readFileSync('evidence/synthetic/'+r+'.wav');
function join(a,b){
 const first=a.indexOf('data')+8,second=b.indexOf('data')+8;
 const wav=Buffer.concat([a.subarray(0,first+a.readUInt32LE(first-4)),b.subarray(second,second+b.readUInt32LE(second-4))]);
 wav.writeUInt32LE(wav.length-8,4);wav.writeUInt32LE(wav.length-first,first-4);return wav;
}
const clips=[readWav('month'),readWav('last7')];

let t,calls=0,failures=0,serial=0;
function simulate(stat){
  let prefix='',seq=0;
  const emit=o=>ws.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(o)}));
  const ws=Object.assign(new EventTarget(),{readyState:1,extensions:'',close(){this.readyState=3},send(raw,opt){
    if(opt?.fin===false){prefix+=raw;return}
    const m=JSON.parse(prefix+raw);prefix='';
    if(m.type==='session.init')queueMicrotask(()=>emit({type:'session.created'}));
    if(m.type!=='input.append')return;
    const unit_index=seq++;
    emit({type:'response.unit.started',unit_index,input_id:m.input.input_id});
    if(unit_index===0||stat.sealed){
      const name=stat.i===Number(unit_index===0)?'month':'week';
      setTimeout(()=>emit({type:'response.tool_call.done',tool_call_id:'t'+unit_index,call:{name,arguments:{}}}),25);
    }
    emit({type:'response.unit.committed',unit_index});
  }});
  queueMicrotask(()=>ws.dispatchEvent(new Event('open')));return ws;
}
function connect(url,key,profile,deflate=true){
  assert.ok(url==='wss://api.modelbest.cn/v1/realtime?model=MiniCPM-o-5.5&mode=audio'&&profile==='duplex'&&++calls<=serial);
  const st=t;st.began=now();
  assert.ok(deflate===true);
  const ws=live?openRealtime(url,key,profile,deflate):simulate(st);
  const send=ws.send.bind(ws);let partial=false;
  ws.send=(raw,opt)=>{
    if(!partial&&raw.includes('"input.append"')){
      if(!st.clicked)st.preAudio++;
      st.units++;
    }
    if(!partial&&raw.includes('"session.init"'))st.init++;
    partial=opt?.fin===false;return send(raw,opt);
  };
  ws.addEventListener('open',()=>{st.open=now();st.deflate=ws.extensions?.includes('permessage-deflate')||false});
  ws.addEventListener('message',evt=>{
    let m;try{m=JSON.parse(evt.data)}catch{return}
    if(m.type==='session.created'){
      st.ready=now();st.bytes=ws._socket?.bytesWritten;
      st.configKeys=['thinking','enable_thinking','max_tokens'].filter(k=>Object.hasOwn(m.session_config||{},k));
    }
    if(m.type==='response.think.begin')st.thinkStart=now();
    if(m.type==='response.think.delta')st.think++;
    if(m.type==='response.think.end')st.thinkMs=round(now()-st.thinkStart);
    if(m.type==='response.tool_call.begin')st.toolStart=now();
    if(m.type==='response.tool_call.done'){
      st.done=now();st.upload=ws._socket?.bytesWritten-st.bytes;
      st.tools.push(['month','week'].includes(m.call?.name)&&!m.error?m.call.name:'invalid');
    }
    if(m.type==='session.closed'||m.type==='error')st.upstreamError=true;
  });
  return ws;
}
function install(){
 const b=window.lab={changes:[],before:0,posts:0,polls:0,links:0,sends:0};
 const now=()=>performance.now();
 const inspect=body=>{
   const m=JSON.parse(body);
   if(m.op==='poll')b.polls++;
   if(m.op==='part')b.frags=(b.frags||0)+1;
   if(m.tail||m.op==='seal'){b.samples=m.count||0;b.seal=now();b.prefix=m.offset||0;}
 };
 const json=Response.prototype.json;
 Response.prototype.json=async function(...args){
    const d=await json.apply(this,args);
    if(d?.updates?.length)b.decision=now();if(d?.error)b.http=this.status;
    return d;
 };
 const orig=window.fetch;
 window.fetch=function(url,options){
   if(url==='/api/modelbest'){b.posts++;inspect(options.body);}
   return orig.call(window,url,options);
 };
 const send=WebSocket.prototype.send;
 WebSocket.prototype.send=function(raw){
    if(!b.sends++){
      b.links++;
      this.addEventListener('message',e=>{if(JSON.parse(e.data).updates?.length)b.decision=now()});
    }
    inspect(raw);return send.call(this,raw);
 };
 document.addEventListener('click',e=>{
   if(e.target.closest('.realtime[data-status=idle]'))b.clicked=e.timeStamp;
   if(e.target.closest('.realtime[data-status=listening]'))b.stop=e.timeStamp;
 },true);
 let old=null;
 new MutationObserver(()=>{
   if(document.querySelector('.realtime[data-status=listening]'))b.listen??=now();
   const rev=document.querySelector('.sales')?.dataset.revision;
   if(!rev||rev===old)return;
   old=rev;
   if(b.armed){b.changes.push(+rev);if(!b.stop)b.before++}
 }).observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['data-status','data-revision']});

 Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
   const ctx=new AudioContext();await ctx.resume();
   const dest=ctx.createMediaStreamDestination(),src=ctx.createBufferSource();src.connect(dest);
   const clip=await ctx.decodeAudioData(Uint8Array.from(atob(window.sample),c=>c.charCodeAt(0)).buffer);
   const a=clip.getChannelData(0);let end=a.length;while(end&&Math.abs(a[end-1])<.003)end--;
   const active=1000*end/clip.sampleRate;src.buffer=clip;
   function play(){
     const btn=document.querySelector('.mic.active,.realtime[data-status=listening]');
     if(!btn)return requestAnimationFrame(play);
     b.speech=now();src.start();setTimeout(()=>{b.offset=now()-b.speech-active;btn.click();ctx.close()},active+110);
   }
   requestAnimationFrame(play);return dest.stream;
 }});
}

const servers=new Map();
async function run(browser,{arm,i,trial,scenario,block,position}){
  const base={at:new Date().toISOString(),mode,scenario,trial,arm,block,position,range:i?'last7':'month'};
  t={i,units:0,preAudio:0,init:0,tools:[],think:0,wire:0};
  const {url}=servers.get(arm),flags=variants[arm];
  const p=await browser.newPage({viewport:trial%2?{width:400,height:540}:{width:480,height:640},permissions:[]});
  const cdp=await p.context().newCDPSession(p);
  await cdp.send('Browser.setPermission',{permission:{name:'microphone'},setting:'denied',origin:url});
  await p.addInitScript(install);
  // No DeepSeek input should be submitted during these tests.
  p.on('request',request=>{
    const u=new URL(request.url());
    if(u.origin!==url||!['/','/api/init','/api/modelbest','/api/prepare','/favicon.ico'].includes(u.pathname))t.foreign=true;
  });
  p.on('pageerror',()=>t.error=true);
  const detect=m=>{if(m.tail||m.op==='seal')t.sealed=now()};
  p.on('request',r=>{if(r.url()===url+'/api/modelbest')detect(r.postDataJSON())});
  p.on('websocket',ws=>{t.wire++;ws.on('framesent',e=>detect(JSON.parse(e.payload)))});
  serial++;save({...base,event:'start'});
  await p.goto(url);await p.waitForFunction(()=>document.querySelector('[data-time=replay]')?.textContent.endsWith(' ms'));
  const pageStart=now();
  await p.waitForFunction(()=>window.lab.posts>0);
  assert.equal(await p.evaluate(async()=>(await navigator.permissions.query({name:'microphone'})).state),'denied');
  await verifyPlot(p,false);
  if(!i){await p.locator('.week').click();await verifyPlot(p,true)}
  const root=await p.locator('a2ui-basic-column').elementHandle(),prev=Number(await p.locator('.sales').getAttribute('data-revision'));
  const clip=(scenario==='correction'?join(clips[1-i],clips[i]):clips[i]).toString('base64');
  await p.evaluate(clip=>{window.sample=clip;window.lab.armed=true},clip);
  const el=p.locator('.realtime');
  let failure;
  try{
    if(live)await sleep(Math.max(0,3000-(now()-pageStart)));
    t.clicked=now();await el.click();
    await p.waitForFunction(()=>{
      const status=document.querySelector('.info')?.innerText||'';
      return document.querySelector('[data-time=duplex]')?.innerText.endsWith(' ms')||
        /未返回有效|failed|timeout|closed|未计时|无法|超时|出错|could not open|not active|already active|timed out|backlogged|未配置/i.test(status);
    },null,{timeout:31500});
  }catch(e){failure=e.message==='warmup'?'warmup':'timeout'}
  const b=await p.evaluate(()=>{
    const raw=document.querySelector('.log>section p')?.textContent||'';
    const main=document.querySelector('main');
    return {...window.lab,parts:[...raw.matchAll(/(-?[\d.]+) ms/g)].map(m=>Number(m[1])),
       total:parseFloat(document.querySelector('[data-time=duplex]')?.innerText),
       points:document.querySelectorAll('circle[data-date]').length,
       rev:+document.querySelector('.sales')?.dataset.revision,
       overflow:main.scrollWidth>main.clientWidth||main.scrollHeight>main.clientHeight,
       unlocked:!document.querySelector('.week:disabled,.chart[inert],.entry :disabled,.mic:disabled,.realtime:disabled')};
  });
  const [connectMs,wait,render,release,tailAck]=b.parts;
  const row={...base,lead:round(t.clicked-pageStart),micDenied:true,blocked:!!t.foreign,connect:connectMs,clickReady:round(b.listen-b.clicked),total:round(b.total),wait,render,release,tailAck,
    warmLead:flags.warm?round(t.clicked-t.began):null,handshake:round(t.open-t.began),initWait:round(t.ready-t.open),reuse:t.ready<=t.clicked?'ready':t.began<t.clicked?'in-flight':'cold',
    offset:round(b.offset),tailSamples:b.samples,prefixSamples:b.prefix,skipped:!!t.skip,rms:t.rms,active:t.active,units:t.units,preAudio:t.preAudio,init:t.init,
    toolMs:round(t.done-t.toolStart),think:t.think,thinkMs:t.thinkMs,tools:t.tools,configKeys:t.configKeys,deflate:t.deflate,
    bytes:round(t.upload),posts:b.posts,polls:b.polls,links:t.wire,sends:b.sends,points:b.points,updates:b.changes.length,before:b.before,
    unlocked:b.unlocked,overflow:b.overflow,decision:round(b.decision-b.stop),error:!!(t.error||t.upstreamError)};
  try{
    if(failure||t.error||!b.total||t.foreign||t.began>=t.clicked)throw Error('incomplete');
    assert.ok(b.stop&&b.total>0&&b.unlocked&&!b.overflow&&b.before===0&&t.preAudio===0&&t.init===1);
    assert.deepEqual(b.changes,[prev+1]);assert.equal(b.rev,prev+1);assert.equal(b.points,i?7:30);
    assert.ok(t.tools.includes(i?'week':'month')&&b.decision>=b.stop&&b.total>=row.decision-0.2);
    assert.ok(!t.skip&&(!live||t.deflate===true));
    if(flags.ws)assert.ok(t.wire===1&&b.polls===0&&b.sends>0);
    else assert.ok(t.wire===0&&b.polls>0);
    assert.ok(await root.evaluate(el=>el===document.querySelector('a2ui-basic-column')));
    await verifyPlot(p,!!i);
    save({...row,event:'verified',within2s:b.total<=2000});
  }catch{
    save({...row,event:'failed',within2s:false,problem:failure||(b.total?'validation':t.upstreamError?'service':'no-result')});
    failures++;
  }finally{await p.close()}
  if(t.foreign||t.preAudio||t.init>1||failures>=(live?3:1))throw Error('Paused after a failed check');
}
let browser;
try{
  servers.set('R',await listen(settings,0,fetch,connect));
  browser=await chromium.launch({channel,args:['--use-fake-device-for-media-stream']});
  for(const [trial,scenario] of ['ordinary','correction'].entries())
    for(const i of [0,1])await run(browser,{arm:'R',i,trial:trial+1,scenario,block:trial+1,position:i+1});
  assert.equal(calls,serial);assert.equal(failures,0);
}finally{
  await browser?.close();
  for(const {server} of servers.values()){server.close();server.closeAllConnections()}
}
