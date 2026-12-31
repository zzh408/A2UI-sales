import {createServer} from 'node:http';
import {existsSync,readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {aggregate,updateMessages,prepareWindows} from './src/sales.mjs';
import {capabilities,classify,transcribe,PublicError,directDeepSeek,deepASR} from './src/providers.mjs';
import {createDeepTransport} from './src/deep-transport.mjs';
import {beginDeepRequest,canHedge,timingPolicy} from './src/deep-request.mjs';
import {bridge} from './src/bridge.mjs';

import {createModelbest} from './src/modelbest.mjs';

import {demoFile,configFile,port as defaultPort} from './layout.mjs';
const file=path=>new URL(path,import.meta.url);
const source=readFileSync(file('data/sales.csv'),'utf8');
const days=aggregate(source);
prepareWindows(days);
export function readSettings(){
  const path=configFile();
  return existsSync(path)?parseEnv(readFileSync(path,'utf8')):{};
}

async function buffer(req,max){
  const chunks=[];
  let size=0;
  for await(const piece of req){
    size+=piece.length;
    if(size>max) throw new PublicError('输入过大',413);
    chunks.push(piece);
  }
  return Buffer.concat(chunks);
}
export async function listen(settings=readSettings(),port=defaultPort,fetcher=fetch,modelbestConnect,overrides={}){
  const realtime=createModelbest(settings,days,modelbestConnect,{warm:true,gate:false,deflate:true});
  const deep=directDeepSeek(settings)&&capabilities(settings).model;
  const deepAudio=deepASR(settings)&&capabilities(settings).asr;
  const transport=deep&&fetcher===fetch?(overrides.transport??createDeepTransport()):null;
  const hedge=!!transport&&canHedge(settings);
  const limits=overrides.limits??timingPolicy(settings);
  const html=readFileSync(demoFile('Sales-A2UI.html'));
  const server=createServer(async(req,res)=>{
    let job;
    const upstream=(url,opt)=>{
      if(!transport||!(req.url==='/api/query'||req.url==='/api/voice'||(req.url==='/api/transcribe'&&deepAudio)))return fetcher(url,opt);
      if(!job){
        if(res.destroyed)throw new PublicError('请求已取消',499);
        job=beginDeepRequest(transport,{hedge,limits});
        res.once('close',()=>{if(!res.writableFinished)job.stop()});
      }
      return job.send(url,opt);
    };
    const hosts=['localhost:'+server.address().port,'127.0.0.1:'+server.address().port];
    const meta={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'};
    const send=(data,status=200)=>{
      if(res.destroyed||res.writableEnded)return;
      if(job)data.network=job.snapshot();
      res.writeHead(status,{...meta,'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    };
    try{
      if(!hosts.includes(req.headers.host)) throw new PublicError('仅限本机',403);
      if(req.method==='GET' && req.url==='/'){
        res.writeHead(200,{...meta,'Content-Type':'text/html; charset=utf-8'});res.end(html);return;
      }
      if(req.method==='GET' && req.url==='/api/init'){
        send({csv:source,...capabilities(settings),deepseek:deep,deepAudio,hedge,
          warmVoice:(settings.MINICPM_PREWARM||'page')==='page',earlyVoice:hedge&&limits.voiceDelayMs===140,
          useOpus:deepAudio&&settings.DEEPSEEK_AUDIO_FORMAT!=='wav',modelbest:Boolean(settings.MODELBEST_API_KEY?.trim())});return;
      }
      if (req.method!=='POST' || !['/api/query','/api/transcribe','/api/modelbest','/api/voice','/api/prepare'].includes(req.url)) throw new PublicError('无此资源',404);
      if(req.headers.origin!=='http://'+req.headers.host || req.headers['x-sales-demo']!=='1')
        throw new PublicError('请求来源无效',403);
      const mime=(req.headers['content-type']||'').split(';')[0];
      if(req.url==='/api/prepare'){
        if(mime!=='application/json')throw new PublicError('请求类型有误',415);
        await buffer(req,32);
        transport?.prepare(hedge);
        send({ready:!!transport});return;
      }
      if(req.url==='/api/modelbest'){
        if(mime!=='application/json') throw new PublicError('Expected JSON',415);
        let input; const raw=await buffer(req,90000);
        try{ input=JSON.parse(raw); }catch{throw new PublicError('Invalid JSON',400);}
        if(input?.op==='warm'){send({accepted:realtime.prepare()});return;}
        try{send(await realtime(input));}catch(e){if(Number.isInteger(e.status))throw new PublicError(e.message,e.status);throw e;}
        return;
      }
      if (req.url==='/api/query'||req.url==='/api/voice'){
        let input,voice={};
        if(req.url==='/api/voice'){
          const revision=Number(req.headers['x-sales-revision']);
          if(!deepAudio||!deep)throw new PublicError('未配置 DeepSeek 录音链路',503);
          if(!Number.isSafeInteger(revision)||revision<2||!['audio/wav','audio/ogg'].includes(mime))throw new PublicError('录音参数有误');
          const bytes=await buffer(req,8*1024*1024);
          const wav=bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WAVE';
          const ogg=bytes.toString('ascii',0,4)==='OggS'&&bytes.toString('ascii',28,36)==='OpusHead';
          if(bytes.length<=44||!(mime==='audio/ogg'?ogg:wav))
            throw new PublicError('录音格式有误');
          voice=await transcribe(settings,bytes,mime,upstream);
          voice.audioBytes=bytes.length;
          input={revision,text:voice.text};
        }else{
          if(mime!=='application/json') throw new PublicError('请求类型有误',415);
          const raw=await buffer(req,4096);
          try{input=JSON.parse(raw)}catch{throw new PublicError('JSON 格式有误')}
        }
        if(typeof input?.text!=='string'||!input.text.trim()||input.text.length>300 ||
          !Number.isSafeInteger(input.revision)||input.revision<2) throw new PublicError('请提交有效的问题');
        const timing={};
        try{
          const {intent,model}=await classify(settings,input.text.trim(),upstream,timing);
          send({...voice,intent,model,timing,messages:updateMessages(days,intent.range,input.revision)});
        }catch(err){
          if(!res.destroyed&&Number.isFinite(timing.upstreamMs)){
            res.setHeader('Server-Timing','upstream;dur='+timing.upstreamMs.toFixed(2));
          }
          throw err;
        }
      }else{
        if(!['audio/webm','audio/mp4','audio/ogg','audio/wav'].includes(mime)) throw new PublicError('音频类型不支持',415);
        const bytes=await buffer(req,15*1024*1024);
        if(!bytes.length) throw new PublicError('录音为空');
        send(await transcribe(settings,bytes,mime,upstream));
      }
    }catch(err){
      if (err instanceof PublicError) send({error:err.message},err.status);
      else send({error:'服务处理失败'},500);
    }finally{job?.stop()}
  });
  const closeWS=bridge(server,realtime);
  const close=server.close.bind(server);
  server.close=(...args)=>{closeWS();realtime.shutdown();transport?.close();return close(...args)};
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)});
  return {url:'http://127.0.0.1:'+server.address().port,server};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const settings=readSettings();
    if(process.argv.includes('--early-voice'))settings.DEEPSEEK_HEDGE='early';
    if(process.argv.includes('--single'))settings.DEEPSEEK_HEDGE='off';
    const {url,server}=await listen(settings);
    if(canHedge(settings))console.log(settings.DEEPSEEK_HEDGE==='early'?
      'Early voice mode: most voice decisions may incur one extra model charge.':
      'Slow DeepSeek decisions may incur one extra model charge. To disable, set DEEPSEEK_HEDGE=off.');
    if(process.argv.includes('--check')){
      try{
        const home=await fetch(url+'/'),init=await fetch(url+'/api/init'),blocked=await fetch(url+'/.env');
        const {model,asr,modelbest,deepseek,deepAudio,hedge,warmVoice,earlyVoice,csv}=await init.json();
        if(!home.ok||!init.ok||blocked.status!==404||!(await home.text()).includes('A2UI 修复测试版')||csv!==source)
          throw Error('Self-test failed');
        console.log('Local check OK',url,JSON.stringify({model,asr,modelbest,deepseek,deepAudio,hedge,warmVoice,earlyVoice}));
      }finally{server.close();server.closeAllConnections()}
    }else console.log('Sales A2UI   '+url+'   (Ctrl+C to stop)');
    if(!process.argv.includes('--check') && process.argv.includes('--open') && process.platform==='win32'){
      const opener=spawn('rundll32.exe',['url.dll,FileProtocolHandler',url],{windowsHide:true,stdio:'ignore'});
      opener.on('error',()=>console.log('Please open the local URL in Edge or Chrome.'));
    }
  }catch(e){console.error(e.code==='EADDRINUSE'?'Port '+defaultPort+' is occupied. Stop the previous server first.':'Startup failed. Check Node.js, .env and project files.');process.exitCode=1}
}
