import test from 'node:test';
import assert from 'node:assert/strict';
import {PerspectiveCamera,Scene,Vector3} from '../debug_renderer/vendor/three.js';
import {Player} from '../debug_renderer/district/player.js';
import {Life,travelOffset} from '../debug_renderer/district/life.js';
import {lanes,indexTraffic} from '../debug_renderer/district/traffic.js';
import {K,Batch} from '../debug_renderer/district/geometry.js';
import {buildHouse} from '../debug_renderer/district/buildings.js';
import {twistedSections} from '../debug_renderer/district/facades.js';

function simulation(roads,stops=[],rails=[]){
  const sim=Object.create(Life.prototype);
  const t={dist:0,cx:0,cy:0,ready:true,data:{bounds_m:{min_x:-250,max_x:250,min_y:-250,max_y:250},
    environment:{roads_centerlines:roads,railways:rails,bridges:[],street_furniture:stops}}};
  const world={tiles:new Map([[0,t]]),height:()=>0,space:{clear:()=>true},settings:{quality:1,traffic:1},revision:1};
  Object.assign(sim,{world,network:new Map(),used:new Set(),movers:[],lastPlan:-10});
  sim.link();
  return {sim,t};
}

test('F5 third person updates torch and unloaded edge without camera locals leaking',()=>{
  const uniforms={torch:{value:0},torchPos:{value:new Vector3()},torchDir:{value:new Vector3()}};
  const p=Object.assign(Object.create(Player.prototype),{mode:'walk',settings:{},x:12,y:14,z:4,eye:5.68,
    bodyYaw:0,yaw:0,pitch:0,vx:0,vy:0,thirdDist:3,torch:true,lastEdge:-10000,notify(){},
    view:{scene:new Scene(),camera:new PerspectiveCamera(),uniforms},
    world:{info:{cache_only:true},space:{buildingAt:()=>null},floor:()=>4}});
  p.key('F5');p.edge();p.syncCamera(0,.05);
  assert.ok(p.avatar.root.visible);
  assert.equal(uniforms.torchPos.value.y,p.eye);
  assert.ok(Number.isFinite(p.view.camera.fov));
  p.key('F5');assert.equal(p.avatar.root.visible,false);
});

test('surface dispatch requires a number and a route, not a random adjacent road',()=>{
  const bus={kind:'service',width_m:4,oneway:1,access:'no',coords_m:[[0,0],[90,0]],id:'bay',
    routes:[{mode:'bus',id:10,index:0,sign:1,ref:'А6'}]};
  const street={kind:'primary',width_m:7,oneway:1,coords_m:[[0,-6],[90,-6],[180,-6]],id:'wrong'};
  const tram={kind:'tram',width_m:3,coords_m:[[0,7],[80,7]],id:'tracks'};
  const {sim,t}=simulation([street,bus],[{kind:'bus_stop',id:1,x:30,y:-7,services:[10]},
    {kind:'tram_stop',id:2,x:12,y:7}], [tram]);
  assert.deepEqual(sim.services.map(s=>s.ref),['А6']);
  const stop=sim.services[0];
  assert.equal(stop.seg.road.id,'bay');
  assert.equal(sim.next(stop.seg,10,stop.route),null);
  assert.ok(t.graph.some(s=>s.kind==='tram'));
  sim.plan(0,0,1);
  assert.ok(sim.movers.every(m=>!m.seg.road.transitOnly));
});

test('contraflow remains exclusive to public transport',()=>{
  const r={kind:'secondary',width_m:9.9,lanes:3,oneway:1,bus_contraflow:true,
    coords_m:[[0,0],[90,0]],routes:[{id:7,mode:'bus',ref:'17',index:0,sign:-1}]};
  const {t,sim}=simulation([r],[{id:'one',kind:'bus_stop',services:[7],x:20,y:6}]);
  const [a,b]=t.graph;
  assert.equal(lanes(a).count,2);assert.equal(lanes(b).count,1);
  assert.equal(sim.services[0].seg,b);
  assert.ok(b.e.at(2,travelOffset(b,0))[1]-a.e.at(2,travelOffset(a,0,1))[1]>3);
});

test('fast traffic refills the visible horizon and passes a moving player on a straight road',()=>{
  const r={kind:'motorway',width_m:10.8,lanes:3,oneway:1,coords_m:[[-500,0],[0,0],[500,0],[1000,0],[1500,0]],maxspeed:'100'};
  const {sim}=simulation([r]);
  const player={mode:'drive',x:0,y:0,z:0,yaw:-Math.PI/2,car:{state:{speedKmh:86.4}}};
  sim.started=true;sim.visible=x=>x>player.x;
  let passed=0;
  for(let i=0;i<640;i++){
    player.x+=1.2;
    if(i%18===0){sim.plan(player.x,0,1,true);sim.lastPlan=i*.05;}
    if(!i){
      assert.ok(sim.movers.some(m=>m.x>260));
      assert.ok(sim.movers.every(m=>m.x<0||m.x>260));
    }
    indexTraffic(sim);
    sim.movers=sim.movers.filter(m=>sim.advance(m,.05,player,i*.05,false));
    for(const m of sim.movers){
      const d=m.x-player.x;
      if(m.prevGap<0&&d>=0&&Math.abs(m.y)>2)passed++;
      m.prevGap=d;
    }
  }
  assert.ok(passed>=3);
  assert.ok(sim.movers.filter(m=>m.prevGap>0&&m.prevGap<240).length>=4);
});

const ring=[[0,0],[32,0],[32,18],[0,18]];
function materials(passport,sections){
  const g=new Batch(),b={id:'a',centroid_m:[16,9],name:'ТЦ Берег',passport,sections,appearance:{}};
  for(const detail of [false,true])buildHouse(g,b,()=>0,detail,{get:()=>[0,0,1,1]});
  const result=g.result(),normals=new Uint8Array(result.normals),kinds=new Set();
  for(let j=3;j<normals.length;j+=4)kinds.add(normals[j]);
  assert.ok(new Float32Array(result.vertices).every(Number.isFinite));
  assert.ok(![...kinds].some(k=>k>=K.brick&&k<=K.block||k===K.shop||k>=40&&k<120));
  return kinds;
}
test('worship and mixed retail sections bypass the apartment decoration pass',()=>{
  const base={footprint_m:ring,height_m:12,levels:3,base_m:0};
  const wing={...base,base_m:12,height_m:72,levels:19};
  const worship=materials({arch_class:'religious',building_type:'mosque',religion:'muslim'},[base,{...base,base_m:12}]);
  assert.ok(!worship.has(K.sign));
  const mall=materials({arch_class:'retail',archetype:'shopping_centre',building_type:'mall'},[base,wing]);
  assert.ok(mall.has(K.sign)&&mall.has(K.curtain)&&mall.has(K.storePane));
});
test('stacked twisting glass sections join only consecutive aligned volumes',()=>{
  const sections=Array.from({length:5},(_,i)=>{
    const a=i*.14,c=Math.cos(a),s=Math.sin(a);
    return {base_m:10*i,height_m:10,levels:3,footprint_m:ring.map(([x,y])=>[(x-16)*c-(y-9)*s,(x-16)*s+(y-9)*c])};
  });
  const p={arch_class:'glass_modern',roof_shape:'many'};
  assert.equal(twistedSections(sections,p).size,4);
  assert.ok(materials(p,sections).has(K.curtain));
  sections[2].base_m++;
  assert.equal(twistedSections(sections,p).size,0);
});

test('a broken circuit keeps doors open until another stop is reachable',()=>{
  const route={id:1,mode:'bus',index:0,sign:1,ref:'15'};
  const r={kind:'service',width_m:5,oneway:1,id:'loop',coords_m:[[0,0],[40,0],[40,40],[0,40],[0,0]],routes:[route]};
  const {sim,t}=simulation([r],[{kind:'bus_stop',id:'a',x:10,y:-2,services:[1]}]);
  const m={type:'bus',riding:true,seg:t.graph[0],route,seed:1,s:10,x:10,y:0,stationId:'a',sinceStop:0,
    v:0,pace:1,angle:0,phase:0,arrival:1,until:7};
  sim.movers=[m];
  for(let i=0;i<200;i++)sim.advance(m,.05,{mode:'drone'},i*.05+2,false);
  assert.ok(m.emptyLoop&&m.until>12&&m.v===0);
  t.data.environment.street_furniture.push({kind:'bus_stop',id:'b',x:42,y:23,services:[1]});
  t.graph=null;sim.world.revision++;sim.link();
  for(let i=0;i<64;i++)sim.advance(m,.05,{mode:'drone'},i*.05+12,false);
  assert.ok(!m.emptyLoop&&m.v>0);
});

test('tram reaches a terminal exactly at the final vertex, even on a short last leg',()=>{
  const route={id:23,mode:'tram',index:0,sign:1,ref:'23',terminal:'b'};
  const r={kind:'tram',width_m:3,oneway:1,id:'track',coords_m:[[0,0],[20,0],[48,0],[80,0]],routes:[route]};
  const {sim,t}=simulation([],['a','b'].map((id,i)=>({kind:'tram_stop',id,x:i?80:20,y:0,services:[23]})),[r]);
  const m={type:'tram',riding:true,seg:t.graph[0],route,seed:1,s:20,x:20,y:0,stationId:'a',sinceStop:0,
    v:0,speed:14,pace:1,angle:0,phase:0,arrival:1,until:7};
  sim.movers=[m];
  for(let i=0;i<600;i++)sim.advance(m,.05,{mode:'drone'},i*.05+2,false);
  assert.equal(m.stationId,'b');
  assert.ok(m.until>32&&m.v===0&&Math.abs(m.x-80)<.5&&!m.lineEnd);
});

test('two minutes on a divided highway keep oncoming traffic and steady replenishment',()=>{
  const points=Array.from({length:10},(_,i)=>[-750+i*500,0]);
  const road={kind:'motorway',width_m:10.8,lanes:3,oneway:1,maxspeed:'100'};
  const {sim}=simulation([{...road,id:'east',coords_m:points},
    {...road,id:'west',coords_m:points.map(([x])=>[x,15]).reverse()}]);
  const player={mode:'drive',x:0,y:0,z:0,yaw:-Math.PI/2,car:{state:{speedKmh:86.4}}};
  sim.visible=x=>sim.started&&x>player.x;
  let minOncoming=Infinity,minForward=Infinity,passes=0;
  for(let i=0;i<1500;i++){
    const time=i*.08;
    player.x+=1.92;
    if(i%10===0){
      const before=sim.movers.length;
      sim.plan(player.x,0,1,true,time);
      if(i)assert.ok(sim.movers.length-before<=7);
      sim.lastPlan=time;sim.started=true;
    }
    indexTraffic(sim);
    sim.movers=sim.movers.filter(m=>{
      if(sim.advance(m,.08,player,time,false))return true;
      sim.used.delete(m.seed);return false;
    });
    let west=0,east=0;
    for(const m of sim.movers){
      const distance=m.x-player.x;
      if(distance>0&&distance<245){
        if(m.seg.road.id==='west')west++;else east++;
      }
      if(m.seg.road.id==='east'&&m.lastGap<0&&distance>=0&&Math.abs(m.y)>2)passes++;
      m.lastGap=distance;
    }
    minOncoming=Math.min(minOncoming,west);minForward=Math.min(minForward,east);
  }
  assert.ok(minOncoming>=3,'oncoming traffic dropped to '+minOncoming);
  assert.ok(minForward>=2,'forward traffic dropped to '+minForward);
  assert.ok(passes>=5,'cars should still overtake');
});

test('a hidden tile cut drains ordinary cars while visible cars and buses wait',()=>{
  const {sim,t}=simulation([{kind:'secondary',width_m:7,oneway:1,coords_m:[[0,0],[250,0]]}]);
  const player={x:100,y:0,z:0,mode:'drone'};
  const car={seg:t.graph[0],x:247,y:-1.75,z:0,type:'sedan',s:247,angle:0,v:2,speed:14,seed:1,phase:0};
  sim.visible=()=>false;
  assert.equal(sim.advance({...car},.05,player,1,false),false);
  assert.equal(sim.advance({...car,type:'bus'},.05,player,1,false),true);
  sim.visible=()=>true;
  assert.equal(sim.advance({...car},.05,player,1,false),true);
});

test('a driver leaving a bottleneck signals and moves into the free lane gradually',()=>{
  const {sim,t}=simulation([
    {kind:'secondary',width_m:3.5,lanes:1,oneway:1,coords_m:[[0,0],[30,0]]},
    {kind:'secondary',width_m:10.5,lanes:3,oneway:1,coords_m:[[30,0],[350,0]]}
  ]);
  const car={seg:t.graph[0],x:17,y:0,z:0,type:'sedan',lane:0,s:17,angle:0,v:12,pace:.8,seed:512,phase:0};
  let blink=false;
  for(let i=0;i<170;i++){
    const y=car.y;
    assert.ok(sim.advance(car,.05,{mode:'drone',x:70,y:0},i*.05,false));
    if(car.blink===1&&car.lane===0)blink=true;
    assert.ok(Math.abs(car.y-y)<.4);
  }
  assert.ok(blink);
  assert.equal(car.lane,1);
  assert.ok(Math.abs(car.y)<.2);
});

import {dispatch,nearbyServices} from '../debug_renderer/district/timetable.js';
import {opening} from '../debug_renderer/district/carriages.js';
import {World} from '../debug_renderer/district/world.js';

test('named shelter without cached relations gets a callable local service',()=>{
  const road={kind:'residential',width_m:7,coords_m:[[0,0],[150,0]]};
  const {sim}=simulation([road],[{kind:'bus_stop',id:1,name:'Университет',x:70,y:-5}]);
  const [stop]=nearbyServices(sim,{x:70,y:-5,z:0},false);
  assert.match(stop.ref,/местный/);
  assert.equal(sim.waiting[0].platform.id,1);
  sim.visible=()=>true;
  sim.call=new Set([stop.key]);
  dispatch(sim,100,70,-5);
  assert.equal(sim.movers.length,1);
  const bus=sim.movers[0];
  for(let i=0;i<320&&!bus.until;i++)sim.advance(bus,.05,{mode:'drone',x:70,y:-5},100+i*.05,false);
  assert.equal(bus.stationId,1);
  assert.ok(opening(bus,bus.arrival+2)>.9);
});

test('a platform and its offset stopping point share one timetable',()=>{
  const road={kind:'primary',width_m:7,coords_m:[[0,0],[150,0]],routes:[{id:7,mode:'bus',ref:'17',sign:1}]};
  const {sim,t}=simulation([road],[{kind:'bus_stop',id:1,name:'A',services:[7],x:40,y:-6}]);
  t.data.environment.bus_positions=[{id:2,mode:'road',name:'A',x:64,y:-2,services:[7]}];
  t.graph=null;sim.link();
  const stops=nearbyServices(sim,{x:40,y:-6,z:0},false);
  assert.deepEqual(stops.map(s=>s.ref),['17']);
  assert.equal(stops[0].id,2);
  assert.equal(sim.waiting[0].platform.id,1);
});

test('driving preloads the road ahead before nearby side tiles at either quality',()=>{
  for(const touch of [true,false]){
    const world=Object.assign(Object.create(World.prototype),{settings:{touch,quality:touch?0:1},
      info:{},tiles:new Map(),cache:new Map(),size:500,vx:30,vy:0,pump(){}});
    world.plan(-180,220);
    const forward=world.tiles.get('1_0');
    assert.ok(forward.ahead);
    assert.ok(forward.priority<world.tiles.get('0_1').priority);
    assert.equal(forward.dist,430);
  }
});

test('a shelter reaches the lane over a tile cut without accumulating duplicate stops',()=>{
  const {sim,t}=simulation([{kind:'residential',width_m:7,coords_m:[[0,247],[180,247]]}]);
  const neighbour={ready:true,data:{bounds_m:{min_x:-250,max_x:250,min_y:250,max_y:750},
    environment:{roads_centerlines:[],railways:[],bridges:[],street_furniture:[
      {kind:'bus_stop',id:'cross',name:'Детская поликлиника',x:75,y:254,shelter:true}]}}};
  sim.world.tiles.set(1,neighbour);
  sim.link();sim.link();
  assert.equal(sim.services.length,1);
  assert.equal(sim.services[0].seg.t,t);
  assert.equal(sim.waiting.length,1);
  sim.world.tiles.delete(1);sim.link();
  assert.equal(sim.waiting.length,0);
  assert.equal(sim.services.length,0);
});
