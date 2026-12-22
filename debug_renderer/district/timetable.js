import {reservedTrack} from './rail.js';
import {inJunction} from './traffic.js';
import {seedOf,random} from './geometry.js';
import {cabins} from './carriages.js';

export const modes={rail:'Электричка',tram:'Трамвай',subway:'Метро',bus:'Автобус'};
export const serviceName=m=>[modes[m.type],m.route?.ref||m.ref,m.route?.to&&'→ '+m.route.to].filter(Boolean).join(' ');
export function services(tiles,waiting=[]){
  const stops=new Map();
  for(const t of tiles)if(t.ready)for(const seg of t.graph){
    const type=seg.kind==='road'?'bus':seg.kind;
    if(!cabins[type])continue;
    for(const [i,s] of (seg.stops||[]).entries()){
      const allowed=seg.stopRoutes[i],id=seg.stopIds[i],name=seg.stopNames[i];
      const [x,y]=seg.e.at(s,seg.stopOffset??seg.offset);
      const surface=type==='bus'||type==='tram';
      const hints=seg.stopRefs?.[i];
      const routes=seg.routes.filter(r=>!allowed?.length||allowed.includes(r.id));
      const platform=seg.stopPlatforms?.[i];
      const lines=[];
      for(const route of routes){
        const number=route.ref||((allowed?.length===1||routes.length===1)&&hints?.length===1?hints[0]:'');
        if(surface&&(!number||!allowed?.length&&hints?.length&&!hints.includes(number)))continue;
        lines.push({route,refs:[number]});
      }
      // A saved platform can outlive the route cache. Use the ordinary
      // street graph without inventing a route number or destination.
      if(surface&&!lines.length&&(name||hints?.length||platform?.shelter||platform?.kind==='bus_stop'))
        lines.push({route:null,refs:hints?.length?hints:['· местный рейс']});
      if(!surface&&!routes.length&&!seg.road.routes?.length)
        lines.push({route:null,refs:hints||['']});
      waiting.push({type,seg,s,x,y,name,id,platform});
      for(const {route,refs} of lines){
        for(const ref of refs){
          const key=[id||[Math.round(x),Math.round(y)],type,route?.id??seg.u,ref].join(':');
          const seed=seedOf(key),period={bus:230,tram:153,rail:205,subway:117}[type]+seed%23;
          if(!stops.has(key))stops.set(key,{type,route,ref,seg,s,x,y,name,id,platform,key,seed,period,phase:seed%period});
        }
      }
    }
  }
  return [...stops.values()];
}
export function departure(stop,now){
  return stop.phase+Math.ceil((now-stop.phase)/stop.period)*stop.period;
}
// A stop can be represented by both a platform and a stop_position, or
// rebound to a different edge after a tile refit. Waiting in traffic must
// never re-arm the same stop. Count travel, not elapsed wall time.
export function alreadyServed(m,seg,i,gap){
  if(m.sinceStop==null)return seg===m.served&&m.servedAt===seg.stops[i];
  const distance=m.sinceStop+gap;
  return distance<12||distance<85&&(
    m.stationId!=null&&m.stationId===seg.stopIds?.[i]||
    m.station&&m.station===seg.stopNames?.[i]);
}
export function upcoming(life,m,max=2500){
  let dist=-m.s,seg=m.seg;
  const seen=new Set();
  while(seg&&dist<max&&!seen.has(seg)){
    seen.add(seg);
    let next;
    for(const [i,s] of (seg.stops||[]).entries()){
      const services=seg.stopRoutes[i],gap=dist+s;
      if(m.wakeStop&&seg.stopIds[i]!==m.wakeStop)continue;
      if(gap<-.2||gap>max||alreadyServed(m,seg,i,gap)||m.route&&services&&!services.includes(m.route.id))continue;
      if(!next||gap<next.gap)next={id:seg.stopIds[i],name:seg.stopNames[i],gap,seg,s};
    }
    if(next)return next;
    dist+=seg.e.len;seg=life.next(seg,m.seed,m.route);
  }
}
// A damaged relation can send a bus round a block indefinitely. Check at
// the platform, while leaving is still possible. An unloaded edge alone
// is not evidence of a loop, and real circular lines have other stops.
export function emptyLoop(life,m){
  const seen=new Set();
  let d=-m.s,seg=m.seg;
  for(let i=0;seg&&i<512&&d<4000;i++){
    if(seen.has(seg))return true;
    seen.add(seg);
    for(const [j,s] of (seg.stops||[]).entries()){
      if(d+s<12||m.stationId!=null&&m.stationId===seg.stopIds?.[j])continue;
      const routes=seg.stopRoutes?.[j];
      if(!routes||routes.includes(m.route.id))return false;
    }
    d+=seg.e.len;seg=life.next(seg,m.seed,m.route);
  }
  return false;
}
// An interval is a simulation clock slot, independent of the player's arrival.
// Start upstream and follow the actual service through bends and tile cuts.
export function dispatch(life,time,x,y){
  const live=life.dispatched??=new Map();
  for(const [key,end] of live)if(end<time)live.delete(key);
  for(const stop of life.services){
    const {type,route,seg,s,seed,key}=stop;
    if(Math.hypot(x-stop.x,y-stop.y)>335||live.has(key)||life.remoteSlots?.has(key))continue;
    const due=life.call?.has(key)?Math.ceil(time+7):departure(stop,time-3),eta=due-time;
    if(eta>28)continue;
    if(!life.call?.has(key)&&life.movers.some(m=>m.type===type&&
        Math.hypot(m.x-stop.x,m.y-stop.y)<(type==='bus'?220:380)&&
        (type==='bus'?(m.route?.id===route?.id||Math.abs((m.due??0)-due)<38):
          Math.abs(m.due-due)<50&&Math.cos(m.angle-seg.e.angle)>.65)))continue;
    if(life.movers.some(m=>m.riding&&m.type===type&&(m.route?.id===route?.id||Math.hypot(m.x-stop.x,m.y-stop.y)<420)))continue;
    const rand=random(seed^due),pace=.9+.18*rand();
    const speed=(type==='bus'?Math.min(19,seg.cruise):type==='tram'?15.5:21)*pace;
    // Include a constant deceleration to the platform.
    const run=Math.max(0,eta-speed/5.5)*speed;
    const vehicleSeed=seedOf(key+'@'+due);
    let loc=life.runIn(seg,s,route,vehicleSeed,Math.max(32,run));
    if(!life.call?.has(key)&&(loc.meters+5<run||loc.meters<.5&&eta>1))continue;
    let px,py,visibleApproach;
    // Prefer a farther hidden approach over spawning in the player's view.
    for(let i=0;i<5;i++){
      [px,py]=loc.seg.e.at(loc.s,life.offset(loc.seg,type,seed));
      if(type!=='bus'||!inJunction(loc.seg,loc.s)){
        if(!life.visible(px,py,life.elevation(loc.seg,loc.s,px,py),type))break;
        if((type==='bus'||type==='tram')&&(life.call?.has(key)||eta<=0))
          visibleApproach??={loc,px,py};
      }
      const upstream=life.runIn(seg,s,route,vehicleSeed,loc.meters+70);
      if(upstream.meters<=loc.meters+1||i===4){
        // A short, straight approach may never leave the camera frustum.
        // Allow a due or explicitly called vehicle outside junctions.
        if(visibleApproach)({loc,px,py}=visibleApproach);
        else loc=null;
        break;
      }
      loc=upstream;
    }
    if(!loc)continue;
    if(life.movers.some(m=>m.type===type&&(route?m.route?.id===route.id:Math.cos(m.angle-seg.e.angle)>.4)&&
        (Math.hypot(m.x-stop.x,m.y-stop.y)<(type==='bus'?115:245)||Math.hypot(m.x-px,m.y-py)<145))){
      live.set(key,due+4);life.call?.delete(key);continue;
    }
    if(life.movers.some(m=>m.type!=='walk'&&Math.hypot(m.x-px,m.y-py)<11&&
      !!m.seg.road.underground===!!loc.seg.road.underground))continue;
    const m={...loc,seed:vehicleSeed,type,route,ref:stop.ref,source:route?[seg.t.cx,seg.t.cy]:null,pace,speed,
      v:Math.min(speed,Math.sqrt(loc.meters*5)),angle:loc.seg.e.angle,x:px,y:py,phase:rand()*8,col:0xffffff,
      due,slot:key,netId:key+'@'+due};
    if(type!=='bus'&&reservedTrack(life,m))continue;
    life.movers.push(m);life.used.add(m.seed);live.set(key,due+4);life.call?.delete(key);
  }
}
export function nearbyServices(life,p,below,onPlatform=false){
  let best=Infinity,first;
  const candidates=[];
  for(const stop of life.services||[]){
    if(!!stop.seg.road.underground!==!!below)continue;
    const a=stop.platform;
    const d=Math.min(Math.hypot(stop.x-p.x,stop.y-p.y),
      a?Math.hypot((a.board_x??a.x)-p.x,(a.board_y??a.y)-p.y):Infinity);
    if(d>(stop.type==='bus'?16:stop.type==='tram'?24:onPlatform?165:68))continue;
    if(Math.abs(life.elevation(stop.seg,stop.s,stop.x,stop.y)-p.z)>3)continue;
    const cost=d-(onPlatform&&stop.type==='rail'?125:0);if(cost<best){best=cost;first=stop;}
    candidates.push(stop);
  }
  return candidates.filter(s=>s===first||s.type===first.type&&s.name===first.name&&
    (s.type!=='bus'||s.platform&&s.platform===first.platform||Math.hypot(s.x-first.x,s.y-first.y)<6));
}
export function board(passenger){
  const {game:g,stops}=passenger;
  if(!stops?.length)return;
  g.open('journey');g.board=stops;
  const box=document.getElementById('journey'),title=document.createElement('h2'),note=document.createElement('p');
  title.textContent=stops[0].name||'Остановка';
  note.textContent=['rail','subway'].includes(stops[0].type)?
    'Время идёт. Выберите рейс, чтобы вызвать поезд. Когда двери откроются, здесь можно будет сесть в вагон.':
    'Игровое расписание · Время идёт. Выберите рейс, чтобы вызвать его раньше.';
  box.replaceChildren(title,note);
  for(const stop of stops){
    const btn=document.createElement('button'),text=document.createElement('span'),tag=document.createElement('small');
    const row={btn,tag,train:null};
    text.textContent=serviceName(stop);
    btn.append(text,tag);box.append(btn);
    btn.onclick=()=>{
      if(row.train)return passenger.useDoor(row.train);
      const life=g.life;
      (life.call??=new Set()).add(stop.key);
      life.dispatched?.delete(stop.key);life.nextDispatch=0;g.close();g.notify('Запрошена подача · '+serviceName(stop));
    };
    stop.row=row;
  }
  refreshBoard(g);
}
export function refreshBoard(g){
  for(const stop of g.board){
    let eta=Infinity,train=null;
    for(const m of g.life.movers){
      if(m.type!==stop.type||m.route?.id!==stop.route?.id||!m.route&&m.ref!==stop.ref)continue;
      if(m.until>g.sim&&(m.served===stop.seg&&m.servedAt===stop.s||
        stop.id!=null&&m.stationId===stop.id&&Math.hypot(m.x-stop.x,m.y-stop.y)<12)){
        eta=0;
        if(g.passenger?.platformDoor(m)){train=m;break;}
        continue;
      }
      const q=upcoming(g.life,m,800);
      if(q?.seg===stop.seg&&q.s===stop.s)eta=Math.min(eta,Math.ceil(q.gap/Math.max(3,m.v)));
    }
    const seconds=Number.isFinite(eta)?eta:Math.ceil(departure(stop,g.sim)-g.sim);
    const {btn,tag}=stop.row;
    stop.row.train=train;
    btn.classList.toggle('open-door',!!train);
    tag.textContent=train?'Сесть в вагон':eta===0?'У платформы':g.life.call?.has(stop.key)?'Вызван':(Number.isFinite(eta)?'≈ ':'')+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    btn.disabled=!train&&(Number.isFinite(eta)||!!g.life.call?.has(stop.key));
  }
}
