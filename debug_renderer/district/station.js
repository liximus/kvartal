import {escalator,stairs as buildStairs} from './escalator.js';
import {stationFlow} from './passengers.js';
import {Indoor} from './indoor.js';
import {Batch,K,edge,clamp,inside,cleanRing} from './geometry.js';
import {platformGates,worldPoint,localPoint} from './carriages.js';
import {icon,node} from './icons.js';

const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const bearing=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x);
const same=(a,b)=>!!a&&a.toLowerCase()===b?.toLowerCase();
const point=(p,angle,d,z=p.z)=>({...worldPoint({...p,angle},d,0),z});
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const xy=p=>[p.x,p.y,p.z];

// Split the mapped two-exit centreline at its midpoint, retaining bends on
// each side of the landing. Positions are east/north metres in the city grid.
export function crossingPath(path){
  if(!path||path.length<2)return null;
  let length=0;
  const pts=path.map(([x,y],i)=>{
    if(i)length+=Math.hypot(x-path[i-1][0],y-path[i-1][1]);
    return {x,y,s:length};
  });
  if(length<10)return null;
  function sample(s){
    const i=pts.findIndex(q=>q.s>=s);
    if(i<=0)return i===0?pts[0]:pts.at(-1);
    const a=pts[i-1],b=pts[i],t=(s-a.s)/Math.max(.001,b.s-a.s);
    return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
  }
  const mid=length*.5;
  return {length,pts,sample,center:sample(mid),angle:bearing(sample(mid-2),sample(mid+2))};
}

// A concourse can touch the *side* of a platform or the end of a
// narrow spur. Test clearance on the platform side of the actual wall.
export function platformAccess(pl,buildings){
  let gate,best=Infinity;
  for(const b of buildings){
    if(!b.station||pl.name&&!same(pl.name,b.station))continue;
    if(b.centroid_m&&Math.hypot(pl.x-b.centroid_m[0],pl.y-b.centroid_m[1])>pl.w/2+180)continue;
    const ring=cleanRing(b.footprint_m||b.sections[0].footprint_m);
    for(let i=0;i<ring.length;i++){
      const e=edge(ring[i],ring[(i+1)%ring.length]);
      if(e.len<2.6)continue;
      for(let j=0;j<Math.ceil(e.len/1.6);j++){
        const u=clamp(e.len/2+(j%2?1:-1)*Math.ceil(j/2)*1.6,1.3,e.len-1.3);
        const clear=(du,d)=>inside(...e.at(u+du,d).slice(0,2),pl.polygon_m);
        if(!clear(0,.66)||!clear(-1.04,1.2)||!clear(1.04,1.2)||!clear(0,2.4))continue;
        if(!inside(...e.at(u,-.9).slice(0,2),ring))continue;
        const cost=Math.abs(u-e.len/2)+(clear(0,-.7)?8:0)+(clear(0,4)?0:4)+
          (clear(0,9)?0:2);
        if(cost>=best)continue;
        const [x,y]=e.at(u,.65);
        gate={x,y,angle:e.angle+Math.PI/2,station:b.station};best=cost;
        if(!best)return gate;
      }
    }
  }
  return gate;
}

// A menu only needs the mapped destinations. In particular it must not build
// a vestibule or change the player's layer just to preview a metro platform.
export function stationDestinations(a,origin,initial,gate,forWalk=false){
  const byHall=new Map();
  const gates=h=>{
    if(!byHall.has(h))byHall.set(h,platformGates(h,a.portals));
    return byHall.get(h);
  };
  const nearest=(h,p)=>gates(h).reduce((a,b)=>dist(a,p)<=dist(b,p)?a:b);
  const world=a.game.world;
  const metro=!!initial||origin?.mode==='subway';
  const underpass=!metro&&origin?.mode==='underpass';
  const chosen=initial&&(gate||nearest(initial,origin||initial));
  const anchor=initial?.stop||initial||{x:origin.station_x??origin.x,y:origin.station_y??origin.y};
  const name=underpass?(origin.name||'Подземный переход'):(initial?.name||origin?.name||'Станция');
  const ends=[];

  if(initial){
    const related=h=>h===initial||dist(h,anchor)<255&&(
      same(h.name,name)||h.areas?.some(id=>initial.areas?.includes(id))||dist(h,anchor)<72);
    for(const h of [initial,...(a.metro?.halls||a.game.life.halls||[])]){
      if(!related(h))continue;
      const dup=ends.some(b=>{
        if(!b.hall)return false;
        if(b.hall===h||b.hall.stop===h.stop||b.hall.partner===h.stop)return true;
        if(Math.abs(b.hall.z-h.z)<1.5&&dist(b.hall,h)<35&&Math.abs(Math.cos(b.hall.angle-h.angle))>.92){
          return same(b.hall.name,h.name)||dist(b.hall,h)<8;
        }
        return false;
      });
      if(dup)continue;
      const line=h.track?.routes?.find(r=>r.ref)||h.lines?.[0];
      const label=[line?.ref,h.name].filter(Boolean).join(' · ')||'Платформа';
      ends.push({...nearest(h,chosen),hall:h,name:label,colour:line?.color||line?.colour});
    }
  }

  const arms=(metro||underpass)?[]:a.arms.filter(b=>same(b.station,name)&&dist({x:b.b[0],y:b.b[1]},anchor)<230);
  if(!metro&&!underpass){
    const samePlatform=(p1,p2)=>{
      if(!p1||!p2)return false;
      if(p1===p2)return true;
      if(p1.id&&p2.id&&p1.id===p2.id)return true;
      if(p1.ref&&p2.ref&&p1.ref===p2.ref)return true;
      if(p1.polygon_m&&p2.polygon_m){
        for(const [x1,y1] of p1.polygon_m)for(const [x2,y2] of p2.polygon_m){
          if(Math.hypot(x1-x2,y1-y2)<6.5)return true;
        }
      }
      return Math.abs(Math.cos(p1.angle-p2.angle))>.85&&
        Math.abs(localPoint(p2,p1).v)<7.5&&
        Math.abs(localPoint(p2,p1).u)<(p1.w+p2.w)/2+18;
    };
    for(const b of arms){
      const matchPl=a.platforms.find(p=>['rail','light_rail','subway'].includes(p.mode)&&inside(b.b[0],b.b[1],p.polygon_m));
      const dup=ends.some(q=>matchPl&&q.pl?samePlatform(q.pl,matchPl):dist({x:b.b[0],y:b.b[1]},q)<6);
      if(dup)continue;
      ends.push({x:b.b[0],y:b.b[1],z:b.b[2],angle:b.angle+Math.PI,arm:b,pl:matchPl||null,name:'Платформа '+(matchPl?.ref||ends.length+1)});
    }
    const orderedPlats=a.platforms.slice().sort((p1,p2)=>(p1.gate?0:1)-(p2.gate?0:1)||dist(p1,anchor)-dist(p2,anchor));
    for(const pl of orderedPlats){
      if(!['rail','light_rail','subway'].includes(pl.mode)||pl.w<12||dist(pl,anchor)>165||
         (pl.name||pl.gate?.station)&&!same(pl.name||pl.gate.station,name)||
         ends.some(q=>samePlatform(q.pl,pl)||inside(q.x,q.y,pl.polygon_m)))continue;
      const points=[-.37,.37,-.24,.24,0].map(t=>worldPoint(pl,t*pl.w,0)).filter(p=>inside(p.x,p.y,pl.polygon_m));
      const start=pl.gate||points.sort((a,b)=>dist(a,origin)-dist(b,origin))[0];
      if(!start)continue;
      ends.push({...start,z:world.floor(start.x,start.y),angle:start.angle??(pl.angle+(localPoint(pl,start).u<0?Math.PI:0)),pl,name:'Платформа '+(pl.ref||ends.length+1)});
      if(ends.length>=6)break;
    }
  }

  const platforms=ends.slice();
  // Filter portals FIRST so exit numbering is clean and consecutive.
  const rawEntries=[...new Set([...a.portals,origin])].filter(Boolean).filter(p=>{
    if(underpass)return p.mode==='underpass'&&p.underpass_id===origin.underpass_id;
    if(metro!==(p.mode==='subway'))return false;
    if(p.mode==='underpass')return false;
    if(p!==origin&&!same(p.name,name)&&!platforms.some(b=>same(p.name,b.hall?.name)))return false;
    if(dist(p,anchor)>520)return false;
    if(forWalk&&initial&&nearest(initial,p).endSign!==chosen.endSign)return false;
    return true;
  }).sort((x,y)=>(Number(x.ref)||999)-(Number(y.ref)||999)||x.x-y.x||x.y-y.y);

  // Two sets of doors often share one numbered exit. Prefer the actual
  // entrance used by the player. Keep distant or different exits distinct.
  if(!forWalk&&!underpass){
    for(let i=rawEntries.length-1;i>=0;i--){
      const p=rawEntries[i];
      if(!p.ref)continue;
      const match=rawEntries.findIndex(q=>q.ref===p.ref&&same(q.name,p.name)&&dist(p,q)<32);
      if(match<0||match===i)continue;
      if(p===origin)rawEntries[match]=p;
      rawEntries.splice(i,1);
    }
  }
  let seq=0,free=1;
  const refs=new Set(rawEntries.map(p=>String(p.ref||'')));
  for(const p of rawEntries){
    if(ends.some(q=>q.portal&&dist(q.portal,p)<.65))continue;
    if(seq>=12&&p!==origin)continue;
    seq++;
    while(refs.has(String(free)))free++;
    const num=p.ref?String(p.ref):String(free++);
    const shortDesc=p.desc&&p.desc.length<=18?' · '+p.desc:'';
    const label='Выход '+num+shortDesc;
    const z=world.height(p.x,p.y);
    // Parallel doors in one facade share a flat lobby and one descent.
    const bank=forWalk&&!underpass&&ends.find(q=>{
      if(!q.portal||Math.abs(q.z-z)>1.4||Math.cos(q.portal.yaw_rad-p.yaw_rad)<.85)return false;
      const uv=localPoint(q,p);
      return Math.abs(uv.u)<1.25&&Math.abs(uv.v)<15;
    });
    if(bank){
      bank.ports.push(p);bank.labels.push(label);bank.nums.push(num);
      continue;
    }
    ends.push({x:p.x,y:p.y,z,angle:p.yaw_rad+Math.PI/2,portal:p,ports:[p],labels:[label],nums:[num],name:label});
  }
  for(const q of ends)if(q.ports?.length>1){
    const offsets=q.ports.map(p=>localPoint(q,p).v);
    const lo=Math.min(...offsets),hi=Math.max(...offsets);
    Object.assign(q,worldPoint(q,0,(lo+hi)/2));
    q.width=(hi-lo)/2+1.6;
    q.name='Выходы '+q.nums.join(', ');
  }
  return {ends,name,hub:anchor,metro,underpass,arms,origin};
}

export function stationPlan(a,origin,initial,gate){
  const {ends,name,metro,underpass,arms}=stationDestinations(a,origin,initial,gate,true);
  if(!ends.length)return;
  const world=a.game.world;
  const graph=underpass&&a.envs?.flatMap(e=>e.underpasses||[]).find(q=>q.id===origin.underpass_id);
  const route=graph&&crossingPath(graph.path);
  const streetExits=ends.filter(q=>q.portal);
  // Compute hub center and elevation depending on mode.
  const hub={x:0,y:0,z:0};
  for(const q of ends){hub.x+=q.x/ends.length;hub.y+=q.y/ends.length;}

  let atGrade=false;
  if(underpass){
    const minExitZ=Math.min(...streetExits.map(q=>q.z));
    hub.z=Math.min(world.height(hub.x,hub.y),minExitZ)-3.6;
  }else if(metro){
    const minExitZ=streetExits.length?Math.min(...streetExits.map(q=>q.z)):world.height(hub.x,hub.y);
    hub.z=Math.min(world.height(hub.x,hub.y),minExitZ)-7.6;
  }else if(arms.length){
    const [x,y,z]=arms[0].a;
    Object.assign(hub,{x,y,z});
  }else{
    // Surface / MCC concourse: NEVER bury at -7.6m when platforms and portals are near grade!
    const zs=ends.map(q=>q.z);
    const spread=Math.max(...zs)-Math.min(...zs);
    if(spread<=3.5){
      atGrade=true;
      hub.z=zs.reduce((s,z)=>s+z,0)/zs.length;
    }else{
      hub.z=Math.min(...zs)+Math.min(5.2,spread*0.6);
    }
  }

  // Split branches into two opposing walls of the rectangular vestibule.
  let sideA=[],sideB=[];
  if(underpass){
    // Pair exits across the longest axis.
    let bestA=ends[0],bestB=ends[0],maxD=-1;
    for(const p of ends)for(const q of ends){
      const d=dist(p,q);
      if(d>maxD){maxD=d;bestA=p;bestB=q;}
    }
    hub.angle=maxD>.5?bearing(bestA,bestB):(ends[0].angle||0);
    if(route&&ends.length===2){
      Object.assign(hub,route.center,{angle:route.angle});
      hub.z=Math.min(world.height(hub.x,hub.y),...ends.map(q=>q.z))-3.65;
    }
    for(const q of ends){
      if(localPoint(hub,q).u<=0)sideA.push(q);
      else sideB.push(q);
    }
    if(!sideA.length&&sideB.length>1)sideA.push(sideB.shift());
    if(!sideB.length&&sideA.length>1)sideB.push(sideA.pop());
  }else{
    sideA=ends.filter(q=>!q.portal);
    sideB=ends.filter(q=>q.portal);
    if(sideA.length&&sideB.length){
      const avg=arr=>({x:arr.reduce((s,q)=>s+q.x,0)/arr.length,y:arr.reduce((s,q)=>s+q.y,0)/arr.length});
      const pA=avg(sideA),pB=avg(sideB);
      hub.angle=dist(pA,pB)>.5?bearing(pA,pB):(sideB[0].angle||0);
    }else{
      hub.angle=ends[0].angle||0;
    }
  }

  // Sort along the vestibule's local v axis so corridors don't cross each other.
  sideA.sort((p,q)=>localPoint(hub,p).v-localPoint(hub,q).v);
  sideB.sort((p,q)=>localPoint(hub,p).v-localPoint(hub,q).v);

  const slotSpacing=4.2;
  const maxPerSide=Math.max(1,sideA.length,sideB.length);
  hub.wid=Math.max(8.0,maxPerSide*slotSpacing+2.0);
  if(underpass&&ends.length===2)hub.wid=3.7;
  hub.len=underpass?Math.min(5.2,(route?.length||28)*.19):12.0;
  hub.height=underpass?3.2:4.2;
  hub.radius=Math.hypot(hub.len/2,hub.wid/2); // kept for compatibility

  const slots=[];
  const assignSide=(arr,side)=>{
    const count=arr.length;
    arr.forEach((q,idx)=>{
      const slotV=(idx-(count-1)/2)*slotSpacing;
      const u=side*hub.len/2;
      const end=worldPoint(hub,u,slotV);
      end.z=hub.z;
      const exitAngle=hub.angle+(side<0?Math.PI:0);
      q.end=end;q.exitAngle=exitAngle;q.slotSide=side;q.slotV=slotV;
      slots.push({q,side,slotV,u,angle:exitAngle,end});
    });
  };
  assignSide(sideA,-1);
  assignSide(sideB,1);

  // Clean, direct, non-looping corridor routing.
  for(const q of ends){
    const dz=hub.z-q.z;
    const isTall=Math.abs(dz)>2.2;
    const useEscalator=!underpass&&!atGrade&&(metro||isTall);
    const vestibuleDepth=underpass?.45:atGrade?1.4:(q.width||q.portal?.attached)?5.0:q.portal?1.3:q.hall?.island?4.2:.95;
    q.begin=point(q,q.angle,vestibuleDepth);
    const gate=point(q.end,q.exitAngle,3.2);
    const controls=[q,q.begin];

    if(underpass&&route&&ends.length===2){
      const forward=dist(q,route.pts[0])<dist(q,route.pts.at(-1));
      const limit=(route.length-hub.len)*.5;
      const run=Math.min(limit-.55,Math.max(4.5,Math.abs(dz)*1.9)+.45);
      const turnPoints=route.pts.map(p=>({...p,s:forward?p.s:route.length-p.s}))
        .filter(p=>p.s>1.3&&p.s<limit-1.1&&Math.abs(p.s-run)>.7);
      turnPoints.push({...route.sample(forward?run:route.length-run),s:run});
      for(const p of turnPoints.sort((a,b)=>a.s-b.s)){
        controls.push({x:p.x,y:p.y,z:q.z+dz*clamp((p.s-.45)/(run-.45),0,1)});
      }
    }else if(atGrade){
      if(dist(q.begin,q.end)>5.0)controls.push(gate);
    }else if(q.arm&&dist(q.begin,q.end)<3.0){
      // Direct join from bridge arm
    }else{
      const slopeRatio=useEscalator?2.12:1.9;
      const run=Math.max(3.6,Math.abs(dz)*slopeRatio);
      const toGate=bearing(q.begin,gate);
      const aligned=Math.cos(toGate-q.angle)>.4;
      let slopeStart=q.begin;
      let slopeAngle=q.angle;
      if(!aligned){
        // One short flat landing turn so the flight faces TOWARD the vestibule.
        slopeAngle=toGate;
        slopeStart=point(q.begin,slopeAngle,2.4);
        controls.push(slopeStart);
      }else if(dist(q.begin,gate)>run+3.5){
        slopeAngle=toGate;
      }
      const dGate=dist(slopeStart,gate);
      const clampedRun=underpass?Math.min(run,Math.max(1.2,dist(slopeStart,q.end)-.8)):q.arm?Math.max(3.0,Math.min(run,dGate-0.5)):run;
      const top=point(slopeStart,slopeAngle,clampedRun,hub.z);
      controls.push(top);
      // Gentle single corner approach to the vestibule doorway gate (no spirals!)
      if(dist(top,gate)>2.5&&(!underpass||dist(top,q.end)>4.4)){
        const corner=bearing(top,gate);
        if(Math.abs(wrap(corner-q.exitAngle))>1.9&&dist(top,gate)>6){
          const side=Math.sign(wrap(corner-q.exitAngle))||1;
          controls.push(point(gate,q.exitAngle+side*Math.PI/2,3.5));
        }
        controls.push(gate);
      }
    }
    controls.push(q.end);

    // Bevel sharp flat corners so the camera sweeps smoothly through turns.
    for(let j=controls.length-2;j>=2;j--){
      const a0=controls[j-1],b0=controls[j],c0=controls[j+1];
      const turn=wrap(bearing(b0,c0)-bearing(a0,b0));
      if(Math.abs(turn)<.95||Math.abs(a0.z-b0.z)>.1||Math.abs(c0.z-b0.z)>.1)continue;
      const r=Math.min(2.6,dist(a0,b0)*.4,dist(b0,c0)*.4);
      if(r>.3)controls.splice(j,1,point(b0,bearing(b0,a0),r),point(b0,bearing(b0,c0),r));
    }

    q.edges=[];q.length=0;
    for(let i=1;i<controls.length;i++){
      const e=edge(xy(controls[i-1]),xy(controls[i]));
      if(e.len<.05)continue;
      e.atS=q.length;
      e.dz=e.b[2]-e.a[2];
      e.stairs=!atGrade&&Math.abs(e.dz)>.18;
      e.escalator=e.stairs&&useEscalator;
      e.wide=i===1&&(q.portal?.attached&&!atGrade||q.width);
      q.edges.push(e);
      q.length+=e.len;
    }
  }
  return {hub,slots,ends,name,metro,underpass,atGrade};
}

function vestibule(room,plan){
  const {hub,slots,underpass}=plan,{len,wid,z,height:H}=hub,g=room.g;
  const hw=wid/2,hl=len/2;
  const fCol=underpass?0xaba89e:0xc4bfb4;
  const wCol=underpass?0xbfc1bc:0xd7d1c3;
  const cCol=underpass?0x687075:0x72797e;
  const stripeCol=underpass?0x275882:0x235268;
  const pt=(u,v,h=0)=>{const p=worldPoint(hub,u,v);return [p.x,p.y,z+h];};

  // Floor & ceiling
  g.quad(pt(-hl,-hw,0),pt(hl,-hw,0),pt(hl,hw,0),pt(-hl,hw,0),fCol,K.concrete);
  g.quad(pt(-hl,hw,H),pt(hl,hw,H),pt(hl,-hw,H),pt(-hl,-hw,H),cCol,K.concrete);

  // Recessed ceiling light strips
  const base=edge(pt(-hl,0,0),pt(hl,0,0));
  for(const u of (underpass?[-1.5,1.5]:[-3.6,0,3.6])){
    for(let v=-hw+2;v<=hw-2;v+=4.2){
      g.wallBox(base,u+hl,v,z+H-.08,.28,Math.min(2.6,wid-2),.08,0xfff6dc,K.light);
    }
  }

  // Side walls (v = -hw and v = +hw)
  for(const s of [-1,1]){
    g.wallBox(base,hl,s*hw,z+H/2,len,.24,H,wCol,K.concrete);
    g.wallBox(base,hl,s*(hw-.12),z+(underpass?1.1:1.35),len,.06,.32,stripeCol,K.concrete);
  }

  // End walls (u = -hl for sideA, u = +hl for sideB) with OPEN doorways for every branch.
  const halfDoor=1.5;
  for(const side of [-1,1]){
    const uWall=side*hl;
    const sideSlots=slots.filter(s=>s.side===side).sort((a,b)=>a.slotV-b.slotV);
    const eWall=edge(pt(uWall,-hw,0),pt(uWall,hw,0));
    let cursor=-hw;
    for(const sl of sideSlots){
      const a=sl.slotV-halfDoor,b=sl.slotV+halfDoor;
      if(a>cursor+.05){
        g.wallBox(eWall,(cursor+a)/2+hw,0,z+H/2,a-cursor,.24,H,wCol,K.concrete);
        g.wallBox(eWall,(cursor+a)/2+hw,-side*.13,z+(underpass?1.1:1.35),a-cursor,.06,.32,stripeCol,K.concrete);
      }
      // Header lintel above doorway
      const doorH=underpass?2.55:2.95;
      g.wallBox(eWall,sl.slotV+hw,0,z+(doorH+H)/2,halfDoor*2,.24,H-doorH,wCol,K.concrete);
      // Tactile yellow guide strip leading to the doorway
      const stripLen=hl-(underpass?0.4:1.6);
      g.wallBox(base,hl+side*(hl-stripLen/2),sl.slotV,z+.015,stripLen,.28,.024,0xf4bc42,K.paint);
      // Illuminated overhead sign facing INSIDE the vestibule
      const q=sl.q;
      const bg=q.portal?(underpass?'#1a5699':'#166447'):/^#[\da-f]{6}$/i.test(q.colour)?q.colour:'#16527c';
      const icon=q.portal?'↑':'↓';
      g.wallBox(eWall,sl.slotV+hw,-side*.22,z+doorH+.38,3.04,.16,.72,0x222a30,K.metal);
      const signPos=worldPoint(hub,uWall-side*.32,sl.slotV);
      room.sign(g,signPos,hub.angle+Math.PI/2+(side>0?Math.PI:0),z+doorH+.38,2.94,.64,q.name,bg,icon);
      cursor=b;
    }
    if(hw>cursor+.05){
      g.wallBox(eWall,(cursor+hw)/2+hw,0,z+H/2,hw-cursor,.24,H,wCol,K.concrete);
      g.wallBox(eWall,(cursor+hw)/2+hw,-side*.13,z+(underpass?1.1:1.35),hw-cursor,.06,.32,stripeCol,K.concrete);
    }
  }

  // Realistic turnstile row across u = 0 for metro & MCC vestibules (not underpasses).
  if(!underpass){
    const step=1.85;
    for(let v=-hw+1.4;v<=hw-1.4;v+=step){
      g.wallBox(base,hl,v,z+.48,.92,.22,.96,0x5a656e,K.metal);
      g.wallBox(base,hl,v,z+.99,.92,.22,.07,0x4cf2a8,K.light);
    }
  }
}

function passage(room,q,plan){
  const g=new Batch(),edges=q.edges;
  let belt;
  for(const [i,e] of edges.entries()){
    if(i===edges.length-1)q.throat=g.i;
    const {len:l,stairs,dz}=e,z=e.a[2],rise=u=>z+dz*u/l;
    const width=e.wide?q.width||2.36:1.48,H=e.wide?3.84:plan.underpass?2.95:3.26;
    // Mitred side walls and a continuous floor at turns.
    const joint=(u,v,h)=>{
      const adj=u===0?edges[i-1]:edges[i+1];
      const turn=adj?wrap(adj.angle-e.angle):0;
      const reach=adj?Math.min(l,adj.len)*.42:0;
      const shift=adj?clamp(v*Math.tan(turn/2),-reach,reach):0;
      return e.at(u+shift,v,rise(u)+h);
    };
    const slab=(v0,h0,v1,h1,c,k=K.concrete)=>{
      g.quad(joint(0,v0,h0),joint(l,v0,h0),joint(l,v1,h1),joint(0,v1,h1),c,k);
    };
    slab(-width,stairs?-.18:0,width,stairs?-.18:0,plan.underpass?0x9e9c93:0xa7a39a);
    slab(-width,H,width,H,0x707a80);
    if(plan.underpass&&!stairs&&l>1){
      for(let u=.65;u<l;u+=.8)g.wallBox(e,u,0,rise(u)+.004,.012,2*width,.006,0x6a6e71,K.concrete);
    }
    for(const d of [-1,1]){
      const v=d*width;
      slab(v,-.2,v,H,plan.underpass?0xbec0ba:0xc7c5bd);
      slab(v-d*.018,0,v-d*.018,stairs?.96:.61,stairs?0x626e76:plan.underpass?0x275882:0x345769,K.metal);
      slab(v-d*.026,1.13,v-d*.026,1.19,0xba8d49,K.metal);
    }
    if(e.wide&&q.width){
      let last=-width;
      const wall=(a,b)=>{if(b>a)g.wallBox(e,0,(a+b)/2,z+1.89,.12,b-a,3.8,0xcac8bf);};
      const offsets=q.ports.map((p,j)=>({v:localPoint(q,p).v,j})).sort((a,b)=>a.v-b.v);
      for(const {v,j} of offsets){
        wall(last,v-1.08);last=v+1.08;
        g.wallBox(e,0,v,z+3.18,.12,2.16,1.3,0x80939a);
        room.sign(g,worldPoint(q,.09,v),q.angle+Math.PI/2,z+2.88,2.12,.51,q.labels[j],plan.underpass?'#1a5699':'#187253','↑');
      }
      wall(last,width);
    }
    if(i>0&&edges[i-1].wide){
      const w=q.width||2.36;
      for(const d of [-1,1])g.wallBox(e,.02,d*(w+1.48)/2,z+1.92,.1,w-1.48,3.86,0xb5b3ab);
      g.wallBox(e,.02,0,z+3.55,.1,3,.6,0xb5b3ab);
    }
    if(stairs){
      if(e.escalator)belt=escalator(g,e,true);
      else buildStairs(g,e,!plan.underpass);
    }else if(!e.wide)slab(-.11,.009,.11,.009,0xe3b255);
    const n=Math.ceil(l/3.6);
    for(let j=0;j<n;j++){
      const u=(j+.5)*l/n;
      g.wallBox(e,u,0,rise(u)+H-.14,.22,1.65,.08,0xfff5de,K.light);
      if(j%3===0)for(const d of [-1,1])g.wallBox(e,u,d*(width-.05),rise(u)+H/2,.12,.19,H,0x718189,K.metal);
    }
    if(l>10&&!stairs){
      const p=point({x:e.a[0],y:e.a[1]},e.angle,l*.5);
      room.sign(g,p,e.angle-Math.PI/2,rise(l*.5)+H-.58,2.1,.46,plan.underpass?'Переход':'Вестибюль','#174653','↑');
      room.sign(g,point(p,e.angle,.03),e.angle+Math.PI/2,rise(l*.5)+H-.58,2.1,.46,q.name,plan.underpass?'#1a5699':'#184f61','↑');
    }
  }
  q.mesh=room.add(g);
  if(belt){
    for(const f of belt.flights){f.mesh=room.add(f.t);delete f.t;}
    q.belt=belt;
  }
}

export function startStation(a,plan,door){
  if(!plan||!door||plan.underpass&&plan.ends.length<2)return false;
  const room=new Indoor(a.game.view),{hub,ends,slots,name}=plan;
  vestibule(room,plan);
  for(const q of ends)passage(room,q,plan);
  room.build();
  if(plan.underpass)a.game.view.uniforms.inPassage.value=1;
  const centreMesh=room.parts.at(-1);
  let branch=door,dir=1;
  const prev=localPoint(door,a.p);
  let s=clamp(prev.u,-0.6,.6),v=clamp(prev.v,-(door.width||1.08),door.width||1.08);
  const surface=()=>{
    if(plan.metro||plan.underpass)a.game.view.uniforms.roomSize.value.set(0,0,0,0);
    else room.cut(hub,0,0,hub.z-.25,hub.len+18,hub.wid+14,hub.height+2.5);
  };
  function show(){
    centreMesh.visible=!branch||branch.length-s<22;
    if(a.metro?.mesh)a.metro.mesh.visible=!!branch?.hall&&s<branch.edges[0].len+1.5;
    for(const q of ends){
      const full=plan.underpass||branch===q||!branch&&dist(q.end,a.p)<4.5;
      q.mesh.visible=full||!branch||branch.length-s<14;
      const start=full?0:q.throat;
      q.mesh.geometry.setDrawRange(start,q.mesh.geometry.index.count-start);
      if(q.belt)for(const f of q.belt.flights)f.mesh.visible=full;
    }
  }
  if(a.metro?.mouths)a.metro.mouths.visible=false;
  if(plan.metro)a.interchange=plan;
  a.hall=null;a.stops=[];a.portal=null;
  const flow=stationFlow(plan);
  a.game.life.stationWalkers=(life,time,p)=>flow(life,time,p,branch);
  a.interior={plan,get branch(){return branch;},get s(){return s;},
    dispose(){
      a.game.life.stationWalkers=null;
      if(plan.underpass)a.game.view.uniforms.inPassage.value=0;
      if(a.metro?.mouths)a.metro.mouths.visible=a.metro.mesh.visible=true;
      for(const q of ends)q.mesh=q.belt=null;
      room.dispose();
    },
    walk(dt){
      if(!branch){
        const pos={x:a.p.x+a.dx,y:a.p.y+a.dy};
        const uv=localPoint(hub,pos);
        const hl=hub.len/2,hw=hub.wid/2;
        let entered,enteredGap=Infinity;
        for(const sl of slots){
          if(Math.abs(uv.v-sl.slotV)>1.4)continue;
          const past=sl.side<0?-hl-uv.u:uv.u-hl;
          if(past>-.35&&past<enteredGap){entered=sl;enteredGap=past;}
        }
        if(entered&&((entered.side<0&&uv.u<-hl+.12)||(entered.side>0&&uv.u>hl-.12))){
          branch=entered.q;dir=-1;
          const e=branch.edges.at(-1);
          s=Math.max(.2,branch.length-.15);
          v=clamp(localPoint({...branch.end,angle:e.angle},pos).v,-1.08,1.08);
          a.pose(pos.x,pos.y,hub.z);
          show();return;
        }
        const nearDoor=entered&&Math.abs(uv.u)>hl-.35;
        const uMin=entered&&entered.side<0?-hl-.2:-hl+.35;
        const uMax=entered&&entered.side>0?hl+.2:hl-.35;
        const cu=clamp(uv.u,uMin,uMax);
        const cv=nearDoor?clamp(uv.v,entered.slotV-1.2,entered.slotV+1.2):clamp(uv.v,-hw+.35,hw-.35);
        const clamped=worldPoint(hub,cu,cv);
        a.pose(clamped.x,clamped.y,hub.z);
        let hint=name;
        if(entered&&enteredGap>-3.0)hint+='  ·  → '+entered.q.name;
        else hint+='  ·  '+ends.slice(0,4).map(q=>q.name).join('  ·  ');
        a.show(hint+'  ·  E · Меню');
        show();return;
      }
      const q=branch;
      const current=()=>q.edges.find(e=>e.atS+e.len>s)||q.edges.at(-1);
      const prevEdge=current(),d=a.motion(prevEdge.angle);
      if(Math.abs(d.u)>.001)dir=Math.sign(d.u);
      const lobby=q.edges[0];
      const dv=q.width&&s<lobby.len?q.width-.28:1.09;
      v=clamp(v+d.v,-dv,dv);

      // Gentle escalator guidance: carry player along their intended direction `dir`,
      // without ever trapping them on the opposite belt.
      let beltPush=0;
      if(prevEdge.escalator){
        const laneTarget=dir*.62;
        v+=clamp(laneTarget-v,-dt*1.8,dt*1.8);
        beltPush=dir*dt*1.05;
      }else if(q.belt&&Math.abs(d.u)>.001&&Math.abs(d.v)<.01){
        const flight=q.belt.e;
        const gap=dir>0?flight.atS-s:s-flight.atS-flight.len;
        if(gap>0&&gap<1.8)v+=clamp(dir*.62-v,-dt*1.8,dt*1.8);
      }

      let nextS=s+d.u+beltPush;
      if(q.width){
        if(s<lobby.len&&nextS>lobby.len-.26&&Math.abs(v)>1.08)nextS=lobby.len-.26;
        if(nextS<.28&&!q.ports.some(p=>Math.abs(localPoint(q,p).v-v)<.84))nextS=.28;
      }
      s=nextS;
      const e=current(),u=s-e.atS;

      if(s>q.length){
        branch=null;surface();show();
        const pos=worldPoint(hub,q.slotSide*(hub.len/2-.18),clamp(q.slotV-q.slotSide*v,-hub.wid/2+.4,hub.wid/2-.4));
        a.pose(pos.x,pos.y,hub.z);return;
      }
      // Clean street exit threshold right at the portal doorway.
      if(d.u<0&&s<(q.portal?.05:-.05)){
        if(q.hall){
          const pos=worldPoint(q,s,v);
          a.interior.dispose();a.interior=null;a.hall=q.hall;a.below=true;
          a.pose(pos.x,pos.y,q.z);
        }else if(q.portal){
          const pos=worldPoint(q,-.18,v);
          a.reset();a.pose(pos.x,pos.y,a.game.world.floor(pos.x,pos.y));
        }else{
          const pos=worldPoint(q,s,v);
          a.reset();a.pose(pos.x,pos.y,a.game.world.floor(pos.x,pos.y));
        }
        return;
      }
      const z=e.a[2]+e.dz*u/e.len;
      const i=q.edges.indexOf(e);
      const straight=adj=>!adj||Math.cos(e.angle-adj.angle)>.998;
      const side=v*Math.min(1,straight(q.edges[i-1])?1:Math.max(0,u/1.6),
        straight(q.edges[i+1])?1:Math.max(0,(e.len-u)/1.6));
      const [x,y]=e.at(u,side);
      a.pose(x,y,z);
      if(plan.atGrade){
        room.cut({x,y,angle:e.angle},0,0,z-.45,12,6,4.7);
      }else if(plan.underpass){
        if(q.portal&&s<9.5){
          // Remove the static preview, including its rear wall, while the
          // traversable staircase is active. The real ceiling hides the road.
          room.cut(q,3.8,0,Math.min(q.z,hub.z)-.48,7.9,3.08,Math.abs(hub.z-q.z)+3.6);
        }else a.game.view.uniforms.roomSize.value.set(0,0,0,0);
      }else if(q.pl?.gate&&s<15){
        room.cut(q,7.4,0,Math.min(q.z,hub.z)-.4,15.2,3.04,Math.abs(hub.z-q.z)+4);
      }else if(q.portal&&s<lobby.len+12){
        const l=lobby.len+12;
        room.cut(q,l/2-.65,0,Math.min(q.z,hub.z)-.48,l+1.35,q.width?2*q.width+.2:q.portal.attached?4.8:3.1,Math.abs(hub.z-q.z)+5);
      }else if(!plan.metro&&s<q.length-5){
        room.cut({x,y,angle:e.angle},0,0,z-.5,20,5,4.55);
      }else surface();
      if(q.belt){
        const b=q.belt,step=b.e;
        b.progress=(b.progress+dt*1.05)%b.run;
        for(const f of b.flights){
          const d=f.dir*(b.progress-b.run/2);
          f.mesh.position.set(step.ux*d,step.dz*d/step.len,-step.uy*d);
        }
      }
      show();
      const next=q.edges[q.edges.indexOf(e)+dir],remaining=dir===1?e.len-u:u;
      const turn=next?wrap(next.angle-e.angle):0;
      const turnHint=remaining<6&&Math.abs(turn)>.35?(turn>0?'← Налево':'Направо →')+'  ·  ':'';
      const kindHint=e.escalator?'Эскалатор  ·  ':e.stairs?'Лестница  ·  ':'';
      const dest=dir>0?(plan.underpass?'Переход':'Вестибюль'):q.name;
      const remM=Math.ceil(dir>0?q.length-s:Math.max(0,s));
      a.show(turnHint+kindHint+'→ '+dest+' · '+remM+' м  ·  E · Меню');
    }};
  show();return true;
}

const compass8=['В','СВ','С','СЗ','З','ЮЗ','Ю','ЮВ'];
function compassLabel(from,to){
  const a=Math.atan2(to.y-from.y,to.x-from.x);
  return compass8[((Math.round(a/(Math.PI/4))%8)+8)%8];
}

// Stay inside the mapped platform, including narrow or clipped fragments.
// A gate can be inside the wall or right over a track.
export function platformLanding(q,world){
  const pl=q.pl;
  const points=pl?[0,-.12,.12,-.25,.25,-.36,.36].map(t=>worldPoint(pl,t*pl.w,0)):[];
  points.push(worldPoint(q,-1.7,0),q);
  for(const p of points){
    if(!world.ready(p.x,p.y))continue;
    if(pl&&!inside(p.x,p.y,pl.polygon_m))continue;
    const z=world.floor(p.x,p.y,q.z);
    if(!Number.isFinite(z)||world.space.buildingAt(p.x,p.y,z+1,.32))continue;
    const angle=pl?pl.angle+(localPoint(pl,p).u>0?Math.PI:0):q.angle+Math.PI;
    return {x:p.x,y:p.y,z,angle};
  }
  return null;
}

export function stationMenu(passenger,plan,loading=false){
  const g=passenger.game,box=document.getElementById('journey');
  if(!box||!plan)return;
  if(g.modal!=='journey')g.open('journey');
  const menu=node('div',null,'station-options');
  const badge=plan.origin?.badge||plan.ends.find(q=>q.portal?.badge)?.portal.badge;
  const kind=plan.underpass?'Пешеходный переход':plan.metro?'Метро':badge||'Железная дорога';
  const heading=node('div',null,'station-kind');
  heading.append(icon(plan.underpass?'walk':'rail'),node('span',kind));
  const title=node('h2',plan.name||'Станция');
  menu.append(heading,title);
  const plats=plan.ends.filter(q=>!q.portal);
  const exits=plan.ends.filter(q=>q.portal);
  const row=(kind,caption,detail,here,choose)=>{
    const btn=node('button');
    btn.type='button';btn.dataset.destination=kind;
    btn.append(icon(kind),node('span',caption),node('small',here?'Вы здесь':detail));
    btn.disabled=here;
    btn.onclick=()=>{if(g.modal==='journey'&&menu.isConnected)choose();};
    menu.append(btn);
    return btn;
  };
  if(plats.length){
    menu.append(node('h3',plan.metro?'К поездам':'Платформы'));
    for(const q of plats){
      const hall=passenger.hall,p=passenger.p;
      const current=plan.source;
      const here=q.hall?!!hall&&(q.hall.stop===hall.stop||q.hall.partner===hall.stop):
        !!q.pl&&(inside(p.x,p.y,q.pl.polygon_m)&&Math.abs(q.z-p.z)<2||
          !!current&&(current===q.pl||!!current.id&&current.id===q.pl.id));
      const sameName=plats.filter(dest=>dest.name===q.name);
      const name=sameName.length>1?q.name+' · платф. '+(sameName.indexOf(q)+1):q.name;
      const btn=row('rail',name,plan.metro?'На платформу':'К поездам',here,()=>passenger.toPlatform(q,plan));
      if(/^#[a-f0-9]{6}$/i.test(q.colour))btn.style.setProperty('--route-color',q.colour);
    }
  }
  if(loading||!plats.length&&!plan.underpass){
    const status=node('p',loading?'Загружаю станцию…':'Для этой станции на карте пока нет доступной платформы.');
    status.setAttribute('role','status');menu.append(status);
  }
  if(passenger.stops?.length&&(passenger.hall||passenger.surfacePlan)){
    row('clock','Расписание','Рейсы',false,()=>g.openTimetable());
  }
  if(exits.length){
    menu.append(node('h3',plan.underpass?'Выходы':'На улицу'));
    for(const q of exits){
      for(const [i,p] of (q.ports||[q.portal]).entries()){
        const d=Math.round(dist(passenger.p,p));
        const here=!passenger.hall&&!passenger.interior&&passenger.portal&&dist(passenger.portal,p)<.65;
        const label=q.labels?.[i]||q.name;
        const tag=[d>=3&&compassLabel(plan.hub,p),d+' м'].filter(Boolean).join(' · ');
        row('exit',label,tag,!!here,()=>{passenger.outside(p);if(g.modal==='journey')g.close();});
      }
    }
  }else if(!loading&&passenger.hall){
    menu.append(node('p','Входы на карту не нанесены.'));
    row('exit','Ближайшая улица','Выйти',false,()=>passenger.toStreet());
  }
  box.replaceChildren(menu);
  return menu;
}
