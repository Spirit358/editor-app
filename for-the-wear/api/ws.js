// Room relay for For the Wear. Passes messages between players in the same room and keeps no game state.
// Vercel may put two friends on different instances. With REDIS_URL set, messages hop between them.
import http from 'node:http';
import {WebSocketServer} from 'ws';
import Redis from 'ioredis';

const URL_=process.env.REDIS_URL||process.env.KV_URL,rooms=new Map,keys=new Map;let pub,sub;
const chan=r=>'ftw:'+r;
function redis(){
  if(!URL_||pub)return;const o={maxRetriesPerRequest:2};pub=new Redis(URL_,o);sub=new Redis(URL_,o);for(const c of[pub,sub])c.on('error',e=>console.error('redis',e.message));
  sub.on('message',(c,raw)=>{const{to,out}=JSON.parse(raw);rooms.get(c.slice(4))?.get(to)?.send(out);});
}
async function claim(room,key){ // the first host of a room keeps it
  if(!pub){if(!keys.has(room))keys.set(room,key);return keys.get(room)===key;}
  try{await pub.set(chan(room)+':key',key,'EX',86400,'NX');return await pub.get(chan(room)+':key')===key;}catch{return true;}
}
const server=http.createServer((q,r)=>{r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({ok:true,redis:!!URL_}));});
const wss=new WebSocketServer({server,maxPayload:128*1024});
wss.on('connection',async(ws,q)=>{
  const p=new URL(q.url,'http://x').searchParams,room=p.get('room')||'',id=p.get('id')||'',key=p.get('key')||'',origin=q.headers.origin;
  const early=[];let ready=false;ws.on('message',d=>ready?handle(d):early.push(d));ws.on('error',()=>{});
  if(!/^[A-Z]{5}$/.test(room)||!/^[a-z0-9]{1,12}$/.test(id)||origin&&new URL(origin).host!==(q.headers['x-forwarded-host']||q.headers.host))return ws.close(4000,'Bad request');
  redis();
  if(id==='host'&&!(key&&await claim(room,key)))return ws.close(4003,'Someone else is hosting that room');
  if(ws.readyState!==1)return;
  let m=rooms.get(room);if(!m){rooms.set(room,m=new Map);sub?.subscribe(chan(room)).catch(()=>{});}
  if(m.size>=12&&!m.has(id))return ws.close(4000,'Room is full');
  m.get(id)?.close(4001,'Replaced');m.set(id,ws);
  let budget=200,at=Date.now();
  function handle(d){
    const now=Date.now();budget=Math.min(400,budget+(now-at)*.2);at=now;if(--budget<0)return;     // about 200 messages a second each
    let x;try{x=JSON.parse(d);}catch{return;}if(typeof x.to!=='string'||x.k!=='sig'&&x.k!=='msg')return;
    const out=JSON.stringify({from:id,k:x.k,d:x.d}),t=rooms.get(room)?.get(x.to);
    if(t?.readyState===1)t.send(out);else pub?.publish(chan(room),JSON.stringify({to:x.to,out})).catch(()=>{});
  }
  ready=true;early.forEach(handle);
  ws.on('close',()=>{if(m.get(id)===ws)m.delete(id);if(!m.size&&rooms.get(room)===m){rooms.delete(room);sub?.unsubscribe(chan(room)).catch(()=>{});}});
});
export default server;
