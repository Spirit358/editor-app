// Rooms. Friends connect straight to the host over WebRTC. The /api/ws function introduces them,
// and carries the game itself for anyone whose network blocks direct connections.
const ICE=[{urls:['stun:stun.l.google.com:19302','stun:stun.cloudflare.com:3478']}];
export const newCode=()=>Array.from(crypto.getRandomValues(new Uint8Array(5)),b=>'ABCDEFGHJKLMNPQRSTUVWXYZ'[b%24]).join('');
export const newId=()=>Array.from(crypto.getRandomValues(new Uint8Array(6)),b=>(b%36).toString(36)).join('');

export class Net{
  // on: {message(from,msg), status(text), fatal(text)}
  constructor({room,id,host,key,on,rtc=true}){Object.assign(this,{room,id,host,key,on,rtc});this.peers=new Map;this.wait=400;this.open();if(!host)this.peer('host');}
  open(){
    if(this.dead)return;const q=new URLSearchParams({room:this.room,id:this.id});if(this.key)q.set('key',this.key);
    const ws=this.ws=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/api/ws?${q}`);
    ws.onopen=()=>{if(ws!==this.ws)return;this.wait=400;this.on.status?.('open');for(const[id,p]of this.peers)if(!this.host&&!p.live)this.offer(id);};
    ws.onmessage=e=>{if(ws!==this.ws)return;let m;try{m=JSON.parse(e.data);}catch{return;}if(m.k==='sig')this.signal(m.from,m.d);else if(m.k==='msg')this.got(m.from,m.d);};
    // Vercel ends every socket after a few minutes, so dropping and coming back is normal
    ws.onclose=e=>{if(ws!==this.ws||this.dead)return;if(e.code===4003){this.dead=true;return this.on.fatal?.(e.reason||'That room is taken');}this.on.status?.('closed');setTimeout(()=>this.open(),this.wait);this.wait=Math.min(this.wait*2,8000);};
  }
  got(from,d){const p=this.peer(from);p.last=performance.now();this.on.message(from,d);}
  peer(id){let p=this.peers.get(id);if(!p){p={id,live:false,last:performance.now(),ice:[],tries:0};this.peers.set(id,p);}return p;}
  drop(id){const p=this.peers.get(id);if(p){p.pc?.close();clearTimeout(p.timer);this.peers.delete(id);}}
  direct(id){return!!this.peers.get(id)?.live;}
  raw(to,k,d){if(this.ws?.readyState===1&&this.ws.bufferedAmount<2e5)this.ws.send(JSON.stringify({to,k,d}));}
  // sure: must arrive (events, orders). Otherwise it is a position update and a newer one is coming
  send(to,d,sure){const p=this.peers.get(to);if(p?.live){const c=sure?p.sure:p.fast;if(c.readyState==='open'){if(sure||c.bufferedAmount<6e4)c.send(JSON.stringify(d));return;}}this.raw(to,'msg',d);}
  setup(p,sid){
    p.pc?.close();const pc=p.pc=new RTCPeerConnection({iceServers:ICE});p.sid=sid;p.live=false;p.ice=[];
    pc.onicecandidate=e=>{if(e.candidate&&p.pc===pc)this.raw(p.id,'sig',{sid,c:e.candidate.toJSON()});};
    pc.onconnectionstatechange=()=>{if(p.pc===pc&&['failed','closed'].includes(pc.connectionState)){p.live=false;if(!this.host)this.retry(p);}};
    return pc;
  }
  wire(p,c){p[c.label]=c;const ok=()=>{if(p.fast?.readyState==='open'&&p.sure?.readyState==='open'){p.live=true;p.tries=0;clearTimeout(p.timer);}};c.onopen=ok;ok();c.onclose=()=>{if(p[c.label]===c)p.live=false;};c.onmessage=e=>{try{this.got(p.id,JSON.parse(e.data));}catch(x){console.error(x);}};}
  async offer(id){
    if(!this.rtc||!self.RTCPeerConnection)return;const p=this.peer(id),sid=newId(),pc=this.setup(p,sid);this.wire(p,pc.createDataChannel('fast',{ordered:false,maxRetransmits:0}));this.wire(p,pc.createDataChannel('sure'));
    clearTimeout(p.timer);p.timer=setTimeout(()=>{if(!p.live)this.retry(p);},9000);
    try{await pc.setLocalDescription(await pc.createOffer());this.raw(id,'sig',{sid,d:pc.localDescription});}catch{}
  }
  retry(p){if(this.dead||p.tries++>3)return;clearTimeout(p.timer);p.timer=setTimeout(()=>this.offer(p.id),3000*p.tries);}
  async signal(from,m){
    if(!this.rtc||!self.RTCPeerConnection)return;const p=this.peer(from);
    try{
      if(m.d?.type==='offer'){const pc=this.setup(p,m.sid);pc.ondatachannel=e=>this.wire(p,e.channel);await pc.setRemoteDescription(m.d);await pc.setLocalDescription(await pc.createAnswer());this.raw(from,'sig',{sid:m.sid,d:pc.localDescription});}
      else if(m.sid!==p.sid)return;
      else if(m.d){await p.pc.setRemoteDescription(m.d);}
      else if(m.c){if(p.pc.remoteDescription)await p.pc.addIceCandidate(m.c);else p.ice.push(m.c);return;}
      for(const c of p.ice.splice(0))await p.pc.addIceCandidate(c);
    }catch(e){console.warn('direct connection',e.message);}
  }
  close(){this.dead=true;this.ws?.close();for(const id of[...this.peers.keys()])this.drop(id);}
}
