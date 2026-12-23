import * as THREE from '../vendor/three.js';
import {geometry,terrain,texture,lightField} from './render.js';
import {terrainSampler,closest,clamp} from './geometry.js';
import {Spatial} from './spatial.js';
import {Corrections} from './corrections.js';
import {thinUrbanTrees} from './forest.js';

export const cell=(x,s=500)=>Math.floor(x/s+.5);
export const key=(a,b)=>a+'_'+b;
// Time of entry along the velocity vector. A centre-distance heuristic
// otherwise favours side streets when driving along a tile boundary.
function entryTime(dx,dy,vx,vy,half){
  let enter=0,exit=16;
  for(const [d,v] of [[dx,vx],[dy,vy]]){
    if(Math.abs(v)<.01){
      if(Math.abs(d)>half)return Infinity;
      continue;
    }
    const a=(d-half)/v,b=(d+half)/v;
    enter=Math.max(enter,Math.min(a,b));
    exit=Math.min(exit,Math.max(a,b));
  }
  return enter<exit?enter:Infinity;
}

const closeImage=im=>im?.close?.();
function disposeMap(map){
  if(map){map.dispose();closeImage(map.image);}
}
function release(ms){
  for(const m of ms){m.removeFromParent();m.geometry.dispose();}
  ms.length=0;
}

// A tile has one surface, one inexpensive shell and optional, short-range
// details. Tree and vehicle instances share their geometry across all tiles.
// Old responses may arrive after a jump. Compare by instance, not only key.
export class World {
  constructor(view,settings,info,notify) {
    this.view=view;this.settings=settings;this.info=info;this.notify=notify;
    this.size=info.chunk_size_m;this.tiles=new Map();this.space=new Spatial();
    this.cache=new Map(info.chunks.map(c=>[c.key,c]));
    this.corrections=new Corrections(info.origin);
    this.revision=0;this.live=0;this.serial=0;this.running=0;
    this.x=0;this.y=0;this.alt=0;this.vx=0;this.vy=0;this._velTime=-1;this._velX=0;this._velY=0;
    this.lastUpdate=-100;this.lastHQ=0;
    this.pendingHQ=false;this.center='';this.recheck=true;
    this.workers=[];
    const mobileBudget=!!settings.touch;
    const count=mobileBudget?1:Math.max(1,Math.min(3,Math.floor((navigator.hardwareConcurrency||4)/3)));
    for(let i=0;i<count;i++)this.makeWorker();
    window.addEventListener('pagehide',event=>{
      if(event.persisted)return;
      this.closing=true;
      for(const t of this.tiles.values())t.controller?.abort();
      for(const slot of this.workers)slot.worker.terminate();
    });
    this.ray=new THREE.Raycaster();
  }
  switchCity(info){
    for(const tile of this.tiles.values())this.drop(tile);
    this.rideRoute=null;this.info=info;this.space=new Spatial();this.center='';
    this.vx=0;this.vy=0;this._velTime=-1;this._velX=0;this._velY=0;
    this.cache=new Map(info.chunks.map(c=>[c.key,c]));
    this.corrections=new Corrections(info.origin);
    this.recheck=true;this.revision++;
  }
  makeWorker(restarts=0) {
    const worker=new Worker(new URL('./builder.js',import.meta.url),{type:'module'});
    const slot={worker,t:null,job:0};
    this.workers.push(slot);
    worker.onerror=ev=>{
      worker.terminate();
      this.workers.splice(this.workers.indexOf(slot),1);
      if(this.closing)return;
      if(slot.t)slot.t.active=false;
      if(restarts<2)this.makeWorker(restarts+1);
      if(!this.workers.length){
        this.lastError=ev.message||'Не удалось запустить сборку карты';
        for(const t of this.tiles.values())if(!t.ready){t.failed=true;t.settle(false);}
      }else this.pump();
    };
    worker.onmessage=({data})=>{restarts=0;this.finish(slot,data);};
  }
  id(x,y){return key(cell(x,this.size),cell(y,this.size));}
  at(x,y){return this.tiles.get(this.id(x,y));}
  ready(x,y){return !!this.at(x,y)?.ready;}
  has(x,y){return this.cache.has(this.id(x,y));}
  height(x,y,fallback=0){
    const t=this.at(x,y);
    if(t?.sample)return t.sample(x,y);
    const center=this.tiles.get(this.center);
    return center?.sample?center.sample(x,y):fallback;
  }
  floor(x,y,feet=-Infinity){return this.space.floor(x,y,feet,this.height(x,y));}
  locate(x,y,mode,yaw=0) {
    const result=this.space.locate(this.tiles.values(),x,y,mode,yaw);
    if(!this.ready(result.x,result.y))return {x,y,yaw};
    return result;
  }
  pick(nx,ny){
    this.ray.setFromCamera({x:nx,y:ny},this.view.camera);
    this.ray.far=850;
    const shells=[];
    for(const t of this.tiles.values())if(t.ready)shells.push(...t.shell,t.ground);
    for(const hit of this.ray.intersectObjects(shells,false)){
      const p=hit.point;
      if(hit.object.userData.ground)return {x_m:p.x,y_m:-p.z,kind:'Точка на карте',name:'Выбранное место'};
      const b=this.space.buildingAt(p.x,-p.z,p.y);
      if(b)return b;
    }
    return null;
  }
  nearby(x,y) {
    let road,house,place,rd=155,bd=80,pd=450;
    const t=this.at(x,y);
    for(const slot of this.tiles.values()){
      if(!slot.ready||slot.dist>pd+35)continue;
      for(const v of slot.data.environment.places||[]){
        if(!['village','hamlet','allotments','isolated_dwelling','neighbourhood'].includes(v.kind))continue;
        const d=Math.hypot(v.x-x,v.y-y);
        if(d<pd){pd=d;place=v.name;}
      }
      if(slot.dist>180)continue;
      for(const r of slot.data.environment.roads_centerlines) {
        if(!r.name)continue;
        const pts=r.coords_m;
        for(let i=1;i<pts.length;i++){
          const d=closest(x,y,pts[i-1],pts[i]).d;
          if(d<rd){rd=d;road=r.name;}
        }
      }
      for(const b of slot.data.buildings){
        if(!b.address&&!b.name)continue;
        const d=Math.hypot(x-b.centroid_m[0],y-b.centroid_m[1]);
        if(d<bd){bd=d;house=b.address||b.name;}
      }
    }
    const context=t?.data?.environment.context;
    // Keep a settlement name visible on unnamed streets and paths.
    if(context==='rural'&&house?.includes(',')&&/^(деревня|село|п[г.]?т?|пос[её]лок|снт|днп|д\.)\s/i.test(house)){
      const parcel=house.split(',')[0].replace(/^деревня\s+|^село\s+/i,'');
      if(!place||pd>265)place=parcel;
    }
    return {road,house,context,place};
  }
  ensure(cx,cy){
    const id=key(cx,cy);
    if(this.tiles.has(id))return this.tiles.get(id);
    const t={id,cx,cy,ready:false,group:new THREE.Group(),shell:[],details:[],garden:[],retry:0,version:0,
             detailVersion:-1,facadeVersion:-1,active:false,tried:0,dist:Infinity,priority:Infinity,stalled:false,errorMsg:''};
    t.wait=new Promise(resolve=>{t.settle=resolve;});
    this.tiles.set(id,t);
    return t;
  }
  clearPatch(t){
    if(!t.patchMap)return;
    const u=t.ground.material.uniforms;
    u.focusMap.value=null;u.focusArea.value.z=0;
    disposeMap(t.patchMap);release(t.garden);t.patchMap=null;t.patchKey=null;
  }
  clearDetails(t) {
    release(t.details);
    disposeMap(t.labels);t.detailMat?.dispose();t.labels=null;t.detailMat=null;t.detailVersion=-1;
  }
  drop(t) {
    this.tiles.delete(t.id);
    t.controller?.abort();t.settle(false);
    if(t.ready)this.live--;
    t.group.removeFromParent();t.unlink?.();t.forest?.dispose();
    this.clearPatch(t);
    if(t.ground){
      t.lightField?.dispose();disposeMap(t.map);t.ground.geometry.dispose();t.ground.material.dispose();
    }
    this.clearDetails(t);release(t.shell);
    t.ready=false;t.data=null;t.forest=null;t.unlink=null;t.sample=null;
    this.revision++;this.view.invalidate();
  }
  plan(x,y,alt=0) {
    this.x=x;this.y=y;this.alt=alt;
    const s=this.size,u=cell(x,s),v=cell(y,s),center=key(u,v);
    this.center=center;
    const q=this.settings.quality;
    const boost=this.trailerRange||1;
    const range=([402,645,855][q]+Math.min(220,Math.max(0,alt-.18)*.59))*boost;
    const reach=[125,205,269][q]*boost;
    const nearSize=this.settings.touch?[768,1024,1536][q]:[1152,2048,3072][q],farSize=[512,768,1024][q];
    const options=[];
    const speed=Math.hypot(this.vx,this.vy);
    const lookahead=speed>=7&&!this.destination?Math.min(650,speed*16):0;
    const span=Math.ceil(Math.max(range,lookahead)/s+.5);
    const leadS=speed>1.2?3.5:0;
    const lx=x+clamp(this.vx*leadS,-450,450),ly=y+clamp(this.vy*leadS,-450,450);
    for(let ox=-span;ox<=span;ox++)for(let oy=-span;oy<=span;oy++){
      const a=u+ox,b=v+oy,id=key(a,b),origin=id===center;
      const dx=Math.abs(a*s-x),dy=Math.abs(b*s-y);
      const dist=Math.hypot(Math.max(0,dx-s*.5),Math.max(0,dy-s*.5));
      const cached=this.cache.has(id)||this.tiles.get(id)?.stage==='route';
      const eta=!origin&&dist<=lookahead&&lookahead>0?
        entryTime(a*s-x,b*s-y,this.vx,this.vy,s*.5):Infinity;
      const ahead=Number.isFinite(eta);
      if(!origin){
        if(!cached&&this.info.cache_only&&!this.rideRoute||Math.abs(a)>500||Math.abs(b)>500)continue;
        if(!ahead&&(!cached&&dist>(this.rideRoute?300:260)||dist>range+(this.tiles.has(id)?33:0)))continue;
      }
      const aheadBonus=leadS>0?(Math.hypot(a*s-x,b*s-y)-Math.hypot(a*s-lx,b*s-ly))*.18:0;
      // Hysteresis prevents fetching the same edge tiles repeatedly when the
      // player moves around the threshold of the memory budget.
      const priority=origin?-1000:id===this.approachTile?-950:id===this.trackTile?-940:ahead?-900+eta:dist+.044*Math.hypot(dx,dy)-aheadBonus-(this.tiles.has(id)?27:0);
      options.push({a,b,id,origin,dist,priority,cached,ahead});
    }
    options.sort((a,b)=>a.priority-b.priority);
    const wanted=new Set();
    let n=0;
    const cap=this.trailerRange?Math.round([9,14,21][q]*1.8):[9,14,21][q];
    for(const o of options.slice(0,cap)) {
      if(!o.cached&&!o.origin&&++n>3)continue;
      const t=this.ensure(o.a,o.b);
      if(!t.ready){
        if(t.failed&&this.rideRoute&&t.failedRoute!==this.rideRoute){
          t.failed=false;t.errors=t.tried=t.retry=0;
          t.wait=new Promise(resolve=>{t.settle=resolve;});
        }
        t.routeId=this.rideRoute;
      }
      wanted.add(t);
      t.ahead=o.ahead;
      t.priority=o.priority;
      t.dist=o.dist;
      const dist=Math.hypot(o.dist,alt*.58);
      t.wantDetails=dist<reach+(t.detailMat?38:0);
      t.size=(dist<reach+10||(t.res===nearSize&&dist<reach+65))?nearSize:farSize;
      if(!t.wantDetails&&t.detailMat)this.clearDetails(t);
      const dx=Math.round(x/48)*48,dy=Math.round(y/48)*48;
      const half=q===2?96:81;
      if(q>0 && alt<87 && Math.abs(o.a*s-dx)<s*.5+half-5 && Math.abs(o.b*s-dy)<s*.5+half-5){
        t.patch={id:key(dx,dy)+'_'+q,x:dx,y:dy,size:q===2?2048:1440,width:half*2,
          min_x:dx-half,max_x:dx+half,min_y:dy-half,max_y:dy+half};
      }else{t.patch=null;this.clearPatch(t);}
    }
    for(const t of this.tiles.values())if(!wanted.has(t))this.drop(t);
    this.pump();
    return this.tiles.get(center);
  }
  retryTile(x,y){
    const t=this.at(x,y);
    if(t&&!t.ready&&!t.loading&&!t.failed&&t.stalled){
      t.retry=0;this.pump();return true;
    }
    return false;
  }
  focus(x,y,alt=0) {
    const tile=this.plan(x,y,alt);
    if(tile.failed||tile.stalled){
      tile.failed=tile.stalled=false;tile.errors=tile.retry=0;
      tile.wait=new Promise(resolve=>{tile.settle=resolve;});this.pump();
    }
    return tile.wait;
  }
  pump() {
    if(this.closing)return;
    const ordered=Array.from(this.tiles.values()).sort((a,b)=>a.priority-b.priority);
    const anyPending=ordered.some(u=>!u.ready&&!u.failed);
    const now=performance.now(),builds=[];
    for(const t of ordered){
      if(t.failed||t.active)continue;
      if(!t.data){
        if(!t.loading&&this.running<4&&now>=t.retry)this.fetchTile(t);
        continue;
      }
      // A neighbouring chunk may have finished downloading after this
      // surface was fitted. Defer refits until all new tiles have loaded,
      // and run at most one refit at a time so prepare() never starves new builds.
      if(!anyPending&&t.ready&&t.refitAt&&now>=t.refitAt&&!t.loading&&!t.replacement&&this.running===0){
        t.refitAt=0;this.fetchTile(t,true);
      }
      // Once driveable, decorations of the centre and predicted tiles
      // return to normal priority behind pending road shells.
      let pass,priority=t.ready&&t.priority<0?t.dist:t.priority;
      if(!t.ready)pass='shell';
      else if(t.replacement){pass='shell';priority+=45;}
      else if(t.version!==t.facadeVersion){pass='facades';priority+=100;}
      else if(t.wantDetails&&t.detailVersion!==t.version&&!t.errorDetail){
        pass='detail'; priority+=78;
        if(t.id===this.center)priority=-88;
      }
      else if(t.patch&&t.patch.id!==t.patchKey&&!t.patchError){pass='garden';priority+=135;}
      else if(t.res!==t.size){pass='surface';priority+=190;}
      else continue;
      builds.push({t,pass,priority});
    }
    builds.sort((a,b)=>a.priority-b.priority);
    for(const slot of this.workers){
      if(!builds.length)break;
      if(slot.t)continue;
      const {t,pass}=builds.shift();
      slot.t=t;slot.pass=pass;slot.job=++this.serial;slot.version=t.version;slot.patch=t.patch;
      t.active=true;
      slot.replacement=pass==='shell'?t.replacement:null;
      const data=slot.replacement||t.data;
      // Only the main thread builds the clipped terrain mesh.
      const {shore,...terrain}=data.terrain;
      if(shore)terrain.shore={origin:shore.origin,banks:shore.banks};
      const size=pass==='shell'&&!t.ready&&(t.ahead||(t.id===this.center&&this.live===0))?Math.min(t.size,512):t.size;
      slot.worker.postMessage({job:slot.job,pass,tile:{...data,terrain},size,patch:t.patch});
    }
  }
  params(){
    // The chunk server drops distant requests relative to this position.
    const {x,y}=this.destination||this;
    return 'px='+Math.round(x)+'&py='+Math.round(y)+'&vx='+Math.round(this.vx)+'&vy='+Math.round(this.vy);
  }
  reconcile(t){
    if(this.info.cache_only)return;
    const check=(a,b)=>{
      const offsets=(a.replacement||a.data)?.terrain.neighbours;
      if(offsets&&!offsets.some(([x,y])=>a.cx+x===b.cx&&a.cy+y===b.cy))
        a.refitAt=performance.now()+1500;
    };
    for(const n of this.tiles.values()){
      if(n===t||!n.data||Math.max(Math.abs(n.cx-t.cx),Math.abs(n.cy-t.cy))!==1)continue;
      check(t,n);check(n,t);
    }
  }
  async fetchTile(t,refit=false) {
    t.loading=true;this.running++;t.controller=new AbortController();
    const target=this.destination;
    const priority=target?+(t.id!==this.id(target.x,target.y)):t.id===this.center||t.ahead&&!refit?0:t.dist<105?1:2;
    const requested=t.routeId;
    const route=t.routeId&&!refit?'&route='+t.routeId:'';
    const timeout=setTimeout(()=>t.controller.abort(),30000);
    try{
      const response=await fetch((this.info.prefix||'')+'/api/chunk/'+t.cx+'/'+t.cy+'?priority='+priority+route+'&'+this.params(),{signal:t.controller.signal});
      if(refit&&response.status!==200)throw Error('HTTP '+response.status);
      if(response.status===202) {
        t.errors=0;t.stalled=false;t.errorMsg='';
        const delay=priority===0?Math.min(220,140+t.tried++*40):Math.min(1000,250+t.tried++*140);
        t.retry=performance.now()+delay;
        if(priority===0)setTimeout(()=>{if(!this.closing&&this.tiles.get(t.id)===t)this.pump();},delay+10);
        return;
      }
      if(response.status===204){t.failedRoute=requested;t.failed=true;t.settle(false);return;}
      if(!response.ok){
        let detail='HTTP '+response.status;
        try{const body=await response.json();if(body?.error)detail=String(body.error);}catch{}
        this.lastError=detail;
        throw Error(detail);
      }
      const data=await response.json();
      if(this.tiles.get(t.id)!==t)return;
      if(!data.terrain?.heights_m?.length||!data.buildings||!data.environment)throw Error('Нет данных рельефа или зданий');
      if(data.environment.context!=='rural'&&Array.isArray(data.environment.trees)){
        data.environment.trees=thinUrbanTrees(data.environment.trees,data.environment.green_areas);
      }
      this.lastError='';t.errors=0;t.stalled=false;t.errorMsg='';
      const stage=response.headers.get('X-Chunk-Stage')||data.chunk?.stage||'fast';
      if(refit){
        // Keep current HQ observations and local edits during a surface refit.
        const prev=new Map(t.data.buildings.map(b=>[b.id,b]));
        for(const b of data.buildings){
          const old=prev.get(b.id);
          if(old&&stage==='fast'){
            b.appearance=this.corrections.original(old).appearance;
            this.corrections.apply(b);
          }else this.corrections.initialise(b);
        }
        t.replacement=data;
      }else{
        for(const b of data.buildings)this.corrections.initialise(b);
        t.data=data;t.sample=terrainSampler(data.terrain,data.bounds_m);
        this.reconcile(t);
      }
      t.stage=stage;
      if(t.stage!=='route')this.cache.set(t.id,{cx:t.cx,cy:t.cy,key:t.id,stage:t.stage});
    }catch(error){
      if(this.closing||this.tiles.get(t.id)!==t)return;
      console.warn('Не загрузился участок',t.id,error.message);
      if(refit){if((t.refitErrors=(t.refitErrors||0)+1)<3)t.refitAt=performance.now()+2200;return;}
      t.errors=(t.errors||0)+1;
      t.errorMsg=error.message||'Ошибка сети';
      if(t.errors>=(t.id===this.center?4:2)){t.stalled=true;t.settle(false);}
      t.retry=performance.now()+Math.min(10000,450*2**(t.errors-1));
    }finally{
      clearTimeout(timeout);this.running--;t.loading=false;this.pump();
    }
  }
  finish(slot,result){
    if(slot.job!==result.job)return;
    const {t,version}=slot;slot.t=null;t.active=false;
    const {pass,bitmap,labels,meshes}=result;
    try{
      if(this.tiles.get(t.id)!==t||pass==='detail'&&!t.wantDetails){
        closeImage(bitmap);closeImage(labels);return;
      }
      const replacement=slot.replacement;slot.replacement=null;
      if(replacement)t.replacement=null;
      if(result.error)throw Error(result.error);
      if(replacement){
        if(t.version!==version){
          closeImage(bitmap);t.refitAt=performance.now()+250;return;
        }
        this.clearPatch(t);this.clearDetails(t);
        t.unlink();t.forest.group.removeFromParent();t.forest.dispose();
        t.ground.removeFromParent();t.ground.geometry.dispose();t.ground.material.dispose();
        t.lightField?.dispose();t.ground=null;
        t.data=replacement;t.sample=terrainSampler(t.data.terrain,t.data.bounds_m);
        t.graph=null;t.refitErrors=0;this.live--;
        this.reconcile(t);
      }
      if(pass==='garden'){
        if(!t.patch||slot.patch.id!==t.patch.id){closeImage(bitmap);return;}
        this.clearPatch(t);
        const u=t.ground.material.uniforms,p=slot.patch;
        t.patchKey=p.id;t.patchMap=texture(bitmap);
        u.focusMap.value=t.patchMap;u.focusArea.value.set(p.x,p.y,1/p.width);
        for(const m of meshes){
          const mesh=new THREE.Mesh(geometry(m),this.view.mat);
          t.group.add(mesh);t.garden.push(mesh);
        }
      } else if(bitmap){
        disposeMap(t.map);t.map=texture(bitmap);t.res=bitmap.width;
        if(!t.ground){
          t.ground=new THREE.Mesh(terrain(t.data),this.view.makeMaterial(t.map));
          t.lightField=lightField(t.data);
          t.ground.material.uniforms.lightField.value=t.lightField;
          t.ground.userData.ground=true;t.group.add(t.ground);
        }else t.ground.material.uniforms.groundMap.value=t.map;
      }
      if(pass==='shell'||pass==='facades') {
        release(t.shell);
        for(const m of meshes){
          const mesh=new THREE.Mesh(geometry(m),this.view.mat);
          mesh.layers.enable(2);t.group.add(mesh);t.shell.push(mesh);
        }
        t.facadeVersion=version;
      }
      if(pass==='shell'){
        t.unlink=this.space.addTile(t);
        t.forest=this.view.forest.create(t.data.environment.trees,t.sample,{
          canPlace:(x,y)=>this.space.clearForTree(x,y,1.15),
          greenAreas:t.data.environment.green_areas,
          urban:t.data.environment.context!=='rural',
        });
        t.group.add(t.forest.group);
        this.view.scene.add(t.group);
        t.ready=true;this.live++;this.revision++;
        t.settle(true);
      }
      if(pass==='detail'){
        this.clearDetails(t);
        t.labels=labels?texture(labels):null;
        t.detailMat=this.view.makeMaterial(null,t.labels);
        for(const m of meshes) {
          const mesh=new THREE.Mesh(geometry(m),t.detailMat);
          mesh.layers.enable(2);t.group.add(mesh);t.details.push(mesh);
        }
        t.detailVersion=version;
      }
      if(pass!=='surface'&&pass!=='garden'&&t.dist<192)this.view.invalidate();
      this.recheck=true;
    }catch(err){
      console.error('Не удалось построить участок',t.id,err);
      if(t.ready){
        if(pass==='garden')t.patchError=true;
        else {t.errorDetail=true;t.res=t.size;t.facadeVersion=t.version;}
      }else{t.failed=true;t.settle(false);}
      if(t.id===this.center)this.notify('Не удалось построить часть объектов');
    }finally{this.pump();}
  }
  correct(b,patch){
    const t=[...this.tiles.values()].find(s=>s.ready&&s.data.buildings.includes(b));
    if(!t)throw Error('Это здание уже выгружено');
    this.corrections.save(b,patch);
    t.unlink();t.unlink=this.space.addTile(t);
    t.version++;t.errorDetail=false;
    this.revision++;
    this.recheck=true;this.pump();this.view.invalidate();
  }
  async updates() {
    if(!this.info.hq_enabled||this.pendingHQ)return;
    const near=Array.from(this.tiles.values()).filter(t=>t.ready&&t.dist<150&&t.stage==='fast');
    if(!near.length)return;
    this.pendingHQ=true;
    try{
      const r=await fetch((this.info.prefix||'')+'/api/chunks/updates?keys='+near.map(t=>t.id).join(',')+'&'+this.params());
      if(!r.ok)return;
      const payload=await r.json();
      for(const t of near){
        const update=payload.chunks[t.id];
        if(!update||this.tiles.get(t.id)!==t)continue;
        if(update.done)t.stage='hq';
        if(!update.done&&update.done_count===t.lastDone)continue;
        t.lastDone=update.done_count;
        let changed=false;
        if(update.done&&!Object.keys(update.buildings).length){
          const refreshed=await fetch((this.info.prefix||'')+'/api/chunk/'+t.cx+'/'+t.cy);
          if(refreshed.status!==200)continue;
          const body=await refreshed.json();
          if(this.tiles.get(t.id)!==t)continue;
          for(const b of body.buildings)update.buildings[b.id]=b.appearance;
        }
        for(const b of t.data.buildings) {
          const a=update.buildings[b.id];
          if(a&&this.corrections.update(b,a))changed=true;
        }
        if(changed)t.version++;
      }
      this.pump();
    }catch(err){console.warn('Фасады будут обновлены позже',err);}
    finally{this.pendingHQ=false;}
  }
  update(x,y,alt,time) {
    if(time-this.lastUpdate<.19&&!this.recheck)return;
    if(this._velTime>=0){
      const dt=time-this._velTime;
      const move=Math.hypot(x-this._velX,y-this._velY);
      if(move>250){this.vx=0;this.vy=0;}
      else if(dt>.05&&dt<2){
        const nvx=clamp((x-this._velX)/dt,-120,120),nvy=clamp((y-this._velY)/dt,-120,120);
        this.vx=this.vx*.55+nvx*.45;this.vy=this.vy*.55+nvy*.45;
      }
      this._velX=x;this._velY=y;this._velTime=time;
    }else{this._velX=x;this._velY=y;this._velTime=time;}
    const q=this.settings.quality;
    if(this.id(x,y)!==this.center||Math.hypot(x-this.x,y-this.y)>7||Math.abs(alt-this.alt)>9||q!==this.lastQ){
      this.plan(x,y,alt);this.lastQ=q;
    }else this.pump();
    this.lastUpdate=time;this.recheck=false;
    const lights=[],openings=[];
    for(const t of this.tiles.values()){
      if(!t.ready)continue;
      if(t.dist<85)for(const p of t.data.environment.portals||[]){
        if(p.mode!=='underpass')continue;
        const d=Math.hypot(p.x-x,p.y-y);
        if(d<80)openings.push({p,d});
      }
      const shadow=t.dist<(this.trailerRange?350:190);
      for(const m of t.garden)m.visible=this.settings.trees;
      for(const shell of t.shell)shell.layers[shadow?'enable':'disable'](2);
      t.ground.layers[shadow?'enable':'disable'](2);
      for(const m of t.details){
        const {center:c,radius:r}=m.geometry.boundingSphere;
        const vis=Math.hypot(x-c.x,y+c.z,alt*.5)<r+[95,161,217][q]*(this.trailerRange||1);
        if(m.visible!==vis){m.visible=vis;this.view.invalidate();}
      }
      if(t.forest.update(x,y,q,this.settings.trees,alt))this.view.invalidate();
      if(t.dist<100&&this.view.uniforms.night.value>.025){
        for(const a of t.data.environment.streetlamps) {
          const d=Math.hypot(a.x_m-x,a.y_m-y);
          if(d>87)continue;
          const h=a.tall?9.2:t.data.environment.context==='rural'?6.7:5.7,yaw=a.yaw_rad||0;
          const len=a.tall?2.76:1.39;
          lights.push({d,x:a.x_m+Math.cos(yaw)*len,y:a.y_m+Math.sin(yaw)*len,h:t.sample(a.x_m,a.y_m)+h});
        }
      }
    }
    openings.sort((a,b)=>a.d-b.d);
    const slots=this.view.uniforms.stairOpenings.value;
    const count=Math.min(openings.length,slots.length);
    this.view.uniforms.stairCount.value=count;
    for(let i=0;i<count;i++){
      const {p}=openings[i],c=Math.cos(p.yaw_rad),s=Math.sin(p.yaw_rad);
      slots[i].set(p.x-3.1*s,p.y+3.1*c,c,s);
    }
    lights.sort((a,b)=>a.d-b.d);
    this.view.uniforms.lamps.value.forEach((v,i)=>{
      const lamp=lights[i];
      if(lamp)v.set(lamp.x,lamp.h,-lamp.y,clamp((87-lamp.d)/25,0,1));else v.w=0;
    });
    if(time-this.lastHQ>5){this.lastHQ=time;this.updates();}
  }
}

