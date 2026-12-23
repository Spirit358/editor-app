// The city itself. Runs in the host's browser (or Node, for tests): no drawing, no DOM.
// Players move themselves and report where they are; everything else is decided here.
import {GANG,KIND,WIN_HQ,income,upCost,upTime,GUARD_CAP,price,pair,hostileTo,hyp,rnd,pick,clamp,gbp} from './world.js';
export const MAX_PLAYERS=6;
const HQ_GUARDS=11;

export function freshSave(w){return{v:2,time:0,win:0,cash:[0,300,300,300,300],out:[0,0,0,0,0],heat:[0,0,0,0,0],kos:[0,0,0,0,0],played:[0,0,0,0,0],truce:{},kit:{},
  turf:w.TF.map(t=>({o:t.home,g:t.hq?HQ_GUARDS:t.home?5:3,l:t.hq?2:1,till:0,up:0,re:0,angry:0}))};}

export function createSim(w,save){
  const S=save||freshSave(w),{TF,free,height,wall,sight,spot,step}=w,ts=i=>S.turf[i];
  let units=[],shots=[],drops=[],mines=[],raid=null,nid=1,nextRaid=70,events=[],fired=[];const players=new Map,contest={},live=TF.map(()=>false);
  const all=()=>[...players.values()],up=()=>all().filter(p=>!p.down),human=g=>g>0&&all().some(p=>p.gang===g),inGang=g=>all().filter(p=>p.gang===g);
  // events: to is 'all', a gang number, or a player id
  const ev=(to,t,d={})=>events.push({to,t,...d}),toast=(to,m,bad)=>ev(to,'toast',{m,bad:!!bad}),shout=(to,m,g)=>ev(to,'shout',{m,g}),snd=(to,k)=>ev(to,'snd',{k});
  const hostile=(a,b)=>hostileTo(S,a,b),truce=(a,b)=>S.truce[pair(a,b)]>0,held=g=>S.turf.filter(t=>t.o===g).length,crewMax=()=>[8,8,6,5,4][players.size]??3;
  const crewOf=p=>units.filter(u=>u.own===p.pid&&u.kind==='crew'&&!u.dead);

  function unit(kind,team,x,z,hp,turf=-1){const u={id:nid++,kind,team,x,z,y:height(x,z),a:rnd(0,6.28),hp,max:hp,cd:rnd(.3,1.2),turf,ph:rnd(0,6),mv:0,flash:0,rec:0,wx:x,wz:z,wt:0,st:0,t:rnd(0,.3),dead:0};units.push(u);return u;}
  function addCrew(p,n=1){let k=0;while(k<n&&crewOf(p).length<crewMax()){const q=spot(p.u.x,p.u.z,1.5,4),u=unit('crew',p.gang,q[0],q[1],45);u.own=p.pid;k++;}return k;}
  function home(g){let i=TF.findIndex(t=>t.hq&&t.home===g&&ts(t.i).o===g);if(i<0)i=S.turf.findIndex(t=>t.o===g);if(i>=0)return[TF[i].x,TF[i].z+5];
    const h=TF.findIndex(t=>t.hq&&t.home===g);for(let k=0;k<6000;k++){const x=TF[h].x+rnd(-140,140),z=TF[h].z+rnd(-140,140),d=w.dist(h,x,z);if(d>38&&d<65&&free(x,z))return[x,z];}return[TF[h].x,TF[h].z];}

  /* ----- players ----- */
  function join(pid,name,gang){
    let p=players.get(pid);if(p){p.name=name;return p;}
    if(players.size>=MAX_PLAYERS)return null;
    if(!S.played[gang]){S.played[gang]=1;S.out[gang]=0;
      if(S.time<90)TF.forEach((t,i)=>{const s=ts(i);if(t.home!==gang||s.o!==gang)return;if(live[i])sleep(i);if(t.hq)s.g=3;else{s.o=0;s.g=3;}});}   // everyone starts from one street
    const k=S.kit[pid]||{mines:2,nests:1,crew:2},[x,z]=home(gang);p={pid,name,gang,...k,rapid:0,trail:[],down:0,since:9,budget:6,fire:false,offer:null,nextOffer:rnd(24,34)};
    players.set(pid,p);p.u=unit('player',gang,x,z,100);p.u.own=pid;addCrew(p,Math.min(p.crew,crewMax()));for(const q of all())crewOf(q).slice(crewMax()).forEach(u=>u.dead=.001);
    ev(pid,'tp',{x,z});if(players.size>1)toast('all',`${name} joined the ${GANG[gang].name}`);return p;
  }
  function leave(pid){const p=players.get(pid);if(!p)return;S.kit[pid]={mines:p.mines,nests:p.nests,crew:crewOf(p).length};players.delete(pid);units=units.filter(u=>u.own!==pid);toast('all',`${p.name} left. ${human(p.gang)?'':'The '+GANG[p.gang].name+' will look after themselves.'}`);}
  function move(pid,x,z,a,fire){const p=players.get(pid);if(!p||p.down||!Number.isFinite(x+z+a))return;const u=p.u,d=hyp(x-u.x,z-u.z);u.a=a;p.fire=fire;if(d<.001)return;
    if(d>p.budget||!free(x,z))return ev(pid,'tp',{x:u.x,z:u.z,soft:1});p.budget-=d;u.x=x;u.z=z;u.y=height(x,z);u.mv=1;u.walk=.15;
    const t=p.trail[0];if(!t||hyp(t[0]-x,t[1]-z)>.8){p.trail.unshift([x,z]);p.trail.length=Math.min(p.trail.length,60);}}
  function tp(p,x,z){p.u.x=x;p.u.z=z;p.u.y=height(x,z);p.trail=[];p.budget=6;crewOf(p).forEach(u=>{const q=spot(x,z,1.5,4);u.x=q[0];u.z=q[1];});ev(p.pid,'tp',{x,z});}
  function down(p,src){
    const by=src?.team,l=Math.floor(S.cash[p.gang]*.15);p.down=4;p.fire=false;S.cash[p.gang]-=l;const c=crewOf(p);c.slice(Math.ceil(c.length/2)).forEach(u=>u.dead=.001);shout(p.pid,'Off to the infirmary',2);snd(p.pid,'sad');
    if(by&&human(by)){S.cash[by]+=l;toast(by,`You put ${p.name} in the infirmary and took ${gbp(l)}`);toast(p.gang,`${p.name} was robbed of ${gbp(l)} by the ${GANG[by].name}`,true);}else toast(p.pid,`You lost ${gbp(l)} and half the crew`,true);
  }
  function revive(p){const[x,z]=home(p.gang);if(!held(p.gang))toast(p.pid,'You have no turf left. Take any street to start again.');p.down=0;p.u.dead=0;p.u.hp=p.u.max;p.since=9;if(!units.includes(p.u))units.push(p.u);tp(p,x,z);}

  /* ----- fighting ----- */
  const face=(u,x,z,k=1)=>{const t=Math.atan2(-(x-u.x),-(z-u.z));let d=(t-u.a+9.42478)%6.28318-3.14159;u.a+=d*k;};
  function shoot(u,spread,dmg){const a=u.a+rnd(-spread,spread),dx=-Math.sin(a),dz=-Math.cos(a),x=u.x+dx*1.8,z=u.z+dz*1.8;shots.push({x,z,dx,dz,life:.75,team:u.team,dmg,src:u});fired.push([x,z,a,u.team,u.id]);u.rec=1;}
  function hurt(u,d,src){
    if(u.dead)return;u.hp-=d;u.flash=.09;const g=src?.team||0,hum=g&&human(g);if(u.turf>=0&&hum)ts(u.turf).angry=20;if(u.kind==='player')players.get(u.own).since=0;
    if(u.hp>0)return;u.dead=.001;
    if(u.kind==='player')return down(players.get(u.own),src);
    if(u.kind==='crew')toast(u.own,'You lost one of the crew',true);
    if((u.kind==='guard'||u.kind==='boss'||u.nest)&&ts(u.turf).o===u.team)ts(u.turf).g=Math.max(0,ts(u.turf).g-1);
    if(hum&&u.team!==g){S.kos[g]++;const m=u.kind==='boss'?400:u.team?Math.round(rnd(12,30)):8;S.cash[g]+=m;if(u.kind==='boss'){toast(g,GANG[u.team].boss+' is down: '+gbp(m));drop('R',u.x,u.z);drop('T',u.x+2,u.z);}else if(Math.random()<.3)drop(pick(['R','H','H','F','M','T']),u.x,u.z);}
  }
  function drop(k,x,z){drops.push({id:nid++,k,x,z,t:40});}

  /* ----- turf ----- */
  function wake(i){const t=TF[i],s=ts(i);live[i]=true;const boss=t.hq&&s.o&&!human(s.o)&&t.home===s.o;
    for(let k=0;k<s.g;k++){const p=spot(t.x,t.z,5,17);if(boss&&k===0)unit('boss',s.o,p[0],p[1],340,i);else if(boss&&k<3)unit('turret',s.o,p[0],p[1],80,i).nest=true;else unit('guard',s.o,p[0],p[1],!s.o?30:human(s.o)?45:50,i);}}
  function sleep(i){live[i]=false;units=units.filter(u=>u.turf!==i||u.kind==='raider');}
  function capture(i,by){
    const s=ts(i),old=s.o,t=TF[i],hb=human(by);s.angry=0;s.o=by;s.till=0;s.up=0;s.g=hb?1:3;delete contest[i];units.forEach(u=>{if(u.turf===i&&u.team!==by&&!u.dead)u.dead=.001;});ev('all','took',{i,g:by});
    if(hb){const loot=Math.round(60+income(i,s.l)*20);S.cash[by]+=loot;shout(by,t.name+' is yours',by);snd(by,'win');toast(by,`${t.racket} now pays you. ${gbp(loot)} in the drawer.`);if(!t.hq)drop('R',t.x+3,t.z+3);}
    if(old&&human(old)){toast(old,`The ${GANG[by].name} took ${t.name}`,true);shout(old,'Lost '+t.name,by);snd(old,'sad');}
    if(t.hq&&old&&t.home===old&&hb){
      if(human(old)){const half=Math.floor(S.cash[old]/2);S.cash[old]-=half;S.cash[by]+=half;toast('all',`The ${GANG[by].name} emptied the ${GANG[old].name}' safe: ${gbp(half)}`);}
      else{S.out[old]=by;S.turf.forEach((q,k)=>{if(q.o===old){q.o=by;q.g=Math.max(2,q.g);if(live[k])sleep(k);}});for(const p of inGang(by))addCrew(p,3);shout('all',`The ${GANG[old].name} now work for the ${GANG[by].name}`,old);}
    }
    if(live[i]){sleep(i);wake(i);}
    if(hb&&S.win!==by&&TF.filter(q=>q.hq&&ts(q.i).o===by).length===WIN_HQ){S.win=by;ev('all','win',{g:by,held:held(by),cash:S.cash[by],kos:S.kos[by]});}
  }
  function startRaid(){
    const gs=[1,2,3,4].filter(g=>!human(g)&&!S.out[g]&&held(g));if(!gs.length)return;const g=pick(gs);let best=-1,bs=1e9;
    TF.forEach((t,i)=>{const s=ts(i),hum=human(s.o);if(s.o===g||(t.hq&&!hum)||s.o&&!hum&&Math.random()<.7||s.o&&truce(g,s.o)||S.heat[s.o]>0)return;const d=Math.min(...TF.filter((q,k)=>ts(k).o===g).map(q=>hyp(q.x-t.x,q.z-t.z)))*rnd(.6,1.5)*(hum?.8:1);if(d<bs){bs=d;best=i;}});
    if(best<0)return;const hum=human(ts(best).o);raid={g,i:best,n:clamp(2+Math.floor(S.time/200)+(Math.random()*2|0),2,6),t:hum?26:10,live:false,hold:0};
    if(hum){toast(ts(best).o,`The ${GANG[g].name} are coming for ${TF[best].name}. ${raid.t} seconds.`,true);snd(ts(best).o,'alarm');}
  }
  const nearest=(x,z)=>up().reduce((m,p)=>Math.min(m,hyp(p.u.x-x,p.u.z-z)),1e9);
  function tickRaid(dt){
    if(!raid)return;const r=raid,t=TF[r.i],s=ts(r.i),d=nearest(t.x,t.z);
    if(s.o===r.g){raid=null;return;}
    if(!r.live){r.t-=dt;if(r.t>0)return;
      if(d<95){const c=[];for(let k=0;k<4000&&c.length<r.n;k++){const x=t.x+rnd(-75,75),z=t.z+rnd(-75,75),q=w.dist(r.i,x,z);if(q>24&&q<50&&nearest(x,z)>26)c.push([x,z]);}
        if(!c.length){raid=null;return;}c.forEach(p=>unit('raider',r.g,p[0],p[1],36,r.i));r.live=true;r.hold=0;if(!live[r.i])wake(r.i);return;}
      const was=s.o,atk=r.n*rnd(.6,1.4),def=s.g*rnd(.6,1.3)+(t.hq?2:0);raid=null;if(atk>def)capture(r.i,r.g);else{s.g=Math.max(0,s.g-1);if(human(was))toast(was,`Your lads held ${t.name}`);}return;}
    const rs=units.filter(u=>u.kind==='raider'&&!u.dead);if(!rs.length){raid=null;if(human(s.o)){toast(s.o,'Raid seen off: '+gbp(80));S.cash[s.o]+=80;}return;}
    if(d>150){units=units.filter(u=>u.kind!=='raider');r.live=false;r.t=0;return;}
    const inr=rs.some(u=>hyp(u.x-t.x,u.z-t.z)<10),defs=units.some(u=>u.team===s.o&&!u.dead&&hyp(u.x-t.x,u.z-t.z)<11);r.hold=inr&&!defs?r.hold+dt:Math.max(0,r.hold-dt);
    if(r.hold>7){raid=null;units.forEach(u=>{if(u.kind==='raider')u.kind='guard';});capture(r.i,r.g);}
  }
  function tickTurf(dt){
    const ps=up();
    TF.forEach((t,i)=>{const s=ts(i),d=nearest(t.x,t.z);
      if(!live[i]&&d<92)wake(i);else if(live[i]&&d>125&&!(raid?.live&&raid.i===i))sleep(i);
      if(s.angry>0)s.angry-=dt;const hum=human(s.o);if(s.o)s.till=Math.min(income(i,s.l)*90,s.till+income(i,s.l)*dt);
      if(s.up>0){s.up-=dt;if(s.up<=0){s.l++;s.up=0;toast(s.o,`${t.racket} is now level ${s.l}`);snd(s.o,'up');}}
      if(!hum&&s.angry<=0){s.re+=dt;const cap=t.hq?HQ_GUARDS:s.o?5:3;if(s.re>45){s.re=0;if(s.g<cap&&!live[i])s.g++;}}
      const ring=d<10?ps.filter(p=>hyp(p.u.x-t.x,p.u.z-t.z)<10):[],att=[...new Set(ring.filter(p=>p.gang!==s.o&&!(s.o&&truce(p.gang,s.o))).map(p=>p.gang))];
      const own=ring.find(p=>p.gang===s.o);if(own&&s.till>=15&&!att.length){const g=Math.floor(s.till);S.cash[s.o]+=g;s.till=0;toast(own.pid,`Collected ${gbp(g)} from ${t.racket.toLowerCase()}`);snd(own.pid,'cash');}
      let c=contest[i];
      if(att.length===1&&!own){const g=att[0];if(!c)c=contest[i]={g,p:0,foes:0};
        if(c.g!==g){c.p-=dt/3;if(c.p<=0)delete contest[i];return;}
        c.foes=units.filter(u=>u.team===s.o&&(s.o||u.turf===i)&&!u.dead&&hyp(u.x-t.x,u.z-t.z)<24).length;
        if(!c.foes){if(!s.o)s.angry=20;const n=ring.reduce((a,p)=>a+1+crewOf(p).length,0);c.p+=dt/6*(1+(n-1)*.12);}else c.p=Math.max(0,c.p-dt/5);
        if(c.p>=1)capture(i,g);
      }else if(c){c.p-=dt/5;if(c.p<=0)delete contest[i];}});
  }

  /* ----- people ----- */
  function go(u,x,z,v,dt){const d=hyp(x-u.x,z-u.z);if(d<.3)return;const ok=step(u,(x-u.x)/d*Math.min(v*dt,d),(z-u.z)/d*Math.min(v*dt,d));u.st=ok?0:u.st+dt;}
  function tickUnits(dt){
    const alive=units.filter(u=>!u.dead),seen=(u,r)=>{let b=null,bd=r;for(const o of alive)if(!o.dead&&Math.abs(o.x-u.x)<bd&&hostile(u,o)){const d=hyp(o.x-u.x,o.z-u.z);if(d<bd&&sight(u,o)){bd=d;b=o;}}return b;};
    const eye=(u,r,k)=>{u.t-=dt;if(u.t<0){u.t=k;u.e=seen(u,r);}else if(u.e&&(u.e.dead||!hostile(u,u.e)))u.e=null;return u.e;};
    for(const u of units){
      u.flash-=dt;u.rec=Math.max(0,u.rec-dt*9);u.cd-=dt;if(u.kind==='player'){u.walk-=dt;if(!(u.walk>0))u.mv=0;}else u.mv=0;if(u.dead){u.dead+=dt;continue;}
      if(u.kind==='player'){const p=players.get(u.own);if(!p)continue;p.budget=Math.min(8,p.budget+dt*18);p.since+=dt;
        if(p.fire&&u.cd<=0){const f=p.rapid>0;u.cd=f?.075:.17;if(f)p.rapid--;shoot(u,f?.07:.035,11);}
        if(p.since>5&&u.hp<u.max)u.hp=Math.min(u.max,u.hp+dt*7);continue;}
      if(u.kind==='crew'){const p=players.get(u.own),m=p.u,k=1+crewOf(p).indexOf(u),e=eye(u,27,.25),d=hyp(m.x-u.x,m.z-u.z),q=p.trail[Math.min(p.trail.length-1,k*2)];
        if(!p.down&&(d>48||u.st>1.6)){const s=spot(m.x,m.z,1.5,4);u.x=s[0];u.z=s[1];u.st=0;}else if(q&&d>2+k*.7)go(u,q[0],q[1],d>9?14.5:11,dt);
        if(e){face(u,e.x,e.z,.3);if(u.cd<=0){u.cd=rnd(.45,.75);shoot(u,.09,9);}}else if(u.mv&&q)face(u,q[0],q[1],.2);if(u.hp<u.max)u.hp+=dt*2;continue;}
      const e=eye(u,u.kind==='turret'?30:27,.3);
      if(u.kind==='turret'){if(e){face(u,e.x,e.z,.15);if(u.cd<=0){u.cd=u.nest?.42:.24;shoot(u,.07,9);}}else u.a+=Math.sin(S.time+u.ph)*dt*.5;continue;}
      const t=TF[u.turf];
      if(e){face(u,e.x,e.z,.2);const d=hyp(e.x-u.x,e.z-u.z);
        if(u.cd<=0){const soft=!u.team||human(u.team),b=u.kind==='boss';u.cd=b?rnd(.14,.26):soft?rnd(.75,1.35):rnd(.5,.95);shoot(u,b?.075:soft?.11:.075,soft?7:10);}
        u.wt-=dt;if(u.wt<0){u.wt=rnd(.7,1.6);const s=Math.random()>.5?1:-1,q=d>17?.8:d<8?-.8:.1;u.dx=-Math.sin(u.a)*q+Math.cos(u.a)*s*.8;u.dz=-Math.cos(u.a)*q-Math.sin(u.a)*s*.8;}
        if(u.kind!=='raider'&&hyp(u.x-t.x,u.z-t.z)>30)go(u,t.x,t.z,5,dt);else step(u,(u.dx||0)*4.2*dt,(u.dz||0)*4.2*dt);continue;}
      if(u.kind==='raider'){if(hyp(u.x-t.x,u.z-t.z)>5){const f=w.follow(u.turf,u.x,u.z);if(!step(u,f[0]*7.5*dt,f[1]*7.5*dt))step(u,rnd(-1,1)*9*dt,rnd(-1,1)*9*dt);face(u,u.x+f[0],u.z+f[1],.15);}continue;}
      u.wt-=dt;if(u.wt<0||u.st>.6){u.wt=rnd(2,6);u.st=0;[u.wx,u.wz]=Math.random()<.5?[u.x,u.z]:spot(t.x,t.z,3,15);}
      if(hyp(u.wx-u.x,u.wz-u.z)>.6){go(u,u.wx,u.wz,3,dt);face(u,u.wx,u.wz,.12);}
    }
    for(let i=0;i<units.length;i++){const a=units[i];if(a.dead||a.kind==='turret')continue;for(let j=i+1;j<units.length;j++){const b=units[j];if(b.dead||Math.abs(b.x-a.x)>1.3)continue;const dx=b.x-a.x,dz=b.z-a.z,d=hyp(dx,dz);if(d<1.3&&d>.01){const p=(1.3-d)*.5/d;if(a.kind!=='player'&&free(a.x-dx*p,a.z-dz*p)){a.x-=dx*p;a.z-=dz*p;}if(b.kind!=='player'&&b.kind!=='turret'&&free(b.x+dx*p,b.z+dz*p)){b.x+=dx*p;b.z+=dz*p;}}}}
    units=units.filter(u=>!(u.dead>1.8)||u.kind==='player');
  }
  function tickThings(dt){
    for(const s of shots){for(let k=0;k<3&&s.life>0;k++){s.x+=s.dx*58*dt/3;s.z+=s.dz*58*dt/3;s.life-=dt/3;if(wall(s.x,s.z)||w.cover(s.x,s.z)){s.life=0;break;}
      for(const u of units){if(u.dead||u.team===s.team||Math.abs(u.x-s.x)>1)continue;if(hyp(u.x-s.x,u.z-s.z)<1&&(hostile(u,s.src)||s.src.kind==='player'&&!u.team)){hurt(u,s.dmg,s.src);s.life=0;break;}}}}
    shots=shots.filter(s=>s.life>0);
    for(const m of mines){m.arm-=dt;if(m.arm<0&&units.some(u=>!u.dead&&hostile(u,m)&&hyp(u.x-m.x,u.z-m.z)<2.4)){m.gone=1;ev('all','boom',{x:m.x,z:m.z,g:m.team});units.forEach(u=>{if(!u.dead&&hostile(u,m)&&hyp(u.x-m.x,u.z-m.z)<7)hurt(u,90,m);});}}mines=mines.filter(m=>!m.gone);
    for(const d of drops){d.t-=dt;for(const p of up())if(d.t>0&&hyp(d.x-p.u.x,d.z-p.u.z)<2.4){d.t=0;let msg={R:'Two lads join you',H:'Patched up',F:'Rapid fire',M:'Two mines',T:'A turret'}[d.k];
      if(d.k==='R'&&!addCrew(p,2)){S.cash[p.gang]+=60;msg='Crew is full, so £60 instead';}if(d.k==='H')p.u.hp=p.u.max;if(d.k==='F')p.rapid+=60;if(d.k==='M')p.mines+=2;if(d.k==='T')p.nests++;toast(p.pid,msg);snd(p.pid,'up');}}drops=drops.filter(d=>d.t>0);
    for(const k in S.truce){S.truce[k]-=dt;if(S.truce[k]<=0){delete S.truce[k];const[a,b]=k.split('-').map(Number);toast(a,`Truce with the ${GANG[b].name} is over`,true);toast(b,`Truce with the ${GANG[a].name} is over`,true);}}
    for(let g=1;g<5;g++)if(S.heat[g]>0)S.heat[g]-=dt;
  }

  /* ----- the phone ----- */
  function ring(p,o,left=20){p.offer={id:nid++,left,total:left,...o};ev(p.pid,'snd',{k:'phone'});}
  function setTruce(a,b,t){S.truce[pair(a,b)]=t;if(raid&&!raid.live&&(raid.g===a&&ts(raid.i).o===b||raid.g===b&&ts(raid.i).o===a))raid=null;}
  function makeOffer(p){
    const G=p.gang,ai=[1,2,3,4].filter(g=>g!==G&&!human(g)&&!S.out[g]),g=ai.length?pick(ai):0,o=[];
    if(g&&!truce(g,G)){const c=Math.round((120+held(G)*45)/10)*10;o.push({t:GANG[g].boss,s:`"Nobody needs to get hurt. ${gbp(c)} and the ${GANG[g].name} leave you be for two minutes."`,y:'Pay '+gbp(c),c,f(){setTruce(g,G,120);toast(G,`Truce with the ${GANG[g].name}`);}});
      if(held(G)>=6)o.push({t:GANG[g].boss,s:`"You're getting big. Take ${gbp(c*1.5)}, stay off our streets for ninety seconds."`,y:'Take the money',c:0,f(){S.cash[G]+=c*1.5;setTruce(g,G,90);}});}
    if(crewOf(p).length<crewMax()-1)o.push({t:'Your cousin Davey',s:'"Two lads from Langley Moor want in. £140 and they start tonight."',y:'Pay £140',c:140,f(){addCrew(p,2);}});
    if(ai.length)o.push({t:'A bent copper',s:'"For £220 I can have a van sat outside your doors. No raids for three minutes."',y:'Pay £220',c:220,f(){S.heat[G]=180;if(raid&&!raid.live&&ts(raid.i).o===G)raid=null;}});
    o.push({t:'Lockup on Dragonville',s:'"Three mines, a turret and a drum mag. £180, no questions."',y:'Pay £180',c:180,f(){p.mines+=3;p.nests++;p.rapid+=80;}});
    const en=TF.filter((t,i)=>ts(i).o&&ts(i).o!==G&&ts(i).g>2&&!live[i]);if(en.length){const t=pick(en);o.push({t:'The barmaid at the Dun Cow',s:`"Half the guards on ${t.name} are on a stag do. I'll keep them drinking for £150."`,y:'Pay £150',c:150,f(){const s=ts(t.i);s.g=Math.ceil(s.g/2);s.re=-60;toast(p.pid,`${t.name} is half empty`);}});}
    ring(p,pick(o));
  }
  function ask(from,g,o){const to=inGang(g).filter(q=>!q.offer||q.offer.f===undefined);if(!to.length){toast(from.pid,'They are on another call. Try again shortly.');return;}for(const q of to)ring(q,o,25);toast(from.pid,`Offer sent to the ${GANG[g].name}`);}
  // everything a player can ask for
  function cmd(pid,c){
    const p=players.get(pid);if(!p||p.down)return;const G=p.gang,i=c.i|0,s=ts(i),t=TF[i],at=s&&hyp(p.u.x-t.x,p.u.z-t.z)<34,mine=s&&s.o===G&&at,pay=n=>{if(S.cash[G]<n){toast(pid,'You cannot cover that',true);return false;}S.cash[G]-=n;return true;};
    switch(c.t){
      case'mine':if(p.mines<1)return toast(pid,'No mines left. Pickups and calls bring more.');p.mines--;mines.push({x:p.u.x,z:p.u.z,team:G,arm:1,kind:'mine'});return snd(pid,'low');
      case'nest':{if(p.nests<1)return toast(pid,'No turrets left');p.nests--;let x=p.u.x-Math.sin(p.u.a)*2.4,z=p.u.z-Math.cos(p.u.a)*2.4;if(!free(x,z))x=p.u.x,z=p.u.z;const old=units.filter(u=>u.kind==='turret'&&u.own===pid&&!u.dead);if(old.length>2)old[0].dead=.001;unit('turret',G,x,z,140).own=pid;return snd(pid,'low');}
      case'upgrade':if(mine&&s.l<5&&!(s.up>0)&&pay(upCost(s.l))){s.up=upTime(s.l);snd(pid,'cash');}return;
      case'guard':if(mine&&s.g<GUARD_CAP&&pay(70)){s.g++;const q=spot(t.x,t.z,4,12);if(live[i])unit('guard',G,q[0],q[1],45,i);snd(pid,'cash');}return;
      case'crew':if(mine&&crewOf(p).length<crewMax()&&pay(90)){addCrew(p);snd(pid,'cash');}return;
      case'turret':if(mine&&pay(130)){p.nests++;snd(pid,'cash');}return;
      case'cab':if(s&&s.o===G){if(units.some(u=>!u.dead&&u.team&&hostile(u,p.u)&&hyp(u.x-p.u.x,u.z-p.u.z)<30))return toast(pid,'No cab will stop in the middle of a gunfight.',true);if(pay(15)){const z=free(t.x,t.z+6)?t.z+6:t.z;tp(p,t.x,z);shout(pid,t.name,G);}}return;
      case'buy':if(at&&s.o!==G&&!t.hq&&!human(s.o)){if(pay(price(i,s.o,s.g,s.l)))capture(i,G);}return;
      case'fight':if(at&&s.o!==G){if(s.o)delete S.truce[pair(s.o,G)];else s.angry=25;toast(pid,'Clear the guards, then hold the ring');}return;
      case'bid':if(s&&s.o&&s.o!==G&&human(s.o)&&!t.hq){const c0=price(i,s.o,s.g,s.l),o=s.o;if(S.cash[G]<c0)return toast(pid,'You cannot cover that',true);
        ask(p,o,{t:`${p.name}, ${GANG[G].name}`,s:`"${gbp(c0)} for ${t.name}. Walk away and nobody gets hurt."`,y:'Take '+gbp(c0),c:0,f(){if(ts(i).o!==o)return;if(S.cash[G]<c0)return toast(o,'Their money was no good',true);S.cash[G]-=c0;S.cash[o]+=c0;capture(i,G);}});}return;
      case'truce':{const g=c.g|0;if(g>0&&g<5&&g!==G&&human(g)&&!truce(g,G))ask(p,g,{t:`${p.name}, ${GANG[G].name}`,s:'"Two minutes of peace. Nobody shoots, nobody takes turf."',y:'Agree a truce',c:0,f(){setTruce(g,G,120);toast(g,`Truce with the ${GANG[G].name}`);toast(G,`Truce with the ${GANG[g].name}`);}});return;}
      case'yes':if(p.offer&&p.offer.id===c.id){const o=p.offer;if(!pay(o.c))return;p.offer=null;p.nextOffer=rnd(45,75);snd(pid,'cash');o.f();}return;
      case'no':if(p.offer&&p.offer.id===c.id){p.offer=null;p.nextOffer=rnd(45,75);}return;
    }
  }

  function tick(dt){
    if(!players.size)return;S.time+=dt;tickTurf(dt);tickUnits(dt);tickThings(dt);tickRaid(dt);nextRaid-=dt;if(nextRaid<0){nextRaid=rnd(40,65);if(!raid)startRaid();}
    for(const p of all()){if(p.down>0){p.down-=dt;if(p.down<=0)revive(p);continue;}if(p.offer){p.offer.left-=dt;if(p.offer.left<=0){p.offer=null;p.nextOffer=rnd(45,75);}}else{p.nextOffer-=dt;if(p.nextOffer<0)makeOffer(p);}}
  }

  /* ----- what the view gets ----- */
  const r1=v=>Math.round(v*10)/10,r2=v=>Math.round(v*100)/100;
  // people and gunfire around one player, sent many times a second
  function snap(pid,sh){const c=players.get(pid)?.u;if(!c)return null;return{T:r2(S.time),u:units.filter(u=>Math.abs(u.x-c.x)<110&&Math.abs(u.z-c.z)<110).map(u=>[u.id,KIND.indexOf(u.kind),u.team,r2(u.x),r2(u.z),r2(u.a%6.2832),Math.ceil(u.hp),u.max,(u.mv?1:0)|(u.dead?2:0),u.turf]),s:sh.filter(q=>Math.abs(q[0]-c.x)<70&&Math.abs(q[1]-c.z)<70).map(q=>[r1(q[0]),r1(q[1]),r2(q[2]),q[3],q[4]])};}
  // money, map and menus, sent a few times a second
  function hud(pid){const p=players.get(pid);if(!p)return null;const G=p.gang,o=p.offer;
    return{gang:G,uid:p.u.id,cash:Math.floor(S.cash[G]),turf:S.turf.map(t=>({o:t.o,g:t.g,l:t.l,till:t.o===G?Math.floor(t.till):0,up:Math.ceil(t.up),angry:t.angry>0?1:0})),
      out:S.out,human:[0,1,2,3,4].map(g=>inGang(g).length),truce:Object.fromEntries(Object.entries(S.truce).map(([k,v])=>[k,Math.ceil(v)])),con:Object.entries(contest).map(([i,c])=>[+i,c.g,r2(c.p),c.foes]),
      raid:raid&&(ts(raid.i).o===G||raid.live)?{g:raid.g,i:raid.i,t:Math.ceil(raid.t),live:raid.live,hold:r2(raid.hold/7)}:null,
      pl:all().map(q=>{const see=q.gang===G||hyp(q.u.x-p.u.x,q.u.z-p.u.z)<90;return{id:q.pid,uid:q.u.id,n:q.name,g:q.gang,x:see?r1(q.u.x):null,z:see?r1(q.u.z):null,down:q.down>0?1:0};}),
      drops:drops.filter(d=>hyp(d.x-p.u.x,d.z-p.u.z)<120).map(d=>[d.id,d.k,r1(d.x),r1(d.z)]),mines:mines.filter(m=>m.team===G).map(m=>[r1(m.x),r1(m.z)]),
      me:{hp:Math.ceil(p.u.hp),max:p.u.max,mines:p.mines,nests:p.nests,rapid:p.rapid,crew:crewOf(p).length,crewMax:crewMax(),down:p.down>0?1:0},
      offer:o?{id:o.id,t:o.t,s:o.s,y:o.y,left:r1(o.left),total:o.total}:null};}
  function pack(){for(const p of all())S.kit[p.pid]={mines:p.mines,nests:p.nests,crew:crewOf(p).length};return JSON.parse(JSON.stringify(S));}
  return{S,join,leave,move,cmd,tick,snap,hud,pack,capture,makeOffer,players,get units(){return units;},get raid(){return raid;},set raid(v){raid=v;},
    drain(){const e=events,f=fired;events=[];fired=[];return{e,f};},for:(pid,e)=>{const g=players.get(pid)?.gang;return e.filter(x=>x.to==='all'||x.to===g||x.to===pid);}};
}
