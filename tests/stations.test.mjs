import test from 'node:test';
import assert from 'node:assert/strict';
import {localPoint,metroHalls,worldPoint} from '../debug_renderer/district/carriages.js';
import {Passenger} from '../debug_renderer/district/transit.js';
import {platformLanding,crossingPath} from '../debug_renderer/district/station.js';
import {stationFlow} from '../debug_renderer/district/passengers.js';
import {edge} from '../debug_renderer/district/geometry.js';

function island(){
  const env={portals:[],railways:[],rail_stops:[]};
  for(const sign of [-1,1]){
    const y=sign*7.4;
    env.railways.push({underground:true,trackZ:100,coords_m:[[-80*sign,y],[80*sign,y]]});
    env.rail_stops.push({x:0,y,id:sign,name:'Тестовая',mode:'subway'});
  }
  return metroHalls([env]);
}

test('both directions of an island station allow reaching the open doors',()=>{
  const halls=island();
  assert.equal(halls.length,2);
  for(const hall of halls){
    assert.ok(Math.abs(hall.island.half-5.75)<.001);
    const side=Math.sign(localPoint(hall.island,hall.stop).v);
    const gate=worldPoint(hall.island,0,side*(hall.island.half-.25));
    assert.ok(Math.abs(Math.abs(gate.y-hall.stop.y)-1.9)<.001);
  }
});

test('previewing subway exits groups doors but retains the opposite concourse and leaves player above ground',()=>{
  const halls=island();
  const portals=[[-71,0,1],[-69,3,1],[72,1,2]].map(([x,y,ref])=>({x,y,ref:String(ref),yaw_rad:0,name:'Тестовая',mode:'subway'}));
  const game={world:{height:()=>121,revision:1},life:{halls,revision:1}};
  const p=Object.assign(Object.create(Passenger.prototype),{portals,portal:portals[1],game,below:false});
  const options=p.stationOptions();
  assert.equal(options.ends.filter(q=>q.hall).length,1);
  assert.deepEqual(options.ends.filter(q=>q.portal).map(q=>q.portal),[portals[1],portals[2]]);
  assert.equal(p.below,false);
  assert.equal(p.metro,undefined);
  assert.ok(options.ends.every(q=>!q.mesh&&!q.edges));
  game.life.halls=[];
  assert.ok(p.stationOptions().ends.every(q=>q.portal));
});

test('station access latches once, can be cancelled and never takes the pedestrian interior route',()=>{
  let menus=0;
  const portal={x:1,y:1,yaw_rad:0,mode:'rail',name:'Коптево'};
  const p={x:1,y:-.5,z:160,mode:'walk',keys:{}};
  const a=Object.assign(Object.create(Passenger.prototype),{game:{hasStarted:true,settings:{life:false},world:{height:()=>160,space:{lookup:()=>[]}}},
    portals:[portal],platforms:[],arms:[],p,refresh(){},hint:{},openStationMenu(){menus++;}});
  a.update(.04);a.update(.04);
  assert.equal(menus,1);
  p.y=-6;a.update(.04);p.y=-.8;a.update(.04);
  assert.equal(menus,2);
  p.y=-6;a.update(.04);p.y=-.8;p.z=168;a.update(.04);
  assert.equal(menus,2);
  assert.ok(!a.interior);
});

test('landing stays inside an accessible portion of the platform',()=>{
  const pl={x:0,y:0,w:40,angle:0,polygon_m:[[-20,-2],[20,-2],[20,2],[-20,2]]};
  const world={ready:()=>true,floor:()=>100,space:{buildingAt:x=>Math.abs(x)<4}};
  const q={x:21,y:0,angle:0,z:100,pl};
  const pos=platformLanding(q,world);
  assert.ok(pos.x<-4&&pos.x>-20);
  world.ready=()=>false;
  assert.equal(platformLanding(q,world),null);
});

test('timetable boarding rejects closing doors, another level and the wrong side of a train',()=>{
  const h=island()[0];
  const m={open:1,v:0,side:-1,type:'subway',seg:{road:{underground:true}},cars:[{x:0,y:-7.4,z:100,angle:0}]};
  const p=Object.assign(Object.create(Passenger.prototype),{p:{x:0,y:0,z:101},below:true,hall:h,game:{life:{movers:[m]}}});
  assert.ok(p.platformDoor(m));
  m.side=1;assert.ok(!p.platformDoor(m));
  m.side=-1;m.open=.35;assert.ok(!p.platformDoor(m));
  m.open=1;m.cars[0].z=84;assert.ok(!p.platformDoor(m));
  m.cars[0].z=100;m.v=2;assert.ok(!p.platformDoor(m));
  m.v=0;p.game.life.movers=[];assert.ok(!p.platformDoor(m));
});

test('pedestrian crossings follow the mapped bend and walkers stay in their own lanes',()=>{
  const route=crossingPath([[0,0],[6,0],[6,12]]);
  assert.equal(route.length,18);
  assert.deepEqual(route.center,{x:6,y:3});
  const branch=(start,end)=>{
    const e=edge([start,0,0],[end,0,0]);e.atS=0;
    return {portal:{},end:{x:end,y:0},edges:[e],length:e.len,mesh:{visible:true}};
  };
  const entries=[branch(-12,-2),branch(12,2)];
  const flow=stationFlow({ends:entries,name:'Tunnel',underpass:true,hub:{z:0}});
  const samples=[];
  const life={showWalker(p){samples.push(p);}};
  for(let t=0;t<42;t+=.25)flow(life,t,{x:0,y:0,z:0},entries[0]);
  assert.ok(samples.some(q=>Math.abs(q.x)<1));
  assert.ok(samples.every(q=>Math.abs(q.y)>.7&&Math.cos(q.angle)*q.y<0));
});
