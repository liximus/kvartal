import {Indoor} from './indoor.js';
import {worldPoint,localPoint} from './carriages.js';
import {houseEntries} from './buildings.js';
import * as THREE from '../vendor/three.js';
import {Batch,K,edge,clamp,inside,closest,cleanRing} from './geometry.js';

const doors=new WeakMap();
export function homeDoor(world,p){
  let best,dist=2.4;
  for(const item of world.space.lookup(p.x,p.y)){
    const h=item.b;
    if(['religious','retail','business','industrial_service','utility','open_structure'].includes(h?.passport?.arch_class)||
      ['office','commercial','mall','supermarket','retail'].includes(h?.passport?.building_type))continue;
    if(!item.rings||!h||h.station||Math.abs(p.z-(world.height?.(p.x,p.y)??h.ground_elevation_m))>2)continue;
    if(!doors.has(item)){
      const ring=cleanRing(item.rings[0]),edges=ring.map((a,i)=>edge(a,ring[(i+1)%ring.length]));
      const mapped=[];
      for(const [i,entries] of houseEntries(h,edges))for(const {item:d,u} of entries){
        if(['private','no'].includes(d.access))continue;
        const [x,y]=edges[i].at(u);
        mapped.push({x,y,yaw_rad:edges[i].angle,name:h.name||'Подъезд',house:h});
      }
      doors.set(item,mapped);
    }
    for(const door of doors.get(item)){
      const dx=p.x-door.x,dy=p.y-door.y,gap=Math.hypot(dx,dy);
      if(gap>=dist||dx*Math.sin(door.yaw_rad)-dy*Math.cos(door.yaw_rad)<0)continue;
      best=door;dist=gap;
    }
  }
  return best;
}
export function stairPlan(door,base){
  const house=door.house,p=house.passport;
  const frame={x:door.x,y:door.y,angle:door.yaw_rad+Math.PI/2};
  const valid=(s,u,v)=>{
    const {x,y}=worldPoint(frame,u,v);
    return inside(x,y,s.footprint_m)&&!(s.holes_m||[]).some(h=>inside(x,y,h));
  };
  const sections=house.sections.filter(s=>!s.passage_base&&valid(s,1,0));
  const top=s=>s.base_m+s.height_m;
  const section=sections.sort((a,b)=>top(b)-top(a))[0];
  if(!section)return;
  const height=house.ground_elevation_m+top(section)-base;
  if(height<2.35)return;
  const levels=clamp(Math.round(section.levels||p.levels||height/3.1),1,Math.min(90,Math.floor(height/2.35)));
  let width=1.65,end=7.6;
  const fits=(depth,w)=>[.36,1.8,depth*.5,depth-1,depth].every(u=>[-w,0,w].every(v=>valid(section,u,v)));
  while(width>1.08&&!fits(3.9,width))width-=.1;
  while(end>4.7&&!fits(end,width))end-=.25;
  if(!fits(end,width))return;
  const lift=levels>=6&&width>=1.35&&end>5.5&&[.48,1.5,2.52].every(u=>valid(section,u,width+2.02));
  let corridor=0;
  if(levels>1&&end>=6)for(let length=1;length<=6;length++){
    if(![.35,1.43,2.4].every(u=>valid(section,u,-width-length)))break;
    corridor=length;
  }
  if(corridor<3)corridor=0;
  const roof=!!house.roof_access&&(section.roof_shape||p.roof_shape||'flat')==='flat';
  return {frame,section,base,levels,rise:height/levels,width,end,lift,roof,corridor,start:Math.min(2.7,end*.37),turn:end-1.42};
}

// Both flights share their mid-landing. Choose the surface closest to
// the previous feet, so reversing or turning around doesn't change floors.
export function stairStep(plan,prev,u,v){
  const {start,turn,width,end,levels,roof,rise}=plan;
  if(plan.corridor&&v< -width+.24&&prev.h<rise*levels-.1){
    const hall=Math.round(prev.h/rise);
    if(Math.abs(prev.h-hall*rise)>.01||u<.6||u>2.12||v< -width-plan.corridor+.25)return;
    if(v> -width-.25&&(u<1||u>1.92))return;
    return {u,v,h:hall*rise};
  }
  if(u>end-.26||Math.abs(v)>width-.24||u<.26&&(Math.abs(v)>.72||prev.h>.25))return;
  if(u>start-.17&&u<turn+.17&&(Math.abs(v)<.2||v*prev.v<0&&prev.u>start&&prev.u<turn))return;
  const t=clamp((u-start)/(turn-start),0,1);
  const fraction=v<0?t*.5:1-t*.5;
  const h=(Math.round(prev.h/rise-fraction)+fraction)*rise;
  if(h<-.001||h>rise*(levels-Number(!roof))+.001||Math.abs(h-prev.h)>.32)return;
  return {u,v,h};
}

function makeLift(room,plan){
  const {frame,width:w,base,rise,levels}=plan;
  const pt=(u,v)=>worldPoint(frame,u,v),steel=0x818e94;
  const g=new Batch(),e=edge([frame.x,frame.y],Object.values(pt(1,0)));
  const box=(u,v,z,l,d,h,c,k=K.metal)=>g.wallBox(e,u,v,z+base,l,d,h,c,k);
  box(1.5,w+1,-.06,2,2,.12,0x535f64);
  box(1.5,w+1,2.29,2,2,.08,0xbabeba);
  box(1.5,w+1,2.22,1.54,1.42,.06,0xfff9df,K.light);
  box(1.5,w+2,1.1,2,.1,2.3,steel);
  for(const u of [.5,2.5]){
    box(u,w+1,1.1,.09,2,2.3,steel);
    box(u+(u===.5?.12:-.12),w+1,.91,.06,1.69,.06,0x41494b);
  }
  const buttons=[],cols=Math.max(3,Math.ceil(levels/8));
  const spacing=Math.min(.18,1.73/cols);
  for(let i=0;i<levels;i++){
    const u=1.5-(i%cols-(cols-1)/2)*spacing,z=.77+Math.floor(i/cols)*.153;
    box(u,w+1.93,z,spacing*.89,.06,.134,0x303d46);
    room.sign(g,pt(u,w+1.894),frame.angle+Math.PI,base+z,spacing*.88,.12,String(i+1),'#26353d');
    buttons.push({u,z});
  }
  // The atlas is immutable. Switch just the six visible indices when the
  // car passes a landing, without uploading a canvas on every frame.
  const display=(v,z,wide)=>{
    const digits=new Batch(4*levels);
    for(let i=1;i<=levels;i++)
      room.sign(digits,pt(1.5,v),frame.angle+Math.PI,base+z,wide,.19,String(i),'#102327');
    return room.add(digits);
  };
  const landingDisplay=display(w-.103,2.305,.64);
  const displayZ=buttons.at(-1).z+.235;
  const carDisplay=display(w+1.879,displayZ,.56);
  box(1.5,w+1.933,displayZ,.68,.09,.265,0x151d23);
  const cabin=room.add(g);
  const gates=[-1,1].map(side=>{
    const mesh=new Batch(64);
    mesh.wallBox(e,1.5+side*.334,w,base+1.1,.664,.076,2.2,0x748489,K.metal);
    return room.add(mesh);
  });
  const lift={h:0,target:0,open:1,inside:false,buttons,
    update(dt,h){
      const diff=this.target-this.h;
      this.open=clamp(this.open+dt*(Math.abs(diff)<.001?1.12:-1.12),0,1);
      if(!this.open){
        const speed=Math.min(3.4,Math.sqrt(Math.abs(diff)*3.9));
        this.speed=Math.min(speed,(this.speed||0)+dt*1.7);
        this.h+=clamp(diff,-this.speed*dt,this.speed*dt);
      }
      cabin.position.y=carDisplay.position.y=this.h;
      landingDisplay.position.y=clamp(Math.round(h/rise),0,levels-1)*rise;
      landingDisplay.visible=!this.inside&&h<levels*rise-.1;
      const floor=clamp(Math.round(this.h/rise),0,levels-1);
      for(const m of [landingDisplay,carDisplay])m.geometry.setDrawRange(floor*6,6);
      for(const [i,m] of gates.entries()){
        const onBoard=this.inside||Math.abs(h-this.h)<.05;
        const slide=(i?1:-1)*.66*(onBoard?this.open:0);
        m.position.set(e.ux*slide,onBoard?this.h:Math.round(h/rise)*rise,-e.uy*slide);
      }
    }};
  return lift;
}

export function enterHome(a,door){
  const plan=stairPlan(door,a.p.z);
  if(!plan){a.show('Вход недоступен');return;}
  const {frame,base,levels,rise,width:w,start,turn,end,roof}=plan;
  const room=new Indoor(a.game.view),g=room.g;
  const pt=(u,v)=>worldPoint(frame,u,v);
  const e=edge([frame.x,frame.y],Object.values(pt(1,0)));
  const p=door.house.passport;
  const brick=/brick|historic|private/.test(p.arch_class+' '+p.archetype);
  const panel=/panel|soviet/.test(p.arch_class);
  const trim=brick?0x844c3b:panel?0x478777:0x344961;
  const wall=brick?0xf0dec0:panel?0xe2e1cd:0xd9dedf,stone=brick?0xbaa289:0xa3a5a0;
  const b=(u,v,z,l,d,h,c,k=K.concrete)=>g.wallBox(e,u,v,base+z,l,d,h,c,k);
  const lift=plan.lift&&makeLift(room,plan);
  const high=levels*rise;
  b((start+end)/2,0,-.09,end-start,2*w,.18,stone);
  const floors=[0];
  for(let i=0;i<levels+Number(roof);i++){
    if(i)floors.push(g.i);
    const z=i*rise,H=i===levels?2.54:rise;
    const top=i===levels;
    b(start/2,0,z-.08,start,w*2,.16,stone);
    b(1.4,0,z+H-.2,.78,.26,.07,0xfff5cc,K.light);
    if(plan.corridor&&!top){
      const length=plan.corridor,v=-w-length*.5;
      b(1.38,v,z-.082,2.16,length,.164,stone);
      b(1.38,v,z+H-.105,2.16,length,.21,wall);
      b(1.38,v,z+H-.24,.26,1.23,.075,0xfff2d5,K.light);
      b(1.38,-w-length,z+H*.5,2.16,.14,H,wall);
      const n=Math.floor(length/2);
      for(const side of [-1,1]){
        const u=1.38+side*1.08;
        b(u,v,z+H*.5,.135,length,H,wall);
        b(u-.064*side,v,z+.49,.08,length,.98,trim);
        for(let j=0;j<n;j++){
          const d=-w-length*(j+.5)/n;
          b(u-.1*side,d,z+1.075,.12,1.09,2.15,0x352f2d);
          b(u-.17*side,d,z+1.04,.05,.97,2.08,brick?0x804d34:panel?0x504d47:0x5c4740,K.wood);
          b(u-.208*side,d+.32,z+.97,.047,.18,.04,0xc0ad76,K.metal);
          b(u-.45*side,d,z+.011,.49,.79,.022,trim);
        }
      }
      if(!i){
        for(let j=0;j<4;j++)for(let k=0;k<4;k++){
          b(.72+j*.44,-w-length+.13,.93+k*.214,.412,.17,.19,0x72828c,K.metal);
          b(.72+j*.44,-w-length+.22,.954+k*.214,.29,.03,.025,0x1b2b30);
        }
      }
    }
    for(const side of [-1,1]){
      const cut=side>0&&lift&&!top;
      const left=cut?2.18:(top||plan.corridor)&&side<0?2.08:0;
      const depth=top?start:end;
      b((depth+left)/2,side*w,z+H/2,depth-left,.12,H,wall);
      b((depth+left)/2,side*(w-.053),z+.54,depth-left,.06,1.08,trim);
      if(left){
        b(.41,side*w,z+H/2,.83,.12,H,wall);
        b(1.5,side*w,z+1.1+H/2,1.37,.12,H-2.2,wall);
        if(cut){
          b(1.5,w-.047,z+2.305,.75,.095,.24,0x1d272e,K.metal);
          b(.69,w-.09,z+1.25,.19,.04,.32,0x3e474b,K.metal);
          b(.69,w-.13,z+1.25,.084,.03,.084,0xffd671,K.light);
        }
      }else{
        b(1.36,side*(w-.09),z+1.06,1.08,.12,2.12,0x302a29);
        b(1.36,side*(w-.157),z+1.02,.92,.05,2.04,brick?0x77452c:0x524843,K.wood);
        b(1.7,side*(w-.22),z+.98,.16,.09,.04,0xd3b67c,K.metal);
      }
    }
    const sill=i?.89:0,lintel=Math.min(H-.18,2.19);
    for(const s of [-1,1])b(0,s*(w+.85)/2,z+H/2,.16,w-.85,H,wall);
    b(0,0,z+sill/2,.16,1.7,sill,wall);
    b(0,0,z+(H+lintel)/2,.16,1.7,H-lintel,wall);
    if(i){
      b(0,0,z+sill,.38,1.91,.083,0xeeeeea);
      for(const v of [-.84,0,.84])b(0,v,z+(sill+lintel)/2,.12,.064,lintel-sill,0xf6f1e4);
      b(0,0,z+lintel-.34,.11,1.72,.056,0xf6f1e4);
    }
    room.sign(g,pt(1.43,-w+.205),frame.angle,base+z+(plan.corridor||top?2.31:1.62),1,.23,
      top?'Крыша':i?'Этаж '+(i+1):'Выход','#25555b');
    if(top){
      b(end,0,z+H/2,.14,w*2,H,wall);
      for(const side of [-1,1])b((start+end)/2,side*w,z+H/2,end-start,.12,H,wall);
      continue;
    }
    b(end,0,z+H/2,.13,w*2,H,wall);
    // On the last landing the returning flight below is still open.
    // A solid cap here used to cut through the player and its handrail.
    if(i===levels-1&&!roof)continue;
    b((turn+end)/2,0,z+rise/2-.08,end-turn,2*w,.16,stone);
    b(end-.31,0,z+rise-.19,.18,1.28,.07,0xffedc5,K.light);
    const n=Math.max(6,Math.round(rise/.34)),run=(turn-start)/n;
    for(const side of [-1,1]){
      for(let j=0;j<n;j++){
        const u=start+(j+.5)*run,h=z+rise*(side<0?(j+1)/(2*n):1-j/(2*n));
        b(u,side*w/2,h-.112,run+.009,w,.224,stone);
        b(u+side*(run/2-.019),side*w/2,h+.004,.038,w,.009,0x656861);
        if(j%2===0)b(u,.071*side,h+.43,.04,.045,.89,trim,K.metal);
      }
      g.beam(e.at(start,.071*side,base+z+.93+(side>0?rise:0)),e.at(turn,.071*side,base+z+.93+rise/2),.079,.07,trim,K.metal);
    }
  }
  b(end/2,0,high+(roof?2.56:0),end,w*2,.16,wall);
  room.cut(frame,(end-1.05)/2,0,base-.12,end+1.05,w*2+.14,high+.36);
  room.build();
  floors.push(g.i);
  const stairMesh=room.parts.at(-1);
  let state={...localPoint(frame,a.p),h:0},out=false;
  const safe=(u,v)=>{
    const {x,y}=pt(u,v),r=plan.section;
    return inside(x,y,r.footprint_m)&&![r.footprint_m,...r.holes_m||[]].some(ring=>
      ring.some((p,i)=>closest(x,y,p,ring[(i+1)%ring.length]).d<.45)||ring!==r.footprint_m&&inside(x,y,ring));
  };
  a.stops=[];a.portal=null;
  a.interior={plan,lift,dispose:()=>room.dispose(),
    click(x,y){
      if(!lift)return false;
      const cam=a.game.view.camera,ray=new THREE.Raycaster();
      cam.updateMatrixWorld();ray.setFromCamera({x,y},cam);
      const dir=ray.ray.direction,d=dir.x*e.uy+dir.z*e.ux;
      if(d<.05)return false;
      const dist=(w+(lift.inside?1.89:-.13)-state.v)/d;
      if(dist<0||dist>2.6)return false;
      const u=state.u+dist*(dir.x*e.ux-dir.z*e.uy);
      const z=cam.position.y+dist*dir.y-base-state.h;
      if(!lift.inside){
        if(Math.abs(u-.69)>.23||Math.abs(z-1.25)>.29)return false;
        lift.target=Math.round(state.h/rise)*rise;return true;
      }
      const n=lift.buttons.findIndex(b=>Math.abs(u-b.u)<.081&&Math.abs(z-b.z)<.078);
      if(n<0||state.v<w+.25)return false;
      lift.target=n*rise;return true;
    },
    walk(dt){
      lift&&lift.update(dt,state.h);
      const d=a.motion(frame.angle),n=Math.max(1,Math.ceil(Math.hypot(d.u,d.v)/.115));
      for(let j=0;j<n;j++)for(const axis of ['u','v']){
        let {u,v,h}=state;
        if(axis==='u')u+=d.u/n;else v+=d.v/n;
        if(lift&&lift.inside)h=state.h=lift.h;
        if(h<.1&&u<-.73){
          const q=pt(u,v);a.reset();a.pose(q.x,q.y,base);return;
        }
        if(roof&&h>=high-.01&&(out||v< -w+.24)){
          const doorway=u>.96&&u<1.92&&v<0;
          const outside=u<-.27||u>end+.27||Math.abs(v)>w+.27;
          if(doorway&&v>=-w+.24&&state.v<0){
            out=false;state={u,v,h};
          }else if(safe(u,v)&&(outside||doorway)){
            state={u,v,h};out=true;
          }
          continue;
        }
        if(lift&&(lift.inside||v>w-.24)&&h<high-.1){
          const open=lift.open>.92&&Math.abs(lift.h-h)<.02;
          const aisle=u>1.04&&u<1.96;
          if(open&&aisle&&v<w-.24){lift.inside=false;state={u,v,h};}
          else if(open&&aisle&&v<w+.3||lift.inside&&v>=w+.28&&v<w+1.74&&u>.74&&u<2.26){
            lift.inside=v>w;state={u,v,h};
          }
          continue;
        }
        const next=stairStep(plan,state,u,v);
        if(next)state=next;
      }
      const {u,v,h}=state,q=pt(u,v);
      a.pose(q.x,q.y,base+h);
      const floor=Math.round(h/rise)+1;
      const from=floors[Math.max(0,floor-3)],to=floors[Math.min(floors.length-1,floor+2)];
      stairMesh.geometry.setDrawRange(from,to-from);
      a.show((floor>levels?'Крыша':'Этаж '+floor+' / '+levels)+(lift&&floor<=levels?
        lift.inside?'  ·  ПКМ по кнопке этажа':v>.12?'  ·  Вызов лифта · ПКМ по кнопке':'':''));
    }};
}
