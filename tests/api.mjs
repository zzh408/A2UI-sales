import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {parseEnv} from 'node:util';
import {chromium} from 'playwright';
import {listen} from '../server.mjs';
import {classify,capabilities,transcribe,validateIntent} from '../src/providers.mjs';
import {channel,verifyPlot} from './browser.mjs';

// Every upstream call in this file terminates in an in-process function.
// No .env, live credentials, paid traffic or test-double timings in reports.
import {demoFile} from '../layout.mjs';
const blank=parseEnv(readFileSync(demoFile('.env.example'),'utf8'));
const marker=randomUUID();
const cfg={...blank,MODEL_PROVIDER:'openai',ASR_PROVIDER:'openai',OPENAI_API_KEY:marker};
const first='看本月每日销售走势',second='只看最近 7 天';
const output=range=>JSON.stringify({component:'SalesLineChart',range});
const headers=url=>({'content-type':'application/json',origin:url,'x-sales-demo':'1'});
const success=data=>Response.json(data);
const send=(url,body,extra={})=>fetch(url+'/api/query',{method:'POST',headers:{...headers(url),...extra},body:JSON.stringify(body)});
const asOpenAI=raw=>success({output:[{type:'reasoning'},{type:'message',content:[{type:'output_text',text:raw}]}]});

test('missing configuration refuses text/audio, no network, files and cross-site calls blocked',async t=>{
  assert.deepEqual(capabilities(blank),{model:false,asr:false});
  assert.ok(Object.entries(blank).every(([k,v])=>!k.endsWith('_API_KEY')||!v));
  let calls=0;
  const {url,server}=await listen(blank,0,async()=>{calls++;throw Error()});
  t.after(()=>server.close());
  const valid={text:first,revision:2};
  assert.equal((await send(url,valid)).status,503);
  assert.equal((await fetch(url+'/api/transcribe',{method:'POST',headers:{...headers(url),'content-type':'audio/webm'},body:'abc'})).status,503);
  for(const path of ['/.env','/.env.example','/server.mjs','/src/providers.mjs','/data/sales.csv'])
    assert.equal((await fetch(url+path)).status,404);
  assert.equal((await send(url,valid,{origin:'https://example.com'})).status,403);
  assert.equal((await send(url,valid,{'x-sales-demo':''})).status,403);
  assert.equal((await send(url,{text:'',revision:1})).status,400);
  assert.equal(calls,0);
});
test('invalid intent, injected code and wrong range rejected before rendering',()=>{
  for(const [raw,q] of [[output('last7'),first],[output('month'),second],[output('unknown'),second],
    ['<script>throw 0</script>',first],['{}',first],[JSON.stringify({...JSON.parse(output('month')),html:'<b>x</b>'}),first]]){
    assert.throws(()=>validateIntent(raw,q));
  }
});
test('upstream failure is sanitized, no retry or substitute response',async t=>{
  let calls=0;
  const {url,server}=await listen(cfg,0,async()=>{calls++;return new Response(marker,{status:401})});
  t.after(()=>server.close());
  for(const path of ['/','/api/init']){
    const body=await (await fetch(url+path)).text();
    assert.ok(!body.includes(marker));
  }
  const response=await send(url,{text:first,revision:2});
  assert.equal(response.status,502);
  assert.deepEqual(await response.json(),{error:'模型请求失败（HTTP 401）'});
  assert.equal(calls,1);
});
test('independent routes, request formats and credential boundaries with transport doubles',async()=>{
  const custom={...cfg,MODEL_PROVIDER:'gemini',GEMINI_API_KEY:randomUUID(),GEMINI_MODEL:'test',
    ASR_PROVIDER:'custom',CUSTOM_ASR_API_KEY:randomUUID(),CUSTOM_ASR_MODEL:'test',
    CUSTOM_ASR_BASE_URL:'https://asr.example/v1'};
  assert.deepEqual(capabilities(custom),{model:true,asr:true});
  const {intent}=await classify(custom,second,async(url,opt)=>{
    assert.equal(opt.headers['x-goog-api-key'],custom.GEMINI_API_KEY);
    assert.equal(JSON.parse(opt.body).contents[0].parts[0].text,second);
    return success({candidates:[{content:{parts:[{text:output('last7')}]}}]});
  });
  assert.equal(intent.range,'last7');
  const {text}=await transcribe(custom,Buffer.from('demo'),'audio/webm',async(url,opt)=>{
    assert.equal(url,'https://asr.example/v1/audio/transcriptions');
    assert.equal(opt.headers.authorization,'Bearer '+custom.CUSTOM_ASR_API_KEY);
    assert.equal(opt.body.get('language'),'zh');
    return success({text:first});
  });
  assert.equal(text,first);
  const compat={...cfg,MODEL_PROVIDER:'custom',CUSTOM_TEXT_BASE_URL:'https://test.example/v1',
    CUSTOM_TEXT_MODEL:'test',CUSTOM_TEXT_API_KEY:randomUUID()};
  const parsed=await classify(compat,first,async(url,opt)=>{
    assert.equal(url,'https://test.example/v1/chat/completions');
    assert.equal(opt.headers.authorization,'Bearer '+compat.CUSTOM_TEXT_API_KEY);
    return success({choices:[{message:{content:output('month')}}]});
  });
  assert.equal(parsed.intent.range,'month');
});
test('isolated Edge integration with scripted upstream and simulated mic, NO real inference',async t=>{
  const calls=[];
  const upstream=async(url,opt)=>{
    assert.equal(opt.headers.authorization,'Bearer '+marker);
    assert.equal(opt.redirect,'error');
    if(url==='https://api.openai.com/v1/audio/transcriptions'){
      calls.push('ASR');
      assert.ok(opt.body.get('file').size>50);
      assert.equal(opt.body.get('file').type,'audio/webm');
      assert.equal(opt.body.get('model'),blank.OPENAI_ASR_MODEL);
      return success({text:first});
    }
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body=JSON.parse(opt.body);
    assert.equal(body.text.format.type,'json_schema');
    assert.equal(body.text.format.strict,true);
    assert.equal(body.model,blank.OPENAI_MODEL);
    calls.push(body.input);
    if(body.input==='返回错误') return new Response(marker,{status:429});
    return asOpenAI(output(body.input===second?'last7':'month'));
  };
  const {url,server}=await listen(cfg,0,upstream);
  t.after(()=>server.close());
  const browser=await chromium.launch({channel,args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:400,height:540}});
  p.setDefaultTimeout(7000);
  await p.goto(url);
  await p.waitForFunction(()=>document.querySelector('[data-time="replay"]')?.innerText.endsWith(' ms'));
  const original=await p.locator('a2ui-basic-column').elementHandle();
  for(const [q,week,rev] of [[first,false,2],[second,true,3]]){
    await p.locator('input').fill(q);
    await p.getByRole('button',{name:'提交'}).click();
    await p.waitForFunction(r=>Number(document.querySelector('.sales').dataset.revision)===r &&
      document.querySelector('.info').textContent.includes('真实文本'),rev);
    await verifyPlot(p,week);
  }
  const previous=await p.locator('[data-time=text]').innerText();
  await p.locator('input').fill('返回错误');
  await p.getByRole('button',{name:'提交'}).click();
  await p.getByText(/HTTP 429/).waitFor();
  assert.equal(await p.locator('[data-time=text]').innerText(),previous);
  assert.equal(await p.locator('.sales').getAttribute('data-revision'),'3');
  await verifyPlot(p,true);
  await p.getByRole('button',{name:'开始录音'}).click();
  await p.getByRole('button',{name:'说完了'}).waitFor();
  await p.waitForTimeout(680);
  assert.deepEqual(calls,[first,second,'返回错误']);
  await p.getByRole('button',{name:'说完了'}).click();
  await p.waitForFunction(()=>document.querySelector('[data-time="voice"]').innerText.endsWith(' ms'));
  assert.equal(await p.locator('.mic:disabled,.entry :disabled,.chart[inert]').count(),0);
  assert.equal(await p.locator('input').inputValue(),first);
  await verifyPlot(p,false);
  assert.ok(await original.evaluate(el=>el===document.querySelector('a2ui-basic-column')));
  assert.deepEqual(calls,[first,second,'返回错误','ASR',first]);
  await p.locator('summary').click();
  assert.match(await p.locator('.log > section p').first().innerText(),/转写 [\d.]+ ms.*模型 [\d.]+ ms.*A2UI [\d.]+ ms/);
  assert.ok(!(await p.locator('body').innerText()).includes(marker));
});
