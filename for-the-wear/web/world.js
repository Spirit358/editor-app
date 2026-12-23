// Shared by the simulation and the view: gangs, places, and what the ground does.
export const clamp=(v,a,b)=>v<a?a:v>b?b:v,hyp=Math.hypot,rnd=(a,b)=>a+Math.random()*(b-a),pick=a=>a[Math.random()*a.length|0],gbp=n=>'£'+Math.floor(n).toLocaleString('en-GB');
export const GANG=[
  {name:'Locals',col:[.72,.60,.40],css:'#b89b6a'},
  {name:'Viaduct Lads',short:'Viaduct',col:[.72,.12,.09],css:'#b51f19',boss:'Our Kev',home:'The Viaduct'},
  {name:'Bailey Boys',short:'Bailey',col:[.17,.27,.72],css:'#2b45b8',boss:'Rupert Vane',home:'Palace Green'},
  {name:'Claypath Firm',short:'Claypath',col:[.88,.66,.10],css:'#a87a08',boss:'Big Maureen',home:'Claypath'},
  {name:'Elvet Mob',short:'Elvet',col:[.13,.48,.24],css:'#217a3d',boss:'The Beak',home:'Old Elvet'}];
export const RACKET=['Allotment stills','The bookies','Lock-in at the pub','Knock-off tellies','Student lets','Boat club raffle','Taxi rank','Shopping centre skims',
  'Market stalls','Late-night takeaways','Riverside warehouse','Gown hire','College wine cellars','Court favours','Essay mill','Hotel poker night'];
const INCOME=[2,2.2,2,1.8,1.6,1.4,2.2,2.6,3.4,3,2,3.4,2.2,3,2.4,2];
export const KIND=['player','crew','guard','boss','turret','raider'];
export const WIN_HQ=4;
// money rules, used by the simulation and shown by the menus
export const income=(i,l)=>INCOME[i]*(1+.6*(l-1)),upCost=l=>180*l*l,upTime=l=>25*l,GUARD_CAP=6;
export const price=(i,o,g,l)=>Math.round((INCOME[i]*130+l*90+g*45)*(o?1.7:1)/10)*10;
export const pair=(a,b)=>a<b?a+'-'+b:b+'-'+a;
// st needs .turf[i].o/.angry and .truce
export const hostileTo=(st,a,b)=>{if(a.team===b.team)return false;if(!a.team||!b.team)return st.turf[(a.team?b:a).turf]?.angry>0;return!(st.truce[pair(a.team,b.team)]>0);};

export function makeWorld(L,walk,hgt){
  const W=L.hx*2,H=L.hy*2;let seed=9;const sr=(a,b)=>{seed=(seed*16807)%2147483647;return a+seed/2147483647*(b-a);};
  const TF=L.turf.map((t,i)=>({i,name:t.name,x:t.x,z:-t.y,hq:t.hq,home:t.owner,racket:RACKET[i]}));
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
  const sight=(a,b)=>{const d=hyp(b.x-a.x,b.z-a.z),n=Math.ceil(d);for(let i=1;i<n;i++)if(wall(a.x+(b.x-a.x)*i/n,a.z+(b.z-a.z)*i/n))return false;return true;};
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
  const dist=(i,x,z)=>field(i)[((z+L.hy)>>1)*GW+((x+L.hx)>>1)];
  function follow(i,x,z){
    const f=field(i),c=(x+L.hx)>>1,r=(z+L.hy)>>1;let best=1e9,bx=0,bz=0;
    for(let j=-1;j<2;j++)for(let k=-1;k<2;k++){if(!j&&!k)continue;let v=f[(r+j)*GW+c+k]??65535;if(j&&k&&(f[r*GW+c+k]===65535||f[(r+j)*GW+c]===65535))v=65535;if(v<best){best=v;bx=k;bz=j;}}
    const l=hyp(bx,bz)||1;return[bx/l,bz/l];
  }
  // a random open spot that can see (x,z); r is a random-number function so level dressing is the same for everyone
  function spot(x,z,r0,r1,r=rnd){for(let i=0;i<30;i++){const a=r(0,6.283),d=r(r0,r1),X=x+Math.sin(a)*d,Z=z+Math.cos(a)*d;if(free(X,Z)&&sight({x,z},{x:X,z:Z}))return[X,Z];}return[x,z];}
  const roomy=(x,z,k)=>free(x,z)&&free(x+k,z)&&free(x-k,z)&&free(x,z+k)&&free(x,z-k);
  TF.forEach(t=>{t.y=height(t.x,t.z);t.cover=[];for(let i=0;i<40&&t.cover.length<3;i++){const a=sr(0,6.28),r=sr(6,15),x=t.x+Math.sin(a)*r,z=t.z+Math.cos(a)*r;if(roomy(x,z,1.5))t.cover.push({x,z,y:height(x,z),a});}});
  const stalls=[];for(let i=0;i<60&&stalls.length<6;i++){const t=TF[8],a=i*.9,r=sr(13,24),x=t.x+Math.sin(a)*r,z=t.z+Math.cos(a)*r;if(roomy(x,z,2)&&stalls.every(s=>hyp(s.x-x,s.z-z)>6))stalls.push({x,z,y:height(x,z),a});}
  const cover=(x,z)=>{for(const t of TF)if(Math.abs(t.x-x)<20&&Math.abs(t.z-z)<20)for(const c of t.cover)if(Math.abs(c.x-x)<1&&Math.abs(c.z-z)<1)return true;return false;};
  // slide along walls; returns false when stuck
  function step(u,dx,dz){const r=.45;let ok=false;if(dx&&free(u.x+dx+Math.sign(dx)*r,u.z)){u.x+=dx;ok=true;}if(dz&&free(u.x,u.z+dz+Math.sign(dz)*r)){u.z+=dz;ok=true;}u.y+=(height(u.x,u.z)-u.y)*.35;u.mv=1;return ok;}
  return{L,W,H,TF,walk,free,terrain,height,wall,sight,field,dist,follow,spot,stalls,cover,step};
}
