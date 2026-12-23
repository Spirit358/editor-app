// For the Wear: a gangland turf war on the real map of Durham.
// Models and level data come from ../build (Blender). This file is the renderer and the game.
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

const $=s=>document.querySelector(s),rnd=(a,b)=>a+Math.random()*(b-a),pick=a=>a[Math.random()*a.length|0],
  clamp=(v,a,b)=>v<a?a:v>b?b:v,hyp=Math.hypot,gbp=n=>'£'+Math.floor(n).toLocaleString('en-GB');
const touch=matchMedia('(pointer:coarse)').matches;if(touch)document.body.classList.add('touch');

/* ---------- people and places ---------- */
const GANG=[
  {name:'Locals',col:[.72,.60,.40],css:'#b89b6a'},
  {name:'Your lot',col:[.72,.12,.09],css:'#b51f19'},
  {name:'Bailey Boys',short:'Bailey',col:[.17,.27,.72],css:'#2b45b8',boss:'Rupert Vane'},
  {name:'Claypath Firm',short:'Claypath',col:[.88,.66,.10],css:'#c08d0c',boss:'Big Maureen'},
  {name:'Elvet Mob',short:'Elvet',col:[.13,.48,.24],css:'#217a3d',boss:'The Beak'}];
const RACKET=['Allotment stills','The bookies','Lock-in at the pub','Knock-off tellies','Student lets','Boat club raffle','Taxi rank','Shopping centre skims',
  'Market stalls','Late-night takeaways','Riverside warehouse','Gown hire','College wine cellars','Court favours','Essay mill','Hotel poker night'];
const INCOME=[2,2.2,2,1.8,1.6,1.4,2.2,2.6,3.4,3,2,4,2.2,3,2.4,2];

/* ---------- loading ---------- */
const files=['level.json','ground.jpg','walk.bin.json','height.bin.json','kit.glb.json','city.glb.json'],APPROX=3911167;let got=0;
async function grab(f){
  const r=await fetch('assets/'+f);if(!r.ok)throw Error(f+' '+r.status);
  const rd=r.body.getReader(),parts=[];for(;;){const{done,value}=await rd.read();if(done)break;parts.push(value);got+=value.length;$('#bar i').style.width=Math.min(100,got/APPROX*100)+'%';}
  const b=new Blob(parts);if(!/\.(glb|bin)\.json$/.test(f))return b;            // binary files are gzip + base64 in JSON
  const s=atob(JSON.parse(await b.text())),u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);
  return new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).blob();
}
let L,walk,hgt,W,H,groundImg,kit,city;
try{
  const b=await Promise.all(files.map(grab));
  L=JSON.parse(await b[0].text());groundImg=await createImageBitmap(b[1]);walk=new Uint8Array(await b[2].arrayBuffer());hgt=new Uint16Array(await b[3].arrayBuffer());
  const gl=new GLTFLoader();kit=(await gl.parseAsync(await b[4].arrayBuffer(),'')).scene;city=(await gl.parseAsync(await b[5].arrayBuffer(),'')).scene;
}catch(e){$('#play').textContent='Could not load Durham';throw e;}
W=L.hx*2;H=L.hy*2;
const TF=L.turf.map((t,i)=>({i,name:t.name,x:t.x,z:-t.y,hq:t.hq,home:t.owner,racket:RACKET[i],inc:INCOME[i]}));
TF.forEach(t=>t.y=0);

/* ---------- ground truth: walkability and height ---------- */
const free=(x,z)=>{const c=x+L.hx|0,r=z+L.hy|0;if(c<0||r<0||c>=W||r>=H)return false;const i=r*W+c;return(walk[i>>3]>>(7-(i&7))&1)===1;};
function terrain(x,z){
  const a=clamp((x+L.hx)/W*(L.nx-1),0,L.nx-1.001),b=clamp((L.hy-z)/H*(L.ny-1),0,L.ny-1.001),i=a|0,j=b|0,u=a-i,v=b-j,k=j*L.nx+i;
  const p=hgt[k],q=hgt[k+1],r=hgt[k+L.nx],s=hgt[k+L.nx+1];return(u>v?p+(q-p)*u+(s-q)*v:p+(s-r)*u+(r-p)*v)/100;
}
for(const b of L.bridges){b.q=b.p.map(p=>[p[0],-p[1]]);b.len=0;b.c=[Math.min(...b.q.map(p=>p[0]))-b.w,Math.max(...b.q.map(p=>p[0]))+b.w,Math.min(...b.q.map(p=>p[1]))-b.w,Math.max(...b.q.map(p=>p[1]))+b.w];b.s=b.q.slice(1).map((p,i)=>{const l=hyp(p[0]-b.q[i][0],p[1]-b.q[i][1]),o=b.len;b.len+=l;return{a:b.q[i],b:p,l,o};});}
function height(x,z){
  let h=terrain(x,z);
  for(const b of L.bridges){if(x<b.c[0]||x>b.c[1]||z<b.c[2]||z>b.c[3])continue;
    for(const s of b.s){const dx=(s.b[0]-s.a[0])/s.l,dz=(s.b[1]-s.a[1])/s.l,t=(x-s.a[0])*dx+(z-s.a[1])*dz,d=Math.abs((x-s.a[0])*dz-(z-s.a[1])*dx);
      if(t>=-.5&&t<=s.l+.5&&d<b.w/2+.8)h=Math.max(h,b.h[0]+(b.h[1]-b.h[0])*(s.o+t)/b.len);}}
  return h;
}
const wall=(x,z)=>!free(x,z)&&terrain(x,z)>L.water+.9;          // water never stops a bullet
function sight(a,b){const d=hyp(b.x-a.x,b.z-a.z),n=Math.ceil(d);for(let i=1;i<n;i++)if(wall(a.x+(b.x-a.x)*i/n,a.z+(b.z-a.z)*i/n))return false;return true;}
TF.forEach(t=>t.y=height(t.x,t.z));
// distance fields to each banner on a 2 m grid, built when first needed
const GW=W>>1,GH=H>>1,open2=new Uint8Array(GW*GH);
for(let r=0;r<GH;r++)for(let c=0;c<GW;c++){const x=c*2-L.hx,z=r*2-L.hy;open2[r*GW+c]=free(x+.5,z+.5)+free(x+1.5,z+.5)+free(x+.5,z+1.5)+free(x+1.5,z+1.5)>2?1:0;}
const fields=[];
function field(i){
  if(fields[i])return fields[i];const d=new Uint16Array(GW*GH).fill(65535),q=new Int32Array(GW*GH);let a=0,b=0;
  const s=((TF[i].z+L.hy)>>1)*GW+((TF[i].x+L.hx)>>1);d[s]=0;q[b++]=s;
  while(a<b){const k=q[a++],n=d[k]+1;for(const o of[1,-1,GW,-GW]){const m=k+o;if(m>=0&&m<d.length&&open2[m]&&d[m]===65535){d[m]=n;q[b++]=m;}}}
  return fields[i]=d;
}
function follow(i,x,z){ // unit vector towards banner i
  const f=field(i),c=(x+L.hx)>>1,r=(z+L.hy)>>1;let best=1e9,bx=0,bz=0;
  for(let j=-1;j<2;j++)for(let k=-1;k<2;k++){if(!j&&!k)continue;const m=(r+j)*GW+c+k;let v=f[m]??65535;if(j&&k&&(f[r*GW+c+k]===65535||f[(r+j)*GW+c]===65535))v=65535;if(v<best){best=v;bx=k;bz=j;}}
  const l=hyp(bx,bz)||1;return[bx/l,bz/l,best];
}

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
const NP=90,pool={torso:new Pool(geo.torso,NP,chMat,true),head:new Pool(geo.head,NP,chMat,true),leg:new Pool(geo.leg,NP*2,chMat,true),arms:new Pool(geo.arms,NP,chMat,true),nest:new Pool(geo.nest,20),gun:new Pool(geo.gun,20,chMat,true),mine:new Pool(geo.mine,30),crate:new Pool(geo.crate,60),stall:new Pool(geo.stall,10),carriage:new Pool(geo.carriage,8),poles:new Pool(geo.poles,16),cloth:new Pool(geo.cloth,16)};
for(let i=0;i<5;i++)pool['hat'+i]=new Pool(geo['hat'+i],NP,chMat,true);
const flat=(o={})=>new T.ShaderMaterial({vertexShader:`varying vec3 c;void main(){c=instanceColor;gl_Position=projectionMatrix*viewMatrix*instanceMatrix*vec4(position,1.);}`,fragmentShader:`varying vec3 c;void main(){gl_FragColor=vec4(c,1.);}`,...o});
pool.shot=new Pool(new T.BoxGeometry(.22,.22,1.7),160,flat());pool.spark=new Pool(new T.OctahedronGeometry(.34),240,flat());
pool.disc=new Pool(new T.CircleGeometry(.85,18).rotateX(-Math.PI/2),NP+30,flat({polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-6}));pool.disc.m.renderOrder=1;
pool.barb=new Pool(new T.PlaneGeometry(1,1),NP,flat({depthTest:false}));pool.barf=new Pool(new T.PlaneGeometry(1,1),NP,flat({depthTest:false}));pool.barb.m.renderOrder=5;pool.barf.m.renderOrder=6;
const DROP={R:['#b51f19','Two lads join you'],H:['#217a3d','Patched up'],F:['#c08d0c','Rapid fire'],M:['#22225c','Two mines'],T:['#5a3a20','A turret']},dropMat={};
for(const k in DROP){const c=document.createElement('canvas');c.width=c.height=128;const g=c.getContext('2d');g.fillStyle='#14100e';g.beginPath();g.arc(64,64,62,0,7);g.fill();g.fillStyle='#f0dfae';g.beginPath();g.arc(64,64,54,0,7);g.fill();g.fillStyle=DROP[k][0];g.beginPath();g.arc(64,64,46,0,7);g.fill();g.fillStyle='#f0dfae';g.font='66px "Russo One",Impact,sans-serif';g.textAlign='center';g.textBaseline='middle';g.fillText(k,64,68);const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;dropMat[k]=new T.SpriteMaterial({map:t});}
// banners stand north of the ring centre; crates give cover
TF.forEach(t=>{t.cover=[];for(let i=0;i<40&&t.cover.length<3;i++){const a=rnd(0,6.28),r=rnd(6,15),x=t.x+Math.sin(a)*r,z=t.z+Math.cos(a)*r;if(free(x,z)&&free(x+1.5,z)&&free(x-1.5,z)&&free(x,z+1.5)&&free(x,z-1.5))t.cover.push({x,z,y:height(x,z),a});}});
const stalls=[];for(let i=0;i<60&&stalls.length<6;i++){const t=TF[8],a=i*.9,r=rnd(13,24),x=t.x+Math.sin(a)*r,z=t.z+Math.cos(a)*r;if(free(x,z)&&free(x+2,z)&&free(x-2,z)&&stalls.every(s=>hyp(s.x-x,s.z-z)>6))stalls.push({x,z,y:height(x,z),a});}
const rail={p:L.rail.map(p=>[p[0],-p[1]]),len:0};rail.s=rail.p.slice(1).map((p,i)=>{const a=rail.p[i],l=hyp(p[0]-a[0],p[1]-a[1]),o=rail.len;rail.len+=l;return{a,b:p,l,o};});
const railAt=d=>{const s=rail.s.find(s=>d<=s.o+s.l)||rail.s.at(-1),k=(d-s.o)/s.l;return[s.a[0]+(s.b[0]-s.a[0])*k,s.a[1]+(s.b[1]-s.a[1])*k,Math.atan2(-(s.b[0]-s.a[0]),-(s.b[1]-s.a[1]))];};

/* ---------- sound ---------- */
let AC,noise;function audio(){if(AC){AC.resume?.();return;}try{AC=new(window.AudioContext||webkitAudioContext);noise=AC.createBuffer(1,AC.sampleRate*.4,AC.sampleRate);const d=noise.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*(1-i/d.length)**3;}catch{}}
let muted=false;const env=(g,v,t)=>{g.gain.setValueAtTime(v,AC.currentTime);g.gain.exponentialRampToValueAtTime(.0001,AC.currentTime+t);g.connect(AC.destination);};
function bang(v=.16,r=1){if(!AC||muted)return;const s=AC.createBufferSource(),g=AC.createGain(),f=AC.createBiquadFilter();s.buffer=noise;s.playbackRate.value=r*rnd(.9,1.1);f.type='lowpass';f.frequency.value=2400*r;s.connect(f).connect(g);env(g,v,.16);s.start();}
function brass(notes,gap=.13){if(!AC||muted)return;notes.forEach((n,i)=>{for(const k of[1,1.005,.5]){const o=AC.createOscillator(),g=AC.createGain(),t=AC.currentTime+i*gap;o.type='sawtooth';o.frequency.value=n*k;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.05,t+.03);g.gain.exponentialRampToValueAtTime(.0001,t+.42);o.connect(g).connect(AC.destination);o.start(t);o.stop(t+.45);}});}
const blip=(f=660)=>brass([f],0);

/* ---------- state ---------- */
let S,units,shots,sparks,drops,mines,trail,me,mode='title',contest=null,offer=null,near=null,nextOffer,nextRaid,time=0,downT=0;
function fresh(){return{cash:300,crew:2,mines:2,nests:1,won:[],truce:[0,0,0,0,0],heatOff:0,kos:0,turf:TF.map(t=>({o:t.home,g:t.hq&&t.home>1?11:t.home>1?5:t.home===1?3:3,l:t.hq?2:1,till:0,up:0,re:0})),at:null,rapid:0};}
const ts=i=>S.turf[i],mine=()=>S.turf.filter(t=>t.o===1).length;
function begin(s){
  S=s;units=[];shots=[];sparks=[];drops=[];mines=[];trail=[];contest=null;offer=null;raid=null;scene.children.filter(o=>o.isSprite).forEach(o=>scene.remove(o));
  const h=TF[0],p=S.at&&free(...S.at)?S.at:[h.x,h.z+5];me=unit('player',1,p[0],p[1],100);for(let i=0;i<S.crew;i++)addCrew();
  near={i:0,d:9};nextOffer=28;nextRaid=70;TF.forEach(t=>t.live=false);paint();mode='play';$('#title').hidden=true;$('#hud').hidden=false;audio();brass([196,262,330]);
}
function unit(kind,team,x,z,hp,turf=-1){const u={kind,team,x,z,y:height(x,z),a:rnd(0,6.28),hp,max:hp,cd:rnd(.3,1.2),turf,ph:rnd(0,6),mv:0,flash:0,rec:0,wx:x,wz:z,wt:0,st:0};units.push(u);return u;}
const crew=()=>units.filter(u=>u.kind==='crew'&&!u.dead);
function spot(x,z,r0,r1){for(let i=0;i<30;i++){const a=rnd(0,6.28),r=rnd(r0,r1),X=x+Math.sin(a)*r,Z=z+Math.cos(a)*r;if(free(X,Z)&&sight({x,z},{x:X,z:Z}))return[X,Z];}return[x,z];}
function addCrew(){const p=spot(me.x,me.z,1.5,4);return unit('crew',1,p[0],p[1],45);}
function paint(){TF.forEach((t,i)=>turfCol[i].set(...GANG[ts(i).o].col));drawMap();}
function toast(s,bad){const d=document.createElement('div');d.textContent=s;if(bad)d.className='bad';const b=$('#toasts');b.append(d);while(b.children.length>3)b.firstChild.remove();setTimeout(()=>d.remove(),4200);}
function shout(s,col='#b51f19'){const b=$('#big');b.replaceChildren();const d=document.createElement('div');d.textContent=s;d.style.background=col;b.style.setProperty('--c',col);b.append(d);b.classList.remove('on');void b.offsetWidth;b.classList.add('on');}
const income=i=>TF[i].inc*(1+.6*(ts(i).l-1)),tillMax=i=>income(i)*90,upCost=i=>180*ts(i).l*ts(i).l,rate=()=>S.turf.reduce((a,t,i)=>a+(t.o===1?income(i):0),0);
const hostile=(a,b)=>{if(a.team===b.team)return false;if(!a.team||!b.team){const l=a.team?b:a;return S.turf[l.turf]?.angry>0;}if(a.team===1||b.team===1)return S.truce[a.team===1?b.team:a.team]<=0;return false;};
const price=i=>Math.round((TF[i].inc*130+ts(i).l*90+ts(i).g*45)*(ts(i).o>1?1.7:1)/10)*10;

/* ---------- input ---------- */
const key={},ptr={x:innerWidth/2,y:innerHeight/2,down:false};
addEventListener('keydown',e=>{if(e.repeat)return;const k=e.key.toLowerCase();key[k]=true;if(k.startsWith('arrow')||k===' ')if(mode==='play')e.preventDefault();
  if(mode==='play'){if(k==='e')$('#act').click();if(k==='q')dropMine();if(k==='f')dropNest();if(k==='m')openMap();if(k==='p'||k==='escape')pauseMenu();if(k==='y'&&offer)offer.yes();if(k==='n'&&offer)closeOffer();}
  else if(mode==='menu'&&(k==='escape'||k==='m'||k==='p'))closeMenu();});
addEventListener('keyup',e=>key[e.key.toLowerCase()]=false);addEventListener('blur',()=>{for(const k in key)key[k]=false;ptr.down=false;stick.x=stick.y=0;fireHeld=false;});
const view=$('#view'),stick={x:0,y:0,id:null};let fireHeld=false;
view.addEventListener('pointermove',e=>{if(e.pointerType==='touch'){if(e.pointerId===stick.id)moveStick(e);}else{ptr.x=e.clientX;ptr.y=e.clientY;}});
view.addEventListener('pointerdown',e=>{audio();if(e.pointerType==='touch'){if(stick.id===null){stick.id=e.pointerId;stick.ox=e.clientX;stick.oy=e.clientY;view.setPointerCapture(e.pointerId);}}else if(e.button===0){ptr.x=e.clientX;ptr.y=e.clientY;ptr.down=true;}});
function moveStick(e){const dx=e.clientX-stick.ox,dy=e.clientY-stick.oy,l=hyp(dx,dy),k=Math.min(1,l/48);stick.x=l>6?dx/l*k:0;stick.y=l>6?dy/l*k:0;$('#stick i').style.transform=`translate(${stick.x*36}px,${stick.y*36}px)`;}
const endPtr=e=>{if(e.pointerId===stick.id){stick.id=null;stick.x=stick.y=0;$('#stick i').style.transform='';}if(e.pointerType!=='touch')ptr.down=false;};addEventListener('pointerup',endPtr);addEventListener('pointercancel',endPtr);
view.addEventListener('wheel',e=>{zoom=clamp(zoom*(e.deltaY>0?1.1:.9),.65,1.9);e.preventDefault();},{passive:false});view.addEventListener('contextmenu',e=>e.preventDefault());
$('#fire').addEventListener('pointerdown',e=>{audio();fireHeld=true;e.currentTarget.setPointerCapture(e.pointerId);});for(const n of['pointerup','pointercancel'])$('#fire').addEventListener(n,()=>fireHeld=false);
const ray=new T.Raycaster,v2=new T.Vector2;
function aimPoint(){v2.set(ptr.x/innerWidth*2-1,1-ptr.y/innerHeight*2);ray.setFromCamera(v2,cam);const o=ray.ray.origin,d=ray.ray.direction,k=(me.y+1.4-o.y)/d.y;return[o.x+d.x*k,o.z+d.z*k];}

/* ---------- combat ---------- */
function step(u,dx,dz){const r=.45;let ok=false;if(dx&&free(u.x+dx+Math.sign(dx)*r,u.z)){u.x+=dx;ok=true;}if(dz&&free(u.x,u.z+dz+Math.sign(dz)*r)){u.z+=dz;ok=true;}u.y+=(height(u.x,u.z)-u.y)*.35;u.mv=1;return ok;}
function go(u,x,z,v,dt){const d=hyp(x-u.x,z-u.z);if(d<.3)return true;const ok=step(u,(x-u.x)/d*Math.min(v*dt,d),(z-u.z)/d*Math.min(v*dt,d));u.st=ok?0:u.st+dt;return false;}
const face=(u,x,z,k=1)=>{const t=Math.atan2(-(x-u.x),-(z-u.z));let d=(t-u.a+9.42478)%6.28318-3.14159;u.a+=d*k;};
function shoot(u,spread,dmg){const a=u.a+rnd(-spread,spread),dx=-Math.sin(a),dz=-Math.cos(a);shots.push({x:u.x+dx*1.8,z:u.z+dz*1.8,y:u.y+1.75,dx,dz,a,life:.75,team:u.team,dmg,src:u});u.rec=1;const d=hyp(u.x-me.x,u.z-me.z);if(d<45)bang(u===me?.15:.09*(1-d/50),u.kind==='turret'?.7:1);}
function burst(x,y,z,col,n=8,v=7){for(let i=0;i<n&&sparks.length<230;i++)sparks.push({x,y,z,vx:rnd(-v,v),vy:rnd(1,v),vz:rnd(-v,v),t:rnd(.25,.6),c:col});}
function hurt(u,d,src){
  if(u.dead)return;u.hp-=d;u.flash=.09;burst(u.x,u.y+1.6,u.z,[.94,.875,.68],3,4);if(u.turf>=0&&src&&src.team===1)S.turf[u.turf].angry=20;
  if(u.hp>0)return;u.dead=.001;burst(u.x,u.y+1.4,u.z,GANG[u.team].col,12);bang(.12,.5);
  if(u===me)return down();
  if(u.kind==='crew'){S.crew=crew().length;toast('You lost one of the crew',true);}
  if((u.kind==='guard'||u.kind==='boss'||u.kind==='nestguard')&&S.turf[u.turf].o===u.team)S.turf[u.turf].g=Math.max(0,S.turf[u.turf].g-1);
  if(u.team!==1&&src?.team===1){S.kos++;const m=u.kind==='boss'?400:u.team?Math.round(rnd(12,30)):8;S.cash+=m;if(u.kind==='boss'){toast(GANG[u.team].boss+' is down: '+gbp(m));drop('R',u.x,u.z);drop('T',u.x+2,u.z);}else if(Math.random()<.3)drop(pick(['R','H','H','F','M','T']),u.x,u.z);}
}
function drop(k,x,z){const s=new T.Sprite(dropMat[k]);s.scale.set(2.3,2.3,1);s.position.set(x,height(x,z)+1.7,z);scene.add(s);drops.push({k,x,z,s,t:40});}
function down(){mode='down';downT=4;const l=Math.floor(S.cash*.15);S.cash-=l;S.crew=Math.ceil(crew().length/2);shout('Off to the infirmary','#22225c');toast(`You lost ${gbp(l)} and half the crew`,true);brass([220,196,147],.2);contest=null;}
function revive(){
  let i=S.turf.findIndex(t=>t.o===1);if(i<0){i=0;Object.assign(ts(0),{o:1,g:3,l:1});toast('The Viaduct never forgets its own. Start again.');paint();}
  units=[];TF.forEach(t=>t.live=false);if(raid?.live)raid=null;me=unit('player',1,TF[i].x,TF[i].z+5,100);trail=[];for(let k=0;k<S.crew;k++)addCrew();mode='play';
}
function dropMine(){if(mode!=='play')return;if(S.mines<1)return toast('No mines left. Crates and calls bring more.');S.mines--;mines.push({x:me.x,z:me.z,y:me.y,arm:1});blip(330);}
function dropNest(){if(mode!=='play')return;if(S.nests<1)return toast('No turrets left');S.nests--;const u=unit('turret',1,me.x-Math.sin(me.a)*2.4,me.z-Math.cos(me.a)*2.4,140);if(!free(u.x,u.z)){u.x=me.x;u.z=me.z;}blip(294);}
$('#bmine').onclick=dropMine;$('#bnest').onclick=dropNest;

/* ---------- turf ---------- */
function wake(i){const t=TF[i],s=ts(i);t.live=true;if(s.o===1&&!s.g)return;
  for(let k=0;k<s.g;k++){const p=spot(t.x,t.z,5,17);if(t.hq&&s.o>1&&k===0)unit('boss',s.o,p[0],p[1],340,i);else if(t.hq&&s.o>1&&k<3){const u=unit('nestguard',s.o,p[0],p[1],80,i);u.nest=true;}else unit('guard',s.o,p[0],p[1],s.o===0?30:50,i);}}
function sleep(i){TF[i].live=false;units=units.filter(u=>u.turf!==i||u.kind==='raider');}
function capture(i,by){
  const s=ts(i),old=s.o,t=TF[i];s.angry=0;s.o=by;s.till=0;s.up=0;s.g=by===1?1:3;units.forEach(u=>{if(u.turf===i&&u.team!==by&&!u.dead)u.dead=.001;});
  if(by===1){
    const loot=Math.round(60+income(i)*20);S.cash+=loot;shout(t.name+' is yours');brass([262,330,392,523]);toast(`${t.racket} now pays you. ${gbp(loot)} in the drawer.`);
    burst(t.x,t.y+6,t.z,GANG[1].col,30,11);if(!t.hq)drop('R',t.x+3,t.z+3);
    if(TF.some(q=>q.hq&&q.home===old&&q.i===i)&&!S.won.includes(old)){
      S.won.push(old);S.turf.forEach((q,k)=>{if(q.o===old){q.o=1;q.g=Math.max(2,q.g);if(TF[k].live)sleep(k);}});for(let k=0;k<3&&crew().length<8;k++)addCrew();S.crew=crew().length;
      setTimeout(()=>shout(`The ${GANG[old].name} work for you now`,GANG[old].css),2300);
      if(S.won.length===3)setTimeout(win,5200);
    }
  }else if(old===1){toast(`The ${GANG[by].name} took ${t.name}`,true);shout('Lost '+t.name,GANG[by].css);brass([220,175,147]);}
  if(t.live){sleep(i);wake(i);}paint();save();
}
function win(){openSheet(`<h2>Durham is yours</h2><p>From the Viaduct to the Bailey, every gang in the city answers to you. ${mine()} turfs, ${gbp(S.cash)}, ${S.kos} people sent home early.</p><div class="opts"><button class="red" data-x>Keep running the city</button></div>`);}
let raid=null;
function startRaid(){
  const live=[2,3,4].filter(g=>!S.won.includes(g)&&S.truce[g]<=0&&S.turf.some(t=>t.o===g));if(!live.length)return;const g=pick(live);
  let best=-1,bs=1e9;TF.forEach((t,i)=>{const s=ts(i);if(s.o===g||(t.hq&&s.o>1)||s.o>1&&Math.random()<.7)return;const d=Math.min(...TF.filter((q,k)=>ts(k).o===g).map(q=>hyp(q.x-t.x,q.z-t.z)));const w=d*rnd(.6,1.5)*(s.o===1?.8:1);if(w<bs){bs=w;best=i;}});
  if(best<0)return;if(ts(best).o===1&&S.heatOff>0)return;
  const n=clamp(2+Math.floor(time/200)+(Math.random()*2|0),2,6);raid={g,i:best,n,t:ts(best).o===1?26:10,live:false};
  if(ts(best).o===1){toast(`The ${GANG[g].name} are coming for ${TF[best].name}. ${raid.t} seconds.`,true);brass([196,185,196],.16);}
}
function tickRaid(dt){
  if(!raid)return;const r=raid,t=TF[r.i],s=ts(r.i),dist=hyp(me.x-t.x,me.z-t.z);
  if(!r.live){r.t-=dt;if(r.t>0)return;
    if(dist<95){const f=field(r.i),c=[];for(let k=0;k<4000&&c.length<r.n;k++){const x=t.x+rnd(-75,75),z=t.z+rnd(-75,75),d=f[((z+L.hy)>>1)*GW+((x+L.hx)>>1)];if(d>24&&d<50&&hyp(x-me.x,z-me.z)>26)c.push([x,z]);}
      if(!c.length)return raid=null;c.forEach(p=>unit('raider',r.g,p[0],p[1],36,r.i));r.live=true;r.hold=0;if(!t.live)wake(r.i);return;}
    const was=s.o,atk=r.n*rnd(.6,1.4),def=s.g*rnd(.6,1.3)+(t.hq?2:0);raid=null;if(s.o===r.g)return;
    if(atk>def)capture(r.i,r.g);else{s.g=Math.max(0,s.g-1);if(was===1)toast(`Your lads held ${t.name}`);}return;}
  const rs=units.filter(u=>u.kind==='raider'&&!u.dead);if(!rs.length){raid=null;if(s.o===1){toast('Raid seen off: '+gbp(80));S.cash+=80;}return;}
  if(dist>150){units=units.filter(u=>u.kind!=='raider');r.live=false;r.t=0;return;}
  const inr=rs.filter(u=>hyp(u.x-t.x,u.z-t.z)<10).length,defs=units.some(u=>u.team===s.o&&!u.dead&&hyp(u.x-t.x,u.z-t.z)<11);
  r.hold=inr&&!defs?r.hold+dt:Math.max(0,r.hold-dt);if(r.hold>7){raid=null;units.forEach(u=>{if(u.kind==='raider')u.kind='guard';});const g=r.g;capture(r.i,g);}
}
function tickTurf(dt){
  let n=null,nd=1e9;TF.forEach((t,i)=>{const s=ts(i),d=hyp(me.x-t.x,me.z-t.z);if(d<nd){nd=d;n=i;}
    if(!t.live&&d<92)wake(i);else if(t.live&&d>125&&!(raid?.live&&raid.i===i))sleep(i);
    if(s.angry>0)s.angry-=dt;if(s.o===1)s.till=Math.min(tillMax(i),s.till+income(i)*dt);
    if(s.up>0){s.up-=dt;if(s.up<=0){s.l++;s.up=0;toast(`${t.racket} is now level ${s.l}`);blip(784);}}
    if(s.o!==1&&!s.angry){s.re+=dt;const cap=t.hq?11:s.o>1?5:3;if(s.re>45){s.re=0;if(s.g<cap&&!t.live)s.g++;}}});
  near={i:n,d:nd};const t=TF[n],s=ts(n),inR=nd<10&&mode==='play';let prog=-1;
  if(s.o===1){if(inR&&s.till>=15){const g=Math.floor(s.till);S.cash+=g;s.till=0;toast(`Collected ${gbp(g)} from ${t.racket.toLowerCase()}`);blip(587);}contest=null;}
  else if(inR&&S.truce[s.o]<=0||contest?.i===n&&contest.p>0){
    if(!contest||contest.i!==n)contest={i:n,p:0};
    const foes=units.filter(u=>u.turf===n&&u.team===s.o&&!u.dead&&hyp(u.x-t.x,u.z-t.z)<24).length;contest.foes=foes;
    if(inR&&(key.r||fighting(n)||!foes)){if(!s.o)s.angry=20;if(!foes)contest.p+=dt/6*(1+crew().length*.12);}else contest.p-=dt/5;
    if(contest.p<=0){contest.p=0;if(!inR)contest=null;}if(contest?.p>=1){contest=null;capture(n,1);}
  }else contest=null;
  if(contest){prog=n;U.uProg.value.set(n,contest.p);U.uProgCol.value.set(...GANG[1].col);}else if(raid?.live&&raid.hold>0){U.uProg.value.set(raid.i,raid.hold/7);U.uProgCol.value.set(...GANG[raid.g].col);}else U.uProg.value.set(-1,0);
}
const fighting=i=>ts(i).o>1||ts(i).angry>0;

/* ---------- people ---------- */
function tickUnits(dt){
  const pl=mode==='play';let vx=0,vz=0;
  if(pl){vx=(key.d||key.arrowright?1:0)-(key.a||key.arrowleft?1:0)+stick.x;vz=(key.s||key.arrowdown?1:0)-(key.w||key.arrowup?1:0)+stick.y;const l=hyp(vx,vz);if(l>1){vx/=l;vz/=l;}}
  const alive=units.filter(u=>!u.dead),seen=(u,r)=>{let b=null,bd=r;for(const o of alive)if(!o.dead&&hostile(u,o)){const d=hyp(o.x-u.x,o.z-u.z);if(d<bd&&sight(u,o)){bd=d;b=o;}}return b;};
  for(const u of units){
    u.mv=0;u.flash-=dt;u.rec=Math.max(0,u.rec-dt*9);u.cd-=dt;if(u.dead){u.dead+=dt;continue;}
    if(u===me){
      const v=(key.shift?14:11.5)*dt;if(vx||vz){step(u,vx*v,vz*v);const t=trail[0];if(!t||hyp(t[0]-u.x,t[1]-u.z)>.8){trail.unshift([u.x,u.z]);trail.length=Math.min(trail.length,60);}}
      let want=false;if(touch){const e=fireHeld&&seen(u,34);if(e)face(u,e.x,e.z,.5);else if(vx||vz)face(u,u.x+vx,u.z+vz,.3);want=fireHeld;}else{const[x,z]=aimPoint();face(u,x,z,1);want=ptr.down||key[' '];}
      if(pl&&want&&u.cd<=0){const f=S.rapid>0;u.cd=f?.075:.17;if(f)S.rapid--;shoot(u,f?.07:.035,11);}
      u.since=(u.since??9)+dt;if(u.flash>0)u.since=0;if(u.since>5&&u.hp<u.max)u.hp=Math.min(u.max,u.hp+dt*7);continue;}
    if(u.kind==='crew'){
      const k=1+alive.filter(o=>o.kind==='crew').indexOf(u),e=(u.t??=0,u.t-=dt,u.t<0?(u.t=.25,u.e=seen(u,27)):u.e&&!u.e.dead?u.e:null),d=hyp(me.x-u.x,me.z-u.z),p=trail[Math.min(trail.length-1,k*2)];
      if(d>48||u.st>1.6){const q=spot(me.x,me.z,1.5,4);u.x=q[0];u.z=q[1];u.st=0;}
      else if(p&&d>2+k*.7)go(u,p[0],p[1],d>9?14.5:11,dt);
      if(e){face(u,e.x,e.z,.3);if(u.cd<=0){u.cd=rnd(.45,.75);shoot(u,.09,9);}}else if(u.mv&&p)face(u,p[0],p[1],.2);
      if(u.hp<u.max)u.hp+=dt*2;continue;}
    const e=(u.t??=rnd(0,.3),u.t-=dt,u.t<0?(u.t=.3,u.e=seen(u,u.kind==='turret'||u.nest?30:27)):u.e&&!u.e.dead?u.e:null);
    if(u.kind==='turret'||u.nest){if(e){face(u,e.x,e.z,.15);if(u.cd<=0){u.cd=u.team===1?.24:.42;shoot(u,.07,9);}}else u.a+=Math.sin(time+u.ph)*dt*.5;continue;}
    const t=TF[u.turf];
    if(e){face(u,e.x,e.z,.2);const d=hyp(e.x-u.x,e.z-u.z);
      if(u.cd<=0){const soft=!u.team||u.team===1;u.cd=u.kind==='boss'?rnd(.14,.26):soft?rnd(.75,1.35):rnd(.5,.95);shoot(u,soft?.11:.075,soft?7:10);}
      u.wt-=dt;if(u.wt<0){u.wt=rnd(.7,1.6);const s=rnd(-1,1)>0?1:-1,q=(d>17?.8:d<8?-.8:.1);u.dx=-Math.sin(u.a)*q+Math.cos(u.a)*s*.8;u.dz=-Math.cos(u.a)*q-Math.sin(u.a)*s*.8;}
      const far=u.kind!=='raider'&&hyp(u.x-t.x,u.z-t.z)>30;if(far){go(u,t.x,t.z,5,dt);}else step(u,(u.dx||0)*4.2*dt,(u.dz||0)*4.2*dt);continue;}
    if(u.kind==='raider'){if(hyp(u.x-t.x,u.z-t.z)>5){const f=follow(u.turf,u.x,u.z);if(!step(u,f[0]*7.5*dt,f[1]*7.5*dt))step(u,rnd(-1,1)*9*dt,rnd(-1,1)*9*dt);face(u,u.x+f[0],u.z+f[1],.15);}continue;}
    u.wt-=dt;if(u.wt<0||u.st>.6){u.wt=rnd(2,6);u.st=0;[u.wx,u.wz]=Math.random()<.5?[u.x,u.z]:spot(t.x,t.z,3,15);}
    if(hyp(u.wx-u.x,u.wz-u.z)>.6){go(u,u.wx,u.wz,3,dt);face(u,u.wx,u.wz,.12);}
  }
  for(let i=0;i<units.length;i++){const a=units[i];if(a.dead||a.kind==='turret'||a.nest)continue;for(let j=i+1;j<units.length;j++){const b=units[j];if(b.dead)continue;const dx=b.x-a.x,dz=b.z-a.z,d=hyp(dx,dz);if(d<1.3&&d>.01){const p=(1.3-d)*.5/d;if(a!==me)if(free(a.x-dx*p,a.z-dz*p)){a.x-=dx*p;a.z-=dz*p;}if(b!==me&&b.kind!=='turret'&&!b.nest&&free(b.x+dx*p,b.z+dz*p)){b.x+=dx*p;b.z+=dz*p;}}}}
  units=units.filter(u=>!(u.dead>1.8)||u===me);
}
const solidCover=(x,z)=>{for(const t of TF)if(t.live)for(const c of t.cover)if(Math.abs(c.x-x)<1&&Math.abs(c.z-z)<1)return true;return false;};
function tickThings(dt){
  for(const s of shots){const n=3;for(let k=0;k<n&&s.life>0;k++){s.x+=s.dx*58*dt/n;s.z+=s.dz*58*dt/n;s.life-=dt/n;
      if(wall(s.x,s.z)||solidCover(s.x,s.z)){s.life=0;burst(s.x,s.y,s.z,[.94,.875,.68],2,4);break;}
      for(const u of units){if(u.dead||u.team===s.team)continue;if(hyp(u.x-s.x,u.z-s.z)<1&&(hostile(u,s)||s.src===me&&!u.team)){hurt(u,s.dmg,s.src);s.life=0;break;}}}
    s.y+=(height(s.x,s.z)+1.75-s.y)*.2;}
  shots=shots.filter(s=>s.life>0);
  for(const p of sparks){p.t-=dt;p.vy-=18*dt;p.x+=p.vx*dt;p.y+=p.vy*dt;p.z+=p.vz*dt;}sparks=sparks.filter(p=>p.t>0);
  for(const m of mines){m.arm-=dt;if(m.arm<0&&units.some(u=>!u.dead&&u.team!==1&&hostile(u,me)&&hyp(u.x-m.x,u.z-m.z)<2.4)){m.x0=1;bang(.5,.35);burst(m.x,m.y+1,m.z,GANG[1].col,30,14);units.forEach(u=>{if(u.team!==1&&!u.dead&&hyp(u.x-m.x,u.z-m.z)<7)hurt(u,90,me);});}}mines=mines.filter(m=>!m.x0);
  for(const d of drops){d.t-=dt;d.s.position.y+=Math.sin(time*4)*dt*.6;if(mode==='play'&&hyp(d.x-me.x,d.z-me.z)<2.4){d.t=0;blip(880);let msg=DROP[d.k][1];
      if(d.k==='R'){let n=0;while(n<2&&crew().length<8){addCrew();n++;}S.crew=crew().length;if(!n){S.cash+=60;msg='Crew is full, so £60 instead';}}if(d.k==='H')me.hp=me.max;if(d.k==='F')S.rapid+=60;if(d.k==='M')S.mines+=2;if(d.k==='T')S.nests++;toast(msg);}
    if(d.t<=0)scene.remove(d.s);}drops=drops.filter(d=>d.t>0);
  for(let i=1;i<5;i++)if(S.truce[i]>0){S.truce[i]-=dt;if(S.truce[i]<=0&&i>1&&!S.won.includes(i))toast(`Truce with the ${GANG[i].name} is over`,true);}if(S.heatOff>0)S.heatOff-=dt;
}

/* ---------- the phone ---------- */
function makeOffer(){
  const live=[2,3,4].filter(g=>!S.won.includes(g)),g=live.length?pick(live):0,o=[];
  if(g&&S.truce[g]<=0){const c=Math.round((120+mine()*45)/10)*10;o.push({t:GANG[g].boss,s:`"Nobody needs to get hurt. ${gbp(c)} and the ${GANG[g].name} leave you be for two minutes."`,y:'Pay '+gbp(c),c,f(){S.truce[g]=120;toast(`Truce with the ${GANG[g].name}`);if(raid?.g===g&&!raid.live)raid=null;}});
    if(mine()>=6)o.push({t:GANG[g].boss,s:`"You're getting big. Take ${gbp(c*1.5)}, stay off our streets for ninety seconds."`,y:'Take the money',c:0,f(){S.cash+=c*1.5;S.truce[g]=90;}});}
  if(crew().length<7)o.push({t:'Your cousin Davey',s:'"Two lads from Langley Moor want in. £140 and they start tonight."',y:'Pay £140',c:140,f(){for(let i=0;i<2;i++)addCrew();S.crew=crew().length;}});
  o.push({t:'A bent copper',s:'"For £220 I can have a van sat outside your doors. No raids for three minutes."',y:'Pay £220',c:220,f(){S.heatOff=180;if(raid&&!raid.live&&ts(raid.i).o===1)raid=null;}});
  o.push({t:'Lockup on Dragonville',s:'"Three mines, a turret and a drum mag. £180, no questions."',y:'Pay £180',c:180,f(){S.mines+=3;S.nests++;S.rapid+=80;}});
  const en=TF.filter((t,i)=>ts(i).o>1&&ts(i).g>2&&!t.live);if(en.length){const t=pick(en);o.push({t:'The barmaid at the Dun Cow',s:`"Half the guards on ${t.name} are on a stag do. I'll keep them drinking for £150."`,y:'Pay £150',c:150,f(){ts(t.i).g=Math.ceil(ts(t.i).g/2);ts(t.i).re=-60;toast(`${t.name} is half empty`);}});}
  const x=pick(o);offer={...x,left:20,yes(){if(S.cash<x.c)return toast('You cannot cover that',true);S.cash-=x.c;x.f();blip(523);closeOffer();}};
  const d=$('#deal');d.innerHTML=`<h2>${x.t}</h2><p>${x.s}</p><div class="row"><button class="red" id="dy">${x.y}</button><button id="dn">Hang up</button></div><div class="t"><i></i></div>`;d.hidden=false;$('#dy').onclick=offer.yes;$('#dn').onclick=closeOffer;brass([659,784],.09);
}
function closeOffer(){offer=null;$('#deal').hidden=true;nextOffer=rnd(45,75);}

/* ---------- menus ---------- */
function openSheet(h,wide){mode='menu';const s=$('#sheet');s.className='panel'+(wide?' wide':'');s.innerHTML=h;$('#modal').hidden=false;s.querySelectorAll('[data-x]').forEach(b=>b.onclick=closeMenu);s.querySelector('button')?.focus();}
function closeMenu(){$('#modal').hidden=true;mode=S&&$('#title').hidden?'play':'title';}
$('#modal').onclick=e=>{if(e.target.id==='modal')closeMenu();};
const opt=(id,a,b,c,dis,red)=>`<button id="${id}" ${dis?'disabled':''} class="${red?'red':''}"><span>${a}<small>${b}</small></span><em>${c}</em></button>`;
function turfSheet(i){
  const t=TF[i],s=ts(i);if(s.o===1){
    const cap=6;openSheet(`<h2>${t.name}</h2><p>${t.racket}, level ${s.l}. Pays ${gbp(income(i)*60)} a minute. ${s.g} of ${cap} on guard. You have ${gbp(S.cash)}.</p><div class="opts">`+
      opt('o1','Upgrade the racket',s.l>4?'Top level already':s.up>0?`Ready in ${Math.ceil(s.up)} seconds`:`Level ${s.l+1} pays ${gbp(TF[i].inc*(1+.6*s.l)*60)} a minute, takes ${25*s.l} seconds`,s.l>4?'':gbp(upCost(i)),s.l>4||s.up>0||S.cash<upCost(i))+
      opt('o2','Post a guard','Guards fight off raids while you are away','£70',s.g>=cap||S.cash<70)+opt('o3','Recruit crew',`Follows you and shoots. ${crew().length} of 8`,'£90',crew().length>=8||S.cash<90)+
      opt('o4','Buy a turret',touch?'Holds a street on its own':'Holds a street on its own. Place it with F','£130',S.cash<130)+opt('o5','Call a cab','Jump to any turf you hold','£15',S.cash<15||mine()<2)+`<button data-x>Back to the street</button></div>`);
    $('#o1').onclick=()=>{S.cash-=upCost(i);s.up=25*s.l;blip();turfSheet(i);};$('#o2').onclick=()=>{S.cash-=70;s.g++;const p=spot(t.x,t.z,4,12);unit('guard',1,p[0],p[1],45,i);blip();turfSheet(i);};
    $('#o3').onclick=()=>{S.cash-=90;addCrew();S.crew=crew().length;blip();turfSheet(i);};$('#o4').onclick=()=>{S.cash-=130;S.nests++;blip();turfSheet(i);};$('#o5').onclick=openMap;
  }else{const p=price(i),w=s.o?GANG[s.o].boss:'the locals';openSheet(`<h2>${t.name}</h2><p>${t.racket}, run by ${s.o?'the '+GANG[s.o].name:'locals'}. ${s.g} on guard. You have ${gbp(S.cash)}.</p><div class="opts">`+
      (t.hq?`<p>This is ${w}'s front door. It is not for sale. Take it and the whole gang works for you.</p>`:opt('o1','Make a deal',`Buy out ${w}, nobody gets hurt`,gbp(p),S.cash<p))+opt('o2','Hostile takeover','Clear the guards, then hold the ring to raise your banner','Free',false,true)+`<button data-x>Walk away</button></div>`);
    if($('#o1'))$('#o1').onclick=()=>{S.cash-=p;closeMenu();capture(i,1);};$('#o2').onclick=()=>{S.truce[s.o]=0;s.angry=25;closeMenu();toast('Clear the guards, then hold the ring');};}
}
$('#act').onclick=()=>{if(mode==='play'&&near.d<(ts(near.i).o===1?12:26))turfSheet(near.i);};
function pauseMenu(){openSheet(`<h2>Paused</h2><div class="opts"><button class="red" data-x>Back to the street</button><button id="p1">How to play</button><button id="p2">Sound: ${muted?'off':'on'}</button><button id="p3">Save and quit to the poster</button></div>`);
  $('#p1').onclick=howTo;$('#p2').onclick=()=>{muted=!muted;pauseMenu();};$('#p3').onclick=()=>{save();closeMenu();mode='title';$('#hud').hidden=true;$('#title').hidden=false;$('#resume').hidden=false;};}
function howTo(){openSheet(`<h2>How to play</h2><table>${touch?'<tr><td>Move</td><td>Drag anywhere on the street</td></tr><tr><td>Shoot</td><td>Hold Fire. It aims at whoever is closest</td></tr>':'<tr><td>Move</td><td>W A S D or arrows, Shift to run, wheel to zoom</td></tr><tr><td>Shoot</td><td>Aim with the mouse, hold left click or Space</td></tr><tr><td>Keys</td><td>E deal or manage turf, Q mine, F turret, M map, P pause</td></tr>'}
<tr><td>Take turf</td><td>Clear the guards and hold the ring for six seconds, or walk up and buy them out</td></tr><tr><td>Get paid</td><td>Each turf runs a racket. Step in the ring to empty the till, which fills in 90 seconds</td></tr><tr><td>Grow</td><td>Upgrade rackets, post guards, hire crew. Cabs jump between turfs you hold</td></tr><tr><td>Win</td><td>Take the three rival headquarters. Beat a boss and the whole gang joins you</td></tr><tr><td>Pickups</td><td>R recruits, H health, F rapid fire, M mines, T turret</td></tr></table><div class="opts"><button class="red" data-x>Got it</button></div>`);}
$('#how').onclick=howTo;

/* ---------- map ---------- */
const base=document.createElement('canvas');base.width=W;base.height=H;const colr=document.createElement('canvas');colr.width=W/2;colr.height=H/2;
{const g=base.getContext('2d');g.drawImage(groundImg,0,0,W,H);const d=g.getImageData(0,0,W,H),p=d.data;for(let i=0,k=0;i<p.length;i+=4,k++){const road=p[i]>122,wat=p[i+1]>128;const fr=walk[k>>3]>>(7-(k&7))&1;const c=wat&&!road?[34,34,92,255]:road?[240,223,174,255]:fr?[20,16,14,110]:[20,16,14,205];p[i]=c[0];p[i+1]=c[1];p[i+2]=c[2];p[i+3]=c[3];}g.putImageData(d,0,0);}
const idm=new Uint8Array(colr.width*colr.height);for(let r=0;r<colr.height;r++)for(let c=0;c<colr.width;c++){const x=c*2-L.hx,z=r*2-L.hy;let b=0,bd=1e9;for(const t of TF){const d=(t.x-x)**2+(t.z-z)**2;if(d<bd){bd=d;b=t.i;}}idm[r*colr.width+c]=b;}
const city2=document.createElement('canvas');city2.width=W;city2.height=H;
function drawMap(){const g=colr.getContext('2d'),d=g.createImageData(colr.width,colr.height);for(let i=0;i<idm.length;i++){const c=GANG[ts(idm[i]).o].col;d.data[i*4]=c[0]*255;d.data[i*4+1]=c[1]*255;d.data[i*4+2]=c[2]*255;d.data[i*4+3]=255;}g.putImageData(d,0,0);const q=city2.getContext('2d');q.drawImage(colr,0,0,W,H);q.drawImage(base,0,0);}
function pin(g,x,y,i,r){const s=ts(i);g.fillStyle='#14100e';g.beginPath();g.arc(x,y,r+3,0,7);g.fill();g.fillStyle='#f0dfae';g.beginPath();g.arc(x,y,r+1,0,7);g.fill();g.fillStyle=GANG[s.o].css;g.beginPath();g.arc(x,y,r-1,0,7);g.fill();if(TF[i].hq){g.fillStyle='#f0dfae';star(g,x,y,r*.7);}}
function star(g,x,y,r){g.beginPath();for(let i=0;i<10;i++){const a=i*Math.PI/5,q=i%2?r*.42:r;g.lineTo(x+Math.sin(a)*q,y-Math.cos(a)*q);}g.fill();}
const mg=$('#minic').getContext('2d');
function mini(){const s=180,v=260;mg.fillStyle='#14100e';mg.fillRect(0,0,s,s);const k=s/v,x=me.x+L.hx-v/2,y=me.z+L.hy-v/2;mg.drawImage(city2,-x*k,-y*k,W*k,H*k);TF.forEach((t,i)=>{let a=(t.x-me.x)*k,b=(t.z-me.z)*k;const l=hyp(a,b);if(l>78){a*=78/l;b*=78/l;}if(l<78||l<260&&ts(i).o!==0)pin(mg,90+a,90+b,i,l>78?4:8);});
  mg.save();mg.translate(90,90);mg.rotate(-me.a);mg.fillStyle='#14100e';mg.beginPath();mg.moveTo(0,-12);mg.lineTo(9,9);mg.lineTo(-9,9);mg.fill();mg.fillStyle='#fff';mg.beginPath();mg.moveTo(0,-7);mg.lineTo(5,6);mg.lineTo(-5,6);mg.fill();mg.restore();}
function openMap(){openSheet(`<h2>Durham</h2><canvas id="mapc"></canvas><p id="mapt">${mine()>1?'Tap a turf you hold to take a cab there for £15.':'Take another turf and cabs will run between them.'}</p><div class="opts"><button data-x class="red">Back to the street</button></div>`,true);
  const c=$('#mapc'),w=1312;c.width=w;c.height=H*w/W;const g=c.getContext('2d');g.drawImage(city2,0,0);const small=c.clientWidth<600,fs=small?34:22;
  g.textAlign='center';TF.forEach((t,i)=>{const x=t.x+L.hx,y=t.z+L.hy;pin(g,x,y,i,small?20:15);if(small&&!t.hq&&ts(i).o!==1)return;g.font=fs+'px "Russo One",Impact,sans-serif';g.lineWidth=7;g.strokeStyle='#14100e';g.lineJoin='round';const ty=y+(small?56:42);g.strokeText(t.name,x,ty);g.fillStyle='#fbf1d3';g.fillText(t.name,x,ty);});
  g.save();g.translate(me.x+L.hx,me.z+L.hy);g.rotate(-me.a);g.fillStyle='#14100e';g.beginPath();g.moveTo(0,-26);g.lineTo(19,20);g.lineTo(-19,20);g.fill();g.fillStyle='#fff';g.beginPath();g.moveTo(0,-17);g.lineTo(12,14);g.lineTo(-12,14);g.fill();g.restore();
  c.onclick=e=>{const b=c.getBoundingClientRect(),x=(e.clientX-b.left)/b.width*W-L.hx,z=(e.clientY-b.top)/b.height*H-L.hy;let q=null,d=70;TF.forEach(t=>{const l=hyp(t.x-x,t.z-z);if(l<d){d=l;q=t;}});if(!q)return;const s=ts(q.i);
    if(s.o!==1){$('#mapt').textContent=`${q.name}: ${q.racket.toLowerCase()}, ${s.o?'held by the '+GANG[s.o].name:'run by locals'}, ${s.g} on guard. ${q.hq?'Headquarters, not for sale.':'Price to buy out '+gbp(price(q.i))+'.'}`;return;}
    if(S.cash<15)return void($('#mapt').textContent='A cab is £15 and you are short.');if(units.some(u=>!u.dead&&u.team>1&&hostile(u,me)&&hyp(u.x-me.x,u.z-me.z)<30))return void($('#mapt').textContent='No cab will stop in the middle of a gunfight.');
    S.cash-=15;const n=crew().length;TF.forEach(t=>{if(t.live&&t!==q&&!(raid?.live&&raid.i===t.i))sleep(t.i);});me.x=q.x;me.z=q.z+6;if(!free(me.x,me.z)){me.x=q.x;me.z=q.z;}me.y=height(me.x,me.z);trail=[];crew().forEach(u=>{const p=spot(me.x,me.z,1.5,4);u.x=p[0];u.z=p[1];});camAt=null;closeMenu();shout(q.name,'#22225c');};}
$('#mini').onclick=()=>{if(mode==='play')openMap();};

/* ---------- saving ---------- */
let cloud=null,busy=false,again=false;const pack=()=>{if(!S||!me)return null;if(me&&!me.dead)S.at=[me.x,me.z];return JSON.parse(JSON.stringify({...S,when:Date.now(),v:1}));};
async function save(){const d=pack();if(!d)return;try{localStorage.setItem('ftw:1',JSON.stringify(d));}catch{}if(!cloud)return;if(busy){again=true;return;}busy=true;try{await cloud.set({json:JSON.stringify(d)});}catch{}busy=false;if(again){again=false;save();}}
let saved=null;const ok=d=>d&&d.v===1&&d.turf?.length===16;function offerSave(d){if(ok(d)&&(!saved||d.when>saved.when)){saved=d;if(mode==='title')$('#resume').hidden=false;}}
try{offerSave(JSON.parse(localStorage.getItem('ftw:1')));}catch{}
(async()=>{try{const[db,user]=await Promise.all([window.claude?.use?.('db'),window.claude?.use?.('user')]);const id=db&&user&&await user.id();if(!id)return;const doc=db.doc(`data/users/${id}/save`),s=await doc.get();if(s.exists)offerSave(JSON.parse(s.data().json));cloud=doc;}catch{}})();
setInterval(()=>{if(mode==='play')save();},12000);addEventListener('visibilitychange',()=>{if(document.hidden&&mode==='play'){save();pauseMenu();}});
$('#play').onclick=()=>{begin(fresh());howTo();};$('#resume').onclick=()=>begin(S?pack():saved);

/* ---------- drawing ---------- */
const KS=1.12,INKc=[.078,.063,.055],CREAMc=[.94,.875,.68],WHITE=[1,1,1];const base4=new T.Matrix4,tmp=new T.Matrix4,loc=new T.Matrix4;let camAt=null;
function place(p,x,y,z,a,c,s=1){Q.setFromEuler(E3.set(0,a,0));pool[p].put(M4.compose(P3.set(x,y,z),Q,S3.set(s,s,s)),c);}
function draw(dt){
  for(const k in pool)pool[k].start();
  for(const u of units){
    const c=u.flash>0?WHITE:GANG[u.team].col,sh=u===me?CREAMc:INKc;
    if(u.kind==='turret'||u.nest){if(u.dead)continue;place('nest',u.x,u.y-.1,u.z,u.a,c);place('gun',u.x+Math.sin(u.a)*u.rec*.3,u.y,u.z+Math.cos(u.a)*u.rec*.3,u.a,c);}
    else{
      u.ph+=u.mv*dt*(u===me?13:11);const sw=u.mv?Math.sin(u.ph)*.75:0,bob=u.mv?Math.abs(Math.cos(u.ph))*.12:Math.sin(time*2+u.ph)*.03,sc=KS*(u.kind==='boss'?1.35:u===me?1.1:1);
      E3.set(u.dead?Math.min(1.5,u.dead*5):0,u.a,0,'YXZ');Q.setFromEuler(E3);E3.order='XYZ';base4.compose(P3.set(u.x,u.y+bob-(u.dead>1?(u.dead-1)*2:0)+(u.dead?.3:0),u.z),Q,S3.set(sc,sc,sc));
      pool.torso.put(base4,c);pool.head.put(base4,c);pool['hat'+u.team].put(base4,c);
      for(const s of[-1,1]){loc.makeRotationX(sw*s);loc.setPosition(s*.22,.95,0);pool.leg.put(tmp.multiplyMatrices(base4,loc),c);}
      loc.makeRotationX(u.rec*.12);loc.setPosition(0,-.02,u.rec*.16);pool.arms.put(tmp.multiplyMatrices(base4,loc),c);
      if(!u.dead)place('disc',u.x,u.y+.12,u.z,0,sh,u===me?1.35:1);
    }
    if(!u.dead&&u.hp<u.max&&u!==me){const w=2.2,f=clamp(u.hp/u.max,0,1),yy=u.y+4.1;pool.barb.put(M4.compose(P3.set(u.x,yy,u.z),cam.quaternion,S3.set(w+.24,.5,1)),INKc);pool.barf.put(M4.compose(P3.set(u.x-w*(1-f)/2,yy,u.z),cam.quaternion,S3.set(w*f,.26,1)),u.team?GANG[u.team].col:CREAMc);}
  }
  TF.forEach((t,i)=>{const c=GANG[ts(i).o].col;if(hyp(t.x-me.x,t.z-me.z)>170)return;place('poles',t.x,t.y-.1,t.z,Math.sin(time*1.1+i)*.05,c);place('cloth',t.x,t.y-.1,t.z,Math.sin(time*1.1+i)*.05,c);for(const q of t.cover)place('crate',q.x,q.y-.1,q.z,q.a,c);});
  if(hyp(TF[8].x-me.x,TF[8].z-me.z)<170)for(const s of stalls)place('stall',s.x,s.y,s.z,s.a,GANG[ts(8).o].col);
  for(const m of mines)place('mine',m.x,m.y,m.z,0,GANG[1].col,1.3);
  for(const s of shots)place('shot',s.x,s.y,s.z,s.a,s.team===1?CREAMc:GANG[s.team].col);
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
  ht-=dt;if(ht>0)return;ht=.1;set('#cash',gbp(S.cash));set('#income',gbp(rate()*60)+'/min');$('#hp i').style.width=clamp(me.hp/me.max*100,0,100)+'%';
  set('#crew','Crew '+crew().length+'/8');set('#turfn','Turf '+mine()+'/16');set('#nmine',''+S.mines);set('#nnest',''+S.nests);
  const h=[2,3,4].map(g=>`<span style="background:${GANG[g].css}" class="${S.won.includes(g)?'won':''}">${S.truce[g]>0&&!S.won.includes(g)?'Truce '+Math.ceil(S.truce[g]):GANG[g].short}</span>`).join('');if($('#seals').dataset.h!==h){$('#seals').innerHTML=h;$('#seals').dataset.h=h;}
  const n=near,s=ts(n.i),t=TF[n.i],b=$('#act'),show=mode==='play'&&n.d<(s.o===1?12:26);b.hidden=!show;if(show)set('#act',(touch?'':'E: ')+(s.o===1?'Run '+t.name:t.hq?'Size up '+t.name:'Talk business'));
  let goal,txt;if(raid&&ts(raid.i).o===1){goal=TF[raid.i];txt=raid.live?`Defend ${goal.name}`:`Raid on ${goal.name} in ${Math.ceil(raid.t)}`;}
  else if(contest&&n.d<10){goal=t;txt=contest.foes&&fighting(n.i)?`Clear ${contest.foes} guard${contest.foes>1?'s':''}`:contest.foes?'Deal with the locals or fight them':`Raising the banner ${Math.floor(contest.p*100)}%`;}
  else{let bd=1e9;TF.forEach((q,i)=>{if(ts(i).o===1)return;const d=hyp(q.x-me.x,q.z-me.z)*(q.hq?1.6:1);if(d<bd){bd=d;goal=q;}});if(goal)txt=`${goal.hq?GANG[ts(goal.i).o].name+' HQ':'Take '+goal.name}, ${Math.round(hyp(goal.x-me.x,goal.z-me.z))} m`;else{goal=TF[0];txt='Durham is yours';}}
  set('#goalt',txt);$('#arrow').style.transform=`rotate(${Math.atan2(goal.x-me.x,-(goal.z-me.z))}rad)`;
  if(offer)$('#deal .t i').style.width=offer.left/20*100+'%';mini();
}

/* ---------- loop ---------- */
function tick(dt){
  if(mode==='play'||mode==='down'){time+=dt;tickTurf(dt);tickUnits(dt);tickThings(dt);tickRaid(dt);
    if(mode==='play'){nextRaid-=dt;if(nextRaid<0){nextRaid=rnd(40,65);if(!raid)startRaid();}if(offer){offer.left-=dt;if(offer.left<=0)closeOffer();}else{nextOffer-=dt;if(nextOffer<0)makeOffer();}}
    else{downT-=dt;if(downT<=0)revive();}}
}
let last=0;function frame(t){requestAnimationFrame(frame);const dt=Math.min(.05,(t-last)/1000||0);last=t;if(mode==='title'||!me)return;tick(dt);if(!$('#title').hidden)return;draw(mode==='menu'?0:dt);hud(dt);}
{const c=document.createElement('canvas');c.width=c.height=160;const g=c.getContext('2d'),d=g.createImageData(160,160);for(let i=0;i<d.data.length;i+=4){const v=Math.random()**3*255;d.data[i]=d.data[i+1]=d.data[i+2]=255-v;d.data[i+3]=255;}g.putImageData(d,0,0);$('#grain').style.backgroundImage=`url(${c.toDataURL()})`;}
document.fonts?.load?.('20px "Russo One"').catch(()=>{});
$('#play').disabled=false;$('#play').textContent='Start the takeover';$('#bar').hidden=true;requestAnimationFrame(frame);
window.claude?.hot?.snapshot?.(()=>({s:pack()}));window.claude?.hot?.ready?.(d=>{if(ok(d?.s))offerSave(d.s);});
window.__game={get S(){return S;},get me(){return me;},get units(){return units;},get raid(){return raid;},get mode(){return mode;},TF,field,free,height,tick,capture,startRaid,makeOffer,key,ptr,closeMenu,openMap,turfSheet,shots:()=>shots,set fire(v){fireHeld=v;},set zoom(v){zoom=v;},force(i){raid={g:3,i,n:4,t:.1,live:false};},R};
