import * as THREE from '../vendor/three.js';
import {Batch, K, random, shade} from './geometry.js';

// Each species has three silhouettes. The closest canopy is made from exposed
// voxel faces only; shared inner faces never reach the GPU.
function branch(g,a,b,width,bark,kind){
  g.beam(a,b,width,width,bark,kind);
}
function canopy(g,species,level,seed) {
  const rand=random(seed);
  const conifer=species===2,birch=species===1,young=species===3,pine=species===4,ancient=species===5;
  const trunk=birch?0xd4cfc1:pine?0x8a5234:conifer?0x644935:ancient?0x574436:0x695343;
  const barkKind=birch?K.birch:K.bark;
  const leaf=pine?0x365b42:conifer?0x39634f:birch?0x7f963c:young?0x719044:ancient?0x4f6d31:0x607a36;
  const trunkW=ancient?.62:pine?.44:conifer?.36:birch?.22:young?.17:.45;
  const trunkTop=pine?10.6:conifer?8.7:ancient?5.5:young?4.8:5.7;
  if(level>0) {
    if(ancient){
      branch(g,[0,0,-.8],[.04,.02,1.6],.78,trunk,barkKind);
      branch(g,[.04,.02,1.2],[.09,.05,trunkTop],trunkW,trunk,barkKind);
    }else{
      branch(g,[0,0,-.8],[.08,.04,trunkTop],trunkW,trunk,barkKind);
    }
    if(level>1){
      if(pine){
        for(let i=0;i<5;i++){
          const t=i*2.399+seed,h=7.8+i*.46;
          branch(g,[.06,0,h-.25],[Math.cos(t)*1.85,Math.sin(t)*1.75,h+1.3],.15,trunk,barkKind);
        }
      }else{
        const bCount=ancient?7:young?4:6;
        for(let i=0;i<bCount;i++) {
          const t=i*2.39+seed,h=(young?2.4:3.1)+i*(ancient?.53:.51);
          const span=ancient?2.05:young?1.05:1.46;
          branch(g,[.06,0,h-.43],[Math.cos(t)*span,Math.sin(t)*(span*.95),h+(young?1.2:1.69)],ancient?.19:young?.095:.139,trunk,barkKind);
        }
      }
    }
  }
  if(level===0) {
    // Crossed trunk, pentagonal crown and two caps. Distant trees cost 14 triangles.
    const tw=trunkW*.56,th=pine?9.1:ancient?5.2:4.9;
    for(const dir of [[tw,0],[0,tw]]){
      const [x,y]=dir;
      g.quad([-x,-y,-.37],[x,y,-.37],[x,y,th],[-x,-y,th],trunk,barkKind);
    }
    const n=5;
    const crownBase=pine?7.1:young?2.6:3.04;
    const crownMid=pine?8.9:ancient?6.2:6.17;
    const crownTop=pine?11.8:ancient?11.2:young?8.8:10.38;
    const rad=pine?2.55:ancient?3.35:birch?2.45:young?2.15:2.89;
    const ring=(i,r,z)=>[Math.cos(i*Math.PI*2/n)*r,Math.sin(i*Math.PI*2/n)*r,z];
    for(let i=0;i<n;i++){
      const m=ring(i,rad,crownMid),p=ring(i+1,rad,crownMid);
      g.tri([0,0,crownBase],p,m,shade(leaf,.88+rand()*.09),K.leaves);
      g.tri(m,p,[.14,0,crownTop],shade(leaf,1.02+rand()*.15),K.leaves);
    }
    return;
  }
  if(level===1){
    if(pine){
      for(let i=0;i<3;i++){
        const w=4.3-i*.92,z=8.4+i*1.32;
        g.box(rand()*.4-.2,rand()*.4-.2,z,w,w*.9,1.72,.16*i,shade(leaf,.84+i*.14),K.leaves);
      }
      return;
    }
    const layers=conifer?4:ancient?4:3;
    for(let i=0;i<layers;i++){
      const w=conifer?3.82-i*.84:(ancient?(i===1?5.1:i===0?4.2:i===2?3.8:2.9):(i===1?4.25:i===0?3.43:2.8))*(birch?.84:young?.82:1);
      const z=conifer?3.4+i*1.79:(young?3.9:4.89)+i*(ancient?1.62:1.89);
      g.box(rand()*.54-.27,rand()*.5-.25,z,w,w*.88,conifer?2.45:ancient?2.48:2.38,.13*i,shade(leaf,.79+i*.15),K.leaves);
    }
    if(!conifer)for(let i=0;i<(young?1:ancient?3:2);i++){
      const a=i*2.07;
      g.box(Math.cos(a)*(ancient?2.35:1.82),Math.sin(a)*(ancient?2.35:1.82),(ancient?6.2:6.41)+rand()*1.23,
        ancient?2.15:1.87,ancient?2.05:1.75,2,.0,shade(leaf,.94+rand()*.18),K.leaves);
    }
    return;
  }

  const step=.61,cells=new Map(),key=(x,y,z)=>x+32*y+1024*z;
  const add=(x,y,z)=>cells.set(key(x,y,z),[x,y,z]);
  const clusters=[];
  if(!conifer&&!pine)for(let j=0;j<(young?7:ancient?13:10);j++){
    const a=2.399*j;
    const r=(1.34+rand()*.72)*(birch?.9:young?.72:ancient?1.32:1);
    const height=birch?3.85+j*.486:young?3.8+j*.48:ancient?4.25+j*.44:4.15+j*.435;
    const radius=(birch?.88:young?.9:ancient?1.22:1.04)+rand()*.641;
    clusters.push([Math.cos(a)*r, Math.sin(a)*r, height+rand()*.82,radius]);
  }
  const zMin=pine?12:3;
  const zMax=pine?22:ancient?19:young?15:17;
  const xyLim=ancient?6:5;
  for(let z=zMin;z<zMax;z++)for(let y=-xyLim;y<=xyLim;y++)for(let x=-xyLim;x<=xyLim;x++){
    const u=x*step,v=y*step,h=z*step;
    const r=Math.hypot(u,v);
    let include;
    if(conifer){
      const taper=(1.-h*.091)*2.87;
      include=r<taper*(1.-((z+2)%3)*.14)+rand()*.42;
    }else if(pine){
      const top=(h-9.75)/2.15;
      include=(r/2.55)**2+top*top+rand()*.28<1.06;
    }else{
      const spread=birch?1.51:young?1.45:ancient?2.45:1.84;
      const centerZ=young?5.8:ancient?7.2:6.78;
      const radZ=birch?3.34:young?2.65:ancient?3.35:3.01;
      include=(r/spread)**2+((h-centerZ)/radZ)**2+rand()*.29<1.09 ||
       clusters.some(([a,b,c,cr])=>((u-a)**2+(v-b)**2+(.76*(h-c))**2)<cr*cr*(.84+rand()*.37));
    }
    if(include)add(x,y,z);
  }
  // Greedy meshing of coplanar faces. Recesses keep their occlusion, while
  // broad sunlit areas can share a quad. Fine leaf noise stays in the shader.
  for(let axis=0;axis<3;axis++)for(const sign of [-1,1]){
    const u=(axis+1)%3,v=(axis+2)%3;
    const normal=[0,0,0];normal[axis]=sign;
    const slices=new Map();
    for(const p of cells.values()){
      const [x,y,z]=p;
      if(cells.has(key(x+normal[0],y+normal[1],z+normal[2])))continue;
      if(!slices.has(p[axis]))slices.set(p[axis],new Map());
      const k=(p[v]+8)*32+p[u]+8;
      const occluded=axis!==2&&cells.has(key(x,y,z+1));
      slices.get(p[axis]).set(k,occluded?1:2);
    }
    for(const [plane,row] of slices){
      for(const [id,level] of row) {
        const a=id%32-8,b=Math.floor(id/32)-8;
        let width=1,height=1;
        while(row.get(id+width)===level)width++;
        outer:while(height<5){
          for(let i=0;i<width;i++)if(row.get(id+i+height*32)!==level)break outer;
          height++;
        }
        for(let i=0;i<width;i++)for(let j=0;j<height;j++)row.delete(id+i+j*32);
        function point(du,dv){
          const p=[0,0,0];p[axis]=(plane+sign*.5)*step;
          p[u]=(a-.5+du)*step;p[v]=(b-.5+dv)*step;
          return p;
        }
        const lo=point(0,0),hi=point(width,height),left=point(0,height),right=point(width,0);
        const mid=(lo[2]+hi[2])*.5;
        const col=shade(leaf,.68+.56*mid/(pine?13:10)+rand()*.108);
        const occ=level===1?.775:.998;
        g.quad(lo,sign>0?right:left,hi,sign>0?left:right,col,K.leaves,undefined,occ*.915,occ,normal);
      }
    }
  }
}

function makeParkChecker(greenAreas){
  const lushPolys=[];
  if(Array.isArray(greenAreas)){
    const polyArea=ring=>{
      let s=0;
      for(let i=0,j=ring.length-1;i<ring.length;j=i++){
        s+=(ring[j][0]+ring[i][0])*(ring[j][1]-ring[i][1]);
      }
      return Math.abs(s)*.5;
    };
    for(const ga of greenAreas){
      const kind=ga?.kind;
      const ring=ga?.polygon_m||ga?.exterior_m;
      if(!ring||ring.length<3)continue;
      const isParkKind=kind==='forest'||kind==='wood'||kind==='park'||kind==='garden'||kind==='recreation_ground';
      if(!isParkKind&&!(kind==='park_lawn'&&polyArea(ring)>=2500))continue;
      let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
      for(const p of ring){
        if(p[0]<minX)minX=p[0];
        if(p[0]>maxX)maxX=p[0];
        if(p[1]<minY)minY=p[1];
        if(p[1]>maxY)maxY=p[1];
      }
      lushPolys.push({ring,minX,minY,maxX,maxY});
    }
  }
  return (x,y)=>{
    for(const poly of lushPolys){
      if(x<poly.minX||x>poly.maxX||y<poly.minY||y>poly.maxY)continue;
      const ring=poly.ring;
      let inside=false;
      for(let i=0,j=ring.length-1;i<ring.length;j=i++){
        const xi=ring[i][0],yi=ring[i][1],xj=ring[j][0],yj=ring[j][1];
        if(((yi>y)!==(yj>y))&&(x<(xj-xi)*(y-yi)/(yj-yi)+xi))inside=!inside;
      }
      if(inside)return true;
    }
    return false;
  };
}

export function thinUrbanTrees(trees,greenAreas){
  if(!Array.isArray(trees)||!trees.length)return trees||[];
  const inParkOrForest=makeParkChecker(greenAreas);
  const keepGrid=new Map();
  const kStep=8.5,k2=kStep*kStep;
  const kkey=(gx,gy)=>gx+'_'+gy;
  const baseTrees=[];
  for(const t of trees){
    if(t.forest||t.park||inParkOrForest(t.x_m,t.y_m)||t.source==='osm'){
      baseTrees.push(t);
      continue;
    }
    if(t.source==='sat_infill'||t.source==='sat_canopy')continue;
    const gx=Math.floor(t.x_m/kStep),gy=Math.floor(t.y_m/kStep);
    let close=false;
    for(let ix=gx-1;ix<=gx+1&&!close;ix++)for(let iy=gy-1;iy<=gy+1&&!close;iy++){
      const list=keepGrid.get(kkey(ix,iy));
      if(!list)continue;
      for(const [ox,oy] of list)if((ox-t.x_m)**2+(oy-t.y_m)**2<k2){close=true;break;}
    }
    if(close)continue;
    const k=kkey(gx,gy);
    if(!keepGrid.has(k))keepGrid.set(k,[]);
    keepGrid.get(k).push([t.x_m,t.y_m]);
    baseTrees.push(t);
  }
  return baseTrees;
}

export function forestFactory(geometry,material){
  const library=new Map(),temp=new THREE.Object3D(),tint=new THREE.Color();
  function lodModel(index,level) {
    const key=index*10+level;
    if(library.has(key))return library.get(key);
    const g=new Batch(512);
    canopy(g,index,level,2311+index);
    const model=geometry(g.result());
    library.set(key,model);
    return model;
  }
  // 50 m cells keep close crowns out of the distance batches. Only active cells
  // allocate instancing buffers; changing LOD frees the old buffers immediately.
  function create(trees,sample,opts={}) {
    const urban=!!opts.urban;
    const inParkOrForest=urban?makeParkChecker(opts.greenAreas):()=>false;
    const baseTrees=urban?thinUrbanTrees(trees,opts.greenAreas):trees;
    const bins=new Map();
    const grid=new Map();
    const gkey=(x,y)=>Math.floor(x/16)+'_'+Math.floor(y/16);
    const dGrid=new Map();
    const dkey=(x,y)=>Math.floor(x/4)+'_'+Math.floor(y/4);
    for(const t of baseTrees){
      const k=gkey(t.x_m,t.y_m);
      if(!grid.has(k))grid.set(k,[]);
      grid.get(k).push(t);
      const dk=dkey(t.x_m,t.y_m);
      if(!dGrid.has(dk))dGrid.set(dk,[]);
      dGrid.get(dk).push([t.x_m,t.y_m]);
    }
    const localDensity=(x,y)=>{
      const gx=Math.floor(x/16),gy=Math.floor(y/16);
      let count=0;
      for(let ix=gx-1;ix<=gx+1;ix++)for(let iy=gy-1;iy<=gy+1;iy++){
        const list=grid.get(ix+'_'+iy);
        if(!list)continue;
        for(const o of list)if((o.x_m-x)**2+(o.y_m-y)**2<256)count++;
      }
      return Math.max(0,count-1);
    };
    const tooClose=(x,y,minD)=>{
      const gx=Math.floor(x/4),gy=Math.floor(y/4),d2=minD*minD;
      for(let ix=gx-1;ix<=gx+1;ix++)for(let iy=gy-1;iy<=gy+1;iy++){
        const list=dGrid.get(ix+'_'+iy);
        if(!list)continue;
        for(const [ox,oy] of list)if((ox-x)**2+(oy-y)**2<d2)return true;
      }
      return false;
    };
    const allTrees=baseTrees.slice();
    const canPlace=typeof opts.canPlace==='function'?opts.canPlace:null;
    if(canPlace&&baseTrees.length>0){
      const maxInfill=Math.min(1800,Math.round(baseTrees.length*.55));
      let added=0;
      for(const t of baseTrees){
        if(added>=maxInfill)break;
        if(urban&&!t.forest&&!inParkOrForest(t.x_m,t.y_m))continue;
        const density=localDensity(t.x_m,t.y_m);
        if(density<5)continue;
        const rng=random((Math.round(t.x_m*13)*97)^Math.round(t.y_m*31));
        const attempts=density>=9?2:1;
        for(let a=0;a<attempts&&added<maxInfill;a++){
          const ang=rng()*6.283;
          const dist=3.2+rng()*3.0;
          const cx=t.x_m+Math.cos(ang)*dist,cy=t.y_m+Math.sin(ang)*dist;
          if(tooClose(cx,cy,2.9))continue;
          if(!canPlace(cx,cy))continue;
          const r=1.6+rng()*2.1;
          const h=t.height_m*(.62+rng()*.72);
          allTrees.push({x_m:cx,y_m:cy,crown_radius_m:r,height_m:Math.max(4.5,Math.min(22,h)),
            source:'client_infill',forest:true,leaf_type:t.leaf_type,trunk_scale:.75+rng()*.65});
          const dk=dkey(cx,cy);
          if(!dGrid.has(dk))dGrid.set(dk,[]);
          dGrid.get(dk).push([cx,cy]);
          added++;
        }
      }
    }
    for(const t of allTrees){
      const gx=Math.floor(t.x_m/50),gy=Math.floor(t.y_m/50),id=gx+'_'+gy;
      if(!bins.has(id))bins.set(id,{x:gx*50+25,y:gy*50+25,level:-1,trees:[],meshes:[]});
      const rng=random((Math.round(t.x_m*11)*73)^Math.round(t.y_m*23));
      const density=localDensity(t.x_m,t.y_m);
      const inForest=!!(t.forest||density>=6);
      const species=(t.species||'').toLowerCase();
      const broad=t.leaf_type==='broadleaved';
      const needle=t.leaf_type==='needleleaved'||/picea|pinus|ель|сосна/.test(species);
      const pick=rng();
      let kind;
      if(needle){
        kind=(/pinus|сосна/.test(species)||pick>.52)?4:2;
      }else if(/берёз|betula/.test(species)){
        kind=1;
      }else if(inForest&&!broad){
        kind=pick<.16?4:pick<.34?2:pick<.56?1:pick<.72?3:pick<.84?5:0;
      }else if(inForest&&broad){
        kind=pick<.28?1:pick<.48?3:pick<.66?5:0;
      }else{
        kind=!broad&&pick<.11?2:!broad&&pick<.16?4:pick<.41?1:pick<.63?3:pick<.72?5:0;
      }
      const trunkScale=t.trunk_scale??(.82+rng()*.42);
      const r=t.crown_radius_m/2.68;
      const shape=(kind===1?.9:kind===2?.8:kind===3?.88:kind===4?.92:kind===5?1.12:1)*(.92+trunkScale*.12);
      let heightFactor;
      if(t.source==='osm'){
        heightFactor=1;
      }else if(inForest){
        const age=rng();
        heightFactor=age<.20?(.48+rng()*.27):age<.70?(.86+rng()*.42):(1.30+rng()*.55);
      }else{
        heightFactor=(kind===1?1.06:kind===3?.86:kind===4?1.16:kind===5?1.12:1)*(.78+rng()*.52);
      }
      const baseH=kind===4?12:10;
      bins.get(id).trees.push({
        x:t.x_m,z:-t.y_m,h:sample(t.x_m,t.y_m),kind,
        scale:Math.max(.42,(t.height_m/baseH)*heightFactor),
        r:r*shape,
        angle:rng()*6.283,
        leanX:(rng()-.5)*.09,
        leanZ:(rng()-.5)*.09,
        shade:.82+rng()*.33,
        warm:kind!==2&&kind!==4&&rng()>.92,
        skip:rng(),
        hue:rng()
      });
    }
    const group=new THREE.Group();
    const far={meshes:[],quality:-1};
    function dispose(cell) {
      for(const m of cell.meshes){group.remove(m);m.dispose();}
      cell.meshes.length=0;
    }
    function update(x,y,quality,show,altitude){
      let dirty=false,farChanged=quality!==far.quality;far.quality=quality;
      for(const cell of bins.values()){
        const dist=Math.hypot(x-cell.x,y-cell.y,altitude*.63);
        const scale=[.7,1.,1.35][quality];
        let level=dist<64*scale?2:dist<181*scale?1:dist<610*scale+altitude*.68?0:-1;
        // Keep the previous mesh in a small overlap band so walking around
        // a transition never rebuilds an entire distant batch every frame.
        if(cell.level===2&&dist<71*scale)level=2;
        if(cell.level===1&&level<1&&dist<196*scale)level=1;
        if(cell.level===0&&level<0&&dist<635*scale+altitude*.68)level=0;
        if(!show)level=-1;
        if(cell.level===level)continue;
        if(cell.level>=1||level>=1)dirty=true;
        if(cell.level===0||level===0)farChanged=true;
        dispose(cell);cell.level=level;
        if(level<1)continue;
        const species=[[],[],[],[],[],[]];
        for(const t of cell.trees)species[t.kind].push(t);
        fill(cell,species,level);
      }
      if(farChanged){
        const distant=[];
        for(const cell of bins.values())if(cell.level===0)for(const t of cell.trees) {
          if(t.skip<(quality===0?.51:quality===1?.79:.96))distant.push(t);
        }
        dispose(far);fill(far,[distant],0);
      }
      return dirty;
    }
    function fill(cell,species,level){
        for(let i=0;i<species.length;i++) {
          const ts=species[i];
          if(!ts.length)continue;
          const m=new THREE.InstancedMesh(lodModel(i,level),material,ts.length);
          for(let index=0;index<ts.length;index++){
            const t=ts[index];
            temp.position.set(t.x,t.h,t.z);
            temp.rotation.set(t.leanX,t.angle,t.leanZ,'YXZ');
            temp.scale.set(t.r,t.scale,t.r*(.88+.23*t.skip));temp.updateMatrix();
            m.setMatrixAt(index,temp.matrix);
            tint.setRGB(t.shade*(t.warm?1.36:.91+t.hue*.17),t.shade*(t.warm?.89:1),t.shade*(t.warm?.74:1.12-.18*t.hue));
            m.setColorAt(index,tint);
          }
          m.computeBoundingSphere();if(level>=1)m.layers.enable(2);
          cell.meshes.push(m);group.add(m);
        }
    }
    return {group,update,dispose:()=>{dispose(far);for(const c of bins.values())dispose(c);bins.clear();}};
  }
  return {create};
}
