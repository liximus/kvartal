import {axes} from './roofs.js';
import {triangles,cleanRing,bankDepth,bridgeGeometry,bridgeSurfaces,triangleHeight,clamp,inside,closest,edge,laneOffset,roadSection} from './geometry.js';

// The city and its collision grid use east/north metres. Only the player and
// camera use Three's Y-up convention. A coordinate can belong to a house whose
// centroid (and owning tile) lies across the street in the next tile.
const STEP=28;
const index=v=>Math.floor(v/STEP);
const key=(x,y)=>x*65536+y;
const pocket=(x,y)=>key(index(x),index(y));
const EMPTY=[];
export function boundary(x,y,rings) {
  let nearest={d:Infinity};
  for(const pts of rings){
    for(let i=0,last=pts.length-1;i<pts.length;last=i++) {
      const result=closest(x,y,pts[last],pts[i]);
      if(result.d<nearest.d)nearest=result;
    }
  }
  return nearest;
}
export function filled(x,y,rings) {
  if(!inside(x,y,rings[0]))return false;
  for(let i=1;i<rings.length;++i)if(inside(x,y,rings[i]))return false;
  return true;
}
export const bearing=(x,y,tx,ty)=>Math.atan2(x-tx,ty-y);
const hardSurface=new Set(['asphalt','concrete','concrete:plates','paved']);
const freeRoad=r=>!r.passage && r.access!=='no' && r.access!=='private' && r.service!=='parking_aisle';
function deckHeight(item,x,y){
  const [a,b,c,d]=item.quad;
  return triangleHeight(x,y,a,b,c)??triangleHeight(x,y,a,c,d);
}
export class Spatial {
  constructor() {
    this.bins=new Map();
  }
  lookup(x,y) {return this.bins.get(pocket(x,y))||EMPTY;}
  addTile(t) {
    const data=t.data,env=data.environment,sample=t.sample;
    const blocks=new Set();
    function add(item,ring,slack=0) {
      let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
      for(const [x,y] of ring){x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1);}
      const n=slack+2.55;
      if(!Number.isFinite(x0+x1+y0+y1) || (x1-x0)*(y1-y0)>5e7)return;
      item.tile=t;
      for(let u=index(x0-n);u<=index(x1+n);u++)for(let v=index(y0-n);v<=index(y1+n);v++) {
        const id=key(u,v);
        if(!bins.has(id))bins.set(id,[]);
        bins.get(id).push(item);blocks.add(id);
      }
    }
    const bins=this.bins;
    for(const b of data.buildings){
      for(const sec of b.sections){
        const open=b.passport.arch_class==='open_structure',base=b.ground_elevation_m+sec.base_m;
        const rings=[sec.footprint_m,...(sec.holes_m||[])];
        add({kind:'house',b,rings,bottom:open?base+sec.height_m-.27:sec.base_m>.01?base:-1e4,
             top:base+sec.height_m},sec.footprint_m);
      }
    }
    const line=(coords,factory,slack=0)=>{
      for(let i=1;i<coords.length;i++){
        const a=coords[i-1],b=coords[i];
        if(a[0]===b[0]&&a[1]===b[1])continue;
        add({a,b,...factory(a,b,i)},[a,b],slack);
      }
    };
    for(const pl of env.platforms||[]){
      const ring=cleanRing(pl.polygon_m);
      const box=axes(ring);
      if(!box||box.w<7)continue;
      const h=pl.height_m??(box.d>4.8&&box.w>20?.92:.19);
      for(const tri of triangles(ring)){
        const [a,b,c]=tri.map(([x,y])=>[x,y,sample(x,y)+h]);
        add({kind:'bridge',quad:[a,b,c,c],platform:true},tri);
      }
    }
    for(const br of bridgeSurfaces(env)) {
      for(const ring of br.spans||[])for(const [a,b,c] of triangles(cleanRing(ring)))
        add({kind:'bridge',quad:[a,b,c,c]},ring);
      if(br.deck_z_m!=null)add({kind:'deck',rings:[br.polygon_m],height:br.deck_z_m},br.polygon_m);
      if(br.profile.length<2)continue;
      const {sections}=bridgeGeometry(br);
      for(let i=1;i<sections.length;i++){
        const a=sections[i-1],b=sections[i],quad=[a(a.half),b(b.half),b(-b.half),a(-a.half)];
        add({kind:'bridge',quad,roadbed:br.roadbed,embankment:br.approach},quad);
      }
    }
    for(const r of env.roads_centerlines)line(r.coords_m,(_,__,i)=>({kind:'road',road:roadSection(r,i-1)}),r.width_m*.5);
    for(const path of env.paths||[])line(path.coords_m,()=>({kind:'path',road:path}),path.width_m*.5);
    for(const p of env.portals||[])if(p.mode==='underpass'){
      const c=Math.cos(p.yaw_rad),s=Math.sin(p.yaw_rad);
      const at=(u,v)=>[p.x+u*c-v*s,p.y+u*s+v*c];
      line([at(-1.51,.3),at(-1.51,5.86),at(1.51,5.86),at(1.51,.3)],
        ()=>({kind:'fence',height:1.12,r:.095}));
    }
    for(const bar of env.barriers) {
      if(bar.kind==='kerb'||bar.height_m<.33)continue;
      line(bar.coords_m,()=>({kind:'fence',height:bar.height_m||1.7,r:bar.kind==='hedge'?.28:.076}));
    }
    for(const a of env.parked_cars){
      const vx=Math.cos(a.yaw_rad)*1.34,vy=Math.sin(a.yaw_rad)*1.34;
      line([[a.x_m-vx,a.y_m-vy],[a.x_m+vx,a.y_m+vy]],()=>({kind:'parked',height:1.55,r:.87}),.87);
    }
    for(const tree of env.trees){
      const a=[tree.x_m,tree.y_m];
      add({kind:'tree',x:a[0],y:a[1],height:tree.height_m*.6,r:clamp(tree.crown_radius_m*.095,.08,.48)},[a]);
    }
    for(const pole of env.streetlamps) {
      const a=[pole.x_m,pole.y_m];
      add({kind:'post',x:a[0],y:a[1],height:6,r:.12},[a]);
    }
    for(const p of env.water) {
      const ring=p.polygon_m||p.exterior_m;
      if(ring?.length)add({kind:'water',rings:[ring,...(p.holes_m||[])]},ring);
    }
    return ()=>{
      for(const id of blocks) {
        const values=bins.get(id).filter(v=>v.tile!==t);
        if(values.length)bins.set(id,values);else bins.delete(id);
      }
    };
  }
  surface(x,y,feet=Infinity) {
    let type='grass';
    for(const item of this.lookup(x,y)){
      if(item.kind==='deck'&&item.height<=feet+.74&&filled(x,y,item.rings))return 'paving';
      if(item.kind==='bridge'){
        const height=deckHeight(item,x,y);
        if(height!=null&&height<=feet+.74)return item.platform?'paving':'asphalt';
      }
      if(item.kind!=='road'&&item.kind!=='path')continue;
      const r=item.road;
      if(closest(x,y,item.a,item.b).d>r.width_m*.5+.1)continue;
      if(r.edgeInset){
        const e=edge(item.a,item.b);
        const side=(x-e.a[0])*e.uy-(y-e.a[1])*e.ux;
        if(side*Math.sign(r.edgeInset)>r.width_m*.5-Math.abs(r.edgeInset))continue;
      }
      if(item.kind==='road'&&(hardSurface.has(r.surface)||!r.surface))return 'asphalt';
      type=r.loose||r.surface==='ground'?'grass':'paving';
    }
    return type;
  }
  floor(x,y,feet,terrain) {
    let h=-Infinity,water=terrain;
    for(const item of this.lookup(x,y)) {
      if(item.kind==='water'&&item.tile.data.terrain.shore&&filled(x,y,item.rings)){
        water=terrain-bankDepth(item.tile.data.terrain.shore,x,y);
      }
      if(item.kind==='deck'&&(item.height<=feet+.74||item.height<=terrain+.65)&&filled(x,y,item.rings))h=Math.max(h,item.height+.021);
      if(item.kind!=='bridge')continue;
      const z=deckHeight(item,x,y);
      if(z==null)continue;
      // Enter ramps at their feet or land from above, keep an underpass open.
      if(item.platform || item.embankment || z<=feet+.74 || z<=terrain+.65)h=Math.max(z+(item.roadbed?0:.021),h);
    }
    return Math.max(water,h);
  }
  resolve(p,radius,trees=true) {
    const car=radius>.65,feet=p.y-(car?.9:.85),head=feet+(car?1.54:1.74);
    let x=p.x,y=-p.z;
    for(let step=0;step<4;step++) {
      let moved=false;
      for(const item of this.lookup(x,y)){
        const k=item.kind;
        if(k==='road'||k==='path'||k==='bridge'||k==='deck'||k==='water')continue;
        if(k==='tree'&&!trees)continue;
        let dist,dx,dy,push;
        if(k==='house'){
          if(item.bottom>head||feet>=item.top)continue;
          const q=boundary(x,y,item.rings),internal=filled(x,y,item.rings);
          if(q.d>=radius&&!internal)continue;
          const sign=internal?-1:1;
          dx=(x-q.x)*sign;dy=(y-q.y)*sign;
          dist=q.d; push=radius-dist*sign;
          if(dist<1e-6){dx=Math.sin(q.angle);dy=-Math.cos(q.angle);dist=1;}
        }else{
          if(feet>=item.tile.sample(x,y)+item.height)continue;
          if(item.a){
            const q=closest(x,y,item.a,item.b);
            dx=x-q.x;dy=y-q.y;dist=q.d;
          }else{
            dx=x-item.x;dy=y-item.y;dist=Math.sqrt(dx*dx+dy*dy);
          }
          push=radius+item.r-dist;
          if(push<=.00001)continue;
          if(dist<1e-6){dx=1;dy=0;dist=1;}
        }
        x+=dx*(push+.001)/dist;y+=dy*(push+.001)/dist;moved=true;
      }
      if(!moved)break;
    }
    p.x=x;p.z=-y;
  }
  buildingAt(x,y,z,tolerance=1.6){
    let best=null,dist=Infinity;
    for(const item of this.lookup(x,y)){
      if(item.kind!=='house'||z<item.bottom-.4||z>item.top+8)continue;
      const d=filled(x,y,item.rings)?0:boundary(x,y,item.rings).d;
      if(d<dist&&d<=tolerance){dist=d;best=item.b;}
    }
    return best;
  }
  clear(x,y,padding=.46) {
    for(const item of this.lookup(x,y)){
      if(item.kind==='water'&&filled(x,y,item.rings))return false;
      if(item.kind==='house'){
        if(item.bottom<=item.tile.sample(x,y)+2.6&&(filled(x,y,item.rings)||boundary(x,y,item.rings).d<padding))return false;
      }else if(item.r && (item.a?closest(x,y,item.a,item.b).d:Math.hypot(x-item.x,y-item.y))<item.r+padding)return false;
    }
    return true;
  }
  offroadClear(a,b,z) {
    const len=Math.hypot(b[0]-a[0],b[1]-a[1]);
    const steps=Math.max(1,Math.ceil(len/2.5));
    for(let i=1;i<steps;i++){
      const t=i/steps,x=a[0]+(b[0]-a[0])*t,y=a[1]+(b[1]-a[1])*t;
      if(this.buildingAt(x,y,z+1.2,.9))return false;
      for(const item of this.lookup(x,y)){
        if(item.kind==='water'&&filled(x,y,item.rings))return false;
      }
    }
    return true;
  }
  clearForTree(x,y,pad=1.1) {
    for(const item of this.lookup(x,y)){
      const k=item.kind;
      if(k==='water'&&filled(x,y,item.rings))return false;
      if(k==='house'){
        if(filled(x,y,item.rings)||boundary(x,y,item.rings).d<pad+.25)return false;
      }else if(k==='deck'){
        if(filled(x,y,item.rings))return false;
      }else if(k==='bridge'){
        if(deckHeight(item,x,y)!=null)return false;
      }else if(k==='road'){
        if(closest(x,y,item.a,item.b).d<item.road.width_m*.5+pad)return false;
      }else if(k==='path'){
        if(closest(x,y,item.a,item.b).d<item.road.width_m*.5+.65)return false;
      }else if(item.r){
        const d=item.a?closest(x,y,item.a,item.b).d:Math.hypot(x-item.x,y-item.y);
        if(d<item.r+(k==='tree'?2.1:pad))return false;
      }
    }
    return true;
  }
  // Choose the starting view from evidence near the requested location. Walk
  // both sides of named roads, testing sight lines to large, well-described
  // facades. The same scoring works at any geographic origin.
  vista(tile,x,y,preferred=null) {
    if(!tile?.ready)return null;
    const {environment:env,buildings}=tile.data;
    const targets=preferred?[preferred]:buildings.filter(b=>b.area_m2>68&&b.passport.arch_class!=='utility');
    let best=null,high=-Infinity;
    for(const r of env.roads_centerlines) {
      if(!freeRoad(r)||['trunk','motorway'].includes(r.kind))continue;
      for(let i=1;i<r.coords_m.length;i++){
        const e=edge(r.coords_m[i-1],r.coords_m[i]);
        if(e.len<3)continue;
        const n=Math.max(1,Math.floor(e.len/12));
        for(let j=0;j<n;++j)for(const d of [1,-1]){
          const [px,py]=e.at(e.len*(j+.5)/n,(r.width_m*.5+1.54)*d);
          if(!this.clear(px,py,1.08))continue;
          for(const b of targets){
            const [bx,by]=b.centroid_m,dist=Math.hypot(bx-px,by-py);
            const levels=b.passport.levels||2;
            if(dist<15||dist>(preferred?86:117))continue;
            const coverage=Math.sqrt(b.area_m2)/dist, streetDist=Math.hypot(px-x,py-y);
            const along=Math.abs((bx-px)*e.ux+(by-py)*e.uy)/dist;
            const observed=b.appearance.source!=='fallback_passport';
            let score=Math.min(1.6,coverage)*2.3+Math.min(levels,6)*.46+Number(observed)*2.12
              +Number(!!b.name)*1.3+Number(!!r.name)*.81-streetDist/(preferred?17:77)
              -Math.abs(.7-along)*1.78-Math.abs(coverage-.64)*2.27;
            if(score<high)continue;
            for(let s=2;s<dist;s+=1.75) {
              const u=s/dist,cx=px+(bx-px)*u,cy=py+(by-py)*u;
              const house=this.buildingAt(cx,cy,tile.sample(px,py)+1.85+u*levels*1.41,.2);
              if(house){if(house!==b)score-=7;break;}
              if(this.lookup(cx,cy).some(item=>item.kind==='tree'&&Math.hypot(item.x-cx,item.y-cy)<(s<10?1.57:1.04)))score-=2;
              if(score<high)break;
            }
            if(score<=high)continue;
            high=score;
            const aim=bearing(px,py,bx,by);
            const tangent=e.angle-Math.PI/2;
            const diff=aim-tangent;
            const angle=aim-.22*Math.sin(2*diff);
            best={x:px,y:py,yaw:angle,pitch:clamp(Math.atan2(levels*1.25,dist),.018,.183)};
          }
        }
      }
    }
    return high>0?best:null;
  }
  // Score reachable points along the actual roads and paths. Street views face
  // the searched parcel, driving starts face the legal direction of travel.
  locate(tiles,x,y,mode='walk',yaw=0) {
    const car=mode==='drive',intro=mode==='intro';
    let best=null,bestScore=Infinity;
    if(mode==='free' && this.clear(x,y))return {x,y,yaw};
    for(const t of tiles){
      if(!t.ready)continue;
      const env=t.data.environment;
      const sets=car?[env.roads_centerlines]:[env.roads_centerlines,env.paths||[]];
      for(const [j,roads] of sets.entries())for(const r of roads){
        if(!freeRoad(r)|| (car&&r.width_m<3.25))continue;
        const pts=r.coords_m;
        for(let i=1;i<pts.length;i++){
          const a=pts[i-1],b=pts[i],e=edge(a,b);
          if(e.len<1)continue;
          const q=closest(x,y,a,b);
          if(q.d>bestScore+24 || q.d>(car?650:260))continue;
          const align=Math.sin(e.angle-yaw);
          const dir=r.oneway|| (align>=0?1:-1);
          const along=clamp(q.t*e.len,Math.min(e.len*.5,2.7),Math.max(e.len*.5,e.len-2.7));
          const edgeDist=j?0:r.width_m*.5+(env.context==='rural'?.68:1.19);
          const side=(x-q.x)*e.uy-(y-q.y)*e.ux>=0?1:-1;
          const offsets=car?[laneOffset(roadSection(r,i-1),dir),0]:
            j?[0]:[edgeDist*side,-edgeDist*side,(edgeDist-1.6)*side,0];
          for(let k=0;k<offsets.length;k++){
            const [px,py]=e.at(along,offsets[k]);
            const d=Math.hypot(px-x,py-y);
            let score=d+k*2+(r.kind==='service'?car?19:3:0)+(!j&&!r.name?4:0);
            if(!car&&d<7)score+=9-d;
            if(!car&&['motorway','trunk'].includes(r.kind))score+=90;
            if(intro)score+=j?32:!r.name?48:0;
            if(car)score+=e.len<7?5:1.6*(1-dir*align);
            if(score>=bestScore||!this.clear(px,py,car?1.34:.62))continue;
            const angle=car||intro||d<2?e.angle-Math.PI/2+(dir===-1?Math.PI:0):bearing(px,py,x,y);
            bestScore=score;best={x:px,y:py,yaw:angle,name:r.name};
          }
        }
      }
    }
    if(!best||!car&&!intro&&bestScore>55){
      for(let d=0;d<52;d+=2)for(let i=0;i<18;i++){
        const px=x+d*Math.cos(i*.34907),py=y+d*Math.sin(i*.34907);
        if(this.clear(px,py,.82))return {x:px,y:py,yaw:d?bearing(px,py,x,y):yaw};
      }
    }
    return best||{x,y,yaw};
  }
}

