// One channel per user-initiated utterance. Request ids match acknowledgements, updates are pushed.
export async function link(update,failed){
  const ws=new WebSocket('ws://'+location.host+'/api/realtime','sales-demo-v1');
  let id=0,closing=false;
  const pending=new Map();
  const error=()=>Error('Realtime link closed.');
  ws.onclose=()=>{
    for(const {reject,timer} of pending.values()){clearTimeout(timer);reject(error())}
    pending.clear();
    if(!closing)failed(error());
  };
  ws.onmessage=({data})=>{
    try{
      const m=JSON.parse(data);
      if(Array.isArray(m.updates)){if(!closing)update(m);return;}
      const done=pending.get(m.id);
      if(!done||!m.result)throw error();
      clearTimeout(done.timer);pending.delete(m.id);done.resolve(m.result);
    }catch{ws.close();}
  };
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{ws.close();reject(error())},3000);
    ws.onopen=()=>{clearTimeout(timer);resolve()};ws.onerror=()=>{clearTimeout(timer);reject(error())};
  });
  return (op,more={})=>new Promise((resolve,reject)=>{
    if(ws.readyState!==1||closing||ws.bufferedAmount>180000){reject(error());return;}
    if(op==='close')closing=true;
    const seq=++id,timer=setTimeout(()=>ws.close(),op==='start'?20500:4500);
    pending.set(seq,{resolve,reject,timer});
    ws.send(JSON.stringify({id:seq,op,...more}));
  });
}
