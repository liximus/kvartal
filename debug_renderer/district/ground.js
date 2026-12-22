import {clamp,seedOf,random,edge,clipEdge,lanePaint,paintPeriod} from './geometry.js';
import {lettering} from './storefront.js';

// Bake the surveyed surface boundaries in the worker. A single shared height grid
// eliminates the coplanar asphalt/grass/footpath layers and their z-fighting.
function poly(c,p) {
  function ring(points) {
    if(!points?.length)return;
    c.moveTo(points[0][0], points[0][1]);
    for(let i=1;i<points.length;i++)c.lineTo(points[i][0], points[i][1]);
    c.closePath();
  }
  c.beginPath();ring(p.exterior_m || p.polygon_m || p.footprint_m);
  for(const hole of p.holes_m||[])ring(hole);
}
function outline(c,p,b) {
  c.beginPath();
  for(const ring of [p.exterior_m||p.polygon_m,...(p.holes_m||[])]){
    for(let i=0;i<ring.length;i++){
      const a=ring[i],q=ring[(i+1)%ring.length];
      if(!clipEdge(a,q,b)){c.moveTo(...a);c.lineTo(...q);}
    }
  }
}
function line(c,points,width,col) {
  if(!points?.length)return;
  c.beginPath();c.moveTo(...points[0]);
  for(let i=1;i<points.length;i++)c.lineTo(...points[i]);
  c.strokeStyle=col;c.lineWidth=width;c.stroke();
}
function fill(c,col) { c.fillStyle=col;c.fill('evenodd'); }
function rim(c,w,col) {c.lineWidth=w;c.strokeStyle=col;c.stroke();}
function canvas(size,b) {
  const img = new OffscreenCanvas(size,size);
  const c=img.getContext('2d',{alpha:false,willReadFrequently:true});
  const sx=size/(b.max_x-b.min_x),sy=size/(b.max_y-b.min_y);
  c.setTransform(sx,0,0,-sy,-b.min_x*sx,b.max_y*sy);
  c.lineJoin=c.lineCap='round';
  return [img,c];
}
function markRoads(c,roads) {
  for(const r of roads){
    if(r.loose ||r.lane_markings==="no"|| ['living_street','service','track'].includes(r.kind))continue;

    const pts=r.coords_m,period=paintPeriod(pts),dash=period*2.9/8.4;
    let dist=0;
    for(let i=1;i<pts.length;i++){
      const e=edge(pts[i-1],pts[i]);
      const strip=r.edge_insets_m?.[i-1]||r.parking_strip_m||0, w=r.width_m-Math.abs(strip);
      const n=r.lanes||clamp(Math.round(w/3.5),1,5);
      if(w<5.8||n<2){dist+=e.len;continue;}
      const [l,tail]=r.mark_gaps?.[i-1]||[0,0],end=e.len-tail;
      if(end-l<.8){dist+=e.len;continue;}
      // Use only signed OSM lane directions, and draw them once per approach.
      for(const sign of [1,-1]){
        const tag=r[sign>0?'turn:lanes:forward':'turn:lanes:backward']||
          (r.oneway===sign?r['turn:lanes']:null);
        if(!tag)continue;
        const turns=tag.split('|');
        if(turns.length>n||turns.length<(r.oneway?n:1))continue;
        const remaining=sign>0?pts.slice(i):pts.slice(0,i).reverse();
        let beyond=0;
        for(let j=1;j<remaining.length;j++)beyond+=edge(remaining[j-1],remaining[j]).len;
        const u=sign>0?e.len-13+beyond:13-beyond;
        if(u<l+2||u>end-2)continue;
        turns.forEach((value,k)=>{
          const side=sign*(w/2-(turns.length-k-.5)*w/n)-strip*.5;
          const pt=(a,b)=>e.at(u+sign*a,side+sign*b);
          for(const dir of value.split(';')){
            const turn=dir.includes('left')?-1:dir.includes('right')?1:0;
            if(!turn&&dir!=='through')continue;
            const tip=turn?pt(.5,.99*turn):pt(1.81,0);
            line(c,[pt(-1.68,0),pt(.16,0),tip],.215,'#e1dac6');
            for(const v of [-1,1])line(c,[tip,turn?pt(.34+.32*v,.42*turn):pt(1.17,.35*v)],.22,'#e1dac6');
          }
        });
      }
      c.lineCap='butt';
      for(const {offset,solid,thickness} of lanePaint(r,w,n,strip)){
        c.setLineDash(solid?[]:[dash,period-dash]);
        c.lineDashOffset=dist+l+dash*.5;
        line(c,[e.at(l,offset),e.at(end,offset)],thickness,'rgba(250,243,216,.83)');
      }
      c.setLineDash([]);
      // Faint wheel tracks inside every lane
      for(let k=0;k<n;k++){
        for(const side of [-.78,.78]){
          const v=((k+.5)/n-.5)*(w-.75)+side-strip*.5;
          line(c,[e.at(l,v),e.at(end,v)],.42,'rgba(20,18,19,.085)');
        }
      }
      dist+=e.len;
      c.lineCap='round';
    }
  }
}

export function paintSurface(tile, size, focus=null, garden=null) {
  const env=tile.environment,b=tile.bounds_m;
  const [img,c]=canvas(size,focus||b);
  c.fillStyle='#778856';
  c.fillRect(b.min_x,b.min_y,b.width_m,b.height_m);
  for(const a of env.green_areas){poly(c,a);fill(c,a.kind==='forest'?'#566d3b':'#698147');}
  for(const a of env.fields||[]){
    poly(c,a);fill(c,a.kind==='meadow'?'#9fa65b':'#b29a60');
    c.save();c.clip('evenodd');
    for(let i=Math.floor((b.min_x+.9*b.min_y)/4)*4;i<b.max_x+.9*b.max_y+4;i+=4)
      line(c,[[i-.9*b.min_y,b.min_y],[i-.9*b.max_y,b.max_y]],1.25,'rgba(91,70,44,.16)');
    c.restore();
  }
  // World-space cells include a halo: the same patch continues past a tile cut.
  const region=focus||b,cell=26;
  for(let i=Math.floor((region.min_x-14)/cell);i*cell<region.max_x+14;i++){
    for(let j=Math.floor((region.min_y-14)/cell);j*cell<region.max_y+14;j++){
      const rng=random(seedOf(i+','+j));
      c.fillStyle=rng()>.48?'rgba(75,84,38,.10)':'rgba(178,157,98,.117)';
      c.beginPath();c.ellipse((i+rng())*cell,(j+rng())*cell,2+rng()*12,1+rng()*7,rng()*Math.PI,0,Math.PI*2);c.fill();
    }
  }
  for(const p of env.playgrounds){
    poly(c,p);rim(c,1.3,'#84785e');
    fill(c,p.kind==='pitch'?'#55836a':p.surface==='sand'?'#c3ac7f':'#b67253');
    // Sports pitch court markings (center line, perimeter, center circle)
    const ring=p.exterior_m||p.polygon_m;
    if(p.kind==='pitch'&&ring?.length>=4){
      let best=Infinity,bx=0,by=0,bw=0,bd=0,ba=0;
      for(let i=0;i<ring.length;i++){
        const e=edge(ring[i],ring[(i+1)%ring.length]);
        if(e.len<1)continue;
        let u0=Infinity,u1=-Infinity,v0=Infinity,v1=-Infinity;
        for(const [x,y] of ring){
          const u=e.ux*x+e.uy*y,v=e.ux*y-e.uy*x;
          if(u<u0)u0=u;if(u>u1)u1=u;if(v<v0)v0=v;if(v>v1)v1=v;
        }
        const ar=(u1-u0)*(v1-v0);
        if(ar<best){
          best=ar;
          const u=(u0+u1)*.5,v=(v0+v1)*.5,along=u1-u0>=v1-v0;
          bx=u*e.ux-v*e.uy;by=u*e.uy+v*e.ux;
          bw=Math.max(u1-u0,v1-v0);bd=Math.min(u1-u0,v1-v0);
          ba=e.angle+(along?0:Math.PI*.5);
        }
      }
      if(bw>=12&&bd>=7){
        c.save();c.translate(bx,by);c.rotate(ba);
        c.strokeStyle='rgba(242,240,232,.72)';c.lineWidth=.22;
        const hw=bw*.44,hd=bd*.44;
        c.strokeRect(-hw,-hd,hw*2,hd*2);
        c.beginPath();c.moveTo(0,-hd);c.lineTo(0,hd);c.stroke();
        c.beginPath();c.arc(0,0,Math.min(hw,hd)*.28,0,Math.PI*2);c.stroke();
        c.restore();
      }
    }
  }
  for(const p of env.paved_yards||[]){
    outline(c,p,b);rim(c,.85,'#878175');poly(c,p);fill(c,'#787772');
  }
  // Fallback paved service apron around industrial/mall/garage buildings on tiles without sat paved_yards
  if(!(env.paved_yards?.length)){
    for(const bld of tile.buildings){
      const ac=bld.passport?.arch_class, bt=bld.passport?.building_type;
      if(ac==='industrial_service'||ac==='retail'||bt==='garages'||bt==='parking'){
        for(const sec of bld.sections){
          if(sec.base_m>2)continue;
          poly(c,sec);rim(c,6.5,'rgba(122,120,114,.82)');
        }
      }
    }
  }
  for(const p of env.parkings){outline(c,p,b);rim(c,.95,'#776e62');poly(c,p);fill(c,'#74736e');}
  for(const p of env.sidewalks){
    outline(c,p,b);
    rim(c,.78,'#887d61');
    poly(c,p);fill(c, p.surface_class==='dirt_path'?'#ad936f':p.surface_class==='paving_tiles'?'#b2aa9e':'#8c8981');
  }
  for(const d of env.driveways||[])line(c,d.coords_m,d.width_m,'#ab9776');
  for(const p of env.unified_asphalt){
    outline(c,p,b);rim(c,1.2,'#766e5a');rim(c,.56,'#b7b2a1');
    poly(c,p);fill(c,'#626364');
  }
  for(const road of env.roads_centerlines){
    if(!road.loose) continue;
    const coords=road.coords_m;
    line(c,coords,road.width_m,'#ab9274');
    for(let i=1;i<coords.length;i++){
      const e=edge(coords[i-1],coords[i]);
      for(const d of [-.87,.87])line(c,[e.at(0,d),e.at(e.len,d)],.54,'#937f66');
    }
  }
  markRoads(c,env.roads_centerlines);
  for(const rail of env.railways) {
    if(rail.underground||rail.bridge||rail.layer>0) continue;
    line(c,rail.coords_m,rail.kind==='tram'?2.9:4.1,rail.kind==='tram'?'#756d60':'#736b63');
  }
  for(const pl of env.platforms){poly(c,pl);rim(c,.52,'#eece83');fill(c,'#aaa293');}
  for(const sf of env.street_furniture) {
    if(sf.kind!=='crossing'||!sf.road_width_m)continue;
    const span=sf.span_m||sf.road_width_m,width=sf.crossing_width_m||3.8;
    const paint=sf.marked??!['unmarked','no','informal'].includes(sf.crossing_type);
    c.save();c.translate(sf.x,sf.y);c.rotate(sf.walk_yaw??sf.yaw_rad??0);
    if(paint){
      // Alternating full bars with unpainted margins. Line markings and
      // oblique alignments come from the surveyed crossing itself.
      if(['lines','dashes','lines:paired'].includes(sf.markings)){
        c.fillStyle='#efece3';
        for(const side of [-1,1])c.fillRect(side*width*.5-.11,-span*.5,.22,span);
      }else{
        const n=Math.max(3,Math.round((span-.34)/1.04)),step=(span-.34)/n;
        for(let j=0;j<n;j++){
          c.fillStyle='#f2ede1';
          c.fillRect(-width*.5,.17+(j+.1)*step-span*.5,width,step*.50);
          if(sf.markings!=='zebra:single'&&j<n-1){
            c.fillStyle='#e5b33e';
            c.fillRect(-width*.5,.17+(j+.62)*step-span*.5,width,step*.46);
          }
        }
      }
    }
    for(const side of [-1,1]){
      const y=side*(span*.5+.65);
      c.fillStyle='#b9b6aa';c.fillRect(-width*.5,y-.64,width,1.28);
      if(sf.tactile){
        c.fillStyle='#d5a744';c.fillRect(-width*.48,y-.27,width*.96,.54);
        c.fillStyle='#967634';
        for(let x=-width*.46;x<width*.48;x+=.16)c.fillRect(x,y-.22,.042,.44);
      }
    }
    c.restore();
  }

  for(const p of env.water){
    outline(c,p,b);rim(c,3.6,'#858357');rim(c,1.85,'#887e60');rim(c,.79,'#b3a47e');poly(c,p);fill(c,tile.terrain.shore?'#877c68':'#427c8c');
  }
  // Concrete blind area (отмостка) + wide baked contact occlusion around building bases.
  for(const bld of tile.buildings){
    if(bld.passport.arch_class==='open_structure')continue;
    const isHome=bld.passport.archetype==='private_house';
    for(const sec of bld.sections){
      if(sec.base_m>2)continue;
      poly(c,sec);
      if(!isHome)rim(c,2.1,'#8d8a81');
      rim(c,5.5,'rgba(42,32,28,.12)');rim(c,2.7,'rgba(30,26,21,.19)');
      rim(c,1.1,'rgba(20,22,17,.32)');fill(c,'#544c40');
    }
    for(const door of bld.entrances){
      const x=door.x_m,y=door.y_m,[dx,dy]=door.normal_m;
      line(c,[[x,y],[x+dx*2.7,y+dy*2.7]],2.45,'#9b9487');
    }
  }
  for(const bar of env.barriers)line(c,bar.coords_m,bar.kind==='hedge'?1.5:.65,'rgba(50,41,20,.46)');
  for(const a of env.parked_cars){
    c.save();c.translate(a.x_m,a.y_m);c.rotate(a.yaw_rad);
    c.fillStyle='rgba(15,13,16,.20)';c.fillRect(-2.39,-1.16,4.78,2.32);
    c.fillStyle='rgba(15,13,16,.55)';c.fillRect(-2,-.92,4,1.84);c.restore();
  }
  function shadeTree(x,y,r) {
    for(const [scale,opacity] of [[1.12,.11],[.67,.17],[.24,.34]]){
      c.fillStyle='rgba(24,30,19,'+opacity+')';
      c.beginPath();c.arc(x,y,r*scale,0,Math.PI*2);c.fill();
    }
  }
  for(const t of env.trees)shadeTree(t.x_m,t.y_m,t.crown_radius_m);
  for(const crown of env.border_crowns||[])shadeTree(...crown);
  if(focus && garden){
    const mask=new OffscreenCanvas(512,512),ctx=mask.getContext('2d',{alpha:false,willReadFrequently:true});
    ctx.drawImage(img,0,0,512,512);
    garden(ctx.getImageData(0,0,512,512).data,c);
    // Focus textures can straddle a cut. Replicate the last fully painted
    // texel so filtering cannot mix the empty part of the canvas into a road.
    const sx=size/(focus.max_x-focus.min_x),sy=size/(focus.max_y-focus.min_y);
    const l=Math.ceil((b.min_x-focus.min_x)*sx),r=Math.floor((b.max_x-focus.min_x)*sx);
    const t=Math.ceil((focus.max_y-b.max_y)*sy),u=Math.floor((focus.max_y-b.min_y)*sy);
    c.resetTransform();c.imageSmoothingEnabled=false;
    if(l>0&&l<size)c.drawImage(img,l,0,1,size,0,0,l,size);
    if(r<size&&r>0)c.drawImage(img,r-1,0,1,size,r,0,size-r,size);
    if(t>0&&t<size)c.drawImage(img,0,t,size,1,0,0,size,t);
    if(u<size&&u>0)c.drawImage(img,0,u-1,size,1,0,u,size,size-u);
  }
  return img.transferToImageBitmap();
}

export class Labels {
  constructor() {
    this.cache=new Map();this.canvas=null;this.slot=0;
  }
  get(name,bg='#214d7d',fg='#ffffff',type='shop',sub='',aspect=4) {
    const width=type==='fascia'?clamp(Math.round(aspect*60)+4,90,512):256;
    const key=[name,bg,fg,type,sub,width].join('|');
    if(this.cache.has(key)) return this.cache.get(key);
    const cells=Math.ceil(width/256);
    if(this.slot%8+cells>8)this.slot++;
    if(this.slot+cells>256||!name)return null;
    if(!this.canvas)this.canvas=new OffscreenCanvas(2048,2048);
    const col=this.slot%8,row=Math.floor(this.slot/8);
    this.slot+=cells;
    const x=col*256,y=row*64;
    const c=this.canvas.getContext('2d');
    c.save();c.translate(x,y);
    c.fillStyle=bg;c.fillRect(0,0,cells*256,64);
    c.textAlign='center';c.textBaseline='middle';c.fillStyle=fg;c.strokeStyle=fg;
    if(type==='fascia'){
      lettering(c,name,width,sub);
    }else if(type==='address'){
      c.lineWidth=2;c.strokeRect(4,4,248,56);
      c.fillRect(179,5,2,54);
      c.font='bold 22px sans-serif';c.fillText(String(name).toUpperCase(),92,33,163);
      c.font='bold 40px sans-serif';c.fillText(sub,216,34,60);
    }else if(type==='stop'){
      c.fillStyle='#edd8b8';c.fillRect(5,6,47,52);
      c.fillStyle=bg;c.font='bold 38px sans-serif';c.fillText(sub,29,34,39);
      c.fillStyle=fg;c.font='bold 26px sans-serif';c.fillText(name,154,33,184);
    }else{
      c.font='bold 39px sans-serif';c.fillText(name,128,34,235);
      c.fillStyle='rgba(255,255,255,.28)';c.fillRect(0,1,256,3);
      c.fillStyle='rgba(0,0,0,.19)';c.fillRect(0,60,256,4);
    }
    c.restore();
    const uv=[(x+2)/2048,(y+62)/2048,(x+width-2)/2048,(y+2)/2048];
    this.cache.set(key,uv);return uv;
  }
  result(){return this.canvas?.transferToImageBitmap()||null;}
}
