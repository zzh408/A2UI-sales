// Node-only fixtures. No network to providers, no .env and no audio devices.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {checkedURL} from '../src/deep-transport.mjs';
import {canHedge,beginDeepRequest,timingPolicy,defaults} from '../src/deep-request.mjs';
import {classify,transcribe} from '../src/providers.mjs';
import {listen} from '../server.mjs';
import {wav16} from '../src/deep-audio.mjs';
const cfg={MODEL_PROVIDER:'custom',CUSTOM_TEXT_MODEL:'deepseek-flash',CUSTOM_TEXT_API_KEY:'text-fixture',
 CUSTOM_TEXT_BASE_URL:'https://api.deepseek.com',ASR_PROVIDER:'custom',CUSTOM_ASR_MODEL:'deepseek-asr',
 CUSTOM_ASR_API_KEY:'audio-fixture',CUSTOM_ASR_BASE_URL:'https://api.deepseek.com'};
const limits={deadlineMs:550,textDelayMs:38,voiceDelayMs:34,headersGraceMs:12,minRemainingMs:55};
const code=(content='1',model='deepseek-flash',finish_reason='stop')=>Response.json({model,
 choices:[{message:{content},finish_reason}],usage:{completion_tokens:1,completion_tokens_details:{reasoning_tokens:0}}});
const prompt='看本月每日销售走势';
const never=()=>new Promise(()=>{});
const job=(send,backup=()=>{throw Error('unexpected backup')},options={})=>
 beginDeepRequest({send,backup},{hedge:true,limits,...options});
const ask=(j,text=prompt)=>classify(cfg,text,j.send,{});
const http=status=>e=>e.status===status;
test('allow only exact DeepSeek origins and a checked read-only model for a backup',()=>{
  assert.ok(canHedge(cfg));
  for(const change of [{DEEPSEEK_HEDGE:'off'},{DEEPSEEK_THINKING:'enabled'},{DEEPSEEK_DECISION:'slot'},
    {CUSTOM_TEXT_INTENT_FORMAT:'full'},{MODEL_PROVIDER:'openai'},{CUSTOM_TEXT_MODEL:'deepseek-other'}])assert.ok(!canHedge({...cfg,...change}));
  for(const path of ['http://api.deepseek.com/chat/completions','https://api.deepseek.com.example.org/v1/tools/asr','https://api.deepseek.com/v1/files','https://user@api.deepseek.com/chat/completions','https://api.deepseek.com/chat/completions?x=1'])assert.throws(()=>checkedURL(path));
});
test('fast primary does not trigger another call even after the hedge timer',async()=>{
  let count=0;
  const j=job(()=>code(),()=>{count++;return code()});
  assert.equal((await ask(j)).intent.range,'month');
  await sleep(55);assert.equal(count,0);assert.equal(j.snapshot().hedged,false);
});
test('early mode changes only voice delay and never enables another provider',()=>{
  const early={...cfg,DEEPSEEK_HEDGE:'early'};
  assert.deepEqual(timingPolicy(early),{...defaults,voiceDelayMs:140});
  assert.equal(timingPolicy(cfg).voiceDelayMs,650);
  assert.equal(timingPolicy(cfg).deadlineMs,5000);
  for(const invalid of [{MODEL_PROVIDER:'openai'},{DEEPSEEK_HEDGE:'off'},{DEEPSEEK_HEDGE:'bad'},{DEEPSEEK_THINKING:'enabled'}]){
    assert.equal(canHedge({...early,...invalid}),false);
    assert.equal(timingPolicy({...early,...invalid}),defaults);
  }
});
test('voice service honors early or off without resending audio',async()=>{
  for(const policy of ['early','off']){
    let audio=0,backup=0;
    const transport={prepare(){},close(){},send(u,opt,w){
      if(u.endsWith('/tools/asr')){audio++;return Response.json({text:prompt})}
      if(policy==='early')return never();
      return new Response('',{status:503});
    },backup(){backup++;return code()}};
    const {server,url}=await listen({...cfg,DEEPSEEK_HEDGE:policy},0,fetch,undefined,{transport});
    try{
      const state=await fetch(url+'/api/init').then(r=>r.json());
      assert.equal(state.earlyVoice,policy==='early');
      assert.equal(state.hedge,policy==='early');
      const response=await fetch(url+'/api/voice',{method:'POST',body:wav16([new Float32Array(16000)]),
        headers:{origin:url,'x-sales-demo':'1','x-sales-revision':'2','content-type':'audio/wav'}});
      const data=await response.json();
      assert.equal(response.status,policy==='early'?200:502);
      assert.equal(backup,Number(policy==='early'));assert.equal(audio,1);
      if(policy==='early'){
        const [,a,b]=data.network.attempts;
        assert.equal(b.selected,true);assert.equal(b.lane,'backup');
        assert.ok(b.startMs-a.startMs>=130&&b.startMs-a.startMs<600);
        assert.equal(data.messages[0].updateDataModel.value.points.length,30);
      }
    }finally{server.close();server.closeAllConnections()}
  }
});
test('recent 200 headers get bounded grace while real content catches up',async()=>{
  let count=0;
  const j=job(async(u,o,w)=>{w.http=200;w.headersMs=20;await sleep(73);return code()},()=>{count++;return code()},
    {limits:{...limits,headersGraceMs:130}});
  assert.equal((await ask(j)).intent.range,'month');assert.equal(count,0);
});
test('grace after 200 headers cannot indefinitely suppress rescue',async()=>{
  const j=job((u,o,w)=>{w.http=200;w.headersMs=20;return never()},()=>code(),{limits:{...limits,headersGraceMs:90}});
  await ask(j);const last=j.snapshot().attempts.at(-1);
  assert.ok(last.selected&&last.lane==='backup'&&last.startMs>=105);
});
test('disabled retries retain the same strict model checks and timing inputs are bounded',async()=>{
  const j=job(()=>code('1','other'),undefined,{hedge:false});
  await assert.rejects(ask(j),http(502));assert.equal(j.snapshot().attempts.length,1);
  for(const deadlineMs of [NaN,0,Infinity,-1,1e9])assert.throws(()=>job(never,never,{limits:{deadlineMs}}));
});
test('HTTP 200 with no body is still pending, accepted backup cancels first, late wrong result ignored',async()=>{
  let first,signal,options;
  const j=job(async(url,opt,w)=>{
    options=[url,opt.body,opt.headers.authorization];
    signal=opt.signal;w.http=200;w.headersMs=1;
    return new Promise(resolve=>{first=resolve});
  },(url,opt)=>{
    assert.deepEqual([url,opt.body,opt.headers.authorization],options);
    return code();
  });
  const data=await ask(j);
  assert.equal(data.intent.range,'month');assert.equal(signal.aborted,true);
  first(code('7'));await sleep(12);
  assert.equal(j.snapshot().attempts.length,2);
  assert.equal(j.snapshot().attempts.filter(w=>w.selected).length,1);
  assert.equal(j.snapshot().attempts.at(-1).lane,'backup');
});
test('one ASR upload, then original transcription to two identical classifier requests after 500',async()=>{
  const calls=[];
  async function send(u,opt){
    if(u.endsWith('/tools/asr')){
      assert.equal(opt.headers.authorization,'Bearer audio-fixture');
      calls.push('asr');return Response.json({text:'只看最近 7 天'});
    }
    assert.equal(JSON.parse(opt.body).messages.at(-1).content,'只看最近 7 天');
    assert.equal(opt.headers.authorization,'Bearer text-fixture');
    calls.push('model');return calls.length===2?new Response('private error',{status:500}):code('7');
  }
  const j=job(send,send);
  const v=await transcribe(cfg,new Uint8Array(65),'audio/wav',j.send);
  assert.equal((await ask(j,v.text)).intent.range,'last7');
  assert.deepEqual(calls,['asr','model','model']);
  assert.deepEqual(j.snapshot().attempts.map(w=>w.stage),calls);
  assert.doesNotMatch(JSON.stringify(j.snapshot()),/fixture|只看|private/);
  await assert.rejects(ask(j),http(409));
});
test('ASR failure and all 4xx responses stop without duplication',async()=>{
  for(const status of [400,401,402,403,404,408,429]){
    let n=0;
    const j=job(()=>new Response('private',{status}),()=>{n++;return code()});
    await assert.rejects(ask(j),e=>e.status===502&&!e.message.includes('private'));
    assert.equal(n,0);
  }
  const j=job(()=>new Response('',{status:500}));
  await assert.rejects(transcribe(cfg,new Uint8Array(65),'audio/wav',j.send),http(502));
  assert.equal(j.snapshot().attempts.length,1);
});
test('known 429 headers with a delayed body prevent hedging',async()=>{
  let count=0;
  const j=job(async(u,opt,w)=>{w.http=429;await sleep(69);return new Response('',{status:429})},()=>{count++;return code()});
  await assert.rejects(ask(j),http(502));assert.equal(count,0);
});
test('reject partial output, mismatch, refusal, wrong range and extra choice without a new request',async()=>{
  for(const answer of [code('7'),code('0'),code('1','other'),code('1','deepseek-flash','length'),code('1 extra'),code('1\nfoo'),
    Response.json({model:'deepseek-flash',choices:[{},{}]}),new Response('')]){
    const j=job(()=>answer);await assert.rejects(ask(j));assert.equal(j.snapshot().attempts.length,1);
  }
});
test('one slow backup cannot prevent a late valid primary from finishing',async()=>{
  const j=job(async()=>{await sleep(85);return code()},never);
  assert.equal((await ask(j)).intent.range,'month');assert.equal(j.snapshot().attempts.at(-1).error,'cancelled');
});
test('shared clock limits both slow HTTP-200 bodies and ignores keepalive bytes',async()=>{
  const stall=(u,opt,w)=>{w.http=200;w.headersMs=1;return never()};
  const j=job(stall,stall,{limits:{...limits,deadlineMs:185}});
  await assert.rejects(ask(j),e=>e.status===504&&e.message.includes('正文'));
  const s=j.snapshot();assert.equal(s.attempts.length,2);assert.ok(s.elapsedMs<450);
  assert.ok(s.attempts.every(w=>w.error==='cancelled'));
});
test('remaining time after ASR is not reset for classification, no third try',async()=>{
  const j=job(async u=>{
    if(u.endsWith('/tools/asr')){await sleep(125);return Response.json({text:prompt})}
    return never();
  },never,{limits:{...limits,deadlineMs:190,minRemainingMs:90}});
  await transcribe(cfg,new Uint8Array(82),'audio/wav',j.send);
  await assert.rejects(ask(j),http(504));assert.equal(j.snapshot().attempts.length,2);
});
test('disconnect aborts primary before duplication and never commits a result',async()=>{
  const c=new AbortController(),j=job(never,never,{signal:c.signal});
  const call=ask(j);c.abort();await assert.rejects(call,http(499));
  assert.equal(j.snapshot().attempts.length,1);
});
test('loopback API accepts a valid backup once, only the model gets a duplicate',async t=>{
  const transport={prepare(){},close(){},send(u,o,w){
    if(u.endsWith('/tools/asr'))return Response.json({text:'只看最近七天'});
    w.http=200;w.headersMs=2;return never();
  },backup(){return code('7')}};
  const {server,url}=await listen(cfg,0,fetch,undefined,{transport,limits});
  t.after(()=>server.close());
  const body=wav16([new Float32Array(16000)]);
  const response=await fetch(url+'/api/voice',{method:'POST',body,headers:{origin:url,'x-sales-demo':'1','x-sales-revision':'2','content-type':'audio/wav'}});
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.messages.length,1);assert.equal(data.messages[0].updateDataModel.value.points.length,7);
  assert.equal(data.network.hedged,true);
  assert.deepEqual(data.network.attempts.map(w=>w.stage),['asr','model','model']);
  assert.doesNotMatch(JSON.stringify(data),/fixture|authorization/i);
});
