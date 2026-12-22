import {K,clamp,closest} from './geometry.js';

// Shared by the mesh, sliding leaves, door sensors and passenger controller.
// u is forward, v is to the right of the direction of travel.
export const cabins={
  rail:{length:18,width:2.94,floor:.83,doors:[-5.94,5.94],accent:0xb62b32},
  subway:{length:17,width:2.94,floor:.83,doors:[-6.54,-2.18,2.18,6.54],accent:0x168eae},
  tram:{length:13.6,width:2.45,floor:.44,doors:[-4.5,0,4.5],accent:0x367fc2},
  bus:{length:10.4,width:2.45,floor:.44,doors:[-3.5,0,3.5],accent:0x329478}
};
// A single layout for the rendered cushions, picking and reservations.
for(const [type,spec] of Object.entries(cabins)){
  const r=spec.width/2,seats=spec.seats=[];
  const ends=[-spec.length/2,...spec.doors.flatMap(d=>[d-.8,d+.8]),spec.length/2];
  for(const side of [-1,1])for(let i=0;i<ends.length;i+=2){
    const len=ends[i+1]-ends[i],x=(ends[i]+ends[i+1])/2;
    if(len<1.38)continue;
    const forward=type==='rail'&&len>2;
    const count=Math.floor(forward?(len-.25)/1.04:(len-.28)/.55);
    const step=(len-(forward?.25:.28))/count;
    for(let j=0;j<count;j++){
      const u=x+step*(j-(count-1)/2);
      for(const d of forward?[.31,.79]:[.35]){
        seats.push({id:seats.length,u,v:side*(r-d),forward,width:forward?.455:step-.02,
          facing:forward?0:side*Math.PI/2});
      }
    }
  }
}
export function localPoint(car,p){
  const c=Math.cos(car.angle),s=Math.sin(car.angle),x=p.x-car.x,y=p.y-car.y;
  return {u:x*c+y*s,v:x*s-y*c};
}
export function worldPoint(car,u,v){
  const c=Math.cos(car.angle),s=Math.sin(car.angle);
  return {x:car.x+c*u+s*v,y:car.y+s*u-c*v};
}
export function opening(m,time){
  if(m.v>.05||!(m.until>time))return 0;
  const t=clamp(Math.min(time-m.arrival-.22,m.until-time-.35)/.88,0,1);
  return t*t*(3-2*t);
}
export function doorAt(spec,u){
  return spec.doors.find(d=>Math.abs(u-d)<.59);
}
export function doorLeaf(g){
  const box=(x,z,w,h,col,k=K.metal)=>g.box(x,0,z,w,h<.1?.092:.074,h,0,col,k);
  box(0,.42,.78,.84,0xd7dee1);
  box(0,2.02,.78,.24,0xd7dee1);
  for(const s of [-1,1])box(s*.35,1.37,.08,1.06,0x24343f);
  box(0,.79,.78,.07,0xfec434);
  box(0,.12,.78,.09,0x283740);
}
export function carriage(g,type,end,variant=0){
  const {length:l,width:w,floor,doors,accent:base}=cabins[type],half=l/2,r=w/2;
  const train=type==='rail'||type==='subway';
  const accent=variant?[base,{rail:0x17699a,subway:0x21428b,tram:0xb12932,bus:0x176899}[type],
    {rail:0x257255,subway:0xb14223,tram:0x27826a,bus:0xba3436}[type]][variant]:base;
  const dark=0x263542,white=0xe6e8e4,steel=0x939fa7,gold=0xfcc042;
  const b=(u,v,h,a,d,t,col,k=K.metal)=>g.box(u,-v,floor+h,a,d,t,0,col,k);
  b(0,0,-.13,l,w,.26,0x545e68,K.concrete);
  b(0,0,2.38,l,w,.24,white);
  b(0,0,2.56,l*.53,w*.61,.18,steel);
  b(0,0,-.34,l*.57,w*.67,.28,dark);
  for(const s of [-1,1]){
    for(const a of [-1,1]){
      if(train||type==='tram'){
        b(s*(half-2),a*(r-.35),type==='tram'?-.25:-.56,2.25,.25,type==='tram'?.28:.48,dark);
        for(const offset of [-.78,.78])b(s*(half-2)+offset,a*(r-.24),type==='tram'?-.27:-.54,.55,.09,type==='tram'?.36:.55,0x44484a);
      }else{
        b(s*(half-2),a*(r-.16),-.09,.84,.34,.52,0x202428);
        b(s*(half-2),a*(r-.16),-.09,.6,.35,.72,0x202428);
        b(s*(half-2),a*(r-.16),-.09,.38,.37,.38,steel);
      }
    }
    if(type==='tram'){
      b(0,s*r,2.46,l-.12,.17,.22,accent);
      b(0,s*r,-.19,l-.27,.13,.29,accent);
      for(const u of [-2.26,2.26])b(u,s*(r-.18),2.72,2.43,.22,.21,dark);
      b(s*(half+.08),0,-.13,.37,.45,.21,dark);
    }
    if(train){
      b(0,s*r,-.18,l,.13,.23,accent);
      b(0,s*(r-.21),2.55,l-.2,.33,.13,steel);
    }
    b(0,s*.57,2.23,l-.3,.16,.053,0xfff4db,K.light);
    b(0,s*r,2.21,l,.125,.17,accent);
    b(0,s*(r-.54),1.99,l-.3,.047,.047,steel);
    for(const d of doors){
      b(d,s*(r-.09),.014,1.58,.22,.025,gold);
      for(const a of [-1,1]){
        b(d+.81*a,s*r,1.07,.095,.15,2.14,dark);
        b(d+a*.93,s*(r-.57),1.13,.052,.052,2.26,gold);
      }
    }
    const ends=[-half,...doors.flatMap(d=>[d-.8,d+.8]),half];
    for(let i=0;i<ends.length;i+=2){
      const x=(ends[i]+ends[i+1])/2,len=ends[i+1]-ends[i];
      b(x,s*r,.42,len,.11,.84,white);
      b(x,s*r,.55,len,.13,.31,accent);
      b(x,s*r,2,len,.12,.29,dark);
      b(x,s*r,.85,len,.14,.08,dark);
      const n=Math.ceil(len/1.76);
      for(let j=0;j<=n;j++)b(ends[i]+len*j/n,s*r,1.37,.088,.12,1.05,dark);
      if(len<1.38)continue;
      if(type==='rail'&&len>2){
        b(x,s*(r-.41),1.86,len-.16,.73,.05,steel);
        continue;
      }
      b(x,s*(r-.33),.38,len-.31,.51,.24,dark);
      for(let j=1;j<n;j++){
        const u=ends[i]+len*j/n;
        b(u,s*(r-.54),1.88,.038,.045,.24,steel);
        b(u,s*(r-.54),1.76,.22,.045,.055,gold);
      }
    }
    const cab=!train||end===s||end===2;
    const u=s*(half-.06);
    if(cab){
      b(u,0,.49,.15,w,.98,white);
      b(u,0,.45,.18,w,.32,accent);
      b(u,0,2.08,.14,w,.38,dark);
      b(u,0,2.06,.16,.94,.085,0xffc464,K.light);
      b(u,0,1.4,.15,.07,1.05,dark);
      if(type==='tram'||train){
        b(u+s*.079,0,.24,.14,w-.12,.34,dark);
        b(u+s*.087,0,.81,.11,w-.15,.09,accent);
        for(const a of [-1,1])b(u,a*(r-.1),1.42,.19,.16,1.11,dark);
      }
      b(u-s*.25,0,.91,.46,w-.32,.17,dark);
      for(const a of [-1,1])b(u+s*.11,a*.83,.63,.1,.38,.16,s>0?0xfff4d2:0xff312f,K.light);
    }else{
      b(u+s*.18,0,-.05,.64,1.26,.1,steel);
      b(u+s*.18,0,2.17,.64,1.35,.18,dark);
      for(const a of [-1,1]){
        b(u,a*(r+.63)/2,1.13,.12,r-.63,2.26,white);
        for(let j=0;j<4;j++)b(u+s*.09*j,a*.66,1.08,.078,.09,2.16,dark);
      }
    }
  }
  for(const {u,v,forward,width} of cabins[type].seats){
    if(forward){
      b(u,v,.3,.32,.27,.54,dark);
      b(u,v,.51,.49,width,.14,accent,K.plain);
      b(u-.24,v,.92,.1,width,.81,accent,K.plain);
      b(u-.24,v,1.31,.13,.39,.14,white);
    }else{
      b(u,v,.51,width,.5,.1,accent,K.plain);
      b(u,v+Math.sign(v)*.21,.75,width,.13,.45,accent,K.plain);
    }
  }
  if(type==='rail'||type==='tram'){
    g.beam([0,0,floor+2.6],[-1.6,0,4.28],.08,.08,dark);
    g.beam([-1.6,0,4.28],[0,0,5.64],.08,.08,dark);
    b(0,0,5.64-floor,.12,1.8,.08,dark);
  }
}

export function metroHalls(envs){
  const tracks=envs.flatMap(e=>e.railways.filter(r=>r.underground));
  const stations=envs.flatMap(e=>e.rail_stops||[]).filter(s=>s.mode==='subway');
  const halls=[];
  const portals=envs.flatMap(e=>e.portals||[]);
  for(const stop of stations){
    if(halls.some(h=>h.stop===stop||stop.id!=null&&h.stop.id===stop.id))continue;
    let best=6,angle,track;
    for(const r of tracks)for(let i=1;i<r.coords_m.length;i++){
      const q=closest(stop.x,stop.y,r.coords_m[i-1],r.coords_m[i]);
      if(q.d<best){best=q.d;angle=q.angle;track=r;}
    }
    if(angle==null)continue;
    halls.push({...stop,angle,stop,z:track.trackZ??0,track,partner:null});
  }
  // Match tracks only after depth assignment. In a stacked interchange
  // the closest stop in plan view may be on an entirely different line.
  const mates=new Map();
  for(const h of halls){
    const dist=a=>Math.hypot(a.x-h.x,a.y-h.y);
    const other=halls.filter(a=>{
      if(a===h||Math.abs(h.z-a.z)>=1.5||dist(a)>=75||dist(a)<=3)return false;
      if(!(a.name&&a.name.toLowerCase()===h.name?.toLowerCase()||a.areas?.some(id=>h.areas?.includes(id))))return false;
      if(Math.abs(Math.cos(a.angle-h.angle))<=.93)return false;
      const uv=localPoint(h,a);
      return Math.abs(uv.u)<65&&Math.abs(uv.v)>3.2&&Math.abs(uv.v)<28;
    }).sort((a,b)=>Math.abs(localPoint(h,a).v)-Math.abs(localPoint(h,b).v)||dist(a)-dist(b))[0];
    if(other)mates.set(h,other);
  }
  for(const h of halls){
    const other=mates.get(h),mate=mates.get(other)===h?other.stop:null;
    const offset=mate?localPoint(h,mate).v:0;
    const island=Math.abs(offset)>=4.4;
    if(island?offset<0:offset>0)h.angle+=Math.PI;
    if(island)h.partner=mate;
    const shift=island?Math.min(3.65,Math.abs(offset)*.5):3.65;
    Object.assign(h,worldPoint(h,0,shift));
  }
  for(const h of halls){
    const pair=halls.find(a=>a.stop===h.partner&&a.partner===h.stop&&Math.abs(a.z-h.z)<1.5);
    if(pair){
      const first=h.stop.x<pair.stop.x||h.stop.x===pair.stop.x&&h.stop.y<pair.stop.y;
      const ref=first?h:pair;
      const mid={x:(h.stop.x+pair.stop.x)/2,y:(h.stop.y+pair.stop.y)/2};
      // Both travel directions share the same island. Project the opposite
      // track, even when the reference frame belongs to the paired hall.
      const other=first?pair:h;
      const half=Math.max(.85,Math.abs(localPoint({...ref.stop,angle:ref.angle},other.stop).v)*.5-1.65);
      h.island={...mid,angle:ref.angle,half,first};
    }
  }
  for(const h of halls)h.gates=platformGates(h,portals);
  return halls;
}

// These heads are shared by the walking and seated versions of a rider.
// Styles 0..3 are men, styles 4..7 are women. Hair wraps around the skull with clearance.
export function head(g,z,style){
  const idx=Math.abs(Math.floor(style||0))%8;
  const female=idx>=4;
  const skin=[0xffd4ad,0xd29971,0xf2bc96,0x966449,0xfce0c7,0xe9ae85,0xd29971,0xf0c6a9][idx];
  const hair=[0x392921,0x171b23,0x5c3c28,0xaaa59b,0xc99c58,0x4c2d20,0x1c1817,0x8d3e2a][idx];
  const b=(x,y,h,w,d,l,c,k=K.plain)=>g.box(x,y,z+h,w,d,l,0,c,k);
  b(0,0,-.17,female?.11:.13,female?.12:.14,.15,skin);
  b(.022,0,0,female?.205:.219,female?.21:.225,.245,skin);
  b(.013,0,.119,female?.25:.265,female?.25:.26,idx===3?.066:.106,hair);
  const long=idx===4||idx===7;
  const bob=idx===5;
  b(-.092,0,long?-.062:bob?-.02:.025,.075,.246,long?.38:bob?.27:.174,hair);
  for(const side of [-1,1]){
    b(-.004,side*.112,long?-.038:bob?-.005:.057,.15,.035,long?.29:bob?.19:.09,hair);
    b(.135,side*.052,.018,.012,.029,.026,0x342c28);
    if(idx===3||idx===5)b(.14,side*.054,.017,.02,.092,.057,0x444955);
  }
  if(idx===1){
    b(.015,0,.174,.277,.28,.069,0xe2e1de,K.paint);
    b(.15,0,.148,.121,.27,.031,0x354153);
  }
  if(idx===0)b(.098,0,-.105,.09,.227,.072,hair);
  if(female){
    // Subtle lip accent
    b(.132,0,-.062,.014,.065,.022,0xc4696e);
    if(idx===6){
      // High ponytail at back (-X)
      b(-.145,0,.09,.06,.08,.06,0xd99d46);
      b(-.185,0,-.03,.08,.09,.26,hair);
    }
    if(idx===7){
      // Beret hat
      b(.01,0,.175,.285,.285,.065,0x7d3240);
      b(.01,0,.145,.24,.24,.035,0x5a232e);
    }
  }
}
export function rider(g,style,withHead=true){
  const idx=Math.abs(Math.floor(style||0))%8;
  const female=idx>=4;
  const skirt=idx===4||idx===6;
  const shift=withHead?0:-.07;
  const b=(u,v,h,l,w,d,c,k=K.plain)=>g.box(u+shift,v,h,l,w,d,0,c,k);
  b(0,0,.88,female?.25:.29,female?.31:.357,.56,0xe2e2e2,K.paint);
  if(withHead)head(g,1.33,idx);
  const thighCol=skirt?0xe2e2e2:0x384459;
  const shinCol=skirt?0xf0c6a9:0x344256;
  if(skirt)b(.06,0,.64,.36,.36,.16,0xe2e2e2,K.paint);
  for(const s of [-1,1]){
    b(.13,s*(female?.09:.105),.61,.41,female?.14:.16,.15,thighCol,skirt?K.paint:K.plain);
    b(.29,s*(female?.09:.105),.34,.15,female?.13:.16,.42,shinCol);
    b(.35,s*(female?.09:.105),.1,.26,female?.13:.16,.15,0x262a30);
    b(.04,s*(female?.178:.202),.91,.16,female?.075:.087,.36,0xcdd1d4,K.paint);
    b(.16,s*(female?.168:.19),.76,.32,female?.08:.095,.105,0xe0dfda,K.paint);
  }
}

// Give connected bores and both directions of the same line one datum.
// Keep it across tile refits. Separate nearby unrelated lines vertically.
export function subwayLevels(tracks,heights,height){
  const keys=new Map(),groups=new Set();
  for(const r of tracks){
    const refs=(r.routes||[]).filter(a=>a.mode==='subway'&&a.ref).map(a=>'line:'+a.ref);
    // An XY crossing or a depot connector must not collapse two named
    // lines onto one level. Anonymous ways connect by endpoint only.
    const nodes=refs.length?[]:[r.coords_m[0],r.coords_m.at(-1)].map(p=>'node:'+p[0]+','+p[1]);
    const ids=[...refs,'way:'+(r.id||r.coords_m[0]),...nodes];
    const found=new Set(ids.map(id=>keys.get(id)).filter(Boolean));
    const g=found.values().next().value||{ids:new Set(),tracks:[]};
    groups.add(g);
    for(const other of found)if(other!==g){
      for(const id of other.ids){keys.set(id,g);g.ids.add(id);}
      g.tracks.push(...other.tracks);groups.delete(other);
    }
    for(const id of ids){keys.set(id,g);g.ids.add(id);}
    g.tracks.push(r);
  }
  const adjacent=[];
  const busy=g=>g.tracks.some(r=>r.routes?.some(a=>a.ref));
  const order=g=>busy(g)?[...g.ids].some(id=>id.startsWith('line:')&&heights.has(id))?2:1:0;
  for(const g of [...groups].sort((a,b)=>order(b)-order(a)||b.tracks.length-a.tracks.length)){
    const known=[...g.ids].find(id=>heights.has(id));
    if(known)g.z=heights.get(known);
    else{
      let low=Infinity;
      for(const r of g.tracks)for(const p of [r.coords_m[0],r.coords_m.at(-1)])
        low=Math.min(low,height(p[0],p[1]));
      g.z=Math.floor(low)-29;
    }
    if(busy(g))while(adjacent.some(z=>Math.abs(g.z-z)<11))g.z-=11;
    if(busy(g))adjacent.push(g.z);
    for(const id of g.ids)if(!id.startsWith('node:'))heights.set(id,g.z);
    for(const r of g.tracks)r.trackZ=g.z;
  }
  // Propagate the nearest named level along otherwise untagged connectors.
  const ends=new Map();
  for(const g of groups)if(busy(g))for(const r of g.tracks)
    for(const pt of [r.coords_m[0],r.coords_m.at(-1)])ends.set('node:'+pt[0]+','+pt[1],g.z);
  for(const g of groups)if(!busy(g)){
    const joint=[...g.ids].find(id=>ends.has(id));
    if(joint)for(const r of g.tracks)r.trackZ=ends.get(joint);
  }
}

// Shared by pedestrian routing, concourse geometry and boarding.
export function platformGate(h,end=1){
  const frame=h.island||h;
  const angle=frame.angle+(h.island?(end<0?Math.PI:0):-Math.PI/2);
  return {...worldPoint(frame,end*(h.island?40:32),h.island?0:2.1),angle,z:h.z+1.05,endSign:end};
}

// Only split the concourses when exits really straddle the station.
// Keep one gate for a bank of adjacent doors close to the midpoint.
export function platformGates(h,portals){
  const frame=h.island||h;
  const offsets=portals.filter(p=>p.mode==='subway'&&p.name?.toLowerCase()===h.name?.toLowerCase()&&
    Math.hypot(p.x-frame.x,p.y-frame.y)<520).map(p=>localPoint(frame,p).u);
  const low=Math.min(...offsets),high=Math.max(...offsets);
  const signs=low< -22&&high>22&&high-low>68?[-1,1]:[offsets.reduce((a,b)=>a+b,0)<0?-1:1];
  return signs.map(d=>platformGate(h,d));
}
