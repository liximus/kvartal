import test from 'node:test';
import assert from 'node:assert/strict';
import {edge,K} from '../debug_renderer/district/geometry.js';
import {storefront} from '../debug_renderer/district/storefront.js';

function draw(top){
  const boxes=[],panels=[];
  const g={wallBox:(...args)=>boxes.push(args),panel:(...args)=>panels.push(args)};
  storefront(g,edge([0,0],[12,0]),6,100,{name:'Кафе',category:'cafe'},
    {get:()=>[0,0,1,1]},3,x=>101+x*.2,top);
  return {boxes,panels};
}

test('café adds only a sign and backing above the uphill end of the pavement',()=>{
  const {boxes,panels}=draw(110);
  assert.equal(boxes.length,1);
  assert.equal(panels.length,1);
  const [,u,,z,w,h,,material]=panels[0];
  assert.equal(material,K.sign);
  assert.ok(z-h/2>101+(u+w/2)*.2+2.3);
});

test('omit a sign when the wall above the pavement is too short',()=>{
  assert.deepEqual(draw(104),{boxes:[],panels:[]});
});
