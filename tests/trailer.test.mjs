import test from 'node:test';
import assert from 'node:assert/strict';
import {STORYBOARD,TRAILER_META} from '../debug_renderer/trailer/storyboard.js';
import {TrailerDirector} from '../debug_renderer/trailer/director.js';
import {cabins} from '../debug_renderer/district/carriages.js';
import {occupants} from '../debug_renderer/district/passengers.js';
import {Batch} from '../debug_renderer/district/geometry.js';
import {buildHouse} from '../debug_renderer/district/buildings.js';

function setup(search='') {
  return new TrailerDirector({world:{info:{}}},new URLSearchParams(search));
}

test('music cues stay aligned in a complete export and in selected shots',()=>{
  const full=setup();
  assert.equal(full.totalDuration,68);
  assert.deepEqual(full.timeline.map(x=>x.start),[0,14,18,21,24,29,33,37,40,43,46.5,49.5,53,56,62]);
  const subset=setup('scenes=passenger,home,final');
  assert.deepEqual(subset.timeline.map(x=>[x.start,x.scoreStart]),[[0,24],[5,46.5],[8,62]]);
});

test('one map reveal follows the opening question, with stable flight and no vertical terrain jumps',()=>{
  const director=setup();
  director.baseZ=130;
  assert.deepEqual(STORYBOARD.filter(s=>s.map).map(s=>s.id),['atlas']);
  for(const scene of STORYBOARD){
    if(scene.map){
      const [a,b]=scene.map.reveal;
      assert.ok(a>=0&&a<b&&b<scene.duration);
    }
    if(!scene.keyframes)continue;
    let prev=null;
    for(let i=0;i<=scene.duration*30;i++){
      const p=director._evalCinematicPose(scene,i/30,scene.duration);
      assert.ok(Object.values(p).every(Number.isFinite));
      assert.equal(p.camY,130+p.h);
      if(prev){
        assert.ok(Math.abs(p.pitch-prev.pitch)<.025);
        assert.ok(Math.abs(p.yaw-prev.yaw)<.025);
      }
      prev=p;
    }
  }
});

test('the opening pulls up into the map and moves forward as it comes down',()=>{
  const d=setup();
  d.baseZ=0;
  const shot=STORYBOARD[0];
  assert.equal(shot.opening,0);
  assert.ok(shot.map.enter[1]<shot.map.reveal[0]);
  const start=d._evalCinematicPose(shot,shot.map.reveal[0],shot.duration);
  const end=d._evalCinematicPose(shot,shot.duration,shot.duration);
  assert.ok(start.h>250 && end.h<20);
  assert.ok(-(end.x-start.x)*Math.sin(end.yaw)+(end.y-start.y)*Math.cos(end.yaw)>180);
});

test('the search leads straight to Kostroma, with a walk and a drive before the skyline',()=>{
  const ids=STORYBOARD.map(s=>s.id);
  const search=ids.indexOf('search');
  assert.equal(STORYBOARD[search].destination,'Кострома');
  assert.equal(STORYBOARD[search+1].cues[0][3],STORYBOARD[search].destination);
  assert.ok(STORYBOARD.some(s=>s.city==='london'));
  assert.ok(STORYBOARD.some(s=>s.mode==='friends' && s.cues[0][2]==='Мультиплеер'));
  assert.deepEqual(ids.slice(-4),['car','avenue','skyline','final']);
  assert.equal(STORYBOARD.at(-4).mode,'drive');
  assert.equal(STORYBOARD.at(-4).camSwitchAt,undefined);
  assert.ok(STORYBOARD.at(-3).burstCars>0);
  assert.equal(STORYBOARD.at(-2).weatherTimeline.at(-1).weather,'evening');
});

test('the Moscow train cuts straight to a seated bus ride',()=>{
  const transit=STORYBOARD.filter(s=>s.mode.startsWith('bus-')||s.mode.startsWith('train-'));
  assert.deepEqual(transit.map(s=>s.mode),['train-ext','bus-ride']);
  const [rail,bus]=transit;
  assert.equal(STORYBOARD.indexOf(rail)+1,STORYBOARD.indexOf(bus));
  assert.equal(bus.city,rail.city);
  assert.equal(rail.ref,'МЦК');
  assert.equal(bus.duration+rail.duration,8);
  assert.ok(cabins.bus.seats[bus.seat]);
  assert.equal(occupants({seed:bus.seed,type:'bus'},0)[bus.seat],null);
});

test('captions leave room for the action',()=>{
  const {timeline}=setup();
  for(const [index,{scene}] of timeline.entries()){
    for(const [a,b,label,line] of scene.cues||[]){
      assert.ok(b-a>=2.6 && b>0 && a<scene.duration);
      assert.ok(label.length>0 && line.length>0);
      if(b>scene.duration){
        const next=timeline[index+1].scene.cues[0];
        assert.equal(next[3],line);
        assert.ok(Math.abs((b-scene.duration)-next[1])<1e-6);
      }
    }
  }
  assert.equal(timeline.at(-1).scene.mode,'end-card');
  assert.deepEqual(TRAILER_META.platforms,['Android','macOS','Linux','Windows']);
});

test('a cathedral spire fits inside the total mapped height',()=>{
  const footprint_m=[[0,0],[54,0],[54,32],[0,32]];
  const b={id:'cathedral',centroid_m:[27,16],ground_elevation_m:0,footprint_m,
    passport:{arch_class:'religious',building_type:'cathedral',religion:'christian'},
    sections:[{footprint_m,height_m:81,base_m:0,levels:16}],appearance:{source:'fallback_passport'}};
  const g=new Batch();
  buildHouse(g,b,()=>0,false,{get:()=>[0,0,1,1]});
  let peak=0;
  for(let i=0;i<g.n;i++)peak=Math.max(peak,g.floats[i*7+1]);
  assert.ok(Math.abs(peak-81)<.1,'spire height '+peak);
});
