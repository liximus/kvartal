import {movementAxes} from './touch.js';
import {KickScooter} from './scooter.js';
import * as THREE from '../vendor/three.js';
import {createForzaCarSystem} from '../car_engine.js';
import {clamp} from './geometry.js';
import {Bodycam} from './bodycam.js';
import {Soundscape} from './sound.js';
import {DEFAULT_CHARACTER,buildAvatar,sanitizeCharacter,updateAvatarPose} from './avatar.js';

export const modes={walk:'Пешком',body:'Нагрудная камера',drone:'Дрон',drive:'За рулём',kick:'Электросамокат'};
const lerp=(a,b,k,dt)=>a+(b-a)*(1-Math.exp(-dt*k));
const unwrapAngle=a=>Math.atan2(Math.sin(a),Math.cos(a));
const lerpAngle=(a,b,k,dt)=>a+unwrapAngle(b-a)*(1-Math.exp(-dt*k));
const tiltLimit=1.537;

export class Player {
  constructor(world,notify,character=DEFAULT_CHARACTER){
    this.world=world;this.view=world.view;this.settings=world.settings;this.notify=notify;
    this.sound=new Soundscape(this.settings);this.car=null;
    this.keys=Object.create(null);this.mode='walk';
    this.x=this.y=this.z=0;this.yaw=this.pitch=this.vx=this.vy=this.vz=0;
    this.bodyYaw=0;this.thirdPerson=!!this.settings.thirdPerson;this.thirdDist=3.3;
    this.character=sanitizeCharacter(character);this.avatar=null;
    this.alt=1.7;this.torch=false;this.airborne=false;this.lastSpace=-1000;
    this.crouch=false;this.crouchToggled=false;this.sprintToggled=false;this.roll=0;this.flySpeed=12;this._flySpeed=12;
    this.mount=new Bodycam();this.phase=0;this.sway=0;this.eye=0;this.lastEdge=-1e6;
    this.test=new THREE.Vector3();this.dir=new THREE.Vector3();
  }
  setCharacter(appearance){
    this.character=sanitizeCharacter(appearance);
    if(this.avatar){
      this.view.scene.remove(this.avatar.root);
      this.avatar.dispose?.();
      this.avatar=null;
    }
    if(this.kick?.setCharacter)this.kick.setCharacter(this.character);
    if(this.thirdPerson&&this.mode==='walk')this.updateAvatar(0);
  }
  _ensureAvatar(){
    if(!this.avatar){
      this.avatar=buildAvatar(this.character,{local:true});
      this.avatar.root.visible=false;
      this.view.scene.add(this.avatar.root);
    }
    return this.avatar;
  }
  toggleThirdPerson(force){
    const next=typeof force==='boolean'?force:!this.thirdPerson;
    if(next===this.thirdPerson)return;
    this.thirdPerson=next;
    this.settings.thirdPerson=next;
    this.bodyYaw=this.yaw;
    this.notify(next?'Вид от 3-го лица':'Вид от 1-го лица');
    this.updateAvatar(0);
    if(this.mode==='walk')this.syncCamera(0);
  }
  updateAvatar(dt,hiddenOverride=false){
    const show=!hiddenOverride&&this.mode==='walk'&&this.thirdPerson&&!this.riding;
    if(!show){
      if(this.avatar)this.avatar.root.visible=false;
      return;
    }
    const av=this._ensureAvatar();
    av.root.visible=true;
    av.root.position.set(this.x,this.z,-this.y);
    av.root.rotation.set(0,this.bodyYaw,0);
    updateAvatarPose(av,{
      mode:this.mode,
      speed:Math.hypot(this.vx,this.vy),
      crouch:this.crouch,
      airborne:this.airborne,
      fly:this.fly,
      pitch:this.pitch,
      isLocal:true,
    },dt);
  }
  clear(){this.keys=Object.create(null);this.stick=null;this.vx=this.vy=0;this.crouchToggled=false;this.sprintToggled=false;}
  place(x,y,yaw,pitch=.049,h=1.68,mode='walk',resume=false){
    this.clear();this.car?.hide();this.kick?.reset();
    this.x=x;this.y=y;this.yaw=yaw;this.bodyYaw=yaw;this.pitch=pitch;this.vz=0;
    this.alt=h;
    this.mode=mode==='drive'||mode==='kick'?'walk':mode;
    this.fly=this.mode!=='drone'&&h>2.2;
    this.flySpeed=this.mode==='drone'?27:12;this._flySpeed=this.flySpeed;
    this.airborne=false;this.crouch=false;this.roll=0;
    const ground=this.world.floor(x,y);
    this.z=ground+Math.max(0,h-1.68);
    this.eye=this.z+(mode==='body'?1.38:1.68);
    this.mount.reset(yaw,pitch);
    if(resume&&mode==='drive')this.driving(true,true);
    else if(mode==='drive'||mode==='kick')this.setMode(mode);
    else{this.updateAvatar(0);this.syncCamera(0);}
  }
  driving(reset=false,resume=false){
    const w=this.world,{scene,camera}=this.view;
    if(!this.car){
      this.car=createForzaCarSystem({
        scene,camera,controls:this.settings,prepareCar:this.view.prepareCar,
        getGroundHeight:(x,y,h)=>w.floor(x,y,h-.92),
        detectSurface:(x,y)=>w.space.surface(x,y,this.z),
        resolveCollisions:(p,r)=>w.space.resolve(p,r,this.settings.trees),
        getWeather:()=>this.settings.weather,
        getAudioCtx:()=>this.sound.ctx,
        isAudioEnabled:()=>!!this.sound.ctx&&this.settings.audio,
        onImpactShake:()=>{},
      });
    }
    const car=this.car,s=car.state;
    const near=s.spawned&&Math.hypot(s.pos.x-this.x,s.pos.z+this.y)<19;
    if(reset||!near) {
      const road=resume?this:w.locate(this.x,this.y,'drive',this.yaw);
      car.spawnAt(road.x,-road.y,road.yaw,true);
    }
    car.enter(s.pos.x,s.pos.z,s.yaw);
    this.x=s.pos.x;this.y=-s.pos.z;this.z=s.pos.y;this.yaw=s.yaw;
    this.mode='drive';this.fly=false;this.alt=2;this.updateAvatar(0);
    this.cameraLens(66);
  }
  setMode(mode){
    if(mode===this.mode)return;
    const prev=this.mode;
    if(prev==='kick')this.kick.reset();
    this.clear();
    if(prev==='drive'){
      const c=this.car.state;
      this.car.exit();
      let side=1;
      this.yaw=c.yaw;
      for(const v of [-1,1,-1.7,1.7]){
        const x=c.pos.x+v*1.86*Math.cos(c.yaw),y=-c.pos.z+v*1.86*Math.sin(c.yaw);
        if(this.world.ready(x,y)&&this.world.space.clear(x,y,.38)){side=v;break;}
      }
      this.x=c.pos.x+side*1.86*Math.cos(c.yaw);this.y=-c.pos.z+side*1.86*Math.sin(c.yaw);
      this.z=this.world.floor(this.x,this.y,c.pos.y);this.pitch=-.023;
    }
    if(mode==='drive'){this.driving();return;}
    if(mode==='drone'){
      this.z=Math.max(this.z,this.world.height(this.x,this.y)+36);
      this.pitch=-.555;this.fly=false;this.flySpeed=27;this._flySpeed=27;
    }else if(prev==='drone'){
      const at=this.world.locate(this.x,this.y,'free',this.yaw);
      this.x=at.x;this.y=at.y;this.z=this.world.floor(this.x,this.y);this.pitch=.024;
      this.fly=false;
    }
    if(mode==='kick'){
      this.kick??=new KickScooter(this.view,this.character);
      this.fly=false;this.z=this.world.floor(this.x,this.y,this.z);this.eye=this.z+1.79;
    }
    this.mode=mode;this.vz=0;this.airborne=false;this.crouch=false;this.crouchToggled=false;this.sprintToggled=false;this.roll=0;
    if(prev==='drone'||prev==='drive'||mode==='drone')this.eye=this.z+1.68;
    this.mount.reset(this.yaw,this.pitch);
    this.updateAvatar(0);
    this.syncCamera(0);
  }
  jump(){
    if(this.mode==='drive'||this.mode==='drone'||this.mode==='kick')return;
    const now=performance.now();
    if(this.settings.doubleTapFly!==false&&now-this.lastSpace<=310){
      this.fly=!this.fly;this.lastSpace=-1e4;this.vz=0;this.airborne=true;
      if(this.fly){this.flySpeed=12;this._flySpeed=12;this.crouchToggled=false;}
      this.notify(this.fly?(this.settings.touch?'Полёт · стрелки меняют высоту, ползунок — скорость':'Полёт · Пробел вверх, Shift вниз, Ctrl быстрее, колёсико — скорость'):'Возвращаюсь на землю');return;
    }
    this.lastSpace=now;
    if(!this.airborne&&!this.fly){this.vz=5.1;this.airborne=true;}
  }
  key(code){
    if(code==='ControlLeft'&&this.settings.sprintMode==='toggle'&&this.mode!=='drive'&&this.mode!=='kick'){
      this.sprintToggled=!this.sprintToggled;
      if(this.sprintToggled)this.crouchToggled=false;
      return;
    }
    if(code==='ShiftLeft'&&this.settings.crouchMode==='toggle'&&!this.fly&&this.mode!=='drone'&&this.mode!=='drive'&&this.mode!=='kick'){
      this.crouchToggled=!this.crouchToggled;
      if(this.crouchToggled)this.sprintToggled=false;
      return;
    }
    if(code==='Digit5'){this.setMode(this.mode==='kick'?'walk':'kick');return;}
    if(this.mode==='kick'){
      if(code==='KeyE'){this.setMode('walk');return;}
      if(code==='KeyV'){this.kick.first=!this.kick.first;this.kick.pan=this.kick.tilt=0;return;}
      if(code==='KeyZ'){this.kick.pan=this.kick.tilt=0;return;}
    }
    if(code==='Digit4'){this.setMode('drive');return;}
    if(code==='Digit3'){this.setMode('drone');return;}
    if(code==='Digit2'||code==='KeyB'){this.setMode(code==='KeyB'&&this.mode==='body'?'walk':'body');return;}
    if(code==='Digit1'){this.setMode('walk');return;}
    if((code==='KeyV'||code==='F5')&&this.mode==='walk'){this.toggleThirdPerson();return;}
    if(code==='KeyE'&&this.mode!=='drone'){this.setMode(this.mode==='drive'?'walk':'drive');return;}
    if(code==='Space')this.jump();
    if(code==='KeyL'){
      if(this.mode==='drive')this.car.setHeadlights(!this.car.state.headlightsOn);
      else{this.torch=!this.torch;this.notify(this.torch?'Фонарик включён':'Фонарик выключен');}
    }
    if(code==='KeyR'){
      if(this.mode==='drive')this.driving(true);
      else {
        const a=this.world.locate(this.x,this.y,'walk',this.yaw);
        this.place(a.x,a.y,a.yaw);
      }
    }
    if(this.mode==='drive'){
      if(code==='KeyV')this.notify(this.car.cycleCameraView());
      if(code==='KeyC')this.car.togglePreset();
      if(code==='KeyX')this.notify(this.car.cycleSpeedLimit());
      if(code==='KeyZ')this.car.resetCameraAngle();
    }
  }
  look(dx,dy){
    const mul=this.world.settings?.sensitivity??1;
    const ySign=this.world.settings?.invertY?-1:1;
    dx*=mul;dy*=mul*ySign;
    if(this.mode==='kick'){
      const k=this.kick;
      k.pan-=dx*.0023;
      if(k.first)k.pan=clamp(k.pan,-1.7,1.7);
      k.tilt=clamp(k.tilt-dy*.0023,-.93,.8);return;
    }
    if(this.mode==='drive')return this.car.onMouseLook(dx,dy);
    const sens=this.mode==='body'?.00205:.00226;
    this.yaw-=dx*sens;this.pitch=clamp(this.pitch-dy*sens,-tiltLimit,tiltLimit);
  }
  setFlySpeed(speed,silent=false){
    const next=clamp(speed,3,120);
    if(Math.abs(next-this.flySpeed)>.02){
      this.flySpeed=next;
      if(!silent)this.notify('Скорость полёта: '+Math.round(this.flySpeed*3.6)+' км/ч');
    }
    return this.flySpeed;
  }
  wheel(delta,touch=false){
    if(this.mode==='drive')return this.car.onMouseWheel(delta);
    if(this.mode==='drone'||this.fly){
      const step=clamp(-delta/100,-1.5,1.5);
      if(!step)return;
      this.setFlySpeed(this.flySpeed*Math.pow(1.14,step));
    }
    else if(this.mode==='walk'&&this.thirdPerson&&!this.fly){
      const step=touch?clamp(delta/100,-2,2):Math.sign(delta);
      this.thirdDist=clamp(this.thirdDist+step*.35,1.9,6.2);
    }
  }
  edge(nx,ny) {
    const now=performance.now();
    if(now-this.lastEdge>4800){
      this.lastEdge=now;
      const blocked=nx!=null&&ny!=null?this.world.at(nx,ny):null;
      if(blocked?.stalled){
        this.world.retryTile(nx,ny);
        this.notify('Ошибка загрузки участка — повторяю попытку…');
      }else{
        this.notify(this.world.info.cache_only?'Край загруженной карты · M открывает другие места':'Дальше карта ещё строится');
      }
    }
  }
  update(dt){
    if(this.mode==='kick')return this.kick.update(this,dt);
    if(this.mode==='drive'){
      const state=this.car.state;
      this.car.update(dt,this.keys);
      if(!this.world.ready(state.pos.x,-state.pos.z)){
        this.car.spawnAt(this.x,-this.y,this.yaw,true);this.edge(state.pos.x,-state.pos.z);
      }
      this.x=state.pos.x;this.y=-state.pos.z;this.z=state.pos.y;this.yaw=state.yaw;this.alt=2;
      this.clipCamera();this.lights();
      return;
    }
    const k=this.keys,body=this.mode==='body',drone=this.mode==='drone',floating=drone||this.fly;
    const crouchHeld=!!(k.ShiftLeft||k.ShiftRight);
    const crouch=!floating&&(this.settings.crouchMode==='toggle'?this.crouchToggled:crouchHeld);
    this.crouch=crouch;
    const axes=movementAxes(this);
    if(this.settings.sprintMode==='toggle'&&Math.hypot(axes.forward,axes.right)<.05)this.sprintToggled=false;
    const sprintKey=this.settings.sprintMode==='toggle'?this.sprintToggled:!!(k.ControlLeft||k.ControlRight);
    const fast=!crouch&&(axes.sprint||sprintKey);
    this._flySpeed=floating?lerp(this._flySpeed??this.flySpeed,this.flySpeed,7,dt):this.flySpeed;
    const speed=floating?(this._flySpeed*(fast?2.5:1)):crouch?1.85:fast?7.34:3.64;
    let f=axes.forward,r=axes.right;
    const norm=speed/Math.max(1,Math.hypot(f,r));
    f*=norm;r*=norm;
    const c=Math.cos(this.yaw),s=Math.sin(this.yaw);
    this.vx=lerp(this.vx,-s*f+c*r,drone?8:16,dt);
    this.vy=lerp(this.vy,c*f+s*r,drone?8:16,dt);
    if(floating){
      const up=(k.Space||drone&&k.KeyE?1:0)-(k.ShiftLeft||k.ShiftRight||k.KeyQ?1:0);
      this.vz=lerp(this.vz,up*speed*.81,12,dt);
    }
    const steps=clamp(Math.ceil(dt*speed/(floating?2:.21)),1,10);
    for(let i=0;i<steps;i++){
      const delta=dt/steps;
      const pos=this.test.set(this.x+this.vx*delta,this.z+.85,-this.y-this.vy*delta);
      if(!floating)this.world.space.resolve(pos,.334,this.settings.trees);
      if(this.world.ready(pos.x,-pos.z)){
        this.x=pos.x;this.y=-pos.z;
      }else if(Math.hypot(this.vx,this.vy)>.3)this.edge(pos.x,-pos.z);
      const floor=this.world.floor(this.x,this.y,this.z);
      if(floating)this.z=clamp(this.z+this.vz*delta,floor-.14,floor+(drone?420:215));
      else{
        this.vz-=13.8*delta;this.z+=this.vz*delta;
        if(this.z<=floor+.016||!this.airborne&&this.z-floor<.27){
          this.vz=0;this.airborne=false;this.z=floor;
        }else this.airborne=true;
      }
    }
    const moving=Math.hypot(this.vx,this.vy);
    const step=!floating&&!this.airborne&&moving>.45;
    this.sway=lerp(this.sway,step?1:0,11,dt);
    const prev=this.phase;
    if(step)this.phase+=dt*(crouch?6.8:fast?12.4:9.51)*Math.min(1,moving/2);
    if(!crouch&&Math.floor(this.phase/Math.PI)!==Math.floor(prev/Math.PI)){
      this.sound.step(this.world.space.surface(this.x,this.y,this.z),fast);
    }
    const eyeH=body?(crouch?.98:1.38):(crouch?1.22:1.68);
    this.eye=lerp(this.eye,this.z+eyeH,body?10:floating?27:20,dt);
    this.alt=this.eye-this.world.height(this.x,this.y);
    if(body)this.mount.update(dt,this.yaw,this.pitch,moving,c*this.vx+s*this.vy,!floating&&!this.airborne,this.settings.bob);
    if(this.mode==='walk'&&this.thirdPerson){
      if(moving>.25){
        const targetBody=Math.atan2(-this.vx,this.vy);
        this.bodyYaw=lerpAngle(this.bodyYaw,targetBody,12,dt);
      }else if(Math.abs(unwrapAngle(this.yaw-this.bodyYaw))>1.25){
        this.bodyYaw=lerpAngle(this.bodyYaw,this.yaw,7,dt);
      }
    }else{
      this.bodyYaw=this.yaw;
    }
    this.updateAvatar(dt);
    this.syncCamera(fast&&step?4:0,dt);
  }
  clipCamera(){
    const camera=this.view.camera,p=camera.position;
    if(this.mode==='drive'&&this.car.state.camView>1)return;
    const anchor=this.test.set(this.x,this.z+1.46,-this.y);
    const delta=this.dir.copy(p).sub(anchor),len=delta.length();
    for(let s=1.44;s<len;s+=.39){
      const u=s/len;
      if(this.world.space.buildingAt(anchor.x+delta.x*u,-anchor.z-delta.z*u,anchor.y+delta.y*u,.14)){
        p.copy(anchor).addScaledVector(delta,Math.max(0,(s-.42)/len));
        p.y+=.36;camera.lookAt(this.x-Math.sin(this.yaw)*4,this.z+1.1,-this.y-Math.cos(this.yaw)*4);break;
      }
    }
  }
  cameraLens(fov){
    const cam=this.view.camera;
    if(Math.abs(cam.fov-fov)>.02){cam.fov=fov;cam.updateProjectionMatrix();}
  }
  syncCamera(k,dt=0) {
    if(this.mode==='kick')return this.kick.pose(this);
    const body=this.mode==='body',drone=this.mode==='drone',cam=this.view.camera;
    if(body){
      const m=this.mount;
      this.cameraLens(dt>0?lerp(cam.fov,88,10,dt):88);
      cam.position.set(this.x+m.side*Math.cos(m.yaw),this.eye+m.lift,-this.y-m.side*Math.sin(m.yaw));
      cam.rotation.set(m.pitch+m.nod,m.yaw+m.pan,m.roll+(this.roll||0),'YXZ');
    }else if(this.mode==='walk'&&this.thirdPerson){
      const targetFov=65+k;
      this.cameraLens(dt>0?lerp(cam.fov,targetFov,10,dt):targetFov);
      const pitch=clamp(this.pitch,-1.15,0.92);
      const anchorY=this.eye-.16;
      const dirX=Math.sin(this.yaw)*Math.cos(pitch);
      const dirY=-Math.sin(pitch);
      const dirZ=Math.cos(this.yaw)*Math.cos(pitch);
      let d=this.thirdDist;
      for(let s=.5;s<=this.thirdDist;s+=.25){
        const cx=this.x+dirX*s;
        const cz=-this.y+dirZ*s;
        const cy=anchorY+dirY*s;
        if(this.world.space.buildingAt(cx,-cz,cy,.22)){
          d=Math.max(.35,s-.32);break;
        }
        const ground=this.world.floor(cx,-cz,this.z)+.28;
        if(cy<ground){
          d=Math.max(.35,s-.22);break;
        }
      }
      const px=this.x+dirX*d;
      const pz=-this.y+dirZ*d;
      const py=Math.max(anchorY+dirY*d,this.world.floor(px,-pz,this.z)+.28);
      cam.position.set(px,py,pz);
      cam.rotation.set(pitch,this.yaw,this.roll||0,'YXZ');
      if(this.avatar)this.avatar.root.visible=!this.riding&&d>=.85;
    }else{
      const targetFov=(drone?61:68)+k;
      this.cameraLens(dt>0?lerp(cam.fov,targetFov,10,dt):targetFov);
      const amplitude=this.sway*(this.settings.bob&&!drone?.028:0),bounce=Math.sin(this.phase);
      cam.position.set(this.x,this.eye+amplitude*Math.abs(bounce),-this.y);
      cam.rotation.set(this.pitch+amplitude*.108*Math.cos(this.phase*2),this.yaw,bounce*amplitude*.24+(this.roll||0),'YXZ');
    }
    this.lights();
  }
  lights() {
    const cam=this.view.camera,u=this.view.uniforms;
    const car=this.mode==='drive';
    u.torch.value=car?(this.car.state.headlightsOn?1.25:0):this.torch?1:0;
    if(car){
      u.torchPos.value.set(this.x-1.91*Math.sin(this.yaw),this.z+.84,-this.y-1.91*Math.cos(this.yaw));
      u.torchDir.value.set(-Math.sin(this.yaw),-.115,-Math.cos(this.yaw)).normalize();
    }else if(this.mode==='walk'&&this.thirdPerson){
      u.torchPos.value.set(this.x,this.eye,-this.y);
      cam.getWorldDirection(u.torchDir.value);
    }else{
      u.torchPos.value.copy(cam.position);cam.getWorldDirection(u.torchDir.value);
    }
  }
}

