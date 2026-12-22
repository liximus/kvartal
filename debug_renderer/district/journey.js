import {closest} from './geometry.js';
import {runIn} from './traffic.js';
import {cell} from './world.js';
import {cabins} from './carriages.js';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));

function nearby(life,m){
  const stops=[],seen=new Set();
  for(let seg=m.seg;seg&&!seen.has(seg);seg=life.next(seg,m.seed,m.route)){
    seen.add(seg);
    const ordered=Array.from((seg.stops||[]).entries()).sort((a,b)=>a[1]-b[1]);
    for(const [i,s] of ordered){
      if(seg===m.seg&&s<m.s-.5)continue;
      if(m.route&&seg.stopRoutes[i]&&!seg.stopRoutes[i].includes(m.route.id))continue;
      const [x,y]=seg.e.at(s);
      stops.push({x,y,id:seg.stopIds[i],name:seg.stopNames[i]||'Остановка',angle:seg.e.angle,s});
    }
  }
  return stops;
}

// Find a directed stop on the actual graph. Walk backwards only through
// edges whose forward traversal returns to this platform on this service.
export function approach(life,m,stop,angle,goal=200){
  let best=null,score=Infinity;
  for(const t of life.world.tiles.values())if(t.ready)for(const seg of t.graph){
    if(seg.kind!==m.seg.kind)continue;
    for(const [i,s] of (seg.stops||[]).entries()){
      const [x,y]=seg.e.at(s),d=Math.hypot(x-stop.x,y-stop.y);
      const exact=stop.id&&seg.stopIds[i]===stop.id;
      const member=seg.routes.some(r=>r.id===m.route?.id);
      if(!exact&&(d>6&&(!member||d>42||seg.stopNames[i]!==stop.name)))continue;
      if(m.route&&(!member&&seg.road.routes?.length||seg.stopRoutes[i]&&!seg.stopRoutes[i].includes(m.route.id)))continue;
      const cost=d+(exact?0:12)+(member?0:4)-Math.cos(angle-seg.e.angle);
      if(cost<score){score=cost;best={seg,s};}
    }
  }
  // Some relations list only the platform node. Project that node on the
  // directed member, never on a neighbouring line or an unrelated street.
  if(!best&&m.route)for(const t of life.world.tiles.values())if(t.ready)for(const seg of t.graph){
    if(seg.kind!==m.seg.kind||!seg.routes.some(r=>r.id===m.route.id))continue;
    const q=closest(stop.x,stop.y,seg.e.a,seg.e.b),cost=q.d-3*Math.cos(angle-seg.e.angle);
    if(q.d>(m.type==='bus'?26:40)||cost>=score)continue;
    score=cost;best={seg,s:q.t*seg.e.len,projected:true};
  }
  if(!best)return null;
  const tail=((m.cars?.length||1)-1)*(cabins[m.type].length+.45)+1;
  const loc=runIn(life,best.seg,best.s,m.route,m.seed,goal,tail);
  if(best.projected)loc.projected=best;
  return loc;
}

// Show upcoming stops up to the terminus on linear routes; wrap passed stops
// to the end only on circular/loop routes. Compute headings before rotating
// so the terminus never points back to the origin.
export function orderedStops(stops,m,ahead=[]){
  const line=stops.filter((s,i)=>!i||!s.id||s.id!==stops[i-1].id).map((s,i,all)=>{
    const a=all[i-1]||s,b=all[i+1]||s;
    return {...s,angle:s.angle??Math.atan2(b.y-a.y,b.x-a.x)};
  });
  const closed=line.length>1&&line[0].id&&line[0].id===line.at(-1).id;
  const isLoop=!!(m?.route?.loop||closed);
  if(closed)line.pop();
  if(!line.length)return [];
  const find=id=>id?line.findIndex(s=>s.id===id):-1;
  let next=find(m.wakeStop);
  if(next<0){
    for(const s of ahead){
      if(s.id&&s.id===m.stationId)continue;
      next=find(s.id);
      if(next>=0)break;
    }
  }
  const last=find(m.stationId);
  if(next<0&&last>=0){
    next=isLoop?(last+1)%line.length:(last<line.length-1?last+1:last);
  }
  if(next<0){
    let best=Infinity;
    for(const [i,s] of line.entries()){
      const dx=s.x-m.x,dy=s.y-m.y,d=Math.hypot(dx,dy);
      if(d<best){best=d;next=i+(dx*Math.cos(m.angle)+dy*Math.sin(m.angle)<0?1:0);}
    }
    next=isLoop?next%line.length:Math.min(next,line.length-1);
  }
  return isLoop?line.slice(next).concat(line.slice(0,next)):line.slice(next);
}

async function loadApproach(g,m,stop,angle,signal){
  const {world,life}=g,cx=cell(stop.x,world.size),cy=cell(stop.y,world.size);
  const tiles=[],goal=['rail','subway'].includes(m.type)?360:200;
  for(let i=cx-1;i<=cx+1;i++)for(let j=cy-1;j<=cy+1;j++){
    const dx=Math.max(0,Math.abs(i*world.size-stop.x)-world.size/2);
    const dy=Math.max(0,Math.abs(j*world.size-stop.y)-world.size/2);
    if(Math.hypot(dx,dy)>goal+80)continue;
    const t=world.ensure(i,j);
    t.routeId=m.route?.id;
    if(!t.ready){
      t.size??=512;t.priority=-2000+dx+dy;
      if(t.failed){t.failed=false;t.errors=t.retry=t.tried=0;t.wait=new Promise(resolve=>{t.settle=resolve;});}
    }
    tiles.push(t);
  }
  // Online generation uses the same deadline as ordinary map travel.
  const limit=performance.now()+105000;
  let revision=-1,loc=null;
  while(!signal.aborted){
    if(revision!==world.revision){
      life.link();revision=world.revision;
      loc=approach(life,m,stop,angle,goal);
    }
    if(loc?.meters>=goal-.1||tiles.every(t=>t.ready||t.failed)||performance.now()>=limit)return loc;
    world.pump();await wait(100);
  }
  return null;
}

async function sleep(passenger,stop){
  const {game:g,ride:m,p}=passenger,{world,life}=g;
  if(g.modal!=='journey'||!m)return;
  const el=id=>document.getElementById(id);
  const lids=el('eyelids'),loading=el('loading'),cancel=new AbortController();
  const onKey=e=>{if(e.code==='Escape')cancel.abort();};
  const shutter=async closed=>{
    const animations=Array.from(lids.children,(part,i)=>{
      const open={transform:'translateY('+(i?101:-101)+'%)'},shut={transform:'translateY(0)'};
      return part.animate(closed?[open,shut]:[shut,open],{duration:closed?480:640,easing:'ease-in-out',fill:'forwards'});
    });
    await Promise.all(animations.map(a=>a.finished));
  };
  g.modal='sleep';
  el('panel').hidden=el('shade').hidden=true;
  document.body.classList.remove('dialog');
  document.addEventListener('keydown',onKey);
  g.cancelSleep=()=>cancel.abort();
  let feedback,message='Не найден путь у станции «'+stop.name+'»';
  try{
    lids.hidden=false;
    await shutter(true);
    feedback=setTimeout(()=>{
      el('load-text').textContent='Загружаю станцию «'+stop.name+'»';
      loading.querySelector('.progress').hidden=false;
      el('recovery').hidden=true;el('cancel').hidden=false;
      loading.hidden=false;lids.hidden=true;
    },350);
    world.destination=stop;
    const loc=await loadApproach(g,m,stop,stop.angle,cancel.signal);
    if(cancel.signal.aborted){message='Поездка продолжается';return;}
    if(!loc){
      if(world.info.cache_only)message='В локальных данных нет пути до станции «'+stop.name+'»';
      return;
    }
    if(loc.projected){
      const {seg,s}=loc.projected;
      (seg.stops??=[]).push(s);(seg.stopNames??=[]).push(stop.name);
      (seg.stopIds??=[]).push(stop.id);(seg.stopRoutes??=[]).push([m.route.id]);
    }
    const {seg,s,meters}=loc,[x,y]=seg.e.at(s),heading=seg.e.angle;
    const speed=Math.min(m.speed,Math.sqrt(meters*5));
    Object.assign(m,{seg,s,x,y,angle:heading,v:speed,trail:null,previous:null,station:null,cross:null,request:null,
      sinceStop:null,nextCheck:0,served:null,stationId:null,wakeStop:stop.id,until:0,arrival:0,blockedSince:null,open:0,
      lineEnd:false,endSince:null,emptyLoop:false,checkedArrival:null});
    passenger.spokenStop=passenger.departure=null;
    p.sound?.cancelAnnouncement();
    if(passenger.cam===2)passenger.free=null;
    if(passenger.cam===2)passenger.cam=1;
    p.yaw+=wrap(heading-passenger.heading);passenger.heading=heading;
    p.x=x;p.y=y;
    m.approachTile=world.id(stop.x,stop.y);
    life.movers=life.movers.filter(a=>{
      if(a===m||a.type!==m.type||Math.hypot(a.x-x,a.y-y)>meters+85)return true;
      life.used.delete(a.seed);return false;
    });
    message=meters<1?stop.name:stop.name+' · '+Math.round(meters)+' м до остановки';
  }catch(error){
    console.warn('Не удалось загрузить станцию',error);
    message='Не удалось загрузить станцию «'+stop.name+'»';
  }finally{
    world.destination=null;world.approachTile=m.approachTile;clearTimeout(feedback);
    document.removeEventListener('keydown',onKey);
    try{
      world.plan(p.x,p.y,p.alt);
      world.recheck=true;g.lastHud=-100;
      g.render(0,0);
      loading.hidden=true;lids.hidden=false;
      await shutter(false);
    }finally{
      lids.hidden=true;loading.hidden=true;g.cancelSleep=null;
      for(const animation of lids.getAnimations({subtree:true}))animation.cancel();
      g.close();g.notify(message);
    }
  }
}

export async function itinerary(g,m){
  if(!m.route||!m.source)return [];
  if(m.itinerary?.length)return m.itinerary;
  if(m.loadingLine)return m.loadingLine;
  m.loadingLine=(async()=>{
    try{
      const response=await fetch((g.world.info.prefix||'')+'/api/route/'+m.route.id+'/'+m.source.join('/'),
        {signal:AbortSignal.timeout?.(18000)});
      if(response.ok)m.itinerary=(await response.json()).stops;
    }catch{ /* Local track stops remain usable. */ }
    return m.itinerary||[];
  })();
  try{return await m.loadingLine;}finally{m.loadingLine=null;}
}

export async function routeMenu(passenger,title){
  const {game:g,ride:m}=passenger,box=document.getElementById('journey');
  g.open('journey');
  const label=document.createElement('h2'),note=document.createElement('p'),list=document.createElement('div');
  label.textContent=title;note.textContent='Ищем остановки…';box.replaceChildren(label,note,list);
  if(passenger.platformDoor(m)){
    const exit=document.createElement('button');
    exit.type='button';exit.className='open-door';
    exit.textContent=(m.type==='bus'||m.type==='tram'?'Выйти':'Выйти на платформу')+(m.station?' · '+m.station:'');
    exit.onclick=()=>passenger.useDoor(m);
    box.insertBefore(exit,note);
  }
  const stops=await itinerary(g,m);
  if(!note.isConnected||g.modal!=='journey')return;
  const ahead=nearby(g.life,m);
  const unique=orderedStops(stops.length?stops:ahead,m,ahead);
  note.textContent=unique.length?'Выберите остановку, чтобы поспать до подъезда к ней.':'На загруженном участке нет известных остановок.';
  for(const stop of unique){
    const button=document.createElement('button'),name=document.createElement('span'),tag=document.createElement('small');
    button.type='button';name.textContent=stop.name;
    const current=m.until>g.sim&&!!stop.id&&m.stationId===stop.id;
    const missing=!g.world.has(stop.x,stop.y)&&!g.world.ready(stop.x,stop.y);
    button.disabled=current;
    tag.textContent=current?'Здесь':missing?'Загрузить':Math.round(Math.hypot(stop.x-m.x,stop.y-m.y)/100)/10+' км ↗';
    button.onclick=()=>sleep(passenger,stop);
    button.append(name,tag);list.append(button);
  }
}
