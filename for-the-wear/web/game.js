// For the Wear: a gangland turf war on the real map of Durham, alone or with friends.
// This file draws the city and handles input. sim.js decides what happens; net.js connects players.
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {GANG,KIND,makeWorld,income,upCost,upTime,GUARD_CAP,price,pair,hostileTo,clamp,hyp,rnd,gbp} from './world.js';
import {createSim,freshSave} from './sim.js';
import {Net,newCode,newId} from './net.js';

const $=s=>document.querySelector(s),esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const touch=matchMedia('(pointer:coarse)').matches;if(touch)document.body.classList.add('touch');

/* ---------- loading ---------- */
const files=['level.json','ground.jpg','walk.bin.json','height.bin.json','kit.glb.json','city.glb.json'],APPROX=3911167;let got=0;
async function grab(f){
  const r=await fetch('assets/'+f);if(!r.ok)throw Error(f+' '+r.status);
  const rd=r.body.getReader(),parts=[];for(;;){const{done,value}=await rd.read();if(done)break;parts.push(value);got+=value.length;$('#bar i').style.width=Math.min(100,got/APPROX*100)+'%';}
  const b=new Blob(parts);if(!/\.(glb|bin)\.json$/.test(f))return b;            // binary files are gzip + base64 in JSON
  const s=atob(JSON.parse(await b.text())),u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);
  return new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).blob();
}
let L,walk,hgt,groundImg,kit,city;
try{
  const b=await Promise.all(files.map(grab));
  L=JSON.parse(await b[0].text());groundImg=await createImageBitmap(b[1]);walk=new Uint8Array(await b[2].arrayBuffer());hgt=new Uint16Array(await b[3].arrayBuffer());
  const gl=new GLTFLoader();kit=(await gl.parseAsync(await b[4].arrayBuffer(),'')).scene;city=(await gl.parseAsync(await b[5].arrayBuffer(),'')).scene;
}catch(e){$('#wait').textContent='Could not load Durham. Check your connection and refresh.';throw e;}
const w=makeWorld(L,walk,hgt),{W,H,TF,free,terrain,height,wall,sight,spot,stalls,cover,step}=w;

/* ---------- renderer and the poster shader ---------- */
const R=new T.WebGLRenderer({canvas:$('#view'),antialias:true,powerPreference:'high-performance'});
const scene=new T.Scene(),cam=new T.PerspectiveCamera(42,1,4,420);scene.background=new T.Color(0x14100e);
let zoom=1.2;
function size(){R.setPixelRatio(Math.min(devicePixelRatio,touch?1.6:2));R.setSize(innerWidth,innerHeight,false);cam.aspect=innerWidth/innerHeight;cam.fov=cam.aspect<.8?54:42;cam.updateProjectionMatrix();}
addEventListener('resize',size);size();
const V3=a=>new T.Vector3(...a),turfCol=TF.map(()=>V3(GANG[0].col)),U={uTurf:{value:turfCol},uSeed:{value:TF.map(t=>new T.Vector2(t.x,t.z))},uTime:{value:0},uProg:{value:new T.Vector2(-1,0)},uProgCol:{value:V3(GANG[1].col)},uMe:{value:new T.Vector3()}};
const COMMON=`#define INK vec3(.078,.063,.055)
#define CREAM vec3(.94,.875,.68)
`;
const VERT=`attribute vec2 uv1;varying vec2 vU;varying vec3 vW;varying vec3 vT;varying float vK;varying float vI;
uniform vec3 uTurf[16];
void main(){vU=vec2(uv.x,1.-uv.y);vK=1.-uv1.y;vec4 p=vec4(position,1.);
#ifdef USE_INSTANCING
p=instanceMatrix*p;
#endif
#ifdef USE_INSTANCING_COLOR
vT=instanceColor;
#else
vT=uTurf[int(uv1.x+.5)];
#endif
p=modelMatrix*p;vW=p.xyz;gl_Position=projectionMatrix*viewMatrix*p;}`;
const FRAG=COMMON+`varying vec2 vU;varying vec3 vW;varying vec3 vT;varying float vK;uniform float uTree;uniform float uCut;uniform vec3 uMe;
float ln(float v,float w){float f=fwidth(v);return (1.-smoothstep(w,w+f,abs(fract(v+.5)-.5)))*clamp(1.4-f*3.,0.,1.);}
void main(){
 if(uCut>.5&&vW.y>uMe.y+1.2){vec3 v=uMe-cameraPosition;float L=length(v);v/=L;float s=dot(vW-cameraPosition,v);
  if(s<L-1.5){float w=length(vW-cameraPosition-v*s)/(4.+6.*s/L);if(w<.8||w<1.&&mod(floor(gl_FragCoord.x/3.)+floor(gl_FragCoord.y/3.),2.)<.5)discard;}}
 vec3 n=normalize(cross(dFdx(vW),dFdy(vW)));float d=dot(n,normalize(vec3(-.62,.55,-.1)));int k=int(vK+.5);bool lit=d>.3||(k>4&&k<7&&n.z>.9);vec3 c;
 bool plain=vU.x>8.99&&vU.x<9.01&&vU.y>8.99&&vU.y<9.01;
 if(k==0){c=lit?vT:mix(INK,vT,.42);
   if(plain){float g=max(ln(vW.x/3.,.035),ln(vW.z/3.+floor(vW.x/3.)*.0,.035));c=mix(vT*.86,INK,g*.8);}
   else{c=mix(c,INK,ln(vU.y/1.25,.07)*.75);if(vU.y<.4)c=CREAM;}}
 else if(k==1||k==4){
   vec3 face=k==4?CREAM*.96:mix(vT,CREAM,.12)*.82;vec3 shade=k==4?mix(INK,vT,.30):INK;c=lit?face:shade;
   vec2 cell=k==4?vec2(4.2,11.):vec2(3.1,3.1);vec2 q=fract(vU/cell);float f=max(fwidth(vU.x/cell.x),fwidth(vU.y/cell.y));
   bool w=!plain&&vU.y>1.&&(k==4?(abs(q.x-.5)<.17&&q.y>.2&&q.y<.8):(abs(q.x-.5)<.19&&q.y>.34&&q.y<.8));
   if(w&&f<.35)c=lit?INK:(k==4?CREAM*.8:CREAM);if(vU.y<.38&&!plain)c=CREAM;}
 else if(k==2)c=CREAM;else if(k==3)c=INK;
 else if(k==5){c=lit||n.y>.6?vT:vT*.5;}
 else if(k==6)c=lit||n.y>.5?CREAM:vec3(.66,.47,.30);
 else if(k==7){vec3 w=uTree>.5?vec3(.155,.16,.37):vec3(.47,.29,.15);c=lit?w:mix(INK,w,.35);if(uTree>.5&&n.y>.95)c=vec3(.23,.235,.5);}
 else c=lit?vT:INK;
 gl_FragColor=vec4(c,1.);}`;
const poster=(o={})=>new T.ShaderMaterial({vertexShader:VERT,fragmentShader:FRAG,uniforms:{...U,uTree:{value:0},uCut:{value:0}},...o});
const cityMat=poster();cityMat.uniforms.uCut.value=1;cityMat.side=T.DoubleSide;
const tex=new T.Texture(groundImg);tex.flipY=false;tex.generateMipmaps=true;tex.minFilter=T.LinearMipmapLinearFilter;tex.anisotropy=8;tex.needsUpdate=true;
const groundMat=new T.ShaderMaterial({uniforms:{...U,uMap:{value:tex},uH:{value:new T.Vector2(L.hx,L.hy)}},
 vertexShader:`varying vec3 vW;void main(){vW=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(vW,1.);}`,
 fragmentShader:COMMON+`varying vec3 vW;uniform sampler2D uMap;uniform vec2 uH;uniform vec3 uTurf[16];uniform vec2 uSeed[16];uniform vec2 uProg;uniform vec3 uProgCol;uniform float uTime;
void main(){vec2 p=vW.xz;vec4 m=texture2D(uMap,(p+uH)/(2.*uH));float f=max(fwidth(p.x),fwidth(p.y))*.12;
 float a=1e9,b=1e9;int id=0;for(int i=0;i<16;i++){float d=distance(p,uSeed[i]);if(d<a){b=a;a=d;id=i;}else if(d<b)b=d;}
 vec3 t=uTurf[id];float road=smoothstep(.5-f,.5+f,m.r),edge=smoothstep(.40-f,.40+f,m.r),sh=smoothstep(.5-f,.5+f,m.b);
 float aa=fwidth(p.x+p.y)*.35;float h=smoothstep(.30-aa,.30+aa,abs(fract((p.x+p.y)*.35)-.5));
 vec3 g=mix(mix(INK,t,.40),mix(INK,t,.56),h);g=mix(g,INK,sh*.62);
 vec3 r=mix(CREAM*.93,mix(vec3(.42,.32,.23),t*.5,.3),sh);
 vec3 c=mix(g,INK,edge);c=mix(c,r,road);
 float e=(b-a)*.5;if(e<.8&&fract((p.x-p.y)*.11)>.4)c=road>.5?t*.8:CREAM*.75;
 float ring=abs(a-10.);if(ring<.75){c=t;if(ring>.45)c=INK;}
 if(int(uProg.x)==id&&uProg.x>=0.){vec2 q=p-uSeed[id];float an=atan(q.x,-q.y)/6.28318+.5;if(a<9.2&&an<uProg.y)c=mix(c,uProgCol,.78);if(ring<1.3)c=ring>.95?INK:uProgCol;}
 gl_FragColor=vec4(c,1.);}`});
const waterMat=new T.ShaderMaterial({uniforms:U,vertexShader:`varying vec3 vW;void main(){vW=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(vW,1.);}`,
 fragmentShader:COMMON+`varying vec3 vW;uniform float uTime;float hs(vec2 p){return fract(sin(dot(p,vec2(12.9,78.2)))*43758.5);}
void main(){vec2 p=vW.xz;float r=floor(p.y/1.7);float x=p.x+uTime*(.8+hs(vec2(r,1.))*1.2);float s=16.;float i=floor(x/s);float q=fract(x/s);float o=hs(vec2(i,r));
 float len=.12+.3*hs(vec2(r,i));float y=abs(fract(p.y/1.7)-.5);float taper=1.-abs(q-.5)/len;vec3 c=vec3(.095,.09,.22);if(o>.62&&taper>0.&&y<.13*taper)c=CREAM;gl_FragColor=vec4(c,1.);}`});
city.traverse(o=>{if(o.isMesh){o.material=o.name==='terrain'?groundMat:cityMat;o.matrixAutoUpdate=false;}});scene.add(city);
{const w=new T.Mesh(new T.PlaneGeometry(W,H),waterMat);w.rotation.x=-Math.PI/2;w.position.y=L.water;scene.add(w);}
const geo={};kit.traverse(o=>{if(o.isMesh)geo[o.name]=o.geometry;});
const M4=new T.Matrix4,Q=new T.Quaternion,E3=new T.Euler,P3=new T.Vector3,S3=new T.Vector3(1,1,1),C3=new T.Color;
// trees, grouped so off-screen ones are skipped
{const g={},m=poster();m.uniforms.uTree.value=m.uniforms.uCut.value=1;for(const t of L.trees){const k=(t[0]/150|0)+(t[0]<0?'a':'b')+(t[1]/150|0)+(t[1]<0?'a':'b')+t[4];(g[k]??=[]).push(t);}
 for(const l of Object.values(g)){const im=new T.InstancedMesh(geo['tree'+l[0][4]],m,l.length);l.forEach((t,i)=>{Q.setFromEuler(E3.set(0,t[0]*7,0));im.setMatrixAt(i,M4.compose(P3.set(t[0],t[2]-.2,-t[1]),Q,S3.set(t[3],t[3],t[3])));im.setColorAt(i,C3.setRGB(1,1,1));});im.computeBoundingSphere();scene.add(im);}S3.set(1,1,1);}
// moving things share instanced pools
const chMat=poster(),ghost=new T.ShaderMaterial({vertexShader:VERT,fragmentShader:`varying vec3 vT;varying vec2 vU;varying vec3 vW;varying float vK;void main(){vec2 p=floor(gl_FragCoord.xy/3.);if(mod(p.x+p.y,2.)<.5)discard;gl_FragColor=vec4(vT,1.);}`,uniforms:U,depthFunc:T.GreaterDepth,depthWrite:false});
class Pool{constructor(g,n,mat=chMat,hid=false){this.n=n;this.m=new T.InstancedMesh(g,mat,n);this.m.setColorAt(0,C3);this.m.frustumCulled=false;this.m.renderOrder=3;scene.add(this.m);if(hid){const s=new T.InstancedMesh(g,ghost,n);s.instanceMatrix=this.m.instanceMatrix;s.instanceColor=this.m.instanceColor;s.frustumCulled=false;s.renderOrder=2;scene.add(s);this.s=s;}this.i=0;}
 start(){this.i=0;}put(m,c){if(this.i>=this.n)return;this.m.setMatrixAt(this.i,m);this.m.instanceColor.setXYZ(this.i,c[0],c[1],c[2]);this.i++;}
 end(){this.m.count=this.i;if(this.s)this.s.count=this.i;this.m.instanceMatrix.needsUpdate=true;this.m.instanceColor.needsUpdate=true;}}
const NP=120,pool={torso:new Pool(geo.torso,NP,chMat,true),head:new Pool(geo.head,NP,chMat,true),leg:new Pool(geo.leg,NP*2,chMat,true),arms:new Pool(geo.arms,NP,chMat,true),nest:new Pool(geo.nest,20),gun:new Pool(geo.gun,20,chMat,true),mine:new Pool(geo.mine,30),crate:new Pool(geo.crate,60),stall:new Pool(geo.stall,10),carriage:new Pool(geo.carriage,8),poles:new Pool(geo.poles,16),cloth:new Pool(geo.cloth,16)};
for(let i=0;i<5;i++)pool['hat'+i]=new Pool(geo['hat'+i],NP,chMat,true);
const flat=(o={})=>new T.ShaderMaterial({vertexShader:`varying vec3 c;void main(){c=instanceColor;gl_Position=projectionMatrix*viewMatrix*instanceMatrix*vec4(position,1.);}`,fragmentShader:`varying vec3 c;void main(){gl_FragColor=vec4(c,1.);}`,...o});
pool.shot=new Pool(new T.BoxGeometry(.22,.22,1.7),160,flat());pool.spark=new Pool(new T.OctahedronGeometry(.34),240,flat());
pool.disc=new Pool(new T.CircleGeometry(.85,18).rotateX(-Math.PI/2),NP+30,flat({polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-6}));pool.disc.m.renderOrder=1;
pool.barb=new Pool(new T.PlaneGeometry(1,1),NP,flat({depthTest:false}));pool.barf=new Pool(new T.PlaneGeometry(1,1),NP,flat({depthTest:false}));pool.barb.m.renderOrder=5;pool.barf.m.renderOrder=6;
const DROP={R:'#b51f19',H:'#217a3d',F:'#a87a08',M:'#22225c',T:'#5a3a20'},dropMat={};
for(const k in DROP){const c=document.createElement('canvas');c.width=c.height=128;const g=c.getContext('2d');g.fillStyle='#14100e';g.beginPath();g.arc(64,64,62,0,7);g.fill();g.fillStyle='#f0dfae';g.beginPath();g.arc(64,64,54,0,7);g.fill();g.fillStyle=DROP[k];g.beginPath();g.arc(64,64,46,0,7);g.fill();g.fillStyle='#f0dfae';g.font='66px "Russo One",Impact,sans-serif';g.textAlign='center';g.textBaseline='middle';g.fillText(k,64,68);const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;dropMat[k]=new T.SpriteMaterial({map:t});}
const rail={p:L.rail.map(p=>[p[0],-p[1]]),len:0};rail.s=rail.p.slice(1).map((p,i)=>{const a=rail.p[i],l=hyp(p[0]-a[0],p[1]-a[1]),o=rail.len;rail.len+=l;return{a,b:p,l,o};});
const railAt=d=>{const s=rail.s.find(s=>d<=s.o+s.l)||rail.s.at(-1),k=(d-s.o)/s.l;return[s.a[0]+(s.b[0]-s.a[0])*k,s.a[1]+(s.b[1]-s.a[1])*k,Math.atan2(-(s.b[0]-s.a[0]),-(s.b[1]-s.a[1]))];};

/* ---------- sound ---------- */
let AC,noise;function audio(){if(AC){AC.resume?.();return;}try{AC=new(window.AudioContext||webkitAudioContext);noise=AC.createBuffer(1,AC.sampleRate*.4,AC.sampleRate);const d=noise.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*(1-i/d.length)**3;}catch{}}
let muted=false;const env=(g,v,t)=>{g.gain.setValueAtTime(v,AC.currentTime);g.gain.exponentialRampToValueAtTime(.0001,AC.currentTime+t);g.connect(AC.destination);};
function bang(v=.16,r=1){if(!AC||muted)return;const s=AC.createBufferSource(),g=AC.createGain(),f=AC.createBiquadFilter();s.buffer=noise;s.playbackRate.value=r*rnd(.9,1.1);f.type='lowpass';f.frequency.value=2400*r;s.connect(f).connect(g);env(g,v,.16);s.start();}
function brass(notes,gap=.13){if(!AC||muted)return;notes.forEach((n,i)=>{for(const k of[1,1.005,.5]){const o=AC.createOscillator(),g=AC.createGain(),t=AC.currentTime+i*gap;o.type='sawtooth';o.frequency.value=n*k;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.05,t+.03);g.gain.exponentialRampToValueAtTime(.0001,t+.42);o.connect(g).connect(AC.destination);o.start(t);o.stop(t+.45);}});}
const blip=(f=660)=>brass([f],0);

/* ---------- session: solo, hosting or joined ---------- */
// sim is set when this browser runs the city. hv is the latest summary (money, turf, menus) either way.
let sim=null,net=null,pid='host',me=null,hv=null,playing=false,menu=false,room='',time=0,lastSave=null;
let others=new Map,shots=[],sparks=[],sprites=new Map,tags=new Map,camAt=null,near={i:0,d:9},guests=new Map,clock=0,latest=0,lastHeard=0,joined=false;
const T_HUD=.2;let tHud=0,tSnap=0,tIn=0,tSave=0,tHello=0;
function address(code){const q=new URLSearchParams(location.search);if(code)q.set('room',code);else q.delete('room');const s=q.toString();history.replaceState(null,'',location.pathname+(s?'?'+s:''));}
function newMe(gang){return{kind:'player',team:gang,x:TF[0].x,z:TF[0].z,y:0,a:0,ph:0,mv:0,hp:100,max:100,vhp:100,flash:0,rec:0,cd:0,dead:0};}
function reset(){for(const s of sprites.values())scene.remove(s);for(const s of tags.values())scene.remove(s);sprites=new Map;tags=new Map;others=new Map;shots=[];sparks=[];camAt=null;hv=null;}
function start(gang){reset();me=newMe(gang);playing=true;menu=false;$('#modal').hidden=true;$('#title').hidden=true;$('#hud').hidden=false;audio();}
function solo(save){const p=profile();sim=createSim(w,save);net=null;pid='host';start(p.gang);sim.join('host',p.name,p.gang);pull();brass([196,262,330]);}
function host(save){
  const p=profile();solo(save);room=newCode();guests=new Map;let key=newId()+newId();$('#party').hidden=false;address(room);
  net=new Net({room,id:'host',host:true,key,rtc,on:{message:fromGuest,fatal(m){toast(m,true);}}});invite();
}
function fromGuest(id,m){
  const g=guests.get(id);if(g)g.last=performance.now();
  if(m.t==='hello'){
    if(m.v!==1)return net.send(id,{t:'n',m:'You are on a different version. Refresh the page.'},true);
    const name=String(m.name||'Friend').replace(/\s+/g,' ').trim().slice(0,14)||'Friend',gang=[1,2,3,4].includes(m.gang)?m.gang:1,p=sim.join(id,name,gang);if(!p)return net.send(id,{t:'n',m:'That game is full.'},true);
    if(!g)guests.set(id,{last:performance.now(),sh:[]});
    net.send(id,{t:'w',gang:p.gang,x:p.u.x,z:p.u.z},true);
  }else if(!g)return;else if(m.t==='i')sim.move(id,+m.x,+m.z,+m.a,!!m.f);else if(m.t==='c')sim.cmd(id,m.c||{});else if(m.t==='bye')bye(id);
}
function bye(id){guests.delete(id);net.drop(id);sim.leave(id);}
function join(code){
  const p=profile();room=code;pid=sessionStorage.ftwId||=newId();joined=false;tHello=0;lastHeard=performance.now();sim=null;net?.close();
  net=new Net({room,id:pid,host:false,rtc,on:{message:fromHost,fatal(m){lost(m);}}});$('#wait').textContent='Looking for room '+code;$('#picks').hidden=true;$('#wait').hidden=false;$('#cancel').hidden=false;
  net.hello={t:'hello',v:1,name:p.name,gang:p.gang};
}
function fromHost(id,m){
  if(id!=='host')return;lastHeard=performance.now();
  if(m.t==='w'){if(!joined){joined=true;start(m.gang);me.x=m.x;me.z=m.z;me.y=height(m.x,m.z);$('#party').hidden=false;address(room);brass([196,262,330]);titleIdle();}}
  else if(m.t==='n'){leaveRoom();toTitle(m.m);}
  else if(!joined)return;else if(m.t==='s')snapshot(m);else if(m.t==='h'){hv=m.h;fresh();}else if(m.t==='e')m.e.forEach(event);else if(m.t==='S')lastSave=m.S;else if(m.t==='bye')lost('The host has left.');
}
function lost(msg){leaveRoom();if(!playing)return toTitle(msg);playing=false;const s=lastSave;
  sheet(()=>`<h2>${esc(msg)}</h2><p>${s?'You can keep this city going. Host it yourself and send everyone the new link.':'Ask for a new link, or start your own game.'}</p><div class="opts">${s?'<button class="red" data-u="takeover">Keep the city and host it</button>':''}<button data-u="title">Back to the poster</button></div>`,true);}
function leaveRoom(){if(net){try{if(sim)for(const id of guests.keys())net.send(id,{t:'bye'},true);else net.send('host',{t:'bye'},true);}catch{}const n=net;net=null;setTimeout(()=>n.close(),150);}joined=false;$('#party').hidden=true;address('');}
addEventListener('pagehide',()=>{save();if(net){if(sim)for(const id of guests.keys())net.send(id,{t:'bye'},true);else net.send('host',{t:'bye'},true);}});
function toTitle(msg){playing=false;menu=false;sim=null;$('#modal').hidden=true;$('#hud').hidden=true;$('#title').hidden=false;titleIdle(msg);}
function order(c){if(sim)sim.cmd('host',c);else net?.send('host',{t:'c',c},true);}
function pull(){if(!sim)return;hv=sim.hud('host');fresh();}

/* ---------- guests: turn snapshots into smooth movement ---------- */
function snapshot(m){
  if(m.T<=latest&&latest-m.T<30)return;latest=m.T;const d=m.T-clock;clock=Math.abs(d)>.5?m.T:clock+d*.1;
  for(const[id,k,team,x,z,a,hp,max,fl,turf]of m.u){
    if(id===hv?.uid){me.hp=hp;me.max=max;continue;}
    let u=others.get(id);if(!u||u.kind!==KIND[k]){u={id,kind:KIND[k],x,z,y:height(x,z),a,ph:rnd(0,6),flash:0,rec:0,vhp:hp,dead:0,buf:[]};others.set(id,u);}
    u.team=team;u.hp=hp;u.max=max;u.turf=turf;u.on=fl&1;u.seen=m.T;if(fl&2){if(!u.dead)u.dead=.001;}else u.dead=0;u.buf.push([m.T,x,z,a]);if(u.buf.length>12)u.buf.shift();
  }
  for(const s of m.s)if(s[4]!==hv?.uid)fired(s);
}
function interpolate(dt){
  clock+=dt;const at=clock-(net.direct('host')?.13:.26);
  for(const[id,u]of others){
    if(latest-u.seen>.4&&!(u.dead&&u.dead<1.8)){others.delete(id);continue;}
    if(u.dead)u.dead+=dt;u.flash-=dt;u.rec=Math.max(0,u.rec-dt*9);u.mv=u.on;const b=u.buf;let i=b.length-1;while(i>0&&b[i][0]>at)i--;const p=b[i],q=b[i+1];
    if(q&&at>p[0]){const k=clamp((at-p[0])/(q[0]-p[0]||1),0,1),far=hyp(q[1]-p[1],q[2]-p[2])>9;let da=(q[3]-p[3]+9.42478)%6.28318-3.14159;u.x=far?q[1]:p[1]+(q[1]-p[1])*k;u.z=far?q[2]:p[2]+(q[2]-p[2])*k;u.a=p[3]+da*k;}else{u.x=p[1];u.z=p[2];u.a=p[3];}
    const y=height(u.x,u.z);u.y+=Math.abs(y-u.y)>5?y-u.y:(y-u.y)*.35;
  }
}
const crowd=()=>sim?sim.units.filter(u=>u.own!=='host'||u.kind!=='player'):[...others.values()];

/* ---------- what the city tells us ---------- */
function event(e){
  if(e.t==='toast')toast(e.m,e.bad);else if(e.t==='shout')shout(e.m,GANG[e.g]?.css);
  else if(e.t==='snd')({win:()=>brass([262,330,392,523]),sad:()=>brass([220,196,147],.2),alarm:()=>brass([196,185,196],.16),up:()=>blip(784),cash:()=>blip(587),low:()=>blip(310),phone:()=>brass([659,784],.09)})[e.k]?.();
  else if(e.t==='tp'){me.x=e.x;me.z=e.z;me.y=height(e.x,e.z);if(!e.soft)camAt=null;}
  else if(e.t==='took'){const t=TF[e.i];if(hyp(t.x-me.x,t.z-me.z)<130)burst(t.x,t.y+6,t.z,GANG[e.g].col,30,11);tHud=0;}
  else if(e.t==='boom'){const y=height(e.x,e.z)+1;burst(e.x,y,e.z,GANG[e.g].col,30,14);if(hyp(e.x-me.x,e.z-me.z)<60)bang(.5,.35);}
  else if(e.t==='win'){const us=e.g===me.team;shout(us?'Durham is yours':`The ${GANG[e.g].name} run Durham`,GANG[e.g].css);setTimeout(()=>playing&&sheet(()=>`<h2>${us?'Durham is yours':`Durham belongs to the ${GANG[e.g].name}`}</h2><p>All four headquarters fly one banner. ${e.held} turfs, ${gbp(e.cash)} and ${e.kos} people sent home early.</p><div class="opts"><button class="red" data-x>${us?'Keep running the city':'Take it back'}</button></div>`),2400);}
}
let owners='';
function fresh(){ // new summary arrived
  if(!hv)return;me.team=hv.gang;const m=hv.me;me.crew=m.crew;if(m.down&&!me.dead)me.dead=.001;if(!m.down)me.dead=0;if(sim)me.hp=m.hp;me.max=m.max;
  const o=hv.turf.map(t=>t.o).join('');if(o!==owners||!fresh.done){owners=o;fresh.done=true;hv.turf.forEach((t,i)=>turfCol[i].set(...GANG[t.o].col));drawMap();}
  const ids=new Set;for(const[id,k,x,z]of hv.drops){ids.add(id);if(!sprites.has(id)){const s=new T.Sprite(dropMat[k]);s.scale.set(2.3,2.3,1);s.position.set(x,height(x,z)+1.7,z);scene.add(s);sprites.set(id,s);}}
  for(const[id,s]of sprites)if(!ids.has(id)){scene.remove(s);sprites.delete(id);}
  phone();resheet();
}
function toast(s,bad){const d=document.createElement('div');d.textContent=s;if(bad)d.className='bad';const b=$('#toasts');b.append(d);while(b.children.length>3)b.firstChild.remove();setTimeout(()=>d.remove(),4200);}
function shout(s,col='#b51f19'){const b=$('#big');b.replaceChildren();const d=document.createElement('div');d.textContent=s;d.style.background=col;b.style.setProperty('--c',col);b.append(d);b.classList.remove('on');void b.offsetWidth;b.classList.add('on');}
const st=()=>({turf:hv.turf,truce:hv.truce}),mine=()=>hv.turf.filter(t=>t.o===hv.gang).length,rate=()=>hv.turf.reduce((a,t,i)=>a+(t.o===hv.gang?income(i,t.l):0),0);

/* ---------- input ---------- */
const key={},ptr={x:innerWidth/2,y:innerHeight/2,down:false},typing=()=>/INPUT|TEXTAREA/.test(document.activeElement?.tagName);
addEventListener('keydown',e=>{if(e.repeat||typing())return;const k=e.key.toLowerCase();if(!playing)return;if(menu){if(k==='escape'||k==='m'||k==='p')closeMenu();return;}key[k]=true;if(k.startsWith('arrow')||k===' ')e.preventDefault();
  if(k==='e')$('#act').click();if(k==='q')order({t:'mine'});if(k==='f')order({t:'nest'});if(k==='m')openMap();if(k==='p'||k==='escape')pauseMenu();if(k==='y'&&hv?.offer)order({t:'yes',id:hv.offer.id});if(k==='n'&&hv?.offer)order({t:'no',id:hv.offer.id});});
addEventListener('keyup',e=>key[e.key.toLowerCase()]=false);const letGo=()=>{for(const k in key)key[k]=false;ptr.down=false;stick.x=stick.y=0;fireHeld=false;};addEventListener('blur',letGo);
const view=$('#view'),stick={x:0,y:0,id:null};let fireHeld=false;
view.addEventListener('pointermove',e=>{if(e.pointerType==='touch'){if(e.pointerId===stick.id)moveStick(e);}else{ptr.x=e.clientX;ptr.y=e.clientY;}});
view.addEventListener('pointerdown',e=>{audio();if(e.pointerType==='touch'){if(stick.id===null){stick.id=e.pointerId;stick.ox=e.clientX;stick.oy=e.clientY;view.setPointerCapture(e.pointerId);}}else if(e.button===0){ptr.x=e.clientX;ptr.y=e.clientY;ptr.down=true;}});
function moveStick(e){const dx=e.clientX-stick.ox,dy=e.clientY-stick.oy,l=hyp(dx,dy),k=Math.min(1,l/48);stick.x=l>6?dx/l*k:0;stick.y=l>6?dy/l*k:0;$('#stick i').style.transform=`translate(${stick.x*36}px,${stick.y*36}px)`;}
const endPtr=e=>{if(e.pointerId===stick.id){stick.id=null;stick.x=stick.y=0;$('#stick i').style.transform='';}if(e.pointerType!=='touch')ptr.down=false;};addEventListener('pointerup',endPtr);addEventListener('pointercancel',endPtr);
view.addEventListener('wheel',e=>{zoom=clamp(zoom*(e.deltaY>0?1.1:.9),.65,1.9);e.preventDefault();},{passive:false});view.addEventListener('contextmenu',e=>e.preventDefault());
$('#fire').addEventListener('pointerdown',e=>{audio();fireHeld=true;e.currentTarget.setPointerCapture(e.pointerId);});for(const n of['pointerup','pointercancel'])$('#fire').addEventListener(n,()=>fireHeld=false);
$('#bmine').onclick=()=>order({t:'mine'});$('#bnest').onclick=()=>order({t:'nest'});
const ray=new T.Raycaster,v2=new T.Vector2;
function aimPoint(){v2.set(ptr.x/innerWidth*2-1,1-ptr.y/innerHeight*2);ray.setFromCamera(v2,cam);const o=ray.ray.origin,d=ray.ray.direction,k=(me.y+1.4-o.y)/d.y;return[o.x+d.x*k,o.z+d.z*k];}
const face=(u,x,z,k=1)=>{const t=Math.atan2(-(x-u.x),-(z-u.z));let d=(t-u.a+9.42478)%6.28318-3.14159;u.a+=d*k;};

function control(dt){ // this player's own body: moved here so it never lags
  me.mv=0;me.flash-=dt;me.rec=Math.max(0,me.rec-dt*9);me.cd-=dt;if(me.dead){me.dead+=dt;me.fire=false;return;}
  let vx=0,vz=0,want=false;
  if(!menu&&hv){
    vx=(key.d||key.arrowright?1:0)-(key.a||key.arrowleft?1:0)+stick.x;vz=(key.s||key.arrowdown?1:0)-(key.w||key.arrowup?1:0)+stick.y;const l=hyp(vx,vz);if(l>1){vx/=l;vz/=l;}
    const v=(key.shift?14:11.5)*dt;if(vx||vz)step(me,vx*v,vz*v);
    if(touch){let b=null,bd=34;if(fireHeld)for(const u of crowd())if(!u.dead&&hostileTo(st(),me,u)){const d=hyp(u.x-me.x,u.z-me.z);if(d<bd&&sight(me,u)){bd=d;b=u;}}if(b)face(me,b.x,b.z,.5);else if(vx||vz)face(me,me.x+vx,me.z+vz,.3);want=fireHeld;}else{if(camAt){const[x,z]=aimPoint();if(Number.isFinite(x+z))face(me,x,z);}want=ptr.down||key[' '];}
  }
  me.fire=!!want;if(sim){sim.move('host',me.x,me.z,me.a,me.fire);return;}
  if(want&&me.cd<=0){const f=hv.me.rapid>0;me.cd=f?.075:.17;const a=me.a+rnd(-.035,.035);fired([me.x-Math.sin(a)*1.8,me.z-Math.cos(a)*1.8,a,me.team,-1]);me.rec=1;}
}

/* ---------- sparks and tracers, for show only ---------- */
function burst(x,y,z,col,n=8,v=7){for(let i=0;i<n&&sparks.length<230;i++)sparks.push({x,y,z,vx:rnd(-v,v),vy:rnd(1,v),vz:rnd(-v,v),t:rnd(.25,.6),c:col});}
function fired([x,z,a,team,id]){shots.push({x,z,y:height(x,z)+1.75,dx:-Math.sin(a),dz:-Math.cos(a),a,team,life:.75});const own=id===-1||sim&&id===hv?.uid,d=hyp(x-me.x,z-me.z);if(own)me.rec=1;else if(!sim){const u=others.get(id);if(u)u.rec=1;}if(d<45)bang(own?.15:.09*(1-d/50),1);}
const PAPER=[.94,.875,.68];
function effects(dt,list){
  for(const s of shots){for(let k=0;k<3&&s.life>0;k++){s.x+=s.dx*58*dt/3;s.z+=s.dz*58*dt/3;s.life-=dt/3;if(wall(s.x,s.z)||cover(s.x,s.z)){s.life=0;burst(s.x,s.y,s.z,PAPER,2,4);}else for(const u of list)if(!u.dead&&u.team!==s.team&&Math.abs(u.x-s.x)<1&&hyp(u.x-s.x,u.z-s.z)<1){s.life=0;break;}}s.y+=(height(s.x,s.z)+1.75-s.y)*.2;}
  shots=shots.filter(s=>s.life>0);for(const p of sparks){p.t-=dt;p.vy-=18*dt;p.x+=p.vx*dt;p.y+=p.vy*dt;p.z+=p.vz*dt;}sparks=sparks.filter(p=>p.t>0);
  for(const u of[...list,me]){u.vhp??=u.hp;if(u.hp<u.vhp-.5&&!u.dead){u.flash=.09;burst(u.x,u.y+1.6,u.z,PAPER,3,4);}u.vhp=u.hp;if(u.dead&&!u.vd){burst(u.x,u.y+1.4,u.z,GANG[u.team].col,12);if(hyp(u.x-me.x,u.z-me.z)<50)bang(.12,.5);}u.vd=!!u.dead;}
}

/* ---------- menus ---------- */
let sheetFn=null,sheetHtml='',locked=false;
function sheet(fn,lock,wide){menu=true;letGo();locked=!!lock;sheetFn=fn;sheetHtml='';$('#sheet').className='panel'+(wide?' wide':'');$('#modal').hidden=false;resheet();$('#sheet button')?.focus({preventScroll:true});}
function resheet(){if(!menu||!sheetFn)return;const h=sheetFn();if(h===null)return closeMenu();if(h===sheetHtml)return;sheetHtml=h;const s=$('#sheet'),y=s.scrollTop,f=document.activeElement?.dataset?.c;s.innerHTML=h;s.scrollTop=y;if(f)[...s.querySelectorAll('[data-c]')].find(b=>b.dataset.c===f)?.focus({preventScroll:true});}
function closeMenu(){$('#modal').hidden=true;menu=false;sheetFn=null;locked=false;}
$('#modal').onclick=e=>{if(e.target.id==='modal'){if(!locked)closeMenu();return;}const b=e.target.closest('button');if(!b)return;if('x'in b.dataset)return closeMenu();if(b.dataset.c){order(JSON.parse(b.dataset.c));if('k'in b.dataset)closeMenu();tHud=0;return;}const a={how:howTo,map:openMap,invite,sound(){muted=!muted;resheet();},copy(){navigator.clipboard?.writeText(link()).then(()=>b.textContent='Link copied',()=>b.textContent='Copy it from above');},share(){navigator.share?.({title:'For the Wear',text:'Come and take Durham',url:link()}).catch(()=>{});},
  title(){save();leaveRoom();toTitle();},takeover(){const s=lastSave;closeMenu();host(s);},'solo-old'(){solo(saved);},'solo-new'(){solo();howTo();},'host-old'(){host(saved);},'host-new'(){host();}}[b.dataset.u];a?.();};
const opt=(c,a,b,x,dis,o='')=>`<button data-c='${JSON.stringify(c)}' ${dis?'disabled':''} ${o}><span>${a}<small>${b}</small></span><em>${x}</em></button>`;
function turfSheet(i){sheet(()=>{
  const t=TF[i],s=hv.turf[i],G=hv.gang,cash=hv.cash,m=hv.me;if(m.down)return null;
  if(s.o===G)return`<h2>${t.name}</h2><p>${t.racket}, level ${s.l}. Pays ${gbp(income(i,s.l)*60)} a minute. ${s.g} of ${GUARD_CAP} on guard. You have ${gbp(cash)}.</p><div class="opts">`+
    opt({t:'upgrade',i},'Upgrade the racket',s.l>4?'Top level already':s.up>0?`Ready in ${s.up} seconds`:`Level ${s.l+1} pays ${gbp(income(i,s.l+1)*60)} a minute, takes ${upTime(s.l)} seconds`,s.l>4?'':gbp(upCost(s.l)),s.l>4||s.up>0||cash<upCost(s.l))+
    opt({t:'guard',i},'Post a guard','Guards fight off raids while you are away','£70',s.g>=GUARD_CAP||cash<70)+opt({t:'crew',i},'Recruit crew',`Follows you and shoots. ${m.crew} of ${m.crewMax}`,'£90',m.crew>=m.crewMax||cash<90)+
    opt({t:'turret',i},'Buy a turret',touch?'Holds a street on its own':'Holds a street on its own. Place it with F','£130',cash<130)+`<button data-u="map" ${mine()<2?'disabled':''}><span>Call a cab<small>Jump to any turf you hold</small></span><em>£15</em></button><button data-x>Back to the street</button></div>`;
  const p=price(i,s.o,s.g,s.l),hum=hv.human[s.o]>0&&s.o,who=s.o?'the '+GANG[s.o].name:'locals',tr=s.o&&hv.truce[pair(s.o,G)];
  return`<h2>${t.name}</h2><p>${t.racket}, run by ${who}. ${s.g} on guard. You have ${gbp(cash)}.${tr?` Truce for ${tr} more seconds.`:''}</p><div class="opts">`+
    (t.hq&&s.o?`<p>${hum?`This is their headquarters. Take it and half their cash is yours.`:`This is ${GANG[s.o].boss}'s front door. It is not for sale. Take it and the whole gang works for you.`}</p>`:hum?opt({t:'bid',i},'Make them an offer','They get a call and decide',gbp(p),cash<p,'data-k'):opt({t:'buy',i},'Make a deal',`Buy out ${s.o?GANG[s.o].boss:'the locals'}, nobody gets hurt`,gbp(p),cash<p,'data-k'))+
    (hum&&!tr?opt({t:'truce',g:s.o},'Offer a truce','Two minutes without a shot fired','Free',false,'data-k'):'')+opt({t:'fight',i},'Hostile takeover',tr?'This breaks the truce':'Clear the guards, then hold the ring to raise your banner','Free',false,'class="red" data-k')+`<button data-x>Walk away</button></div>`;});}
$('#act').onclick=()=>{if(playing&&!menu&&hv&&near.d<(hv.turf[near.i].o===hv.gang?12:26))turfSheet(near.i);};
function pauseMenu(){sheet(()=>`<h2>${net?'Room '+room:'Paused'}</h2>${net?'<p>The city keeps moving while you are in here.</p>':''}<div class="opts"><button class="red" data-x>Back to the street</button>${net?'<button data-u="invite">Players and invite link</button>':''}<button data-u="how">How to play</button><button data-u="sound">Sound: ${muted?'off':'on'}</button><button data-u="title">${net?(sim?'Save and close the room':'Leave the room'):'Save and quit to the poster'}</button></div>`);}
const link=()=>location.origin+location.pathname+'?room='+room;
function invite(){sheet(()=>{const G=hv?.gang;return`<h2>Get your friends in</h2><p>Send this link. They can join any time and pick your gang or a rival one.</p><p class="code">${room}</p><p class="url">${esc(link())}</p><div class="row"><button class="red" data-u="copy">Copy link</button>${navigator.share?'<button data-u="share">Share</button>':''}</div>
  <div class="who">${(hv?.pl||[]).map(p=>`<div><i style="background:${GANG[p.g].css}"></i><b>${esc(p.n)}</b><span>${p.id===pid?'You, ':''}${GANG[p.g].name}</span>${p.g!==G&&!hv.truce[pair(p.g,G)]?`<button data-c='${JSON.stringify({t:'truce',g:p.g})}'>Offer truce</button>`:''}</div>`).join('')}</div>${sim?'<p>The city runs in your browser, so keep this tab open while you play.</p>':''}<div class="opts"><button data-x>Back to the street</button></div>`;});}
$('#party').onclick=()=>{if(playing&&!menu)invite();};
function howTo(){sheet(()=>`<h2>How to play</h2><table>${touch?'<tr><td>Move</td><td>Drag anywhere on the street</td></tr><tr><td>Shoot</td><td>Hold Fire. It aims at whoever is closest</td></tr>':'<tr><td>Move</td><td>W A S D or arrows, Shift to run, wheel to zoom</td></tr><tr><td>Shoot</td><td>Aim with the mouse, hold left click or Space</td></tr><tr><td>Keys</td><td>E deal or manage turf, Q mine, F turret, M map, P menu</td></tr>'}
<tr><td>Take turf</td><td>Clear the guards and hold the ring for six seconds, or walk up and buy them out</td></tr><tr><td>Get paid</td><td>Each turf runs a racket. Step in the ring to empty the till, which fills in 90 seconds</td></tr><tr><td>Grow</td><td>Upgrade rackets, post guards, hire crew. Cabs jump between turfs you hold</td></tr><tr><td>Friends</td><td>Share a gang and you share cash and turf. Pick rival gangs and you rob each other, or agree a truce</td></tr><tr><td>Win</td><td>Hold all four headquarters. Beat a bot boss and the whole gang joins you</td></tr><tr><td>Pickups</td><td>R recruits, H health, F rapid fire, M mines, T turret</td></tr></table><div class="opts"><button class="red" data-x>Got it</button></div>`);}
let ringing=0;function phone(){const o=hv.offer,d=$('#deal');if(!o){d.hidden=true;ringing=0;return;}if(o.id!==ringing){ringing=o.id;d.innerHTML=`<h2>${esc(o.t)}</h2><p>${esc(o.s)}</p><div class="row"><button class="red" id="dy">${esc(o.y)}</button><button id="dn">Hang up</button></div><div class="t"><i></i></div>`;$('#dy').onclick=()=>order({t:'yes',id:o.id});$('#dn').onclick=()=>{order({t:'no',id:o.id});d.hidden=true;};}d.hidden=false;$('#deal .t i').style.width=o.left/o.total*100+'%';}

/* ---------- map ---------- */
const base=document.createElement('canvas');base.width=W;base.height=H;const colr=document.createElement('canvas');colr.width=W/2;colr.height=H/2;
{const g=base.getContext('2d');g.drawImage(groundImg,0,0,W,H);const d=g.getImageData(0,0,W,H),p=d.data;for(let i=0,k=0;i<p.length;i+=4,k++){const road=p[i]>122,wat=p[i+1]>128;const fr=walk[k>>3]>>(7-(k&7))&1;const c=wat&&!road?[34,34,92,255]:road?[240,223,174,255]:fr?[20,16,14,110]:[20,16,14,205];p[i]=c[0];p[i+1]=c[1];p[i+2]=c[2];p[i+3]=c[3];}g.putImageData(d,0,0);}
const idm=new Uint8Array(colr.width*colr.height);for(let r=0;r<colr.height;r++)for(let c=0;c<colr.width;c++){const x=c*2-L.hx,z=r*2-L.hy;let b=0,bd=1e9;for(const t of TF){const d=(t.x-x)**2+(t.z-z)**2;if(d<bd){bd=d;b=t.i;}}idm[r*colr.width+c]=b;}
const city2=document.createElement('canvas');city2.width=W;city2.height=H;
function drawMap(){const g=colr.getContext('2d'),d=g.createImageData(colr.width,colr.height);for(let i=0;i<idm.length;i++){const c=GANG[hv.turf[idm[i]].o].col;d.data[i*4]=c[0]*255;d.data[i*4+1]=c[1]*255;d.data[i*4+2]=c[2]*255;d.data[i*4+3]=255;}g.putImageData(d,0,0);const q=city2.getContext('2d');q.drawImage(colr,0,0,W,H);q.drawImage(base,0,0);}
function pin(g,x,y,i,r){const s=hv.turf[i];g.fillStyle='#14100e';g.beginPath();g.arc(x,y,r+3,0,7);g.fill();g.fillStyle='#f0dfae';g.beginPath();g.arc(x,y,r+1,0,7);g.fill();g.fillStyle=GANG[s.o].css;g.beginPath();g.arc(x,y,r-1,0,7);g.fill();if(TF[i].hq){g.fillStyle='#f0dfae';star(g,x,y,r*.7);}}
function star(g,x,y,r){g.beginPath();for(let i=0;i<10;i++){const a=i*Math.PI/5,q=i%2?r*.42:r;g.lineTo(x+Math.sin(a)*q,y-Math.cos(a)*q);}g.fill();}
function dot(g,x,y,r,t){g.fillStyle='#fff';g.beginPath();g.arc(x,y,r,0,7);g.fill();g.fillStyle=GANG[t].css;g.beginPath();g.arc(x,y,r*.66,0,7);g.fill();}
const mg=$('#minic').getContext('2d');
function mini(){const s=180,v=260;mg.fillStyle='#14100e';mg.fillRect(0,0,s,s);const k=s/v,x=me.x+L.hx-v/2,y=me.z+L.hy-v/2;mg.drawImage(city2,-x*k,-y*k,W*k,H*k);TF.forEach((t,i)=>{let a=(t.x-me.x)*k,b=(t.z-me.z)*k;const l=hyp(a,b);if(l>78){a*=78/l;b*=78/l;}if(l<78||l<260&&hv.turf[i].o!==0)pin(mg,90+a,90+b,i,l>78?4:8);});
  for(const p of hv.pl)if(p.id!==pid&&p.x!==null)dot(mg,90+clamp((p.x-me.x)*k,-76,76),90+clamp((p.z-me.z)*k,-76,76),6,p.g);
  mg.save();mg.translate(90,90);mg.rotate(-me.a);mg.fillStyle='#14100e';mg.beginPath();mg.moveTo(0,-12);mg.lineTo(9,9);mg.lineTo(-9,9);mg.fill();mg.fillStyle='#fff';mg.beginPath();mg.moveTo(0,-7);mg.lineTo(5,6);mg.lineTo(-5,6);mg.fill();mg.restore();}
let mapNote='';
function openMap(){mapNote='';sheet(()=>`<h2>Durham</h2><canvas id="mapc"></canvas><p id="mapt">${esc(mapNote||(mine()>1?'Tap a turf you hold to take a cab there for £15.':'Take another turf and cabs will run between them.'))}</p><div class="opts"><button data-x class="red">Back to the street</button></div>`,false,true);paintMap();}
function paintMap(){
  const c=$('#mapc');if(!c)return;c.width=W;c.height=H;const g=c.getContext('2d');g.drawImage(city2,0,0);const small=c.clientWidth<600,fs=small?34:22;
  g.textAlign='center';TF.forEach((t,i)=>{const x=t.x+L.hx,y=t.z+L.hy;pin(g,x,y,i,small?20:15);if(small&&!t.hq&&hv.turf[i].o!==hv.gang)return;g.font=fs+'px "Russo One",Impact,sans-serif';g.lineWidth=7;g.strokeStyle='#14100e';g.lineJoin='round';const ty=y+(small?56:42);g.strokeText(t.name,x,ty);g.fillStyle='#fbf1d3';g.fillText(t.name,x,ty);});
  for(const p of hv.pl)if(p.id!==pid&&p.x!==null)dot(g,p.x+L.hx,p.z+L.hy,small?18:12,p.g);
  g.save();g.translate(me.x+L.hx,me.z+L.hy);g.rotate(-me.a);g.fillStyle='#14100e';g.beginPath();g.moveTo(0,-26);g.lineTo(19,20);g.lineTo(-19,20);g.fill();g.fillStyle='#fff';g.beginPath();g.moveTo(0,-17);g.lineTo(12,14);g.lineTo(-12,14);g.fill();g.restore();
  c.onclick=e=>{const b=c.getBoundingClientRect(),x=(e.clientX-b.left)/b.width*W-L.hx,z=(e.clientY-b.top)/b.height*H-L.hy;let q=null,d=70;TF.forEach(t=>{const l=hyp(t.x-x,t.z-z);if(l<d){d=l;q=t;}});if(!q)return;const s=hv.turf[q.i];
    if(s.o===hv.gang){if(hv.cash<15)mapNote='A cab is £15 and you are short.';else{order({t:'cab',i:q.i});return closeMenu();}}
    else mapNote=`${q.name}: ${q.racket.toLowerCase()}, ${s.o?'held by the '+GANG[s.o].name:'run by locals'}, ${s.g} on guard. ${q.hq&&s.o?'Headquarters, not for sale.':'Price to buy out '+gbp(price(q.i,s.o,s.g,s.l))+'.'}`;
    $('#mapt').textContent=mapNote;};
}
$('#mini').onclick=()=>{if(playing&&!menu&&hv)openMap();};

/* ---------- saving: the browser that runs the city keeps it ---------- */
let saved=null;function save(){if(!sim||!hv)return;saved=sim.pack();try{localStorage.setItem('ftw:2',JSON.stringify(saved));}catch{}}
try{const s=JSON.parse(localStorage.getItem('ftw:2'));if(s?.v===2&&s.turf?.length===16)saved=s;}catch{}
document.addEventListener('visibilitychange',()=>{if(document.hidden&&playing){save();if(!net&&!menu)pauseMenu();}});

/* ---------- drawing ---------- */
const KS=1.12,INKc=[.078,.063,.055],CREAMc=[.94,.875,.68],WHITE=[1,1,1];const base4=new T.Matrix4,tmp=new T.Matrix4,loc=new T.Matrix4;
function tagNames(list){const on=new Set;for(const p of hv.pl){if(p.id===pid)continue;const u=list.find(u=>u.id===p.uid);if(!u)continue;on.add(p.id);let s=tags.get(p.id);
    if(!s){const c=document.createElement('canvas'),g=c.getContext('2d'),f='44px "Russo One",Impact,sans-serif';g.font=f;c.width=g.measureText(p.n).width+44;c.height=68;g.font=f;g.fillStyle='#14100e';g.beginPath();g.roundRect(0,0,c.width,68,16);g.fill();g.fillStyle=GANG[p.g].css;g.beginPath();g.roundRect(6,6,c.width-12,56,11);g.fill();g.fillStyle='#fff';g.textBaseline='middle';g.fillText(p.n,22,36);const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;s=new T.Sprite(new T.SpriteMaterial({map:t,depthTest:false}));s.scale.set(c.width/68*1.5,1.5,1);s.renderOrder=8;scene.add(s);tags.set(p.id,s);}
    s.visible=!u.dead;s.position.set(u.x,u.y+5.4,u.z);}
  for(const[id,s]of tags)if(!on.has(id)){scene.remove(s);tags.delete(id);}}
function place(p,x,y,z,a,c,s=1){Q.setFromEuler(E3.set(0,a,0));pool[p].put(M4.compose(P3.set(x,y,z),Q,S3.set(s,s,s)),c);}
function draw(dt,list){
  for(const k in pool)pool[k].start();
  for(const u of[...list,me]){
    const c=u.flash>0?WHITE:GANG[u.team].col,sh=u===me?CREAMc:u.kind==='player'?WHITE:INKc;
    if(u.kind==='turret'){if(u.dead)continue;place('nest',u.x,u.y-.1,u.z,u.a,c);place('gun',u.x+Math.sin(u.a)*u.rec*.3,u.y,u.z+Math.cos(u.a)*u.rec*.3,u.a,c);}
    else{
      u.ph+=u.mv*dt*(u===me?13:11);const sw=u.mv?Math.sin(u.ph)*.75:0,bob=u.mv?Math.abs(Math.cos(u.ph))*.12:Math.sin(time*2+u.ph)*.03,sc=KS*(u.kind==='boss'?1.35:u.kind==='player'?1.1:1);
      E3.set(u.dead?Math.min(1.5,u.dead*5):0,u.a,0,'YXZ');Q.setFromEuler(E3);E3.order='XYZ';base4.compose(P3.set(u.x,u.y+bob-(u.dead>1?(u.dead-1)*2:0)+(u.dead?.3:0),u.z),Q,S3.set(sc,sc,sc));
      pool.torso.put(base4,c);pool.head.put(base4,c);pool['hat'+u.team].put(base4,c);
      for(const s of[-1,1]){loc.makeRotationX(sw*s);loc.setPosition(s*.22,.95,0);pool.leg.put(tmp.multiplyMatrices(base4,loc),c);}
      loc.makeRotationX(u.rec*.12);loc.setPosition(0,-.02,u.rec*.16);pool.arms.put(tmp.multiplyMatrices(base4,loc),c);
      if(!u.dead)place('disc',u.x,u.y+.12,u.z,0,sh,u.kind==='player'?1.35:1);
    }
    if(!u.dead&&u.hp<u.max&&u!==me){const w=2.2,f=clamp(u.hp/u.max,0,1),yy=u.y+4.1;pool.barb.put(M4.compose(P3.set(u.x,yy,u.z),cam.quaternion,S3.set(w+.24,.5,1)),INKc);pool.barf.put(M4.compose(P3.set(u.x-w*(1-f)/2,yy,u.z),cam.quaternion,S3.set(w*f,.26,1)),u.team?GANG[u.team].col:CREAMc);}
  }
  TF.forEach((t,i)=>{const c=GANG[hv.turf[i].o].col;if(hyp(t.x-me.x,t.z-me.z)>170)return;place('poles',t.x,t.y-.1,t.z,Math.sin(time*1.1+i)*.05,c);place('cloth',t.x,t.y-.1,t.z,Math.sin(time*1.1+i)*.05,c);for(const q of t.cover)place('crate',q.x,q.y-.1,q.z,q.a,c);});
  if(hyp(TF[8].x-me.x,TF[8].z-me.z)<170)for(const s of stalls)place('stall',s.x,s.y,s.z,s.a,GANG[hv.turf[8].o].col);
  for(const m of hv.mines)place('mine',m[0],height(m[0],m[1]),m[1],0,GANG[hv.gang].col,1.3);
  tagNames(list);for(const s of sprites.values())s.position.y+=Math.sin(time*4)*dt*.6;
  for(const s of shots)place('shot',s.x,s.y,s.z,s.a,s.team===me.team?CREAMc:GANG[s.team].col);
  for(const p of sparks)place('spark',p.x,p.y,p.z,p.t*9,p.c,p.t*1.7);
  const tr=(time*34)%(rail.len+900);for(let i=0;i<7;i++){const d=tr-i*20.6;if(d>10&&d<rail.len-10){const p=railAt(d);place('carriage',p[0],L.railZ+.15,p[1],p[2],GANG[1].col);}}
  for(const k in pool)pool[k].end();
  const lx=me.x-Math.sin(me.a)*3.2,lz=me.z-Math.cos(me.a)*3.2;camAt??=new T.Vector3(lx,me.y,lz);const q=1-Math.exp(-dt*7);camAt.x+=(lx-camAt.x)*q;camAt.z+=(lz-camAt.z)*q;camAt.y+=(me.y-camAt.y)*q*.6;
  cam.position.set(camAt.x,camAt.y+36*zoom,camAt.z+25*zoom);cam.lookAt(camAt.x,camAt.y+1,camAt.z-.5);cam.updateMatrixWorld();
  U.uMe.value.set(me.x,me.y+1.5,me.z);U.uTime.value=time;R.render(scene,cam);
}

/* ---------- heads-up display ---------- */
let ht=0;const set=(e,v)=>{e=$(e);if(e.textContent!==v)e.textContent=v;};
function hud(dt){
  ht-=dt;if(ht>0)return;ht=.1;const G=hv.gang,m=hv.me;set('#cash',gbp(hv.cash));set('#income',gbp(rate()*60)+'/min');$('#hp i').style.width=clamp(me.hp/me.max*100,0,100)+'%';$('#hp i').style.background=GANG[G].css;
  set('#crew','Crew '+m.crew+'/'+m.crewMax);set('#turfn','Turf '+mine()+'/16');set('#nmine',''+m.mines);set('#nnest',''+m.nests);if(net)set('#party','Room '+room+' · '+hv.pl.length);
  const h=[1,2,3,4].filter(g=>g!==G).map(g=>{const t=hv.truce[pair(g,G)],o=hv.out[g];return`<span style="background:${GANG[o||g].css}" class="${o?'won':''}">${t&&!o?'Truce '+t:GANG[g].short}</span>`;}).join('');if($('#seals').dataset.h!==h){$('#seals').innerHTML=h;$('#seals').dataset.h=h;}
  near={i:0,d:1e9};TF.forEach((t,i)=>{const d=hyp(me.x-t.x,me.z-t.z);if(d<near.d)near={i,d};});
  const n=near,s=hv.turf[n.i],t=TF[n.i],b=$('#act'),show=!menu&&!m.down&&n.d<(s.o===G?12:26);b.hidden=!show;if(show)set('#act',(touch?'':'E: ')+(s.o===G?'Run '+t.name:t.hq&&s.o?'Size up '+t.name:'Talk business'));
  let goal,txt;const c=hv.con.find(c=>c[0]===n.i&&c[1]===G),atk=hv.con.find(c=>hv.turf[c[0]].o===G&&c[1]!==G),r=hv.raid;
  if(atk){goal=TF[atk[0]];txt=`The ${GANG[atk[1]].name} are taking ${goal.name}`;}
  else if(r&&hv.turf[r.i].o===G){goal=TF[r.i];txt=r.live?`Defend ${goal.name}`:`Raid on ${goal.name} in ${r.t}`;}
  else if(c&&n.d<10){goal=t;txt=c[3]&&(s.o||s.angry)?`Clear ${c[3]} guard${c[3]>1?'s':''}`:c[3]?'Deal with the locals or fight them':`Raising the banner ${Math.floor(c[2]*100)}%`;}
  else{let bd=1e9;TF.forEach((q,i)=>{const o=hv.turf[i].o;if(o===G)return;const d=hyp(q.x-me.x,q.z-me.z)*(q.hq&&o?1.6:1);if(d<bd){bd=d;goal=q;}});if(goal)txt=`${goal.hq&&hv.turf[goal.i].o===goal.home?GANG[goal.home].name+' HQ':'Take '+goal.name}, ${Math.round(hyp(goal.x-me.x,goal.z-me.z))} m`;else{goal=t;txt='Durham is yours';}}
  set('#goalt',txt);$('#arrow').style.transform=`rotate(${Math.atan2(goal.x-me.x,-(goal.z-me.z))}rad)`;
  const near2=hv.con.map(c=>({c,d:hyp(TF[c[0]].x-me.x,TF[c[0]].z-me.z)})).sort((a,b)=>a.d-b.d)[0]?.c;
  if(near2&&near2[2]>0){U.uProg.value.set(near2[0],near2[2]);U.uProgCol.value.set(...GANG[near2[1]].col);}else if(r?.live&&r.hold>0){U.uProg.value.set(r.i,r.hold);U.uProgCol.value.set(...GANG[r.g].col);}else U.uProg.value.set(-1,0);
  mini();
}

/* ---------- loop ---------- */
function run(dt){ // everything except drawing; also called from a worker timer when the host's tab is hidden
  const now=performance.now();
  if(net&&!sim){ // guest
    if(!joined){tHello-=dt;if(tHello<=0){tHello=1.5;net.send('host',net.hello,true);}if(now-lastHeard>14000){leaveRoom();toTitle(`Nobody is hosting room ${room}. Check the code, or ask for a new link.`);}return;}
    if(now-lastHeard>4000&&(tHello-=dt)<=0){tHello=2;net.send('host',net.hello,true);set('#party','Reconnecting');}if(now-lastHeard>22000)return lost('Lost touch with the host.');
  }
  if(!playing)return;
  if(menu&&sim&&!net)return;                                             // only solo games pause
  time+=dt;control(dt);
  if(sim){
    for(let d=dt;d>0;d-=.05)sim.tick(Math.min(.05,d));const{e,f}=sim.drain();
    for(const id of guests.keys()){const g=guests.get(id);if(now-g.last>15000){bye(id);continue;}const mine=sim.for(id,e);if(mine.length)net.send(id,{t:'e',e:mine},true);g.sh.push(...f);
      g.ts=(g.ts||0)-dt;if(g.ts<=0){g.ts=net.direct(id)?1/16:1/9;const s=sim.snap(id,g.sh);g.sh=[];if(s)net.send(id,{t:'s',...s});}
      g.th=(g.th||0)-dt;if(g.th<=0||mine.some(x=>x.t==='took'||x.t==='snd'&&x.k==='phone')){g.th=.25;net.send(id,{t:'h',h:sim.hud(id)},true);}
      g.tS=(g.tS??2)-dt;if(g.tS<=0){g.tS=20;net.send(id,{t:'S',S:sim.pack()},true);}}
    f.forEach(fired);sim.for('host',e).forEach(event);tHud-=dt;if(tHud<=0){tHud=T_HUD;pull();}tSave-=dt;if(tSave<=0){tSave=12;save();}
  }else{tIn-=dt;if(tIn<=0&&hv&&!me.dead){tIn=1/20;net.send('host',{t:'i',x:+me.x.toFixed(2),z:+me.z.toFixed(2),a:+me.a.toFixed(2),f:me.fire?1:0});}else if(me.dead&&tIn<=0){tIn=1;net.send('host',{t:'i',x:me.x,z:me.z,a:me.a,f:0});}interpolate(dt);}
}
let last=0;function frame(t){requestAnimationFrame(frame);const dt=Math.min(.25,(t-last)/1000||0);last=t;run(dt);if(!me||!hv||$('#hud').hidden)return;const list=crowd(),d=menu&&sim&&!net?0:Math.min(dt,.05);effects(d,list);draw(d,list);hud(dt);}
try{const wk=new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),50)'],{type:'text/javascript'})));let wt=0;wk.onmessage=()=>{const n=performance.now();if(document.hidden&&net)run(Math.min(.25,(n-wt)/1000));wt=n;last=n;if(!document.hidden)last=Math.max(0,Math.min(last,performance.now()));};}catch{}

/* ---------- the poster ---------- */
const rtc=!new URLSearchParams(location.search).has('relay');let gang=1,store={};try{store=JSON.parse(localStorage.getItem('ftw:me'))||{};}catch{}
$('#name').value=store.name||'';gang=store.gang||1;
function gangs(){$('#gangs').innerHTML=[1,2,3,4].map(g=>`<button type="button" data-g="${g}" aria-pressed="${g===gang}" style="--g:${GANG[g].css}">${GANG[g].name}</button>`).join('');}
$('#gangs').onclick=e=>{const b=e.target.closest('button');if(b){gang=+b.dataset.g;gangs();$(`#gangs [data-g="${gang}"]`).focus();}};
function profile(){const name=$('#name').value.replace(/\s+/g,' ').trim().slice(0,14)||'Nobody';try{localStorage.setItem('ftw:me',JSON.stringify({name:$('#name').value.trim(),gang}));}catch{}return{name,gang};}
const wanted=()=>(new URLSearchParams(location.search).get('room')||'').toUpperCase().replace(/[^A-Z]/g,'').slice(0,5);
function titleIdle(msg){$('#bar').hidden=true;$('#cancel').hidden=true;$('#wait').hidden=!msg;$('#wait').textContent=msg||'';$('#picks').hidden=false;const r=wanted();$('#code').value=r||$('#code').value;const inv=r.length===5;$('#jgo').className=inv?'red':'';$('#bhost').className=inv?'':'red';$('#picks').classList.toggle('invited',inv);gangs();}
const choose=k=>{audio();if(!saved)return k==='solo'?(solo(),howTo()):host();sheet(()=>`<h2>${k==='solo'?'Play solo':'Host a game'}</h2><p>You have a city saved here: ${saved.turf.filter(t=>t.o===gang).length} turfs held by the ${GANG[gang].name}.</p><div class="opts"><button class="red" data-u="${k}-old">Carry on with it</button><button data-u="${k}-new">Start a new city</button><button data-x>Back</button></div>`);};
$('#bsolo').onclick=()=>choose('solo');$('#bhost').onclick=()=>choose('host');$('#how').onclick=howTo;$('#cancel').onclick=()=>{leaveRoom();titleIdle();};
$('#jform').onsubmit=e=>{e.preventDefault();audio();const c=$('#code').value.toUpperCase().replace(/[^A-Z]/g,'');if(c.length!==5){$('#wait').hidden=false;$('#wait').textContent='A room code is five letters.';return;}join(c);};
{const c=document.createElement('canvas');c.width=c.height=160;const g=c.getContext('2d'),d=g.createImageData(160,160);for(let i=0;i<d.data.length;i+=4){const v=Math.random()**3*255;d.data[i]=d.data[i+1]=d.data[i+2]=255-v;d.data[i+3]=255;}g.putImageData(d,0,0);$('#grain').style.backgroundImage=`url(${c.toDataURL()})`;}
document.fonts?.load?.('20px "Russo One"').catch(()=>{});
titleIdle();requestAnimationFrame(frame);
if(new URLSearchParams(location.search).has('debug'))window.__game={get sim(){return sim;},get net(){return net;},get me(){return me;},get hv(){return hv;},get others(){return others;},get playing(){return playing;},get room(){return room;},get menu(){return menu;},w,key,order,closeMenu,openMap,turfSheet,invite,set fire(v){fireHeld=v;ptr.down=v;},set zoom(v){zoom=v;},R};
