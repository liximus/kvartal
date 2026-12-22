import {storefront,signWidth} from './storefront.js';
import {templeRoof,sanctuaryWall} from './temple.js';
import {commercialWall,facadeType,twistedSections,slopedGlass} from './facades.js';
import {K,area,clamp,edge,closest,cleanRing,seedOf,random,shade,inside} from './geometry.js';
import {balconyFinish} from './palette.js';
import {axes,roof,rooftopDetails,roofAxes} from './roofs.js';
import {seriesProfile,hasBalconyInBay,hasErkerInBay} from './series.js';

const styles = {
  panel_soviet:K.panel, block_soviet:K.block, modern_residential:K.modern, glass_modern:K.glass,
  brick_soviet:K.brick, brick_historic:K.heritage, transport_hub:K.glass, civic:K.civic,
  lowrise:K.siding, industrial_service:K.workshop, utility:K.workshop, religious:K.heritage,
};

function material(p,sec){
  const mat=(sec.material||p.wall_material||'').toLowerCase();
  if(p.archetype==='retail_commercial')return K.shop;
  if(p.archetype==='stalinka_brick')return K.stucco;
  if(['glass_modern','transport_hub','brick_historic','civic','panel_soviet','block_soviet','modern_residential'].includes(p.arch_class))return styles[p.arch_class];
  if(mat==='wood'||mat.includes('дерев'))return K.siding;
  if(mat==='brick'||mat.includes('кирпич'))return K.brick;
  if(mat==='plaster'||mat==='stone')return K.stucco;
  if(mat.includes('metal')||mat==='steel')return K.sheetWall;
  return styles[p.arch_class]||K.stucco;
}
function windowWidth(k){
  if(k===K.glass)return .9;
  if(k===K.heritage)return .39;
  if(k===K.civic||k===K.shop)return .64;
  if(k===K.workshop||k===K.sheetWall)return .51;
  if(k===K.siding)return .45;
  return .49;
}

function bayLayout(k,ratio,bay,height){
  // Quantise only the measured ratio, not the bay count or floor spacing.
  let material=k,scale=1;
  if(ratio && k>=K.brick && k<=K.block && k!==K.glass && k!==K.workshop && bay>0){
    const high=height*(k===K.heritage?.591:.533);
    const target=ratio*high/bay;
    const variant=clamp(Math.round((target/windowWidth(k)-.68)/.09),0,7);
    material=40+variant*10+(k-2);
    scale=.68+.09*variant;
  }
  return {material,ratio:windowWidth(k)*scale};
}

function juliet(g,e,u,z,bay,h,tint){
  const w=Math.min(2.65,bay*.83), d=.84, iron=tint||0x36403f;
  g.wallBox(e,u,d*.48,z,w+.22,d+.14,.18,0xcac1ab,K.concrete);
  for(const s of [-1,1]){
    const x=u+s*w*.5;
    g.wallBox(e,x,d*.5,z+.58,.052,d,1.04,iron,K.metal);
    g.beam(e.at(u+s*w*.31,0,z-.53),e.at(u+s*w*.31,d*.84,z-.08),.135,.145,0xb1a78f,K.concrete);
  }
  for(const y of [.23,.93,1.1])g.wallBox(e,u,d,z+y,w+.1,.082,.068,iron,K.metal);
  for(let j=0;j<=12;j++)g.panel(e,u+w*(j/12-.5),d,z+.59,.04,1.,iron,K.metal);
  g.panel(e,u,.09,z+h*.38,.98,h*.75,0x4e5e62,K.litPane,[0,0,2,2]);
}

function drawErker(g,e,u,z,top,bay,h,floors,wall,trim,kind,compact){
  // Characteristic Russian panel bay window (P-44T trapezoid / P-44 triangle / P-46M box).
  const w=Math.min(bay*.88,2.85), d=kind==='triangle'?.62:.72;
  const startZ=floors>1?z+h*.12:z, height=top-startZ-.18;
  if(height<2.2)return;
  const hw=w*.5, fw=kind==='triangle'?.28:kind==='trapezoid'?w*.52:w;
  const hfw=fw*.5;
  const pL0=e.at(u-hw,0,startZ), pL1=e.at(u-hw,0,startZ+height);
  const pR0=e.at(u+hw,0,startZ), pR1=e.at(u+hw,0,startZ+height);
  const fL0=e.at(u-hfw,d,startZ), fL1=e.at(u-hfw,d,startZ+height);
  const fR0=e.at(u+hfw,d,startZ), fR1=e.at(u+hfw,d,startZ+height);
  const sideCol=shade(wall,.92), frontCol=shade(wall,1.02);
  // Left & right angled (or straight) facets + front face + top/bottom caps
  g.quad(pL0,fL0,fL1,pL1,sideCol,K.panel);
  g.quad(fR0,pR0,pR1,fR1,sideCol,K.panel);
  if(fw>.2)g.quad(fL0,fR0,fR1,fL1,frontCol,K.panel);
  g.quad(pL1,fL1,fR1,pR1,shade(trim,.88),K.concrete);
  g.quad(pL0,pR0,fR0,fL0,shade(wall,.72),K.concrete);
  // Glazed windows on the bay window facets for each floor
  const step=compact?2:1;
  for(let f=0;f<floors;f+=step){
    const fz=z+h*f+h*.54, wh=h*.52;
    if(fz-wh*.5<startZ||fz+wh*.5>startZ+height)continue;
    if(fw>.6){
      g.panel(e,u,d+.025,fz,fw*.76,wh,0x4a5e68,K.litPane,[0,f,2,f+1]);
    }
    if(kind!=='box'){
      // Angled side window panes
      const l0=e.at(u-(hw+hfw)*.5-.18,d*.22,fz-wh*.5), l1=e.at(u-(hw+hfw)*.5+.18,d*.78,fz-wh*.5);
      const l2=e.at(u-(hw+hfw)*.5+.18,d*.78,fz+wh*.5), l3=e.at(u-(hw+hfw)*.5-.18,d*.22,fz+wh*.5);
      g.quad(l0,l1,l2,l3,0x445761,K.litPane,[0,f,1,f+1]);
      const r0=e.at(u+(hw+hfw)*.5-.18,d*.78,fz-wh*.5), r1=e.at(u+(hw+hfw)*.5+.18,d*.22,fz-wh*.5);
      const r2=e.at(u+(hw+hfw)*.5+.18,d*.22,fz+wh*.5), r3=e.at(u+(hw+hfw)*.5-.18,d*.78,fz+wh*.5);
      g.quad(r0,r1,r2,r3,0x445761,K.litPane,[0,f,1,f+1]);
    }
  }
}

function drawStairwell(g,e,u,z,top,h,floors,wall,trim,style,bay=0,upperCol=0,splitFloor=0){
  // Vertical stairwell glazing above residential/civic entrances:
  // 'ribbon' = full-height glass strip (II-49, P-44, II-68, block towers)
  // 'shifted' = half-floor offset landing windows (Khrushchevka, brick towers, Stalinka)
  if(floors<2||style==='none')return;
  const startZ=Math.max(z+2.75,z+h*1.02), span=top-startZ-.32;
  if(span<1.4)return;
  const coverW=Math.min(Math.max(bay*.92,1.95),e.len-.16);
  const paintCover=(z0,z1,col)=>{
    if(z1-z0<.05)return;
    g.panel(e,u,.022,(z0+z1)*.5,coverW,z1-z0,col,K.concrete);
  };
  const coverZ0=z+h, coverZ1=top-.26;
  if(coverZ1>coverZ0){
    const splitZ=upperCol&&splitFloor>1?z+h*splitFloor:0;
    if(splitZ>coverZ0&&splitZ<coverZ1){
      paintCover(coverZ0,splitZ,wall);
      paintCover(splitZ,coverZ1,upperCol);
    }else{
      paintCover(coverZ0,coverZ1,splitZ&&splitZ<=coverZ0?upperCol:wall);
    }
  }
  if(style==='ribbon'||style==='modern_strip'){
    const w=Math.min(style==='modern_strip'?1.62:1.38,coverW-.24);
    const frameCol=style==='modern_strip'?0x363d44:trim;
    // Slight concrete recess backing + tall vertical glazing ribbon
    g.wallBox(e,u,.055,startZ+span*.5,w+.22,.14,span+.08,frameCol,K.concrete,2);
    g.panel(e,u,.13,startZ+span*.5,w,span,0x4c626d,K.litPane,[0,0,2,Math.max(2,floors-1)]);
    for(let f=1;f<floors;f++){
      const fz=z+h*f;
      if(fz>startZ+.25&&fz<top-.35)g.wallBox(e,u,.135,fz,w+.1,.06,.16,frameCol,K.concrete);
    }
  }else if(style==='shifted'){
    const w=Math.min(1.24,coverW-.42);
    const winH=Math.min(h*.48,1.72);
    for(let f=1;f<floors;f++){
      const fz=z+h*(f+.50);
      if(fz-winH*.5<startZ+.12||fz+winH*.5>top-.58)continue;
      g.panel(e,u,.045,fz,w,winH,0x495b63,K.litPane,[0,f,2,f+1]);
      g.wallBox(e,u,.082,fz-winH*.5-.04,w+.18,.18,.08,trim,K.concrete,2);
      g.wallBox(e,u,.072,fz+winH*.5+.05,w+.18,.14,.10,trim,K.concrete,2);
    }
  }
}

function drawBalcony(g,e,u,z,bay,h,accent,rng,loggia,glazed,compact,balconyColor,panoramic=false){
  const w=Math.min(bay*.91,loggia?3.5:2.86), d=loggia?1.18:.93;
  const metal=0x505956,frame=panoramic?0x3a4046:(rng()<.22?0x8e7967:0xd9d7cb);

  const c=balconyColor||accent;
  // Recess shadow behind the leading edge and the sill above the cladding.
  const fascia=shade(c,.74);
  if(panoramic){
    // Modern floor-to-ceiling glazed loggia with slim dark mullions
    const l=u-w*.5,r=u+w*.5;
    g.panel(e,u,d,z+h*.5,w,h-.06,0x425663,K.litPane,[0,Math.floor(z),3,Math.floor(z)+1]);
    g.panel(e,u,d+.014,z+.06,w+.06,.14,frame,K.metal);
    g.panel(e,u,d+.014,z+1.05,w+.02,.07,frame,K.metal);
    g.quad(e.at(l,d,z),e.at(l,0,z),e.at(l,0,z+h),e.at(l,d,z+h),shade(c,.85),K.concrete);
    g.quad(e.at(r,0,z),e.at(r,d,z),e.at(r,d,z+h),e.at(r,0,z+h),shade(c,.85),K.concrete);
    return;
  }
  if(compact){
    const l=u-w*.5,r=u+w*.5;
    const end=glazed||loggia?h:1.04;
    // The upper floors retain the silhouette and recess. Omit hidden interiors
    // and bake the mullions into the glazing instead of thousands of strips.
    g.panel(e,u,d,z+.54,w,1.08,c,K.corrugated,undefined,.79,1);
    g.panel(e,u,d+.012,z+.07,w+.045,.14,0xa7a59c,K.concrete);
    g.quad(e.at(l,0,z),e.at(r,0,z),e.at(r,d,z),e.at(l,d,z),0x6e6c63,K.concrete);
    g.quad(e.at(l,d,z),e.at(l,0,z),e.at(l,0,z+end),e.at(l,d,z+end),c,K.concrete);
    g.quad(e.at(r,0,z),e.at(r,d,z),e.at(r,d,z+end),e.at(r,0,z+end),c,K.concrete);
    if(glazed)g.panel(e,u,d,z+(h+1.08)*.5,w,h-1.08,0x465964,K.litPane,[0,Math.floor(z),3,Math.floor(z)+1]);
    return;
  }
  g.wallBox(e,u,d*.48,z,w+.14,d+.12,.17,0x938f86,K.concrete,2);
  g.wallBox(e,u,d,z+.59,w,.11,.99,c,K.corrugated,2);
  g.wallBox(e,u,d+.025,z+1.1,w+.1,.17,.078,metal,0,2);
  g.panel(e,u,d+.061,z+.98,w,.14,fascia);
  if(!glazed)g.panel(e,u,.016,z+.72,w-.11,1.4,0x4c4942,K.concrete);
  for(const s of [-1,1]){
    const tall=loggia||glazed;
    const rise=tall?h-.04:1.04;
    g.wallBox(e,u+s*(w*.5-.045),d*.48,z+rise*.5,.1,d,rise,loggia?shade(c,.9):c,K.concrete,2);
  }
  if(glazed) {
    g.panel(e,u,d-.017,z+h*.5+.52,w-.13,h-1.11,0x52636c,K.litPane,[0,Math.floor(z),3,Math.floor(z)+1]);
    for(const offset of [-.47,-.16,.16,.47])g.panel(e,u+w*offset,d+.085,z+(h+1.05)*.5,.08,h-1.05,frame);
    g.wallBox(e,u,d,z+h-.035,w+.15,.23,.13,frame,0,2);
  }else if(!loggia) {
    for(let i=1;i<6;i++)g.panel(e,u+w*(i/6-.5),d+.061,z+.61,.036,.86,metal);
  }
}

function frontDoor(g,e,u,z,floor,ground,ent,accent,p,rng,labels,portalStyle='visor') {
  const home=p.archetype==='private_house', commercial=p.archetype==='retail_commercial';
  const civic=portalStyle==='civic_portico', modern=portalStyle==='modern_lobby', classic=portalStyle==='classic';
  const w=home?1.09:civic?2.8:modern?2.25:commercial?2.16:1.69;
  const h=Math.min(floor-.13,home?2.26:civic?2.75:2.5);
  const foot=ground(...e.at(u,.7)), bottom=foot+clamp(z-foot+.06,.11,.44);
  const color=home?0x734730:modern?0x323b42:civic?0x3f4c54:commercial?0x344c51:[0x344239,0x47535a,0x613c31,0x33505c][Math.floor(rng()*4)];
  const step=Math.min(10, Math.max(1,Math.ceil((bottom-foot)/.16)));
  for(let i=0;i<step;i++){
    const length=(civic?1.55:1.04)+(step-1-i)*.29, height=(bottom-foot)*(i+1)/step+.14;
    g.wallBox(e,u,length*.5,foot-.14+height*.5,w+(civic?1.6:.95),length,height,0xaaa59b,K.concrete,3);
  }
  g.wallBox(e,u,.12,bottom+h*.5,w+.36,.34,h+.18,0x4e4b46,K.concrete,3);
  g.panel(e,u,.3,bottom+h*.5,w,h,color,K.metal);
  g.panel(e,u,.317,bottom+h*.52,.032,h*.94,0x22292c);
  if(home||commercial||civic||modern)g.panel(e,u,.32,bottom+h*.62,w*.78,h*(modern||civic?.68:.44),0x5d7172,K.pane,[0,0,civic?3:2,1]);
  g.panel(e,u-.16,.335,bottom+.98,.047,.45,0xc0b29c);
  if(!civic){
    g.wallBox(e,u+w*.52,.36,bottom+1.36,.18,.13,.36,0x272b2e,0,2);
    g.panel(e,u+w*.52,.435,bottom+1.44,.086,.055,0x83a983,K.light);
  }
  const canopyD=civic?2.45:portalStyle==='soviet_box'?2.05:1.8;
  const canopyW=w+(civic?2.2:1.42);
  g.wallBox(e,u,canopyD*.45,bottom+h+.12,canopyW,canopyD,civic?.28:.19,home?accent:modern?0x3a4046:0x88887c,K.metal,2);
  g.wallBox(e,u,.47,bottom+h-.03,.51,.21,.08,0xffd69a,K.lamp);
  if(portalStyle==='soviet_box'){
    // Concrete side cheek walls of a classic Soviet panel entrance vestibule
    for(const sign of [-1,1]){
      const sx=u+sign*(w*.5+.42);
      g.wallBox(e,sx,.76,(bottom+h+foot)*.5,.18,1.52,bottom+h-foot+.08,0xb8b5ac,K.concrete,2);
    }
  }else if(civic){
    // Grand flanking concrete columns for schools & civic buildings
    for(const sign of [-1,1]){
      const sx=u+sign*(canopyW*.5-.26);
      g.wallBox(e,sx,canopyD*.8,(bottom+h+foot)*.5,.36,.36,bottom+h-foot+.1,0xd8d3c6,K.concrete,2);
    }
  }else if(classic){
    // Stalinka / historic pilastered portal & pediment
    for(const sign of [-1,1]){
      g.wallBox(e,u+sign*(w*.5+.26),.16,bottom+h*.5,.28,.32,h+.24,0xd9d2c0,K.concrete,2);
    }
    g.wallBox(e,u,.22,bottom+h+.26,w+1.05,.44,.22,0xdfd8c7,K.concrete,2);
  }else{
    for(const sign of [-1,1]){
      g.beam(e.at(u+sign*(w*.5+.29),.14,bottom+h-.55),e.at(u+sign*(w*.5+.29),1.18,bottom+h+.04),.073,.078,0x4f5652);
    }
  }
  if(step>2) {
    for(const sign of [-1,1]){
      const o=u+sign*(w/2+.39);
      const a=e.at(o,.95,bottom+.78),b=e.at(o,1.04+(step-1)*.29,foot+.92);
      g.beam(a,b,.064,.071,0x555a57);
      for(const pt of [a,b])g.box(pt[0],pt[1],pt[2]-.425,.051,.051,.85,0,0x555a57);
    }
  }
  if(home) {
    // Timber porch with cross rails. Its landing is tied to the sampled terrain.
    for(const sign of [-1,1]){
      const x=u+sign*(w*.5+.51);
      g.wallBox(e,x,1.37,(bottom+h+foot+.07)*.5,.125,.125,bottom+h-foot+.07,0xd4cbb2,K.wood,1);
      g.wallBox(e,x,.78,bottom+.75,.12,1.14,.095,0xdfd5c1,K.wood);
      for(const s of [-1,1])g.beam(e.at(x,.21,bottom+.43+s*.29),e.at(x,1.31,bottom+.43-s*.29),.058,.061,0xb6a98f,K.wood);
    }
    g.wallBox(e,u,1.63,bottom+h+.08,w+1.55,.14,.18,0xd2c6af,K.wood,2);
  }
  if(ent.number&&labels&&!home&&!civic){
    const uv=labels.get('Подъезд '+String(ent.number).slice(0,7),'#234c71','#f4f4ed');
    if(uv)g.panel(e,u,.31,bottom+h-.25,w*.65,.26,0xffffff,K.sign,uv);
  }
}

function dress(g,e,info) {
  const {p,profile,labels,ground,rng,top,z,n,floors,h,wall,trim,accent,base,doors,shops,k,meta,plinth,home,face,low,heritage,address,garageFace,width,shutters,isEndFace,pitched}=info;
  const length=e.len;
  if(length<.7)return;
  const full=length>4.5;
  const bay=length/Math.max(1,n);
  const main=p.arch_class==='panel_soviet'||p.arch_class==='modern_residential'||p.arch_class==='block_soviet';
  const balconyCapable = p.balconies!=='none' && profile.balconyMode!=='none' && floors>=3 && length>10.9 && face;
  const loggia=p.balconies==='loggia'||profile.balconyMode.includes('loggia');
  const panoramic=profile.balconyMode==='panoramic_loggia';
  const allowBal=balconyCapable && (meta?.pano_matched ? meta.has_balconies : (length>16 || profile.balconyMode==='corner_loggia'));
  const selected=new Set((meta?.balcony_cols_frac||[]).map(u=>clamp(Math.floor(u*n),0,n-1)));
  const stylePhase=Math.floor(rng()*3);
  const occupied=(x,margin)=>doors.some(d=>Math.abs(x-d.u)<margin) || shops.some(v=>Math.abs(x-v.u)<3.15);
  const expanded=heritage||p.archetype==='stalinka_brick';
  const isCivic=profile.id==='civic_school', isInd=profile.id==='industrial';
  if(full&&expanded) {
    g.wallBox(e,length*.5,.135,top-.24,length+.28,.38,.17,trim,K.concrete,2);
    g.wallBox(e,length*.5,.065,top-.56,length+.15,.25,.09,trim,K.concrete,2);
    // Stalinka / historic cornice modillion brackets along main facades
    if(face&&length>8){
      const bCount=Math.min(28,Math.floor(length/1.8));
      for(let bi=0;bi<bCount;bi++){
        const bu=(bi+.5)*length/bCount;
        g.wallBox(e,bu,.11,top-.40,.18,.22,.19,shade(trim,.92),K.concrete,2);
      }
    }
    if(floors>=3)for(const f of new Set([1,floors-1])) {
      g.wallBox(e,length*.5,.085,z+h*f-.055,length+.19,.32,.17,trim,K.concrete,2);
      g.wallBox(e,length*.5,.068,z+h*f+.165,length+.02,.18,.066,shade(trim,.95),K.concrete,2);
    }
    // Rusticated ground-floor horizontal grooves for Stalinkas & historic buildings
    if(profile.rusticatedBase&&low&&face&&h>=2.8){
      for(let r=1;r<=3;r++){
        const rz=z+plinth+(h-plinth)*r/4;
        g.panel(e,length*.5,.028,rz,length-.2,.06,shade(base,.78),K.concrete);
      }
    }
    for(const u of [.22,length-.22]){
      g.wallBox(e,u,.088,(top+z)*.5,.36,.25,top-z,shade(trim,.86),K.concrete,3);
      if(floors<8)for(let f=0;f<floors;f++)g.wallBox(e,u,.1,z+h*(f+.88),.51,.3,.18,trim,K.concrete,2);
    }
  }
  // P-44T / P-44K characteristic sloped terracotta attic crown around flat roof perimeter
  if(profile.pitchedCrown&&!pitched&&full&&face){
    const crownH=1.15, inset=.42;
    const col=profile.parapetColor||0xa95c46;
    g.quad(e.at(0,.12,top),e.at(length,.12,top),e.at(length,-inset,top+crownH),e.at(0,-inset,top+crownH),col,K.roof);
  }
  // Soviet 9-17 story technical floor (техэтаж) top frieze with small vent slit windows
  if(profile.techFloor&&floors>=9&&full&&face&&n>=3){
    const tz=top-.52;
    g.panel(e,length*.5,.032,tz,length,.72,shade(wall,.92),K.concrete);
    const slits=Math.min(n,14);
    for(let si=0;si<slits;si++){
      const su=(si+.5)*length/slits;
      g.panel(e,su,.045,tz,.72,.28,0x333c42,K.pane);
    }
  }
  // School / Civic horizontal floor spandrels & vertical structural pilasters
  if(isCivic&&full&&face&&n>=2){
    for(let f=1;f<floors;f++){
      g.wallBox(e,length*.5,.045,z+h*f,length+.08,.12,.22,trim,K.concrete,2);
    }
    for(let pi=0;pi<=n;pi++){
      const pu=pi*bay;
      if(pi===0||pi===n||pi%2===0){
        g.wallBox(e,clamp(pu,.16,length-.16),.06,(z+top)*.5,.28,.16,top-z,shade(trim,.92),K.concrete,2);
      }
    }
  }
  // Industrial vertical frame pilasters, clerestory factory window strip & loading bays
  if(isInd&&full&&face){
    const cols=Math.max(2,Math.round(length/6));
    for(let ci=0;ci<=cols;ci++){
      const cu=clamp(ci*length/cols,.18,length-.18);
      g.wallBox(e,cu,.09,(z+top)*.5,.32,.22,top-z,shade(wall,.82),K.concrete,2);
    }
    if(top-z>=4.2&&length>=8){
      const stripH=Math.min(1.65,(top-z)*.26);
      const stripZ=top-stripH*.5-.55;
      g.panel(e,length*.5,.038,stripZ,length-.8,stripH,0x495b63,K.curtain,[0,0,Math.max(2,Math.round(length/1.5)),1]);
    }
    if(low&&garageFace&&length>=7){
      const gates=clamp(Math.floor(length/12),1,4);
      for(let gi=0;gi<gates;gi++){
        const gu=(gi+.5)*length/gates;
        if(occupied(gu,2.2))continue;
        const gh=Math.min(3.5,top-z-.6), gw=Math.min(3.8,length/gates-1.6);
        if(gw>2.0&&gh>2.2){
          g.wallBox(e,gu,.06,z+gh*.5,gw+.24,.18,gh+.18,0x45494c,K.metal,2);
          g.panel(e,gu,.155,z+gh*.5,gw,gh,0x646b70,K.corrugated);
        }
      }
    }
  }
  // Modern monolith / panorama-detected glazed ground-floor podium
  const allowGroundGlaze=info.app.ground_glazed&&(shops.length>0||!['khrush_brick','khrush_panel'].includes(profile.id));
  if((profile.podiumFloors>0&&profile.id==='modern_res'||allowGroundGlaze)&&low&&face&&full&&h>=2.6){
    const podH=Math.min(top-z,h);
    g.panel(e,length*.5,.024,z+podH*.5,length,podH,info.app.ground_hex||base,K.concrete);
    const vitrines=Math.max(1,Math.floor(length/3.4));
    for(let vi=0;vi<vitrines;vi++){
      const vu=(vi+.5)*length/vitrines;
      if(occupied(vu,1.7))continue;
      const vw=Math.min(2.7,length/vitrines-.55), vh=Math.min(2.35,podH-.65);
      if(vw>1.1&&vh>1.2){
        g.wallBox(e,vu,.048,z+.35+vh*.5,vw+.16,.12,vh+.16,0x2f373d,K.metal,2);
        g.panel(e,vu,.112,z+.35+vh*.5,vw,vh,0x526b75,K.storePane,[0,0,2,1]);
      }
    }
  }
  if(full && low && !home && !heritage && !isCivic && !isInd && p.balconies!=='none' && length>=8){
    let from=0;
    const openings=[...doors.map(v=>[v.u,1.21]),...shops.map(v=>[v.u,3.54])].sort((a,b)=>a[0]-b[0]);
    for(const [u,gap] of [...openings,[length,0]]){
      const to=u-gap;
      if(to-from>.22)g.wallBox(e,(from+to)*.5,.135,z+.69,to-from,.08,.092,0xc5a447,0,2);
      from=Math.max(from,u+gap);
    }
  }
  if(length>6 && !home && k!==K.glass && k!==K.shop){
    const pipes=clamp(Math.ceil(length/32),1,7);
    for(let i=0;i<pipes;i++){
      const u=Math.min(length-.2,i*length/pipes+.38);
      if(occupied(u,1.2))continue;
      g.wallBox(e,u,.115,(z+top)*.5,.126,.184,top-z,0x676863,K.metal,3);
      g.beam(e.at(u,.12,z+.26),e.at(u,.38,z+.05),.13,.14,0x63645d,K.metal);
    }
  }
  if(garageFace&&low&&length>3.25&&p.arch_class==='utility'&&['garage','garages','warehouse','service','shed'].includes(p.building_type)){
    const count=p.building_type==='garages'?Math.max(1,Math.floor(length/3.45)):1;
    for(let i=0;i<count;i++){
      const u=(i+.5)*length/count;
      g.panel(e,u,.066,z+1.16,Math.min(3,length/count-.15),2.29,shade([0x516057,0x774838,0x51565a][i%3],.95),K.corrugated);
      g.panel(e,u,.076,z+1.19,.052,2.2,0x2d3031);
    }
  }
  if(full&&home) {
    for(const u of [.08,length-.08])g.wallBox(e,u,.045,(top+z)*.5,.15,.15,top-z,trim,K.wood,3);
    if(floors>1)g.wallBox(e,length*.5,.038,z+h,length,.12,.19,trim,K.wood,3);
  }
  // Draw vertical stairwell glazing columns aligned to the facade window bays above entrances
  const stairBays=new Set();
  if(low&&face&&n>0&&profile.stairStyle!=='none'){
    for(const d of doors){
      const bi=clamp(Math.floor(d.u/bay),0,n-1);
      if(stairBays.has(bi))continue;
      stairBays.add(bi);
      const stairU=(bi+.5)*bay;
      drawStairwell(g,e,stairU,z,top,h,floors,wall,trim,profile.stairStyle,bay,info.upperCol||0,info.splitFloor||0);
    }
  }
  for(let i=0;i<n;i++) {
    const u=(i+.5)*bay;
    const stair=stairBays.has(i)||doors.some(d=>Math.abs(d.u-u)<bay*.48);
    const isErker=!stair && face && !isEndFace && bay>=2.6 && hasErkerInBay(profile,i,n,length);
    const balcony=!isErker && allowBal && (selected.size?selected.has(i):
        hasBalconyInBay(profile,i,n,stylePhase,loggia,isEndFace));
    const ornate=(info.period||profile.id==='historic')&&face&&length>13&&length<54&&floors>=3&&
      (i===Math.floor(n/2)&&n%2===1||n>=8&&n%2===0&&(i===1||i===n-2));
    if(isErker){
      drawErker(g,e,u,z,top,bay,h,floors,wall,trim,profile.erker,floors>10);
      continue;
    }
    if(main && ((i+1)%5===0||stair||balcony)){
      const bw=bay*(stair?.9:.84);
      const stripeCol=profile.id==='modern_res'?(info.app.secondary_hex||accent):accent;
      for(const side of [-1,1])
        g.panel(e,u+side*bw*.488,.026,z+(top-z)*.5,bay*.084,top-z-.28,stripeCol,K.concrete);
    }
    if(low && !occupied(u,1.7) && !home && !isCivic && !isInd && p.balconies!=='none' && i%2===0) {
      const gz=ground(...e.at(u));
      if(z+plinth-gz>.56)g.panel(e,u,.067,gz+.37,.79,.24,0x353934,K.metal);
    }
    for(let f=0;f<floors;f++) {
      const fz=z+h*f;
      if(f===0&&(occupied(u,1.58)||profile.id==='modern_res'&&profile.podiumFloors>0&&low||info.app.ground_glazed&&low)) continue;
      if(stair&&profile.stairStyle!=='none'&&f>=1) continue;
      const windowW=bay*width;
      const isBal=balcony && f>=1&&!stair;
      const glass=isBal&&(panoramic||rng()<(loggia?.78:.4));
      if(ornate&&f===1&&!stair){
        juliet(g,e,u,fz+.06,bay,h,info.balconyColor);
      }else if(isBal) {
        const c=profile.parapetColor||balconyFinish(info.app,info.seed,i,f,p.arch_class==='modern_residential');
        drawBalcony(g,e,u,fz+.09,bay,h,accent,rng,loggia,glass,f>4 || (f>2 && floors>14),c,panoramic);
        if(!glass&&!panoramic&&f<5&&rng()<.22){
          const d=loggia?1.32:1.07;
          g.wallBox(e,u,d,fz+1.09,1.06,.22,.21,0x955f45,K.wood);
          g.wallBox(e,u,d,fz+1.23,1.1,.28,.18,0x597241,K.hedge);
          for(const j of [-.36,0,.24])g.wallBox(e,u+j,d+.08,fz+1.34,.115,.115,.09,0xca6258);
        }
      }else if(k!==K.glass && k!==K.shop && k!==K.sheetWall && k!==K.workshop){
        const gh=f===0?h-plinth:h;
        const sill=fz+(f===0?plinth:0)+gh*(heritage?.249:.277);
        if(f<4||home)g.wallBox(e,u,.102,sill,windowW+.21,.268,.092,shade(trim,.96),K.concrete,2);
        else if(f<10||heritage) g.panel(e,u,.026,sill,windowW+.19,.094,trim,K.concrete);
        if(expanded||home) {
          const head=fz+h-gh*(heritage?.17:.19);
          if(f<4)g.wallBox(e,u,.089,head,windowW+.23,.23,home?.135:.155,trim,K.concrete,2);
          else g.panel(e,u,.035,head,windowW+.21,.12,trim,K.concrete);
          if(home||heritage)for(const side of [-1,1])
            g.panel(e,u+side*(windowW/2+.04),.067,(head+sill)*.5,.118,head-sill,trim,K.wood);
          if(home&&shutters&&bay>windowW+1.16){
            const w=Math.min((bay-windowW)*.36,.52);
            for(const sign of [-1,1]){
              const x=u+sign*(windowW/2+.116+w*.5);
              g.wallBox(e,x,.061,(head+sill)/2,w,.138,head-sill,shutters,K.wood,2);
              for(const dz of [sill+.21,head-.17])
                g.panel(e,x,.134,dz,w,.037,0x4a443b,K.metal);
            }
            g.wallBox(e,u,.123,head+.091,windowW+.065,.13,.106,shade(trim,.93),K.wood,3);
          }
        }
        if(profile.acBasket&&f>0&&!stair&&bay>=2.6&&i%2===0&&f<10){
          // Neat aligned architectural AC baskets on modern residential towers
          const cx=u+bay*.34, cz=fz+h*.34;
          g.wallBox(e,cx,.21,cz,.78,.38,.58,shade(accent,.85),K.corrugated,2);
        }else if(!home&&!isCivic&&!isInd&&!profile.acBasket&&f>0&&rng()<.073&&!stair&&bay>=2.55) {
          const cx=u+bay*.363, cz=fz+h*.34;
          g.wallBox(e,cx,.242,cz,.745,.415,.55,0xd4d3c8,K.metal,2);
          g.panel(e,cx-.08,.454,cz,.394,.387,0x6a6d68,K.corrugated);
        }
      }
    }
  }
  if(p.landmark==='gate_tower'){
    for(let i=0;i<Math.round(length/.99);i++){
      g.wallBox(e,(i+.5)*length/Math.round(length/.99),0,top+.39,.51,.48,.85,wall,K.heritage,1);
      g.wallBox(e,(i+.5)*length/Math.round(length/.99),0,top+.85,.59,.56,.14,trim,0,1);
    }
  }
  if(low){
    for(const d of doors)frontDoor(g,e,d.u,z,h,ground,d.item,accent,p,rng,labels,profile.portalStyle);
    for(const v of shops)storefront(g,e,v.u,z,v.item,labels,h,ground,top);
    if(address && labels && length>4){
      const parts=address.split(',').map(s=>s.trim());
      const house=parts.at(-1);
      if(parts.length>1&&/\d/.test(house)) {
        const name=parts.at(-2).replace(/^улица\s+|\s+улица$/i,'');
        const uv=labels.get(name,'#264e78','#f5f2e7','address',house);
        const mid=occupied(1.7,1.6)?length-1.74:1.7;
        if(uv&&!occupied(mid,1.5)){
          const zz=z+Math.min(2.94,h-.05);
          g.wallBox(e,mid,.104,zz,2.07,.145,.55,0x323d49,0,2);
          g.panel(e,mid,.181,zz,2.035,.52,0xffffff,K.sign,uv);
        }
      }
    }
  }
}

// The mesh builder and the interaction sensor must choose the same wall,
// including residential outlines without a usable entrance node.
export function houseEntries(h,edges){
  const mapped=attach(h.entrances,edges);
  const p=h.passport;
  if(mapped.size||!p||h.station||h.entrances?.some(d=>['private','no'].includes(d.access))||
    !/apartments|residential|panel|block|khrushchev|soviet|private_house|terrace/.test(
      [p.building_type,p.archetype,p.arch_class].join(' ')))return mapped;
  const ring=edges.map(e=>e.a);
  const order=edges.map((e,i)=>({e,i})).sort((a,b)=>b.e.len-a.e.len);
  for(const {e,i} of order){
    if(e.len<3.2)break;
    for(const f of [.5,.3,.7]){
      const u=e.len*f;
      if(![1,3,5].every(d=>inside(...e.at(u,-d).slice(0,2),ring)))continue;
      mapped.set(i,[{u,item:{source:'inferred'}}]);return mapped;
    }
  }
  return mapped;
}
export function attach(items,edges){
  const result=new Map();
  for(const item of items||[]){
    let near=null,idx=-1;
    for(let i=0;i<edges.length;i++){
      const e=edges[i];
      if(e.len<2.1)continue;
      const hit=closest(item.x_m,item.y_m,e.a,e.b);
      const normal=item.normal_m;
      const alignment=normal?normal[0]*e.uy-normal[1]*e.ux:1;
      const cost=hit.d+(1-alignment)*.75+(item.category&&e.len<3.2?.6:0);
      if(!near||cost<near.cost){near={...hit,cost};idx=i;}
    }
    if(!near||near.d>1.3)continue;
    const list=result.get(idx)||[];
    list.push({item,u:clamp(near.t*edges[idx].len,1.04,edges[idx].len-1.04)});
    result.set(idx,list);
  }
  for(const [idx,list] of result){
    list.sort((a,b)=>a.u-b.u);
    // Fix slot boundaries before moving signs away from their neighbours.
    const centers=list.map(v=>v.u);
    for(let i=0;i<list.length;i++){
      const left=i?(centers[i-1]+centers[i])/2:0;
      const right=i<list.length-1?(centers[i+1]+centers[i])/2:edges[idx].len;
      list[i].item={...list[i].item,signWidth:right-left-.44};
      if(list[i].item.category){
        const half=signWidth(list[i].item,edges[idx])/2+.2;
        list[i].u=clamp(list[i].u,left+half,right-half);
      }
    }
  }
  return result;
}

export function buildHouse(g,b,ground,detailed,labels,shops=[]) {
  const app=b.appearance||{};
  const p=app.periodFinish&&!['religious','retail','business','glass_modern'].includes(b.passport.arch_class)?{...b.passport,arch_class:'brick_historic',archetype:'pre_rev_brick',
    balconies:'none'}:b.passport;
  const seed=seedOf(b.id),rng=random(seed);
  const profile=seriesProfile(p);
  const home=p.archetype==='private_house',heritage=p.arch_class==='brick_historic';
  const topBase=b.ground_elevation_m??ground(...b.centroid_m);
  const meta=app.edges_meta||[];
  const trim=home?[0xddd8c9,0xcad3c5,0xe7e2ca,0xd9d3be][seed%4]:
     heritage?(app.acc_hex||0xded7c7):p.arch_class==='industrial_service'?0xa9a59b:0xd9d5c9;
  const worship=p.arch_class==='religious';
  const joins=b.sections.length>=4?twistedSections(b.sections,p):null;
  const mainPart=worship||p.arch_class==='retail'?b.sections.filter(s=>!s.passage_base)
    .sort((a,b)=>Math.abs(area(b.footprint_m))-Math.abs(area(a.footprint_m)))[0]:null;
  const mappedCap=worship&&b.sections.some(s=>['onion','dome'].includes(s.roof_shape));
  const bellTower=worship&&b.sections.find(s=>s.part_use==='bell_tower');
  const orthodox=(p.religion==='christian'||!p.religion&&['church','cathedral','chapel'].includes(p.building_type))&&
    (!p.denomination||/orthodox|православ/i.test(p.denomination));
  for(const sec of b.sections) {
    const ring=cleanRing(sec.footprint_m),holes=(sec.holes_m||[]).map(h=>cleanRing(h,false)).filter(h=>h.length>=3);
    if(ring.length<3)continue;
    const bounds=axes(ring);
    if(!bounds||bounds.d<.08)continue;
    const k=material(p,sec),low=sec.base_m<.05,z=topBase+sec.base_m;
    const style=!b.station&&facadeType(p,sec);
    const inferCap=worship&&sec===(bellTower||mainPart)&&!mappedCap&&!p.mapped_roof&&!sec.roof_shape&&
      !p.landmark&&sec.height_m>4.5&&bounds.d>2.6;
    const churchTop=inferCap&&orthodox&&inside(bounds.x,bounds.y,ring)&&!holes.some(v=>inside(bounds.x,bounds.y,v));
    const mapped=sec.roof_shape||(worship&&!p.mapped_roof?
      (inferCap&&p.building_type==='mosque'?'dome':'flat'):p.roof_shape||'flat');
    const shape=mapped==='many'||joins?.has(sec)?'flat':mapped;
    const pitched=shape!=='flat';
    const box=roofAxes(bounds,shape,sec.roof_orientation||p.roof_orientation,sec.roof_direction||p.roof_direction);
    const measured=sec.roof_height_m||p.roof_height_m;
    const rise=pitched?measured?clamp(measured,.21,Math.min(32,sec.height_m*.82)):
      clamp(box.d*(home?.31:.211),.6,Math.min(5.5,sec.height_m*.78)):0;
    const includesRoof=sec.part_id?sec.osm_height_m:p.osm_height_m;
    const tallCathedral=p.building_type==='cathedral'&&sec.height_m>1.55*bounds.d&&
      bounds.d>16&&bounds.w>1.2*bounds.d;
    // A single mapped height includes the spire. Limit the nave to the
    // building's width and leave the remaining height for the drums and caps.
    const steepCap=churchTop&&tallCathedral&&b.sections.length===1;
    const actualHeight=steepCap?Math.min(sec.height_m*.41,bounds.d*.72):churchTop?sec.height_m*(sec===bellTower?.55:b.sections.length>1?.65:.55):
      sec.height_m-((includesRoof||worship)&&pitched?Math.min(rise,Math.max(0,sec.height_m-1.95)):0);
    const top=z+actualHeight;
    const floors=clamp(sec.levels||p.levels||1,1,Math.max(1,Math.floor(actualHeight/1.95)));
    const h=actualHeight/floors,plinth=low?Math.min(.59,h*.17):0;
    const base=app.base_hex||0x76736a,wall=sec.wall_hex||
      (steepCap&&!p.osm_colour&&!p.wall_material&&app.source==='fallback_passport'?0xae5942:app.pri_hex)||0xc4b698;
    const accent=app.accent_hex||app.acc_hex||shade(wall,.72);
    const roofCol=sec.roof_hex||app.roof_hex||0x7d7772;
    if(joins?.has(sec)){
      if(!detailed)slopedGlass(g,ring,joins.get(sec),z,top,floors,wall);
      continue;
    }
    const open=p.arch_class==='open_structure';
    if(!detailed&&b.station&&low){
      g.cap(ring,holes,z+.06,0x98958b,K.concrete);
      for(let u=-bounds.w/2+2;u<bounds.w/2;u+=4){
        const x=bounds.x+Math.cos(bounds.angle)*u,y=bounds.y+Math.sin(bounds.angle)*u;
        if(!inside(x,y,ring))continue;
        g.box(x,y,top-.24,.21,Math.min(4,bounds.d*.7),.09,bounds.angle,0xfff3d9,K.light);
        if(Math.abs(u)<2)for(const v of [-2,-1,1,2]){
          if(Math.abs(v)>bounds.d*.38)continue;
          const px=x-Math.sin(bounds.angle)*v,py=y+Math.cos(bounds.angle)*v;
          g.box(px,py,z+.58,1.25,.25,1.04,bounds.angle,0x909ca1,K.metal);
          g.box(px,py,z+1.13,1.18,.26,.08,bounds.angle,0x259c82,K.light);
        }
      }
    }
    if(!detailed) {
      if(churchTop)templeRoof(g,ring,holes,bounds,top,sec.height_m-actualHeight,wall,roofCol,tallCathedral||sec===bellTower);
      else if(!sec.passage_base)roof(g,ring,holes,top,box,shape,rise,roofCol,wall,p,sec.roof_mesh);
      for(const [a,b] of sec.portals||[]){
        const e=edge(a,b),depth=Math.min(z-topBase-2.2,e.len*.24);
        for(let i=0;i<10;i++){
          const point=j=>e.at(e.len*j/10,0,z-depth*(1-Math.sin(Math.PI*j/10)));
          const l=point(i),r=point(i+1);
          g.quad(l,r,[r[0],r[1],z+.02],[l[0],l[1],z+.02],wall,K.concrete);
          g.beam(l,r,.24,.18,trim,K.concrete);
        }
      }
      if(!low||open)g.cap(ring,holes,open?top-.18:z,base,K.concrete,true);
    }else if(!sec.passage_base&&!style)rooftopDetails(g,ring,holes,top,box,shape,rise,roofCol,p,rng);

    for(const loop of [ring,...holes]){
      const edges=loop.map((a,i)=>edge(a,loop[(i+1)%loop.length]));
      const attachments=low&&loop===ring?(style?attach(b.entrances,edges):houseEntries(b,edges)):new Map();
      const retail=low&&loop===ring?attach(shops,edges):new Map();
      const longest=Math.max(...edges.map(e=>e.len));
      const garageIndex=attachments.size?attachments.keys().next().value:edges.findIndex(e=>e.len===longest);
      const front=attachments.size?[...attachments.keys()].sort((a,b)=>edges[b].len-edges[a].len)[0]:
        retail.size?[...retail.keys()].sort((a,b)=>edges[b].len-edges[a].len)[0]:garageIndex;
      const shutters=home&&k===K.siding&&seed%5<2?[0x42625f,0x7d4634,0x445874,0x587055,0x96734a][Math.floor(seed/5)%5]:0;
      for(let i=0;i<edges.length;i++){
        const e=edges[i],len=e.len;
        if(len<.08)continue;
        if(b.station){
          const gaps=[];
          for(const path of b.concourse||[])for(let j=1;j<path.length;j++){
            const l=path[j-1],r=path[j];
            const side=p=>(p[0]-e.a[0])*e.uy-(p[1]-e.a[1])*e.ux;
            const a=side(l),b=side(r);
            if(a*b>.001||Math.abs(a-b)<.001)continue;
            const t=a/(a-b),u=(l[0]+t*(r[0]-l[0])-e.a[0])*e.ux+(l[1]+t*(r[1]-l[1])-e.a[1])*e.uy;
            if(u>-.1&&u<len+.1)gaps.push(u);
          }
          if(gaps.length){
            if(!detailed){
              const left=Math.max(0,Math.min(...gaps)-1.75),right=Math.min(len,Math.max(...gaps)+1.75);
              for(const [a,b] of [[0,left],[right,len]])if(b>a)
                g.panel(e,(a+b)*.5,0,z+actualHeight/2-1,b-a,actualHeight+2,0x69818a,K.pane);
              g.wallBox(e,len/2,0,top-.36,len,.24,.68,0xb32c37,K.metal);
            }
            continue;
          }
          if(!detailed){
            g.panel(e,len/2,0,z+actualHeight/2-1,len,actualHeight+2,0xdedcda,K.concrete);
            g.panel(e,len/2,.045,z+actualHeight*.49,len,actualHeight*.75,0x527080,K.pane,[0,0,Math.ceil(len/1.35),2]);
            g.wallBox(e,len/2,.08,top-.62,len+.04,.24,.63,0xbd3437,K.metal);
            const n=Math.ceil(len/2);
            for(let j=0;j<n;j++)g.wallBox(e,len*j/n,.11,z+actualHeight*.46,.105,.2,actualHeight*.85,0xc0c4c6,K.metal);
          }else if(len>5&&len===longest){
            const uv=labels.get(b.station,b.station_lines?.length?'#172739':'#b52f35','#ffffff','stop',b.station_lines?.[0]?.ref||b.station_ref||'ЖД');
            const w=Math.min(len-.4,6);
            const h=Math.min(top-.64,z+5.25);
            g.wallBox(e,len/2,.23,h,w+.12,.21,w*.245+.1,0x4c555b,K.metal);
            if(uv)g.panel(e,len/2,.35,h,w,w*.245,0xffffff,K.sign,uv);
            b.station_lines?.forEach((line,i,lines)=>{
              const span=w/lines.length;
              g.wallBox(e,(len-w)/2+(i+.5)*span,.23,h+w*.123+.16,span,.23,.22,parseInt(line.colour.slice(1),16),K.metal);
            });
          }
          continue;
        }
        if(open){
          if(!detailed) {
            g.panel(e,len/2,0,top-.13,len,.28,base,K.metal);
            const count=clamp(Math.ceil(len/6),1,34);
            for(let j=0;j<count;j++){
              const u=j*len/count, foot=ground(...e.at(u))-.3;
              g.wallBox(e,u,-.065,(foot+top)*.5,.21,.21,top-foot,trim,K.concrete,1);
            }
          }
          continue;
        }
        const face=loop===ring;
        if(style){
          const info={style,seed,z,top,ground,bottom:low?z-Math.max(2,b.foundation_skirt_m||0):z,
            wall,accent,floors,low,face,detailed,doors:attachments.get(i)||[],shops:retail.get(i)||[],
            main:i===front&&(!mainPart||sec===mainPart),labels,name:b.name,
            observed:!!(sec.wall_hex||p.osm_colour||app.source==='local')};
          if(worship)sanctuaryWall(g,e,info);
          else commercialWall(g,e,info);
          continue;
        }
        const match=face?meta.find(v=>Math.abs(v.length_m-len)<.35 &&
          Math.abs(((v.normal_az_deg-Math.atan2(e.uy,-e.ux)*180/Math.PI+540)%360)-180)<3):null;
        const isEndFace=box.w>1.75*box.d && len<box.d*1.16 && Math.abs(Math.cos(e.angle-box.angle))<.25;
        const fireEnd=(p.arch_class==='panel_soviet'||p.archetype==='khrushchevka_5'||p.archetype==='block_5')
              && box.w>2*box.d && len<box.d*1.14 && Math.abs(Math.cos(e.angle-box.angle))<.21;
        const edgeDoors=attachments.get(i)||[];
        const isMainWall=!isEndFace && !sec.passage_base && p.arch_class!=='utility' && p.arch_class!=='industrial_service' && p.building_type!=='parking' && (edgeDoors.length>0 || len>Math.max(16,box.w*.62));
        const panoBlank=match?.pano_matched && match.is_blank===true && !isMainWall;
        const panoHasWin=match?.pano_matched && match.is_blank===false;
        const blank=sec.passage_base||p.arch_class==='utility'||len<(home?2.25:1.94)||
          (panoBlank||(fireEnd&&!panoHasWin))||p.building_type==='parking'||(profile.clerestory&&!panoHasWin);
        const spacing=home?2.98:k===K.glass?2.22:k===K.workshop?5.4:heritage?3.39:
          clamp(app.bay_width_m||(profile.baySpacing||3.2),2.45,4.55);
        const n=blank?0:Math.max(1,Math.round(len/spacing));
        const layout=bayLayout(k,app.win_aspect,n?len/n:0,h);
        const wallKind=layout.material;
        const rawHex=typeof match?.wall_hex==='string'&&/^#[0-9a-f]{6}$/i.test(match.wall_hex)?parseInt(match.wall_hex.slice(1),16):match?.wall_hex;
        const wallNum=typeof wall==='string'&&/^#[0-9a-f]{6}$/i.test(wall)?parseInt(wall.slice(1),16):wall;
        const isSkyLeak=typeof rawHex==='number'&&(((rawHex&255)-((rawHex>>16)&255))>=18 && (rawHex&255)>110)&&!(typeof wallNum==='number'&&((wallNum&255)-((wallNum>>16)&255))>=16);
        const edgeWall=(rawHex&&!isSkyLeak)?rawHex:wall;
        const col=shade(edgeWall,1-((seed+i*7)%5)*.006);
        const upperCol=app.upper_hex?shade(app.upper_hex,1-((seed+i*7)%5)*.006):col;
        const splitFloor=app.upper_hex&&floors>=4?Math.max(2,Math.floor(floors*.55)):0;
        if(!detailed){
          const bottom=low?z-Math.max(2.0,b.foundation_skirt_m||0):z;
          if(low)g.panel(e,len/2,0,(bottom+z+plinth)/2,len,z+plinth-bottom,base,K.concrete,undefined,.47,.86);
          // Keep the plinth below the first window without changing the upper floor spacing.
          if(floors>1 && plinth>0){
            const groundCol=(profile.rusticatedBase||profile.podiumFloors>0)?shade(app.ground_hex||base,1.18):col;
            g.panel(e,len/2,0,z+(h+plinth)/2,len,h-plinth,groundCol,wallKind,n?[0,0,n,1]:[-2,0,-1,1],.76,.94);
            if(splitFloor){
              g.panel(e,len/2,0,z+(h*(splitFloor+1))/2,len,h*(splitFloor-1),col,wallKind,n?[0,1,n,splitFloor]:[-2,1,-1,splitFloor],.94,1);
              g.panel(e,len/2,0,z+(actualHeight+h*splitFloor)/2,len,actualHeight-h*splitFloor,upperCol,wallKind,n?[0,splitFloor,n,floors]:[-2,splitFloor,-1,floors],.96,1);
            }else{
              g.panel(e,len/2,0,z+(actualHeight+h)/2,len,actualHeight-h,col,wallKind,n?[0,1,n,floors]:[-2,1,-1,floors],.94,1);
            }
          }else g.panel(e,len/2,0,z+(actualHeight+plinth)/2,len,actualHeight-plinth,col,wallKind,n?[0,0,n,floors]:[-2,0,-1,floors],.79,1);
          g.panel(e,len/2,.016,top-.15,len,.3,pitched?shade(roofCol,.86):shade(trim,.86),K.concrete);
          if(app.has_horizontal_belts&&floors>2){
            const step=floors>=8?3:2;
            for(let bf=1;bf<floors;bf+=step){
              g.panel(e,len/2,.043,z+h*bf,len,.29,accent,K.concrete);
            }
          }
        }else{
          if(len>1.1)g.wallBox(e,len/2,.064,top-.015,len+.13,pitched?.46:.28,pitched?.17:.31,pitched?shade(roofCol,.85):trim,K.metal,2);
          if(sec.passage_base){for(const v of retail.get(i)||[])storefront(g,e,v.u,z,v.item,labels,h,ground,top);continue;}
          dress(g,e,{app,seed,profile,balconyColor:app.balcony_hex,period:app.periodFinish,p,labels,ground,rng,top,z,n,floors,h,wall:col,upperCol,splitFloor,trim,accent,base,doors:attachments.get(i)||[],shops:retail.get(i)||[],
            k,meta:match,plinth,home,face,low,heritage,isEndFace,pitched,garageFace:face&&i===garageIndex,width:layout.ratio,shutters,address:face&&(len===longest||attachments.has(i))?b.address:null});
        }
      }
    }
  }
}
