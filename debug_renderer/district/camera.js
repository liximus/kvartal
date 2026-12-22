import {Vector3,Quaternion} from '../vendor/three.js';
import {clamp} from './geometry.js';

// Keep the optical pose independent from simulation. In particular a chase
// camera must never integrate the previous frame of a cinematic interpolation.
const pose=()=>({position:new Vector3(),quaternion:new Quaternion(),fov:0});
function copy(out,input){
  out.position.copy(input.position);
  out.quaternion.copy(input.quaternion);
  out.fov=input.fov;
}
function lens(camera,fov){
  if(Math.abs(camera.fov-fov)<.001)return;
  camera.fov=fov;camera.updateProjectionMatrix();
}
export const smooth=t=>t*t*t*(10+t*(6*t-15));

export class CameraDirector {
  constructor(view,world,settings,onCut=()=>{}){
    this.view=view;this.world=world;this.settings=settings;this.onCut=onCut;
    this.from=pose();this.last=pose();this.live=pose();
    this.reset();
  }
  reset(){
    this.shot=null;this.start=0;this.duration=0;this.restorable=false;
  }
  restore(){
    if(!this.restorable)return;
    const c=this.view.camera;
    c.position.copy(this.live.position);c.quaternion.copy(this.live.quaternion);
    lens(c,this.live.fov);
    this.restorable=false;
  }
  // Inspect the segment once when switching. A short dissolve is preferable
  // to a flight through an apartment, the tunnel ceiling or an unloaded block.
  clear(a,b){
    const len=a.distanceTo(b);
    if(len>78)return false;
    const n=Math.ceil(len/1.35);
    for(let i=1;i<n;i++){
      const t=i/n,x=a.x+(b.x-a.x)*t,y=-a.z-(b.z-a.z)*t,z=a.y+(b.y-a.y)*t;
      if(!this.world.ready(x,y)||z<this.world.height(x,y)+.26||
         this.world.space.buildingAt(x,y,z,.22))return false;
    }
    return true;
  }
  present(shot,now,indoor=false){
    const c=this.view.camera;
    copy(this.live,c);
    if(shot!==this.shot){
      const previous=this.shot;
      this.shot=shot;this.duration=0;
      if(previous&&this.settings.motion!==false){
        copy(this.from,this.last);
        const d=c.position.distanceTo(this.from.position);
        const title=shot==='title'||previous==='title';
        const through=indoor!==this.indoor||d>1.3&&(indoor||!this.clear(this.from.position,c.position));
        if(through||!title&&d>3&&/drive|kick|rider/.test(shot+previous)){
          this.onCut();
        }else{
          this.duration=title?1120:clamp(240+d*13,255,860);
          this.start=now;
        }
      }
    }
    this.indoor=indoor;
    if(this.settings.motion===false)this.duration=0;
    if(this.duration){
      const t=clamp((now-this.start)/this.duration,0,1);
      const mix=smooth(t);
      c.position.lerpVectors(this.from.position,this.live.position,mix);
      c.quaternion.slerpQuaternions(this.from.quaternion,this.live.quaternion,mix);
      lens(c,this.from.fov+(this.live.fov-this.from.fov)*mix);
      this.restorable=true;
      if(t>=1)this.duration=0;
    }
    copy(this.last,c);
  }

  // Bounded drift follows the skyline, so a long stay at the title never
  // rotates the camera into a tree or a nearby wall. Use a narrower sweep on
  // a portrait display to keep the setting sun inside the frame.
  frameTitle(p){
    const cam=this.view.camera,w=this.world;
    this.clock=0;
    const x=p.x,y=p.y,base=w.height(x,y);
    let dx=26*Math.sin(p.yaw),dy=-26*Math.cos(p.yaw);
    let h=base+29;
    for(let n=0;n<6;n++){
      if(w.ready(x+dx,y+dy)&&!w.space.buildingAt(x+dx,y+dy,h,3)&&
        !w.space.buildingAt(x+dx-5,y+dy-7,h-1,4))break;
      dx*=.63;dy*=.63;h+=4;
    }
    this.anchor={x:x+dx,y:y+dy,h,near:cam.aspect<1};
  }
  title(p,dt){
    if(!this.anchor)this.frameTitle(p);
    const cam=this.view.camera,a=this.anchor;
    if(this.settings.motion!==false)this.clock+=dt*.118;
    const u=Math.sin(this.clock),v=1-Math.cos(this.clock);
    const portrait=cam.aspect<1;
    cam.position.set(a.x+2.6*u,a.h+1.15*v,-a.y+2.1*u);
    cam.rotation.set((portrait?-.202:-.145)+.012*u,2.079+clamp(.238*cam.aspect,.08,.51)+.038*u,0,'YXZ');
    lens(cam,portrait?67:54);
    return a.h-this.world.height(p.x,p.y);
  }
}
