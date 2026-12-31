// Two independent, bounded keep-alive pools, scoped to the official DeepSeek origin.
// Preparing a socket never sends headers, credentials, audio, or a billable request.
import {Agent,request} from 'node:https';
import {connect} from 'node:tls';

const host='api.deepseek.com';
const routes=['/v1/tools/asr','/chat/completions','/v1/chat/completions'];
const elapsed=at=>Math.round((performance.now()-at)*10)/10;
export function checkedURL(url){
  const u=new URL(url);
  if(u.origin!=='https://'+host||u.username||u.password||u.search||u.hash||!routes.includes(u.pathname))
    throw Error('Unexpected DeepSeek endpoint');
  return u;
}
function lane(){
  const agent=new Agent({keepAlive:true,maxSockets:2,maxFreeSockets:1,timeout:30000});
  const open=agent.createConnection.bind(agent);
  const prepared=new WeakSet();
  let spare=null,closed=false;
  const discard=s=>{if(s===spare)spare=null};
  agent.createConnection=(options,cb)=>{
    if(options.host===host&&spare&&!spare.destroyed){
      const s=spare;
      spare=null;s.setTimeout(0);s.ref();
      return s;
    }
    return open(options,cb);
  };
  const prepare=()=>{
    if(closed||spare&&!spare.destroyed||Object.values(agent.freeSockets).some(list=>list.some(s=>!s.destroyed)))return;
    const s=connect({host,servername:host,port:443,rejectUnauthorized:true,ALPNProtocols:['http/1.1']});
    spare=s;prepared.add(s);
    s.on('error',()=>discard(s));s.once('close',()=>discard(s));
    s.setTimeout(15000,()=>{if(s===spare)s.destroy()});
    s.unref();
  };
  async function send(url,options,wire={}){
    const target=checkedURL(url);
    if(closed||options.method!=='POST')throw Error('Invalid transport operation');
    const start=performance.now();
    const stamp=key=>{wire[key]=elapsed(start)};
    const input=new Request(target,options);
    const payload=Buffer.from(await input.arrayBuffer());
    const headers={...Object.fromEntries(input.headers),'content-length':payload.length};
    options.signal?.throwIfAborted();
    return new Promise((resolve,reject)=>{
      let finished=false,socket;
      const first=()=>stamp('firstMs');
      const finish=()=>{
        finished=true;socket?.off('data',first);stamp('endMs');
      };
      const fail=e=>{
        if(finished)return;
        finish();
        wire.error=options.signal?.aborted?'cancelled':
          ['ECONNRESET','ETIMEDOUT','ECONNREFUSED','EAI_AGAIN','EPIPE','ENOTFOUND'].includes(e?.code)?e.code:'network';
        reject(Error('DeepSeek transport failed'));
      };
      const req=request(target,{agent,method:'POST',headers,signal:options.signal},res=>{
        wire.http=res.statusCode;stamp('headersMs');
        const parts=[];let size=0;
        res.on('error',fail);
        res.on('aborted',()=>fail(Error('Incomplete response')));
        res.on('data',b=>{
          if(finished)return;
          size+=b.length;
          if(size>262144){fail(Error('Unexpected response size'));res.destroy();return;}
          if(wire.bodyMs==null&&b.some(n=>n!==32&&n!==9&&n!==13&&n!==10))stamp('bodyMs');
          parts.push(b);
        });
        res.on('end',()=>{
          if(finished)return;
          if(!res.complete){fail(Error('Incomplete response'));return;}
          const bytes=Buffer.concat(parts);
          wire.bytes=size;
          try{
            const response=new Response([204,205,304].includes(res.statusCode)?null:bytes,{status:res.statusCode});
            response.connectionKind=wire.connection;
            finish();resolve(response);
          }catch{fail(Error('Invalid response'))}
        });
      });
      req.on('error',fail);
      req.once('socket',s=>{
        socket=s;
        wire.connection=req.reusedSocket?'reused':prepared.has(s)?'prepared':'cold';
        s.prependOnceListener('data',first);
      });
      req.once('finish',()=>stamp('sentMs'));
      req.end(payload);
    });
  }
  return {send,prepare,close(){closed=true;spare?.destroy();agent.destroy()}};
}
export function createDeepTransport(){
  const primary=lane(),secondary=lane();
  return {
    prepare(backup=false){primary.prepare();if(backup)secondary.prepare()},
    send:primary.send,backup:secondary.send,
    close(){primary.close();secondary.close()}
  };
}
