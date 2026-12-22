import test from 'node:test';
import assert from 'node:assert/strict';
import {edge,bridgeGeometry} from '../debug_renderer/district/geometry.js';
import {Life,graphFor,lanePoint,travelOffset} from '../debug_renderer/district/life.js';
import {localFinish,balconyFinish} from '../debug_renderer/district/palette.js';
import {Spatial} from '../debug_renderer/district/spatial.js';

const pt=(x_m,y_m,deck_z_m)=>({x_m,y_m,deck_z_m});
test('bending decks share a cross section across a cut',()=>{
  const a=pt(0,0,2),b=pt(10,0,3),c=pt(16,6,4);
  const first=bridgeGeometry({profile:[a,b],next_m:[16,6]});
  const last=bridgeGeometry({profile:[b,c],previous_m:[0,0]});
  for(const d of [-3,3])assert.deepEqual(first.sections[1](d),last.sections[0](d));
});
test('player follows deck triangles without jumping to the next segment or from below',()=>{
  const space=new Spatial();
  const environment={bridges:[{width_m:12,profile:[pt(0,0,5),pt(3,0,5.3),pt(6,0,5.6)]}],
    roads_centerlines:[],barriers:[],parked_cars:[],trees:[],streetlamps:[],water:[]};
  const unlink=space.addTile({data:{environment,buildings:[]}});
  assert.equal(space.floor(1,0,0,0),0);
  assert.ok(Math.abs(space.floor(1,0,5,0)-5.121)<1e-6);
  assert.equal(space.floor(-1,0,5,0),0);
  unlink();
  assert.equal(space.floor(1,0,5,0),0);
});
test('offset traffic turns continuously and stays in its chosen lane',()=>{
  const road={width_m:6.6,lanes:2,oneway:1};
  const a={kind:'road',e:edge([0,0],[30,0]),road,offset:0};
  const b={...a,e:edge([30,0],[30,-15])};
  assert.ok(travelOffset(a,0)*travelOffset(a,512)<0);
  for(const seed of [0,512]){
    assert.deepEqual(lanePoint(a,30,null,b,seed),lanePoint(b,0,a,null,seed));
  }
});
test('observed wall and balcony colours take precedence over estimates',()=>{
  const b={id:'house',passport:{arch_class:'panel_soviet',balconies:'loggia'}};
  const app={source:'osm',pri_hex:'#ceddfe',balcony_hex:'#726150'};
  assert.deepEqual(localFinish(b,app),app);
  assert.equal(balconyFinish(app,32,1,3,false),app.balcony_hex);
  const estimate=localFinish(b,{source:'fallback_passport'});
  assert.match(estimate.balcony_hex,/^#[a-f0-9]{6}$/);
  assert.deepEqual(estimate,localFinish(b,{source:'fallback_passport'}));
});
test('a bus serves the near-side stop once, then pulls away',()=>{
  const t={ready:true,data:{environment:{
    street_furniture:[{kind:'bus_stop',x:35,y:-4}],
    roads_centerlines:[{id:'main',kind:'primary',width_m:7,coords_m:[[0,0],[150,0]]}],
    bridges:[],railways:[]
  }}};
  const [seg,reverse]=graphFor(t);
  assert.deepEqual(seg.stops,[35]);
  assert.equal(reverse.stops,undefined);
  const bus={type:'bus',speed:10,v:10,x:0,y:-seg.offset,s:0,angle:0,phase:0,seed:7,seg};
  const sim=Object.create(Life.prototype);
  Object.assign(sim,{world:{height:()=>0},network:new Map(),movers:[bus],pool:{draw(){}},
    shadow:{count:0,setMatrixAt(){}},obj:{position:{set(){}},rotation:{set(){}},scale:{set(){}},updateMatrix(){}}});
  let waiting=0;
  for(let i=0;i<320;i++){
    assert.ok(sim.advance(bus,.05,{mode:'drone',x:0,y:0},i*.05));
    if(bus.v<.1&&Math.abs(bus.x-35)<1)waiting++;
  }
  assert.ok(waiting>55&&waiting<145);
  assert.ok(bus.x>55);
});

import {Bodycam} from '../debug_renderer/district/bodycam.js';

test('stabilized walking retains sway at a slower tempo independent of frame rate',()=>{
  for(const fps of [30,60,144]){
    const mount=new Bodycam();
    mount.reset(0,0);
    let crossings=0,peak=0;
    for(let i=0;i<fps*10;i++){
      const before=mount.side;
      mount.update(1/fps,0,0,3.64,0,true,true);
      if(before<0&&mount.side>=0)crossings++;
      peak=Math.max(peak,Math.abs(mount.side));
    }
    assert.equal(crossings,7);
    assert.ok(peak>.057&&peak<=.058);
    for(let i=0;i<fps;i++)mount.update(1/fps,0,0,0,0,true,true);
    assert.ok(Math.abs(mount.side)<.0001);
  }
});

test('bodycam damps sudden turns, settles and resets on travel',()=>{
  const mount=new Bodycam();
  mount.reset(0,0);
  const turn=()=>mount.update(1/60,.4,-.2,7.34,2,true,false);
  turn();
  assert.ok(mount.yaw>0&&mount.yaw<.08);
  for(let i=0;i<25;i++)turn();
  assert.ok(Math.abs(mount.yaw-.4)<.001);
  assert.equal(mount.roll,0);
  assert.equal(mount.lift,0);
  mount.reset(2,1);
  assert.equal(mount.yaw,2);
  assert.equal(mount.pitch,1);
});

test('both directions keep moving lanes on the road side of a railing',()=>{
  const environment={bridges:[],paths:[],railways:[],street_furniture:[],roads_centerlines:[
    {kind:'tertiary',coords_m:[[0,0],[24,0]],width_m:8,edge_insets_m:[-2.68]}
  ]};
  const lanes=graphFor({data:{environment}}).map(seg=>lanePoint(seg,12,null,null)[1]);
  assert.equal(lanes.length,2);
  assert.ok(lanes.every(y=>y+1<1.5&&y-1>-4));
  assert.ok(Math.abs(lanes[0]-lanes[1])>2.4);
});

import {roadSpeed} from '../debug_renderer/district/life.js';

function trafficFixture(){
  const sim=Object.create(Life.prototype);
  const world={tiles:new Map(),height:()=>0,space:{clear:()=>true},revision:1};
  Object.assign(sim,{world,network:new Map(),used:new Set(),movers:[],lastPlan:0,pool:{draw(){}},
    shadow:{count:0,setMatrixAt(){}},obj:{position:{set(){}},rotation:{set(){}},scale:{set(){}},updateMatrix(){}}});
  function add(x,kind='motorway'){
    const road={id:'road',kind,coords_m:[[x,0],[x+500,0]],width_m:7,oneway:1};
    const t={dist:0,ready:true,data:{bounds_m:{min_x:x,max_x:x+500,min_y:-250,max_y:250},
      environment:{roads_centerlines:kind==='tram'?[]:[road],railways:kind==='tram'?[road]:[],bridges:[],street_furniture:[]}}};
    world.tiles.set(x,t);sim.link();
    return t;
  }
  return {sim,add};
}

test('cars keep progress on refit, wait at a missing tile and drive through once it loads',()=>{
  const {sim,add}=trafficFixture(),t=add(-500);
  const m={type:'sedan',s:492,x:-8,y:0,angle:0,phase:0,seed:1,pace:.95,v:12,seg:t.graph[0]};
  sim.movers.push(m);sim.used.add(m.seed);
  const old=m.seg;
  t.graph=null;sim.link();
  assert.equal(sim.movers[0],m);
  assert.notEqual(m.seg,old);
  assert.equal(m.s,492);
  const tick=()=>assert.ok(sim.advance(m,.05,{mode:'drone',x:0,y:0},0));
  for(let i=0;i<80;i++)tick();
  assert.ok(m.x<=0&&m.v<.1);
  const next=add(0);
  for(let i=0;i<60;i++)tick();
  assert.equal(m.seg.t,next);
  assert.ok(m.x>8&&m.v>7);
});

test('long highways support multiple moving cars and directional speed limits',()=>{
  const {sim,add}=trafficFixture();
  add(-250);sim.plan(0,0,2);
  assert.ok(sim.movers.length>=5);
  assert.ok(sim.movers.every(m=>m.type==='bus'?m.v===17:m.v>20));
  const road={kind:'primary',maxspeed:'50','maxspeed:backward':'20 mph'};
  assert.equal(roadSpeed(road,1),50/3.6);
  assert.ok(Math.abs(roadSpeed(road,-1)-8.94)<.01);
});

test('tram headway follows the track across a tile cut',()=>{
  const {sim,add}=trafficFixture(),a=add(-500,'tram'),b=add(0,'tram');
  const tram={type:'tram',s:460,x:-40,y:0,angle:0,phase:0,seed:2,speed:8,v:8,seg:a.graph[0]};
  sim.movers.push(tram,{type:'tram',seg:b.graph[0],s:12});
  for(let i=0;i<120;i++)assert.ok(sim.advance(tram,.05,{mode:'drone',x:0,y:0},0));
  assert.ok(tram.x<-27&&tram.v<1);
});

test('resampling an edge retains the physical position and lane seed',()=>{
  const {sim,add}=trafficFixture(),t=add(0);
  const m={s:217,seed:77,seg:t.graph[0]};
  sim.movers.push(m);sim.used.add(m.seed);
  t.data.environment.roads_centerlines[0].coords_m=[[0,0],[210,0],[500,0]];
  t.graph=null;sim.link();
  assert.equal(sim.movers[0],m);
  assert.equal(m.seg,t.graph[1]);
  assert.ok(Math.abs(m.s-7)<1e-6);
  assert.ok(sim.used.has(77));
});

test('ordered transit ways take the mapped branch and reject unrelated continuations',()=>{
  const {sim,add}=trafficFixture(),t=add(0);
  const route={id:70,index:0,sign:1,mode:'bus',ref:'17'};
  t.data.environment.roads_centerlines=[
    {id:'in',kind:'primary',width_m:7,coords_m:[[0,0],[20,0]],routes:[route]},
    {id:'straight',kind:'primary',width_m:7,coords_m:[[20,0],[70,0]]},
    {id:'turn',kind:'secondary',width_m:7,coords_m:[[20,0],[20,90]],routes:[{...route,index:1}]}
  ];
  t.graph=null;sim.link();
  assert.equal(sim.next(t.graph[0],100,route).road.id,'turn');
  assert.equal(sim.next(t.graph[0],100,{...route,id:70}).routes[0].ref,'17');
  assert.equal(t.graph[1].routes.length,0);
});

test('each rail mode dwells at the stop and starts again',()=>{
  for(const kind of ['rail','subway','tram']){
    const {sim,add}=trafficFixture(),t=add(0,'tram');
    const env=t.data.environment;
    Object.assign(env.railways[0],{kind,underground:kind==='subway'});
    env.rail_stops=[{name:'Central',mode:kind,x:92,y:0}];
    t.graph=null;sim.link();
    const m={type:kind,s:0,x:0,y:0,angle:0,phase:0,seed:1,speed:19,v:19,seg:t.graph[0]};
    sim.movers.push(m);
    let waiting=0;
    for(let i=0;i<520;i++){
      assert.ok(sim.advance(m,.05,{mode:'drone',x:85,y:0},i*.05));
      if(m.v<.05&&Math.abs(m.x-92)<1)waiting++;
    }
    assert.ok(waiting>170&&waiting<230);
    assert.equal(m.station,'Central');
    assert.ok(m.x>110);
  }
});

import {Passenger} from '../debug_renderer/district/transit.js';
import {cabins,opening,localPoint,worldPoint,metroHalls} from '../debug_renderer/district/carriages.js';

test('sliding doors stay closed in motion and finish closing before departure',()=>{
  const m={arrival:1,until:10,v:0};
  assert.equal(opening(m,1),0);
  assert.ok(opening(m,1.66)>.49&&opening(m,1.66)<.51);
  assert.equal(opening(m,4),1);
  assert.equal(opening(m,9.9),0);
  m.v=1;
  assert.equal(opening(m,4),0);
});

test('boarding requires an open door on the correct side, walk through and alight from car two',()=>{
  for(const type of Object.keys(cabins)){
    const spec=cabins[type],car={x:22,y:7,angle:.67,pitch:0,z:0};
    const rear={...car,...worldPoint(car,-spec.length-.45,0)};
    const m={cars:[car,rear],type,side:-1,open:0,...car};
    const p={z:0,yaw:0,mode:'walk',syncCamera(){}};
    const a=Object.assign(Object.create(Passenger.prototype),{p,platforms:[],hint:{},
      game:{world:{floor:()=>0},life:{movers:[m]},sim:4}});
    const move=(u,v)=>{
      const q=worldPoint(car,u,v);a.dx=q.x-car.x;a.dy=q.y-car.y;
    };
    const position=(u,v)=>Object.assign(p,worldPoint(car,u,v));
    move(0,.1);position(spec.doors[0],-spec.width/2-.4);
    assert.equal(a.vehicles(),false);
    m.open=1;position(spec.doors[0],spec.width/2+.4);move(0,-.1);
    assert.equal(a.vehicles(),false);
    move(0,.1);position(spec.doors[0]+1,-spec.width/2-.4);
    assert.equal(a.vehicles(),false);
    position(spec.doors[0],-spec.width/2-.4);
    assert.ok(a.vehicles());
    move(0,-a.seat.v);a.cabin(.05);
    move(-.15,0);
    for(let i=0;i<100&&a.seat.i===0;i++)a.cabin(.05);
    assert.equal(a.seat.i,1);
    move(spec.doors.at(-1)-a.seat.u,0);a.cabin(.05);
    move(0,-.15);
    for(let i=0;i<14&&a.ride;i++)a.cabin(.05);
    assert.equal(a.ride,null);
    assert.ok(localPoint(rear,p).v<-spec.width/2);
  }
});

test('parallel metro tracks share an island only when there is room',()=>{
  for(const width of [4,14]){
    const halls=metroHalls([{railways:[0,width].map(y=>({underground:true,coords_m:[[0,y],[100,y]]})),
      rail_stops:[0,width].map(y=>({x:50,y,mode:'subway',name:'Central'}))}]);
    assert.equal(!!halls[0].island,width===14);
    assert.equal(halls[0].y>0,width===14);
    assert.equal(halls[1].y<width,width===14);
  }
});

import {approach} from '../debug_renderer/district/journey.js';

test('a passenger train crosses a clipped way without relation tags and wakes 200 track metres before a stop',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'tram'),u=add(500,'tram');
  const route={id:81,index:3,sign:1,mode:'train'};
  Object.assign(t.data.environment.railways[0],{kind:'rail',routes:[route]});
  u.data.environment.railways[0].kind='rail';
  const stop={id:'osm:node/9',x:610,y:0,mode:'rail',name:'End'};
  u.data.environment.rail_stops=[stop];
  t.graph=u.graph=null;sim.link();
  const m={type:'rail',seg:t.graph[0],route,seed:1,phase:0,x:410,y:0,angle:0,v:21,speed:21,s:410,riding:true};
  const loc=approach(sim,m,stop,0);
  assert.equal(loc.seg,m.seg);
  assert.equal(loc.s,410);
  assert.equal(loc.meters,200);
  sim.movers.push(m);
  for(let i=0;i<320;i++)assert.ok(sim.advance(m,.05,{mode:'walk',x:m.x,y:m.y},i*.05));
  assert.equal(m.stationId,stop.id);
  assert.ok(m.open>.9);
});

test('passenger waits with open doors at a terminus even if the rails run on',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'tram');
  t.data.environment.rail_stops=[{mode:'tram',id:'last',x:50,y:0}];
  t.graph=null;sim.link();
  const m={type:'tram',route:{id:5,terminal:'last'},seg:t.graph[0],riding:true,
    s:50,x:50,y:0,angle:0,seed:2,phase:0,v:0,speed:11};
  for(let i=0;i<420;i++)sim.advance(m,.05,{x:50,y:0},i*.05);
  assert.equal(m.v,0);assert.equal(m.open,1);
});

test('short approach reserves space for the last carriage',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'tram');
  const stop={id:'start',x:147,y:0,mode:'subway'};
  t.data.environment.railways[0].kind='subway';
  t.data.environment.rail_stops=[stop];t.graph=null;sim.link();
  const m={type:'subway',seg:t.graph[0],seed:1,cars:Array(4)};
  const pos=approach(sim,m,stop,0);
  assert.ok(pos.s>52&&pos.meters>90);
  assert.ok(sim.initialTrail({...m,...pos}).at(-1).d>=52.35);
});

import {orderedStops} from '../debug_renderer/district/journey.js';

test('route menu stops at the terminus on linear routes and wraps on loop routes',()=>{
  const stops=['a','b','c','d'].map((id,i)=>({x:i*350,y:0,id}));
  const m={x:390,y:0,angle:0,stationId:'b'};
  const order=(state,ahead=[],list=stops)=>orderedStops(list,state,ahead).map(s=>s.id).join('');
  // Linear route: show only upcoming stops up to the terminus
  assert.equal(order(m),'cd');
  assert.equal(order({...m,stationId:null}),'cd');
  assert.equal(order(m,[stops[1],stops[3]]),'d');
  assert.equal(order({...m,wakeStop:'a'}),'abcd');
  assert.equal(order({...m,stationId:'d'}),'d');
  assert.equal(orderedStops(stops,m)[1].angle,0);
  // Loop route: wrap passed stops to the end
  const loop={...m,route:{loop:true}};
  assert.equal(order(loop),'cdab');
  assert.equal(order(loop,[stops[1],stops[3]]),'dabc');
  assert.equal(orderedStops([...stops,stops[0]],{...m,stationId:'d'}).length,4);
  assert.equal(orderedStops(stops,loop)[1].angle,0);
});

test('a short offline track still allows waking at the platform and opening doors',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'tram');
  const stop={id:'platform',x:36,y:0,mode:'rail',name:'Platform'};
  t.data.environment.railways[0].kind='rail';
  t.data.environment.rail_stops=[stop];t.graph=null;sim.link();
  const m={type:'rail',seg:t.graph[0],seed:1,cars:Array(4),v:0,speed:21,angle:0,phase:0,x:36,y:0,riding:true};
  const loc=approach(sim,m,stop,0);
  assert.equal(loc.meters,0);
  Object.assign(m,loc);
  for(let i=0;i<32;i++)sim.advance(m,.05,{x:36,y:0},i*.05);
  assert.equal(m.stationId,stop.id);
  assert.equal(m.open,1);
});

import {dispatch,departure,nearbyServices,upcoming} from '../debug_renderer/district/timetable.js';
import {homeDoor} from '../debug_renderer/district/interior.js';

test('a bus is dispatched by the clock, holds the right lane and opens at the curb',()=>{
  const {sim,add}=trafficFixture(),t=add(0);
  const road=t.data.environment.roads_centerlines[0];
  Object.assign(road,{width_m:10.8,lanes:3,routes:[{mode:'bus',id:10,ref:'X2',sign:1}]});
  t.data.environment.street_furniture.push({kind:'bus_stop',id:'s',x:180,y:-6,name:'Square'});
  t.graph=null;sim.link();
  const [stop]=nearbyServices(sim,{x:180,y:-6,z:0},false);
  assert.equal(stop.route.ref,'X2');
  const due=departure(stop,200);
  dispatch(sim,due-50,180,-6);assert.equal(sim.movers.length,0);
  sim.visible=()=>true;
  dispatch(sim,due-9,180,-6);assert.equal(sim.movers.length,0);
  sim.visible=()=>false;
  dispatch(sim,due-8,180,-6);dispatch(sim,due-7,180,-6);
  assert.equal(sim.movers.length,1);
  const [bus]=sim.movers;
  assert.equal(upcoming(sim,bus).name,'Square');
  for(let i=0;i<320&&!(bus.open>.9);i++)sim.advance(bus,.05,{mode:'drone',x:170,y:0},due-8+i*.05);
  assert.ok(bus.open>.9&&Math.abs(bus.x-180)<.6);
  assert.ok(bus.y< -3.8&&bus.y> -4.1);
});

test('a following car passes a stopped bus smoothly only with room',()=>{
  for(const occupied of [true,false]){
    const {sim,add}=trafficFixture(),t=add(0),seg=t.graph[0];
    const car={seg,s:20,x:20,y:-1.75,angle:0,seed:1,phase:0,type:'sedan',v:12,pace:1};
    const bus={seg,s:43,x:43,y:-1.75,angle:0,seed:2,type:'bus',v:0,riding:true};
    sim.movers=[car,bus];
    if(occupied)sim.movers.push({...bus,y:1.75,seed:3});
    for(let i=0;i<170;i++){
      const y=car.y;
      sim.advance(car,.05,{mode:'walk',x:43,y:-1.75,riding:true,z:0},i*.05,false);
      assert.ok(Math.abs(car.y-y)<.12);
      assert.ok(Math.abs(car.x-43)>7.45||Math.abs(car.y+1.75)>2.1);
    }
    assert.ok(occupied?car.x<36:car.x>50);
  }
});

test('route projection binds a platform-only stop to its own line',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'tram'),route={mode:'tram',id:2,sign:1};
  t.data.environment.railways[0].routes=[route];t.graph=null;sim.link();
  const m={seg:t.graph[0],route,type:'tram',seed:123};
  const loc=approach(sim,m,{x:390,y:13,id:'platform'},0);
  assert.equal(loc.s,190);assert.equal(loc.projected.s,390);
  assert.equal(approach(sim,{...m,route:{id:3}},{x:390,y:13,id:'other'},0),null);
});

test('home door sensor uses the rendered position even without a supplied normal',()=>{
  const item={b:{ground_elevation_m:0,entrances:[{x_m:.2,y_m:0}]},rings:[[[0,0],[10,0],[10,9],[0,9]]]};
  const world={space:{lookup:()=>[item]}};
  const d=homeDoor(world,{x:1,y:-.45,z:0});
  assert.equal(d.x,1.04);assert.equal(d.y,0);
  assert.equal(homeDoor(world,{x:1,y:.3,z:0}),undefined);
});

function crossroads(lights=false){
  const {sim,add}=trafficFixture(),t=add(-250),env=t.data.environment;
  // Both approaches have short OSM edges inside the braking zone.
  env.roads_centerlines=[0,1].map(axis=>({
    id:'axis'+axis,kind:'secondary',width_m:6.6,lanes:2,oneway:1,
    routes:[{id:axis+1,mode:'bus',index:0}],coords_m:[-210,-4,0,3,210].map(n=>axis?[0,n]:[n,0])
  }));
  if(lights)env.street_furniture.push({kind:'traffic_signals',x:0,y:0,yaw_rad:0,road_width_m:6.6});
  t.graph=null;sim.link();
  function driver(axis,pos,seed,type='sedan',v=11){
    const seg=t.graph.find(a=>a.road.id==='axis'+axis&&a.e.a[axis]<=pos&&pos<a.e.b[axis]);
    const s=pos-seg.e.a[axis],angle=seg.e.angle;
    const [x,y]=seg.e.at(s,travelOffset(seg,type==='bus'?0:seed));
    const m={x,y,seg,s,angle,v,pace:1,phase:0,seed,type,route:seg.routes[0]};
    sim.movers.push(m);
    return m;
  }
  let time=0;
  function tick(player={mode:'drone',x:0,y:0}){
    for(const m of sim.movers)if(!m.parked&&Math.max(m.x,m.y)<180){
      assert.ok(sim.advance(m,.05,player,time,false));
    }
    time+=.05;
  }
  return {sim,driver,tick};
}

test('crossing queues clear around a passenger bus without overlapping, in either update order',()=>{
  for(const reverse of [false,true]){
    const {driver,tick,sim}=crossroads();
    const bus=driver(0,-29,1,'bus');
    bus.riding=true;
    for(let i=0;i<4;i++)driver(1,-26-i*13,2+i);
    if(reverse)sim.movers.reverse();
    const cars=sim.movers.filter(m=>m!==bus);
    for(let i=0;i<400&&(bus.x<12||cars.some(m=>m.y<12));i++){
      tick();
      for(const m of cars)assert.ok(Math.abs(bus.x-m.x)>6.1||Math.abs(bus.y-m.y)>3.5);
    }
    assert.ok(bus.x>11&&cars.every(m=>m.y>11));
  }
});

test('a blocked exit holds a bus outside, lets cross traffic pass and releases when clear',()=>{
  const {driver,tick}=crossroads();
  const obstacle=driver(0,15,2,'sedan',0);
  obstacle.parked=true;
  const bus=driver(0,-35,1,'bus'),side=driver(1,-49,3);
  for(let i=0;i<140;i++)tick();
  assert.ok(bus.x< -10&&bus.v<.1&&!bus.cross);
  assert.ok(side.y>12);
  obstacle.parked=false;
  for(let i=0;i<110;i++)tick();
  assert.ok(bus.x>12);
});

test('one signal node gives perpendicular approaches opposite phases across short edges',()=>{
  const {driver,tick}=crossroads(true);
  const a=driver(0,-36,1),b=driver(1,-36,2);
  for(let i=0;i<150;i++)tick();
  assert.ok(a.x>12&&b.y< -7&&b.v<.1);
  for(let i=0;i<320;i++)tick();
  assert.ok(b.y>12);
});

test('a player blocking one approach cannot hold a reservation on behalf of the queue',()=>{
  const {driver,tick}=crossroads();
  const a=driver(0,-14,1),b=driver(1,-60,2);
  const player={mode:'drive',yaw:-Math.PI/2,x:-4.7,y:-1.65,z:0};
  tick(player);
  assert.ok(a.cross);
  for(let i=0;i<200;i++)tick(player);
  assert.ok(a.x< -9&&b.y>12);
  for(let i=0;i<100;i++)tick();
  assert.ok(a.x>12);
});

import {reservedTrack,trackGap} from '../debug_renderer/district/rail.js';

test('a clipped rail joint links adjacent route members without jumping onto a parallel track',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'tram');
  const route={id:81,index:7,mode:'train',sign:1};
  const rail=(id,coords_m,index)=>({id,coords_m,kind:'rail',routes:[{...route,index}]});
  t.data.environment.railways=[rail('a',[[0,0],[59.61,0]],7),
    rail('b',[[60,0],[500,0]],8),rail('c',[[60,4],[500,4]],8)];
  t.graph=null;sim.link();
  const a=t.graph[0],b=sim.next(a,1,route);
  assert.equal(b.road.id,'b');
  assert.ok(sim.incoming.get(b.u).includes(a));
  const lead={type:'rail',seg:b,s:155,x:215,y:0,seed:1,angle:0,route,v:0};
  const rear={type:'rail',seg:a,s:45,x:45,y:0,seed:2,angle:0,route,v:24,speed:24,phase:0};
  sim.movers=[lead];
  assert.ok(reservedTrack(sim,rear));
  assert.ok(!reservedTrack(sim,{...rear,seg:t.graph.find(a=>a.road.id==='c'),y:4,x:105}));
  sim.movers.push(rear);
  for(let i=0;i<200;i++)sim.advance(rear,.05,{mode:'drone',x:100,y:0},i*.05,false);
  assert.ok(trackGap(sim,rear,250)>=88&&rear.v<1);
  sim.movers.shift();
  for(let i=0;i<60;i++)sim.advance(rear,.05,{mode:'drone',x:100,y:0},10+i*.05,false);
  assert.ok(rear.v>6);
});

test('a scooter filters slowly through a wide queue and uses a small shadow',()=>{
  const {sim,add}=trafficFixture(),t=add(0),seg=t.graph[0];
  const m={seg,type:'scooter',phase:0,seed:1,angle:0,x:20,y:-1.75,s:20,v:6,speed:10};
  const cars=[-1.75,1.75].map((y,i)=>({seg,type:'sedan',s:36,x:36,y,seed:2+i,angle:0,v:0}));
  sim.movers=[m,...cars];
  let shadow;
  sim.obj.scale.set=(l,h,w)=>shadow=[l,w];
  sim.pool.draw=kind=>assert.notEqual(kind,'brakes');
  for(let i=0;i<110;i++){
    sim.advance(m,.05,{mode:'drone',x:0,y:0},i*.05);
    if(Math.abs(m.x-36)<3.25)assert.ok(Math.abs(m.y)<.38&&m.v<7);
  }
  assert.ok(m.x>40);
  assert.ok(shadow[0]<2&&shadow[1]<.7);
});

test('a bus leaves the curb without rotating sideways',()=>{
  const {sim,add}=trafficFixture(),t=add(0),seg=t.graph[0];
  const bus={seg,type:'bus',phase:0,seed:0,angle:0,x:60,y:-2.07,s:60,curb:.32,v:0,speed:13};
  sim.movers=[bus];
  for(let i=0;i<70;i++){
    sim.advance(bus,.05,{mode:'drone',x:0,y:0},i*.05,false);
    assert.ok(Math.abs(bus.angle)<.12);
  }
  assert.ok(bus.x>70&&bus.curb===0);
});

test('overlapping routes cannot dispatch against an approaching train or into a turnout',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'tram');
  const rail=(id,coords_m)=>({id,coords_m,kind:'rail'});
  t.data.environment.railways=[rail('main',[[0,0],[300,0],[600,0],[900,0]]),
    rail('branch',[[0,40],[300,0]])];
  t.graph=null;sim.link();
  const train=(seg,x,y)=>({seg,s:20,x,y,angle:seg.e.angle,seed:1,type:'rail'});
  sim.movers=[train(t.graph[0],20,0)];
  assert.ok(reservedTrack(sim,train(t.graph[5],880,0)));
  assert.ok(reservedTrack(sim,train(t.graph[6],20,37)));
});

test('pavement scooters wait behind a walker and move when the path clears',()=>{
  const {sim,add}=trafficFixture(),t=add(0);
  t.data.environment.paths=[{kind:'footway',width_m:2.2,coords_m:[[0,0],[100,0]]}];
  t.graph=null;sim.link();
  const seg=t.graph.find(a=>a.kind==='walk');
  const rider={type:'scooter',seg,x:0,y:0,s:0,angle:0,v:4,speed:4,phase:0,seed:1};
  const walker={type:'walk',seg,x:8,y:0,z:0};
  sim.movers=[rider,walker];
  for(let i=0;i<90;i++)sim.advance(rider,.05,{mode:'drone',x:0,y:0},i*.05,false);
  assert.ok(rider.x<6.4&&rider.v<.1);
  sim.movers.pop();
  for(let i=0;i<60;i++)sim.advance(rider,.05,{mode:'drone',x:0,y:0},5+i*.05,false);
  assert.ok(rider.x>12);
});

import {PerspectiveCamera} from '../debug_renderer/vendor/three.js';
import {exchange,animateTransfers} from '../debug_renderer/district/passengers.js';

test('occupied seats reject a click, free seats follow the car, second click stands up',()=>{
  for(const [type,spec] of Object.entries(cabins)){
    const car={x:12,y:35,z:3,angle:.63,pitch:0},camera=new PerspectiveCamera(65,1,.05,30);
    const m={type,cars:[car],occupants:[[]],open:0};
    const p={yaw:0,view:{camera},syncCamera(){}};
    const a=Object.assign(Object.create(Passenger.prototype),{ride:m,p,dx:0,dy:0,heading:car.angle,hint:{},game:{notify(){}}});
    for(const seat of spec.seats){
      const eye=worldPoint(car,seat.u,0),aim=worldPoint(car,seat.u,seat.v);
      camera.position.set(eye.x,car.z+spec.floor+1.63,-eye.y);
      camera.lookAt(aim.x,car.z+spec.floor+.5,-aim.y);
      a.seat={i:0,u:seat.u,v:0};
      m.occupants[0][seat.id]={};
      assert.ok(a.clickSeat(0,0));assert.ok(!m.playerSeat);
      m.occupants[0][seat.id]=null;
      assert.ok(a.clickSeat(0,0));assert.equal(m.playerSeat.id,seat.id);
      car.x+=.1;car.angle+=.01;a.cabin(.05);
      assert.ok(Math.abs(localPoint(car,p).v-seat.v)<1e-6);
      assert.ok(Math.abs(p.eye-p.z-1.35)<1e-6);
      a.clickSeat(0,0);assert.equal(a.seat.v,0);assert.equal(m.playerSeat,null);
    }
  }
});

test('passengers leave and board through open doors, preserving player reservation and identities',()=>{
  for(const [type,spec] of Object.entries(cabins)){
    const car={x:0,y:0,z:0,pitch:0,angle:0};
    const m={type,cars:[car],seed:15,arrival:1,until:9,open:0,side:-1,occupants:[[]]};
    const off={seed:1},on={seed:2};
    const dest=spec.seats.at(-1),origin=spec.seats[0];
    m.playerSeat={i:0,id:dest.id};m.occupants[0][origin.id]=off;
    const area={places:[{x:spec.doors[0],y:3,z:0},{x:spec.doors.at(-1),y:3,z:0,who:on}]};
    exchange(m,area,2);assert.equal(m.transfers,undefined);
    m.open=1;exchange(m,area,2);
    assert.equal(m.transfers.length,2);
    const steps=[];
    const life={showWalker(p){steps.push(p);}};
    animateTransfers(life,m,2.4);
    assert.equal(steps.length,2);
    animateTransfers(life,m,8);
    assert.equal(m.transfers.length,0);
    assert.equal(area.places[0].who,off);assert.equal(area.places[1].who,null);
    assert.ok(m.occupants[0].includes(on));assert.ok(!m.occupants[0][dest.id]);
    exchange(m,area,8);assert.equal(m.transfers.length,0);
  }
});

test('a bus cannot rotate while stopped or reopen doors after queuing at the same stop',()=>{
  const {sim,add}=trafficFixture(),t=add(0),seg=t.graph[0];
  Object.assign(seg,{stops:[60],stopIds:[1],stopNames:['West'],stopRoutes:[null]});
  const m={type:'bus',seed:7,seg,x:60,y:-1.75,s:60,angle:0,v:0,speed:14,phase:0};
  sim.movers=[m];
  const p={mode:'walk',x:66,y:-1.75,z:0};
  for(let i=0;i<600;i++)sim.advance(m,.05,p,i*.05,false);
  assert.equal(m.arrival,0);assert.equal(m.angle,0);assert.equal(m.x,60);
  assert.ok(m.until<10);
});

test('the arrival clip already announces the next stop, even after a refit',()=>{
  const car={x:0,y:0,z:0,angle:0,pitch:0},calls=[];
  const seg={e:edge([0,0],[500,0]),stops:[35,36.2,245],stopNames:['East','East','West'],stopIds:[1,2,3],stopRoutes:[]};
  const m={type:'bus',seg,s:0,v:8,until:0,cars:[car]};
  const p={yaw:0,sound:{announce(...args){calls.push(args);}},syncCamera(){}};
  const a=Object.assign(Object.create(Passenger.prototype),{ride:m,p,dx:0,dy:0,heading:0,hint:{},
    seat:{i:0,u:0,v:0},game:{sim:2,life:{next(){}}}});
  let cancelled=0;p.sound.cancelAnnouncement=()=>cancelled++;
  a.cabin();assert.equal(calls.length,1);
  Object.assign(m,{v:0,s:35,sinceStop:0,station:'East',stationId:1,arrival:5,until:10});
  a.game.sim=6;a.cabin();m.seg={...seg};m.v=8;
  for(let i=0;i<16;i++){a.game.sim=11+i;m.s=35+i*8;m.sinceStop=i*8;a.cabin();}
  assert.equal(cancelled,1);
  assert.deepEqual(calls,[['East',true,true,'West']]);
});

import {stairStep,stairPlan} from '../debug_renderer/district/interior.js';
import {subwayLevels,platformGate} from '../debug_renderer/district/carriages.js';
import {stationPlan,platformAccess} from '../debug_renderer/district/station.js';
import {Crowds} from '../debug_renderer/district/passengers.js';

test('a pavement scooter goes around a person on a wide path without crossing the edge',()=>{
  const {sim,add}=trafficFixture(),t=add(0);
  t.data.environment.paths=[{kind:'pedestrian',width_m:3.6,coords_m:[[0,0],[100,0]]}];
  t.graph=null;sim.link();
  const seg=t.graph.find(s=>s.kind==='walk');
  const rider={type:'scooter',seg,x:0,y:-seg.offset,s:0,angle:0,v:4,speed:4,phase:0,seed:1};
  sim.movers=[rider,{type:'walk',seg,x:9,y:-.2,z:0}];
  for(let i=0;i<145;i++){
    sim.advance(rider,.05,{mode:'drone',x:0,y:0},i*.05,false);
    assert.ok(Math.abs(rider.y)<=1.4);
    if(Math.abs(rider.x-9)<1.1)assert.ok(Math.abs(rider.y+.2)>.78);
  }
  assert.ok(rider.x>15);
});

test('a car signals before moving and eases off at the end of the lane change',()=>{
  const {sim,add}=trafficFixture(),seg=add(0).graph[0];
  const m={type:'sedan',s:10,seg,x:10,y:-1.75,phase:0,seed:1,v:7,angle:0,pace:1};
  sim.movers=[m,{type:'bus',seg,s:39,x:39,y:-1.75,seed:2,v:0,angle:0}];
  let notice=0,lateral=0,prev=0;
  for(let i=0;i<125;i++){
    const y=m.y;
    sim.advance(m,.05,{mode:'drone',x:0,y:0},i*.05,false);
    if(m.blink&&m.y===-1.75)notice++;
    lateral=(m.y-y)/.05;
    assert.ok(Math.abs(lateral-prev)<.13&&Math.abs(lateral)<1.7);
    prev=lateral;
  }
  assert.ok(notice>=11&&m.y>1.7&&!m.blink);
});

test('drivers back away from a crossing conflict only if the rear is clear',()=>{
  for(const clear of [false,true]){
    const {sim,add}=trafficFixture(),seg=add(0).graph[0];
    const m={type:'sedan',s:30,seg,x:30,y:-1.75,phase:0,seed:3,v:0,angle:0,pace:1};
    sim.movers=[m,{type:'bus',seg,s:34,x:34,y:-1.75,seed:2,v:0,angle:Math.PI/2}];
    if(!clear)sim.movers.push({...m,x:24,s:24,seed:4});
    let min=30;
    for(let i=0;i<105;i++){
      sim.advance(m,.05,{mode:'drone',x:0,y:0},i*.05,false);
      min=Math.min(min,m.x);
    }
    assert.ok(clear?min<28.6:min===30);
  }
});

test('the 30-second fallback is limited to motor traffic, never pedestrians',()=>{
  for(const person of [true,false]){
    const {sim,add}=trafficFixture(),seg=add(0).graph[0];
    const m={type:'bus',s:30,seg,x:30,y:-1.75,phase:0,seed:1,v:0,angle:0,pace:1};
    sim.movers=[m,{type:person?'walk':'sedan',seg:person?{kind:'walk'}:seg,x:38,y:-1.75,seed:2,v:0,angle:0}];
    for(let i=0;i<730;i++){
      sim.advance(m,.05,{mode:'drone',x:0,y:0},i*.05,false);
      if(i<595)assert.ok(m.x<33);
    }
    assert.ok(person?m.x<33:m.x>44);
  }
});

test('stairwell can be walked to the roof and back, never across the centre railing',()=>{
  const section={height_m:24,base_m:0,footprint_m:[[-5,0],[5,0],[5,10],[-5,10]]};
  const door={x:0,y:0,yaw_rad:0,house:{ground_elevation_m:0,passport:{levels:8},sections:[section],roof_access:true}};
  const plan=stairPlan(door,0);
  assert.ok(plan.roof&&plan.lift);
  let p={u:1.55,v:-.7,h:0};
  const to=(u,v)=>{
    const start=p;
    for(let j=1;j<=75;j++){
      const q=stairStep(plan,p,start.u+(u-start.u)*j/75,start.v+(v-start.v)*j/75);
      assert.ok(q&&Math.abs(q.h-p.h)<.1);p=q;
    }
  };
  assert.equal(stairStep(plan,{u:4,v:-.5,h:.6},4,.5),undefined);
  for(const sign of [1,-1])for(let i=0;i<8;i++){
    to(1.6,-sign*.7);to(plan.turn+.52,-sign*.7);to(plan.turn+.52,sign*.7);to(1.6,sign*.7);
    assert.equal(p.h,(sign>0?i+1:7-i)*3);
  }
  door.house.roof_access=false;
  assert.ok(!stairPlan(door,0).roof);
});

test('a transfer joins two depths and two entrances with continuous walkable grades',()=>{
  const tracks=['A','B'].map((ref,i)=>({id:i,underground:true,routes:[{ref,mode:'subway'}],
    coords_m:i?[[0,10],[0,190]]:[[-150,0],[150,0]]}));
  subwayLevels(tracks,new Map(),()=>142);
  const halls=metroHalls([{railways:tracks,rail_stops:[{x:0,y:0},{x:0,y:30}].map((p,id)=>({...p,name:'Exchange',mode:'subway',id}))}]);
  assert.ok(Math.abs(halls[0].z-halls[1].z)>=10);
  const portals=[-1,1].map(s=>({mode:'subway',x:s*86,y:20,name:'Exchange',yaw_rad:s*Math.PI/2}));
  const plan=stationPlan({metro:{halls},portals,game:{world:{height:()=>142}}},portals[0],halls[0]);
  assert.equal(plan.ends.length,3);
  assert.equal(plan.ends.filter(q=>q.portal).length,1);
  const other=stationPlan({metro:{halls},portals,game:{world:{height:()=>142}}},portals[1],halls[0]);
  assert.equal(other.ends.find(q=>q.portal).portal,portals[1]);
  assert.ok(plan.ends[0].x*other.ends[0].x<0);
  for(const q of plan.ends){
    if(q.hall)assert.equal(q.z,platformGate(q.hall).z);
    const path=q.edges;
    for(const [i,e] of path.entries()){
      if(i)assert.deepEqual(path[i-1].b,e.a);
      assert.ok(Math.abs(e.dz/e.len)<.51);
    }
    assert.equal(path.at(-1).b[2],plan.hub.z);
    const uv=localPoint(plan.hub,q.end);
    assert.ok(Math.abs(Math.abs(uv.u)-plan.hub.len/2)<.01&&Math.abs(uv.v)<=plan.hub.wid/2);
  }
});

test('a bus queue uses the shelter bench rather than standing in the lane',()=>{
  const {sim,add}=trafficFixture(),t=add(0),env=t.data.environment;
  env.street_furniture=[{kind:'bus_stop',id:1,shelter:true,x:100,y:-5.2,yaw_rad:Math.PI}];
  t.graph=null;sim.link();
  const crowd=new Crowds();crowd.prepare(sim,{x:100,y:-4});
  const seats=[...crowd.groups.values()][0].places.filter(p=>p.seated);
  assert.equal(seats.length,2);
  assert.ok(seats.every(p=>p.y< -5&&p.who&&Math.sin(p.angle)>.9));
});

test('the same train varies its cruise between runs and anticipates bends',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'tram'),env=t.data.environment;
  function speed(id,bend){
    Object.assign(env.railways[0],{kind:'rail',coords_m:[[0,0],[400,0],[800,bend]]});
    t.graph=null;sim.link();
    const m={type:'rail',seed:256,seg:t.graph[0],s:300,x:300,y:0,stationId:id,
      phase:0,angle:0,v:25,speed:25,pace:1};
    for(let i=0;i<60;i++)sim.advance(m,.05,{mode:'drone',x:300,y:0},i*.05,false);
    return m.v;
  }
  const limits=[1,2,3,4,5].map(id=>speed(id,0));
  assert.ok(Math.max(...limits)-Math.min(...limits)>2);
  assert.ok(speed(1,326)<limits[0]-3);
});

test('apartment landings lead to a corridor but the walls and upper stair void stay solid',()=>{
  const section={height_m:21,base_m:0,footprint_m:[[-12,0],[9,0],[9,12],[-12,12]]};
  const door={x:0,y:0,yaw_rad:0,house:{ground_elevation_m:0,passport:{levels:7},sections:[section]}};
  const plan=stairPlan(door,0);
  assert.ok(plan.corridor>3&&plan.lift);
  let p={u:1.55,v:0,h:6};
  for(let i=0;i<50;i++)p=stairStep(plan,p,p.u,p.v-.1);
  assert.equal(p.h,6);
  assert.equal(stairStep(plan,p,.38,p.v),undefined);
  assert.equal(stairStep(plan,{u:plan.start,v:-.75,h:18},plan.start+.15,-.75),undefined);
});

test('adding a crossing line keeps the active line at its existing height',()=>{
  const cache=new Map(),a={id:1,routes:[{mode:'subway',ref:'A'}],coords_m:[[0,0],[20,0]]};
  const b={id:2,routes:[{mode:'subway',ref:'B'}],coords_m:[[10,10],[10,-10]]};
  subwayLevels([a],cache,()=>150);
  const z=a.trackZ;
  subwayLevels([b,a],cache,()=>150);
  assert.equal(a.trackZ,z);
  assert.ok(Math.abs(a.trackZ-b.trackZ)>=10);
});

test('two scooters approaching head-on pass on their respective right',()=>{
  const {sim,add}=trafficFixture(),t=add(0);
  t.data.environment.paths=[{kind:'footway',width_m:2.2,coords_m:[[0,0],[100,0]]}];
  t.graph=null;sim.link();
  sim.movers=t.graph.filter(s=>s.kind==='walk').map((seg,i)=>{
    const [x,y]=seg.e.at(48.9,seg.offset);
    return {seg,type:'scooter',x,y,s:48.9,angle:seg.e.angle,v:0,speed:4,phase:0,seed:i};
  });
  assert.equal(sim.movers.length,2);
  for(let i=0;i<100;i++){
    for(const m of sim.movers)sim.advance(m,.05,{mode:'drone',x:50,y:0},i*.05,false);
    const [a,b]=sim.movers;
    if(Math.abs(a.x-b.x)<1.9)assert.ok(Math.abs(a.y-b.y)>.9);
  }
  assert.ok(sim.movers.every(m=>m.s>55));
});

test('a bus and a car in a diagonal overlap cannot both claim the other is in front',()=>{
  const {sim,add}=trafficFixture(),seg=add(0).graph[0];
  const bus={type:'bus',s:40,seg,x:40,y:-1.75,phase:0,seed:1,v:0,angle:0,pace:1};
  const car={...bus,x:41,y:1.55,angle:-Math.PI/3,seed:513,type:'sedan',s:41};
  sim.movers=[bus,car];
  sim.advance(bus,.05,{mode:'drone',x:20,y:0},0,false);
  assert.ok(bus.v>0);
});

test('a group queues for a single train door, including a late arrival',()=>{
  const spec=cabins.rail,car={x:0,y:0,z:0,pitch:0,angle:0};
  const m={type:'rail',cars:[car],seed:15,arrival:1,until:12,open:1,side:-1,occupants:[[]]};
  const area={places:[0,1,2,3].map(i=>({x:spec.doors[0]+i*.82,y:3,z:.9,who:{seed:i},exit:false}))};
  exchange(m,area,2);
  assert.equal(m.transfers.length,4);
  assert.equal(new Set(m.transfers.map(a=>a.id)).size,4);
  area.places.push({x:spec.doors[0],y:4,z:.9,who:{seed:4},exit:false});
  exchange(m,area,4);
  assert.equal(m.transfers.length,5);
  animateTransfers({},m,11.9);
  assert.equal(m.occupants[0].filter(Boolean).length,5);
  assert.ok(area.places.every(q=>!q.busy&&!q.who));
});

test('three doors on one facade feed one descent and one island, even with a closer line below',()=>{
  const portals=[-5,0,5].map(x=>({x:x+72,y:-30,mode:'subway',name:'A',yaw_rad:0,attached:true}));
  const stops=[0,12,4].map((y,id)=>({x:0,y,id,name:'A',mode:'subway'}));
  const railways=stops.map(({y,id})=>({underground:true,trackZ:id===2?-37:-22,coords_m:[[-80,y],[80,y]]}));
  const halls=metroHalls([{railways,rail_stops:stops,portals}]);
  assert.equal(halls[0].partner,stops[1]);
  const a={metro:{halls},portals,game:{world:{height:()=>0}}};
  for(const p of portals){
    const plan=stationPlan(a,p,halls[0]);
    assert.equal(plan.ends.filter(q=>q.portal).length,1);
    assert.equal(plan.ends.find(q=>q.portal).ports.length,3);
    assert.equal(plan.ends.filter(q=>q.hall&&q.hall.z===-22).length,1);
    assert.ok(plan.ends.every(q=>q.edges.filter(e=>e.stairs).length===1));
  }
});

test('a nameless platform spur meets an actual station wall away from its main axis',()=>{
  const pl={polygon_m:[[0,0],[100,0],[100,6],[86,6],[86,18],[80,18],[80,6],[0,6]]};
  const gate=platformAccess(pl,[{station:'A',footprint_m:[[80,18],[86,18],[86,30],[80,30]]}]);
  assert.ok(Math.abs(gate.x-83)<.1&&gate.y>17&&gate.y<18&&Math.sin(gate.angle)>.99);
});

test('inferred residential doors respect local terrain and restricted entrances',()=>{
  const item={b:{ground_elevation_m:11,passport:{arch_class:'modern_residential'}},rings:[[[0,0],[18,0],[18,9],[0,9]]]};
  const world={space:{lookup:()=>[{b:[1,2]},item]},height:()=>15};
  assert.ok(homeDoor(world,{x:9,y:-.45,z:15}));
  item.b.entrances=[{x_m:9,y_m:0,access:'private'}];
  world.space.lookup=()=>[{...item}];
  assert.equal(homeDoor(world,{x:9,y:-.45,z:15}),undefined);
});

test('a short, level station building does not send people down under the tracks',()=>{
  const entry={name:'Terminal',mode:'rail',x:0,y:0,yaw_rad:0,station_x:0,station_y:30,attached:true};
  const pl={x:0,y:30,w:80,angle:0,mode:'rail',polygon_m:[[-40,24],[40,24],[40,35],[-40,35]],
    gate:{x:0,y:25,station:'Terminal',angle:-Math.PI/2}};
  const a={game:{world:{height:()=>0,floor:()=>.92}},portals:[entry],arms:[],platforms:[pl]};
  const plan=stationPlan(a,entry);
  assert.ok(plan.atGrade&&plan.ends.length===2);
  assert.ok(plan.ends.every(q=>q.length<12&&q.edges.every(e=>!e.stairs)));
});

test('a dense four-lane intersection clears without invoking the 30 second fallback',()=>{
  const {driver,tick,sim}=crossroads();
  for(let i=0;i<6;i++)for(let axis=0;axis<2;axis++)for(let lane=0;lane<2;lane++){
    const type=!lane&&i===1?'bus':'sedan';
    driver(axis,-26-i*14,lane*512+i*2+axis,type,7);
  }
  for(let i=0;i<440&&sim.movers.some(m=>Math.max(m.x,m.y)<12);i++){
    tick();
    for(const a of sim.movers)if(a.route.id===1)for(let b of sim.movers)if(b.route.id===2){
      const x=(a.type==='bus'?5.2:2.32)+(b.type==='bus'?1.26:.96);
      const y=(b.type==='bus'?5.2:2.32)+(a.type==='bus'?1.26:.96);
      assert.ok(Math.abs(a.x-b.x)>=x||Math.abs(a.y-b.y)>=y);
    }
  }
  assert.ok(sim.movers.every(m=>Math.max(m.x,m.y)>11&&!m.escapeLeft));
});

import {rider} from '../debug_renderer/district/carriages.js';
import {Batch} from '../debug_renderer/district/geometry.js';

test('smooth sit-down and stand-up animations interpolate seat position, eye height, visibility and roll',()=>{
  const spec=cabins.bus,seat=spec.seats[0];
  const car={x:12,y:35,z:3,angle:.63,pitch:0},camera=new PerspectiveCamera(65,1,.05,30);
  const m={type:'bus',cars:[car],occupants:[[]],open:0};
  const p={yaw:0,pitch:0,roll:0,view:{camera},syncCamera(){}};
  const a=Object.assign(Object.create(Passenger.prototype),{ride:m,p,dx:0,dy:0,heading:car.angle,hint:{},game:{notify(){}}});
  const eye=worldPoint(car,seat.u,0),aim=worldPoint(car,seat.u,seat.v);
  camera.position.set(eye.x,car.z+spec.floor+1.63,-eye.y);
  camera.lookAt(aim.x,car.z+spec.floor+.5,-aim.y);
  a.seat={i:0,u:seat.u,v:0};
  assert.ok(a.clickSeat(0,0,true));
  assert.equal(m.playerSeat.id,seat.id);
  assert.equal(m.playerSeat.visible,false);
  assert.equal(a.sitAnim.kind,'sit');
  a.cabin(.28);
  assert.ok(Math.abs(a.seat.v)>0&&Math.abs(a.seat.v)<Math.abs(seat.v));
  assert.ok(p.eye-p.z>1.3&&p.eye-p.z<1.63);
  assert.equal(m.playerSeat.visible,true);
  a.cabin(.35);
  assert.equal(a.sitAnim,null);
  assert.equal(p.roll,0);
  assert.ok(Math.abs(a.seat.v-seat.v)<1e-6);
  assert.ok(Math.abs(p.eye-p.z-1.35)<1e-6);
  assert.ok(a.standUp(true));
  assert.equal(a.sitAnim.kind,'stand');
  a.cabin(.22);
  assert.ok(Math.abs(a.seat.v)>0&&Math.abs(a.seat.v)<Math.abs(seat.v));
  assert.equal(m.playerSeat.visible,false);
  a.cabin(.3);
  assert.equal(a.sitAnim,null);
  assert.equal(m.playerSeat,null);
  assert.equal(a.seat.v,0);
  assert.equal(p.roll,0);
});

test('headless rider body geometry omits the head and builds cleanly',()=>{
  const withHead=new Batch(128),noHead=new Batch(128);
  rider(withHead,0,true);
  rider(noHead,0,false);
  assert.ok(noHead.i>0&&noHead.i<withHead.i);
});

import {forestFactory} from '../debug_renderer/district/forest.js';
import {Birds,extractPerches} from '../debug_renderer/district/birds.js';
import {BufferGeometry,MeshBasicMaterial,Scene} from '../debug_renderer/vendor/three.js';

test('forestFactory builds 6 tree forms, stratified scales and client-side forest infill',()=>{
  const makeGeom=d=>new BufferGeometry();
  const mat=new MeshBasicMaterial();
  const ff=forestFactory(makeGeom,mat);
  const trees=[];
  for(let i=0;i<16;i++){
    trees.push({
      x_m:(i%4)*5,
      y_m:Math.floor(i/4)*5,
      crown_radius_m:2.2+(i%3)*.6,
      height_m:7+(i%5)*2.5,
      source:'sat_cv_v5',
    });
  }
  let placeChecks=0;
  const forest=ff.create(trees,()=>0,{canPlace:(x,y)=>{placeChecks++;return x>=-5&&y>=-5;}});
  assert.ok(placeChecks>0,'Expected infill placement checks on dense cluster');
  const dirty=forest.update(5,5,2,true,0);
  assert.equal(dirty,true);
  assert.ok(forest.group.children.length>=2,'Expected multiple species InstancedMeshes');
  const totalInstances=forest.group.children.reduce((s,m)=>s+m.count,0);
  assert.ok(totalInstances>trees.length,'Expected client-side infill to increase dense forest tree count');
  forest.dispose();
});

test('Birds extracts power-line & tram perches, runs daytime behaviors, spooks near player, and hides at night/rain',()=>{
  const tile={
    ready:true,
    sample:()=>0,
    data:{
      environment:{
        context:'rural',
        power_lines:[{id:'p1',kind:'minor_line',coords_m:[[0,0],[40,0]]}],
        railways:[{id:'r1',kind:'tram',coords_m:[[0,15],[40,15]]}],
        streetlamps:[{x_m:10,y_m:5,yaw_rad:0,tall:false}],
        trees:[{x_m:20,y_m:20,crown_radius_m:3,height_m:12}],
      }
    }
  };
  const perches=extractPerches([tile]);
  assert.equal(perches.wires.length,4,'Expected 3 power-line wires + 1 tram wire');
  assert.equal(perches.lamps.length,1);
  assert.equal(perches.treePerches.length,1);

  const scene=new Scene();
  const world={
    revision:1,
    settings:{life:true,weather:'day',quality:1},
    view:{scene,mat:new MeshBasicMaterial()},
    tiles:new Map([['0_0',tile]]),
    space:{clear:()=>true,surface:()=>'grass'},
    height:()=>0,
  };
  const birds=new Birds(world);
  const player={x:15,y:5,yaw:0,mode:'walk'};
  let fluttered=0;
  const sound={birdSong(){},birdFlutter(){fluttered++;}};

  birds.update(0.05,1,player,sound,false);
  const totalBodies=birds.bodyMeshes.reduce((s,m)=>s+m.count,0);
  const totalWings=birds.wingMeshes.reduce((s,m)=>s+m.count,0);
  assert.ok(birds.bodyMeshes.length===3&&birds.wingMeshes.length===3,'Expected 3 distinct species meshes');
  assert.ok(totalBodies>0&&totalBodies<=16,'Expected natural daytime bird count (<=16 at medium quality)');
  assert.equal(totalWings,totalBodies*2,'Expected 2 wings per bird');
  assert.ok(birds.bodyMeshes.some(m=>m.visible),'Expected at least one visible body mesh');

  // Verify K.paint (material kind 31) is encoded in vertex attribute so shader applies instanceColor
  const nKind=birds.bodyMeshes[0].geometry.getAttribute('nKind');
  let hasPaint=false;
  for(let i=0;i<nKind.count;i++){
    if(Math.floor(nKind.getW(i)*127+.5)===31){hasPaint=true;break;}
  }
  assert.ok(hasPaint,'Expected K.paint (31) material on bird plumage for instanceColor tinting');

  // Force a hopping bird near the player and verify it spooks into flight
  const hopper=birds.birds.find(b=>b.state==='hop')||birds.birds[0];
  hopper.state='hop';hopper.x=player.x+1;hopper.y=player.y;hopper.z=0;
  birds.update(0.05,1.1,player,sound,false);
  assert.equal(hopper.state,'fly','Expected nearby ground bird to spook into flight');
  assert.ok(fluttered>0,'Expected flutter sound on spook');

  // Rain hides birds
  world.settings.weather='rain';
  birds.update(0.05,1.2,player,sound,false);
  assert.ok(birds.bodyMeshes.every(m=>!m.visible&&m.count===0));

  // Night hides birds
  world.settings.weather='evening';
  birds.update(0.05,1.3,player,sound,false);
  assert.ok(birds.bodyMeshes.every(m=>!m.visible&&m.count===0));
});

test('a car at an interior dead end crosses grass onto a nearby continuing road at reduced speed',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'primary');
  t.data.environment.roads_centerlines=[
    {id:'a',kind:'primary',width_m:7,oneway:1,coords_m:[[50,0],[100,0]]},
    {id:'b',kind:'primary',width_m:7,oneway:1,coords_m:[[118,8],[180,8]]},
  ];
  t.graph=null;sim.link();
  const car={type:'sedan',s:40,x:90,y:0,angle:0,phase:0,seed:1,pace:.95,v:12,seg:t.graph[0]};
  sim.movers.push(car);sim.used.add(car.seed);
  let sawOffroad=false,offroadPeak=0;
  for(let i=0;i<240;i++){
    assert.ok(sim.advance(car,.05,{mode:'drone',x:120,y:0},i*.05));
    if(car.seg.offroad){sawOffroad=true;offroadPeak=Math.max(offroadPeak,car.v);}
    if(car.seg.road.id==='b'&&car.x>140)break;
  }
  assert.ok(sawOffroad,'Expected car to cross grass via synthetic offroad segment');
  assert.ok(offroadPeak<=5.6,'Expected reduced speed while crossing grass');
  assert.equal(car.seg.road.id,'b');
  assert.ok(car.x>140&&car.v>6);
});

test('a bus bridges a missing route segment across grass preferring its route over a closer unrelated road',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'primary');
  const r0={id:77,index:0,sign:1,mode:'bus',ref:'12'};
  t.data.environment.roads_centerlines=[
    {id:'in',kind:'primary',width_m:7,oneway:1,coords_m:[[50,0],[100,0]],routes:[r0]},
    {id:'closer',kind:'secondary',width_m:7,oneway:1,coords_m:[[110,0],[180,0]]},
    {id:'route_next',kind:'primary',width_m:7,oneway:1,coords_m:[[135,12],[210,12]],routes:[{...r0,index:2}]},
  ];
  t.graph=null;sim.link();
  const bridge=sim.next(t.graph[0],10,r0);
  assert.ok(bridge?.offroad);
  assert.equal(bridge.target.seg.road.id,'route_next');
});

test('offroad continuation refuses to cut through a building',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'primary');
  const space=new Spatial();
  const env={
    roads_centerlines:[
      {id:'a',kind:'primary',width_m:7,oneway:1,coords_m:[[50,0],[100,0]]},
      {id:'b',kind:'primary',width_m:7,oneway:1,coords_m:[[120,0],[180,0]]},
    ],
    bridges:[],barriers:[],parked_cars:[],trees:[],streetlamps:[],water:[],
  };
  const buildings=[{
    ground_elevation_m:0,
    passport:{arch_class:'panel_soviet'},
    sections:[{base_m:0,height_m:12,footprint_m:[[106,-10],[114,-10],[114,10],[106,10]]}],
  }];
  t.data.environment={...t.data.environment,...env};
  t.sample=()=>0;
  space.addTile({data:{environment:env,buildings},sample:()=>0});
  sim.world.space=space;
  t.graph=null;sim.link();
  assert.equal(sim.next(t.graph[0],1),null);
});

test('a pedestrian on a nearly parallel sidewalk does not deadlock with an adjacent car',()=>{
  const {sim,add}=trafficFixture(),t=add(0);
  t.data.environment.paths=[{id:'sw',kind:'footway',width_m:2,coords_m:[[0,-2.9],[100,-2.9]]}];
  t.graph=null;sim.link();
  const roadSeg=t.graph.find(s=>s.kind==='road'&&s.sign===1);
  const walkSeg=t.graph.find(s=>s.kind==='walk'&&s.sign===1);
  const car={type:'sedan',seg:roadSeg,s:40,x:40,y:-1.75,z:0,angle:0,v:0,pace:1,phase:0,seed:1};
  const walker={type:'walk',seg:walkSeg,s:39,x:39,y:-2.9,z:0,angle:0,v:1.2,speed:1.2,phase:0,seed:2};
  sim.movers=[car,walker];
  for(let i=0;i<60;i++){
    sim.advance(walker,.05,{mode:'drone',x:0,y:0},i*.05,false);
    sim.advance(car,.05,{mode:'drone',x:0,y:0},i*.05,false);
  }
  assert.ok(walker.x>42&&car.x>45,'Expected both parallel walker and car to keep moving');
});

test('a visible car at an interior two-way dead end makes a U-turn instead of freezing',()=>{
  const {sim,add}=trafficFixture(),t=add(0,'primary');
  t.data.environment.roads_centerlines=[
    {id:'deadend',kind:'residential',width_m:6,coords_m:[[50,0],[120,0]]},
  ];
  t.graph=null;sim.link();
  sim.visible=()=>true;
  const fwd=t.graph.find(s=>s.kind==='road'&&s.sign===1);
  const car={type:'sedan',seg:fwd,s:62,x:112,y:-1.5,z:0,angle:0,v:8,pace:1,phase:0,seed:7};
  sim.movers=[car];
  for(let i=0;i<100;i++){
    assert.ok(sim.advance(car,.05,{mode:'drone',x:100,y:0},i*.05,false));
  }
  assert.equal(car.seg.sign,-1,'Expected car to turn onto reverse direction edge');
  assert.ok(car.x<112&&car.v>1,'Expected car to drive away from dead end');
});

test('a car holding m.cross from one junction still obeys a close second junction red light',()=>{
  const {sim,add}=trafficFixture(),t=add(-250),env=t.data.environment;
  env.roads_centerlines=[
    {id:'main',kind:'secondary',width_m:6.6,lanes:2,oneway:1,coords_m:[[-80,0],[0,0],[14,0],[90,0]]},
    {id:'cross1',kind:'secondary',width_m:6.6,lanes:2,oneway:1,coords_m:[[0,-40],[0,0],[0,40]]},
    {id:'cross2',kind:'secondary',width_m:6.6,lanes:2,oneway:1,coords_m:[[14,-40],[14,0],[14,40]]},
  ];
  env.street_furniture.push({kind:'traffic_signals',x:14,y:0,yaw_rad:Math.PI/2,road_width_m:6.6});
  t.graph=null;sim.link();
  const seg=t.graph.find(a=>a.road.id==='main'&&a.e.a[0]===0);
  const car={type:'sedan',seg,s:1,x:1,y:-1.65,z:0,angle:0,v:6,pace:1,phase:0,seed:1,
    cross:{id:'road:0_0',from:'other',to:'other',path:[],width:1,left:10,margin:5,stalled:0,wave:0}};
  sim.movers=[car];
  // At time=0, signalOffset(Math.PI/2) is 18, so main approach signal is 18-18=0? Wait: check phase directly.
  const redTime=seg.signal===0?20:2;
  for(let i=0;i<60;i++)sim.advance(car,.05,{mode:'drone',x:0,y:0},redTime+i*.05,false);
  assert.ok(car.x<12&&car.v<.5,'Expected car with previous junction cross to stop at second junction red light');
});

test('two cars stopped in a non-overlapping diagonal stalemate resolve without waiting 30 seconds',()=>{
  const {sim,add}=trafficFixture(),seg=add(0).graph[0];
  const a={type:'sedan',s:30,seg,x:30,y:-1.75,z:0,phase:0,seed:1,v:0,angle:0,pace:1,jam:2};
  const b={type:'sedan',s:35,seg,x:34.2,y:.4,z:0,phase:0,seed:2,v:0,angle:-Math.PI/3,pace:1,jam:2};
  sim.movers=[a,b];
  let moved=false;
  for(let i=0;i<80;i++){
    sim.advance(a,.05,{mode:'drone',x:0,y:0},i*.05,false);
    sim.advance(b,.05,{mode:'drone',x:0,y:0},i*.05,false);
    if(a.v>.5||b.v>.5){moved=true;break;}
  }
  assert.ok(moved,'Expected non-overlapping diagonal stalemate to resolve quickly');
});

test('pedestrians stop at the curb for a signalized crossing red light and cross on green',()=>{
  const {sim,add}=trafficFixture(),t=add(-250),env=t.data.environment;
  env.roads_centerlines=[{id:'road1',kind:'secondary',width_m:8,lanes:2,coords_m:[[-30,0],[30,0]]}];
  env.paths=[{id:'crosswalk',kind:'footway',width_m:3,coords_m:[[0,-12],[0,12]]}];
  env.street_furniture.push({kind:'crossing',signal:true,x:0,y:0,yaw_rad:0,road_width_m:8,crossing_width_m:4});
  t.graph=null;sim.link();
  const seg=t.graph.find(a=>a.kind==='walk'&&a.road.id==='crosswalk'&&a.e.a[1]<0);
  assert.ok(seg?.pedSignals?.length===1,'Expected crossing signal attached to walk segment');
  const ps=seg.pedSignals[0];
  assert.ok(ps.stopAt<=12-4-.5,'Expected stop line at or before curb');
  const ped={type:'walk',seg,s:4,x:0,y:-8,z:0,angle:Math.PI/2,speed:1.4,v:1.4,phase:0,seed:7};
  sim.movers=[ped];
  // Red phase for pedestrian signal: phase >= 14.
  const redStart=(18-ps.signal+36)%36;
  for(let i=0;i<160;i++)sim.advance(ped,.05,{mode:'drone',x:0,y:0},redStart+i*.05,false);
  assert.ok(ped.y<=-4.5&&ped.v<.15,`Expected pedestrian to wait behind curb on red, got y=${ped.y} v=${ped.v}`);
  // Green phase for pedestrian signal: phase < 14.
  const greenStart=(2-ps.signal+36)%36;
  for(let i=0;i<120;i++)sim.advance(ped,.05,{mode:'drone',x:0,y:0},greenStart+i*.05,false);
  assert.ok(ped.y>0,`Expected pedestrian to cross on green, got y=${ped.y}`);
});

test('pedestrians on a sidewalk parallel to a road ignore its signalized crossing',()=>{
  const {sim,add}=trafficFixture(),t=add(-250),env=t.data.environment;
  env.roads_centerlines=[{id:'road1',kind:'secondary',width_m:8,lanes:2,coords_m:[[-30,0],[30,0]]}];
  env.paths=[{id:'sidewalk',kind:'footway',width_m:3,coords_m:[[-20,1.5],[20,1.5]]}];
  env.street_furniture.push({kind:'crossing',signal:true,x:0,y:0,yaw_rad:0,road_width_m:8,crossing_width_m:4});
  t.graph=null;sim.link();
  const seg=t.graph.find(a=>a.kind==='walk'&&a.road.id==='sidewalk'&&a.e.a[0]<0);
  assert.equal(seg.pedSignals,null);
  const ped={type:'walk',seg,s:12,x:-8,y:1.5,z:0,angle:0,speed:1.4,v:1.4,phase:0,seed:8};
  sim.movers=[ped];
  for(let i=0;i<120;i++)sim.advance(ped,.05,{mode:'drone',x:0,y:0},i*.05,false);
  assert.ok(ped.x>0,'Expected pedestrian on parallel sidewalk to keep walking');
});

test('pedestrians already past the curb finish crossing when the light turns red',()=>{
  const {sim,add}=trafficFixture(),t=add(-250),env=t.data.environment;
  env.roads_centerlines=[{id:'road1',kind:'secondary',width_m:8,lanes:2,coords_m:[[-30,0],[30,0]]}];
  env.paths=[{id:'crosswalk',kind:'footway',width_m:3,coords_m:[[0,-12],[0,12]]}];
  env.street_furniture.push({kind:'crossing',signal:true,x:0,y:0,yaw_rad:0,road_width_m:8,crossing_width_m:4});
  t.graph=null;sim.link();
  const seg=t.graph.find(a=>a.kind==='walk'&&a.road.id==='crosswalk'&&a.e.a[1]<0);
  const ps=seg.pedSignals[0];
  const ped={type:'walk',seg,s:ps.stopAt+1.5,x:0,y:-12+ps.stopAt+1.5,z:0,angle:Math.PI/2,speed:1.4,v:1.4,phase:0,seed:9};
  sim.movers=[ped];
  const redStart=(18-ps.signal+36)%36;
  for(let i=0;i<80;i++)sim.advance(ped,.05,{mode:'drone',x:0,y:0},redStart+i*.05,false);
  assert.ok(ped.y>0,'Expected pedestrian already inside crossing to finish on red');
});

test('cars stop before the zebra stripes on a signalized crossing red light and proceed on green',()=>{
  const {sim,add}=trafficFixture(),t=add(-250),env=t.data.environment;
  env.roads_centerlines=[{id:'road1',kind:'secondary',width_m:8,lanes:2,coords_m:[[-40,0],[40,0]]}];
  env.paths=[{id:'crosswalk',kind:'footway',width_m:3,coords_m:[[0,-12],[0,12]]}];
  env.street_furniture.push({kind:'crossing',signal:true,x:0,y:0,yaw_rad:0,road_width_m:8,crossing_width_m:4});
  t.graph=null;sim.link();
  const seg=t.graph.find(a=>a.kind==='road'&&a.road.id==='road1'&&a.e.a[0]<0);
  assert.ok(seg?.roadSignals?.length===1,'Expected crossing signal attached to road segment');
  const rs=seg.roadSignals[0];
  const car={type:'sedan',seg,lane:0,s:15,x:-25,y:-2,z:0,angle:0,v:10,pace:1,phase:0,seed:1};
  sim.movers=[car];
  // Red phase for road signal: phase >= 17 (green for pedestrians).
  const redStart=(18-rs.signal+36)%36;
  for(let i=0;i<180;i++)sim.advance(car,.05,{mode:'drone',x:0,y:0},redStart+i*.05,false);
  const frontBumper=car.x+2.32;
  assert.ok(frontBumper<=-2.5&&car.v<.15,`Expected car front bumper to stop before zebra (-2.0), got bumper=${frontBumper} v=${car.v}`);
  // Green phase for road signal: phase < 14.
  const greenStart=(2-rs.signal+36)%36;
  for(let i=0;i<120;i++)sim.advance(car,.05,{mode:'drone',x:0,y:0},greenStart+i*.05,false);
  assert.ok(car.x>4,`Expected car to cross on green, got x=${car.x}`);
});

test('a car on a narrowing 3-lane to 2-lane road eases smoothly without snapping to lane 0',()=>{
  const {sim,add}=trafficFixture(),t=add(-250),env=t.data.environment;
  env.roads_centerlines=[
    {id:'wide',kind:'secondary',oneway:1,width_m:10.5,lanes:3,coords_m:[[0,0],[30,0]]},
    {id:'narrow',kind:'secondary',oneway:1,width_m:7,lanes:2,coords_m:[[30,0],[120,0]]},
  ];
  t.graph=null;sim.link();
  const wide=t.graph.find(a=>a.road.id==='wide');
  const startY=wide.e.at(20,travelOffset(wide,0,2))[1];
  const car={type:'sedan',seg:wide,lane:2,s:20,x:20,y:startY,z:0,angle:0,v:10,pace:1,phase:0,seed:1};
  sim.movers=[car];
  let sawBlink=false,prevY=car.y;
  for(let i=0;i<110;i++){
    sim.advance(car,.05,{mode:'drone',x:0,y:0},i*.05,false);
    const dy=Math.abs(car.y-prevY);
    assert.ok(dy<.45,`Expected smooth lateral transition across narrowing, got dy=${dy} at i=${i}`);
    if(car.blink)sawBlink=true;
    prevY=car.y;
  }
  const narrow=t.graph.find(a=>a.road.id==='narrow');
  const targetY=narrow.e.at(0,travelOffset(narrow,0,1))[1];
  assert.ok(sawBlink,'Expected turn signal while easing into narrowed lane');
  assert.equal(car.lane,1,'Expected car to merge into lane 1 rather than wrapping to lane 0');
  assert.ok(Math.abs(car.y-targetY)<.25,`Expected car settled in lane 1 (y=${targetY}), got y=${car.y}`);
});

test('forestFactory thins dense urban trees outside parks while preserving park trees',()=>{
  const makeGeom=d=>new BufferGeometry();
  const mat=new MeshBasicMaterial();
  const ff=forestFactory(makeGeom,mat);
  const trees=[];
  // Cluster inside park (x: 0..20, y: 0..20)
  for(let i=0;i<16;i++){
    trees.push({x_m:(i%4)*4+2,y_m:Math.floor(i/4)*4+2,crown_radius_m:2.4,height_m:10,source:'sat_cv_v5'});
  }
  // Cluster outside park (x: 60..80, y: 60..80) including sat_infill
  for(let i=0;i<16;i++){
    trees.push({x_m:60+(i%4)*4+2,y_m:60+Math.floor(i/4)*4+2,crown_radius_m:2.4,height_m:10,source:i%2?'sat_infill':'sat_cv_v5'});
  }
  const greenAreas=[{kind:'park',polygon_m:[[0,0],[24,0],[24,24],[0,24]]}];
  const forest=ff.create(trees,()=>0,{urban:true,greenAreas,canPlace:()=>true});
  forest.update(40,40,2,true,0);
  const total=forest.group.children.reduce((s,m)=>s+m.count,0);
  assert.ok(total>=16,'Expected park trees to remain dense');
  assert.ok(total<32,'Expected urban non-park satellite trees to be thinned');
  forest.dispose();
});

test('Passenger.clampSeatYaw limits seated bus camera to +-150 deg without wrapping',()=>{
  const car={angle:Math.PI};
  const bus={type:'bus',cars:[car],playerSeat:{i:0,id:0}};
  const p={yaw:0};
  const passenger=Object.create(Passenger.prototype);
  passenger.ride=bus;
  passenger.seat={i:0};
  passenger.cam=0;
  passenger.sitAnim=null;
  passenger.p=p;
  // cabins.bus.seats[0].facing is -Math.PI/2 -> center yaw = car.angle - Math.PI/2 - Math.PI/2 = 0
  const maxYaw=150*Math.PI/180;
  p.yaw=1.2;
  passenger.clampSeatYaw(0);
  assert.ok(Math.abs(p.yaw-1.2)<1e-6,'Expected yaw inside limit to remain unchanged');
  // Large swipe past +150 deg and even past +180 deg should clamp to +150 deg, not wrap negative
  p.yaw=3.4;
  passenger.clampSeatYaw(2.4);
  assert.ok(Math.abs(p.yaw-maxYaw)<1e-6,`Expected clamp at +150 deg, got ${p.yaw}`);
  // Large negative swipe past -150 deg
  p.yaw=-3.5;
  passenger.clampSeatYaw(-2.4);
  assert.ok(Math.abs(p.yaw+maxYaw)<1e-6,`Expected clamp at -150 deg, got ${p.yaw}`);
});

import {Player} from '../debug_renderer/district/player.js';

test('Player wheel adjusts flight speed within bounds and resets on takeoff',()=>{
  const notes=[];
  const p=Object.create(Player.prototype);
  p.mode='walk';p.fly=false;p.flySpeed=12;p.lastSpace=performance.now();
  p.settings={touch:false};p.notify=msg=>notes.push(msg);
  // Double-space takeoff resets flySpeed to 12
  p.flySpeed=40;
  p.jump();
  assert.equal(p.fly,true);
  assert.equal(p.flySpeed,12,'Expected takeoff to reset flySpeed to 12');
  // Scroll up increases speed smoothly
  p.wheel(-100);
  assert.ok(p.flySpeed>12&&p.flySpeed<14.2,`Expected smooth scroll up increase, got ${p.flySpeed}`);
  assert.ok(notes.at(-1).includes('Скорость полёта:'));
  // Fine scroll delta gives proportionally smaller step
  const beforeFine=p.flySpeed;
  p.wheel(-25);
  assert.ok(p.flySpeed>beforeFine&&p.flySpeed<beforeFine*1.05,`Expected fine scroll step, got ${p.flySpeed}`);
  // Scroll down decreases speed and clamps at 3
  for(let i=0;i<30;i++)p.wheel(100);
  assert.equal(p.flySpeed,3);
  // Scroll up clamps at 120
  for(let i=0;i<30;i++)p.wheel(-100);
  assert.equal(p.flySpeed,120);
  // Drone mode also adjusts flight speed on wheel
  p.mode='drone';p.fly=false;p.flySpeed=27;
  p.wheel(-100);
  assert.ok(p.flySpeed>27,`Expected scroll up in drone mode to increase flySpeed, got ${p.flySpeed}`);
});
