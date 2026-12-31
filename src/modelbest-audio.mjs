const PCM_RATE=16000;
export function pcmUnits(inputRate,emit,part) {
  let total=0,outCount=0,hold=0,block=new Float32Array(PCM_RATE),i=0;
  const accept=input=>{
    for(const sample of input){
      // AudioContext runs at 16 kHz when available. The fallback downsamples across block boundaries.
      hold=sample;total++;
      while(outCount*inputRate < total*PCM_RATE){
        block[i++]=hold;outCount++;
        // 120 ms = 1920 samples. Multiples of three make Base64 fragments composable.
        if(part&&i%1920===0)part(block.slice(i-1920,i));
        if(i===PCM_RATE){emit(block,i);block=new Float32Array(PCM_RATE);i=0;}
      }
    }
  };
  accept.flush=()=>{
    const n=i;
    if(n){emit(block,n);block=new Float32Array(PCM_RATE);i=0;}
    return n;
  };
  return accept;
}
export function audioBase64(samples){
  const bytes=new Uint8Array(samples.length*4), v=new DataView(bytes.buffer);
  for(let i=0;i<samples.length;i++)v.setFloat32(i*4,samples[i],true);
  let str='';for(let i=0;i<bytes.length;i+=8192)str+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(str);
}
