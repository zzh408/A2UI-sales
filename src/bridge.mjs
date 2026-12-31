// An experimental localhost-only channel. The remote subprotocol and key never reach the browser.
import WS from './ws.cjs';
export function bridge(server,handle){
  const wss=new WS.WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:90000,clientTracking:true});
  server.on('upgrade',(req,socket,head)=>{
    const port=server.address()?.port,h=req.headers.host;
    if(req.url!=='/api/realtime'||!['localhost:'+port,'127.0.0.1:'+port].includes(h)||
      req.headers.origin!=='http://'+h||req.headers['sec-websocket-protocol']!=='sales-demo-v1'){
      socket.destroy();return;
    }
    wss.handleUpgrade(req,socket,head,ws=>{
      let chain=Promise.resolve(),pending=0,last=0,session=null,closed=false;
      const send=obj=>{if(!closed&&ws.readyState===1)ws.send(JSON.stringify(obj))};
      const dispose=()=>{
        closed=true;
        if(session){void handle({op:'close',session}).catch(()=>{});session=null;}
      };
      ws.on('close',dispose);ws.on('error',dispose);
      ws.on('message',(raw,binary)=>{
        if(binary||++pending>5){ws.close(1008);return;}
        chain=chain.then(async()=>{
          if(closed)return;
          const {id,op,...data}=JSON.parse(raw.toString());
          if(id!==++last||!['start','unit','suffix','part','seal','close'].includes(op)||
            (op==='start'?(session||data.finalOnly!==true):(!session||data.session!==session)))throw Error();
          const result=await handle({op,...data},updates=>{
            if(!updates){ws.close(1011);return;}
            send({updates});
          });
          if(op==='start')session=result.session;
          if(closed){dispose();return;}
          send({id,result});
          if(op==='close'){session=null;ws.close();}
        }).catch(()=>{dispose();ws.close(1011)}).finally(()=>pending--);
      });
    });
  });
  return ()=>{for(const ws of wss.clients)ws.terminate();wss.close()};
}
