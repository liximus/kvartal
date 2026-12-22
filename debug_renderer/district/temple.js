import {K,inside,clamp} from './geometry.js';
import {radial,roof as buildRoof} from './roofs.js';

const gold=0xe6b34c,limestone=0xe4cfad;
function dome(g,x,y,z,r,h,angle,paint,wall,spire){
  const k=K.metal,N=16;
  const drum=h*(spire?.38:.47);
  radial(g,x,y,z,[[r*1.23,0],[r*1.15,.09*drum],[r*.83,.22*drum],[r*.83,.89*drum],
    [r*.98,.92*drum],[r*.98,drum],[0,drum]],wall,N,angle,K.concrete);
  for(const f of [.18,.87,.96])radial(g,x,y,z+drum*f,[[r,0],[r,.07*r]],limestone,N,angle);
  for(let i=0;i<N;i+=2){
    const a=angle+(i+.5)*Math.PI*2/N,c=Math.cos(a),s=Math.sin(a);
    g.box(x+.81*r*c,y+.81*r*s,z+.55*drum,.055*r,.22*r,.46*drum,a,0x354854,K.pane);
    g.box(x+.84*r*c,y+.84*r*s,z+.55*drum,.038*r,.032*r,.46*drum,a,limestone);
  }
  z+=drum;
  const rise=h-drum;
  if(spire){
    radial(g,x,y,z,[[1.04*r,0],[.31*r,rise*.62],[.35*r,rise*.65],[0,rise*.65]],paint,8,angle);
    for(let i=0;i<8;i++){
      const a=angle+i*Math.PI/4,c=r*Math.cos(a),s=r*Math.sin(a);
      g.beam([x+c*1.04,y+s*1.04,z],[x+c*.31,y+s*.31,z+rise*.62],.15,.15,gold);
    }
    z+=rise*.65;r*=.42;
  }
  const cap=rise*(spire?.29:.86);
  const profile=[[.78,0],[.99,.105],[1.09,.29],[1.01,.5],[.79,.65],[.42,.78],[.12,.91],[0,1]];
  if(!spire&&paint!==gold){
    // Offset successive enamel bands around the drum, keeping the ribs on the surface.
    const point=(i,j)=>{
      const [radius,t]=profile[j],a=angle+(i+j*.6)*Math.PI/12;
      return [x+r*radius*Math.cos(a),y+r*radius*Math.sin(a),z+cap*t];
    };
    for(let j=1;j<profile.length;j++)for(let i=0;i<24;i++){
      const colour=i%3===0?gold:i%3===1?paint:0x74b7b0;
      if(j===profile.length-1)g.tri(point(i,j-1),point(i+1,j-1),point(i,j),colour,k);
      else g.quad(point(i,j-1),point(i+1,j-1),point(i+1,j),point(i,j),colour,k);
    }
  }else radial(g,x,y,z,profile.map(([a,b])=>[a*r,b*cap]),gold,24,angle);
  for(let i=0;i<8;i++){
    const a=angle+i*Math.PI/4;
    const pos=([d,t])=>[x+Math.cos(a)*d*r,y+Math.sin(a)*d*r,z+t*cap];
    for(let j=1;j<profile.length;j++)g.beam(pos(profile[j-1]),pos(profile[j]),r*.032,r*.032,gold,k);
  }
  const finial=rise*(spire?.06:.14);
  g.box(x,y,z+cap+.42*finial,.07*r,.07*r,1.15*finial,angle,gold,k);
  g.box(x,y,z+cap+.61*finial,.65*finial,.07*r,.07*r,angle,gold,k);
}

export function templeRoof(g,ring,holes,box,top,height,wall,roof,landmark){
  buildRoof(g,ring,holes,top,box,'hipped',Math.min(box.d*.19,height*.24),roof,wall,{});
  const c=Math.cos(box.angle),s=Math.sin(box.angle);
  const tower=(u,v,r,h,paint,spire=false)=>{
    const x=box.x+c*u-s*v,y=box.y+s*u+c*v;
    if(inside(x,y,ring)&&!holes.some(t=>inside(x,y,t)))dome(g,x,y,top,r,h,box.angle,paint,wall,spire);
  };
  const r=Math.min(box.d*.165,height*.26),h=height;
  tower(0,0,r,h,landmark?0x377a83:gold,landmark);
  if(box.d>14&&height>8){
    for(const i of [-1,1])for(const j of [-1,1])
      tower(i*r*1.47,j*r*1.47,r*(landmark?.72:.56),h*.61,landmark?(i===j?0x3672ac:0x438574):gold);
    if(landmark)tower(-box.w*.358,0,r*.89,h*.78,gold);
  }
}

export function sanctuaryWall(g,e,{z,top,bottom,wall,face,low,main,doors,detailed}){
  const h=top-z,len=e.len,middle=len/2;
  const entry=face&&low&&len>2.6&&h>2.75&&(doors.length||main);
  const door=clamp(doors[0]?.u??middle,1.26,len-1.26);
  if(!detailed){
    g.panel(e,middle,0,(bottom+top)/2,len,top-bottom,wall,K.concrete);
    for(const f of [.06,.9,.978])g.wallBox(e,middle,.07,z+f*h,len+.08,.25,clamp(h*.034,.085,.36),limestone,K.concrete);
  }
  if(len<1.6||h<2.2)return;
  const n=Math.max(1,Math.floor(len/3.45)),bay=len/n;
  function arch(u,w,y,base,col,depth){
    const sill=y-base;
    g.panel(e,u,depth,y-sill/2,w,sill,col,K.concrete);
    for(let i=0;i<10;i++){
      const point=j=>e.at(u+w*.5*Math.cos(j*Math.PI/10),depth,y+w*.5*Math.sin(j*Math.PI/10));
      g.tri(e.at(u,depth,y),point(i),point(i+1),col,K.concrete);
      if(detailed)g.beam(point(i),point(i+1),.115,.128,limestone,K.concrete);
    }
    if(detailed)for(const d of [-1,1])g.wallBox(e,u+w*.5*d,depth,y-sill/2,.132,.16,sill,limestone,K.concrete);
  }
  for(let j=0;j<n;j++){
    const u=(j+.5)*bay,w=Math.min(1.7,bay*.46,h*.178);
    if(!detailed)g.wallBox(e,u-bay*.45,.09,z+h*.49,Math.min(.46,bay*.09),.28,h*.79,limestone,K.concrete);
    if(entry&&Math.abs(u-door)<1.17+w*.5)continue;
    if(!detailed)arch(u,w,z+h*.674,z+h*.33,0x354954,.052);
    else{
      // The window surround sits slightly forward of the long-range pane.
      arch(u,w,z+h*.674,z+h*.33,0x2d4248,.083);
      g.wallBox(e,u,.136,z+h*.517,.059,.071,h*.38,limestone);
      g.wallBox(e,u,.112,z+h*.33,w+.28,.29,.12,limestone);
    }
  }
  if(!entry)return;
  const height=Math.min(h*.61,2.49),w=Math.min(1.97,len*.57);
  arch(door,w,z+height,z+.08,0x593a29,detailed?.29:.21);
  if(detailed){
    g.wallBox(e,door,.34,z+height*.5,.063,.078,height,0x352723,K.wood);
    for(let i=0;i<2;i++)g.wallBox(e,door,.47,z+.045+i*.08,w+.63-.26*i,1.4-i*.38,.09,limestone,K.concrete);
    for(const s of [-1,1])g.wallBox(e,door+s*.14,.38,z+1.03,.055,.11,.41,gold,K.metal);
  }
}
