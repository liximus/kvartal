import {K,edge,random,seedOf,shade,clamp} from './geometry.js';
import {bench,bin} from './street.js';

// Plant on the rasterised lawn, after all driveways, paths and buildings
// are painted. Seeds belong to geographic 8 m cells, never to the camera.
const grass=[0x7d944b,0x809241,0x677c3d,0x596f37,0x938e43,0x93a95b];
const bush=[0x627d37,0x76853b,0x486736,0x5e7938,0x4c6f4a,0x708c49];
const flower=[0xe9a64d,0xc45c66,0xe1e0b0,0xc7a3d8,0xf4cb57];
function shadow(ctx,x,y,r){
  ctx.fillStyle='rgba(20,27,17,.23)';ctx.beginPath();ctx.ellipse(x,y,r,r*.79,0,0,Math.PI*2);ctx.fill();
}
function tussock(g,x,y,h,s,col,rng){
  const angle=rng()*Math.PI;
  const stalk=(a,c,height)=>{
    const dx=Math.cos(a)*s*.37,dy=Math.sin(a)*s*.37;
    const px=x+dy*.46,py=y-dx*.46;
    g.quad([x-dx,y-dy,h-.045],[x+dx,y+dy,h-.045],[px+dx,py+dy,h+height],[px-dx,py-dy,h+height],
        c,K.grass,undefined,.54,1,[.19,-.18,.88]);
  };
  stalk(angle,col,s*(.42+rng()*.49));stalk(angle+1.57,shade(col,1.08),s*.61);
  if(s>.18)stalk(angle+.73,shade(col,.94),s*.42);
}
function shrub(g,x,y,z,r,col,rng,flowers,ctx){
  shadow(ctx,x,y,r*.92);
  const a=rng()*.44;
  g.box(x,y,z+r*.39,r*1.32,r*1.08,r*.97,a,shade(col,.88),K.hedge,1);
  const n=5+Math.floor(r*2);
  for(let i=0;i<n;i++){
    const angle=i*2.39+a,d=r*(.27+rng()*.51);
    const px=x+Math.cos(angle)*d,py=y+Math.sin(angle)*d;
    const w=r*(.49+rng()*.627),top=r*(1.46-d/r*.876+rng()*.24);
    g.box(px,py,z+top-w*.48,w,w*.9,w,a,shade(col,.854+top/r*.197+rng()*.1),K.hedge,1);
    if(flowers&&i%2===0)g.box(px+.045,py,z+top+.03,.128,.13,.142,a,flowers,0,1);
  }
}

export function enrichGarden(g,tile,ground,b,pixels,ctx) {
  const box=tile.bounds_m,env=tile.environment,W=b.max_x-b.min_x;
  const rural=env.context==='rural';
  function lawn(x,y) {
    if(x<box.min_x||x>=box.max_x||y<box.min_y||y>=box.max_y)return false;
    const u=Math.floor((x-b.min_x)*512/W),v=Math.floor((b.max_y-y)*512/W);
    if(u<0||v<0||u>=512||v>=512)return false;
    const index=(u+512*v)*4,r=pixels[index],c=pixels[index+1],blue=pixels[index+2];
    return c>r+6 && c>blue+26 && c>51;
  }
  const clear=(x,y,r)=>lawn(x,y)&&lawn(x-r,y)&&lawn(x+r,y)&&lawn(x,y-r)&&lawn(x,y+r);
  const loX=Math.floor(Math.max(b.min_x,box.min_x)/8),hiX=Math.ceil(Math.min(b.max_x,box.max_x)/8);
  const loY=Math.floor(Math.max(b.min_y,box.min_y)/8),hiY=Math.ceil(Math.min(b.max_y,box.max_y)/8);
  for(let iy=loY;iy<hiY;iy++)for(let ix=loX;ix<hiX;ix++){
    const rng=random(seedOf('ground'+ix+'_'+iy));
    const rate=(.3+rng()**1.7)*(rural?37:23);
    const base=grass[Math.floor(rng()*grass.length)];
    for(let i=0;i<rate;i++){
      const x=ix*8+rng()*8,y=iy*8+rng()*8;
      if(!lawn(x,y))continue;
      const col=shade(base,.85+rng()*.34);
      const s=(.109+rng()*.165)*(rural?1.13:.85);
      const z=ground(x,y);
      tussock(g,x,y,z,s,col,rng);
      if(rng()<.13){
        const bloom=rng()<.17?flower[Math.floor(rng()*flower.length)]:null;
        for(let j=0;j<4;j++){
          const px=x+rng()*.83-.42,py=y+rng()*.83-.42;
          if(!lawn(px,py))continue;
          const h=ground(px,py);
          tussock(g,px,py,h,s*1.26,col,rng);
          if(bloom)g.box(px,py,h+s*.77,.079,.081,.065,0,bloom,0,1);
        }
      }
    }
    if(rng()<(rural?.39:.18)){
      const x=ix*8+rng()*8,y=iy*8+rng()*8;
      if(clear(x,y,1.45))shrub(g,x,y,ground(x,y),.51+rng()*.47,bush[Math.floor(rng()*6)],rng,null,ctx);
    }
  }
  for(const tree of env.trees){
    const x=tree.x_m,y=tree.y_m;
    if(x<b.min_x-2||y<b.min_y-2||x>b.max_x+2||y>b.max_y+2)continue;
    const rng=random(seedOf('shrub'+x+','+y));
    const n=rng()<(rural?.47:.29)?1+Math.floor(rng()*3):0;
    for(let j=0;j<n;j++){
      const a=rng()*Math.PI*2,d=.7+rng()*2,r=.41+rng()*.69;
      const px=x+Math.sin(a)*d,py=y+Math.cos(a)*d;
      if(clear(px,py,r))shrub(g,px,py,ground(px,py),r,bush[Math.floor(rng()*6)],rng,null,ctx);
    }
  }
  // Flower beds on either side of the entrance leave the actual approach clear.
  for(const house of tile.buildings) {
    const home=house.passport.archetype==='private_house';
    if(!home&&!['apartments','school','kindergarten','residential','dormitory'].includes(house.passport.building_type))continue;
    for(const door of house.entrances) {
      const [nx,ny]=door.normal_m,x=door.x_m,y=door.y_m;
      if(x<b.min_x-10||y<b.min_y-10||x>b.max_x+10||y>b.max_y+10)continue;
      const rng=random(seedOf('bed'+house.id+x+','+y));
      const a=Math.atan2(nx,-ny),col=bush[Math.floor(rng()*6)],bloom=flower[Math.floor(rng()*flower.length)];
      const ox=x+nx*1.86,oy=y+ny*1.86;
      let seated=home||env.street_furniture.some(p=>p.kind==='bench'&&Math.hypot(p.x-x,p.y-y)<10);
      for(const sign of [-1,1]){
        const px=ox-ny*sign*3.86,py=oy+nx*sign*3.86;
        if(!seated&&clear(px,py,.89)&&lawn(px-ny*1.27,py+nx*1.27)&&lawn(px+ny*1.27,py-nx*1.27)){
          bench(g,px,py,ground(px,py),a);
          const bx=px-ny*1.48*sign,by=py+nx*1.48*sign;
          if(clear(bx,by,.3))bin(g,bx,by,ground(bx,by));
          shadow(ctx,px,py,.87);seated=true;continue;
        }
        const count=3+Math.floor(rng()*5);
        for(let j=0;j<count;j++){
          const d=sign*(2.15+j*.9),qx=ox-ny*d,qy=oy+nx*d;
          if(!clear(qx,qy,.44))continue;
          shrub(g,qx,qy,ground(qx,qy),.38+rng()*.28,col,rng,rng()<.5?bloom:null,ctx);
        }
      }
    }
  }
}

