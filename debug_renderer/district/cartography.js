import {inside} from './geometry.js';

// The 3D tiles and the lightweight overview endpoint share this index format.
// A tap in a courtyard should select the ground, even inside a large perimeter.
export function houseAt(tiles,x,y){
  for(const t of tiles){
    if(!t.houses)continue;
    for(let i=0;i<t.b.length;i++){
      const house=t.houses[i];
      if(!house||!inside(x,y,t.b[i]))continue;
      const [x_m,y_m,address,name,buildingId,holes]=house;
      if(holes?.some(h=>inside(x,y,h)))continue;
      return {x_m,y_m,buildingId,address,name:name||address||'Здание',kind:name||!address?'Здание':'Дом'};
    }
  }
  return null;
}

export function sameHouse(h,p){
  if(!h||!p||p.outside)return false;
  if(p.buildingId!=null)return h[4]===p.buildingId;
  return ['Дом','Здание','Адрес'].includes(p.kind)&&Math.abs(h[0]-p.x_m)<.6&&Math.abs(h[1]-p.y_m)<.6;
}

// Label priority is determined by draw order. Test measured bounding boxes,
// including halos and rotation, against markers, UI and earlier labels.
export class LabelSpace {
  constructor(width,height){
    this.width=width;this.height=height;this.cells=new Map();this.names=new Map();
  }
  reserve(x,y,width,height,angle=0,force=false){
    const c=Math.abs(Math.cos(angle)),s=Math.abs(Math.sin(angle));
    const a=width*c*.5+height*s*.5+3,b=height*c*.5+width*s*.5+2;
    const rect={l:x-a,r:x+a,t:y-b,b:y+b};
    if(!force&&(rect.l<3||rect.r>this.width-3||rect.t<3||rect.b>this.height-3))return false;
    const buckets=[];
    for(let j=Math.floor(rect.t/32);j<=Math.floor(rect.b/32);j++){
      for(let i=Math.floor(rect.l/80);i<=Math.floor(rect.r/80);i++){
        const key=i+':'+j;
        if(!this.cells.has(key))this.cells.set(key,[]);
        const list=this.cells.get(key);
        if(!force&&list.some(o=>o.l<rect.r&&o.r>rect.l&&o.t<rect.b&&o.b>rect.t))return false;
        buckets.push(list);
      }
    }
    for(const list of buckets)list.push(rect);
    return true;
  }
  draw(ctx,text,x,y,size,color,angle=0,repeat=0){
    if(!text||x<=0||x>=this.width||y<=0||y>=this.height)return false;
    const key=text.toLocaleLowerCase('ru').replace(/^метро · /,'');
    if(repeat&&this.names.get(key)?.some(pt=>Math.hypot(pt[0]-x,pt[1]-y)<repeat))return false;
    ctx.font='620 '+size+'px Adwaita, sans-serif';
    if(!this.reserve(x,y,ctx.measureText(text).width+5,size+3,angle))return false;
    if(repeat){
      if(!this.names.has(key))this.names.set(key,[]);
      this.names.get(key).push([x,y]);
    }
    ctx.save();ctx.translate(x,y);ctx.rotate(angle);
    ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.strokeStyle='#112334f5';ctx.lineWidth=3.5;ctx.lineJoin='round';ctx.strokeText(text,0,0);
    ctx.fillStyle=color;ctx.fillText(text,0,0);ctx.restore();
    return true;
  }
}

export function roadLabels(space,c,tiles,u,v){
  const roads=[];
  for(const t of tiles)for(const [line,width,name] of t.r){
    if(!name||width<4.8||line.length<2)continue;
    let best;
    for(let i=1;i<line.length;i++){
      const a=line[i-1],b=line[i];
      const x=u((a[0]+b[0])*.5),y=v((a[1]+b[1])*.5);
      if(x<40||x>space.width-40||y<16||y>space.height-16)continue;
      const dx=b[0]-a[0],dy=a[1]-b[1],length=Math.hypot(dx,dy);
      if(!best||length>best.length)best={x,y,angle:Math.atan2(dy,dx),name,width,length};
    }
    if(best)roads.push(best);
  }
  roads.sort((a,b)=>b.width-a.width||b.length-a.length);
  for(const {x,y,angle,name,width} of roads){
    const a=Math.abs(angle)>Math.PI/2?angle-Math.sign(angle)*Math.PI:angle;
    space.draw(c,name,x,y,width>9?13:12,'#f2eee5',Math.abs(a)>1.24?0:a,410);
  }
}
