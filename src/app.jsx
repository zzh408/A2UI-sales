import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {A2uiSurface} from '@a2ui/react';
import {aggregate, series, surfaceId, question, initialMessages, updateMessages,templateId} from './sales.mjs';
import {createRenderer, visibleFrame, ready} from './view.jsx';
import {ModelbestButton} from './modelbest-button.jsx';
import {captureWav} from './deep-audio.mjs';
import embedded from '../data/sales.csv';

const offline = location.protocol==='file:';
const ms = n=>n==null?'未实测':n.toFixed(1)+' ms';
const current = {revision:0,range:'month',busy:true};
const history = [];
async function post(path,body,type,extra={}){
  let res;
  const guarded=current.deep && ['/api/query','/api/voice'].includes(path);
  try{res=await fetch(path,{method:'POST',headers:{'Content-Type':type,'X-Sales-Demo':'1',...extra},body,
    ...(guarded?{signal:AbortSignal.timeout(7500)}:{})})}
  catch (e){throw Error(e.name==='TimeoutError'?'本机请求超时，本次未计时':'无法连接本地服务')}
  const result=await res.json();
  if(!res.ok) throw Error(result.error||'请求失败');
  return result;
}
const titles={replay:'回放渲染',text:'真实文本',voice:'录音转写',duplex:'实时语音'};
const replayLabel='A2UI 消息回放，未调用模型';
// DOM event timestamps in Edge and Chrome share the performance.now() time origin.
function eventStart(event){
  const now=performance.now();
  return event.timeStamp>0 && event.timeStamp<=now ? event.timeStamp : now;
}

function Header({large,setLarge,month}) {
  return <header>
    <svg viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
      <rect width="36" height="36" rx="11" fill="#235ce4"/>
      <path d="M8 14l2.5-5h15l2.5 5v1a3.3 3.3 0 0 1-6.6 0 3.4 3.4 0 0 1-6.8 0A3.3 3.3 0 0 1 8 15zm2 6v6h16v-6M15 26v-5h6v5" stroke="white" strokeWidth="1.8" fill="none" strokeLinejoin="round" strokeLinecap="round"/>
    </svg>
    <div className="heading"><h1>超市销售走势</h1><small>{month} · 合成数据</small></div>
    <div className="sizes" role="group" aria-label="演示窗口尺寸">
      {['400×540','480×640'].map((name,i)=><button type="button" key={name} aria-pressed={large===!!i} onClick={()=>setLarge(!!i)}>{name}</button>)}
    </div>
  </header>;
}

function Timing({records,config}) {
  return <div className="timing" aria-label="最近一次成功用时">
    {Object.entries(titles).filter(([k])=>k!=='duplex'||config.modelbest).map(([k,label])=><div key={k}>
      <span>{label}</span><strong data-time={k}>{ms(records[k]?.total)}</strong>
    </div>)}
  </div>;
}

function Network({network}){
  if(!network)return null;
  const calls=network.attempts.filter(w=>w.stage==='model');
  const used=calls.find(w=>w.selected);
  if(!used)return null;
  return <p>DeepSeek · {calls.length} 次分类请求 · 采用{used.lane==='backup'?'备用':'首个'}连接<br/>
    该请求发出 {ms(used.sentMs)}　响应头 {ms(used.headersMs)}　有效正文 {ms(used.bodyMs)}<br/>
    各时间均相对此请求起点，已计入模型耗时。</p>;
}
function Messages({records,count}) {
  return <details onToggle={e=>{
    if(e.currentTarget.open) e.currentTarget.querySelector('summary').scrollIntoView({block:'start'});
    else document.querySelector('main').scrollTop=0;
  }}>
    <summary><span className="braces">{'{ }'}</span> A2UI 消息 <span className="count">{count}</span><span className="version">v1.0</span></summary>
    <div className="log">
      <p>最近成功耗时 · 毫秒</p>
      {['text','voice'].map(k=><p key={k}>{titles[k]}　{k==='voice'?'转写 '+ms(records[k]?.asr)+'　':''}模型 {ms(records[k]?.model)}　A2UI {ms(records[k]?.render)}</p>)}
      <p>模板 {templateId} · 按日汇总销售额</p>
      <p>传入 renderer 的原始消息 · 最新批次在前</p>
      {[...history].reverse().map(({kind,messages,record},i)=><section key={history.length-i}>
        <h3>#{history.length-i}　{titles[kind]||'本地筛选'}{record?' · '+ms(record.total):''}</h3>
        {kind==='duplex' && record && <p>MiniCPM · 建连 {ms(record.connect)}（单列）<br/>结束到工具结果 {ms(record.wait)}　A2UI {ms(record.render)}　释放控件及复核 {ms(record.ready)}<br/>尾段交给本机后端 {record.tailSamples?ms(record.tailAck):'无需补包'}（已计入总耗时）</p>}
        {record && kind!=='replay' && kind!=='duplex' && <p>{kind==='voice'?'转写 '+ms(record.asr)+'　':''}模型 {ms(record.model)}　A2UI {ms(record.render)}{record.slot && '　模板参数 '+record.slot}</p>}
        <Network network={record?.network}/>
        <pre>{JSON.stringify(messages,null,2)}</pre>
      </section>)}
    </div>
  </details>;
}

function Input({config,show,completeRealtime,notify,setLocked}){
  const [text,setText]=useState(question);
  const [state,setState]=useState('idle');
  const [clip,setClip]=useState('');
  const [playing,setPlaying]=useState(false);
  const [duplex,setDuplex]=useState(false);
  const audio=useRef(null), rec=useRef(null);
  const clicked=useRef(null);
  const idle=state==='idle', recording=state==='recording';
  const connected=config.model&&config.asr;
  useEffect(()=>()=>{if(clip) URL.revokeObjectURL(clip)},[clip]);
  const prepare=()=>{if(config.deepseek&&config.model)void post('/api/prepare','{}','application/json').catch(()=>{})};
  const release=()=>{if(rec.current?.release)rec.current.release();else rec.current?.stream.getTracks().forEach(t=>t.stop())};
  useEffect(()=>{window.addEventListener('pagehide',release);return ()=>window.removeEventListener('pagehide',release)},[]);
  const unlock=()=>{setState('idle');setLocked(false)};
  const finish=()=>{unlock();current.busy=false};
  const fail=err=>notify((err.message||'调用失败')+'，保留原图');
  async function query(kind,questionText,start,asr){
    setState('query');
    notify('正在请求模型…');
    const payload=JSON.stringify({text:questionText,revision:current.revision+1});
    const {messages,intent,model,timing,network}=await post('/api/query',payload,'application/json');
    await show(kind,messages,intent.range,start,{model,asr,network,slot:timing?.format==='slot'?(intent.range==='month'?1:7):null},unlock);
    notify('');
  }
  async function submit(e){
    const start=clicked.current??eventStart(e);
    clicked.current=null;
    e.preventDefault();
    if(!idle||current.busy)return;
    if(!config.model) return notify('模型未配置，未实测 · 保留原图');
    current.busy=true;
    setLocked(true);
    try{await query('text',text,start)}catch(err){fail(err)}finally{finish()}
  }
  async function record(){
    if(!idle||current.busy) return;
    current.busy=true;
    setLocked(true);
    setState('permission');
    notify('请允许本机浏览器使用麦克风');
    let stream;
    try{
      audio.current?.pause();
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(connected&&config.deepAudio){
        prepare();
        rec.current=await captureWav(stream,()=>{
          release();rec.current=null;finish();notify('录音已到时限，未提交，请重新录制');
        },config.useOpus);
        setState('recording');
        notify('录音中 · 点击「说完了」后转写并请求模型');
        return;
      }
      const type=['audio/webm;codecs=opus','audio/webm','audio/mp4','audio/ogg;codecs=opus']
        .find(t=>MediaRecorder.isTypeSupported(t));
      if(!type) throw Error();
      const recorder=new MediaRecorder(stream,{mimeType:type});
      const chunks=[];
      rec.current={recorder,stream,chunks};
      recorder.ondataavailable=e=>{if(e.data.size) chunks.push(e.data)};
      recorder.onerror=()=>{release();finish();notify('录音失败，请检查麦克风')};
      recorder.onstop=()=>{release();finish();notify('录音意外中断，未提交')};
      recorder.start();
      setState('recording');
      notify(connected?'录音中 · 点击「说完了」后转写并请求模型':'录音中 · 未配齐接口，仅供本机试听');
    }catch{
      stream?.getTracks().forEach(t=>t.stop());
      finish();
      notify('麦克风不可用，请检查设备和浏览器权限');
    }
  }
  async function stop(e){
    const start=eventStart(e);
    if(!recording)return;
    const {recorder,chunks}=rec.current;
    current.busy=true;
    setState('asr');
    try{
      if(rec.current.finish){
        const {wav,upload}=await rec.current.finish();
        setClip(URL.createObjectURL(wav));
        notify('正在转写中文并判断日期范围…');
        if(config.deepseek){
          const {text:spoken,asr,messages,intent,model,timing,network}=await post('/api/voice',upload,upload.type,
            {'X-Sales-Revision':String(current.revision+1)});
          setText(spoken);
          await show('voice',messages,intent.range,start,{model,asr,network,slot:timing?.format==='slot'?(intent.range==='month'?1:7):null},unlock);
          notify('');
        }else{
          const {text:spoken,asr}=await post('/api/transcribe',wav,wav.type);
          setText(spoken);await query('voice',spoken,start,asr);
        }
        return;
      }
      await new Promise((resolve,reject)=>{
        recorder.onstop=resolve;
        recorder.onerror=()=>reject(Error('录音失败'));
        recorder.stop();
      });
      release();
      const mime=recorder.mimeType.split(';')[0];
      const blob=new Blob(chunks,{type:mime});
      if(!blob.size)throw Error('录音为空');
      setClip(URL.createObjectURL(blob));
      if(!connected)return notify('已录音，仅本机试听 · 转写和模型未实测');
      notify('正在转写中文…');
      const {text:spoken,asr}=await post('/api/transcribe',blob,mime);
      setText(spoken);
      await query('voice',spoken,start,asr);
    }catch(err){fail(err)}finally{release();rec.current=null;finish()}
  }
  function listen(){
    if(playing) audio.current.pause();
    else audio.current.play().catch(()=>notify('录音无法播放，请重试'));
  }
  return <div className="inputs">
    <form className="entry" onSubmit={submit}>
      <input aria-label="销售问题" maxLength="300" value={text} disabled={!idle||duplex} onFocus={prepare} onChange={e=>setText(e.target.value)} />
      <button type="submit" onClick={e=>{clicked.current=eventStart(e)}} disabled={!idle||duplex||!text.trim()}>提交</button>
    </form>
    <div className="voiceRow">
      <button type="button" title={connected?'录音后转写并提交':'仅本地录音与试听，未配置可用转写'} className={recording?'mic active':'mic'} onClick={recording?stop:record} disabled={duplex||(!idle&&!recording)}>
        <svg width="16" height="16" viewBox="0 0 20 20" strokeWidth="1.7" strokeLinecap="round" stroke="currentColor" fill="none" aria-hidden="true">
          {recording?<rect x="5" y="5" width="10" height="10" fill="currentColor" rx="2"/>:<><rect x="7" y="2" width="6" height="10" rx="3"/><path d="M4 9a6 6 0 0 0 12 0m-6 6v3m-3 0h6"/></>}
        </svg>{recording?'说完了':'开始录音'}
      </button>
      {clip&&<><audio ref={audio} src={clip} onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)}/><button type="button" className="play" disabled={!idle||duplex} onClick={listen}>{playing?'暂停':'试听'}</button></>}
      {idle&&<ModelbestButton {...{config,current,show,completeRealtime,notify,setLocked,setDuplex,post}} disabled={playing}/>}
      {!clip && <small>{config.model?(config.deepseek?'DeepSeek':'文本已配置'):'文本未配置'} · {config.modelbest?'MiniCPM':config.asr?'转写已配置':'转写未实测'}</small>}
    </div>
  </div>;
}

function App(){
  const [large,setLarge]=useState(()=>innerWidth>=480&&innerHeight>=640);
  const [month,setMonth]=useState('');
  const [surface,setSurface]=useState(null);
  const [label,setLabel]=useState(replayLabel);
  const [error,setError]=useState('');
  const [records,setRecords]=useState({});
  const [count,setCount]=useState(0);
  const [config,setConfig]=useState({});
  const [locked,setLocked]=useState(false);
  const fail=err=>setError(err.message||'渲染失败');
  const [processor]=useState(()=>createRenderer(()=>current.toggle(),()=>{current.rejected=true;}));

  async function show(kind,messages,range,started,phases={},unlock) {
    document.querySelector('main').scrollTop=0;
    const expected=series(current.days,range,current.revision+1);
    if (JSON.stringify(messages.at(-1)?.updateDataModel?.value)!==JSON.stringify(expected))
      throw Error('数据或范围与源文件不符，未计时');
    const batch={kind,messages:structuredClone(messages)};
    current.rejected=false;
    const t0=performance.now();
    const errors=processor.processMessagesWithErrors(messages);
    history.push(batch);
    setCount(n=>n+messages.length);
    if(errors.length || current.rejected) throw Error('A2UI 消息校验失败');
    const model=processor.getSurface(surfaceId);
    if(!model || (current.surface && current.surface!==model)) throw Error('Surface 异常');
    current.surface=model;
    current.revision=expected.revision;
    current.range=range;
    setSurface(model);
    unlock?.();
    await visibleFrame(expected,kind==='duplex');
    if (current.rejected) throw Error('A2UI 绑定错误');
    if(kind==='duplex')return {expected,batch,render:performance.now()-t0,verified:document.querySelector('.sales'),view:document.querySelector('.plot'),width:innerWidth,height:innerHeight};
    current.busy=false;
    const end=performance.now();
    if (titles[kind]){
      batch.record={...phases,total:end-(started??t0),render:end-t0};
      setRecords(old=>({...old,[kind]:batch.record}));
      setLabel(kind==='replay'?replayLabel:titles[kind]+' · 模型已返回');
    } else setLabel(offline?replayLabel:'本地筛选 · 未调用模型');
  }
  async function completeRealtime(s){
    const {expected,batch,render}=s.last;
    const used=s.last;
    const valid=()=>current.revision===expected.revision&&processor.getSurface(surfaceId)===current.surface&&
      used.verified===document.querySelector('.sales')&&used.view===document.querySelector('.plot')&&
      innerWidth===used.width&&innerHeight===used.height&&ready(expected,false)&&
      document.querySelector('.realtime[data-status="idle"]:enabled')?.checkVisibility();
    if(!valid())await visibleFrame(expected);
    if(!ready(expected,false)||!document.querySelector('.realtime[data-status="idle"]:enabled')?.checkVisibility())
      throw Error('控件未恢复，未计时');
    if(current.rejected || current.revision!==expected.revision)throw Error('实时图表复核失败');
    const end=performance.now();
    batch.record={connect:s.connect,wait:s.received-s.stopped,render,tailSamples:s.tailSamples,tailAck:s.tailAck,
      ready:end-Math.max(s.stopped,s.painted),total:end-s.stopped};
    setRecords(old=>({...old,duplex:batch.record}));
    setLabel('MiniCPM · 结束实时语音至图表可用');
  }
  current.toggle=async()=>{
    if(current.busy) return;
    current.busy=true;
    setError('');
    try{
      const range=current.range==='month'?'last7':'month';
      await show('filter',updateMessages(current.days,range,current.revision+1),range);
    }catch(e){fail(e)}finally{current.busy=false}
  };

  useEffect(()=>{
    (async()=>{
      let csv=embedded;
      if(!offline){
        const res=await fetch('/api/init');
        if(!res.ok) throw Error('未连接本地服务');
        const init=await res.json();
        current.deep=init.deepseek;
        current.warmVoice=init.modelbest&&init.warmVoice;
        csv=init.csv;
        setConfig({model:init.model,asr:init.asr,modelbest:init.modelbest,deepseek:init.deepseek,deepAudio:init.deepAudio,useOpus:init.useOpus});
      }
      current.days=aggregate(csv);
      const [y,m]=current.days[0].date.split('-');
      setMonth(y+' 年 '+Number(m)+' 月');
      await show('replay',initialMessages(current.days),'month');
      current.busy=false;
      if(current.deep)void post('/api/prepare','{}','application/json').catch(()=>{});
      if(current.warmVoice)void post('/api/modelbest',JSON.stringify({op:'warm'}),'application/json').catch(()=>{});
    })().catch(fail);
  },[]);
  return <main className={'window '+(large?'large ':'')+(offline?'offline':'local')}>
    <div className="inside">
      <Header {...{large,setLarge,month}}/>
      <div className="card chart" data-surface={surfaceId} inert={locked}>
        {surface?<A2uiSurface surface={surface}/>:<p>正在加载销售数据…</p>}
      </div>
      {offline?<div className="quote">“{question}”</div>:<Input config={config} show={show} completeRealtime={completeRealtime} notify={setError} setLocked={setLocked}/>}
      <div className="info" role="status">{error||label}</div>
      <div className="card lower"><Timing records={records} config={config}/><Messages records={records} count={count}/></div>
    </div>
  </main>;
}
createRoot(document.getElementById('app')).render(<App/>);
