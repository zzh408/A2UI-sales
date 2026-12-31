// WebCodecs emits raw Opus packets. Wrap them in Ogg (RFC 3533 / RFC 7845).
// Each packet is one 20 ms mono frame. No third-party scripts or executable payloads.
const ascii=s=>new TextEncoder().encode(s);
function page(packet,flags,granule,serial,sequence){
  const segments=1+Math.floor(packet.length/255);
  if(segments>255)throw Error('Packet too large');
  const raw=new Uint8Array(27+segments+packet.length),v=new DataView(raw.buffer);
  raw.set(ascii('OggS'));raw[5]=flags;
  v.setUint32(6,granule,true);v.setUint32(14,serial,true);v.setUint32(18,sequence,true);
  raw[26]=segments;raw.fill(255,27,27+segments-1);
  raw[27+segments-1]=packet.length%255;
  raw.set(packet,27+segments);
  let crc=0;
  for(const b of raw){
    crc^=b<<24;
    for(let j=0;j<8;j++)crc=(crc<<1)^((crc&0x80000000)?0x04c11db7:0);
  }
  v.setUint32(22,crc>>>0,true);
  return raw;
}
export function createOpus(){
  if(typeof AudioEncoder==='undefined'||typeof AudioData==='undefined')return null;
  let samples=0,failed=false,preSkip=312,head,encoder;
  const packets=[];
  try{
    encoder=new AudioEncoder({
      error:()=>{failed=true},
      output:(chunk,meta)=>{
        const desc=meta?.decoderConfig?.description;
        if(desc){
          head=new Uint8Array(desc);
          if(head.length!==19||head[9]!==1){failed=true;return;}
          preSkip=new DataView(head.buffer,head.byteOffset).getUint16(10,true);
        }
        const bytes=new Uint8Array(chunk.byteLength);chunk.copyTo(bytes);packets.push(bytes);
      }
    });
    encoder.configure({codec:'opus',sampleRate:16000,numberOfChannels:1,bitrate:32000,
      opus:{format:'opus',frameDuration:20000}});
  }catch{if(encoder?.state==='configured')encoder.close();return null}
  function encode(block){
    if(failed)return;
    const data=new AudioData({format:'f32-planar',sampleRate:16000,numberOfFrames:block.length,
      numberOfChannels:1,timestamp:Math.round(samples*1e6/16000),data:block});
    try{encoder.encode(data);samples+=block.length;}catch{failed=true}finally{data.close()}
  }
  function close(){if(encoder.state!=='closed')encoder.close()}
  async function finish(){
    try{
      if(!samples||failed)return null;
      const frames=samples;
      encode(new Float32Array(320));
      await encoder.flush();
      const end=frames*3+preSkip,count=Math.ceil(end/960);
      if(failed||!head||packets.length<count)return null;
      const serial=crypto.getRandomValues(new Uint32Array(1))[0];
      const tags=new Uint8Array(20);tags.set(ascii('OpusTags'));tags[8]=4;tags.set(ascii('A2UI'),12);
      const pages=[page(head,2,0,serial,0),page(tags,0,0,serial,1)];
      for(let i=0;i<count;i++){
        const last=i===count-1;
        pages.push(page(packets[i],last?4:0,last?end:(i+1)*960,serial,i+2));
      }
      return new Blob(pages,{type:'audio/ogg'});
    }catch{return null}finally{close()}
  }
  return {encode,finish,close};
}
