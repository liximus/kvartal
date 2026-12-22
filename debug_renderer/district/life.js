import {linkRails,trackGap} from './rail.js';
import {Displays} from './destination.js';
import {services,dispatch,alreadyServed,emptyLoop,upcoming} from './timetable.js';
import {trafficLoad,roomForCar,indexTraffic,nearby,recover,pavement,lanes,follow,runIn,linkJunctions,approach,inJunction,progressThroughJunction} from './traffic.js';
import * as THREE from '../vendor/three.js';
import {Batch,K,edge,closest,clamp,laneOffset,roadSection,seedOf,random,color,signalOffset,signalPhase,bridgeSurfaces} from './geometry.js';
import {subwayLevels,metroHalls,cabins,carriage,rider,head,doorLeaf,worldPoint,localPoint,opening} from './carriages.js';
import {vehicle,roadKinds} from './street.js';
import {Crowds,occupants,fabrics} from './passengers.js';
import {geometry} from './render.js';
import {Birds} from './birds.js';

const paints=[0x445661,0xa4a4a0,0x325475,0x3c3933,0xe2dfd3,0x813631,0x384c46,0x44525e,0xdec366,0x9ca5a9,0x353639,0xd4d0c3];
const id=(kind,p)=>kind+':'+Math.round(p[0]*10)+'_'+Math.round(p[1]*10);
// Desired cruising speed in km/h before per-driver variation and braking.
const cruise={motorway:112,trunk:96,primary:72,secondary:64,tertiary:56,residential:40,
  living_street:14,service:14,motorway_link:49,trunk_link:46,primary_link:39};
export function roadSpeed(road,sign){
  const tag=road[sign>0?'maxspeed:forward':'maxspeed:backward']||road.maxspeed;
  const match=/^(\d+(?:\.\d+)?)\s*(mph|km\/h|kph)?$/i.exec(String(tag||'').trim());
  const limit=match?Number(match[1])*(match[2]?.toLowerCase()==='mph'?1.609344:1):0;
  const desired=cruise[road.kind]||44;
  return Math.min(limit||desired,desired*1.22)/3.6;
}

function atCut(seg){
  const b=seg.t.data?.bounds_m,[x,y]=seg.e.b;
  return b&&Math.min(Math.abs(x-b.min_x),Math.abs(y-b.min_y),
    Math.abs(x-b.max_x),Math.abs(y-b.max_y))<.08;
}


const isTrain=k=>['rail','subway','tram'].includes(k);
const types=['sedan','hatch','suv','van','estate','coupe','sedan','scooter'];
const choose=(arr,rand)=>arr[Math.floor(arr.length*rand())];

function walker(g,part,style) {
  const box=(x,y,z,w,d,h,col,k=0)=>g.box(x,y,z,w,d,h,0,col,k);
  if(part==='umbrella'){
    box(.21,-.19,1.71,.024,.024,.64,0x443931);
    for(let i=0;i<8;i++){
      const rim=a=>[.08+.61*Math.cos(a),.61*Math.sin(a),1.89];
      g.tri(rim(i*Math.PI/4),rim((i+1)*Math.PI/4),[.08,0,2.1],0xe9e9e9,K.paint);
    }
  }else if(part==='body'){
    const idx=Math.abs(Math.floor(style||0))%8;
    const female=idx>=4;
    if(female){
      // Slimmer shoulders & tapered waist for women
      box(0,0,.86,.24,.35,.18,0x3d4850);
      box(0,0,1.16,.245,.345,.50,0xe6e1d7,K.paint);
      head(g,1.605,idx);
      if(idx===4||idx===6){
        // Flared skirt / dress hem
        box(0,0,.73,.30,.40,.24,0xe6e1d7,K.paint);
        box(0,0,.58,.34,.44,.14,0xe6e1d7,K.paint);
      }else{
        // Fitted coat + shoulder handbag on the side
        box(0,0,.78,.28,.39,.18,0xe6e1d7,K.paint);
        box(-.02,.24,.98,.11,.10,.26,0x5e3b2e);
        box(-.01,.20,1.22,.03,.04,.34,0x3c271f);
      }
    }else{
      box(0,0,.852,.245,.37,.18,0x3d4850);
      box(0,0,1.15,.282,.431,.546,0xe6e1d7,K.paint);
      head(g,1.616,idx);
      if(idx===0||idx===2||idx===3){
        box(-.18,0,1.21,.167,.316,.384,0x49423b);
        box(-.187,0,1.28,.194,.35,.075,0x695447);
        for(const side of [-1,1])box(.142,side*.144,1.267,.034,.052,.281,0x373938);
      }
    }
  }else if(part==='arm'){
    box(.0,0,-.214,.157,.129,.474,0xd9d8d1,K.paint);
    box(.041,0,-.489,.117,.11,.157,0xc89c7c);
  }else{
    box(0,0,-.35,.174,.143,.744,0x394658);
    box(.057,0,-.753,.265,.153,.133,0x33302c);
    box(.062,0,-.814,.27,.154,.038,0xaca89e);
  }
}

// A fixed-size set of instance streams. Geometry, draw calls and GPU allocations
// stay bounded even when the player changes neighbourhoods repeatedly.
class Pool {
  constructor(view){
    this.view=view;this.streams=new Map();this.pivot=new THREE.Object3D();this.tint=new THREE.Color();
  }
  stream(type){
    if(!this.streams.has(type)){
      const g=new Batch(512);
      const [part,style]=type.split('/');
      const person=['body','arm','leg','umbrella'].includes(part);
      if(type==='indicator')g.box(0,0,0,.088,.19,.122,0xff950a,K.glow);
      else if(type==='brakes'||type==='busBrakes'){
        const bus=type==='busBrakes';
        for(const d of [-1,1])g.box(0,d*(bus?.83:.603),bus?.63:.734,.046,bus?.36:.41,.15,0,0xff351f,K.glow);
      }else if(person)walker(g,part,Number(style));
      else if(type==='leaf')doorLeaf(g);
      else if(type==='riderBody')rider(g,0,false);
      else if(part==='rider')rider(g,Number(style));
      else if(type.includes(':')){
        const [kind,end,variant]=type.split(':');
        carriage(g,kind,Number(end),Number(variant));
      }
      else vehicle(g,0,0,0,0,0xe9e9e9,type,type==='suv'?0:1);
      const count=type==='leaf'?4096:type.includes(':')?128:person?512:isTrain(type)?48:type==='bus'?48:420;
      if(person&&!this.peopleMaterial){
        this.peopleMaterial=this.view.makeMaterial();
        this.peopleMaterial.uniforms.roomSize={value:new THREE.Vector4(0,0,0,0)};
      }
      const m=new THREE.InstancedMesh(geometry(g.result()),person?this.peopleMaterial:this.view.mat,count);
      m.frustumCulled=false;m.count=0;m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.streams.set(type,m);this.view.scene.add(m);
    }
    return this.streams.get(type);
  }
  draw(type,x,y,z,yaw,hex,scale=1,swing=0,pitch=0){
    const m=this.stream(type);
    if(m.count>=m.instanceMatrix.count)return;
    const i=m.count++,obj=this.pivot;
    obj.position.set(x,z,-y);obj.rotation.set(0,yaw,swing+pitch,'YXZ');
    obj.scale.setScalar(scale);obj.updateMatrix();
    m.setMatrixAt(i,obj.matrix);
    const c=color(hex);
    this.tint.setRGB((c>>16)/226,((c>>8)&255)/226,(c&255)/226);
    m.setColorAt(i,this.tint);
  }
  begin(){for(const m of this.streams.values())m.count=0;}
  end(){
    for(const m of this.streams.values()){
      m.visible=!!m.count;
      if(!m.visible)continue;
      m.instanceMatrix.clearUpdateRanges();m.instanceMatrix.addUpdateRange(0,m.count*16);
      m.instanceColor.clearUpdateRanges();m.instanceColor.addUpdateRange(0,m.count*3);
      m.instanceMatrix.needsUpdate=true;m.instanceColor.needsUpdate=true;
    }
  }
}

export function graphFor(t) {
  const signals=new Map();
  const pedSignalNodes=[];
  const roadCrossingNodes=[];
  for(const s of t.data.environment.street_furniture){
    if(s.kind==='traffic_signals'&&s.road_width_m){
      signals.set(id('road',[s.x,s.y]),s);
      signals.set(id('walk',[s.x,s.y]),s);
      pedSignalNodes.push(s);
    }else if(s.kind==='crossing'&&s.signal&&s.road_width_m){
      pedSignalNodes.push(s);
      roadCrossingNodes.push(s);
    }
  }
  const out=[],env=t.data.environment,rural=env.context==='rural';
  function add(kind,r,a,b,sign) {
    const e=edge(a,b);
    if(e.len<.12)return;
    const fast=['primary','secondary','trunk','motorway'].includes(r.kind);
    const lane=kind==='road'?laneOffset(r,sign)*sign:0;
    const u=id(kind,a),v=id(kind,b);
    const offset=kind==='walk'?clamp((r.width_m-1)*.19,0,.27):lane;
    const light=signals.get(v)||(kind==='road'&&pedSignalNodes.find(s=>
      s.kind==='traffic_signals'&&Math.abs(s.x-b[0])<.35&&Math.abs(s.y-b[1])<.35));
    let signal=light?light.signal_phase??signalOffset(light.yaw_rad||0):null;
    if(light&&kind==='road'){
      if(light.signal_axis!=null)signal=signalOffset(e.angle-light.signal_axis);
      else if(Math.abs(Math.cos(e.angle-(light.yaw_rad||0)))<.7071)signal=18-signal;
    }
    let pedSignals=null;
    if(kind==='walk'&&pedSignalNodes.length){
      const ca=Math.cos(e.angle),sa=Math.sin(e.angle);
      for(const s of pedSignalNodes){
        const dx=s.x-e.a[0],dy=s.y-e.a[1];
        const along=dx*ca+dy*sa;
        const perp=Math.abs(-dx*sa+dy*ca);
        const halfW=(s.road_width_m||6)*.5;
        const corridor=Math.max(2.6,(s.crossing_width_m||3.8)*.65);
        if(perp>corridor)continue;
        const syaw=s.yaw_rad||0;
        let pedOffset;
        if(s.kind==='crossing'){
          if(Math.abs(Math.sin(e.angle-syaw))<=.35)continue;
          pedOffset=18-(s.signal_phase??signalOffset(syaw));
        }else{
          const phase=s.signal_phase??signalOffset(syaw);
          pedOffset=Math.abs(Math.cos(e.angle-syaw))<.7071?18-phase:phase;
        }
        const stopAt=along-(halfW+.65);
        if(stopAt>=-.8&&stopAt<=e.len+.2&&along>.2){
          if(!pedSignals)pedSignals=[];
          pedSignals.push({stopAt:Math.max(0,stopAt),signal:pedOffset});
        }
      }
      if(pedSignals)pedSignals.sort((p,q)=>p.stopAt-q.stopAt);
    }
    let roadSignals=null;
    if(kind==='road'&&roadCrossingNodes.length){
      const ca=Math.cos(e.angle),sa=Math.sin(e.angle);
      for(const s of roadCrossingNodes){
        const syaw=s.yaw_rad||0;
        if(Math.abs(Math.cos(e.angle-syaw))<.7)continue;
        const dx=s.x-e.a[0],dy=s.y-e.a[1];
        const along=dx*ca+dy*sa;
        const perp=Math.abs(-dx*sa+dy*ca);
        const halfRoad=Math.max(r.width_m||6,s.road_width_m||6)*.5+1.5;
        if(perp>halfRoad)continue;
        if(along>=-.5&&along<=e.len+.5){
          if(!roadSignals)roadSignals=[];
          roadSignals.push({
            at:along,
            margin:(s.crossing_width_m||3.8)*.5+1.2,
            signal:s.signal_phase??signalOffset(syaw),
          });
        }
      }
      if(roadSignals)roadSignals.sort((p,q)=>p.at-q.at);
    }
    const routes=(r.routes||[]).filter(a=>(!a.sign||a.sign===sign)&&
      (kind==='road'?['bus','trolleybus'].includes(a.mode):kind==='rail'?['train','light_rail'].includes(a.mode):a.mode===kind));
    out.push({e,u,v,kind,t,routes,offset,rural,fast,signal,pedSignals,roadSignals,sign,cruise:kind==='road'?roadSpeed(r,sign):0,road:r,seed:seedOf(u+v)});
  }
  function road(kind,r) {
    const reverseBus=kind==='road'&&r.bus_contraflow&&r.oneway&&
      r.routes?.some(a=>['bus','trolleybus'].includes(a.mode)&&a.sign===-r.oneway);
    for(let i=1;i<r.coords_m.length;i++){
      const a=r.coords_m[i-1],b=r.coords_m[i];
      const section=roadSection(r,i-1);
      if(r.oneway!==-1)add(kind,section,a,b,1);
      if(r.oneway!==1)add(kind,section,b,a,-1);
      if(reverseBus)add(kind,{...section,transitOnly:true},r.oneway===1?b:a,r.oneway===1?a:b,-r.oneway);
    }
  }
  for(const r of env.roads_centerlines){
    if(r.approach)continue;
    if(!['no','private','customers'].includes(r.access)&&!r.passage&&(r.width_m>4.3||r.oneway&&r.width_m>2.8)&&!r.loose&&
      !['parking_aisle','driveway'].includes(r.service)&&r.kind!=='track')road('road',r);
    else if(r.width_m>=2.8&&!r.passage&&r.routes?.some(a=>['bus','trolleybus'].includes(a.mode)))
      road('road',{...r,transitOnly:true});
  }
  for(const r of env.paths||[]){
    if(r.kind==='steps'||r.kind==='cycleway'||r.access==='private')continue;
    road('walk',r);
  }
  for(const b of bridgeSurfaces(env)){
    if(b.profile.length<2||['steps','cycleway','disused'].includes(b.kind)||
       ['private','no'].includes(b.access))continue;
    const kind=roadKinds.has(b.kind)?'road':b.kind==='subway'?'subway':b.kind==='tram'?'tram':
      ['rail','light_rail'].includes(b.kind)?'rail':'walk';
    const coords_m=b.profile.map(p=>[p.x_m,p.y_m,p.deck_z_m]);
    let oneway=b.oneway;
    if(kind==='road'&&oneway==null){
      // Older caches omit the direction on a bridge. Infer it only from
      // the connected one-way approach, respecting reversed OSM ways.
      for(const r of env.roads_centerlines){
        if(!r.oneway||r.kind!==b.kind)continue;
        const a=id(kind,r.coords_m[0]),z=id(kind,r.coords_m.at(-1)),start=id(kind,coords_m[0]),end=id(kind,coords_m.at(-1));
        if(z===start||a===end){oneway=r.oneway;break;}
        if(a===start||z===end){oneway=-r.oneway;break;}
      }
    }
    road(kind,{...b,bridge:true,coords_m,oneway});
  }
  for(const r of env.railways){
    if(r.bridge||r.layer>0||r.kind==='disused'||['yard','siding','spur'].includes(r.rail_service))continue;
    road(isTrain(r.kind)?r.kind:'rail',r);
  }
  // A stop_position is on the track. The boarding shelter may be several
  // metres away. Bind one edge per direction at a vertex shared by two edges.
  const positions=env.bus_positions||[];
  const stops=[...(env.rail_stops||[]),...positions];
  const shelters=new Map();
  for(const sf of env.street_furniture){
    if(sf.kind==='bus_stop'){
      // Platform signs and stop_position nodes can carry different names
      // after a rename. Shared directional route IDs identify the same bay.
      const platforms=positions.filter(p=>Math.hypot(p.x-sf.x,p.y-sf.y)<32&&
        (!p.name||!sf.name||p.name===sf.name||p.services?.some(id=>sf.services?.includes(id))));
      for(const p of platforms){
        if(sf.services?.length&&!p.services?.some(id=>sf.services.includes(id)))continue;
        const old=shelters.get(p);
        if(!old||Math.hypot(p.x-sf.x,p.y-sf.y)<Math.hypot(p.x-old.x,p.y-old.y))shelters.set(p,sf);
      }
      const lines=sf.services?.filter(id=>!platforms.some(p=>p.services?.includes(id)));
      if(lines?.length||!sf.services?.length&&!platforms.length)stops.push({...sf,mode:'road',services:lines});
    }
    if(sf.kind==='tram_stop'&&!stops.some(a=>a.mode==='tram'&&Math.hypot(a.x-sf.x,a.y-sf.y)<12))
      stops.push({...sf,mode:'tram'});
  }
  t.unboundStops=[];
  bindStops(out,stops,shelters,t.unboundStops);
  return out;
}

function bindStops(out,stops,shelters,unbound,borrowed){
  for(const stop of stops){
    const choices=[];
    for(const seg of out){
      if(seg.kind!==stop.mode)continue;
      const {e}=seg,offset=travelOffset(seg,0);
      const q=closest(stop.x,stop.y,e.at(0,offset),e.at(e.len,offset));
      const side=(stop.x-q.x)*e.uy-(stop.y-q.y)*e.ux;
      const allowed=stop.services;
      const member=allowed&&seg.routes.some(r=>allowed.includes(r.id));
      const road=seg.kind==='road',platform=stop.kind==='bus_stop';
      const cost=q.d+(platform&&side<-.4?8:0);
      const limit=road?(member||platform&&!allowed?.length?24:15):(member?10:5);
      if(cost<limit)choices.push({seg,s:q.t*e.len,cost});
    }
    choices.sort((a,b)=>a.cost-b.cost||b.s-a.s);
    const first=choices[0];
    if(!first){
      if(stop.mode==='road'||stop.mode==='tram')
        unbound?.push({stop,platform:shelters.get(stop)});
      continue;
    }
    const surface=stop.mode==='road'||stop.mode==='tram';
    const matches=[];
    if(surface&&stop.services?.length){
      // Separate routes can use different carriageways at the same platform.
      for(const id of stop.services){
        const c=choices.find(a=>a.seg.routes.some(r=>r.id===id));
        if(!c)continue;
        if(!c.lines){c.lines=[];matches.push(c);}
        c.lines.push(id);
      }
    }else if(surface){
      // A parking lane or a service road may be closer than the bus lane.
      const routed=choices.find(c=>c.cost<=first.cost+7&&c.seg.routes.some(r=>
        r.ref&&(!stop.route_refs?.length||stop.route_refs.includes(r.ref))));
      matches.push(routed||first);
    }else matches.push(first);
    // Keep a physical platform even when a clipped extract omits its way.
    if(!matches.length&&(stop.name||stop.kind||shelters.has(stop)))matches.push(first);
    if(!surface||stop.mode==='tram'&&!stop.services?.length){
      const reverse=choices.find(c=>c.cost<=first.cost+.25&&Math.cos(c.seg.e.angle-first.seg.e.angle)<-.8);
      if(reverse)matches.push(reverse);
    }
    for(const {seg,s,lines=stop.services} of matches){
      const duplicate=seg.stops?.findIndex(v=>Math.abs(v-s)<1)??-1;
      if(duplicate>=0){
        if(!borrowed&&lines&&seg.stopRoutes[duplicate])seg.stopRoutes[duplicate]=[...new Set([...seg.stopRoutes[duplicate],...lines])];
        continue;
      }
      borrowed?.push({seg,index:seg.stops?.length||0});
      (seg.stops??=[]).push(s);
      seg.stopOffset=travelOffset(seg,0);
      const platform=shelters.get(stop)||(stop.kind==='bus_stop'||stop.kind==='tram_stop'?stop:null);
      (seg.stopNames??=[]).push(platform?.name||stop.name);
      (seg.stopIds??=[]).push(stop.id);
      const index=seg.stops.length-1;
      (seg.stopPlatforms??=[])[index]=platform;
      (seg.stopRefs??=[])[index]=stop.route_refs||platform?.route_refs;
      (seg.stopRoutes??=[]).push(lines);
    }
  }
}

// A shelter can be just across the tile cut from its lane. Rebind only
// these exceptions when the set of loaded roads changes.
function linkBoundaryStops(tiles,borrowed){
  for(const {seg,index} of borrowed.reverse()){
    for(const key of ['stops','stopNames','stopIds','stopPlatforms','stopRefs','stopRoutes'])
      seg[key].splice(index,1);
  }
  borrowed.length=0;
  for(const t of tiles)for(const {stop,platform} of t.unboundStops||[]){
    const neighbours=tiles.filter(other=>{
      const b=other.data.bounds_m;
      return other!==t&&b&&stop.x>=b.min_x-24&&stop.x<=b.max_x+24&&
        stop.y>=b.min_y-24&&stop.y<=b.max_y+24;
    });
    if(neighbours.length)bindStops(neighbours.flatMap(a=>a.graph),[stop],new Map([[stop,platform]]),null,borrowed);
  }
}

// Stay in one lane through successive ways, including a bridge whose
// original oneway tag was recovered from the connecting street.
export function travelOffset(seg,seed,explicitLane=null){
  if(seg.kind!=='road')return seg.offset;
  const r=seg.road,{usable,count}=lanes(seg);
  const n=Math.min(r.lanes||Math.round(usable/3.35),Math.floor(usable/2.65));
  if(n<2||(!r.oneway&&n<4))return seg.offset;
  const lane=explicitLane!=null?clamp(explicitLane,0,count-1):(seed>>>9)%count;
  const base=seg.offset-(r.oneway?0:Math.min(1.72,usable*.236));
  return base+(n*.5-.5-lane)*usable/n;
}

// Round the corner between the two offset lane axes. Both halves evaluate
// the same curve at the junction, including across chunk boundaries.
export function lanePoint(seg,s,previous,next,seed=0,explicitLane=null){
  const entryS=previous?.offroad?previous.target.s:0;
  const leaving=previous&&s>=entryS&&s<entryS+Math.min(8,(seg.e.len-entryS)*.46);
  if(!leaving&&(!next||seg.e.len-s>=Math.min(8,seg.e.len*.46)))return seg.e.at(s,travelOffset(seg,seed,explicitLane));
  const a=leaving?previous:seg,b=leaving?seg:next;
  const joinS=a.offroad?a.target.s:0;
  const left=Math.min(8,a.e.len*.46),right=Math.min(8,Math.max(0,b.e.len-joinS)*.46);
  if(left<.05||right<.05)return seg.e.at(s,travelOffset(seg,seed,explicitLane));
  const u=(left+(leaving?s-joinS:s-a.e.len))/(left+right),v=1-u;
  const handle=Math.min((left+right)/3,1.3*Math.min(left,right));
  const da=travelOffset(a,seed,explicitLane),db=travelOffset(b,seed,explicitLane);
  const p=a.e.at(a.e.len-left,da),q=a.e.at(a.e.len-left+handle,da);
  const r=b.e.at(joinS+right-handle,db),t=b.e.at(joinS+right,db);
  return [0,1].map(i=>v*v*v*p[i]+3*v*v*u*q[i]+3*v*u*u*r[i]+u*u*u*t[i]);
}

export class Life {
  constructor(world){
    this.world=world;this.pool=new Pool(world.view);this.displays=new Displays(world.view.scene);
    this.network=new Map();this.movers=[];this.used=new Set();this.lastPlan=-10;
    this.shadow=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1).rotateX(-Math.PI/2),
      new THREE.MeshBasicMaterial({color:0x15191a,transparent:true,opacity:.37,depthWrite:false}),384);
    this.shadow.frustumCulled=false;this.shadow.count=0;world.view.scene.add(this.shadow);
    this.obj=new THREE.Object3D();this.revision=-1;
    this.birds=new Birds(world);
  }
  link(){
    const tiles=[...this.world.tiles.values()].filter(t=>t.ready);
    const envs=tiles.map(t=>t.data.environment);
    subwayLevels(envs.flatMap(e=>e.railways.filter(r=>r.underground)),this.depths??=new Map(),(x,y)=>this.world.height(x,y));
    this.halls=metroHalls(envs);
    this.network.clear();this.incoming=new Map();
    for(const t of this.world.tiles.values())if(t.ready){
      if(!t.graph)t.graph=graphFor(t);
      for(const path of t.graph){
        if(!this.network.has(path.u))this.network.set(path.u,[]);
        this.network.get(path.u).push(path);
        if(path.kind!=='walk'){
          if(!this.incoming.has(path.v))this.incoming.set(path.v,[]);
          this.incoming.get(path.v).push(path);
        }
      }
    }
    linkBoundaryStops(tiles,this.borrowedStops??=[]);
    linkRails(this);linkJunctions(this);
    this.offroadCache=new Map();
    this.waiting=[];
    this.services=services(this.world.tiles.values(),this.waiting);
    // A surface refit replaces edge objects, even when the route is identical.
    // Keep progress, velocity, lane seed, corner interpolation and stop timers.
    const rebind=edge=>{
      if(!edge||!edge.t.ready)return;
      return this.network.get(edge.u)?.find(v=>v.t===edge.t&&v.v===edge.v&&v.road.id===edge.road.id);
    };
    this.movers=this.movers.filter(m=>{
      if(m.remote)return true;
      const old=m.seg;
      if(old.offroad){
        const target=rebind(old.target.seg);
        if(!target){this.used.delete(m.seed);return false;}
        old.target={seg:target,s:old.target.s*target.e.len/old.target.seg.e.len};
        old.t=target.t;
        m.previous=rebind(m.previous);m.served=rebind(m.served);
        return true;
      }
      let seg=rebind(old);
      if(seg)m.s*=seg.e.len/old.e.len;
      else if(old.t.ready&&old.road.id){
        // A newly fitted bridge can also have different sample intervals.
        // Match the projected centreline, never the offset of a parallel lane.
        const [x,y]=old.e.at(m.s);
        let best=.35;
        for(const candidate of old.t.graph){
          const e=candidate.e;
          if(candidate.kind!==old.kind||candidate.road.id!==old.road.id||
             old.e.ux*e.ux+old.e.uy*e.uy<.96)continue;
          const q=closest(x,y,e.a,e.b);
          if(q.d>=best)continue;
          best=q.d;seg=candidate;m.s=q.t*e.len;
        }
      }
      if(!seg){this.used.delete(m.seed);return false;}
      m.seg=seg;m.previous=rebind(m.previous);m.served=rebind(m.served);
      return true;
    });
    this.revision=this.world.revision;
  }
  atUnloadedCut(seg){
    if(!atCut(seg))return false;
    const px=seg.e.b[0]+seg.e.ux*1.5,py=seg.e.b[1]+seg.e.uy*1.5;
    if(this.world.ready)return !this.world.ready(px,py);
    if(!this.world.tiles)return true;
    for(const t of this.world.tiles.values()){
      if(!t.ready||t===seg.t)continue;
      const b=t.data?.bounds_m;
      if(b&&px>=b.min_x&&px<=b.max_x&&py>=b.min_y&&py<=b.max_y)return false;
    }
    return true;
  }
  offroad(seg,route=null){
    if(!this.world?.tiles||seg.kind!=='road'||seg.offroad||this.atUnloadedCut(seg))return null;
    const cache=this.offroadCache??=new Map();
    const routeKey=route?.id??0;
    let byRoute=cache.get(seg);
    if(byRoute?.has(routeKey))return byRoute.get(routeKey);
    if(!byRoute)cache.set(seg,byRoute=new Map());
    const startPt=seg.e.at(seg.e.len,travelOffset(seg,0));
    const startZ=this.elevation(seg,seg.e.len,startPt[0],startPt[1]);
    const startGround=this.world.height(startPt[0],startPt[1]);
    const highStart=Math.abs(startZ-startGround)>1.8;
    const current=route&&seg.routes?.find(r=>r.id===route.id);
    const maxRouteDist=75,maxAnyDist=45,maxDist=route?maxRouteDist:maxAnyDist;
    let bestRoute=null,bestRouteScore=Infinity;
    let bestAny=null,bestAnyScore=Infinity;
    for(const t of this.world.tiles.values()){
      if(!t.ready||!t.graph)continue;
      const b=t.data?.bounds_m;
      if(b&&(startPt[0]<b.min_x-maxDist||startPt[0]>b.max_x+maxDist||
             startPt[1]<b.min_y-maxDist||startPt[1]>b.max_y+maxDist))continue;
      for(const cand of t.graph){
        if(cand.kind!=='road'||cand===seg||!route&&cand.road.transitOnly)continue;
        const x0=Math.min(cand.e.a[0],cand.e.b[0]),x1=Math.max(cand.e.a[0],cand.e.b[0]);
        const y0=Math.min(cand.e.a[1],cand.e.b[1]),y1=Math.max(cand.e.a[1],cand.e.b[1]);
        if(startPt[0]<x0-maxDist||startPt[0]>x1+maxDist||startPt[1]<y0-maxDist||startPt[1]>y1+maxDist)continue;
        const r=route&&cand.routes?.find(a=>a.id===route.id);
        let routeDelta=null;
        if(r&&current){
          let d=r.index-current.index;
          if(current.loop&&d<-current.last/2)d+=current.last+1;
          if(d>=0&&d<=8)routeDelta=d;
        }else if(r&&!current){
          routeDelta=1;
        }
        if(cand.u===seg.v&&cand.v===seg.u&&!(routeDelta>=1))continue;
        const off=travelOffset(cand,0);
        const q=closest(startPt[0],startPt[1],cand.e.at(0,off),cand.e.at(cand.e.len,off));
        if(q.d>maxDist)continue;
        const perp=Math.abs((q.x-startPt[0])*cand.e.uy-(q.y-startPt[1])*cand.e.ux);
        const lead=Math.min(perp*.75,10,Math.max(0,cand.e.len-q.t*cand.e.len));
        const targetS=q.t*cand.e.len+lead;
        const endPt=cand.e.at(targetS,off);
        const dx=endPt[0]-startPt[0],dy=endPt[1]-startPt[1],dist=Math.hypot(dx,dy);
        const isRoute=routeDelta!=null;
        if(route&&!isRoute)continue;
        if(!isRoute&&dist>maxAnyDist)continue;
        const dot=cand.e.ux*seg.e.ux+cand.e.uy*seg.e.uy;
        const dirDot=dist>.01?(dx*seg.e.ux+dy*seg.e.uy)/dist:dot;
        if(isRoute&&routeDelta===0){
          if(cand.road.id===seg.road.id?!(dirDot>.1&&dot>.2):!(dirDot>-.2&&dot>-.2))continue;
        }
        if(!isRoute){
          if(cand.road.id&&cand.road.id===seg.road.id&&dot<-.5)continue;
          if(dist>=3&&dirDot<-.35)continue;
        }
        if(!(cand.e.len-targetS>6||!!this.next(cand,0,route,false)))continue;
        const endZ=this.elevation(cand,targetS,endPt[0],endPt[1]);
        const endGround=this.world.height(endPt[0],endPt[1]);
        if(dist>=1.5){
          if(highStart||Math.abs(endZ-endGround)>1.8||Math.abs(endZ-startZ)>3.5)continue;
        }else if(Math.abs(endZ-startZ)>.85){
          continue;
        }
        if(dist>=1.5&&this.world.space?.offroadClear&&!this.world.space.offroadClear(startPt,endPt,Math.min(startZ,endZ)))continue;
        if(isRoute){
          const score=dist+routeDelta*4-Math.max(-1,dirDot)*2.5;
          if(score<bestRouteScore){bestRouteScore=score;bestRoute={cand,targetS,endPt,dist};}
        }else{
          const score=dist-dirDot*4-dot*2;
          if(score<bestAnyScore){bestAnyScore=score;bestAny={cand,targetS,endPt,dist};}
        }
      }
    }
    const chosen=route?bestRoute:bestAny;
    if(!chosen){byRoute.set(routeKey,null);return null;}
    if(chosen.dist<.5&&chosen.targetS<.5){byRoute.set(routeKey,chosen.cand);return chosen.cand;}
    const e=edge(startPt,chosen.endPt);
    const bridge={
      e,u:seg.v,v:chosen.cand.u,kind:'road',offroad:true,
      t:chosen.cand.t,routes:seg.routes||[],offset:0,
      rural:seg.rural,fast:false,signal:null,sign:1,
      cruise:5.5,road:{kind:'offroad',width_m:4,oneway:1},
      seed:seedOf(seg.v+'>'+chosen.cand.u),
      target:{seg:chosen.cand,s:chosen.targetS},
    };
    byRoute.set(routeKey,bridge);
    return bridge;
  }
  next(seg,seed=0,route=null,allowOffroad=true){
    if(seg.offroad)return seg.target.seg;
    const opts=this.network.get(seg.v)||[];
    let result=null,score=-Infinity;
    const branch=opts.length>1&&!isTrain(seg.kind)&&!route;
    const explore=branch&&random(seed^seg.seed)()<(seg.kind==='walk'?.57:seg.fast?.08:.28);
    for(const v of opts){
      if(v.v===seg.u||!route&&v.road.transitOnly)continue;
      if(seg.road.bridge&&v.road.bridge&&Math.abs(seg.e.b[2]-v.e.a[2])>.85)continue;
      const dot=v.e.ux*seg.e.ux+v.e.uy*seg.e.uy;
      const current=route&&seg.routes?.find(r=>r.id===route.id);
      const target=current&&v.routes?.find(r=>r.id===route.id&&
        (r.index===current.index||r.index===current.index+1||current.loop&&r.index===0&&current.index===current.last));
      if(dot<(target?-.96:seg.kind==='walk'?-.85:seg.kind==='road'?-.17:.71))continue;
      if(route&&(seg.kind==='road'||seg.kind==='tram')&&!target)continue;
      // A bbox can contain a clipped way but no relation (or no adjacent
      // member from which to infer direction). Keep the physical track.
      if(route&&isTrain(seg.kind)){
        const member=v.routes?.find(r=>r.id===route.id);
        const sameWay=v.road.id===seg.road.id;
        if(!sameWay&&!member&&v.road.routes?.length)continue;
        if(member&&current&&!target&&!sameWay&&!(current.loop&&member.index===0&&current.index===current.last))continue;
        if(!member&&!sameWay&&dot<.93)continue;
        const rank=(target?8:member?5:sameWay?3:0)+dot;
        if(rank>score){result=v;score=rank;}
        continue;
      }
      if(current&&!target)continue;
      const stub=seg.kind==='road'&&!route&&opts.length>1&&v.e.len<35&&!(this.network.get(v.v)||[]).some(w=>w.v!==v.u);
      const s=(explore?random(seed^v.seed)()+dot*.07:dot+(v.road.id===seg.road.id?.22:0)+(v.road.name&&v.road.name===seg.road.name?.16:0))-(stub?2:0);
      if(s>score){result=v;score=s;}
    }
    if(!result&&allowOffroad&&seg.kind==='road')return this.offroad(seg,route);
    return result;
  }
  initialTrail(m){
    // Populate the entire consist on first sight, including across chunk cuts.
    const trail=[];
    let seg=m.seg,s=m.s,dist=0;
    for(let i=0;i<120&&seg&&dist<=65;i++){
      const e=seg.e,[x,y]=e.at(s);
      const z=this.elevation(seg,s,x,y)+.202;
      const pitch=seg.road.underground?0:seg.road.bridge?Math.atan2(e.b[2]-e.a[2],e.len):this.slope(x,y,e.angle);
      trail.push({x,y,z,angle:e.angle,pitch,d:dist});
      if(s>.001){
        const ds=Math.min(s,1.4);s-=ds;dist+=ds;
      }else{
        const prev=(this.incoming.get(seg.u)||[]).filter(a=>a.u!==seg.v&&
          a.road.underground===seg.road.underground&&Math.cos(a.e.angle-e.angle)>.75&&
          (!m.route||a.road.id===seg.road.id||!a.routes.length||a.routes.some(r=>r.id===m.route.id)));
        prev.sort((a,b)=>Math.cos(b.e.angle-e.angle)-Math.cos(a.e.angle-e.angle));
        seg=prev[0];s=seg?.e.len;
      }
    }
    return trail;
  }
  runIn(...args){return runIn(this,...args);}
  offset(seg,type,seed){
    return travelOffset(seg,type==='bus'?0:seed);
  }
  visible(x,y,z,type){
    if(!this.frustum)return false;
    const r=cabins[type]?cabins[type].length/2+2:3;
    this.sphere.center.set(x,z+1,-y);this.sphere.radius=r;
    if(!this.frustum.intersectsSphere(this.sphere))return false;
    const cam=this.world.view.camera.position;
    const underground=z<this.world.height(x,y)-9;
    if(!!this.world.view.uniforms.belowGround.value!==underground)return false;
    const dist=Math.hypot(cam.x-x,cam.z+y);
    if(underground&&dist>116)return false;
    if(!underground&&dist>48&&dist<650){
      // A building occluding both ends is also a valid entry point.
      const blocked=offset=>{
        const tx=x+(cam.z+y)*offset/dist,ty=y+(cam.x-x)*offset/dist;
        for(let d=8;d<dist-r;d+=8){
          const t=d/dist;
          if(this.world.space.buildingAt(cam.x+(tx-cam.x)*t,-cam.z+(ty+cam.z)*t,
             cam.y+(z+3-cam.y)*t,.05))return true;
        }
        return false;
      };
      if(blocked(-r)&&blocked(r))return false;
    }
    return true;
  }
  plan(x,y,q,driving=false,time=this.lastPlan){
    const densityScale=this.world.settings?.traffic??1;
    const candidates=[],cap=Math.round([40,74,114][q]*densityScale),range=[266,362,446][q],horizon=[194,267,332][q];
    const vehicles=this.movers.filter(m=>m.seg.kind==='road');
    let walkers=this.movers.filter(m=>m.seg.kind==='walk').length;
    let cars=vehicles.filter(m=>m.type!=='bus').length;
    const pedestrians=[19,36,53][q];
    if(cars>=cap&&walkers>=pedestrians)return;
    const bySegment=new Map();
    for(const m of vehicles){
      if(!bySegment.has(m.seg))bySegment.set(m.seg,[]);
      bySegment.get(m.seg).push(m);
    }
    // Stagger the slots instead of rerolling every lane on one timer.
    const clock=Math.max(0,time);
    const initial=!this.started;
    for(const t of this.world.tiles.values()){
      if(!t.ready||t.dist>range)continue;
      for(const seg of t.graph){
        const {kind,e,rural}=seg;
        if(e.len<1.8||isTrain(kind)||seg.road.transitOnly)continue;
        if(kind==='road'?cars>=cap:walkers>=pedestrians)continue;
        // A car already hundreds of metres downstream must not permanently
        // reserve its original stretch of tarmac. Sample each lane separately.
        const fast=seg.fast&&kind==='road',count=fast?lanes(seg).count:1;
        const slots=fast?Math.ceil(e.len/39):1,span=e.len/slots;
        for(let lane=0;lane<count;lane++)for(let slot=0;slot<slots;slot++){
          const phase=(seg.seed%997)/997+lane*.38197+slot*.61803;
          const epoch=Math.floor(clock/3.2+phase);
          const seed=fast?seedOf(seg.u+seg.v+'#'+lane+'/'+slot+'/'+epoch):seg.seed;
          if(this.used.has(seed))continue;
          const rand=random(fast?seed:seed^Math.floor(clock/14+phase));
          const walk=kind==='walk',slow=['service','living_street'].includes(seg.road.kind);
          const density=walk?.025:densityScale*(slow?.0045:fast?.024:rural?.006:.026);
          if(rand()>Math.min(span*density,.94))continue;
          const s=(slot+.11+.77*rand())*span,pos=e.at(s,travelOffset(seg,seed,fast?lane:null));
          const d=Math.hypot(pos[0]-x,pos[1]-y);
          if(d>range||walk&&d>145||d<(this.started?driving?52:34:10))continue;
          if(!walk&&inJunction(seg,s))continue;
          if(!walk&&d<horizon&&this.visible(pos[0],pos[1],this.elevation(seg,s,...pos),'sedan'))continue;
          if(!seg.road.bridge&&!this.world.space.clear(pos[0],pos[1],walk?.14:.57))continue;
          const sidewalk=walk&&densityScale&&seg.road.width_m>=2.2&&!seg.road.bridge&&
            ['footway','pedestrian','sidewalk'].includes(seg.road.kind)&&seed%12===0&&
            !this.visible(pos[0],pos[1],this.elevation(seg,s,...pos),'scooter');
          const type=sidewalk?'scooter':walk?'walk':choose(seg.fast?types.slice(0,-1):types,rand);
          let rank=d;
          if(walk){
            let length=e.len-s,tail=seg;
            for(let i=0;i<48&&tail&&length<12;++i){tail=this.next(tail,seed);if(tail)length+=tail.e.len;}
            if(length<12)continue;
          }else{
            const load=trafficLoad(this,bySegment,seg,s,seed,densityScale);
            if(!Number.isFinite(load))continue;
            const toward=((x-pos[0])*e.ux+(y-pos[1])*e.uy)/d;
            rank=d*(initial?.52:.16)+load*25-toward*(initial?0:80)-(fast?(driving?110:52):0);
          }
          const col=choose(walk?fabrics:paints,rand);
          const lanePace=count>1?.76+.32*lane/(count-1):.88;
          const pace=fast?lanePace+rand()*.23:.92+rand()*.21;
          let speed=sidewalk?3.2+rand()*1.25:walk?1.04+rand()*.63:seg.cruise*pace;
          if(type==='scooter')speed=Math.min(speed,13.8);
          const initLane=fast?lane:!walk&&type!=='bus'&&seg.kind==='road'?(seed>>>9)%lanes(seg).count:null;
          const c={seg,s,seed,type,col,pace,speed,v:speed,angle:e.angle,d,x:pos[0],y:pos[1],size:.89+rand()*.176,phase:rand()*8,...(initLane!=null?{lane:initLane}:{})};
          c.z=this.elevation(seg,s,c.x,c.y);
          c.rank=rank;
          candidates.push(c);
        }
      }
    }
    candidates.sort((a,b)=>a.rank-b.rank);
    // Warm up a new scene once. Streaming additional tiles must not
    // release a full replacement fleet in a single frame.
    const limit=initial?cap:Math.min(cap,cars+Math.ceil(cap*(driving?.09:.065)));
    const added=[];
    for(const c of candidates) {
      if(cars>=limit&&walkers>=pedestrians)break;
      if(c.seg.kind==='walk'){
        if(walkers>=pedestrians||this.movers.some(m=>Math.hypot(m.x-c.x,m.y-c.y)<(c.type==='walk'?3:10)))continue;
        walkers++;
      }else{
        if(cars>=limit||!roomForCar(c,vehicles,densityScale))continue;
        if(this.movers.some(m=>m.seg.kind!=='road'&&Math.abs(m.z-c.z)<3&&
           (m.x-c.x)**2+(m.y-c.y)**2<36))continue;
        if(!initial){
          // Spread a refill over independent stretches. Don't let a
          // single hidden approach use up the whole batch behind us.
          const e=c.seg.e;
          const allowance=c.d>=horizon&&lanes(c.seg).count>1?2:1;
          let group=0;
          for(const m of added){
            const dx=m.x-c.x,dy=m.y-c.y;
            if(m.seg.e.ux*e.ux+m.seg.e.uy*e.uy>.9&&Math.abs(dx*e.uy-dy*e.ux)<12&&
               Math.abs(dx*e.ux+dy*e.uy)<100)group++;
          }
          if(group>=allowance)continue;
          added.push(c);
        }
        vehicles.push(c);cars++;
      }
      this.movers.push(c);this.used.add(c.seed);
    }
  }
  showWalker(m,z){
    const a=m.angle,h=m.size,v=Math.cos(a),u=Math.sin(a);
    const swing=Math.sin(m.phase)*.414;
    if(this.world.settings.weather==='rain'&&m.seed%5!==0)
      this.pool.draw('umbrella',m.x,m.y,z,a,paints[m.seed%paints.length],h);
    this.pool.draw('body/'+(m.style??m.seed%8),m.x,m.y,z+.032*Math.abs(Math.sin(m.phase)),a,m.col,h);
    for(const d of [1,-1]){
      this.pool.draw('leg',m.x-u*.117*h*d,m.y+v*.117*h*d,z+.823*h,a,m.col,h,d*swing);
      this.pool.draw('arm',m.x-u*.26*h*d,m.y+v*.26*h*d,z+1.348*h,a,m.col,h,-d*swing*.89+.15);
    }
  }
  elevation(seg,s,x,y){
    const e=seg.e;
    if(seg.road.underground)return seg.road.trackZ;
    return seg.road.bridge ? e.a[2]+(e.b[2]-e.a[2])*clamp(s/e.len,0,1) : this.world.height(x,y);
  }
  platformSide(m){
    if(m.type==='bus')return 1;
    if(m.seg.road.underground){
      const dist=h=>Math.hypot(h.stop.x-m.x,h.stop.y-m.y);
      const h=this.halls.filter(h=>dist(h)<18&&Math.abs(h.z-m.seg.road.trackZ)<2).sort((a,b)=>dist(a)-dist(b))[0];
      return h?Math.sign(localPoint(m,h).v)||1:1;
    }
    let side=1,best=12;
    for(const t of this.world.tiles.values())if(t.ready){
      const env=t.data.environment;
      for(const p of env.platforms||[]){
        if(p.mode!==m.type&&!(m.type==='rail'&&p.mode==='light_rail'))continue;
        const ring=p.polygon_m;
        for(let i=0;i<ring.length;i++){
          const q=closest(m.x,m.y,ring[i],ring[(i+1)%ring.length]);
          if(q.d<best){best=q.d;side=Math.sign(localPoint(m,q).v)||1;}
        }
      }
    }
    return side;
  }
  drawConsist(m,time){
    const spec=cabins[m.type],last=m.cars.length-1;
    m.open=opening(m,time);
    this.crowds?.visit(this,m,time);
    for(const [i,car] of m.cars.entries()){
      const {x,y,z,angle,pitch}=car;
      const variant=Math.abs(m.route?.id??m.seed)%3;
      this.pool.draw(m.type+':'+(!last?2:i===0?1:i===last?-1:0)+':'+variant,x,y,z,angle,0xe2e2e2,1,0,pitch);
      if(this.displays&&(m.type==='bus'||m.type==='tram'))this.displays.draw(m,car);
      if(m.riding||this.world.view?.camera.position.distanceToSquared({x,y:z,z:-y})<85**2){
        const people=occupants(m,i);
        for(const {id,u,v,facing} of spec.seats){
          const who=people[id];
          if(!who||who.moving)continue;
          const seat=worldPoint(car,u*Math.cos(pitch)-spec.floor*Math.sin(pitch),v);
          this.pool.draw('rider/'+who.style,seat.x,seat.y,z+spec.floor*Math.cos(pitch)+u*Math.sin(pitch),
            angle+facing,who.col,.96+.05*(who.size-.92)/.115);
        }
        if(m.playerSeat&&m.playerSeat.i===i&&m.playerSeat.visible!==false){
          const s=spec.seats.find(a=>a.id===m.playerSeat.id);
          if(s){
            const seat=worldPoint(car,s.u*Math.cos(pitch)-spec.floor*Math.sin(pitch),s.v);
            this.pool.draw(m.playerSeat.hideHead?'riderBody':'rider/0',seat.x,seat.y,
              z+spec.floor*Math.cos(pitch)+s.u*Math.sin(pitch),angle+s.facing,0x305774,1);
          }
        }
      }
      for(const side of [-1,1])for(const door of spec.doors)for(const leaf of [-1,1]){
        const u=door+leaf*(.39+(side===m.side?m.open*.79:0));
        const p=worldPoint(car,u*Math.cos(pitch)-spec.floor*Math.sin(pitch),side*(spec.width/2+.116));
        this.pool.draw('leaf',p.x,p.y,z+spec.floor*Math.cos(pitch)+u*Math.sin(pitch),angle,0xffffff,1,0,pitch);
      }
    }
  }
  advanceRemote(m,dt,player,time,draw=true){
    if(!m.riding&&time-(m.lastNet??time)>5)return false;
    const target=m.target;
    if(target){
      const k=1-Math.exp(-Math.max(0,dt)*12);
      const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
      m.x+=(target.x-m.x)*k;
      m.y+=(target.y-m.y)*k;
      m.z+=(target.z-m.z)*k;
      m.angle+=wrap(target.angle-m.angle)*k;
      m.pitch=(m.pitch||0)+((target.pitch||0)-(m.pitch||0))*k;
      m.v=(m.v||0)+((target.v||0)-(m.v||0))*k;
      m.open=(m.open||0)+((target.open||0)-(m.open||0))*k;
      if(target.cars?.length){
        if(!m.cars||m.cars.length!==target.cars.length){
          m.cars=target.cars.map(c=>({x:c.x,y:c.y,z:c.z,angle:c.angle,pitch:c.pitch||0}));
        }else{
          for(let i=0;i<target.cars.length;i++){
            const c=m.cars[i],tc=target.cars[i];
            c.x+=(tc.x-c.x)*k;c.y+=(tc.y-c.y)*k;c.z+=(tc.z-c.z)*k;
            c.angle+=wrap(tc.angle-c.angle)*k;
            c.pitch=(c.pitch||0)+((tc.pitch||0)-(c.pitch||0))*k;
          }
        }
      }else if(!m.cars?.length){
        m.cars=[{x:m.x,y:m.y,z:m.z,angle:m.angle,pitch:m.pitch||0}];
      }
    }
    if(draw&&cabins[m.type]){
      this.drawConsist(m,time);
      const sh=this.obj,rail=m.type!=='bus';
      sh.position.set(m.x,m.z+.04,-m.y);sh.rotation.set(0,m.angle,m.pitch||0,'YXZ');
      sh.scale.set(rail?12:10,1,rail?2.54:1.98);
      sh.updateMatrix();this.shadow.setMatrixAt(this.shadow.count++,sh.matrix);
    }
    return true;
  }
  advance(m,dt,player,time,draw=true) {
    if(m.remote)return this.advanceRemote(m,dt,player,time,draw);
    const walk=m.type==='walk',road=m.seg.kind==='road',path=m.seg.kind==='walk',rail=!path&&!road;
    let v=road&&m.pace!=null?m.seg.cruise*m.pace:m.speed;
    if(m.type==='bus')v=Math.min(v,19*(m.pace??1));
    if(cabins[m.type]){
      // Cruise varies by run between stops, grade, curvature and driver.
      const section=m.stationId??m.station??m.seg.road.id;
      if(section!==m.cruiseLeg||m.cruiseSeed==null){
        m.cruiseLeg=section;m.cruiseSeed=seedOf(m.seed+'@'+section);
      }
      const leg=m.cruiseSeed;
      const pace=.92+(leg%211)*.001;
      if(rail){
        const cap=Number.parseFloat(m.seg.road.maxspeed)/3.6;
        v=Math.min(cap||Infinity,(m.type==='rail'?26:m.type==='subway'?21:15.5)*(m.pace??1)*pace);
        const f=m.seg.e;
        if(m.seg.road.bridge)v*=clamp(1-2*(f.b[2]-f.a[2])/f.len,.78,1.06);
        let seg=m.seg,d=f.len-m.s;
        for(let i=0;i<32&&d<155;i++){
          const next=this.next(seg,m.seed,m.route);
          if(!next)break;
          const bend=Math.abs(Math.sin(next.e.angle-seg.e.angle));
          if(bend>.04)v=Math.min(v,Math.sqrt(4*d+1.85*clamp((seg.e.len+next.e.len)*.5,4,50)/bend));
          seg=next;d+=seg.e.len;
        }
      }else v*=pace;
      v*=1+.048*Math.sin(time*.22+m.seed%37)+.034*Math.cos(time*.34+leg%53);
    }
    if(!walk)v*=1+.023*Math.sin(time*.49+m.seed%37)+.012*Math.sin(time*.19+m.seed%23);
    if(m.type==='scooter')v=Math.min(v,13.8);
    m.dock=0;
    if(rail){
      const length=m.type==='tram'?13.6:4*(cabins[m.type].length+.45);
      const gap=trackGap(this,m,Math.max(260,length+m.v*m.v/4+50));
      const room=gap-Math.max(40,length+15);
      m.safeStep=Math.max(0,room);
      v=Math.min(v,Math.sqrt(Math.max(0,4.6*room)),Math.max(0,room*.42));
    }
    const f=m.seg.e;
    if(path&&!walk)v=pavement(this,m,player,dt,v);
    if(path){
      // A walker already crossing has priority. On the pavement, wait
      // before stepping into the side of a moving or stopped vehicle.
      const z=m.z??this.elevation(m.seg,m.s,m.x,m.y);
      for(const b of nearby(this,m,23)){
        if(b.seg.kind==='walk'||Math.abs(b.x-m.x)>22||Math.abs(b.y-m.y)>22||Math.abs(b.z-z)>2)continue;
        const spec=cabins[b.type],{u,v:side}=localPoint(b,m);
        const dir=Math.sin(b.angle-f.angle);
        if(Math.abs(dir)<.25)continue;
        if(side*dir>=0||Math.abs(side)<(spec?.width||1.86)/2+.13)continue;
        if(Math.abs(side)>(spec?.width||1.86)/2+.61)continue;
        const length=b.type==='scooter'?.94:(spec?.length||4.64)/2;
        if(u> -length-.3&&u<length+.3+b.v*.65){
          // A stopped car cannot wait for the pedestrian it is itself
          // blocking. Slip around its nearest bumper, then resume the path.
          if(walk&&b.v<.16&&Math.abs(dir)>.25){
            const end=Math.sign(u||1)*(length+.68);
            m.detour=clamp((u-end)/dir+(m.walkShift||0),-length-1,length+1);
            m.detourUntil=time+3.1;
          }
          v=0;break;
        }
      }
    }
    if(walk&&m.detour!=null){
      if(time>m.detourUntil)m.detour=0;
      const diff=m.detour-(m.walkShift||0);
      m.walkShift=(m.walkShift||0)+clamp(diff,-dt*1.35,dt*1.35);
      if(!m.detour&&Math.abs(m.walkShift)<.001)m.detour=null;
    }
    if(path&&m.seg.pedSignals){
      for(const ps of m.seg.pedSignals){
        if(signalPhase(time,ps.signal)>=14&&m.s<=ps.stopAt+.35){
          const rem=ps.stopAt-m.s;
          v=rem<=.08?0:Math.min(v,Math.max(0,rem)*2.2);
          break;
        }
      }
    }
    let servingEnd=false;
    if(m.type==='bus'||rail){
      let seg=m.seg,d=-m.s;
      stops: for(let i=0;i<96&&seg&&d<(rail?240:105)&&!(time<m.until);i++){
        for(const stop of seg.stops||[]){
          const stopIndex=seg.stops.indexOf(stop);
          const services=seg.stopRoutes?.[stopIndex];
          if(m.route&&services&&!services.includes(m.route.id))continue;
          if(m.wakeStop&&seg.stopIds[stopIndex]!==m.wakeStop)continue;
          const gap=d+stop;
          const isBus=m.type==='bus';
          if(gap<(isBus?-2.2:-.6)||gap>(rail?240:105)||alreadyServed(m,seg,stopIndex,gap))continue;
          if(seg===m.seg&&seg.e.len-stop<1.5)servingEnd=true;
          if(isBus)m.dock=Math.max(m.dock,clamp(1-gap/28,0,1));
          v=Math.min(v,Math.sqrt(Math.max(0,gap)*(rail?(m.type==='tram'?4.6:3.9):4.6)));
          if(gap<.46&&m.v<(isBus?3.8:2)){
            m.wakeStop=null;m.wakeTravel=0;m.approachTile=null;m.stationId=seg.stopIds?.[stopIndex];m.served=seg;m.servedAt=stop;m.station=seg.stopNames?.[stopIndex];
            m.arrival=time;m.sinceStop=0;m.side=this.platformSide(m);
            m.v=0;m.until=time+(rail?9+m.seed%4:7);break stops;
          }
        }
        d+=seg.e.len;seg=this.next(seg,m.seed,m.route);
      }
      // Keep the last platform accessible when the mapped service ends
      // just beyond it. Check again as neighbouring tiles arrive.
      const surface=m.type==='bus'||m.type==='tram';
      const terminal=m.route?.terminal&&m.stationId===m.route.terminal;
      if(surface&&m.riding&&m.route&&m.until>time&&!terminal&&
        (m.checkedArrival!==m.arrival||m.checkedRevision!==this.revision)){
        m.checkedArrival=m.arrival;m.checkedRevision=this.revision;
        m.emptyLoop=emptyLoop(this,m);
      }
      if(surface&&m.riding&&!terminal){
        const stranded=!servingEnd&&!(m.until>time&&!m.lineEnd)&&m.v<.05&&m.seg.e.len-m.s<2&&!this.next(m.seg,m.seed,m.route);
        if(stranded){
          m.endSince??=time;
          if(time-m.endSince>3&&!m.lineEnd){
            m.lineEnd=true;m.station='Конец доступного участка';m.arrival=time;m.side=this.platformSide(m);
          }
        }else{m.endSince=null;m.lineEnd=false;}
      }
      if(m.riding&&(m.lineEnd||m.until>time&&(terminal||m.emptyLoop))){
        // The rails often run on to a siding well beyond the last platform.
        m.until=Math.max(m.until||0,time+2);
      }else if(m.riding&&m.until>time&&m.until-time<2){
        let path=m.seg,remaining=path.e.len-m.s;
        for(let i=0;i<32&&remaining<90;i++){
          const next=this.next(path,m.seed,m.route);
          if(!next){
            if(!upcoming(this,m,92))m.until=time+2;
            break;
          }
          remaining+=next.e.len;path=next;
        }
      }
      if(time<m.until){v=0;m.dock=1;}
      else if(surface&&terminal&&!m.riding)return false;
    }
    if(road) {
      const base=this.elevation(m.seg,m.s,m.x,m.y);
      // Look through short edges before braking. Once the front bumper
      // crosses the stop line, clear the intersection even on amber.
      let signalHold=false,ahead=m.seg,remain=f.len-m.s,stopLine=Infinity,seenBox=null;
      const halfLen=m.type==='bus'?5.2:m.type==='scooter'?.75:2.32;
      const lookahead=Math.max(42,m.v*m.v/8+26);
      m.nearJunction=!!m.cross;
      for(let n=0;n<40&&(n===0||remain-ahead.e.len<lookahead);n++){
        if(ahead.roadSignals){
          const segStart=remain-ahead.e.len;
          for(const rs of ahead.roadSignals){
            const d=segStart+rs.at;
            if(d>=lookahead)break;
            const margin=rs.margin+halfLen;
            if(d<=margin-1)continue;
            const phase=signalPhase(time,rs.signal);
            const red=phase>=17||phase>=14&&d-margin>m.v*.8;
            if(red){
              const gap=Math.max(0,d-margin);
              if(gap<stopLine){
                stopLine=gap;
                if(d<=margin+1)signalHold=true;
              }
              break;
            }
          }
        }
        if(remain>=lookahead)break;
        const next=this.next(ahead,m.seed,m.route);
        const box=next&&ahead.junction;
        const margin=(box?box.radius:2.9)+halfLen;
        const phase=ahead.signal==null?0:signalPhase(time,ahead.signal);
        const red=phase>=17||phase>=14&&remain-margin>m.v*.8;
        if(red&&(!m.cross||m.cross.id!==box?.id)&&remain<=margin+1)signalHold=true;
        if(box){
          seenBox=box.id;
          stopLine=Math.min(stopLine,approach(this,m,ahead,next,remain,red,time,lanePoint));
        }else if(red&&remain>margin-1){
          stopLine=Math.min(stopLine,Math.max(0,remain-margin));
        }
        if(!next)break;
        if(next.offroad)v=Math.min(v,Math.sqrt((m.type==='bus'?20:30)+6*remain));
        const dot=next.e.ux*ahead.e.ux+next.e.uy*ahead.e.uy;
        if(dot<.86)v=Math.min(v,Math.sqrt((dot>.42?49:29)+6*remain));
        if(box||stopLine<Infinity)break;
        remain+=next.e.len;ahead=next;
      }
      if(m.request&&m.request.id!==seenBox)m.request=null;
      if(m.seg.offroad)v=Math.min(v,m.type==='bus'?4.5:5.5);
      if(['service','living_street'].includes(m.seg.road.kind))v=Math.min(v,4.2);
      v=follow(this,m,player,base,v,dt,time);
      recover(m,dt,time,signalHold,m.obstructed||stopLine<.5,m.crossObstructed||stopLine<.5);
      if(!signalHold&&m.escapeLeft>0&&stopLine<.5)stopLine=Infinity;
      m.safeStep=Math.min(m.safeStep,stopLine);
      v=Math.min(v,stopLine*1.25,Math.sqrt(8*stopLine));
    }
    // An unloaded neighbour is a temporary end, not a despawn point.
    // A mapped platform can be at the final vertex. Its stop controller
    // must reach the doors, not brake one metre early for a missing tile.
    if(!servingEnd&&(atCut(m.seg)||m.riding)&&!this.next(m.seg,m.seed,m.route)){
      // An invisible background car can leave the simulation at a cut.
      // Otherwise it dams that entire lane until the next chunk loads.
      if(road&&!m.riding&&!m.route&&m.type!=='bus'&&f.len-m.s<8&&
         Math.hypot(m.x-player.x,m.y-player.y)>55&&!this.visible(m.x,m.y,m.z??this.world.height(m.x,m.y),m.type))return false;
      v=Math.min(v,Math.sqrt(12*Math.max(0,f.len-m.s-1)));
    }
    m.braking=road&&(v<m.v-.6||v<.6);
    const prevV=m.v;
    if(cabins[m.type]){
      if(v<m.v-.35||v<.5){
        m.coasting=false;
        m.holdUntil=0;
      }else if(!m.coasting){
        if(v>4&&m.v>=v*.94){
          if(!m.holdUntil){
            m.holdUntil=time+(Math.random()<.35?0:.5+Math.random()*1.9);
          }
          if(time>=m.holdUntil&&m.v>=v*.95){
            m.coasting=true;
            m.holdUntil=0;
            m.coastUntil=time+1.1+Math.random()*3.6;
            m.coastMin=.86+Math.random()*.08;
          }
        }else{
          m.holdUntil=0;
        }
      }else if(time>=(m.coastUntil||0)||m.v<=v*(m.coastMin||.87)||v-m.v>2.0){
        m.coasting=false;
      }
      if(m.coasting){
        const drag=rail?(m.type==='tram'?.16:.11):.28;
        m.v=Math.min(v,Math.max(0,m.v-dt*drag));
      }else{
        const accel=rail?(m.type==='tram'?(m.v<7?2.35:1.55):(m.v<6?2.12:1.32)):road&&m.type!=='bus'?(m.cross?5.15:4.1):m.cross?3.2:2.7;
        m.v=clamp(v,m.v-dt*9,m.v+dt*accel);
      }
      if(dt&&m.safeStep<m.v*dt)m.v=m.safeStep/dt;
      if(m.v<.08&&v<.08)m.throttle=0;
      else if(v<prevV-.35||m.braking)m.throttle=-clamp((prevV-v)/3.5,.25,1);
      else if(!m.coasting&&v>prevV+.12)m.throttle=clamp((v-prevV)/2.5,.35,1);
      else if(!m.coasting&&m.holdUntil>time)m.throttle=.25;
      else m.throttle=0;
    }else{
      m.v=clamp(v,m.v-dt*9,m.v+dt*(rail?(m.v<6?2.12:1.32):road&&m.type!=='bus'?(m.cross?5.15:4.1):m.cross?3.2:2.7));if(dt&&m.safeStep<m.v*dt)m.v=m.safeStep/dt;
    }
    if(m.escapeLeft>0)m.escapeLeft=Math.max(0,m.escapeLeft-m.v*dt);
    if(m.cross)progressThroughJunction(m,dt,time);
    if(m.sinceStop!=null)m.sinceStop+=m.v*dt;
    if(m.wakeStop){
      m.wakeTravel=(m.wakeTravel||0)+m.v*dt;
      if(m.wakeTravel>(m.type==='bus'?240:320)){m.wakeStop=null;m.wakeTravel=0;}
    }
    m.s+=m.v*dt;m.phase+=dt*m.v*5.36;
    for(let n=0;m.s>m.seg.e.len&&n<16;n++){
      m.s-=m.seg.e.len;
      const after=this.next(m.seg,m.seed,m.route);
      if(!after){
        if(m.seg.kind==='road'&&!atCut(m.seg)&&!this.atUnloadedCut(m.seg)){
          const uturn=!m.route&&(this.network.get(m.seg.v)||[]).find(v=>v.kind==='road'&&!v.road.transitOnly&&v.v===m.seg.u);
          if(uturn){
            m.previous=null;m.seg=uturn;m.s=Math.min(m.s,uturn.e.len);m.v=Math.min(m.v,2.5);
            m.cross=m.request=null;m.deadEnd=0;continue;
          }
          if(!m.riding){
            m.deadEnd=(m.deadEnd||0)+dt;
            if(m.deadEnd>3)return false;
          }
        }
        if(!atCut(m.seg)&&!m.riding&&(walk||!this.visible(m.x,m.y,m.z,m.type)))return false;
        m.s=m.seg.e.len;m.v=0;break;
      }
      m.deadEnd=0;
      if(m.seg.offroad)m.s+=m.seg.target.s;
      if(m.seg.kind==='road'&&after.kind==='road'&&m.type!=='bus'&&m.type!=='scooter'){
        const oldCount=lanes(m.seg).count,newCount=lanes(after).count;
        const oldLane=m.lane??((m.seed>>>9)%oldCount);
        if(newCount>oldCount&&after.fast&&Math.cos(after.e.angle-m.seg.e.angle)>.94)
          m.widenUntil=time+14;
        else if(newCount<oldCount)m.widenUntil=0;
        const newLane=Math.min(newCount-1,oldLane);
        if(newLane!==oldLane&&Math.cos(after.e.angle-m.seg.e.angle)>.8){
          const oldOff=travelOffset(m.seg,m.seed,oldLane)+(m.shift||0);
          const newOff=travelOffset(after,m.seed,newLane);
          m.lane=newLane;
          const rem=clamp(oldOff-newOff,-7,7);
          m.merge=null;
          if(Math.abs(rem)>.05){
            m.drift={from:rem,t:0,seconds:Math.max(2.8,Math.abs(rem)/.85)};
            m.shift=rem;
            if(Math.abs(rem)>.8)m.blink=Math.sign(rem);
          }else{m.drift=null;m.shift=0;m.blink=0;}
        }
      }
      m.previous=m.seg;m.seg=after;
    }
    const {e}=m.seg,next=this.next(m.seg,m.seed,m.route);
    let laneSeed=m.seed;
    if(road){
      const {count,usable}=lanes(m.seg);
      if(m.type!=='bus'&&m.lane==null)m.lane=(m.seed>>>9)%count;
      if(m.lane!=null)m.lane=Math.min(count-1,m.lane);
      if(m.type==='bus')laneSeed=0;
      else if(m.lane!=null)laneSeed=m.lane*512;
      const curb=clamp(usable/2-1.43-(travelOffset(m.seg,0)-m.seg.offset+(m.seg.road.oneway?0:Math.min(1.72,usable*.236))),0,1.45);
      // Sideways velocity scales with forward travel, including the first
      // frames after the doors shut. A stationary bus never pivots.
      const lateral=dt*Math.min(.65,m.v*.11);
      m.curb=(m.curb||0)+clamp(curb*m.dock-(m.curb||0),-lateral,lateral);
    }
    let [x,y]=lanePoint(m.seg,m.s,m.previous,next,laneSeed,road?(m.type==='bus'?0:m.lane):null);
    const shift=(m.walkShift||0)+(m.shift||0)+(m.curb||0)+(m.filter||0);
    x+=shift*e.uy;y-=shift*e.ux;
    const latV=Math.abs(m.latVel||0);
    const steering=clamp(Math.atan2(latV,Math.max(5,m.v)),0,.22);
    const target=m.backing||m.filter||road&&!m.v&&m.shift?e.angle:m.shift&&latV>.01?e.angle+Math.sign(m.latVel||m.shift)*steering:
      Math.hypot(y-m.y,x-m.x)>.001?Math.atan2(y-m.y,x-m.x):m.angle;
    const delta=Math.atan2(Math.sin(target-m.angle),Math.cos(target-m.angle));
    // Even if the fitted lane or curb normal changes, a bus can only
    // steer through an arc. Limit yaw to a 6.5 m minimum turning radius.
    const turn=delta*(1.-Math.exp(-dt*(walk?8:11)));
    if(m.type==='bus'){
      const limit=m.v*dt/6.5;
      m.angle+=clamp(turn,-limit,limit);
      if(!limit){x=m.x;y=m.y;}
    }else m.angle+=turn;
    m.x=x;m.y=y;
    const range=cabins[m.type]?690:path?180:[270,365,450][this.world.settings?.quality??2];
    if(!m.riding&&(!m.seg.t.ready||Math.hypot(player.x-x,player.y-y)>range&&
       (!this.visible(x,y,m.z,m.type)||Math.hypot(player.x-x,player.y-y)>range+85)))return false;
    const z=m.z=this.elevation(m.seg,m.s,x,y)+(rail?(m.type==='tram'?.082:.202):.03);
    if(!draw)return true;
    const pitch=m.seg.road.underground?0:m.seg.road.bridge?Math.atan2(e.b[2]-e.a[2],e.len):this.slope(x,y,m.angle);
    if(walk)this.showWalker(m,z);
    else{
      if(cabins[m.type])m.cars=[{x,y,z,angle:m.angle,pitch}];
      else this.pool.draw(m.type,x,y,z,m.angle,m.col,1,0,pitch);
      if(rail&&m.type!=='tram'){
        // Sample actual travelled positions so rear cars follow the bends.
        const trail=m.trail??=this.initialTrail(m);
        if(!trail.length||Math.hypot(x-trail[0].x,y-trail[0].y)>.6){
          const d=trail.length?Math.hypot(x-trail[0].x,y-trail[0].y):0;
          for(const pt of trail)pt.d+=d;
          trail.unshift({x,y,z,angle:m.angle,pitch,d:0});
          while(trail.length>2&&trail.at(-2).d>60)trail.pop();
        }
        for(let i=1;i<=3;i++){
          const d=i*(cabins[m.type].length+.45)-Math.hypot(x-trail[0].x,y-trail[0].y),j=trail.findIndex(p=>p.d>=d);
          if(j<1)break;
          const a=trail[j-1],b=trail[j],f=(d-a.d)/(b.d-a.d);
          const turn=Math.atan2(Math.sin(b.angle-a.angle),Math.cos(b.angle-a.angle));
          m.cars.push({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f,z:a.z+(b.z-a.z)*f,
            angle:a.angle+turn*f,pitch:a.pitch+(b.pitch-a.pitch)*f});
        }
      }
      if(cabins[m.type])this.drawConsist(m,time);
      if(m.blink&&Math.floor(time*2.9)%2===0){
        const c=Math.cos(m.angle),s=Math.sin(m.angle);
        const length=m.type==='hatch'?2:['estate','van','suv'].includes(m.type)?2.4:2.22;
        for(const l of [-length,length])this.pool.draw('indicator',x+c*l-s*.79*m.blink,y+s*l+c*.79*m.blink,
          z+.71+l*Math.sin(pitch),m.angle,0xffffff);
      }
      if(m.braking&&m.type!=='scooter'){
        const bus=m.type==='bus';
        const l=bus?5.31:m.type==='hatch'?1.993:['van','estate','suv'].includes(m.type)?2.378:2.198;
        this.pool.draw(bus?'busBrakes':'brakes',x-l*Math.cos(pitch)*Math.cos(m.angle),y-l*Math.cos(pitch)*Math.sin(m.angle),
          z-l*Math.sin(pitch),m.angle,0xffffff,1,0,pitch);
      }
    }
    const sh=this.obj;
    sh.position.set(x,z+.04,-y);sh.rotation.set(0,m.angle,pitch,'YXZ');
    const small=m.type==='scooter';
    sh.scale.set(small?1.86:walk?.49:rail?12:m.type==='bus'?10:4.54,1,small?.54:walk?.58:rail?2.54:1.98);
    sh.updateMatrix();this.shadow.setMatrixAt(this.shadow.count++,sh.matrix);
    return true;
  }
  slope(x,y,a){
    const c=Math.cos(a)*1.48,s=Math.sin(a)*1.48;
    return Math.atan2(this.world.height(x+c,y+s)-this.world.height(x-c,y-s),2.96);
  }
  update(dt,time,player) {
    const {x,y}=player,q=this.world.settings.quality;
    const pool=this.pool;
    const camera=this.world.view.camera;
    if(camera&&this.started){
      camera.updateMatrixWorld();
      this.frustum??=new THREE.Frustum();this.sphere??=new THREE.Sphere();
      this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
    }
    pool.begin();this.displays.begin();this.shadow.count=0;
    const range=[127,215,289][q];
    if(this.revision!==this.world.revision){
      this.link();
    }
    if(this.world.settings.life) {
      const density=this.world.settings.traffic??1;
      if(this.density!==density){
        this.density=density;this.lastPlan=-10;
      }
      const carLimit=Math.round([40,74,114][q]*density);
      let cars=this.movers.filter(m=>m.seg.kind==='road'&&m.type!=='bus').length;
      if(cars>carLimit)this.movers=this.movers.filter(m=>{
        if(cars<=carLimit||m.seg.kind!=='road'||m.type==='bus'||this.visible(m.x,m.y,m.z,m.type))return true;
        cars--;this.used.delete(m.seed);return false;
      });
      // Retire stranded background services once the boundary is known to
      // be a dead end. Otherwise an entire line queues behind one train.
      for(let i=this.movers.length-1;i>=0;i--){
        const m=this.movers[i];
        if(m.remote||!isTrain(m.type)||m.v>.05||m.until>time||this.next(m.seg,m.seed,m.route)){
          m.blockedSince=null;continue;
        }
        m.blockedSince??=time;
        if(!m.riding&&time-m.blockedSince>6&&!this.visible(m.x,m.y,m.z,m.type)){
          this.used.delete(m.seed);this.movers.splice(i,1);
        }
      }
      const driving=player.mode==='drive'||player.riding;
      if(!this.started||time-this.lastPlan>(driving?.72:1.16)){this.plan(x,y,q,driving,time);this.lastPlan=time;this.started=true;}
      if(time>=(this.nextDispatch||0)){
        dispatch(this,time,x,y);this.nextDispatch=time+1;
      }
      this.crowds??=new Crowds();
      this.crowds.prepare(this,player);
      const steps=Math.max(1,Math.ceil(dt/.08));
      for(let step=1;step<=steps;step++){
        indexTraffic(this);
        for(let i=this.movers.length-1;i>=0;i--){
          const m=this.movers[i];
          if(!this.advance(m,dt/steps,player,time-dt*(1-step/steps),step===steps)){
            this.used.delete(m.seed);this.movers.splice(i,1);
          }
        }
      }
      this.crowds.draw(this,time);
      this.stationWalkers?.(this,time,player);
    }
    for(const t of this.world.tiles.values()) {
      if(!t.ready||t.dist>range)continue;
      const parked=t.data.environment.parked_cars;
      for(let i=0;i<parked.length;i++){
        const car=parked[i];
        const cx=car.x_m,cy=car.y_m,a=car.yaw_rad;
        if(Math.hypot(cx-x,cy-y)>range)continue;
        const key=Math.abs(Math.round(cx*10)*31+Math.round(cy*10));
        const type=key%7===0?'suv':key%4===0?'hatch':key%11===0?'van':'sedan';
        if(car.slope===undefined)car.slope=this.slope(cx,cy,a);
        pool.draw(type,cx,cy,t.sample(cx,cy)+.025,a,car.color,1,0,car.slope);
      }
    }
    const uniforms=this.world.view.uniforms;
    const lit=this.world.settings.life&&uniforms.night.value>.025;
    const visible=lit?this.movers.filter(m=>m.seg.kind==='road'&&Number.isFinite(m.z))
      .sort((a,b)=>(a.x-x)**2+(a.y-y)**2-(b.x-x)**2-(b.y-y)**2):[];
    uniforms.headlights.value.forEach((v,i)=>{
      const m=visible[i];
      if(!m||Math.hypot(m.x-x,m.y-y)>68){v.y=-1e5;return;}
      const l=m.type==='scooter'?.7:m.type==='bus'?5.1:2.08;
      uniforms.beamScale.value[i]=m.type==='scooter'?.56:1;
      v.set(m.x+l*Math.cos(m.angle),m.z+(m.type==='scooter'?1:.7),-m.y-l*Math.sin(m.angle),m.angle);
    });
    this.shadow.instanceMatrix.needsUpdate=true;
    pool.end();this.displays.end();
    this.birds?.update(dt,time,player,player.sound,!!this.world.view.uniforms.belowGround?.value);
  }
}

