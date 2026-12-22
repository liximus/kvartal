import {axes} from './roofs.js';
import {platformGate,cabins,localPoint,worldPoint} from './carriages.js';
import {seedOf,random,inside,clamp,closest} from './geometry.js';

export const fabrics=[0x764132,0x3c4b62,0x385453,0x595c42,0xd99d46,0xbdb7a1,0x563548,0x3b4146,0x839dae,0x863950,0x33578c,0x387a73];
function person(rand){
  const seed=Math.floor(rand()*1e8);
  return {seed,style:seed%8,col:fabrics[Math.floor(rand()*fabrics.length)],size:.92+.115*rand()};
}

export function occupants(m,i){
  const cars=m.occupants??=[];
  if(!cars[i]){
    const rand=random(m.seed+i*59);
    cars[i]=cabins[m.type].seats.map(()=>rand()<.34?person(rand):null);
  }
  return cars[i];
}

const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const stopKey=(type,x,y)=>type+':'+Math.round(x)+':'+Math.round(y);
function waitingArea(life,stop,key){
  const {seg,x,y,type,s}=stop,spec=cabins[type],angle=seg.e.angle;
  const side=life.platformSide({...stop,angle});
  const road=type==='bus',below=seg.road.underground,train=type==='rail'||type==='subway';
  const base=life.elevation(seg,s,x,y),rand=random(seedOf(key));
  const places=[],benches=[],exits=[];
  const frame={x,y,angle},env=seg.t.data.environment;
  const shelter=stop.platform?.shelter?stop.platform:env.street_furniture.find(a=>a.shelter&&!a.hide_shelter&&(a.kind==='bus_stop'||a.kind==='tram_stop')&&
    (a.id===stop.id||distance(a,stop)<8&&localPoint(frame,a).v*side>1));
  if((road||type==='tram')&&shelter){
    const a=shelter.yaw_rad||0;
    const origin=shelter.board_x!=null?{x:shelter.board_x,y:shelter.board_y}:shelter;
    for(const u of [-.54,.48])benches.push({...worldPoint({...origin,angle:a},u,-.28),angle:a-Math.PI/2,
      z:life.world.height(origin.x,origin.y)+.135+(shelter.board_x!=null?.19:0)});
  }
  if(below){
    const h=life.halls.find(h=>h.stop.id===stop.id&&distance(h.stop,stop)<8)||
      life.halls.find(h=>distance(h.stop,stop)<7);
    if(h){
      for(const foot of h.gates||[platformGate(h)]){
        const top=worldPoint(foot,8,0);
        exits.push([{...foot,z:base+1.05},{...top,z:base+4.87}]);
      }
      for(let u=-42;u<=42;u+=20)for(const d of [-.72,.56])
        benches.push({...worldPoint(h,u+d,.83),angle:h.angle+Math.PI/2,z:base+1.05});
    }
  }
  const polygons=[];
  if(!road&&!below)for(const t of life.world.tiles.values())if(t.ready)
    for(const p of t.data.environment.platforms||[]){
      if(p.mode!==type&&!(type==='rail'&&p.mode==='light_rail'))continue;
      polygons.push(p.polygon_m);
      if(!train)continue;
      const b=axes(p.polygon_m);
      if(!b||distance(b,stop)>b.w/2+16)continue;
      const n=Math.max(1,Math.floor(b.w/13));
      for(let j=0;j<n;j+=2)for(const d of [-.5,.51]){
        const q=worldPoint(b,b.w*((j+.5)/n-.5)+2+d,.04);
        if(inside(q.x,q.y,p.polygon_m)&&localPoint(frame,q).v*side>1.9)
          benches.push({...q,angle:b.angle-Math.PI/2,z:life.world.height(q.x,q.y)+.92});
      }
    }
  if(train&&!below)for(const t of life.world.tiles.values())if(t.ready)
    for(const b of t.data.environment.bridges)if(b.station_arm){
      const last=b.profile.at(-1);
      if(polygons.some(r=>inside(last.x_m,last.y_m,r)))
        exits.push(b.profile.slice().reverse().map(p=>({x:p.x_m,y:p.y_m,z:p.deck_z_m})));
    }
  for(let i=0;i<(train?4:1);i++)for(const d of spec.doors){
    const u=d-i*(spec.length+.45)+(rand()<.5?-1:1)*(.78+rand()*.45);
    let offset=road?seg.road.width_m/2-seg.offset+1.35+rand()*.76:spec.width/2+1.12+rand()*.43;
    if(!road&&!below){
      // Don't place passengers on a parallel track if the platform curves.
      for(let v=spec.width/2+.92;v<5;v+=.38){
        const q=worldPoint({x,y,angle},u,side*v);
        if(polygons.some(r=>inside(q.x,q.y,r))){offset=v;break;}
        if(v+.38>=5&&train&&i>0)offset=0;
      }
    }
    if(!offset)continue;
    const q=worldPoint({x,y,angle},u,side*offset);
    const z=below?base+1.05:(seg.road.bridge?base:life.world.height(q.x,q.y))+(road?.12:train?.92:.19);
    const spot={...q,z,angle:angle+side*Math.PI/2,who:person(rand)};
    // Continue on the sidewalk after alighting when it runs alongside
    // the stop. Never snap to a path across the road or on another level.
    if(road&&!seg.road.bridge){
      let best=5;
      for(const path of seg.t.graph){
        if(path.kind!=='walk'||path.road.bridge||Math.abs(Math.cos(path.e.angle-angle))<.8)continue;
        const e=path.e,hit=closest(q.x,q.y,e.at(0,path.offset),e.at(e.len,path.offset));
        if(hit.d>=best)continue;
        const [px,py]=e.at(e.len*hit.t,path.offset);
        if(localPoint({x,y,angle},{x:px,y:py}).v<seg.road.width_m/2-seg.offset+.35)continue;
        spot.path={x:px,y:py,seg:path,s:hit.t*e.len,angle:e.angle};
        best=hit.d;
      }
    }
    spot.exit=true;
    // Keep an unobstructed door apron. Waiting groups are independent
    // of the precise doorway positions and can share a bench.
    spot.who=null;
    places.push(spot);
    const count=train?(rand()<.44?0:1+Math.floor(rand()*3)):1;
    for(let j=0;j<count;j++){
      const index=benches.findIndex(b=>distance(b,q)<(train?3.5:stop.platform?32:4.7));
      const seat=index<0?null:benches.splice(index,1)[0];
      const p=seat||worldPoint(frame,u+(j-1)*.84+rand()*.49,side*(offset+rand()*.85));
      if(!seat&&train&&!below&&!polygons.some(r=>inside(p.x,p.y,r)))continue;
      if(places.some(a=>!a.exit&&distance(a,p)<.64))continue;
      places.push({...spot,...p,who:!seat&&rand()<.52?null:person(rand),exit:false,seated:!!seat,angle:seat?.angle??spot.angle+rand()-.5});
    }
  }
  for(const q of places){
    const legs=[];
    if(q.path){
      const {seg,s}=q.path;
      const approach=Math.min(13,s);
      for(const d of [0,approach]){
        const [x,y]=seg.e.at(s-d,seg.offset);
        legs.push({x,y,z:life.world.height(x,y)});
      }
    }
    else{
      const exit=exits.filter(a=>distance(a[0],q)<135&&localPoint(frame,a[0]).v*side>1.4)
        .sort((a,b)=>distance(a[0],q)-distance(b[0],q))[0];
      const v=localPoint(frame,q).v;
      const to=exit?localPoint(frame,exit[0]).u:localPoint(frame,q).u+(rand()<.5?-1:1)*27;
      const walkway=below?side*3.35:v;
      const at=localPoint(frame,q).u;
      for(let j=1,n=Math.ceil(Math.abs(to-at)/2);j<=n;j++){
        const pos=worldPoint(frame,at+(to-at)*j/n,walkway);
        if(train&&!below&&!polygons.some(r=>inside(pos.x,pos.y,r)))break;
        legs.push({...pos,z:q.z});
      }
      if(exit&&distance(legs.at(-1)||q,exit[0])<6)legs.push(...exit);
    }
    q.legs=legs;
  }
  return {places,walkers:[]};
}

function journey(area,q,who,time,leaving){
  if(!q.legs?.length)return false;
  const path=[q,...(leaving&&q.path?q.legs.slice(0,1):q.legs)];
  if(!leaving)path.reverse();
  let length=0;
  const steps=path.slice(1).map((b,i)=>{
    const a=path[i],start=length;
    length+=Math.hypot(distance(a,b),b.z-a.z);
    return {a,b,start,end:length,angle:Math.atan2(b.y-a.y,b.x-a.x)};
  });
  area.walkers.push({steps,who,time,length,leaving,q});
  if(!leaving)q.busy=true;
  return true;
}

function commuters(area,life,time){
  if(!area.walkers.length)return;
  area.walkers=area.walkers.filter(({steps,who,time:start,length,leaving,q})=>{
    const d=(time-start)*(1.12+who.seed%47/100);
    if(d>=length){
      if(!leaving){q.who=who;q.busy=false;}
      else if(q.path?.seg.t.ready){
        life.movers.push({...who,...q.path,z:q.z,type:'walk',phase:0,speed:1.28,v:1.28});
        life.used.add(who.seed);
      }
      return false;
    }
    const leg=steps.find(a=>d<a.end),{a,b,angle}=leg;
    const t=(d-leg.start)/(leg.end-leg.start);
    life.showWalker({...who,x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,angle,phase:d*5.2},a.z+(b.z-a.z)*t);
    return true;
  });
}

// Stagger walkers at each door. Reserve the destination up front so a
// click or another traveller cannot take it part way through the walk.
export function exchange(m,area,time){
  if(m.open<.8||m.until-time<1.6)return;
  const first=!m.doorTimes||m.exchangeAt!==m.arrival;
  if(!first&&time<m.nextBoard)return;
  m.exchangeAt=m.arrival;m.nextBoard=time+.85;
  const spec=cabins[m.type],r=spec.width/2,side=m.side;
  const train=m.type==='rail'||m.type==='subway';
  const rand=random(m.seed^Math.floor(m.arrival*10));
  const moves=m.transfers??=[];
  if(first)m.doorTimes=[];
  const doors=[];
  for(const [i,car] of m.cars.entries()){
    const seats=occupants(m,i);
    for(const [index,door] of spec.doors.entries()){
      const sill={...worldPoint(car,door,side*r),z:car.z+spec.floor+door*Math.sin(car.pitch||0)};
      const alight=first&&index===(i+Math.floor(m.arrival))%spec.doors.length;
      doors.push({i,car,seats,door,sill,alight,key:doors.length,queue:[]});
    }
  }
  for(const q of area.places){
    if(q.busy||!q.who&&(!first||q.exit===false))continue;
    let best=train?11:6,near;
    for(const d of doors){
      const gap=distance(d.sill,q);
      if(gap>=best||Math.abs(q.z-d.sill.z)>2||localPoint(d.car,q).v*side<r+.08)continue;
      best=gap;near=d;
    }
    if(near)near.queue.push({place:q,gap:best});
  }
  for(const {queue,i,car,seats,door,sill,alight,key} of doors){
    queue.sort((a,b)=>Number(!!a.place.who)-Number(!!b.place.who)||a.gap-b.gap);
    let slot=Math.max(time,m.doorTimes[key]||0),unloaded=false;
    if(slot>m.until-2.2)continue;
    for(const {place} of queue){
      const exit=!place.who;
      if(exit&&(unloaded||place.exit&&!alight))continue;
      const available=spec.seats.filter(a=>!(m.playerSeat?.i===i&&m.playerSeat.id===a.id)&&
        !seats[a.id]?.moving&&!!seats[a.id]===exit);
      const cost=a=>Math.abs(a.u-door)+Math.abs(a.v)*.4;
      const seat=available.sort((a,b)=>cost(a)-cost(b))[0];
      if(!seat)continue;
      if(exit)unloaded=true;
      const who=exit?seats[seat.id]:place.who;
      place.busy=true;place.who=null;
      seats[seat.id]=who;who.moving=true;
      const cabinPoint=(u,v)=>({...worldPoint(car,u,v),z:car.z+spec.floor+u*Math.sin(car.pitch||0)});
      const path=[cabinPoint(seat.u,seat.v),cabinPoint(seat.u+(seat.forward?.37:0),Math.sign(seat.v)*.24),
        cabinPoint(door,0),sill,place];
      if(place.seated)path.splice(-1,0,{...worldPoint(place,.83,0),z:place.z});
      if(!exit)path.reverse();
      let length=0;
      const legs=path.slice(1).map((b,j)=>{
        const a=path[j],start=length;
        length+=distance(a,b);
        return {a,b,start,end:length,angle:Math.atan2(b.y-a.y,b.x-a.x)};
      });
      const start=slot+rand()*.14;
      slot+=exit?1.32:.84;
      m.doorTimes[key]=slot;
      const duration=Math.min(m.until-start-1.25,length/(1.55+rand()*.27));
      moves.push({area,who,seats,id:seat.id,place,exit,legs,length,start,duration});
      if(slot>m.until-3)break;
    }
  }
}

export function animateTransfers(life,m,time){
  if(!m.transfers?.length)return;
  m.transfers=m.transfers.filter(move=>{
    const {who,seats,id,place,exit,legs,length,start,duration}=move;
    const t=clamp((time-start)/duration,0,1);
    if(t===1||!m.open){
      place.busy=false;who.moving=false;
      if(exit){
        seats[id]=null;
        if(move.area.walkers){
          journey(move.area,place,who,time,true);
        }else if(place.path?.seg.t.ready){
          life.movers.push({...who,...place.path,z:place.z,type:'walk',phase:0,speed:1.28,v:1.28});
          life.used.add(who.seed);
        }else place.who=who;
      }
      return false;
    }
    if(time<start&&!exit&&place.seated){
      life.pool.draw('rider/'+who.style,place.x,place.y,place.z,place.angle,who.col,.95);
      return true;
    }
    const d=t*length,{a,b,angle,start:s,end}=legs.find(l=>l.end>=d)||legs.at(-1);
    const f=clamp((d-s)/Math.max(.001,end-s),0,1);
    life.showWalker({...who,x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f,angle,phase:d*5.2},
      a.z+(b.z-a.z)*f);
    return true;
  });
}

// Share queues between route numbers and across graph rebuilds.
export class Crowds {
  groups=new Map();
  prepare(life,p){
    const active=new Map();
    for(const stop of life.waiting||life.services){
      if(distance(p,stop)>115)continue;
      const key=stopKey(stop.type,stop.x,stop.y);
      if(active.has(key))continue;
      const old=this.groups.get(key);
      const area=old?.seg===stop.seg?old:waitingArea(life,stop,key);
      if(old&&old!==area){
        for(const [i,q] of old.places.entries()){
          q.path=area.places[i]?.path;
        }
        area.places=old.places;area.walkers=old.walkers;
      }
      area.seg=stop.seg;
      active.set(key,area);
    }
    this.groups=active;
  }
  visit(life,m,time){
    if(m.open>.8&&m.served){
      const [x,y]=m.served.e.at(m.servedAt,m.served.stopOffset??m.served.offset);
      const area=this.groups.get(stopKey(m.type,x,y));
      if(area)exchange(m,area,time);
    }
    animateTransfers(life,m,time);
  }
  draw(life,time){
    for(const area of this.groups.values()){
      commuters(area,life,time);
      for(const q of area.places){
        if(q.exit||q.busy)continue;
        if(!q.who){
          q.refill??=time+3+Math.abs((q.x*17+q.y*5)%24);
          if(time>=q.refill){
            const who=person(random(seedOf(q.x+'@'+q.refill)));
            if(!journey(area,q,who,time,false))q.who=who;
            q.refill=null;
          }
          continue;
        }
        const a=q.who;
        if(q.seated)life.pool.draw('rider/'+a.style,q.x,q.y,q.z,q.angle,a.col,.95);
        else life.showWalker({...a,x:q.x,y:q.y,angle:q.angle+.29*Math.sin(time*.77+a.seed),phase:0},q.z);
      }
    }
  }
}

// A small, deterministic stream of people walking from an entrance
// through the hall to a platform, or in the opposite direction. Evaluate
// positions on demand so no separate simulation runs in closed stations.
export function stationFlow(plan){
  const paths=[],entries=plan.ends.filter(q=>q.portal),platforms=plan.ends.filter(q=>!q.portal);
  const pairs=[];
  if(plan.underpass&&entries.length>=2){
    for(let i=0;i<entries.length;i++)pairs.push([entries[i],entries[(i+1)%entries.length]]);
  }else if(platforms.length&&entries.length){
    for(let i=0;i<Math.max(entries.length,platforms.length);i++)
      pairs.push([entries[i%entries.length],platforms[i%platforms.length]]);
  }else return ()=>{};
  const rand=random(seedOf(plan.name||'station'));
  for(const [entry,platform] of pairs){
    const join=distance(entry.end,platform.end),total=entry.length+join+platform.length;
    const count=Math.max(2,Math.min(24,Math.ceil(total/24)));
    for(let j=0;j<count;j++){
      const who=person(rand);
      paths.push({who,entry,platform,join,total,speed:1.04+rand()*.45,
        offset:(j+rand()*.74)*total/count,dir:rand()<.5?1:-1});
    }
  }
  return (life,time,p,branch)=>{
    for(const {who,entry,platform,join,total,speed,offset,dir} of paths){
      const t=((offset+time*speed*dir)%total+total)%total;
      const q=t<entry.length?entry:t>entry.length+join?platform:null;
      let x,y,z,angle;
      if(q){
        const s=q===entry?t:total-t;
        if(q!==branch&&(!q.mesh.visible||!plan.underpass&&q.length-s>Math.min(3.6,q.edges.at(-1).len)))continue;
        const e=q.edges.find(e=>e.atS+e.len>s)||q.edges.at(-1),u=s-e.atS;
        const sign=q===entry?dir:-dir;
        const side=sign*(plan.underpass||e.stairs ? .78 : Math.min(.68,u*.46,(e.len-u)*.46));
        [x,y,z]=e.at(u,side,e.a[2]+e.dz*u/e.len);angle=e.angle+(sign<0?Math.PI:0);
      }else{
        const f=(t-entry.length)/join;
        x=entry.end.x+(platform.end.x-entry.end.x)*f;
        y=entry.end.y+(platform.end.y-entry.end.y)*f;
        angle=Math.atan2(platform.end.y-entry.end.y,platform.end.x-entry.end.x)+(dir<0?Math.PI:0);
        if(plan.underpass){
          x+=.78*Math.sin(angle);
          y-=.78*Math.cos(angle);
        }
        z=plan.hub.z;
      }
      const gap=Math.hypot(x-p.x,y-p.y);
      if(Math.abs(z-p.z)<15&&gap<42&&(gap>.67||Math.abs(z-p.z)>2))
        life.showWalker({...who,x,y,angle,phase:time*speed*5.25+who.seed},z);
    }
  };
}
