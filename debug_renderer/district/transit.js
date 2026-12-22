import {movementAxes} from './touch.js';
import {escalator} from './escalator.js';
import {stationPlan,startStation,platformAccess,stationMenu,stationDestinations,platformLanding} from './station.js';
import {homeDoor,enterHome} from './interior.js';
import * as THREE from '../vendor/three.js';
import {Batch,K,edge,closest,clamp,inside} from './geometry.js';
import {geometry,texture} from './render.js';
import {Labels} from './ground.js';
import {axes} from './roofs.js';
import {cabins,localPoint,worldPoint,doorAt,metroHalls} from './carriages.js';

import {routeMenu,itinerary} from './journey.js';

import {board,serviceName as service,upcoming,nearbyServices} from './timetable.js';
const distance=(p,q)=>Math.hypot(p.x-q.x,p.y-q.y);
const yaw=a=>a-Math.PI/2;
const SEAT_YAW_LIMIT=150*Math.PI/180;
const near=(items,p,max=Infinity)=>items.reduce((best,q)=>{
  const d=distance(p,q);
  return d<max&&(!best||d<distance(p,best))?q:best;
},null);

// Train meshes and walking surfaces share a line's real-world XY and local depth.
function tunnels(view,envs){
  const g=new Batch(),mouth=new Batch(),labels=new Labels();
  const tracks=envs.flatMap(e=>e.railways.filter(r=>r.underground));
  const halls=metroHalls(envs);

  for(const h of halls){
    const {angle,stop,island,z}=h;
    if(!island||island.first)for(const gate of h.gates){
      const start=island?6:.95;
      const foot=worldPoint(gate,start,0),end=worldPoint(gate,start+10,0),e=edge([gate.x,gate.y],[end.x,end.y]);
      escalator(mouth,edge([foot.x,foot.y,gate.z],[end.x,end.y,gate.z+10/2.12]));
      mouth.wallBox(e,start/2,0,gate.z-.06,start,2.9,.12,0xbfb9af,K.concrete);
      for(const side of [-1,1]){
        const v=side*1.41;
        mouth.wallBox(e,e.len/2,v,gate.z+3.46,e.len,.14,7,0xa7aeb3,K.concrete);
      }
      mouth.wallBox(e,.3,0,gate.z+3.1,.38,2.95,.11,0xfff1de,K.light);
    }
    const e=edge([stop.x-52*Math.cos(angle),stop.y-52*Math.sin(angle)],
                 [stop.x+52*Math.cos(angle),stop.y+52*Math.sin(angle)]);
    const box=(u,v,h,l,w,d,color,k=K.concrete)=>g.wallBox(e,u,v,z+h,l,w,d,color,k);
    if(island){
      // The platform is between the tracks. Close the far side of each bore
      // while keeping the full length of both boarding edges unobstructed.
      box(52,-2.86,3.54,107,.24,7.8,0x596068);
      box(52,-2.71,2.38,106,.1,.38,0x176c88);
      const plate=labels.get(stop.name||'Метро','#194c68','#ffffff','stop','М');
      for(let u=0;u<=104;u+=4){
        box(u,-2.69,3.48,.13,.14,7.6,0x818589,K.metal);
        box(u,-2.54,1,.25,.32,.52,0x282e34,K.metal);
        if(plate&&u%8===4)g.panel(e,u,-2.62,z+2.42,4.12,.84,0xffffff,K.sign,plate);
      }
      box(52,-1.5,-.35,108,8,.35,0x25272a);
      if(island.first){
        const ia=island.angle,w=island.half;
        const ie=edge([island.x-52*Math.cos(ia),island.y-52*Math.sin(ia)],
                      [island.x+52*Math.cos(ia),island.y+52*Math.sin(ia)]);
        const ibox=(u,v,h,l,ww,d,color,k=K.concrete)=>g.wallBox(ie,u,v,z+h,l,ww,d,color,k);
        // Single island platform deck + yellow safety lines on both sides
        ibox(52,0,.49,104,w*2,1.08,0xbfb9af);
        for(const s of [-1,1])ibox(52,s*Math.max(.35,w-.16),1.045,104,.19,.04,0xffcb49);
        // Overhead ceiling slab & lighting spanning both bores
        ibox(52,0,7.52,110,w*2+12,.32,0x777e81);
        for(let i=1;i<104;i+=3){
          ibox(i,0,7.21,.22,w*2+11,.25,0x52585c,K.metal);
          ibox(i,0,7.06,.92,Math.min(3,w*1.6),.12,0xfff0cc,K.light);
        }
        // Adaptive pillars & benches only when the platform is wide enough
        const sign=labels.get('Выход ↑','#186755','#ffffff','stop','↑');
        for(const gate of h.gates){
          const pt=v=>worldPoint(gate,0,v);
          const cross=edge([pt(-1.3).x,pt(-1.3).y],[pt(1.3).x,pt(1.3).y]);
          if(sign)g.panel(cross,1.3,0,z+3.63,2.6,.66,0xffffff,K.sign,sign);
        }
        const uv=labels.get(stop.name||'Метро','#155471','#ffffff','stop','М');
        const rows=w>=3.2?[-(w-1.35),w-1.35]:w>=2.2?[0]:[];
        for(const rv of rows){
          for(let i=2;i<104;i+=5){
            if(near(h.gates,{x:ie.at(i,rv)[0],y:ie.at(i,rv)[1]},2.8))continue;
            if(i!==52)ibox(i,rv,4.2,.44,.51,6.3,0xd7d1c3);
            if(uv&&(i-2)%15===0){
              ibox(i,rv,3.57,4.92,.14,1.01,0x163448,K.metal);
              g.panel(ie,i,rv-.09,z+3.57,4.88,.97,0xffffff,K.sign,[uv[2],uv[1],uv[0],uv[3]]);
              g.panel(ie,i,rv+.09,z+3.57,4.88,.97,0xffffff,K.sign,uv);
            }
          }
          if(w>=2.2)for(let i=10;i<104;i+=20){
            if(near(h.gates,{x:ie.at(i,rv)[0],y:ie.at(i,rv)[1]},3.7))continue;
            ibox(i,rv,1.51,2.7,.53,.13,0x925c3c,K.wood);
            ibox(i,rv+.24,1.82,2.7,.09,.61,0xaf8056,K.wood);
            for(const d of [-1,1])ibox(i+d,rv,1.25,.12,.43,.48,0x363f47,K.metal);
          }
        }
        for(let i=2;i<104;i+=5){
          ibox(i,0,5.42,4.78,.26,.1,0xfff7dc,K.light);
          ibox(i,0,1.04,.05,w*2-.4,.02,0x666465);
        }
      }
      continue;
    }else{
      const parallel=halls.some(h=>h.z===z&&h.stop!==stop&&Math.abs(Math.cos(h.angle-angle))>.93&&
        Math.abs(localPoint({angle,...stop},h.stop).u)<42&&localPoint({angle,...stop},h.stop).v< -1&&
        localPoint({angle,...stop},h.stop).v> -13);
      if(!parallel){
        box(52,-3.18,3,109,.34,6.6,0x899498);
        box(52,-2.95,2.4,109,.14,.53,0x186587);
        const plate=labels.get(stop.name||'Метро','#194c68','#ffffff','stop','М');
        for(let i=4;i<104;i+=8){
          box(i,-2.98,3,.18,.24,6.1,0xced3ca,K.metal);
          box(i,-2.67,4.68,4.6,.19,.12,0xfff0cc,K.light);
          if(plate)g.panel(e,i,-2.78,z+2.42,4.12,.84,0xffffff,K.sign,plate);
        }
      }
      box(52,3.8,.49,104,4.24,1.08,0xbfb9af);
      const sign=labels.get('Выход ↑','#186755','#ffffff','stop','↑');
      let last=0;
      for(const u of [...h.gates.map(g=>52+localPoint(h,g).u),105.5]){
        const len=u-1.5-last;
        box(last+len/2,5.92,3.1,len,.16,5.9,0xcac5bb);
        box(last+len/2,5.81,3.58,len,.1,.54,0x236786);
        if(sign&&u<104)g.panel(e,u,5.72,z+3.55,3,.67,0xffffff,K.sign,[sign[2],sign[1],sign[0],sign[3]]);
        last=u+1.5;
      }
    }
    box(52,1.98,1.045,104,.19,.04,0xffcb49);
    box(52,-5,5.96,110,23,.32,0x777e81);
    box(52,-5,-.35,110,23,.35,0x25272a);
    for(let i=1;i<104;i+=3){
      box(i,-4,5.68,.22,19,.25,0x52585c,K.metal);
      box(i,-1.3,5.52,.92,.29,.12,0xfff0cc,K.light);
    }
    for(let i=10;i<104;i+=20){
      if(near(h.gates,{x:e.at(i,4.52)[0],y:e.at(i,4.52)[1]},3.7))continue;
      box(i,4.52,1.51,2.7,.53,.13,0x925c3c,K.wood);
      box(i,4.76,1.82,2.7,.09,.61,0xaf8056,K.wood);
      for(const d of [-1,1])box(i+d,4.53,1.25,.12,.43,.48,0x363f47,K.metal);
    }
    const uv=labels.get(stop.name||'Метро','#155471','#ffffff','stop','М');
    for(let i=2;i<104;i+=5){
      if(near(h.gates,{x:e.at(i,4.92)[0],y:e.at(i,4.92)[1]},2.5))continue;
      if(i!==52)box(i,4.92,3.3,.44,.51,4.55,0xd7d1c3);
      box(i,2.52,5.42,4.78,.26,.1,0xfff7dc,K.light);
      box(i,3.75,1.04,.05,4,.02,0x666465);
      if(uv&&(i-2)%15===0){
        box(i,4.61,3.57,4.92,.1,1.01,0x163448,K.metal);
        g.panel(e,i,4.55,z+3.57,4.88,.97,0xffffff,K.sign,[uv[2],uv[1],uv[0],uv[3]]);
      }
    }
  }
  for(const r of tracks)for(let i=1;i<r.coords_m.length;i++){
    const z=r.trackZ,e=edge(r.coords_m[i-1],r.coords_m[i]),n=Math.ceil(e.len/6);
    for(const d of [-.76,.76])g.beam(e.at(0,d,z+.14),e.at(e.len,d,z+.14),.12,.13,0x909497,K.metal);
    for(let j=0;j<n;j++){
      const l=e.len/n,u=(j+.5)*l,[x,y]=e.at(u);
      g.wallBox(e,u,0,z-.12,l+.12,5.9,.26,0x363937,K.concrete);
      if(halls.some(h=>h.z===z&&distance(h.stop,{x,y})<53))continue;
      for(let k=0;k<8;k++){
        const pt=(a,b)=>e.at(a,3.04*Math.cos(b),z+2.42+3.06*Math.sin(b));
        const a=k*Math.PI/4,b=a+Math.PI/4;
        g.quad(pt(u-l/2-.45,a),pt(u+l/2+.45,a),pt(u+l/2+.45,b),pt(u-l/2-.45,b),k%2?0x393e42:0x303338,K.concrete);
      }
      g.wallBox(e,u,2.61,z+2.91,l*.61,.14,.12,0xffefbf,K.light);
    }
  }
  if(!g.i)return;
  const image=labels.result(),map=image&&texture(image);
  const mesh=new THREE.Mesh(geometry(g.result()),view.makeMaterial(null,map));
  const mouths=mouth.i?new THREE.Mesh(geometry(mouth.result()),mesh.material):null;
  if(mouths)view.scene.add(mouths);
  view.scene.add(mesh);
  return {halls,mesh,mouths,dispose(){mouths?.removeFromParent();mouths?.geometry.dispose();mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose();map?.dispose();image?.close();}};
}

// One small batch for all platform entrances in the adjacent tiles.
function platformSigns(view,platforms,world){
  const g=new Batch(256);
  for(const pl of platforms){
    const q=pl.gate;
    if(!q)continue;
    const z=world.floor(q.x,q.y);
    const e=edge([q.x,q.y],[q.x+Math.cos(q.angle),q.y+Math.sin(q.angle)]);
    const box=(u,v,h,l,w,d,c,k=K.metal)=>g.wallBox(e,u,v,z+h,l,w,d,c,k);
    box(.43,0,1.25,.1,2.67,2.58,0x243b43);
    for(const dir of [-1,1]){
      box(.33,dir*1.28,1.3,.24,.13,2.64,0xd4d8d5);
      box(.36,dir*.61,1.21,.06,1.13,2.28,0x465f67,K.pane);
      box(.28,dir*.61,1.08,.1,1.15,.095,0xf7ba4f);
    }
    box(.27,0,2.61,.36,2.72,.44,0x117255);
    box(.077,0,2.6,.035,.063,.27,0xeaffee,K.light);
    for(const v of [-.12,.12])g.beam(e.at(.077,0,z+2.74),e.at(.077,v,z+2.62),.045,.049,0xeaffee,K.light);
  }
  if(!g.i)return;
  const mesh=new THREE.Mesh(geometry(g.result()),view.makeMaterial(null,null));
  view.scene.add(mesh);
  return ()=>{mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose();};
}

export class Passenger {
  constructor(game){
    this.game=game;this.p=game.player;this.hint=document.getElementById('transit');
    this.envs=[];this.revision=-1;
  }
  refresh(){
    const {world,view}=this.game;
    if(this.revision!==world.revision){
      this.revision=world.revision;this.surfacePlan=null;
      this.envs=[...world.tiles.values()].filter(t=>t.ready).map(t=>t.data.environment);
      this.arms=this.envs.flatMap(e=>e.bridges.filter(b=>b.station_arm).map(b=>{
        const pt=a=>[a.x_m,a.y_m,a.deck_z_m];
        return {...edge(pt(b.profile[0]),pt(b.profile.at(-1))),station:b.station};
      }));
      this.portals=this.envs.flatMap(e=>e.portals||[]);
      this.platforms=this.envs.flatMap(e=>e.platforms).map(p=>{
        const b=axes(p.polygon_m);
        return b&&{...b,...p};
      }).filter(Boolean);
      const buildings=[...world.tiles.values()].flatMap(t=>t.ready?t.data.buildings.filter(b=>b.station):[]);
      const railPlats=this.platforms.filter(pl=>['rail','light_rail','subway'].includes(pl.mode));
      for(const pl of railPlats){
        pl.gate=platformAccess(pl,buildings);
      }
      for(const pl of railPlats){
        if(pl.gate)continue;
        if(pl.id&&railPlats.some(other=>other.gate&&other.id===pl.id))continue;
        const ext=near(this.portals.filter(q=>q.mode!=='subway'&&q.mode!=='underpass'&&(!pl.name||q.name?.toLowerCase()===pl.name.toLowerCase())),pl,350);
        const pts=[-.37,.37,-.24,.24,0].map(t=>worldPoint(pl,t*pl.w,0)).filter(p=>inside(p.x,p.y,pl.polygon_m));
        const start=ext?pts.sort((a,b)=>distance(a,ext)-distance(b,ext))[0]:pts[0];
        if(start){
          const u=localPoint(pl,start).u;
          pl.gate={x:start.x,y:start.y,angle:ext?Math.atan2(ext.y-start.y,ext.x-start.x):pl.angle+(u<0?Math.PI:0),station:pl.name};
        }
      }
      this.disposeSigns?.();this.disposeSigns=platformSigns(view,this.platforms,world);
      this.metro?.dispose();this.metro=null;
    }
    if(this.below&&!this.metro){
      if(this.game.life.revision!==world.revision)this.game.life.link();
      this.metro=tunnels(view,this.envs);
      if(this.metro?.mouths)this.metro.mouths.visible=!this.interior;
    }
  }
  reset(){
    if(this.ride){this.ride.playerSeat=null;this.ride.riding=false;this.p.sound?.cancelAnnouncement();}
    this.departure=this.spokenStop=null;
    this.ride=this.hall=this.origin=this.seat=this.portal=this.sitAnim=null;
    this.surfacePlan=this.stationLatch=null;
    this.p.roll=0;
    this.interior?.dispose();this.interior=null;this.cam=0;this.stops=[];this.escalator=0;
    this.below=false;this.metro?.dispose();this.metro=null;
    this.hint.hidden=true;
  }
  show(text){
    this.hint.hidden=!text;
    if(this.game.settings?.touch&&text)text=text.replace(/E · Меню/g,'Меню');
    if(this.hint.textContent!==text)this.hint.textContent=text;
  }
  pose(x,y,z,angle,height=1.63,dt=.016){
    const p=this.p;
    p.x=x;p.y=y;p.z=z;p.eye=z+height;p.alt=height;
    if(angle!=null){p.yaw=yaw(angle);p.pitch=-.065;p.mount.reset(p.yaw,p.pitch);}
    if(p.mode==='body')p.mount.update(clamp(dt,.008,.05),p.yaw,p.pitch,0,0,false,false);
    p.syncCamera(0);
  }
  outside(portal=this.origin){
    const p=this.p;
    const {world}=this.game;
    if(!portal)return;
    const frame={...portal,angle:portal.yaw_rad};
    for(const d of [1.85,2.7,1.15,3.8])for(const u of [0,-1.25,1.25]){
      const {x,y}=worldPoint(frame,u,d);
      if(!world.ready(x,y)||world.space.buildingAt(x,y,world.floor(x,y)+1,.36))continue;
      this.reset();
      this.stationLatch=portal;
      p.place(x,y,portal.yaw_rad-Math.PI,-.06,1.68,p.mode);
      this.didTransfer();
      return;
    }
    this.toStreet(portal);
  }
  toStreet(target=this.hall){
    const g=this.game,p=this.p;
    const q=g.world.locate(target.x,target.y,'walk');
    if(!g.world.ready(q.x,q.y)){g.notify('Улица ещё не загружена');return;}
    this.reset();
    p.place(q.x,q.y,q.yaw||0,-.06,1.68,p.mode);
    this.stationLatch={x:q.x,y:q.y};
    this.didTransfer();
    g.close();
  }
  didTransfer(){
    const g=this.game;
    g.world.recheck=true;g.lastHud=-100;
    g.camera.reset();
    if(g.settings.motion)g.camera.onCut();
  }
  land(q){
    this.reset();this.pose(q.x,q.y,this.game.world.floor(q.x,q.y));
  }
  enter(portal){
    if(portal.mode!=='underpass'){
      this.portal=portal;
      this.openStationMenu();
      return;
    }
    const plan=stationPlan(this,portal,null);
    if(!plan||plan.ends.length<2){
      this.show('Загружается другой выход перехода');return;
    }
    this.origin=portal;this.surfacePlan=null;
    startStation(this,plan,plan.ends.find(q=>q.ports?.includes(portal)));
  }
  offerStation(gate){
    const g=this.game;
    if(this.stationLatch||g.modal||g.travelling||!g.hasStarted||g.trailer)return false;
    this.stationLatch=gate;
    this.openStationMenu();
    return true;
  }
  fromPlatform(){
    const p=this.p;
    const arm=this.arms.find(b=>Math.hypot(p.x-b.b[0],p.y-b.b[1])<2&&Math.abs(p.z-b.b[2])<2);
    const pl=arm||this.platforms.find(q=>['rail','light_rail','subway'].includes(q.mode)&&inside(p.x,p.y,q.polygon_m));
    if(!pl){this.surfacePlan=null;return;}
    let plan=this.surfacePlan;
    if(plan?.source!==pl){
      const name=arm?.station||pl.name||pl.gate?.station;
      const exit=near(this.portals.filter(q=>q.mode!=='subway'&&q.mode!=='underpass'&&(!name||q.name?.toLowerCase()===name.toLowerCase())),p,435);
      if(!exit){this.surfacePlan=null;return;}
      plan=this.surfacePlan=stationDestinations(this,exit);
      plan.source=pl;
    }
    const gates=plan.ends.filter(q=>!q.portal&&(!q.pl||q.pl===pl||arm||q.pl.id&&q.pl.id===pl.id));
    const q=near(gates,p);
    if(!q||Math.abs(q.z-p.z)>1.85)return;
    const d=distance(q,p);
    if(d<1.9&&this.offerStation(q))return true;
    const timetable=this.stops.length?' · R · Расписание':'';
    this.show(this.game.settings.touch?'Платформа · Выходы':'Выход с платформы · '+Math.round(d)+' м  ·  E · Меню'+timetable);
    return true;
  }
  // Map walking input into the moving frame without changing the look direction.
  motion(angle){
    const c=Math.cos(angle),s=Math.sin(angle);
    return {u:c*this.dx+s*this.dy,v:s*this.dx-c*this.dy};
  }
  routeMenu(){return routeMenu(this,service(this.ride));}
  canStationMenu(){
    return !this.ride&&!!(this.interior?.plan||this.hall||this.portal||this.surfacePlan);
  }
  stationOptions(){
    if(this.interior?.plan)return this.interior.plan;
    if(this.surfacePlan&&!this.portal&&!this.hall)return this.surfacePlan;
    let h=this.hall,portal=this.portal;
    if(h){
      portal=near(this.portals.filter(a=>a.mode==='subway'&&a.name?.toLowerCase()===h.name?.toLowerCase()),h,510)
        ||near(this.portals.filter(a=>a.mode==='subway'),h,180);
    }else if(portal?.mode==='subway'){
      const {life,world}=this.game;
      if(life.revision!==world.revision)life.link();
      const halls=life.halls||[];
      const stop={x:portal.station_x??portal.x,y:portal.station_y??portal.y};
      h=near(halls.filter(a=>a.name?.toLowerCase()===portal.name?.toLowerCase()),stop,245)||near(halls,stop,100);
    }
    return portal||h?stationDestinations(this,portal,h):null;
  }
  openStationMenu(){
    const g=this.game,{world}=g;
    if(!this.canStationMenu()||g.travelling)return;
    const portal=this.portal;
    const gate=this.hall?near(this.hall.gates,this.p):portal;
    if(gate)this.stationLatch=gate;
    const plan=this.stationOptions();
    if(!plan)return;
    // The entrance and platform often sit on different tiles. Finish the
    // target tile while paused without moving world focus or entering a tunnel.
    const pending=[];
    if(portal&&!this.hall&&!plan.underpass){
      const x=portal.station_x??portal.x,y=portal.station_y??portal.y;
      if(!world.ready(x,y)&&(world.has(x,y)||!world.info.cache_only)){
        const t=world.ensure(Math.floor(x/world.size+.5),Math.floor(y/world.size+.5));
        t.size??=512;t.priority=-950;
        world.pump();
      }
      for(const t of world.tiles.values()){
        if(t.ready||t.failed||t.stalled)continue;
        if(Math.max(Math.abs(x-t.cx*world.size),Math.abs(y-t.cy*world.size))<world.size/2+85)pending.push(t);
      }
    }
    const menu=stationMenu(this,plan,!!pending.length);
    if(!pending.length)return;
    // The usual world update is paused under a menu. Keep polling a 202
    // response and stop as soon as the player dismisses this particular menu.
    const deadline=performance.now()+105000;
    const retry=()=>{
      if(g.modal!=='journey'||!menu?.isConnected||portal!==this.portal)return;
      if(performance.now()<deadline&&pending.some(t=>!t.ready&&!t.failed&&!t.stalled&&world.tiles.get(t.id)===t)){
        world.pump();setTimeout(retry,220);return;
      }
      this.refresh();
      stationMenu(this,this.stationOptions());
    };
    setTimeout(retry,180);
  }
  toPlatform(q,plan){
    const g=this.game,p=this.p;
    if(q.hall){
      this.refresh();
      if(g.life.revision!==g.world.revision)g.life.link();
      const h=g.life.halls.find(a=>a.stop===q.hall.stop||a.stop.id!=null&&a.stop.id===q.hall.stop.id);
      if(!h||!g.world.ready(h.x,h.y)){g.notify('Платформа ещё загружается');return;}
      this.below=true;this.refresh();
      if(!this.metro){this.below=false;g.notify('Нет данных о путях метро');return;}
      this.hall=h;this.origin=plan.origin;this.portal=this.surfacePlan=null;
      this.stops=[];this.stationLatch=null;
      const frame=h.island||h;
      this.pose(frame.x,frame.y,h.z+1.05,frame.angle);
    }else{
      const pos=platformLanding(q,g.world);
      if(!pos){g.notify('Нет безопасного места на этой платформе');return;}
      this.reset();
      p.place(pos.x,pos.y,yaw(pos.angle),-.06,1.68,p.mode);
      this.pose(pos.x,pos.y,pos.z,pos.angle);
      this.stationLatch=pos;
    }
    this.didTransfer();
    g.close();
  }
  cycleCamera(){
    const p=this.p;
    this.cam=((this.cam||0)+1)%3;
    if(this.cam===2&&!this.free)this.free=p.view.camera.position.clone();
    if(this.cam===1){
      this.savedLook=[p.yaw-this.heading,p.pitch];p.yaw=yaw(this.heading);p.pitch=-.22;
    }else if(!this.cam){
      p.yaw=this.heading+this.savedLook[0];p.pitch=this.savedLook[1];p.mount.reset(p.yaw,p.pitch);
    }
    this.game.notify((this.game.settings?.touch?['В салоне','Снаружи','Свободная камера']:['В салоне','Снаружи · мышь вращает камеру','Свободная камера · WASD, Пробел и Shift'])[this.cam]);
  }
  camera(dt,car){
    const p=this.p,cam=p.view.camera;
    p.cameraLens(66);
    cam.rotation.set(p.pitch,p.yaw,0,'YXZ');
    if(this.cam===1){
      const d=this.below?6:14;
      cam.getWorldDirection(cam.position).multiplyScalar(-d);
      cam.position.x+=car.x;cam.position.z-=car.y;cam.position.y+=car.z+2.25;
      if(this.below)cam.position.y=clamp(cam.position.y,car.z+.45,car.z+5.25);
      else cam.position.y=Math.max(cam.position.y,this.game.world.height(cam.position.x,-cam.position.z)+.6);
      this.free=cam.position.clone();
    }else{
      const k=p.keys;
      this.free.x+=this.dx*4;this.free.z-=this.dy*4;
      this.free.y+=dt*10*((k.Space?1:0)-(k.ShiftLeft||k.ShiftRight?1:0));
      const origin=new THREE.Vector3(car.x,car.z+2,-car.y);
      cam.position.copy(this.free.sub(origin).clampLength(0,90).add(origin));
    }
  }
  standUp(animate=true){
    const m=this.ride,c=this.seat;
    if(!m||!m.playerSeat||this.sitAnim?.kind==='stand')return false;
    if(!animate){
      m.playerSeat=null;c.v=0;this.p.pitch=-.12;this.dx=this.dy=0;
      this.sitAnim=null;this.p.roll=0;this.cabin();return true;
    }
    this.sitAnim={
      kind:'stand',t:0,dur:.44,
      from:{u:c.u,v:c.v,h:1.35},
      to:{u:c.u,v:0,h:1.63},
      side:Math.sign(c.v)||1,
    };
    return true;
  }
  clickSeat(x,y,animate=false,fallbackNearest=false){
    if(this.interior?.click)return this.interior.click(x,y);
    const m=this.ride,c=this.seat;
    if(!m||this.cam||!c)return false;
    const spec=cabins[m.type],car=m.cars[c.i];
    if(!car)return false;
    if(m.playerSeat){
      if(!animate){
        m.playerSeat=null;
        c.v=0;
        this.p.pitch=-.12;
        this.dx=this.dy=0;
        this.sitAnim=null;this.p.roll=0;
        this.cabin();
        return true;
      }
      if(this.game.settings?.touch||fallbackNearest)return this.standUp(true);
      if(!this.sitAnim)this.game.notify('Shift · Встать с места');
      return true;
    }
    const camera=this.p.view.camera,cast=new THREE.Raycaster();
    camera.updateMatrixWorld();
    cast.setFromCamera({x,y},camera);
    const frame=new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0,car.angle,car.pitch,'YXZ'));
    frame.setPosition(car.x,car.z,-car.y);
    const ray=cast.ray.applyMatrix4(frame.invert()),box=new THREE.Box3(),hit=new THREE.Vector3();
    let best=3.25,chosen;
    for(const seat of spec.seats){
      const {u,v,forward,width}=seat;
      const test=(a,b,h,l,w,t)=>{
        box.min.set(a-l/2,spec.floor+h-t/2,b-w/2);
        box.max.set(a+l/2,spec.floor+h+t/2,b+w/2);
        if(!ray.intersectBox(box,hit))return;
        const distance=hit.distanceTo(ray.origin);
        if(distance<best){best=distance;chosen=seat;}
      };
      test(u,v,.46,forward?.5:width,forward?width:.51,.25);
      if(forward)test(u-.24,v,.95,.14,width,.86);
      else test(u,v+Math.sign(v)*.21,.75,width,.14,.46);
    }
    if(!chosen&&fallbackNearest){
      let bestDist=2.6;
      for(const seat of spec.seats){
        if(m.occupants?.[c.i]?.[seat.id])continue;
        const d=Math.hypot(seat.u-c.u,seat.v-c.v);
        if(d<bestDist){bestDist=d;chosen=seat;}
      }
      if(!chosen){
        this.game.notify('Подойдите ближе к свободному месту');return false;
      }
    }
    if(!chosen)return false;
    if(m.occupants?.[c.i]?.[chosen.id]){
      this.game.notify('Место занято');return true;
    }
    // The passenger stays centred on the physical seat. Only the viewpoint
    // needs clearance in front of the backrest.
    const {u:seatU,v:seatV}=chosen;
    m.playerSeat={i:c.i,id:chosen.id,hideHead:!this.cam,visible:!animate};
    if(!animate){
      c.u=seatU;c.v=seatV;
      this.p.yaw=yaw(car.angle+chosen.facing);this.p.pitch=-.075;
      this.p.mount?.reset(this.p.yaw,this.p.pitch);
      this.cabin();
      return true;
    }
    const targetYaw=yaw(car.angle+chosen.facing);
    const yawDiff=Math.atan2(Math.sin(targetYaw-this.p.yaw),Math.cos(targetYaw-this.p.yaw));
    this.sitAnim={
      kind:'sit',t:0,dur:.56,
      from:{u:c.u,v:c.v,h:1.63,yawRel:this.p.yaw-car.angle,pitch:this.p.pitch},
      to:{u:seatU,v:seatV,h:1.35,pitch:-.075},
      yawDiff,side:Math.sign(chosen.v-c.v)||1,
    };
    return true;
  }
  clampSeatYaw(prevYaw=null){
    const m=this.ride,c=this.seat,p=this.p;
    if(!m||this.cam||!m.playerSeat||this.sitAnim||!c)return;
    const spec=cabins[m.type],car=m.cars[Math.min(c.i,m.cars.length-1)];
    const chair=spec?.seats?.[m.playerSeat.id];
    if(!car||!chair)return;
    const center=yaw(car.angle+chair.facing);
    if(prevYaw!=null){
      const prevRel=Math.atan2(Math.sin(prevYaw-center),Math.cos(prevYaw-center));
      const nextRel=clamp(prevRel+(p.yaw-prevYaw),-SEAT_YAW_LIMIT,SEAT_YAW_LIMIT);
      p.yaw=center+nextRel;
    }else{
      const rel=Math.atan2(Math.sin(p.yaw-center),Math.cos(p.yaw-center));
      if(Math.abs(rel)>SEAT_YAW_LIMIT)p.yaw=center+Math.sign(rel)*SEAT_YAW_LIMIT;
    }
  }
  cabin(dt=0){
    const p=this.p,m=this.ride,spec=cabins[m.type],r=spec.width/2;
    const c=this.seat;
    // A short mapped approach may omit a rear carriage after a route jump.
    if(m.playerSeat&&m.playerSeat.i>=m.cars.length){m.playerSeat=null;this.sitAnim=null;p.roll=0;c.v=0;}
    c.i=Math.min(c.i,m.cars.length-1);
    let car=m.cars[c.i];
    if(m.playerSeat)m.playerSeat.hideHead=!this.cam;
    let eyeH=m.playerSeat?1.35:1.63;
    let skipYawDiff=false;
    if(this.sitAnim){
      const anim=this.sitAnim;
      anim.t=Math.min(1,anim.t+(dt>0?dt:0)/anim.dur);
      const e=anim.t*anim.t*(3-2*anim.t);
      c.u=anim.from.u+(anim.to.u-anim.from.u)*e;
      c.v=anim.from.v+(anim.to.v-anim.from.v)*e;
      if(anim.kind==='sit'){
        const drop=Math.min(1,anim.t/.75);
        const de=drop*drop*(3-2*drop);
        const rebound=anim.t>.75?Math.sin(((anim.t-.75)/.25)*Math.PI*.5)*.045:0;
        eyeH=anim.from.h+(anim.to.h-.045-anim.from.h)*de+rebound;
        p.yaw=car.angle+anim.from.yawRel+anim.yawDiff*e;
        p.pitch=anim.from.pitch+(anim.to.pitch-anim.from.pitch)*e-.09*Math.sin(Math.PI*anim.t);
        p.roll=Math.sin(Math.PI*anim.t)*.05*anim.side;
        if(m.playerSeat)m.playerSeat.visible=anim.t>.42;
        skipYawDiff=true;
        if(anim.t>=1){
          this.sitAnim=null;p.roll=0;c.u=anim.to.u;c.v=anim.to.v;
          if(m.playerSeat)m.playerSeat.visible=true;
          p.mount?.reset(p.yaw,p.pitch);
        }
      }else{
        eyeH=anim.from.h+(anim.to.h-anim.from.h)*e-.04*Math.sin(Math.PI*Math.min(1,anim.t*1.6));
        p.roll=-Math.sin(Math.PI*anim.t)*.04*anim.side;
        if(m.playerSeat)m.playerSeat.visible=anim.t<.2;
        if(anim.t>=1){
          this.sitAnim=null;p.roll=0;m.playerSeat=null;c.v=0;eyeH=1.63;
        }
      }
    }
    const delta=this.cam||m.playerSeat||this.sitAnim?{u:0,v:0}:this.motion(car.angle);
    const half=spec.length/2,join=half+.225;
    const front=c.i===0,rear=c.i===m.cars.length-1;
    const terminal=.75;
    const limit=u=>Math.abs(u)>half-.4?.43:doorAt(spec,u)!=null?r-.18:m.type==='rail'?.38:r-.76;
    let u=clamp(c.u+delta.u,rear?-half+terminal:-join,front?half-terminal:join);
    if(!this.sitAnim&&Math.abs(c.v)>limit(u))u=c.u;
    const v=c.v+delta.v;
    if(!this.sitAnim&&m.open>.8&&doorAt(spec,u)!=null&&m.side*v>r-.2&&m.side*delta.v>0){
      this.leave(car,u,m.side);return;
    }
    if(!this.sitAnim&&(u>=join||u<=-join)){
      c.i-=Math.sign(u);u-=Math.sign(u)*2*join;car=m.cars[c.i];
    }
    c.u=u;c.v=m.playerSeat||this.sitAnim?v:clamp(v,-limit(u),limit(u));
    // Blend both ends of a gangway in the same frame, including on curves.
    const q=worldPoint(car,m.playerSeat?u*Math.cos(car.pitch)-(spec.floor+eyeH)*Math.sin(car.pitch):u,c.v);
    let z=car.z+spec.floor+u*Math.sin(car.pitch),heading=car.angle;
    if(m.playerSeat)z+=(spec.floor+eyeH)*(Math.cos(car.pitch)-1);
    const adjacent=m.cars[c.i-Math.sign(u)];
    if(!m.playerSeat&&!this.sitAnim&&adjacent&&Math.abs(u)>join-1.6){
      const offset=u-Math.sign(u)*2*join,other=worldPoint(adjacent,offset,c.v);
      const t=(Math.abs(u)-join+1.6)/1.6,w=.5*t*t*(3-2*t);
      q.x+=(other.x-q.x)*w;q.y+=(other.y-q.y)*w;
      z+=(adjacent.z+spec.floor+offset*Math.sin(adjacent.pitch)-z)*w;
      heading+=Math.atan2(Math.sin(adjacent.angle-heading),Math.cos(adjacent.angle-heading))*w;
    }
    if(this.cam!==2&&!skipYawDiff)p.yaw+=Math.atan2(Math.sin(heading-this.heading),Math.cos(heading-this.heading));
    this.heading=heading;
    this.clampSeatYaw();
    if(!m.playerSeat&&!this.sitAnim&&(p.keys?.ShiftLeft||p.keys?.ShiftRight))eyeH=1.22;
    this.pose(q.x,q.y,z,undefined,eyeH,dt||.016);
    if(this.cam)this.camera(dt,car);
    else if(m.playerSeat){
      const chair=spec.seats[m.playerSeat.id];
      const progress=this.sitAnim?.t??1;
      const lean=.16*(this.sitAnim?.kind==='stand'?1-progress:progress);
      if(chair){
        p.view.camera.position.x+=Math.cos(car.angle+chair.facing)*lean;
        p.view.camera.position.z-=Math.sin(car.angle+chair.facing)*lean;
      }
    }
    const now=this.game.sim;
    if(this.departure!=null&&now>=this.departure){
      this.departure=null;p.sound.cancelAnnouncement?.();
    }
    if(m.seg&&!m.remote&&now>=(m.nextCheck||0)){
      m.nextCheck=now+.65;
      const next=upcoming(this.game.life,m);
      const idx=m.itinerary?.findIndex(a=>a.id===(m.wakeStop||m.stationId));
      const mapped=idx>=0?m.itinerary[idx+(m.wakeStop?0:1)]?.name:null;
      m.nextName=m.wakeStop&&mapped||next?.name||mapped;
      const road=m.type==='bus'||m.type==='tram';
      // Speak only during the final approach. A late synthesis response
      // or a passenger boarding during the dwell must not start a clip.
      if(m.until>now){
        this.departure=m.until;
        this.spokenStop=null;
      }else if(next?.name&&(m.sinceStop==null||m.sinceStop>12)&&m.v>.45&&next.gap>0&&next.gap<Math.max(14,Math.min(160,m.v*6.8))
          &&(!m.wakeStop||m.wakeStop===next.id)&&this.spokenStop!==next.name){
        const after=upcoming(this.game.life,{...m,seg:next.seg,s:next.s,station:next.name,
          stationId:next.id,sinceStop:0,served:next.seg,servedAt:next.s,wakeStop:null});
        const index=m.itinerary?.findIndex(s=>s.id===next.id);
        const following=m.route?.terminal!=null&&next.id===m.route.terminal?'':after?.name||(index>=0?m.itinerary[index+1]?.name:'');
        this.spokenStop=next.name;
        p.sound.announce(next.name,road,true,following||'');
      }
    }
    const end=m.open>.8&&(m.lineEnd||m.emptyLoop||m.route?.terminal&&m.stationId===m.route.terminal);
    if(end)m.nextName=null;
    const status=end?(m.emptyLoop?'Маршрут прерывается':'Конечная')+' · Двери открыты':
      m.open>.8?'Двери открыты '+(m.side>0?'справа':'слева'):m.v<.1?'Двери закрыты':Math.round(m.v*3.6)+' км/ч';
    if(this.game.settings?.touch){
      this.show([service(m),m.until>now?m.station:(m.nextName&&'→ '+m.nextName),status].filter(Boolean).join(' · '));
    }else{
      this.show([service(m),m.until>now&&m.station,m.nextName&&'Далее · '+m.nextName,m.blockedSince!=null?'Нет продолжения пути':status,!this.cam&&(m.playerSeat?'Shift · Встать':'ПКМ по месту · Сесть'),'R · Маршрут','V · Камера'].filter(Boolean).join('  ·  '));
    }
  }
  leave(car,u,side){
    const m=this.ride,spec=cabins[m.type];
    const q=worldPoint(car,u,side*(spec.width/2+.75));
    const hall=this.below&&near(this.metro?.halls.filter(h=>Math.abs(h.z-car.z)<2)||[],q,65);
    if(this.below&&!hall){this.show('Платформа ещё не загружена');return;}
    this.departure=this.spokenStop=this.sitAnim=null;this.p.roll=0;this.ride=null;m.playerSeat=null;m.riding=false;this.escalator=this.cam=0;this.p.sound?.cancelAnnouncement();
    if(this.below){
      this.hall=hall;
      if(hall.island){
        const limit=Math.max(.5,hall.island.half-.25);
        const uv=localPoint(hall.island,q);
        const a=worldPoint(hall.island,clamp(uv.u,-50,50),clamp(uv.v,-limit,limit));
        this.pose(a.x,a.y,hall.z+1.05);return;
      }
      const uv=localPoint(hall,q),a=worldPoint(hall,clamp(uv.u,-50,50),clamp(uv.v,-1.37,.5));
      this.pose(a.x,a.y,hall.z+1.05);return;
    }
    // Step across the small horizontal clearance from the sill to a mapped platform.
    for(let d=.55;d<=4;d+=.3){
      const a=worldPoint(car,u,side*(spec.width/2+d));
      if(this.platforms.some(b=>inside(a.x,a.y,b.polygon_m))){this.land(a);return;}
    }
    this.land(q);
  }
  // Timetable shortcuts use a real, open door facing the player's platform.
  // A train on the adjacent track or on another level must remain inaccessible.
  platformDoor(m){
    if((m.type==='bus'||m.type==='tram')&&this.ride===m&&m.open>.8&&m.v<=.05&&m.cars?.length){
      const car=m.cars[0],u=localPoint(car,this.p).u;
      return {car,i:0,u:cabins[m.type].doors.reduce((a,b)=>Math.abs(a-u)<Math.abs(b-u)?a:b)};
    }
    if(!['rail','subway'].includes(m.type)||!(m.open>.8)||m.v>.05||!m.side||!m.cars?.length||
      !this.game.life.movers.includes(m)||!!m.seg.road.underground!==!!this.below)return;
    const leaving=this.ride===m;
    const halls=this.below?(leaving?this.metro?.halls:this.hall?[this.hall]:[]):[];
    const platforms=this.below?[]:this.platforms.filter(pl=>['rail','light_rail','subway'].includes(pl.mode)&&
      (leaving||inside(this.p.x,this.p.y,pl.polygon_m)));
    let best;
    const spec=cabins[m.type];
    for(const [i,car] of m.cars.entries()){
      if(Math.abs(this.p.z-car.z)>2.1)continue;
      for(const u of spec.doors){
        const q=worldPoint(car,u,m.side*(spec.width/2+.75));
        const d=distance(q,this.p);
        if(d>85||best&&best.d<=d)continue;
        const byHall=halls?.some(h=>{
          const uv=localPoint(h.island||h,q);
          return Math.abs(h.z-car.z)<1.6&&Math.abs(uv.u)<49.5&&Math.abs(uv.v)<(h.island?.half??1.8)+.35;
        });
        if(byHall||platforms.some(pl=>inside(q.x,q.y,pl.polygon_m)))best={car,i,u,d};
      }
    }
    return best;
  }
  boardVehicle(m,i,u){
    const car=m.cars[i],spec=cabins[m.type];
    this.ride=m;m.riding=true;this.hall=this.portal=this.surfacePlan=null;this.stops=[];this.cam=0;
    void itinerary(this.game,m);
    this.seat={i,u,v:m.side*(spec.width/2-.32)};this.heading=car.angle;
    const q=worldPoint(car,u,this.seat.v);
    this.pose(q.x,q.y,car.z+spec.floor);
  }
  useDoor(m){
    const door=this.platformDoor(m);
    if(!door){this.game.notify('Двери уже закрыты или нет подхода к платформе');return;}
    const {car,i,u}=door;
    if(this.ride===m)this.leave(car,u,m.side);
    else this.boardVehicle(m,i,u);
    this.didTransfer();
    this.game.close();
  }
  vehicles(){
    const p=this.p;
    for(const m of this.game.life.movers){
      const spec=cabins[m.type];
      if(!spec||!m.cars||distance(m,p)>75)continue;
      for(const [i,car] of m.cars.entries()){
        if(Math.abs(car.z-p.z)>1.65)continue;
        const {u,v}=localPoint(car,p),r=spec.width/2;
        if(Math.abs(u)>spec.length/2+.21||Math.abs(v)>r+1.1)continue;
        const d=this.motion(car.angle),side=Math.sign(v)||1;
        if(m.open>.8&&side===m.side&&doorAt(spec,u)!=null){
          if(d.v*side<0&&Math.abs(v)<r+.61){
            this.boardVehicle(m,i,u);
            return true;
          }
        }
        // Keep walkers on the platform side of the solid car body.
        if(Math.abs(v)<r+.38&&side*d.v<0){
          const q=worldPoint(car,u,side*(r+.38));
          this.pose(q.x,q.y,p.z);
        }
      }
    }
    return false;
  }
  walkHall(){
    const h=this.hall,frame=h.island||h,d=this.motion(frame.angle),prev=localPoint(frame,this.p);
    const gate=near(h.gates,this.p);
    const limit=h.island?Math.max(.5,h.island.half-.25):1.75;
    const u=clamp(prev.u+d.u,-50,50);
    const v=clamp(prev.v+d.v,-limit,h.island?limit:2.08);
    let pos=worldPoint(frame,u,v);
    // Pillars and bench backs matching tunnels() adaptive layout.
    if(h.island){
      const w=h.island.half;
      const rows=w>=3.2?[-(w-1.35),w-1.35]:w>=2.2?[0]:[];
      for(const rv of rows){
        if(near(h.gates,pos,2.8))continue;
        const uv=localPoint(h.island,pos);
        const column=Math.round((uv.u+50)/5)*5-50;
        if(column!==0&&Math.abs(column-uv.u)<.53&&Math.abs(uv.v-rv)<.56){
          pos=worldPoint(h.island,uv.u,localPoint(h.island,this.p).v>rv?rv+.58:rv-.58);
        }
        const bench=Math.round((uv.u+42)/20)*20-42;
        if(Math.abs(uv.u-bench)<1.56&&Math.abs(uv.v-rv)<.54){
          pos=worldPoint(h.island,uv.u,localPoint(h.island,this.p).v>rv?rv+.56:rv-.56);
        }
      }
    }else if(!near(h.gates,pos,2.42)){
      const uv=localPoint(h,pos);
      const column=Math.round((uv.u+50)/5)*5-50;
      if(column!==0&&Math.abs(column-uv.u)<.53&&Math.abs(uv.v-1.27)<.56){
        pos=worldPoint(h,uv.u,localPoint(h,this.p).v>1.27?1.84:.7);
      }
      const bench=Math.round((uv.u+42)/20)*20-42;
      if(Math.abs(uv.u-bench)<1.56&&Math.abs(uv.v-.89)<.54)
        pos=worldPoint(h,uv.u,localPoint(h,this.p).v>.89?1.45:.34);
    }
    this.pose(pos.x,pos.y,h.z+1.05);
    if(distance(pos,gate)<1.9&&this.offerStation(gate))return;
    this.show(h.name+'  ·  Выход и переход · '+Math.round(distance(pos,gate))+' м  ·  E · Меню');
  }
  pickStop(nx,ny){
    const {world,life}=this.game,p=this.p,cam=p.view.camera;
    if(!life.services?.length||this.ride)return false;
    cam.updateMatrixWorld();
    const cast=new THREE.Raycaster();
    cast.setFromCamera({x:nx,y:ny},cam);
    const box=new THREE.Box3(),hit=new THREE.Vector3(),inv=new THREE.Matrix4(),localRay=new THREE.Ray();
    let best=20,chosenPt=null,chosenStop=null;
    if(!this.below)for(const env of this.envs){
      for(const sf of env.street_furniture||[]){
        if(sf.kind!=='bus_stop'&&sf.kind!=='tram_stop')continue;
        const x=sf.board_x??sf.x,y=sf.board_y??sf.y;
        if(Math.hypot(x-p.x,y-p.y)>22)continue;
        const h=world.height(x,y);
        inv.makeRotationY(sf.yaw_rad||0).setPosition(x,h,-y).invert();
        localRay.copy(cast.ray).applyMatrix4(inv);
        box.min.set(-2.4,0,-1.3);box.max.set(2.4,3.0,1.3);
        if(!localRay.intersectBox(box,hit))continue;
        const d=hit.distanceTo(localRay.origin);
        if(d<best){best=d;chosenPt={x,y,z:h};chosenStop=null;}
      }
    }
    for(const stop of life.services){
      if(!!stop.seg.road.underground!==!!this.below)continue;
      if(Math.hypot(stop.x-p.x,stop.y-p.y)>22)continue;
      const sz=life.elevation(stop.seg,stop.s,stop.x,stop.y);
      box.min.set(stop.x-1.6,sz-.1,-stop.y-1.6);
      box.max.set(stop.x+1.6,sz+2.9,-stop.y+1.6);
      if(!cast.ray.intersectBox(box,hit))continue;
      const d=hit.distanceTo(cast.ray.origin);
      if(d<best){best=d;chosenPt={x:stop.x,y:stop.y,z:sz};chosenStop=stop;}
    }
    if(!chosenPt)return false;
    const onPlatform=this.platforms.some(b=>inside(p.x,p.y,b.polygon_m));
    let matched=chosenStop
      ?life.services.filter(s=>!!s.seg.road.underground===!!this.below&&s.type===chosenStop.type&&
        ((chosenStop.name&&s.name===chosenStop.name)||Math.hypot(s.x-chosenStop.x,s.y-chosenStop.y)<8))
      :nearbyServices(life,chosenPt,this.below,onPlatform);
    if(!matched.length)matched=nearbyServices(life,chosenPt,this.below,onPlatform);
    if(!matched.length)return false;
    this.stops=matched;
    board(this);
    return true;
  }
  pickPortal(nx,ny){
    const p=this.p,cam=p.view.camera;
    if(this.ride||this.interior||this.hall||p.fly||!['walk','body'].includes(p.mode))return false;
    const portal=this.portal||near(this.portals,p,6);
    if(!portal)return false;
    cam.updateMatrixWorld();
    const cast=new THREE.Raycaster();
    cast.setFromCamera({x:nx,y:ny},cam);
    const z=p.z;
    const box=new THREE.Box3(
      new THREE.Vector3(portal.x-1.3,z-.2,-portal.y-1.3),
      new THREE.Vector3(portal.x+1.3,z+3.0,-portal.y+1.3),
    );
    const hit=new THREE.Vector3();
    if(!cast.ray.intersectBox(box,hit)||hit.distanceTo(cast.ray.origin)>8)return false;
    this.portal=portal;
    this.openStationMenu();
    return true;
  }
  update(dt){
    const p=this.p,{life,settings}=this.game;
    this.refresh();
    if(!['walk','body'].includes(p.mode)||p.fly){this.reset();return;}
    if(this.stationLatch&&distance(this.stationLatch,p)>4.5)this.stationLatch=null;
    const k=p.keys;
    const {forward:f,right:r,sprint:fast}=movementAxes(p);
    const crouch=!!(k.ShiftLeft||k.ShiftRight);
    const sprint=!crouch&&fast;
    const step=dt*(crouch?1.55:sprint?5.4:2.95)/Math.max(1,Math.hypot(f,r));
    this.dx=step*(-Math.sin(p.yaw)*f+Math.cos(p.yaw)*r);
    this.dy=step*(Math.cos(p.yaw)*f+Math.sin(p.yaw)*r);
    if(this.interior){this.interior.walk(dt);return;}
    if(this.ride){
      const m=this.ride;
      if(!settings.life||!life.movers.includes(m)){
        if(this.below)this.outside(near(this.portals,p,550)||this.origin);
        else this.land(p);
        return;
      }
      this.below=!!m.seg.road.underground;
      if(!this.below&&this.metro){this.metro.dispose();this.metro=null;}
      this.cabin(dt);return;
    }
    this.stops=settings.life?nearbyServices(life,p,this.below,this.platforms.some(b=>inside(p.x,p.y,b.polygon_m))):[];

    if(this.hall){this.walkHall();if(!this.hall||this.game.modal)return;}
    if(settings.life&&this.vehicles())return;
    const mobile=!!this.game.settings?.touch;
    if(this.hall){
      if(mobile)this.show('Метро · Выходы');
      else if(this.stops.length)this.show(this.hint.textContent+'  ·  R · Расписание');
      return;
    }
    this.portal=null;
    if(this.fromPlatform())return;
    this.portal=near(this.portals,p,5);
    if(this.portal&&Math.abs(p.z-this.game.world.height(this.portal.x,this.portal.y))>2.2)this.portal=null;
    if(!this.portal){
      const door=homeDoor(this.game.world,p);
      if(door){
        const {u,v}=localPoint({...door,angle:door.yaw_rad},p);
        if(Math.abs(u)<.71&&v<.64&&this.motion(door.yaw_rad).v<-.001){
          this.origin=door;enterHome(this,door);return;
        }
        this.show(door.name+'  ·  Войдите в дверь');return;
      }
    }
    if(this.portal){
      const a=this.portal,frame={...a,angle:a.yaw_rad};
      const {u,v}=localPoint(frame,p);
      if(a.mode!=='underpass'){
        if(Math.abs(u)<1.6&&v>-.6&&v<2.1&&this.offerStation(a))return;
        this.show(mobile?a.name+' · Вход':a.name+'  ·  E · Платформы и выходы');
        return;
      }
      if(Math.abs(u)<1.13&&v>-.7&&v<.87&&this.motion(a.yaw_rad).v<-.001){
        this.enter(a);return;
      }
      this.show(mobile?a.name:a.name+'  ·  '+(a.attached?'Вход':'Спуск')+'  ·  E · Меню');return;
    }
    this.show(this.stops.length?(mobile?(this.stops[0].name||'Остановка')+' · Расписание':(this.stops[0].name||'Остановка')+'  ·  ПКМ по остановке или R · Расписание'):'');
  }
}
