import {flushSync} from 'react-dom';
import {link} from './link.mjs';
import React,{useRef,useState,useEffect} from 'react';
import {pcmUnits,audioBase64} from './modelbest-audio.mjs';

const label='\u5b9e\u65f6\u8bed\u97f3';
const zero=new Float32Array(16000);
const stamp=e=>e.timeStamp>0&&e.timeStamp<=performance.now()?e.timeStamp:performance.now();
export function ModelbestButton({config,current,show,completeRealtime,notify,setLocked,setDuplex,post,disabled}){
  const [status,setStatus]=useState('idle');
  const state=useRef(null);
  const request=(op,more={})=>post('/api/modelbest',JSON.stringify({op,...more}),'application/json');
  const disposeAudio=s=>{
    s.stream?.getTracks().forEach(t=>t.stop());
    s.processor?.disconnect();s.source?.disconnect();s.mute?.disconnect();
    if(s.context?.state!=='closed')s.context?.close().catch(()=>{});
  };
  async function finish(s,error){
    if(s.finished)return;
    s.finished=true;clearTimeout(s.limit);clearTimeout(s.deadline);clearInterval(s.silence);
    disposeAudio(s);
    if(s.id)s.ask('close',{session:s.id}).catch(()=>{});
    if(state.current!==s)return;
    const release=()=>{setLocked(false);setDuplex(false);setStatus('idle')};
    if(s.last&&!error)flushSync(release);else release();
    try{
      if(error)notify(error.message);
      else if(!s.last)notify('MiniCPM 未返回有效范围，本次未计时');
      else {await completeRealtime(s);notify('');}
    }catch(e){notify(e.message)}
    finally{state.current=null;current.busy=false;}
  }
  useEffect(()=>{
    const stop=()=>{if(state.current)void finish(state.current,Error('Session closed.'));};
    window.addEventListener('pagehide',stop);
    return ()=>window.removeEventListener('pagehide',stop);
  },[]);
  function push(s,samples,partial=false,count=samples.length){
    if(s.finished)return;
    if(++s.pending>3){void finish(s,Error('Realtime audio is backlogged.'));return;}
    const tail=!partial && s.stopped && samples!==zero;
    s.sending=s.sending.then(async()=>{
        if(s.finished)return;
        if(s.suffix && !partial && samples!==zero){
          const offset=count-count%1920;
          await s.ask('suffix',{session:s.id,offset,count,audio:audioBase64(samples.subarray(offset,count)),tail:!!tail});
        }else await s.ask(partial?'part':'unit',{session:s.id,audio:audioBase64(samples),tail:!!tail});
        if(tail)s.tailAck=performance.now()-s.stopped;
      })
      .finally(()=>{s.pending--;}).catch(e=>{void finish(s,e);});
  }
  async function receive(s,data){
      for(const update of data.updates){
        if(s.finished)break;
        s.received=performance.now();
        s.rendering=show('duplex',update.messages,update.range,s.started);
        s.last=await s.rendering;
        s.rendering=null;
        s.count++;s.painted=performance.now();
        if(!s.stopped)notify('MiniCPM · 已预览，结束后确认');
      }
      // A preview alone is provisional until the tail Unit is processed.
      if(s.stopped && s.last && data.updates.length){
        await s.sending;
        await finish(s);
      }
  }
  function prepare(){
    if(config.modelbest&&!current.busy&&status==='idle')void request('warm').catch(()=>{});
  }
  async function start(){
    if(state.current||current.busy)return;
    const s={count:0,pending:0,sending:Promise.resolve(),started:performance.now()};
    state.current=s;current.busy=true;setLocked(true);setDuplex(true);setStatus('starting');
    try{
      if(!config.modelbest)throw Error('请先在本机 .env 配置 MiniCPM');
      // No microphone access until the user clicks. Warm-up sends session.init only.
      s.context=new AudioContext();
      await s.context.resume();
      s.stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
      notify('正在连接 MiniCPM…');
      const connectStart=performance.now();
      s.ask=await link(data=>receive(s,data).catch(e=>finish(s,e)),e=>void finish(s,e));
      const result=await s.ask('start',{revision:current.revision+1,finalOnly:true});
      s.connect=performance.now()-connectStart;
      s.id=result.session;
      s.suffix=result.suffix;
      if(result.finalOnly!==true)throw Error('请重启新版服务以核对语音尾段');
      if(s.finished){void s.ask('close',{session:s.id}).catch(()=>{});return;}
      s.source=s.context.createMediaStreamSource(s.stream);
      // Capture microphone only; mute local monitoring and never capture camera.
      s.processor=s.context.createScriptProcessor(512,1,1);
      s.mute=s.context.createGain();s.mute.gain.value=0;
      const collect=pcmUnits(s.context.sampleRate,(frame,n)=>push(s,frame,false,n),
        result.fragments?part=>push(s,part,true):null);
      s.flushAudio=collect.flush;
      s.processor.onaudioprocess=evt=>collect(evt.inputBuffer.getChannelData(0));
      s.source.connect(s.processor);s.processor.connect(s.mute);s.mute.connect(s.context.destination);
      s.limit=setTimeout(()=>stop({timeStamp:0}),35000);
      setStatus('listening');notify('MiniCPM 正在听 · 说完请点「结束实时」');
    }catch(e){void finish(s,e);}
  }
  function stop(e){
    const s=state.current;
    if(!s||s.stopped||!s.id||s.finished)return;
    s.stopped=stamp(e);clearTimeout(s.limit);
    // Seal the partial Unit before tearing down Web Audio. Stop any queued capture callbacks.
    s.processor.onaudioprocess=null;
    s.tailSamples=s.flushAudio();
    if(!s.tailSamples){
      s.sending=s.sending.then(()=>s.ask('seal',{session:s.id})).catch(e=>{void finish(s,e)});
    }
    disposeAudio(s);setStatus('finishing');
    // Maintain real-time cadence; don't burst additional silent frames at the server.
    s.silence=setInterval(()=>push(s,zero),1000);
    s.deadline=setTimeout(async()=>{
      if(!s.last&&!s.rendering)await finish(s,Error('MiniCPM 未返回有效范围，本次未计时'));
    },5500);
    notify('正在等待 MiniCPM 返回销售范围…');
  }
  return <button type="button" className="play realtime" onPointerEnter={prepare} onFocus={prepare} data-status={status} disabled={disabled||status==='starting'||status==='finishing'} onClick={status==='listening'?stop:start}>{status==='listening'?'结束实时':status==='starting'?'连接中':status==='finishing'?'确认中':label}</button>;
}
