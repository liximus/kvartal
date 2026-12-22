import {K,clamp,seedOf} from './geometry.js';

const brands=[
  [/пят[её]рочк/i,'#b82e2d'],[/магнит/i,'#bd2432'],
  [/вкусвилл/i,'#147547'],[/ozon|озон/i,'#1353ce'],
  [/wildberries|вайлдберриз/i,'#902589'],[/сбер/i,'#116946'],
  [/перекр[её]сток/i,'#086653'],
];
function identity(name,cat){
  const brand=brands.find(([pattern])=>pattern.test(name));
  if(brand)return [brand[1],'brand'];
  if(cat==='pharmacy')return ['#126750','health'];
  if(/coffee|cafe|bakery|restaurant/.test(cat))return ['#473330','coffee'];
  if(/fast_food|pizza/.test(cat))return ['#832e21','food'];
  if(/market|convenience|food|greengrocer/.test(cat))return ['#254d42','grocer'];
  return [['#263b54','#654340','#2c5956','#353441','#6b4536'][seedOf(name)%5],'brand'];
}

// Work in the final sign's aspect ratio so the glyphs keep their proportions.
export function lettering(c,name,w,style){
  const symbol=style!=='brand'&&style!=='mall'&&w>235;
  const left=symbol?66:12,usable=w-left-12;
  if(symbol){
    c.save();c.translate(34,32);c.lineWidth=3.6;c.lineCap='round';c.lineJoin='round';
    if(style==='health'){
      c.fillRect(-5,-17,10,34);c.fillRect(-17,-5,34,10);
    }else if(style==='coffee'){
      c.beginPath();c.arc(-2,-2,12,0,Math.PI);c.closePath();c.stroke();
      c.beginPath();c.arc(12,1,4,-1.7,1.8);c.stroke();
      for(const x of [-6,2])c.fillRect(x,-14,3,7);
      c.fillRect(-16,14,30,3);
    }else if(style==='grocer'){
      c.beginPath();c.moveTo(-14,12);c.quadraticCurveTo(-16,-11,15,-16);
      c.quadraticCurveTo(16,16,-14,12);c.stroke();
      c.beginPath();c.moveTo(-15,15);c.lineTo(5,-5);c.stroke();
    }else{
      c.beginPath();c.arc(0,0,14,Math.PI,0);c.stroke();
      for(const y of [0,7,14])c.fillRect(-16,y,32,3);
    }
    c.globalAlpha=.38;c.fillRect(60-34,-16,1.7,32);c.restore();
  }
  const face=style==='coffee'?'Georgia,serif':'Arial,sans-serif';
  let text=style==='brand'?name:name.toUpperCase();
  c.font='bold 38px '+face;
  let lines=[text];
  if(c.measureText(text).width>usable*1.52&&text.includes(' ')){
    const parts=text.split(' ');let best=Infinity;
    for(let i=1;i<parts.length;i++){
      const pair=[parts.slice(0,i).join(' '),parts.slice(i).join(' ')];
      const size=Math.max(...pair.map(v=>c.measureText(v).width));
      if(size<best){best=size;lines=pair;}
    }
  }
  const size=Math.min(lines.length===2?24:40,38*usable/Math.max(1,...lines.map(s=>c.measureText(s).width)));
  c.font='bold '+size+'px '+face;
  lines.forEach((s,i)=>c.fillText(s,left+usable/2,34+(i-(lines.length-1)/2)*26));
}

export function signWidth(item,e){
  return Math.min(item.signWidth??6.6,clamp((item.name||'').length*.34+1.9,2.7,6.6),e.len-.38);
}
export function storefront(g,e,u,z,item,labels,height=3.5,ground,top=z+height){
  const name=item.name?.trim().replace(/\s+/g,' ');
  if(!labels||!name||height<2.35)return;
  const [bg,style]=identity(name,item.category||'');
  const w=signWidth(item,e);
  if(w<1.6)return;
  u=clamp(u,w/2+.18,e.len-w/2-.18);
  // The footprint centre can lie several metres below the pavement.
  const pavement=ground?Math.max(...[-.5,0,.5].map(k=>ground(...e.at(u+k*w,.55)))):z;
  const signH=clamp(w/8,.44,.68);
  const upper=Math.min(top-.14,clamp(z+height-.14,pavement+2.32+signH,pavement+3.2));
  if(upper-signH<pavement+1.94)return;
  const center=upper-signH/2;
  const uv=labels.get(name,bg,style==='coffee'?'#ffebc5':'#fffaf1','fascia',style,w/signH);
  if(!uv)return;
  g.wallBox(e,u,.105,center,w,.21,signH,0x293034,K.metal,8);
  g.panel(e,u,.215,center,w,signH,0xffffff,K.sign,uv);
}
