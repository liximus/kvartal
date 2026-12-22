import {K,clamp,edge,area,shade,inside,closest} from './geometry.js';

export function axes(ring) {
  let best=Infinity,box;
  // Minimum-area oriented rectangle. Also works on diagonal and stepped footprints.
  for(let i=0;i<ring.length;i+=Math.max(1,Math.floor(ring.length/64))){
    const e=edge(ring[i],ring[(i+1)%ring.length]);
    if(e.len<.05)continue;
    let u0=Infinity,u1=-Infinity,v0=Infinity,v1=-Infinity;
    for(const [x,y] of ring){
      const u=e.ux*x+e.uy*y, v=e.ux*y-e.uy*x;
      u0=Math.min(u0,u);u1=Math.max(u1,u);v0=Math.min(v0,v);v1=Math.max(v1,v);
    }
    const a=(u1-u0)*(v1-v0);
    if(a>=best)continue;
    best=a;
    const u=(u0+u1)/2,v=(v0+v1)/2;
    const along=u1-u0>v1-v0;
    box={x:u*e.ux-v*e.uy,y:u*e.uy+v*e.ux,w:Math.max(u1-u0,v1-v0),d:Math.min(u1-u0,v1-v0),
         angle:e.angle+(along?0:Math.PI*.5),area:a};
  }
  return box;
}

export function radial(g,x,y,z,profile,col,sides=12,angle=0,k=K.metal){
  for(let step=0;step<profile.length-1;step++){
    const [r1,h1]=profile[step],[r2,h2]=profile[step+1];
    const pt=(i,r,h)=>[x+Math.cos(angle+i*Math.PI*2/sides)*r,y+Math.sin(angle+i*Math.PI*2/sides)*r,z+h];
    for(let i=0;i<sides;i++){
      const c=shade(col,i%2===0?1:.94);
      if(r2===0)g.tri(pt(i,r1,h1),pt(i+1,r1,h1),[x,y,z+h2],c,k);
      else g.quad(pt(i,r1,h1),pt(i+1,r1,h1),pt(i+1,r2,h2),pt(i,r2,h2),c,k);
    }
  }
}

export function roofAxes(box,shape,orientation,dir) {
  if(!['gabled','gambrel','skillion','saltbox','round','round_skillion','half-hipped'].includes(shape))return box;
  const compass=['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
  const index=compass.indexOf(String(dir||'').trim().toUpperCase());
  const degrees=index>=0?index*22.5:(dir==null||dir===''?NaN:Number(dir));
  const bearing=degrees*Math.PI/180;
  const across=Number.isFinite(bearing)?Math.abs(Math.cos(bearing+box.angle))<Math.SQRT1_2:orientation==='across';
  const axis=across?{...box,w:box.d,d:box.w,angle:box.angle+Math.PI*.5}:{...box};
  if(Number.isFinite(bearing)&&Math.cos(bearing+axis.angle)>0)axis.angle+=Math.PI;
  return axis;
}

function attic(g,e,z,rise,trim) {
  if(rise<1.53||e.len<4.6)return;
  const center=e.len*.5, w=clamp(rise*.405,.68,1.3),h=Math.min(1.34,rise*.46);
  g.wallBox(e,center,.057,z+.28+h*.5,w+.18,.155,h+.19,trim,K.wood,2);
  g.panel(e,center,.146,z+.28+h*.5,w,h,0x324449,K.pane,[0,0,2,1]);
  g.panel(e,center,.156,z+.28+h*.5,.057,h,trim,K.wood);
  g.wallBox(e,center,.124,z+.19,w+.25,.31,.095,trim,K.wood,2);
}

function pitched(g,box,z,rise,col,shape,fascia,home){
  const c=Math.cos(box.angle),s=Math.sin(box.angle);
  const pt=(u,v,h)=>[box.x+c*u-s*v,box.y+s*u+c*v,z+h];
  const w=box.w*.5,d=box.d*.5;
  const gable=['gabled','gambrel','saltbox'].includes(shape);
  const ridge=gable?w:shape==='pyramidal'?0:Math.max(0,w-d*.91);
  const a=pt(-w,-d,0),b=pt(w,-d,0),p=pt(w,d,0),q=pt(-w,d,0);
  const delta=shape==='saltbox'?d*.31:0;
  const l=pt(-ridge,delta,rise),r=pt(ridge,delta,rise);
  if(shape==='round'||shape==='round_skillion'||shape==='gambrel'){
    // A continuous cross section for barrel vaults and broken-slope roofs.
    const profile=shape==='gambrel'?[[-1,0],[-.64,.63],[0,1],[.64,.63],[1,0]]:
      Array.from({length:11},(_,i)=>[-Math.cos(i*Math.PI/10),Math.sin(i*Math.PI/10)]);
    for(let i=1;i<profile.length;i++){
      const [v0,h0]=profile[i-1],[v1,h1]=profile[i];
      const A=pt(-w,v0*d,h0*rise),B=pt(w,v0*d,h0*rise),P=pt(w,v1*d,h1*rise),Q=pt(-w,v1*d,h1*rise);
      g.quad(A,B,P,Q,col,K.roof);
      g.tri(pt(w,0,0),P,B,fascia,K.wood);
      g.tri(pt(-w,0,0),A,Q,fascia,K.wood);
    }
    if(home)for(const e of [edge(b,p),edge(q,a)])attic(g,e,z,rise,0xd7d1bf);
    return;
  }
  if(shape==='mansard'||shape==='half-hipped'){
    const inset=Math.min(w,d)*.325;
    const ring=[pt(-w+inset,-d+inset,rise*.68),pt(w-inset,-d+inset,rise*.68),
      pt(w-inset,d-inset,rise*.68),pt(-w+inset,d-inset,rise*.68)];
    const lower=[a,b,p,q];
    for(let j=0;j<4;j++)g.quad(lower[j],lower[(j+1)%4],ring[(j+1)%4],ring[j],col,K.roof);
    g.quad(ring[0],ring[1],r,l,col,K.roof);
    g.quad(ring[2],ring[3],l,r,col,K.roof);
    g.tri(ring[1],ring[2],r,col,K.roof);
    g.tri(ring[3],ring[0],l,col,K.roof);
    return;
  }
  if(shape==='skillion'){
    const p1=pt(w,d,rise),q1=pt(-w,d,rise);
    g.quad(a,b,p1,q1,col,K.roof);
    g.quad(p,q,q1,p1,fascia,K.wood);
    g.tri(b,p,p1,fascia,K.wood);g.tri(q,a,q1,fascia,K.wood);
    return;
  }
  g.quad(a,b,r,l,col,K.roof);
  g.quad(p,q,l,r,shade(col,.97),K.roof);
  g.tri(b,p,r,gable?fascia:col,gable?K.wood:K.roof);
  g.tri(q,a,l,gable?fascia:col,gable?K.wood:K.roof);
  if(ridge>.3)g.beam(l,r,.21,.16,shade(col,.8),K.metal,true);
  if(gable){
    for(const [corner,top] of [[a,l],[b,r],[p,r],[q,l]]){
      const offset=corner===b||corner===p?.139:-.139;
      const shift=point=>[point[0]+c*offset,point[1]+s*offset,point[2]];
      g.beam(shift(corner),shift(top),.26,.19,home?0xdedacc:0xb8b3a5,K.wood,true);
      g.quad(corner,top,shift(top),shift(corner),col,K.roof);
    }
    if(home)for(const e of [edge(b,p),edge(q,a)])attic(g,e,z,rise,0xe1decb);
  }
}

export function roof(g,ring,holes,top,box,shape,rise,col,wall,passport,mesh){
  if(passport.landmark==='gate_tower'){
    g.cap(ring,holes,top,col,K.roof);
    const d=box.d*.45;
    radial(g,box.x,box.y,top,[[d,0],[d*.86,1.35],[d*.65,1.56],[d*.45,2.1],[0,2.75]],0x557668,8,box.angle);
    return;
  }
  if(shape==='dome'||shape==='onion'||shape==='cone'){
    g.cap(ring,holes,top,col,K.roof);
    const r=box.d*.485;
    if(r>.5&&inside(box.x,box.y,ring)&&!holes.some(h=>inside(box.x,box.y,h))){
      const cap=shape==='cone'?[[r,0],[0,rise]]:shape==='onion'?
        [[r*.77,0],[r,rise*.33],[r*.89,rise*.61],[r*.33,rise*.84],[0,rise]]:
        Array.from({length:7},(_,i)=>[i===6?0:r*Math.cos(i*Math.PI/12),rise*Math.sin(i*Math.PI/12)]);
      radial(g,box.x,box.y,top,cap,col,16,box.angle);
    }
    return;
  }
  if(shape==='flat'||rise<.18||box.d<1.6){
    g.cap(ring,holes,top,col,K.tile);
    return;
  }
  if(!holes.length && Math.abs(area(ring))/box.area>.952) pitched(g,box,top,rise,col,shape,wall,passport.archetype==='private_house');
  else if(mesh?.length){
    for(const tri of mesh){
      const pts=tri.map(([x,y,h])=>[x,y,top+rise*h]);
      if(area(pts)<0)pts.reverse();
      g.tri(...pts,col,K.roof);
    }
  }
  else g.cap(ring,holes,top,col,K.tile);
}

export function rooftopDetails(g,ring,holes,top,box,shape,rise,col,p,rng){
  const c=Math.cos(box.angle),s=Math.sin(box.angle);
  const pt=(u,v)=>[box.x+c*u-s*v,box.y+s*u+c*v];
  function fits(x,y,w,d) {
    for(const [u,v] of [[-w,-d],[w,-d],[w,d],[-w,d]]){
      const a=x+c*u-s*v,b=y+s*u+c*v;
      if(!inside(a,b,ring)||holes.some(h=>inside(a,b,h))) return false;
    }
    return true;
  }
  if(p.landmark==='gate_tower'||p.arch_class==='open_structure'||p.arch_class==='religious')return;
  if(['dome','round','round_skillion','cone','onion'].includes(shape))return;
  const flat=shape==='flat', low=p.archetype==='private_house', ind=p.arch_class==='industrial_service';
  if(ind&&flat&&box.w>12&&box.d>8){
    // Industrial rooftop skylight monitors / clerestory lanterns
    const monitors=Math.min(4,Math.max(1,Math.floor(box.w/16)));
    for(let i=0;i<monitors;i++){
      const [x,y]=pt(((i+.5)/monitors-.5)*box.w*.82,0);
      const mw=Math.min(9,box.w/monitors*.55), md=Math.min(3.2,box.d*.32);
      if(!fits(x,y,mw*.55,md*.55))continue;
      g.box(x,y,top+.65,mw,md,1.3,box.angle,0x6e757a,K.metal,1);
      g.box(x,y,top+1.34,mw+.25,md+.25,.14,box.angle,0x555b5f,K.metal,1);
    }
    return;
  }
  const n=low?1:Math.min(8,Math.floor((box.w+6)/14));
  for(let i=0;i<n;i++){
    const [x,y]=pt(((i+.5)/n-.5)*box.w,(rng()-.5)*box.d*.27);
    const lift=flat&&!low&&p.levels>6&&i%3===0;
    const w=lift?4.6:low?.68:1.55,d=lift?3:low?.53:1.1;
    if(!fits(x,y,w*.55,d*.55))continue;
    const height=flat?(lift?2.45:.88):rise+.86;
    const tint=lift?0xaba9a0:low?0x986049:0x85817c;
    g.box(x,y,top+height/2,w,d,height,box.angle,tint,K.concrete,1);
    g.box(x,y,top+height+.07,w+.22,d+.22,.15,box.angle,0x535550,K.metal,1);
    if(!lift)g.box(x,y,top+height-.26,w+.04,d+.04,.27,box.angle,0x373a38,K.metal,5);
    if(lift||i===0&&rng()<.35){
      const mast=low?2.4:3.85;
      g.box(x,y,top+height+mast*.5,.065,.065,mast,0,0x4c4946);
      for(let j=0;j<3;j++)g.box(x,y,top+height+mast-.31*j,.95+.17*j,.05,.043,box.angle+.7,0x63635b);
    }
  }
}
