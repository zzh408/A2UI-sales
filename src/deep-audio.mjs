import {createOpus} from './opus.mjs';
// Preserve PCM for local playback and for browsers without a working Opus encoder.
export function wav16(blocks){
  const samples=blocks.reduce((a,b)=>a+b.length,0);
  if(!samples||samples>120*16000)throw Error('请录制 120 秒以内的语音');
  const bytes=new ArrayBuffer(44+samples*2),view=new DataView(bytes);
  const text=(i,s)=>{for(let n=0;n<s.length;n++)view.setUint8(i+n,s.charCodeAt(n))};
  const n32=(i,v)=>view.setUint32(i,v,true),n16=(i,v)=>view.setUint16(i,v,true);
  text(0,'RIFF');n32(4,bytes.byteLength-8);text(8,'WAVEfmt ');n32(16,16);
  n16(20,1);n16(22,1);n32(24,16000);n32(28,32000);n16(32,2);n16(34,16);
  text(36,'data');n32(40,bytes.byteLength-44);
  let i=44;
  for(const block of blocks)for(const v of block){
    view.setInt16(i,Math.max(-32768,Math.min(32767,Math.round(v*32768))),true);i+=2;
  }
  return new Blob([bytes],{type:'audio/wav'});
}
export async function captureWav(stream,onLimit,useOpus=false){
  const context=new AudioContext({sampleRate:16000});
  try{
    await context.resume();
    const source=context.createMediaStreamSource(stream);
    const node=context.createScriptProcessor(512,1,1);
    const sink=context.createGain();sink.gain.value=0;
    const blocks=[];
    const opus=useOpus?createOpus():null;
    let usable=!!opus;
    node.onaudioprocess=e=>{
      const block=e.inputBuffer.getChannelData(0).slice();
      blocks.push(block);
      if(usable)try{opus.encode(block)}catch{usable=false;opus.close()}
    };
    source.connect(node);node.connect(sink);sink.connect(context.destination);
    const timer=setTimeout(onLimit,119000);
    function release(keep=false){
      if(!keep)opus?.close();
      clearTimeout(timer);node.onaudioprocess=null;
      source.disconnect();node.disconnect();sink.disconnect();
      stream.getTracks().forEach(t=>t.stop());
      if(context.state!=='closed')void context.close().catch(()=>{});
    }
    return {stream,release,async finish(){
      release(true);
      const wav=wav16(blocks);
      return {wav,upload:usable?(await opus.finish()||wav):wav};
    }};
  }catch(e){void context.close().catch(()=>{});throw e}
}
