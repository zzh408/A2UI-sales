// Serial, paired production-to-candidate tests. Browser microphone blocked. No raw audio or provider bodies in logs.
import {chromium} from 'playwright';
import {channel,verifyPlot} from './browser.mjs';
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {listen,readSettings} from '../server.mjs';
import {canHedge} from '../src/deep-request.mjs';
import {createDeepTransport} from '../src/deep-transport.mjs';
import {capabilities,deepASR} from '../src/providers.mjs';
const [mode,id,n,arms]=process.argv.slice(2);
const induced=mode==='stall-primary',live=mode==='live'||induced;
const snapshot=process.argv.includes('--snapshot');
if(snapshot)assert.ok(mode==='live'&&arms==='R');
assert.ok(['mock','live','stall-primary'].includes(mode)&&/^[a-z0-9-]{2,18}$/.test(id)&&/^[1-6]$/.test(n)&&['AR','R','A','RE','E'].includes(arms));
assert.ok(!induced||['R','E'].includes(arms)&&n==='1');
assert.ok(live||!arms.includes('E'));
const config=live?readSettings():{MODEL_PROVIDER:'custom',CUSTOM_TEXT_BASE_URL:'https://api.deepseek.com',
 CUSTOM_TEXT_MODEL:'deepseek-flash',CUSTOM_TEXT_API_KEY:'test',ASR_PROVIDER:'custom',CUSTOM_ASR_BASE_URL:'https://api.deepseek.com',
 CUSTOM_ASR_MODEL:'deepseek-asr',CUSTOM_ASR_API_KEY:'test'};
assert.ok(canHedge(config)&&capabilities(config).model&&capabilities(config).asr&&deepASR(config)&&config.DEEPSEEK_AUDIO_FORMAT!=='wav');
config.MINICPM_PREWARM='hover';
const file='evidence/results/'+id+'.jsonl';
const log=r=>{appendFileSync(file,JSON.stringify(r)+'\n');
 if(r.event!=='start')console.log(r.trial,r.arm,r.route,r.range,r.event,r.total??r.status,r.network?.hedged?'backup':'single',r.network?.attempts?.at(-1)?.error??'')};
const cases=['month','last7'].map((range,i)=>({i,range,text:i?'只看最近 7 天':'看本月每日销售走势',
  clip:readFileSync('evidence/synthetic/'+range+'.wav').toString('base64')}));
const round=n=>Number.isFinite(n)?Math.round(n*10)/10:null;
function init(){
 document.addEventListener('click',e=>{
   if(e.target.closest('.entry button,.mic.active'))window.stopAt=e.timeStamp;
 },true);
 let last;
 new MutationObserver(()=>{
   const value=document.querySelector('.sales')?.dataset.revision;
   if(!value||last===value)return;
   last=value;if(window.changes)window.changes.push(+value);
 }).observe(document,{subtree:true,attributes:true,childList:true,attributeFilter:['data-revision']});
 Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
   const ctx=new AudioContext();await ctx.resume();
   const dest=ctx.createMediaStreamDestination(),src=ctx.createBufferSource();src.connect(dest);
   src.buffer=await ctx.decodeAudioData(Uint8Array.from(atob(window.fixture),c=>c.charCodeAt(0)).buffer);
   const a=src.buffer.getChannelData(0);let end=a.length;while(end&&Math.abs(a[end-1])<0.003)end--;
   const active=1000*end/src.buffer.sampleRate;
   const play=()=>{
     const stop=document.querySelector('.mic.active');
     if(!stop)return requestAnimationFrame(play);
     const start=performance.now();src.start();
     setTimeout(()=>{window.offset=performance.now()-start-active;stop.click();ctx.close()},active+110);
   };
   requestAnimationFrame(play);return dest.stream;
 }});
}
let target,browser,forbidden=false,errors=0,consecutive=0;
const servers=new Map();
const choose=(url,opt)=>{
 if(url.endsWith('/tools/asr'))return Response.json({text:target.text});
 return Response.json({model:'deepseek-flash',usage:{completion_tokens:1,completion_tokens_details:{reasoning_tokens:0}},
   choices:[{message:{content:target.i?'7':'1'},finish_reason:'stop'}]});
};
const dummy={prepare(){},close(){},async send(url,opt,w){
 w.headersMs=1;w.http=200;
 if(!url.endsWith('/tools/asr')&&target.i)return new Promise(()=>{});
 return choose(url,opt);
},backup:choose};
// Separate fault drill. Only the first classification is held locally. Neither its
// headers nor its wait are upstream timings. ASR and backup use the actual service.
function holdPrimary(){
 const real=createDeepTransport();
 return {...real,send(url,opt,w){
   if(url.endsWith('/tools/asr'))return real.send(url,opt,w);
   w.injected=true;w.sentMs=0;
   return new Promise((resolve,reject)=>{
     const t=setTimeout(()=>{w.http=200;w.headersMs=500},500);
     opt.signal.addEventListener('abort',()=>{clearTimeout(t);reject(Error('end drill'))},{once:true});
   });
 }};
}
async function load(arm){
 const original=arm==='A';
 const run=original?(await import('../../server.mjs')).listen:listen;
 const settings=arm==='E'?{...config,DEEPSEEK_HEDGE:'early'}:arm==='R'?{...config,DEEPSEEK_HEDGE:'on'}:config;
 const {server,url}=await run(settings,0,!live&&original?choose:fetch,()=>{forbidden=true;throw Error('MiniCPM disabled')},
   induced?{transport:holdPrimary()}:live?{}:{transport:dummy,limits:{deadlineMs:1000,textDelayMs:40,voiceDelayMs:45,headersGraceMs:20,minRemainingMs:35}});
 const app={url,server};servers.set(arm,app);
 const page=app.page=await browser.newPage({viewport:{width:400,height:540},permissions:[]});
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Browser.setPermission',{permission:{name:'microphone'},setting:'denied',origin:url});
 page.on('pageerror',e=>{errors++;console.error('page error',e.name)});
 page.on('request',r=>{const u=new URL(r.url());if(u.protocol==='blob:'&&u.origin===url)return;
   if(u.origin!==url||!['/','/api/query','/api/voice','/api/init','/api/prepare','/favicon.ico'].includes(u.pathname)){
     console.error('unexpected browser request',u.origin===url?u.pathname:u.protocol);forbidden=true;
   }});
 await page.addInitScript(init);
 await page.goto(url);
 await page.waitForFunction(()=>document.querySelector('[data-time=replay]')?.textContent.endsWith(' ms'));
 assert.equal(await page.evaluate(async()=>(await navigator.permissions.query({name:'microphone'})).state),'denied');
 await verifyPlot(page,false);
 app.root=await page.locator('a2ui-basic-column').elementHandle();
}
async function run(task){
 const {trial,arm,route,i}=task;
 const {page:p,url,root}=servers.get(arm);
 await p.bringToFront();
 await p.setViewportSize(trial%2?{width:400,height:540}:{width:480,height:640});
 target=cases[i];
 const voice=route==='voice';
 const prev=Number(await p.locator('.sales').getAttribute('data-revision'));
 const oldWeek=(await p.locator('.week').getAttribute('aria-pressed'))==='true';
 await p.evaluate(clip=>{window.changes=[];window.stopAt=null;window.offset=null;window.fixture=clip},voice?target.clip:null);
 if(!voice)await p.locator('.entry input').fill(target.text);
 const endpoint=url+(voice?'/api/voice':'/api/query');
 const waiting=p.waitForResponse(r=>r.url()===endpoint,{timeout:99000});
 const base={at:new Date().toISOString(),mode,trial,arm,route,range:target.range,prev};
 log({...base,event:'start'});
 await p.locator(voice?'.mic':'.entry button').click();
 const response=await waiting;
 const data=await response.json(),network=data.network;
 const status=response.status();
 if(voice)assert.equal(response.request().headers()['content-type'],'audio/ogg');
 const details={...base,status,network,offset:voice?round(await p.evaluate(()=>window.offset)):null};
 const unlocked=()=>p.waitForFunction(()=>!document.querySelector('.chart[inert],.week:disabled,.entry :disabled,.mic:disabled,.realtime:disabled'));
 if(!response.ok()){
   await unlocked();
   await p.waitForFunction(()=>document.querySelector('.info')?.innerText.includes('保留原图'));
   await verifyPlot(p,oldWeek);
   const elapsed=round(await p.evaluate(()=>performance.now()-window.stopAt));
   assert.equal(Number(await p.locator('.sales').getAttribute('data-revision')),prev);
   assert.deepEqual(await p.evaluate(()=>window.changes),[]);
   const upstream=Number((data.error||'').match(/HTTP (\d{3})/)?.[1])||null;
   const upstreamMs=round(Number(response.headers()['server-timing']?.split('dur=')[1]));
   log({...details,event:'failed',elapsed,upstream,upstreamMs,retained:true,within2s:false});
   if([401,402,403,429].includes(upstream)||++consecutive>=3)throw Error('service pause');
   return;
 }
 consecutive=0;
 const rev=prev+1;
 await p.waitForFunction(({rev,route})=>{
   const h=document.querySelector('.log>section h3')?.textContent;
   const value=document.querySelector('[data-time='+route+']')?.textContent;
   return +document.querySelector('.sales')?.dataset.revision===rev&&h?.startsWith('#'+rev+'　')&&h.endsWith(' · '+value)&&value.endsWith(' ms');
 },{rev,route});
 await unlocked();
 const total=parseFloat(await p.locator('[data-time='+route+']').innerText());
 const parts=await p.locator('.log > section').first().locator('p').first().textContent();
 const render=Number(parts.match(/A2UI ([\d.]+) ms/)[1]);
 const t=data.timing;
 const rangeOK=data.intent.range===target.range,transcriptOK=voice?(i?/七天|7天|七日|7日/.test(data.text.replace(/\s/g,'')):/本月|这个月|当月/.test(data.text)):null;
 const clean=t.reportedModelMatches&&t.finish==='stop'&&t.outputTokens===1&&t.strategy==='checked'&&t.format==='slot'&&t.thinking==='disabled'&&!t.reasoningTokens;
 const record={...details,total,render,asr:round(data.asr),model:round(data.model),connection:t.connection,rangeOK,transcriptOK,
   rev,points:await p.locator('circle[data-date]').count(),clean};
 if(!rangeOK||transcriptOK===false||!clean){log({...record,event:'quality-failed',within2s:false});return;}
 assert.equal(errors,0);assert.ok(!forbidden);
 await verifyPlot(p,!!i);
 assert.ok(await root.evaluate(el=>el===document.querySelector('a2ui-basic-column')));
 assert.deepEqual(await p.evaluate(()=>window.changes),[rev]);
 assert.equal(data.messages.length,1);assert.equal(data.messages[0].updateDataModel.value.revision,rev);
 assert.ok(total>=data.model+(data.asr||0)+render-.35);
 assert.ok(await p.evaluate(()=>{const m=document.querySelector('main');return m.scrollWidth<=m.clientWidth&&m.scrollHeight<=m.clientHeight}));
 if(arm!=='A'){
    assert.equal(network.attempts.filter(w=>w.stage==='asr').length,Number(voice));
    assert.equal(network.attempts.filter(w=>w.stage==='model'&&w.selected).length,1);
    assert.ok(network.attempts.length<=2+Number(voice));
    if(induced){
      assert.ok(network.attempts.some(w=>w.stage==='model'&&w.injected&&w.error==='cancelled'));
      assert.ok(network.attempts.some(w=>w.lane==='backup'&&w.selected&&w.bodyMs>0));
    }
 }
 log({...record,event:'verified',within2s:total<=2000});
 if(snapshot&&trial===Number(n)&&i===1&&voice)
   await p.screenshot({path:'evidence/results/'+id+'-ui.png'});
}
try{
 writeFileSync(file,'',{flag:'wx'});
 browser=await chromium.launch({channel,args:['--use-fake-device-for-media-stream']});
 for(const arm of arms)await load(arm);
 for(let trial=1;trial<=Number(n);trial++){
   for(const route of arms.includes('E')?['voice']:trial%2?['text','voice']:['voice','text'])
    for(const i of trial%2?[0,1]:[1,0])
     for(const arm of (trial+i+Number(route==='voice'))%2?[...arms]:[...arms].reverse())await run({arm,trial,route,i});
 }
 assert.ok(!forbidden&&errors===0);
} catch(e){console.error('Check stopped',e.name,e.stack?.match(/trials\.mjs:(\d+)/)?.[1]??'browser');process.exitCode=1}
finally{await browser?.close();for(const {server} of servers.values()){server.close();server.closeAllConnections()}}
