import {K,clamp,shade,cleanRing} from './geometry.js';
import {storefront,signWidth} from './storefront.js';

export function facadeType(p,sec){
  if(p.arch_class==='religious')return 'worship';
  if(['commercial','office'].includes(sec.part_use))return sec.height_m>24||sec.material==='glass'?'tower':'office';
  if(['retail','store','mall','supermarket'].includes(sec.part_use))return sec.height_m>8||sec.part_use==='mall'?'mall':'shop';
  const retail=p.arch_class==='retail'||['retail_commercial','shopping_centre'].includes(p.archetype);
  const business=['business','glass_modern'].includes(p.arch_class);
  const material=sec.material||p.wall_material||'';
  const tower=sec.height_m>=145&&!p.series&&!/panel|brick|кирп|панел/i.test(material)&&
    (business||p.arch_class==='modern_residential'||retail);
  if(tower||retail&&sec.height_m>=42&&(sec.levels||p.levels)>=9)return 'tower';
  if(retail)return p.archetype==='shopping_centre'||sec.height_m>8?'mall':'shop';
  if(business||sec.material==='glass'&&sec.height_m>14)return p.arch_class==='glass_modern'||
    /glass|стекл|mirror/i.test(material)||sec.height_m>=50?'tower':'office';
  return null;
}

function portal(g,e,u,z,w,h,trim){
  const n=Math.max(2,Math.round(w/1.44));
  g.wallBox(e,u,.12,z+h/2,w,.28,h,0x26373e,K.metal,10);
  g.panel(e,u,.27,z+h/2,w,h,0x597883,K.storePane,[0,0,n,1]);
  for(let i=1;i<n;i++)g.wallBox(e,u-w/2+w*i/n,.29,z+h/2,.081,.09,h,trim,K.metal);
  g.wallBox(e,u,.36,z+1.23,2.4,.15,2.46,0x30414d,K.metal,8);
  for(const s of [-1,1]){
    g.panel(e,u+s*.58,.455,z+1.23,1.05,2.23,0x375364,K.pane);
    g.wallBox(e,u+s*.16,.52,z+1.15,.048,.12,.87,0xebe8dc,K.metal);
  }
  g.wallBox(e,u,.84,z+h-.08,w+.26,1.96,.21,trim,K.metal);
  g.wallBox(e,u,1.74,z+h-.201,w,.09,.04,0xfff0cc,K.light);
  g.wallBox(e,u,.83,z+.05,w+.12,1.8,.12,0xa7a6a0,K.concrete);
}

const glassColors=[0x476778,0x607880,0x485d70,0x567985,0x586579,0x3f6474];
export function commercialWall(g,e,info){
  const {style,seed,z,top,bottom,wall,accent,floors,low,face,detailed,doors,shops,name,main,labels,observed}=info;
  const len=e.len,h=top-z,u=len/2,tower=style==='tower',office=style==='office',mall=style==='mall';
  const metal=shade(wall,.65),glass=observed?wall:glassColors[seed%glassColors.length];
  const entry=face&&low&&h>=3.55&&len>4.5&&(doors.length||main);
  const portalW=Math.min(len-.85,mall?12:6.4),portalH=clamp(h*.38,3.15,5.4);
  const center=clamp(doors[0]?.u??u,portalW/2+.24,len-portalW/2-.24);
  if(!detailed){
    if(low)g.panel(e,u,0,(bottom+z)/2,len,z-bottom,metal,K.concrete);
    if(tower){
      // Curtain wall spans the full surveyed section, including small facets
      // along circular towers. Horizontal joints follow its actual storeys.
      const cols=Math.max(1,Math.round(len/(1.37+.11*(seed%4))));
      g.panel(e,u,0,z+h/2,len,h,glass,K.curtain,[0,0,cols,floors],.83,1);
      g.panel(e,u,.032,top-.24,len,.48,shade(glass,1.34),K.metal);
      if(h>60)g.panel(e,u,.052,top-.54,len,.112,0xa3d7fa,K.light);
      return;
    }
    g.panel(e,u,0,z+h/2,len,h,wall,K.concrete,undefined,.79,1);
    g.panel(e,u,.025,top-.22,len,.44,metal,K.metal);
    if(office){
      if(len>1.3)for(let f=0;f<floors;f++){
        const step=h/floors;
        g.panel(e,u,.025,z+(f+.54)*step,len-.48,step*.59,glass,K.curtain,[0,0,Math.ceil(len/1.6),1]);
      }
    }else if(len>1.15){
      const bays=Math.ceil(len/(mall?6:3.2));
      for(let j=0;j<bays;j++){
        const w=len/bays,c=(j+.5)*w;
        g.panel(e,c,.016,z+h*.5,w-.047,h-.14,shade(wall,[.99,.91,1.05,.96][(j+seed)%4]),K.metal);
      }
      const strip=Math.min(4.6,h*.51);
      if(face&&(main||doors.length||shops.length)&&len>4.5){
        g.panel(e,u,.048,z+.22+strip*.5,len-.42,strip,0x496570,K.curtain,[0,0,Math.ceil(len/1.52),1]);
      }
      g.panel(e,u,.078,top-h*.104,len,clamp(h*.065,.16,1.25),accent,K.metal);
      if(mall&&h>8)g.panel(e,u,.041,z+strip+.48,len,.26,metal,K.metal);
    }
    return;
  }
  if(len>1){
    g.wallBox(e,u,.036,top-.07,len+.07,.23,.17,metal,K.metal,2);
    if(tower&&len>5&&seed%3===0){
      const n=Math.ceil(len/5.5);
      for(let j=0;j<n;j++)g.wallBox(e,j*len/n,.059,z+h/2,.126,.25,h,shade(glass,1.4),K.metal);
    }
  }
  if(!face||!low||h<2.35)return;
  if(mall&&main&&name&&len>5&&h>6){
    const text=name.replace(/^(?:торгов(?:ый|о-развлекательный) (?:центр|комплекс)|т[рк]?ц|трк)\s+/i,'').replace(/[«»"]/g,'').trim();
    const w=Math.min(len-.74,clamp(text.length*.84+2.7,5.3,17)),size=Math.min(w/6,h*.175);
    const uv=labels?.get(text,'#273339','#fff4d9','fascia','mall',w/size);
    if(uv){
      const sign=clamp(center,w/2+.24,len-w/2-.24);
      g.wallBox(e,sign,.17,z+h*.723,w,.22,size,metal,K.metal,8);
      g.panel(e,sign,.28,z+h*.723,w,size,0xffffff,K.sign,uv);
    }
  }
  const shop=style==='shop';
  if(entry&&(!shop||!shops.length&&!name))portal(g,e,center,z,portalW,portalH,metal);
  if(shop&&main&&!shops.length&&name)storefront(g,e,center,z,{name},labels,h,info.ground,top);
  for(const v of shops){
    if(entry&&!shop&&Math.abs(v.u-center)<(portalW+signWidth(v.item,e))*.5+.32)continue;
    storefront(g,e,v.u,z,v.item,labels,h,info.ground,top);
  }
}

// Some glass towers are surveyed as a stack of rotated slices. Only join
// consecutive, near-congruent quadrilaterals turning about the same centre.
export function twistedSections(sections,passport){
  const joins=new Map();
  if(sections.length<4)return joins;
  const slices=[];
  for(const s of sections){
    if(facadeType(passport,s)!=='tower'||s.holes_m?.length||s.passage_base||
       s.roof_shape&&s.roof_shape!=='flat'||s.height_m<2)continue;
    const ring=cleanRing(s.footprint_m);
    if(ring.length!==4)continue;
    const x=ring.reduce((sum,p)=>sum+p[0],0)/4,y=ring.reduce((sum,p)=>sum+p[1],0)/4;
    slices.push({s,ring,x,y,r:Math.hypot(ring[0][0]-x,ring[0][1]-y)});
  }
  slices.sort((a,b)=>a.s.base_m-b.s.base_m);
  let chain=[],lastTurn=0;
  const flush=()=>{
    if(chain.length>=3)for(const pair of chain)joins.set(pair.s,pair.next);
    chain=[];lastTurn=0;
  };
  for(let i=1;i<slices.length;i++){
    const a=slices[i-1],b=slices[i];
    if(Math.abs(a.s.base_m+a.s.height_m-b.s.base_m)>.06||Math.hypot(b.x-a.x,b.y-a.y)>.07*a.r||
       Math.abs(b.r-a.r)>.08*a.r){flush();continue;}
    const dist=p=>Math.hypot(p[0]-a.ring[0][0],p[1]-a.ring[0][1]);
    const shift=b.ring.indexOf(b.ring.reduce((p,q)=>dist(p)<dist(q)?p:q));
    const next=a.ring.map((_,j)=>b.ring[(j+shift)%4]);
    const angles=next.map(([x,y],j)=>{
      const u=a.ring[j][0]-a.x,v=a.ring[j][1]-a.y;
      return Math.atan2(u*(y-b.y)-v*(x-b.x),u*(x-b.x)+v*(y-b.y));
    });
    const turn=angles[0];
    if(Math.abs(turn)<.034||Math.abs(turn)>.33||angles.some(t=>Math.abs(t-turn)>.073)){
      flush();continue;
    }
    if(lastTurn*turn<0)flush();
    chain.push({s:a.s,next});lastTurn=turn;
  }
  flush();
  return joins;
}

export function slopedGlass(g,ring,next,z,top,floors,col){
  const steps=clamp(floors,3,12);
  for(let i=0;i<4;i++){
    const j=(i+1)%4;
    const n=Math.max(1,Math.round(Math.hypot(ring[i][0]-ring[j][0],ring[i][1]-ring[j][1])/1.5));
    const at=(k,t)=>[ring[k][0]+t*(next[k][0]-ring[k][0]),ring[k][1]+t*(next[k][1]-ring[k][1]),z+(top-z)*t];
    for(let k=0;k<steps;k++){
      const a=k/steps,b=(k+1)/steps;
      g.quad(at(i,a),at(j,a),at(j,b),at(i,b),col,K.curtain,[0,a*floors,n,b*floors]);
    }
  }
}
