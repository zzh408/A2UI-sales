import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {aggregate} from '../src/sales.mjs';
import {createModelbest,modelbestInit,toolRange} from '../src/modelbest.mjs';
import {pcmUnits,audioBase64} from '../src/modelbest-audio.mjs';
import WS from '../src/ws.cjs';
import {once} from 'node:events';

test('duplex suffix is byte exact at fragment boundaries, tail sends no previously transmitted samples',async()=>{
  const days=aggregate(readFileSync(new URL('../data/sales.csv',import.meta.url),'utf8'));
  for(const length of [1,1919,1920,1921,15360,15999,16000,17622,32000]){
    let prefix='',socket;const audio=[];
    const h=createModelbest({MODELBEST_API_KEY:'fixture',MINICPM_TOOL_PROFILE:'duplex'},days,()=>{
      socket=Object.assign(new EventTarget(),{readyState:1,close(){this.readyState=3},send(s,o){
        if(o?.fin===false){prefix+=s;return}
        const m=JSON.parse(prefix+s);prefix='';
        if(m.type==='session.init')queueMicrotask(()=>socket.dispatchEvent(new MessageEvent('message',{data:'{"type":"session.created"}'})));
        if(m.type==='input.append')audio.push(Buffer.from(m.input.audio_base64,'base64'));
      }});
      queueMicrotask(()=>socket.dispatchEvent(new Event('open')));return socket;
    });
    const {session,suffix}=await h({op:'start',revision:2,finalOnly:true});
    assert.equal(suffix,true);
    const ops=[],samples=Float32Array.from({length},(_,i)=>Math.sin((i+1)/31)*.4);
    const collect=pcmUnits(16000,(frame,count)=>{
      const offset=count-count%1920;
      ops.push({op:'suffix',session,count,offset,tail:count<16000,audio:audioBase64(frame.subarray(offset,count))});
    },part=>ops.push({op:'part',session,audio:audioBase64(part)}));
    collect(samples);const n=collect.flush();
    await assert.rejects(h({op:'suffix',session,count:1921,offset:1920,audio:'',tail:true}),e=>e.status===400);
    for(const op of ops)await h(op);
    if(!n)await h({op:'seal',session});
    assert.deepEqual(Buffer.concat(audio),Buffer.concat([Buffer.from(samples.buffer),Buffer.alloc((Math.ceil(length/16000)*16000-length)*4)]));
    await assert.rejects(h({op:'seal',session}),e=>e.status===400);
    await h({op:'close',session});
  }
});
test('a decision started before a spoken correction cannot overwrite the final choice',async()=>{
  const days=aggregate(readFileSync(new URL('../data/sales.csv',import.meta.url),'utf8'));
  let socket;
  const event=m=>socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(m)}));
  const h=createModelbest({MODELBEST_API_KEY:'fixture'},days,()=>{
    socket=Object.assign(new EventTarget(),{readyState:1,close(){this.readyState=3},send(s){
      if(JSON.parse(s).type==='session.init')queueMicrotask(()=>event({type:'session.created'}));
    }});
    queueMicrotask(()=>socket.dispatchEvent(new Event('open')));return socket;
  });
  const {session}=await h({op:'start',revision:2,finalOnly:true});
  const audio=audioBase64(new Float32Array(16000).fill(.1));
  const done=(id,name)=>event({type:'response.tool_call.done',tool_call_id:id,call:{name,arguments:{}}});
  const poll=async()=> (await h({op:'poll',session})).updates;
  await h({op:'unit',session,audio});
  event({type:'response.unit.started',unit_index:0,input_id:'unit_0'});
  done('old','month');
  event({type:'response.tool_call.begin',tool_call_id:'late'});
  assert.deepEqual(await poll(),[]);
  await h({op:'unit',session,audio,tail:true});
  event({type:'response.unit.started',unit_index:1,input_id:'unit_1'});
  done('late','month');
  event({type:'response.unit.committed',unit_index:1});
  assert.deepEqual(await poll(),[]);
  done('final','week');done('duplicate','month');
  const updates=await poll();
  assert.equal(updates.length,1);
  assert.equal(updates[0].range,'last7');
  assert.equal(updates[0].messages[0].updateDataModel.value.revision,2);
  await h({op:'close',session});
});

test('ModelBest 5.5 mock: FC init, audio, read-only range tool, monotonic revisions, close',async()=>{
  const days=aggregate(readFileSync(new URL('../data/sales.csv',import.meta.url),'utf8'));
  let socket, sent=[];
  const event=m=>socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(m)}));
  const h=createModelbest({MODELBEST_API_KEY:'test-only',MINICPM_TOOL_PROFILE:'endcue'},days,(url,key)=>{
    assert.equal(new URL(url).searchParams.get('model'),'MiniCPM-o-5.5');
    assert.equal(new URL(url).searchParams.get('mode'),'audio');
    assert.equal(key,'test-only');
    socket=Object.assign(new EventTarget(),{readyState:1,send(text){let m=JSON.parse(text);sent.push(m);if(m.type==='session.init')queueMicrotask(()=>event({type:'session.created'}))},close(){this.readyState=3;}});
    queueMicrotask(()=>socket.dispatchEvent(new Event('open')));
    return socket;
  });
  await assert.rejects(createModelbest({},days)({op:'start',revision:2}),e=>e.status===503);
  const {session}=await h({op:'start',revision:2});
  assert.deepEqual(sent[0],modelbestInit);
  assert.equal(sent[0].payload.fc_duplex,true);
  assert.equal(sent[0].payload.generate_audio,false);
  const blocks=[];const collect=pcmUnits(48000,b=>blocks.push(audioBase64(b)));
  collect(new Float32Array(47000));assert.equal(blocks.length,0);collect(new Float32Array(1000));assert.equal(blocks.length,1);
  collect(new Float32Array(500));collect.flush();assert.equal(blocks.length,2);
  await h({op:'unit',session,audio:blocks[0]});
  assert.equal(Buffer.from(sent[1].input.audio_base64,'base64').length,64000);
  assert.equal(sent[1].input.sample_rate,undefined);
  const call=(id,name)=>event({type:'response.tool_call.done',tool_call_id:id,call:{name,arguments:'{}'}});
  call('1','month');call('1','month');
  call('2','unknown');call('3','week');
  const {updates}=await h({op:'poll',session});
  assert.deepEqual(updates.map(x=>x.range),['month','last7']);
  assert.deepEqual(updates.map(x=>x.messages[0].updateDataModel.value.revision),[2,3]);
  assert.equal(updates[1].messages[0].updateDataModel.value.points.length,7);
  assert.equal(sent.filter(x=>x.type==='input.tool_result').length,3);
  const pending=h({op:'poll',session,wait:true});
  await assert.rejects(h({op:'poll',session,wait:true}),e=>e.status===409);
  event({type:'response.tool_call.delta',tool_call_id:'4',call:{name:'week',arguments:{}}});
  call('4','month');
  assert.deepEqual((await pending).updates.map(u=>u.range),['month']);
  await h({op:'unit',session,audio:blocks[1],tail:true});
  assert.deepEqual(sent.slice(-2).map(m=>m.type),['input.standalone_event','input.append']);
  assert.equal(sent.filter(m=>m.type==='input.standalone_event').length,1);
  assert.doesNotMatch(sent.at(-2).content,/month|week|last7|本月|七天|最近|销售/);
  const preview=h({op:'poll',session,wait:true});
  event({type:'response.unit.started',unit_index:1,input_id:'unit_1'});
  event({type:'response.unit.committed',unit_index:1});
  assert.equal((await preview).tailCommitted,true);
  const closing=h({op:'poll',session,wait:true});
  await h({op:'close',session});
  await assert.rejects(closing,e=>e.status===410);
  assert.equal(socket.readyState,3);
  await assert.rejects(h({op:'poll',session}),e=>e.status===410);
});
test('MiniCPM tool profiles reject extra arguments, invalid dates, mismatched tools and partial JSON',()=>{
  for(const bad of [null,[],false,'{','{"x":1}',{range:'month'}])assert.equal(toolRange({name:'week',arguments:bad}),null);
  for(const name of ['constructor','__proto__','trend','',{},[]])assert.equal(toolRange({name,arguments:{}}),null);
  for(const range of ['month','last7'])assert.equal(toolRange({name:'trend',arguments:{range}},'explicit'),range);
  for(const args of [{range:'last30'},{range:'month',extra:true},{}])assert.equal(toolRange({name:'trend',arguments:args},'explicit'),null);
});
test('tail is padded once, all real samples retained, exact second never adds an empty frame',()=>{
  for(const n of [1,511,8191,15999,16000,16001,32000]){
    const frames=[],collect=pcmUnits(16000,b=>frames.push(b));
    collect(new Float32Array(n).fill(.25));
    assert.equal(collect.flush(),n%16000);
    assert.equal(collect.flush(),0);
    assert.equal(frames.length,Math.ceil(n/16000));
    frames.forEach((b,j)=>assert.ok(b.every((v,i)=>v===(j*16000+i < n ? .25 : 0))));
  }
});
test('loopback wire: fragmented PCM has identical bytes, full and partial units, no interleaved tool messages',async t=>{
  const peer=new WS.Server({host:'127.0.0.1',port:0,perMessageDeflate:true});
  t.after(()=>{for(const c of peer.clients)c.terminate();peer.close()});
  await once(peer,'listening');
  const got=[];
  let socket;
  peer.on('connection',ws=>{
    socket=ws;
    ws.on('message',raw=>{
      const m=JSON.parse(raw.toString());
      if(m.type==='session.init')ws.send(JSON.stringify({type:'session.created'}));
      else got.push(m);
    });
  });
  const days=aggregate(readFileSync(new URL('../data/sales.csv',import.meta.url),'utf8'));
  const handle=createModelbest({MODELBEST_API_KEY:'mock',MINICPM_TOOL_PROFILE:'stream'},days,
    ()=>new WS('ws://127.0.0.1:'+peer.address().port));
  const {session,fragments}=await handle({op:'start',revision:2});
  assert.equal(fragments,true);
  const packets=[],record=(op,b)=>packets.push({session,op,audio:audioBase64(b)});
  const collect=pcmUnits(16000,b=>record('unit',b),b=>record('part',b));
  const samples=Float32Array.from({length:22113},(_,i)=>Math.sin(i/71)*0.1);
  collect(samples);collect.flush();
  assert.equal(packets.filter(m=>m.op==='part').length,11);
  await handle(packets.shift());
  const pending=handle({op:'poll',session,wait:true});
  socket.send(JSON.stringify({type:'response.tool_call.done',tool_call_id:'abc',call:{name:'month',arguments:{}}}));
  assert.equal((await pending).updates[0].range,'month');
  assert.equal(got.length,0);
  for(const p of packets)await handle(p);
  for(let i=0;i<100&&got.length<3;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(got.map(m=>m.type),['input.append','input.tool_result','input.append']);
  const raw=Buffer.concat([got[0],got[2]].map(m=>Buffer.from(m.input.audio_base64,'base64')));
  assert.deepEqual(raw,Buffer.concat([Buffer.from(samples.buffer),Buffer.alloc((32000-samples.length)*4)]));
  await handle({session,op:'close'});
});
