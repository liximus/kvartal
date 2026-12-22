// Positions in the builder are [east, north, elevation], transformed once on upload.
// Each flat-shaded vertex takes 28 bytes. Material and ambient occlusion share the
// spare bytes of the normal and colour streams. No individual window/prop draw calls.
import { ShapeUtils, Vector2 } from '../vendor/three.js';

export const K = Object.freeze({
  storePane:39,curtain:120,
  plain:0, ground:1, brick:2, panel:3, stucco:4, siding:5, modern:6, glass:7, workshop:8,
  civic:9, heritage:10, block:11, roof:12, tile:13, metal:14, pane:15, shop:16,
  wood:17, leaves:18, bark:19, birch:20, sign:21, light:22, asphalt:23,
  hedge:24, corrugated:25, lamp:26, solar:27, concrete:28, glow:29, litPane:30, paint:31, grass:32, sheetWall:33, signalRed:34, signalAmber:35, signalGreen:36, water:37, stairPreview:38,
});
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const shade = (hex, multiplier) => {
  const c = color(hex);
  return ((Math.min(255,(c>>16)*multiplier)|0)<<16)
    | ((Math.min(255,((c>>8)&255)*multiplier)|0)<<8)
    | (Math.min(255,(c&255)*multiplier)|0);
};
export function color(c) {
  return typeof c === 'number' ? c : parseInt((c||'#a29684').slice(1),16);
}
export function seedOf(s){
  let h=2166136261;
  for(let i=0;i<s.length;++i) h = Math.imul(h^s.charCodeAt(i),16777619);
  return h>>>0;
}
export function random(seed){
  let h=seed>>>0;
  return () => {
    h=(h+0x6d2b79f5)|0;
    let v=Math.imul(h^(h>>>15),1|h);
    v^=v+Math.imul(v^(v>>>7),61|v);
    return ((v^(v>>>14))>>>0)/4294967296;
  };
}
export function area(ring) {
  let a=0;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++) a += ring[j][0]*ring[i][1]-ring[i][0]*ring[j][1];
  return a*.5;
}
export function cleanRing(ring, positive=true) {
  const out=[];
  for(let i=0;i<ring.length;i++) {
    const p=ring[i],prev=ring[(i+ring.length-1)%ring.length];
    if(Math.abs(p[0]-prev[0])+Math.abs(p[1]-prev[1])>.001) out.push(p);
  }
  if((area(out)>0)!==positive) out.reverse();
  return out;
}
export function inside(x,y,ring) {
  let contained=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const a=ring[j], b=ring[i];
    if((a[1]>y)!==(b[1]>y) && x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]) contained=!contained;
  }
  return contained;
}
export function closest(x,y,a,b) {
  const dx=b[0]-a[0], dy=b[1]-a[1], l=dx*dx+dy*dy;
  const t=l>1e-8?clamp(((x-a[0])*dx+(y-a[1])*dy)/l,0,1):0;
  const px=a[0]+t*dx, py=a[1]+t*dy;
  return {x:px,y:py,d:Math.hypot(x-px,y-py),t,angle:Math.atan2(dy,dx)};
}
export function terrainSampler(terrain,bounds){
  const h=terrain.heights_m, nr=h.length-1,nc=h[0].length-1;
  const b=terrain.bounds_m||bounds, dx=nc/(b.max_x-b.min_x), dy=nr/(b.max_y-b.min_y);
  return (x,y)=>{
    const u=clamp((x-b.min_x)*dx,0,nc),v=clamp((b.max_y-y)*dy,0,nr);
    const i=Math.min(nc-1,Math.floor(u)), j=Math.min(nr-1,Math.floor(v)), tx=u-i,ty=v-j;
    // The ground mesh uses the same diagonal. Interpolate the actual two triangles.
    return tx+ty<1 ? h[j][i]*(1-tx-ty)+h[j][i+1]*tx+h[j+1][i]*ty
      : h[j+1][i+1]*(tx+ty-1)+h[j+1][i]*(1-tx)+h[j][i+1]*(1-ty);
  };
}
// Signed offset from the line in OSM order. Both traffic and drive mode
// stay on the same centreline even on streets narrowed by parked cars.
export function roadSection(road,index){
  const inset=road.edge_insets_m?.[index];
  if(road.profile){
    const a=road.profile[index]?.width_m,b=road.profile[index+1]?.width_m;
    if(a||b)return {...road,width_m:((a||road.width_m)+(b||road.width_m))*.5};
  }
  return inset?{...road,edgeInset:inset}:road;
}
// Use the same kerb offset, double centre line and dash phase on the canvas
// and on a 3D deck. A half-dash at either end also works for reversed ways.
export function paintPeriod(points) {
  let length=0;
  for(let i=1;i<points.length;i++)length+=Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]);
  return length<5?8.4:length/Math.round(length/8.4);
}
export function lanePaint(road,width,n,strip=0){
  const marks=[];
  if(road.loose||road.lane_markings==='no'||['living_street','service','track'].includes(road.kind)||
     width<5.8||n<2)return marks;
  for(let j=0;j<=n;j++){
    const outer=j===0||j===n,center=n>=3&&!road.oneway&&j===n/2||
      road.bus_contraflow&&j===(road.oneway===1?1:n-1);
    if(outer&&width<8)continue;
    const offset=(j/n-.5)*(width-.78)-strip*.5;
    for(const delta of center?[-.16,.16]:[0]){
      marks.push({offset:offset+delta,solid:center||outer,thickness:center?.19:.18});
    }
  }
  return marks;
}
export function laneOffset(road,dir=1) {
  const strip=road.edgeInset||road.parking_strip_m||0;
  const usable=Math.max(2.4,road.width_m-Math.abs(strip));
  const lane=road.oneway?0:Math.min(1.72,usable*.236);
  return lane*dir-strip*.5;
}
export function edge(a,b) {
  const dx=b[0]-a[0],dy=b[1]-a[1], len=Math.hypot(dx,dy)||.00001;
  const ux=dx/len,uy=dy/len;
  return {a,b,len,ux,uy,angle:Math.atan2(dy,dx),
    at:(u,depth=0,z=0)=>[a[0]+u*ux+depth*uy,a[1]+u*uy-depth*ux,z]};
}
export function triangles(ring,holes=[]) {
  const vectors = r => r.map(p=>new Vector2(p[0],p[1]));
  const coords=ring.concat(...holes);
  return ShapeUtils.triangulateShape(vectors(ring), holes.map(vectors)).map(t=>t.map(i=>coords[i]));
}

const up=[0,0,1],down=[0,0,-1];
const plainUV=[0,0,1,1];
function unit(x,y,z) {
  const k=1/(Math.sqrt(x*x+y*y+z*z)||1);
  return [x*k,y*k,z*k];
}
function cross(a,b) {
  return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
}
function normal(a,b,c) {
  const u=b[0]-a[0],v=b[1]-a[1],w=b[2]-a[2],x=c[0]-a[0],y=c[1]-a[1],z=c[2]-a[2];
  return unit(v*z-w*y,w*x-u*z,u*y-v*x);
}
export class Batch {
  constructor(capacity=16384) {
    this.n=0; this.i=0;
    this.indices=new Uint32Array(capacity*2);
    this.allocate(capacity);
  }
  allocate(capacity) {
    this.capacity=capacity;
    const prev=this.bytes;
    this.buf=new ArrayBuffer(capacity*28);
    this.bytes=new Uint8Array(this.buf);
    this.floats=new Float32Array(this.buf);
    if(prev) {
      this.bytes.set(prev);
      const ix=new Uint32Array(capacity*2);
      ix.set(this.indices);this.indices=ix;
    }
  }
  vert(p,n,c,k,ao,u,v) {
    const j=this.n++*7, offset=j*4;
    const f=this.floats,t=this.bytes;
    f[j]=p[0];f[j+1]=p[2];f[j+2]=-p[1];f[j+3]=u;f[j+4]=v;
    t[offset+20]=Math.round(127*n[0]); t[offset+21]=Math.round(127*n[2]); t[offset+22]=Math.round(-127*n[1]);
    t[offset+23]=k;
    t[offset+24]=c>>>16; t[offset+25]=c>>>8; t[offset+26]=c;
    t[offset+27]=Math.round(Math.min(1,ao)*255);
  }
  tri(a,b,c,col,k=K.plain,n=normal(a,b,c),ao=1) {
    if(this.n+3>this.capacity) this.allocate(this.capacity*2);
    const off=this.n,idx=this.indices,clr=color(col);
    this.vert(a,n,clr,k,ao,0,0);this.vert(b,n,clr,k,ao,1,0);this.vert(c,n,clr,k,ao,1,1);
    idx[this.i++]=off;idx[this.i++]=off+1;idx[this.i++]=off+2;
  }
  quad(a,b,c,d,col,k=K.plain,uv=plainUV,ao=1,topAO=ao,n=normal(a,b,c)) {
    if(this.n+4>this.capacity) this.allocate(this.capacity*2);
    const off=this.n,idx=this.indices,clr=color(col);
    this.vert(a,n,clr,k,ao,uv[0],uv[1]);this.vert(b,n,clr,k,ao,uv[2],uv[1]);
    this.vert(c,n,clr,k,topAO,uv[2],uv[3]);this.vert(d,n,clr,k,topAO,uv[0],uv[3]);
    idx[this.i++]=off;idx[this.i++]=off+1;idx[this.i++]=off+2;
    idx[this.i++]=off;idx[this.i++]=off+2;idx[this.i++]=off+3;
  }
  panel(e,mid,depth,z,w,h,col,k=0,uv=plainUV,ao=1,topAO=ao) {
    const l=mid-w/2, r=l+w,lo=z-h/2,hi=lo+h;
    this.quad(e.at(l,depth,lo),e.at(r,depth,lo),e.at(r,depth,hi),e.at(l,depth,hi),col,k,uv,ao,topAO,[e.uy,-e.ux,0]);
  }
  wallBox(e,mid,depth,z,w,d,h,col,k=0,flags=0) {
    const pt=e.at(mid,depth);
    this.box(pt[0],pt[1],z,w,d,h,e.angle,col,k,flags);
  }
  // Flags: 1 = omit bottom, 2 = omit back, 4 = omit top, 8 = separate front panel.
  box(x,y,z,w,d,h,angle,col,k=0,flags=0) {
    if(w<=0||d<=0||h<=0) return;
    const c=Math.cos(angle),s=Math.sin(angle),dx=w*c*.5,dy=w*s*.5,ex=-d*s*.5,ey=d*c*.5;
    const z0=z-h*.5,z1=z+h*.5;
    const a=[x-dx-ex,y-dy-ey,z0],b=[x+dx-ex,y+dy-ey,z0],cc=[x+dx+ex,y+dy+ey,z0],dd=[x-dx+ex,y-dy+ey,z0];
    const A=[a[0],a[1],z1], B=[b[0],b[1],z1], C=[cc[0],cc[1],z1], D=[dd[0],dd[1],z1];
    const ao=k===K.leaves?.77:k===K.hedge?.62:.91;
    if(!(flags&8))this.quad(a,b,B,A,col,k,plainUV,ao,1,[s,-c,0]);
    this.quad(b,cc,C,B,col,k,plainUV,ao,1,[c,s,0]);
    if(!(flags&2)) this.quad(cc,dd,D,C,col,k,plainUV,ao,1,[-s,c,0]);
    this.quad(dd,a,A,D,col,k,plainUV,ao,1,[-c,-s,0]);
    if(!(flags&4)) this.quad(A,B,C,D,col,k,plainUV,1,1,up);
    if(!(flags&1)) this.quad(dd,cc,b,a,col,k,plainUV,.79,.79,down);
  }
  beam(a,b,w,h,col,k=0,ends=false) {
    const axis=unit(b[0]-a[0],b[1]-a[1],b[2]-a[2]);
    const v=unit(...cross(axis,Math.abs(axis[2])>.998?[0,1,0]:up));
    const u=cross(axis,v);
    function at(pt,s,t){
      return [pt[0]+v[0]*w*s+u[0]*h*t,pt[1]+v[1]*w*s+u[1]*h*t,pt[2]+v[2]*w*s+u[2]*h*t];
    }
    const aa=at(a,-.5,-.5),ab=at(a,.5,-.5),ac=at(a,.5,.5),ad=at(a,-.5,.5);
    const ba=at(b,-.5,-.5),bb=at(b,.5,-.5),bc=at(b,.5,.5),bd=at(b,-.5,.5);
    this.quad(aa,ab,bb,ba,col,k); this.quad(ab,ac,bc,bb,col,k);
    this.quad(ac,ad,bd,bc,col,k); this.quad(ad,aa,ba,bd,col,k);
    if(ends){this.quad(ad,ac,ab,aa,col,k);this.quad(ba,bb,bc,bd,col,k);}
  }
  cap(ring,holes,z,col,k=0,flip=false) {
    for(const [a,b,c] of triangles(ring,holes)){
      const pt=p=>[p[0],p[1],z];
      this.tri(pt(a),pt(flip?c:b),pt(flip?b:c),col,k,flip?down:up);
    }
  }
  result() {
    // Three.js uploads once per typed view. Split the compact staging buffer
    // inside the worker, otherwise the same 28 bytes end up on the GPU 3 times.
    const f=new Float32Array(this.n*5), normals=new Uint32Array(this.n), tints=new Uint32Array(this.n);
    const raw=new Uint32Array(this.buf);
    for(let i=0,j=0,k=0;i<this.n;i++,j+=7,k+=5){
      f[k]=this.floats[j]; f[k+1]=this.floats[j+1]; f[k+2]=this.floats[j+2];
      f[k+3]=this.floats[j+3]; f[k+4]=this.floats[j+4];
      normals[i]=raw[j+5]; tints[i]=raw[j+6];
    }
    return {vertices:f.buffer, normals:normals.buffer, tints:tints.buffer,
      indices:this.n<65536?new Uint16Array(this.indices.subarray(0,this.i)):this.indices.slice(0,this.i)};
  }
}

// Polygon clipping creates artificial sides exactly along chunk limits.
export function clipEdge(a,b,box){
  if(!box)return false;
  return [box.min_x,box.max_x].some(x=>Math.abs(a[0]-x)<.02&&Math.abs(b[0]-x)<.02)
      || [box.min_y,box.max_y].some(y=>Math.abs(a[1]-y)<.02&&Math.abs(b[1]-y)<.02);
}

// Both signal heads and approaching vehicles use simulation time.
export const signalOffset=angle=>Math.abs(Math.cos(angle))>.70710678?0:18;
export const signalPhase=(time,offset)=>(time+offset)%36;

// The central delta has high stone quays. Fade to a shallow natural shore
// in world coordinates so neighbouring tiles always share the waterline.
export function bankDepth(shore,x,y){
  const r=Math.hypot(x-shore.origin[0],y-shore.origin[1]);
  const t=clamp((r-3800)/1800,0,1);
  return 1.65-1.37*t*t*(3-2*t);
}

// The original ground way remains available for the map and address search.
// A raised approach replaces it for traffic and is drawn only once.
export function* bridgeSurfaces(env){
  yield* env.bridges;
  for(const r of env.roads_centerlines)if(r.approach)yield {...r,...r.approach,approach:true};
}

// Render and collision triangles must use identical mitres and deck heights.
export function bridgeGeometry(b){
  const p=b.profile;
  const pts=p.map(v=>[v.x_m,v.y_m,v.deck_z_m]);
  const edges=pts.slice(1).map((v,i)=>edge(pts[i],v));
  // Adjacent spans use the very same cross section, including the offset
  // intersection on a curve. Clamp sharp mitres on hairpins.
  const prev=b.previous_m?edge(b.previous_m,pts[0]):edges[0];
  const next=b.next_m?edge(pts.at(-1),b.next_m):edges.at(-1);
  const sections=pts.map(([x,y,z],i)=>{
    const a=edges[i-1]||prev,c=edges[i]||next;
    const m=Math.max(.95,1+a.ux*c.ux+a.uy*c.uy);
    const slope=p[i].crossfall||0;
    const section=(d,h=0)=>[x+(a.uy+c.uy)*d/m,y-(a.ux+c.ux)*d/m,z+h+slope*d];
    section.half=(p[i].width_m||b.width_m)*.5;
    return section;
  });
  return {pts,edges,sections};
}

export function triangleHeight(x,y,a,b,c){
  const dx=b[0]-a[0],dy=b[1]-a[1],ex=c[0]-a[0],ey=c[1]-a[1];
  const area=dx*ey-dy*ex;
  if(Math.abs(area)<1e-8)return;
  const u=((x-a[0])*ey-(y-a[1])*ex)/area;
  const v=(dx*(y-a[1])-dy*(x-a[0]))/area;
  if(u>=-1e-6&&v>=-1e-6&&u+v<=1.000001)return a[2]+u*(b[2]-a[2])+v*(c[2]-a[2]);
}
