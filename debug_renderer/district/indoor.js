import * as THREE from '../vendor/three.js';
import {geometry,texture} from './render.js';
import {Labels} from './ground.js';
import {Batch,K,edge} from './geometry.js';
import {worldPoint} from './carriages.js';

// One active cut in the streamed city. Only the original shell/ground is
// clipped. The replacement interior, signs and moving parts share an atlas.
export class Indoor {
  constructor(view){
    this.view=view;this.labels=new Labels();this.parts=[];this.g=new Batch();
  }
  cut(frame,u,v,z,l,w,height){
    const p=worldPoint(frame,u,v),a=frame.angle;
    this.view.uniforms.room.value.set(p.x,p.y,Math.cos(a),Math.sin(a));
    this.view.uniforms.roomSize.value.set(l/2,w/2,z,z+height);
  }
  add(g=this.g){
    const m=new THREE.Mesh(geometry(g.result()),this.material||null);
    this.parts.push(m);return m;
  }
  build(){
    this.add();
    const image=this.image=this.labels.result();
    const mat=this.material=this.view.makeMaterial(null,this.map=image&&texture(image));
    mat.uniforms.roomSize={value:new THREE.Vector4()};
    mat.uniforms.indoor={value:1};
    for(const m of this.parts){m.material=mat;this.view.scene.add(m);}
  }
  sign(g,p,angle,z,w,h,name,bg='#154b56',icon=''){
    const uv=this.labels.get(name,bg,'#ffffff',icon?'stop':'shop',icon);
    const c=Math.cos(angle)*w/2,s=Math.sin(angle)*w/2;
    if(uv)g.panel(edge([p.x-c,p.y-s],[p.x+c,p.y+s]),w/2,0,z,w,h,0xffffff,K.sign,uv);
  }
  dispose(){
    this.view.uniforms.roomSize.value.set(0,0,0,0);
    for(const m of this.parts){m.removeFromParent();m.geometry.dispose();}
    this.material?.dispose();this.map?.dispose();this.image?.close();
  }
}
