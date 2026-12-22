import test from 'node:test';
import assert from 'node:assert/strict';
import {PerspectiveCamera} from '../debug_renderer/vendor/three.js';
import {CameraDirector,smooth} from '../debug_renderer/district/camera.js';
import {houseAt,sameHouse,LabelSpace} from '../debug_renderer/district/cartography.js';
import {stickMotion,movementAxes} from '../debug_renderer/district/touch.js';

test('analog walking has radial acceleration, diagonal strafing and a dead zone',()=>{
  const keys={KeyA:true,KeyW:true};
  const stick=stickMotion(12,-16,50);
  assert(stick.forward>.25&&stick.forward<.4);
  assert(Math.abs(stick.right/stick.forward-.75)<1e-8);
  assert.deepEqual(movementAxes({keys,stick}),stick);
  assert.deepEqual(movementAxes({keys}),{forward:1,right:-1,sprint:false});
  assert.deepEqual(stickMotion(NaN,2),{forward:0,right:0,sprint:false});
  assert.deepEqual(stickMotion(0,8,50),{forward:0,right:0,sprint:false});
  const run=stickMotion(-75,100,50);
  assert.equal(Math.hypot(run.forward,run.right),1);
  assert(run.sprint);
});

test('selection follows the actual footprint including the courtyard, not a bounding box',()=>{
  const b=[[[0,0],[12,0],[12,10],[0,10]]];
  const courtyard=[[2,2],[9,2],[9,8],[2,8]];
  const h=[5,5,'Улица, 3','Музей','42',[courtyard]];
  const tiles=[{b,houses:[h]}];
  assert.equal(houseAt(tiles,6,6),null);
  assert.equal(houseAt(tiles,16,6),null);
  const target=houseAt(tiles,1,1);
  assert.equal(target.name,'Музей');
  assert(sameHouse(h,target));
  assert(sameHouse(h,{kind:'Дом',x_m:5,y_m:5}));
  assert(!sameHouse(h,{...target,outside:true}));
  assert(!sameHouse(h,{...target,buildingId:'different'}));
});

test('label collision checks work across grid boundaries and rotated text',()=>{
  const space=new LabelSpace(320,480);
  assert(space.reserve(115,63,110,12));
  assert(!space.reserve(110,69,34,11));
  assert(!space.reserve(112,91,65,11,Math.PI/2));
  assert(space.reserve(140,106,65,11));
  assert(!space.reserve(305,10,110,11));
});

function setup(){
  const camera=new PerspectiveCamera(65,1.8);
  const world={ready:()=>true,height:()=>0,space:{buildingAt:()=>null}};
  let cuts=0;
  const settings={motion:true};
  const director=new CameraDirector({camera},world,settings,()=>cuts++);
  camera.position.set(0,2,0);
  director.present('walk',0);
  return {director,camera,world,settings,cuts:()=>cuts};
}
test('camera easing is symmetric and never feeds the simulation its previous tween',()=>{
  assert.equal(smooth(0),0);assert.equal(smooth(.5),.5);assert.equal(smooth(1),1);
  const {director:d,camera:c}=setup();
  c.position.x=9;c.fov=52;
  d.present('drone',100);
  assert.equal(c.position.x,0);assert.equal(c.fov,65);
  d.restore();
  assert.equal(c.position.x,9);assert.equal(c.fov,52);
  d.present('drone',100+d.duration/2);
  assert.equal(c.position.x,4.5);
  d.restore();c.position.x=10;
  d.present('walk',320);
  assert.equal(c.position.x,4.5);
  d.restore();d.present('walk',1200);
  assert.equal(c.position.x,10);assert.equal(d.duration,0);
});

test('camera avoids flying through a wall and skips motion when requested',()=>{
  const {director:d,camera:c,world,settings,cuts}=setup();
  world.space.buildingAt=x=>x>2&&x<6;
  c.position.x=8;d.present('drone',100);
  assert.equal(cuts(),1);assert.equal(d.duration,0);
  settings.motion=false;
  c.position.x=0;d.present('walk',135);
  assert.equal(cuts(),1);assert.equal(c.position.x,0);
});
