// Entirely local integration: real packaged UI + HTTP server, fake upstream only.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {channel,verifyPlot} from './browser.mjs';
import {listen} from '../server.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const settings={MODEL_PROVIDER:'custom',CUSTOM_TEXT_MODEL:'deepseek-flash',CUSTOM_TEXT_API_KEY:'fixture',
 CUSTOM_TEXT_BASE_URL:'https://api.deepseek.com',ASR_PROVIDER:'custom',CUSTOM_ASR_MODEL:'deepseek-asr',
 CUSTOM_ASR_API_KEY:'fixture',CUSTOM_ASR_BASE_URL:'https://api.deepseek.com',MODELBEST_API_KEY:'fixture',MINICPM_PREWARM:'hover'};
const answer=c=>Response.json({model:'deepseek-flash',choices:[{message:{content:c},finish_reason:'stop'}],usage:{completion_tokens:1}});
let stage,signals,late,foreign=0,faults=0;
function fake(lane){
 return async(url,opt,w)=>{
   assert.equal(new URL(url).pathname,'/chat/completions');
   signals.push(opt.signal);w.sentMs=1;w.headersMs=2;w.http=200;
   if(stage==='stall'||(stage==='recover'&&lane==='primary'))return new Promise(resolve=>{late=resolve});
   if(stage==='quota')return new Response('private marker',{status:429});
   if(stage==='wrong')return answer('7');
   return answer(stage==='recover'?'7':'1');
 };
}
const transport={send:fake('primary'),backup:fake('backup'),close(){},prepare(){}};
const {server,url}=await listen(settings,0,fetch,()=>{foreign++;throw Error('unwanted link')},{transport});
let browser;
const out=[];
try{
 browser=await chromium.launch({channel,args:['--use-fake-device-for-media-stream']});
 const page=await browser.newPage({viewport:{width:400,height:540},permissions:[]});
 page.on('request',r=>{if(!r.url().startsWith(url+'/'))foreign++});page.on('pageerror',()=>faults++);
 page.setDefaultTimeout(9000);
 await page.goto(url);
 await page.waitForFunction(()=>document.querySelector('[data-time=replay]')?.textContent.endsWith(' ms'));
 await verifyPlot(page,false);
 const root=await page.locator('a2ui-basic-column').elementHandle();
 const meter=page.locator('[data-time=text]');let last='未实测',rev=1,week=false;
 for(const [name,status,count] of [['stall',504,2],['recover',200,2],['wrong',422,1],['quota',502,1],['next',200,1]]){
   if(name==='wrong'||name==='next'){
     const [width,height]=name==='wrong'?[480,640]:[400,540];
     if(width===480)await page.setViewportSize({width,height});
     await page.getByRole('button',{name:width+'×'+height}).click();
     if(width===400)await page.setViewportSize({width,height});
     const box=await page.locator('main').boundingBox();
     assert.deepEqual([box.width,box.height],[width,height]);await verifyPlot(page,true);
     assert.equal(Number(await page.locator('.sales').getAttribute('data-revision')),rev);
   }
   stage=name;signals=[];
   await page.locator('.entry input').fill(['stall','recover'].includes(stage)?'只看最近 7 天':'看本月每日销售走势');
   const result=page.waitForResponse(r=>r.url()===url+'/api/query');
   await page.locator('.entry button').click();
   const res=await result;
   const data=await res.json();
   assert.equal(res.status(),status);assert.equal(signals.length,count);assert.equal(data.network.attempts.length,count);
   assert.doesNotMatch(JSON.stringify(data),/fixture|private marker|Bearer /);
   if(status===200){
     rev++;week=stage==='recover';
     await page.waitForFunction(n=>document.querySelector('.log>section h3')?.textContent.startsWith('#'+n+'　'),rev);
     assert.equal(data.network.attempts.find(w=>w.selected).lane,week?'backup':'primary');
     last=await meter.innerText();assert.ok(last.endsWith(' ms'));
     if(week){
       assert.ok(signals[0].aborted);
       late(answer('1'));
       await page.waitForTimeout(125);
       assert.ok((await page.locator('.log > section').first().textContent()).includes('采用备用连接'));
     }
   }else{
     await page.waitForFunction(()=>document.querySelector('.info')?.textContent.includes('保留原图'));
     assert.equal(await meter.innerText(),last);
     if(stage==='stall'){
       assert.ok(signals.every(s=>s.aborted));assert.ok(data.error.includes('正文'));
       assert.ok(data.network.elapsedMs>=4950&&data.network.elapsedMs<6200);
     }
   }
   await page.waitForFunction(()=>!document.querySelector('.chart[inert],.week:disabled,.entry :disabled,.mic:disabled,.realtime:disabled'));
   await verifyPlot(page,week);
   assert.equal(Number(await page.locator('.sales').getAttribute('data-revision')),rev);
   assert.equal(await page.locator('.log>section').count(),rev);
   assert.ok(await root.evaluate(el=>el===document.querySelector('a2ui-basic-column')));
   assert.ok(await page.evaluate(()=>{const m=document.querySelector('main');return m.scrollHeight<=m.clientHeight&&m.scrollWidth<=m.clientWidth}));
   const record={stage,status,count,ms:data.network.elapsedMs,rev,week,...page.viewportSize()};
   console.log(record);out.push(record);
 }
 assert.equal(foreign+faults,0);
 if(process.argv.includes('--record')){
   mkdirSync('checks',{recursive:true});writeFileSync('checks/fault-browser.json',JSON.stringify(out,null,2)+'\n');
 }
}finally{await browser?.close();server.close();server.closeAllConnections()}
