import * as THREE from '../vendor/three.js';
import {Batch,K,clamp} from './geometry.js';
import {geometry} from './render.js';
import {DEFAULT_CHARACTER,hexToInt,sanitizeCharacter} from './avatar.js';

const yellow=0xffc516,black=0x23262b,steel=0x9ca5ac;
const smooth=(a,b,k,dt)=>a+(b-a)*(1-Math.exp(-k*dt));

export class KickScooter {
  constructor(view,character=DEFAULT_CHARACTER){
    this.view=view;
    const root=this.root=new THREE.Group();
    view.scene.add(root);
    let g=new Batch(512);
    const box=(x,y,z,l,w,h,c,k=K.metal)=>g.box(x,y,z,l,w,h,0,c,k);
    const beam=(a,b,w,c,h=w)=>g.beam(a,b,w,h,c,K.metal,true);
    const add=(parent=root)=>{
      const mesh=new THREE.Mesh(geometry(g.result()),view.mat);
      mesh.castShadow=mesh.receiveShadow=true;
      parent.add(mesh);g=new Batch(512);return mesh;
    };
    const wheel=x=>{
      for(let i=0;i<6;i++) {
        const a=i*Math.PI/6,dx=.122*Math.cos(a),dz=.122*Math.sin(a);
        beam([x-dx,0,.127-dz],[x+dx,0,.127+dz],.082,black,.058);
      }
      box(x,0,.127,.13,.09,.13,steel);
      box(x,0,.127,.069,.113,.069,black);
    };
    wheel(-.48);
    box(-.035,0,.132,.81,.207,.094,yellow);
    box(-.035,0,.188,.77,.193,.022,black);
    for(const d of [-1,1]){
      beam([-.32,.071*d,.132],[-.48,.071*d,.127],.036,black);
      box(-.28,.105*d,.136,.14,.012,.044,0xf4eee2);
    }
    box(-.48,0,.278,.26,.142,.054,yellow);
    for(const d of [-1,1])box(-.48,.071*d,.166,.224,.017,.106,yellow);
    box(-.615,0,.26,.03,.095,.052,0xf63925,K.glow);
    beam([.295,0,.14],[.5,0,.36],.105,yellow);
    this.deckMesh=add();
    const fork=this.fork=new THREE.Group();fork.position.x=.5;root.add(fork);
    wheel(0);
    for(const d of [-1,1]){
      beam([0,.063*d,.127],[0,.045*d,.352],.037,black);
      box(-.085,.25*d,1.228,.048,.155,.05,black);
      box(-.085,.165*d,1.228,.06,.025,.06,yellow);
      box(-.042,.243*d,1.193,.012,.136,.017,steel);
    }
    beam([0,0,.295],[-.085,0,1.217],.083,yellow);
    box(-.085,0,1.228,.047,.55,.043,black);
    box(-.08,0,1.25,.126,.14,.064,black);
    box(-.08,0,1.285,.084,.093,.009,0x40525c);
    box(-.08,0,1.292,.014,.066,.005,0x92efe1,K.light);
    box(-.006,0,1.21,.047,.095,.053,0xfff0da,K.light);
    this.forkMesh=add(fork);
    this.rider=null;
    this.riderArms=null;
    this.first=false;
    this.setCharacter(character);
    this.reset();
  }
  setCharacter(appearance=DEFAULT_CHARACTER){
    const cfg=sanitizeCharacter(appearance);
    const female=cfg.gender==='female';
    const isDress=cfg.topStyle==='dress';
    const isSkirt=cfg.topStyle==='skirt';
    const coat=hexToInt(cfg.topColor,0x305774);
    const denim=hexToInt(cfg.pantsColor,0x34404d);
    const shoes=hexToInt(cfg.shoesColor,0xe9e6d9);
    const skin=hexToInt(cfg.skin,0xc49068);
    const hair=hexToInt(cfg.hairColor,0x362720);
    const hatCol=hexToInt(cfg.hatColor,0x2c3d52);
    const packCol=hexToInt(cfg.backpackColor,0x3a3f46);
    if(this.rider){
      this.root.remove(this.rider);
      this.rider.geometry?.dispose();
      this.rider=null;
    }
    if(this.riderArms){
      this.fork.remove(this.riderArms);
      this.riderArms.geometry?.dispose();
      this.riderArms=null;
    }
    let g=new Batch(512);
    const box=(x,y,z,l,w,h,c,k=K.metal)=>g.box(x,y,z,l,w,h,0,c,k);
    const beam=(a,b,w,c,h=w)=>g.beam(a,b,w,h,c,K.metal,true);
    const legCol=(isDress||isSkirt)?skin:denim;
    for(const d of [-1,1]){
      const foot=-.09+d*.141;
      box(foot,d*.047,.239,.23,.099,.085,shoes);
      beam([foot-.038,d*.047,.27],[foot+.061,d*.076,.65],.119,legCol);
      beam([foot+.061,d*.076,.65],[-.113,.088*d,1.04],.143,legCol);
      beam([-.054,(female?.165:.19)*d,1.49],[.079,.229*d,1.248],female?.098:.114,coat);
    }
    if(isDress||isSkirt){
      box(-.114,0,.91,.30,.38,.30,isDress?coat:denim);
    }else{
      box(-.114,0,1.018,.245,.313,.191,denim);
    }
    beam([-.116,0,1.062],[-.047,0,1.548],female?.305:.356,coat,female?.23:.264);
    if(cfg.backpack!=='none'){
      const courier=cfg.backpack==='courier';
      box(courier?-.29:-.244,0,1.326,courier?.29:.188,courier?.36:.306,courier?.45:.436,packCol);
      if(courier)box(-.44,0,1.30,.02,.32,.055,0xf5f1e6);
    }
    box(-.025,0,1.69,female?.215:.225,female?.215:.225,.278,skin);
    if(cfg.glasses!=='none'){
      const lensCol=cfg.glasses==='shades'?0x171c22:0x9cc8e6;
      for(const d of [-1,1])box(.095,d*.052,1.695,.02,.075,.046,lensCol);
    }
    if(cfg.hat==='cap'){
      box(-.046,0,1.812,.27,.26,.11,hatCol);
      box(.092,0,1.768,.13,.25,.03,hatCol);
    }else if(cfg.hat==='beanie'){
      box(-.042,0,1.82,.275,.27,.15,hatCol);
      box(-.042,0,1.765,.29,.28,.06,hatCol);
    }else if(cfg.hat==='hood'){
      box(-.065,0,1.71,.29,.29,.29,coat);
    }else if(cfg.hat==='beret'){
      box(-.035,0,1.825,.29,.29,.07,hatCol);
    }else if(cfg.hairStyle!=='bald'){
      box(-.04,0,1.812,.25,.25,.10,hair);
      if(cfg.hairStyle==='long'||cfg.hairStyle==='bob'){
        box(-.135,0,1.64,.09,.255,cfg.hairStyle==='long'?.34:.22,hair);
      }else if(cfg.hairStyle==='ponytail'){
        box(-.165,0,1.70,.095,.09,.24,hair);
      }else if(cfg.hairStyle==='buns'){
        for(const d of [-1,1])box(-.05,d*.135,1.86,.10,.10,.10,hair);
      }else if(cfg.hairStyle==='mohawk'){
        box(-.03,0,1.87,.22,.08,.09,hair);
      }
    }
    this.rider=new THREE.Mesh(geometry(g.result()),this.view.mat);
    this.rider.castShadow=this.rider.receiveShadow=true;
    this.root.add(this.rider);

    g=new Batch(128);
    const armCol=(cfg.topStyle==='tee'||isDress)?skin:coat;
    for(const d of [-1,1]){
      beam([-.416,d*.228,1.25],[-.095,d*.232,1.228],female?.076:.087,armCol);
      box(-.096,d*.235,1.245,.114,.1,.082,skin);
    }
    this.riderArms=new THREE.Mesh(geometry(g.result()),this.view.mat);
    this.riderArms.castShadow=this.riderArms.receiveShadow=true;
    this.fork.add(this.riderArms);
  }
  reset(){
    this.root.visible=false;
    this.speed=this.steer=this.pan=this.tilt=this.slope=0;
  }
  update(p,dt){
    const k=p.keys;
    const brake=k.Space||k.KeyS||k.ArrowDown,gas=k.KeyW||k.ArrowUp;
    const limit=k.ShiftLeft||k.ShiftRight?3.5:25/3.6;
    this.speed=clamp(this.speed+dt*(brake?-6.5:gas?(this.speed>limit?-3:2.55):-.88),0,Math.max(limit,this.speed));
    const turn=Number(!!(k.KeyA||k.ArrowLeft))-Number(!!(k.KeyD||k.ArrowRight));
    this.steer=smooth(this.steer,turn,8,dt);
    p.yaw+=this.steer*dt*Math.min(1.91,this.speed*1.35,7.9/Math.max(1,this.speed));
    const c=Math.cos(p.yaw),s=Math.sin(p.yaw);
    const steps=Math.max(1,Math.ceil(dt*this.speed/.15));
    for(let i=0;i<steps;i++){
      const d=dt*this.speed/steps;
      const pos=p.test.set(p.x-s*d,p.z+.82,-p.y-c*d);
      p.world.space.resolve(pos,.355,p.settings.trees);
      if(!p.world.ready(pos.x,-pos.z)){this.speed=0;p.edge();break;}
      const ground=p.world.floor(pos.x,-pos.z,p.z);
      if(ground>p.z+.28||(p.x-pos.x)*s+(-pos.z-p.y)*c<d*.45){this.speed=0;break;}
      p.x=pos.x;p.y=-pos.z;p.z=ground;
    }
    p.vx=-s*this.speed;p.vy=c*this.speed;
    const ahead=p.world.floor(p.x-.5*s,p.y+.5*c,p.z);
    this.slope=smooth(this.slope,clamp(Math.atan2(ahead-p.z,.5),-.24,.24),10,dt);
    p.eye=smooth(p.eye,p.z+1.79,18,dt);p.alt=p.eye-p.world.height(p.x,p.y);
    this.pose(p);
  }
  pose(p){
    this.root.visible=true;this.rider.visible=!this.first;
    this.root.position.set(p.x,p.z+.008,-p.y);
    const lean=this.steer*this.speed*.024;
    this.root.rotation.set(-lean,p.yaw+Math.PI/2,this.slope,'YZX');
    this.fork.rotation.y=this.steer*.27;
    const cam=p.view.camera,yaw=p.yaw+this.pan;
    p.cameraLens(this.first?78:63);
    if(this.first){
      cam.position.set(p.x+.09*Math.sin(p.yaw),p.eye,-p.y+.09*Math.cos(p.yaw));
      cam.rotation.set(this.tilt-.28+this.slope*.48,yaw,lean*.18,'YXZ');
    }else{
      const tilt=clamp(.24-this.tilt,.035,1.15),back=3.65*Math.cos(tilt);
      cam.position.set(p.x+back*Math.sin(yaw),p.eye-.68+3.65*Math.sin(tilt),-p.y+back*Math.cos(yaw));
      cam.rotation.set(-tilt,yaw,0,'YXZ');
      p.clipCamera();
    }
    p.lights();
  }
}
