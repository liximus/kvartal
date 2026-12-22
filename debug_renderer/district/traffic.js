import {clamp} from './geometry.js';
import {cabins} from './carriages.js';

export function runIn(life,seg,s,route,seed,goal,tail=0){
  const seen=new Set(),path=[];
  let available=0;
  while(seg&&!seen.has(seg)&&path.length<512){
    seen.add(seg);path.push({seg,s,offset:available});available+=s;
    if(available>=goal+tail)break;
    seg=(life.incoming.get(seg.u)||[]).filter(a=>!seen.has(a)&&life.next(a,seed,route)===seg)
      .sort((a,b)=>Math.cos(b.e.angle-seg.e.angle)-Math.cos(a.e.angle-seg.e.angle))[0];
    s=seg?.e.len;
  }
  const meters=Math.min(goal,Math.max(0,available-tail));
  const point=path.find(a=>a.offset+a.s>=meters)||path.at(-1);
  return {seg:point.seg,s:Math.max(0,point.s-(meters-point.offset)),meters};
}
export function lanes(seg){
  const r=seg.road,usable=r.width_m-Math.abs(r.edgeInset||r.parking_strip_m||0);
  const n=Math.max(1,Math.min(r.lanes||Math.round(usable/3.35),Math.floor(usable/2.65)));
  const count=r.bus_contraflow?(seg.sign===r.oneway?Math.max(1,n-1):1):
    r.oneway?n:Math.max(1,Math.floor(n/2));
  return {count,width:usable/n,usable};
}
// Follow the intended route across OSM way boundaries. Opposing lanes,
// ramps and stacked decks must not consume this direction's capacity.
export function trafficLoad(life,bySegment,seg,s,seed,scale){
  let load=0,stopped=0;
  // Include cars already approaching from behind. Otherwise a hidden
  // stretch can be refilled ahead of the same convoy over and over.
  function sample(edge,offset,sign){
    const cars=bySegment.get(edge);
    if(!cars)return;
    const n=lanes(edge).count;
    for(const m of cars){
      const d=offset+sign*m.s;
      if(d<0||d>320)continue;
      load+=(1-d/400)/n;
      if(sign>0&&d<180&&m.v<3)stopped+=1/n;
    }
  }
  let offset=-s,part=seg;
  for(let i=0;part&&i<64&&offset<320;i++){
    sample(part,offset,1);
    offset+=part.e.len;
    if(offset>=320)break;
    part=life.next(part,seed);
    if(part===seg)break;
  }
  if(offset<47||stopped>=2)return Infinity;
  offset=s;part=seg;
  for(let i=0;i<48;i++){
    sample(part,offset,-1);
    if(offset>=320)break;
    let prev=null,best=.75;
    for(const a of life.incoming.get(part.u)||[]){
      const dot=a.e.ux*part.e.ux+a.e.uy*part.e.uy;
      if(dot>best&&!a.road.transitOnly){prev=a;best=dot;}
    }
    if(!prev||prev===seg)break;
    part=prev;offset+=part.e.len;
  }
  if(load>10*scale)return Infinity;
  return (load+2*stopped)/scale;
}

// Test against newly accepted cars as well as those already in motion.
export function roomForCar(c,vehicles,scale){
  const e=c.seg.e;
  for(const m of vehicles){
    const dx=m.x-c.x,dy=m.y-c.y;
    if(Math.abs(dx)>100||Math.abs(dy)>100||Math.abs(m.z-c.z)>3)continue;
    const a=m.seg.e,dot=a.ux*e.ux+a.uy*e.uy;
    if(Math.abs(dot)>.96){
      const side=Math.abs(dx*e.uy-dy*e.ux);
      if(side>2.65)continue;
      if(dot>0){
        const along=dx*e.ux+dy*e.uy;
        const closing=along>0?c.speed-m.v:m.v-c.speed;
        const gap=Math.max(19,8+1.02*(along>0?c.speed:m.v))/Math.sqrt(scale);
        if(Math.abs(along)<gap+Math.max(0,closing)*1.6+(m.type==='bus'?5:0))return false;
        continue;
      }
    }
    if(dx*dx+dy*dy<(m.type==='bus'?196:100))return false;
  }
  return true;
}

// A split way or chunk seam has only two arms. Build after linking tiles,
// and carry the no-spawn zone over short edges (e.g. bridge samples).
export function linkJunctions(life){
  for(const ins of life.incoming.values())for(const seg of ins){
    seg.junction=null;
    seg.clearStart=seg.clearEnd=0;
  }
  function mark(seg,d,back){
    const key=back?'clearEnd':'clearStart';
    if(seg[key]>=d)return;
    seg[key]=d;
    if(d<=seg.e.len)return;
    const adjacent=back?life.incoming.get(seg.u):life.network.get(seg.v);
    for(const a of adjacent||[])if(back?a.u!==seg.v:a.v!==seg.u)mark(a,d-seg.e.len,back);
  }
  for(const [id,ins] of life.incoming){
    if(ins[0].kind!=='road')continue;
    const outs=life.network.get(id)||[];
    const arms=new Set([...ins.map(a=>a.u),...outs.map(a=>a.v)]);
    if(arms.size<3||!outs.length)continue;
    const radius=1.6+Math.max(...ins.concat(outs).map(a=>a.road.width_m/2));
    const box={id,radius};
    for(const seg of ins){
      seg.junction=box;
      mark(seg,radius+5.5,true);
    }
    for(const seg of outs)mark(seg,radius+5.5,false);
  }
}

export const inJunction=(seg,s)=>s<seg.clearStart||seg.e.len-s<seg.clearEnd;
const halfLength=m=>m.type==='bus'?5.2:m.type==='scooter'?.94:2.32;
const laneSeed=m=>m.type==='bus'?0:m.lane==null?m.seed:m.lane*512;
function laneIndex(m,seg){
  const n=lanes(seg).count;
  return m.type==='bus'?0:m.lane==null?(m.seed>>>9)%n:Math.min(m.lane,n-1);
}

// Look down the chosen exit, including short bridge samples. A queue
// downstream must have room for the whole vehicle beyond the conflict area.
function exitFull(life,m,out,radius){
  const limit=radius+2*halfLength(m)+1.8;
  let d=0;
  for(let i=0;out&&i<24&&d<limit+6;i++){
    for(const b of nearby(life,m,limit+radius+26)){
      if(b===m||b.seg!==out||b.v>2.5||d+b.s-halfLength(b)>limit)continue;
      if(laneIndex(b,out)===laneIndex(m,out))return true;
    }
    d+=out.e.len;
    if(d<limit+6)out=life.next(out,m.seed,m.route);
  }
  return false;
}

// Use the same rounded, offset trajectories as the renderer. Independent
// through lanes and non-intersecting turns needn't wait for each other.
function movement(seg,out,m,point){
  const path=[],seed=laneSeed(m),{radius}=seg.junction;
  const start=-Math.max(1,Math.ceil(radius)-2);
  for(let d=start;d<=Math.ceil(radius);d++){
    path.push(d<0?point(seg,seg.e.len+d,null,out,seed):point(out,d,seg,null,seed));
  }
  const turning=Math.cos(seg.e.angle-out.e.angle)<.9;
  return {path,from:seg.u,to:out.v,width:m.type==='bus'?(turning?1.85:1.30):(turning?1.15:.98)};
}

function conflict(a,b){
  const min=(a.width+b.width)**2;
  for(const p of a.path)for(const q of b.path){
    if((p[0]-q[0])**2+(p[1]-q[1])**2<min)return true;
  }
  return false;
}

// Reserve only near the line. The first eligible driver keeps priority
// through a light change, and the rear bumper must clear before release.
export function approach(life,m,seg,out,remain,red,time,point){
  const {id,radius}=seg.junction,margin=radius+halfLength(m),gap=remain-margin;
  m.nearJunction=true;
  if(m.cross?.id===id)return Infinity;
  const close=gap<=Math.max(1,m.v*.8);
  const committed=gap<-.5;
  if(m.request?.id!==id||!close)m.request=null;
  if(close&&!m.request)m.request={id,since:time,...movement(seg,out,m,point)};
  let wait=red||m.until>time||m.retryEntry>time;
  if(!wait&&!committed&&gap<Math.max(6,m.v*m.v/8+3)){
    wait=exitFull(life,m,out,radius);
  }
  if(m.request)m.request.ready=wait?-Infinity:time;
  // Vehicles following one path already maintain bumper separation.
  // Admit a short convoy on the current priority before yielding to a
  // conflicting queue. Inherit the first entry time to prevent starvation.
  let wave=time,queued=false;
  if(!wait&&!committed)for(const b of life.movers){
    if(b===m)continue;
    const c=b.cross?.id===id?b.cross:null;
    const other=c||(b.request?.id===id?b.request:null);
    if(!other)continue;
    if(other.from===seg.u&&other.to===out.v){
      if(c&&time-c.wave<2.75)wave=Math.min(wave,c.wave);
      continue;
    }
    if(c){
      if(!m.request||conflict(m.request,c)){wait=true;break;}
    }else if(m.request&&time-other.ready<.2&&
        (other.since<m.request.since||other.since===m.request.since&&b.seed<m.seed)&&
        conflict(m.request,other))queued=true;
  }
  if(queued&&wave===time)wait=true;
  if(committed||!wait&&close){
    m.cross={...m.request,left:remain+margin,margin,stalled:0,wave};
    m.request=null;
    return Infinity;
  }
  return wait?Math.max(0,gap):Infinity;
}

// A driver held outside by a pedestrian or the player must not own the
// crossing indefinitely. Never revoke a reservation once inside the box.
export function progressThroughJunction(m,dt,time){
  const c=m.cross;
  c.left-=m.v*dt;
  if(c.left<=0){m.cross=null;return;}
  c.stalled=m.v<.15?c.stalled+dt:0;
  if(c.stalled>.8&&c.left>=2*c.margin-.5){
    m.cross=null;
    m.retryEntry=time+1.5;
  }else if(c.stalled>2.5){
    m.cross=null;
    m.retryEntry=time+.8;
  }
}

// Signed distances to the projected hull, including a long bus across a bend.
export function follow(life,m,player,base,v,dt,time){
  const bus=m.type==='bus',e=m.seg.e,{count,width}=lanes(m.seg);
  const bike=m.type==='scooter',length=halfLength(m),half=bike?.38:bus?1.26:.96;
  const lane=m.lane??(m.seed>>>9)%count;
  const escaping=m.escapeLeft>0;
  let rear=Infinity,yieldBack=false;
  m.obstructed=false;
  m.crossObstructed=false;
  let front=Infinity,slow=false,clearLeft=lane+1<count,clearRight=lane>0;
  const between=lane+1<count?-width*.5:width*.5;
  let filterClear=true,mergeClear=true,queue=false;
  const axis=m.shift||bike?e.angle:m.angle,c=Math.cos(axis),s=Math.sin(axis);
  const check=(x,y,angle,l,w,speed,person,priority,vehicle=false,filtering=false)=>{
    const dx=x-m.x,dy=y-m.y,along=dx*c+dy*s,side=dx*s-dy*c;
    if(along< -40||along>Math.max(37,m.v*2+12)||Math.abs(side)>12)return;
    const co=Math.cos(angle-axis),si=Math.sin(angle-axis);
    const reach=l*Math.abs(co)+w*Math.abs(si),radius=w*Math.abs(co)+l*Math.abs(si);
    const gap=along-length-reach;
    if(along<0&&Math.abs(side)<radius+half+.28)rear=Math.min(rear,-along-length-reach-Math.max(0,speed*co)*2);
    if(!person&&gap<Math.max(16,m.v*1.25)&&along> -Math.max(10,speed*1.5)){
      if(Math.abs(side+width)<radius+half+.58)clearLeft=false;
      if(Math.abs(side-width)<radius+half+.58)clearRight=false;
    }
    if(bike){
      const offset=side+(m.filter||0);
      if(!person&&co>.8&&speed<7&&along>0&&gap<22&&Math.abs(offset)<half+radius+.2)queue=true;
      if(gap<4&&along> -reach-length-1){
        if(Math.abs(offset-between)<half+radius+.24)filterClear=false;
        if(Math.abs(offset)<half+radius+.1)mergeClear=false;
      }
    }
    const lateral=half+radius+(!bike&&filtering?.03:.14);
    const predicted=side-speed*si*clamp(gap/Math.max(3,m.v),0,1.3);
    const checkPed=person&&gap<14&&Math.abs(side)<3.2;
    if(Math.abs(side)>lateral&&(!checkPed||Math.abs(predicted)>lateral&&predicted*side>0))return;
    if(person&&speed<.1&&Math.abs(side)>half+.25)return;
    if(person&&Math.abs(side)>lateral&&speed<.1)return;
    // A diagonal turn can put both centres ahead of one another. Only
    // the car farther into the crossing clears an existing overlap first.
    if(vehicle&&along>0&&co>-.65&&co<.9999&&(gap<0||gap<1.6&&co<.85&&m.v<.5&&speed<.5&&(m.jam||0)>1.2)){
      const otherAlong=side*si-along*co;
      if(otherAlong>0&&(along<otherAlong-.05||Math.abs(along-otherAlong)<=.05&&!priority))return;
    }
    if(vehicle&&gap<3&&along>0&&co>-.65){
      m.obstructed=true;
      if(co<.72)m.crossObstructed=true;
      if(co<.65&&speed<.5&&priority)yieldBack=true;
    }
    if(vehicle&&escaping)return;
    if(along<=0||!person&&(co<-.65||co<.35&&!priority&&gap>1))return;
    if(gap<front){
      front=gap;
      slow=co>.8&&speed<v-2.1;
    }
    const lead=person?0:Math.max(0,speed*co);
    // Leave roughly a second of headway at cruising speed. At low speed
    // use the ordinary queue controller so a green light clears promptly.
    if(!person&&co>.9&&lead>3){
      const desired=1.6+lead*clamp((lead-3)/9,0,1);
      v=Math.min(v,lead+(gap-desired)*.47);
    }
    // Allow a moving queue to start as a platoon. Keep the much larger
    // stopping distance for a stationary obstacle or a pedestrian.
    const rolling=lead>.1&&co>.82?Math.min(lead*.9,Math.max(0,gap-.4)*2.1):0;
    // Brake to the leader's speed, reserving room for both bumpers.
    v=Math.min(v,Math.sqrt(lead*lead+11*Math.max(0,gap-1.6)),rolling+Math.max(0,(gap-1.15)*1.23));
  };
  if(!m.riding&&!player.riding&&player.mode!=='drone'&&Math.abs(player.z-base)<2.3){
    const car=player.mode==='drive';
    check(player.x,player.y,car?player.yaw+Math.PI/2:m.angle,car?2.36:.35,car?1:.35,
      car?(player.car?.state.speedKmh||0)/3.6:0,!car,true);
  }
  for(const b of nearby(life,m,Math.max(43,m.v*2+16))){
    if(b===m||Math.abs((b.z??base)-base)>2.35)continue;
    const walk=b.type==='walk',small=b.type==='scooter',spec=cabins[b.type];
    check(b.x,b.y,b.angle,walk?.3:small?.94:spec?spec.length/2:2.32,walk?.31:small?.38:spec?spec.width/2:.94,b.v,walk,b.seed<m.seed,b.seg.kind==='road',small&&Math.abs(b.filter||0)>.05);
  }
  if(bike){
    // Filter slowly between queues only where both neighbouring lanes fit.
    // Wait for a rear-wheel gap before merging back into the original lane.
    if(queue&&filterClear&&count>1&&width>=3.25&&!m.nearJunction&&!inJunction(m.seg,m.s))m.filterUntil=time+2.6;
    const target=count<2?0:time<m.filterUntil&&filterClear?between:mergeClear?0:m.filter||0;
    m.filter=(m.filter||0)+clamp(target-(m.filter||0),-dt*1.22,dt*1.22);
    if(m.filter)v=Math.min(v,6.6);
  }
  if(!bike&&!bus&&!escaping){
    if(m.drift){
      const d=m.drift;
      if(m.v>.1)d.t=Math.min(1,d.t+dt/d.seconds);
      m.shift=d.from*(1-d.t*d.t*(3-2*d.t));
      m.latVel=m.v>.1?(d.from/d.seconds)*6*d.t*(1-d.t):0;
      if(d.t===1){m.drift=null;m.shift=0;m.latVel=0;m.blink=0;}
    }else{
      // After a bottleneck, let drivers fan out via normal signalled
      // lane changes. Never teleport a vehicle onto a newly opened lane.
      const spread=time<m.widenUntil&&m.v>5&&lane<(m.seed>>>9)%count;
      const pass=slow&&front<Math.max(22,m.v*2.15);
      if(!m.merge&&!m.nearJunction&&count>1&&(spread||pass)&&time>(m.changeAfter||0)
          &&Math.cos(e.angle-m.angle)>.98){
        const direction=clearLeft?1:pass&&clearRight?-1:0;
        if(direction){
          m.merge={direction,from:lane,start:time+.65,t:0,seconds:3.6+(m.seed%9)*.1};
          m.blink=direction;
        }
      }
      const a=m.merge;
      if(a){
        const free=a.direction>0?clearLeft:clearRight;
        if(a.from+a.direction>=count||a.from>=count||!a.t&&(!free||m.nearJunction)){
          const rem=m.shift||0;
          m.merge=null;m.changeAfter=time+1;
          if(a.t>0&&Math.abs(rem)>.05){
            m.drift={from:rem,t:0,seconds:Math.max(2.6,Math.abs(rem)/.85)};
            m.latVel=0;
          }else{m.blink=m.shift=m.latVel=0;}
        }else if(time>=a.start){
          // Move the reference lane once, cancelling the offset exactly.
          // Ease in and out with zero lateral speed at either end.
          m.lane=a.from+a.direction;
          a.t=Math.min(1,a.t+dt/a.seconds);
          m.shift=a.direction*width*(1-a.t*a.t*(3-2*a.t));
          m.latVel=(a.direction*width/a.seconds)*6*a.t*(1-a.t);
          if(a.t===1){m.merge=null;m.blink=0;m.latVel=0;m.changeAfter=time+6;}
        }else m.latVel=0;
      }else m.latVel=0;
    }
    if(yieldBack&&m.jam>2.5&&!m.merge&&!m.drift&&m.s>3&&rear>2.8&&!(m.retryBack>time)){
      m.reverse=1.85;m.retryBack=time+10;
    }
    if(m.reverse>0){
      const ds=Math.max(0,Math.min(m.reverse,dt*1.12,rear-.85,m.s));
      m.reverse=ds?m.reverse-ds:0;
      m.s-=ds;m.backing=ds>0;
      if(ds){m.safeStep=0;return 0;}
    }else m.backing=false;
  }
  m.safeStep=Math.max(0,front-.25);
  return escaping?Math.min(v,3.2):v;
}

// Rebuild once per physics step. Vehicles move less than a cell in a step.
// Keep the small-scene fallback for isolated simulations and sparse towns.
export function indexTraffic(life){
  const grid=life.grid??=new Map();
  grid.clear();
  if(life.movers.length<36)return;
  for(const b of life.movers){
    const key=Math.floor(b.x/32)*1048576+Math.floor(b.y/32);
    let cell=grid.get(key);
    if(!cell)grid.set(key,cell=[]);
    cell.push(b);
  }
}
export function nearby(life,m,r){
  if(!life.grid?.size)return life.movers;
  const result=life.neighbours??=[];result.length=0;
  const x=Math.floor(m.x/32),y=Math.floor(m.y/32),n=Math.ceil((r+4)/32);
  for(let i=x-n;i<=x+n;i++)for(let j=y-n;j<=y+n;j++){
    const cell=life.grid.get(i*1048576+j);
    if(cell)result.push(...cell);
  }
  return result;
}

export function pavement(life,m,player,dt,speed){
  const e=m.seg.e,width=m.seg.road.width_m||2;
  const limit=Math.max(0,width/2-.42);
  const centre=e.at(m.s);
  const current=m.seg.offset+(m.filter||0);
  let left=limit>.35,right=left,pass=false,headOn=false;
  const check=(b,r)=>{
    if(Math.abs((b.z??0)-(m.z??0))>2)return;
    const x=b.x-centre[0],y=b.y-centre[1],d=x*e.ux+y*e.uy,side=x*e.uy-y*e.ux;
    if(d< -2||d>10||Math.abs(side)>width/2+.5)return;
    if(b.type==='scooter'&&b.seg&&d>-2&&e.ux*b.seg.e.ux+e.uy*b.seg.e.uy<-.72&&limit>=.4){
      // In opposite frames, both riders keeping right means different
      // physical sides. Don't wait for the other rider to move first.
      headOn=pass=true;
      if(d>0&&Math.abs(side-current)<Math.min(.91,2*limit-.01))speed=Math.min(speed,Math.max(0,d-2.15)*1.3);
      return;
    }
    if(Math.abs(side+limit)<r+.5)left=false;
    if(Math.abs(side-limit)<r+.5)right=false;
    if(d<7&&Math.abs(side-m.seg.offset)<r+.56)pass=true;
    if(d>0&&Math.abs(side-current)<r+.46)speed=Math.min(speed,Math.max(0,d-r-1.42)*1.6);
  };
  for(const b of nearby(life,m,12))if(b!==m&&b.seg.kind==='walk')check(b,b.type==='walk'?.34:.53);
  if(!player.riding&&player.mode!=='drone')check(player,.38);
  let target=m.seg.offset;
  if(pass){
    target=headOn&&right?limit:left&&(!right||current<=0)?-limit:right?limit:current;
    speed=Math.min(speed,2.7);
  }
  m.filter=clamp(current+clamp(target-current,-dt,dt),-Math.max(0,limit),Math.max(0,limit))-m.seg.offset;
  return width<2.1?Math.min(speed,1.8):speed;
}

// An escape is only armed by a stationary vehicle conflict. Signals, stops,
// people and the end of the streamed graph remain solid.
export function recover(m,dt,time,red,blocked,crossLock=false){
  if(m.escapeLeft>0)return;
  if(m.until>time||m.v>1||!blocked){
    m.jam=0;return;
  }
  // Pause a genuine obstruction across signal cycles. Otherwise there
  // may never be thirty consecutive seconds of green to unlock a queue.
  if(red)return;
  m.jam=(m.jam||0)+dt;
  const limit=crossLock?12:30;
  if(m.jam>=limit){
    m.escapeLeft=m.type==='bus'?18:13;m.jam=0;
    m.cross=m.request=null;
  }
}
