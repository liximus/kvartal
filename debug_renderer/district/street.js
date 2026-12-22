import {K,triangles,edge,closest,bankDepth,bridgeGeometry,bridgeSurfaces,random,seedOf,shade,cleanRing,clamp,inside,clipEdge,signalOffset,lanePaint,paintPeriod} from './geometry.js';
import {axes} from './roofs.js';

const iron=0x545754, silver=0x949997, rubber=0x252928;
export const roadKinds=new Set(['motorway','primary','secondary','trunk','residential','tertiary','unclassified','living_street','service','road','motorway_link','trunk_link','primary_link','secondary_link','tertiary_link']);
const metal=K.metal, con=K.concrete;
function upright(g,p,h,d,col,k=0) {g.box(p[0],p[1],p[2]+h*.5,d,d,h,0,col,k,1);}
export function baseline(x,y,angle,len=1){
  const u=Math.cos(angle)*len/2,v=Math.sin(angle)*len/2;
  return edge([x-u,y-v],[x+u,y+v]);
}

export function vehicle(g,x,y,z,angle,col,type='sedan',variant=0) {
  if(type==='scooter'){
    const e=baseline(x,y,angle,2);
    const part=(u,h,l,w,d,c)=>g.wallBox(e,1+u,0,z+h,l,w,d,c,metal);
    for(const a of [-.67,.67]){
      part(a,.26,.52,.14,.42,rubber);part(a,.26,.38,.16,.51,rubber);
      part(a,.26,.26,.18,.26,0x999999);
    }
    part(-.22,.55,1.13,.46,.45,col);part(-.18,.79,.78,.42,.13,rubber);
    part(.52,.75,.22,.46,.74,col);part(.48,1.11,.12,.76,.1,0x323234);
    g.wallBox(e,1.65,0,z+1.01,.07,.24,.14,0xffefc4,K.light);
    g.wallBox(e,.19,0,z+.62,.07,.27,.11,0xf5271c,K.glow);
    part(0,1.12,.34,.46,.58,0x546776);
    part(.07,1.57,.35,.34,.36,rubber);part(.24,1.57,.07,.34,.19,0x798795);
    for(const side of [-1,1])g.beam(e.at(1,side*.21,z+1.3),e.at(1.49,side*.31,z+1.11),.13,.13,0x546776);
    return;
  }
  const van=type==='van'||type==='suv'||type==='estate';
  const l=type==='hatch'?3.88:van?4.65:4.29;
  const w=van?1.88:1.76;
  const e=baseline(x,y,angle,l);
  const local=(u,d,h,a,b,c,color,k=metal,f=0)=>g.wallBox(e,u+l/2,d,z+h,a,b,c,color,k,f);
  const carColor=col||0x306695;
  {
    const h=type==='estate'?1.02:van?1.14:1.01,roof=type==='coupe'?1.34:type==='estate'?1.51:van?1.73:1.47;
    if(type==='coupe'){
      local(-1.85,0,1.17,.36,w,.08,carColor);
      for(const v of [-.56,.56])local(-1.85,v,1.03,.12,.1,.27,0x272728);
    }
    local(0,0,.49,l-.06,w-.14,.51,shade(carColor,.76),K.paint,1);
    local(0,0,.77,l,w,.43,carColor,K.paint,1);
    local(0,0,.425,l+.035,w+.012,.14,0x343936,0,1);
    local(-.17,0,h+.1,l*(van?.78:.658),w-.13,.34,0x46525a,K.pane,1);
    local(-.21,0,(h+roof)/2,l*(van?.73:.548),w-.21,roof-h-.064,0x40505a,K.pane,1);
    local(-.24,0,roof,l*(van?.725:.521),w-.18,.119,shade(carColor,1.08),K.paint,1);
    local(-.23,0,(h+roof)*.5,.098,w-.105,roof-h,0x2d3233,0,5);
    local(l*.5,0,.666,.085,w*.44,.205,0x292a29);
    for(const direction of [1,-1]){
      local(l*.5*direction,0,.50,.105,.51,.123,0xdedbc9);
      local(l*.5,direction*.603,.762,.093,.438,.16,0xddd8b3,K.light);
      local(-l*.5,direction*.603,.734,.081,.423,.172,0xa93427,K.light);
      local(.96,direction*(w*.5+.047),1.032,.22,.21,.115,shade(carColor,.94),K.paint);
      if(variant%3===0)local(-.21,direction*.54,roof+.081,l*.41,.05,.077,0x363838);
    }
  }
  for(const u of [-1,1]){
    const center=l*u*.305;
    const r=van?.355:.317;
    local(center,0,r,r*1.78,w+.063,r*1.58,rubber,0,1);
    local(center,0,r,r*1.35,w+.081,2*r,rubber,0,1);
    local(center,0,r,r*1.09,w+.093,r*1.06,0x858987,metal,5);
  }
}

export function bench(g,x,y,z,angle) {
  const e=baseline(x,y,angle,1.94);
  for(const u of [.25,1.69]) {
    g.wallBox(e,u,0,z+.21,.13,.61,.43,iron,metal,1);
    g.wallBox(e,u,-.25,z+.61,.095,.082,.55,iron,metal,1);
  }
  for(let i=0;i<4;i++)g.wallBox(e,.97,-.21+i*.148,z+.449,1.97,.127,.083,0x93603c,K.wood);
  for(let i=0;i<3;i++)g.wallBox(e,.97,-.26,z+.606+i*.122,1.96,.081,.106,0x9b6946,K.wood);
}
export function bin(g,x,y,z){
  g.box(x,y,z+.33,.44,.44,.68,0,0x575955,K.corrugated,1);
  g.box(x,y,z+.67,.48,.48,.073,0,0x303636);
}
function crossingSign(g,x,y,z,a) {
  const e=baseline(x,y,a,1);
  upright(g,[x,y,z],2.42,.09,silver);
  g.wallBox(e,.5,0,z+2.46,.8,.087,.8,0xcacb43,K.metal);
  g.panel(e,.5,.05,z+2.46,.67,.67,0x26568b);
  g.tri(e.at(.21,.057,z+2.22),e.at(.79,.057,z+2.22),e.at(.5,.057,z+2.73),0xf0f0dd);
  const at=(u,h)=>e.at(u,.071,z+2.46+h);
  for(const [x0,h0,x1,h1] of [[.515,.11,.48,-.032],[.50,.048,.43,.01],[.43,.01,.415,-.045],
    [.50,.048,.57,-.023],[.48,-.032,.57,-.146],[.48,-.032,.425,-.128],[.425,-.128,.375,-.122]]){
    g.beam(at(x0,h0),at(x1,h1),.027,.023,0x182338);
  }
  g.wallBox(e,.529,.073,z+2.599,.058,.031,.058,0x182338);
  for(let j=0;j<5;j++)g.wallBox(e,.298+j*.098,.07,z+2.264,.061,.022,.028,0x182338);
}
function stop(g,sf,z,labels) {
  const e=baseline(sf.x,sf.y,sf.yaw_rad||0,4.32),tram=sf.kind==='tram_stop';
  if(sf.shelter){
    g.wallBox(e,2.16,0,z+.069,4.42,2.21,.17,0xa4a093,con,1);
    for(const u of [.1,2.16,4.22])g.wallBox(e,u,-.82,z+1.34,.102,.105,2.69,iron,metal,1);
    for(const u of [.1,4.22]){
      g.wallBox(e,u,.72,z+1.34,.102,.105,2.69,iron,metal,1);
      g.wallBox(e,u,0,z+1.31,.064,1.47,1.82,0x849da4,K.pane);
    }
    g.wallBox(e,2.16,-.845,z+1.34,4.18,.05,1.98,0x839ba3,K.pane);
    g.wallBox(e,2.16,.02,z+2.67,4.56,2.31,.167,0x575959,metal);
    g.wallBox(e,2.16,.02,z+2.80,4.67,2.36,.097,0xa6abaa,metal);
    const seat=e.at(2.16,-.34);
    bench(g,...seat.slice(0,2),z+.135,e.angle);
  }
  const u=4.79;
  upright(g,e.at(u,0,z),3.41,.107,0x636661);
  g.wallBox(e,u,0,z+3.06,1.82,.149,.48,0x214563);
  const uv=labels.get(sf.name||(tram?'Трамвай':'Автобус'),'#205885','#fcf8ee','stop',tram?'Т':'А');
  if(uv)for(const d of [1,-1])g.panel(e,u,.083*d,z+3.06,1.785,.447,0xffffff,K.sign,
    d===1?uv:[uv[2],uv[1],uv[0],uv[3]]);
  g.wallBox(e,u,.091,z+1.83,.56,.11,.84,0xd6d2c2);
  for(let j=0;j<7;j++)g.panel(e,u,.15,z+1.52+j*.099,.443,.026,iron);
}

function furniture(g,sf,ground,labels){
  const {x,y,kind}=sf, z=ground(x,y), a=sf.yaw_rad||0;
  if(kind==='underpass_entrance'){
    const e=baseline(x,y,a,3.2);
    // A real recess in the terrain. The first landing and flight use the
    // same opening and pitch as the traversable interior.
    const top=ground(x,y);
    for(const side of [-1,1]){
      const u=1.6+side*1.52;
      g.wallBox(e,u,-3.04,top-1.29,.21,5.76,3.35,0x948f88,con);
      g.wallBox(e,u,-3.04,top+.39,.26,5.76,.08,0xbfc4c2,metal);
      for(let j=0;j<=4;j++)g.wallBox(e,u,-.25-1.39*j,top+.78,.068,.068,.80,iron,metal);
      for(const h of [.72,1.14])g.wallBox(e,u,-3.03,top+h,.074,5.7,.074,silver,metal);
      g.beam(e.at(u-.22*side,-.52,top+.91),e.at(u-.22*side,-5.7,top-1.84),.077,.077,silver,metal);
    }
    g.wallBox(e,1.6,-5.82,top-1.40,3.18,.24,3.48,0x363e4b,K.stairPreview);
    g.wallBox(e,1.6,-5.82,top+1.14,3.1,.07,.07,silver,metal);
    g.wallBox(e,1.6,-5.65,top-.63,2.1,.08,.07,0xffefcf,K.stairPreview);
    g.wallBox(e,1.6,-.18,top+.008,2.76,.49,.036,0xe3b44e,K.paint);
    for(let j=0;j<18;j++){
      const depth=.45+.303*(j+.5),h=top-.16*(j+.5);
      g.wallBox(e,1.6,-depth,h-.117,2.97,.31,.234,shade(0xada99f,.94-j*.034),K.stairPreview);
      if(j===0||j===16)g.wallBox(e,1.6,-depth-.11,h+.009,2.87,.052,.016,0xfcc85b,K.stairPreview);
    }
    for(const u of [.08,3.12])g.wallBox(e,u,-.25,top+1.46,.11,.11,2.92,iron,metal);
    g.wallBox(e,1.6,-.26,top+2.72,3.26,.19,.68,0x154370,metal);
    g.wallBox(e,1.6,-.18,top+2.36,2.8,.11,.046,0xffedc2,K.light);
    const uv=labels.get('Переход  '+(sf.ref||''),'#195085','#ffffff','stop','↓');
    if(uv)g.panel(e,1.6,-.154,top+2.72,3.08,.61,0xffffff,K.sign,uv);
  }else if(kind==='station_door'||kind==='subway_entrance'){
    const e=baseline(x,y,a,3.2),metro=sf.mode==='subway';
    const lines=sf.lines||[],main=lines[0];
    const stripe=main?parseInt(main.colour.slice(1),16):metro?0x236a9a:0xbf3038;
    if(sf.attached){
      g.wallBox(e,1.6,.02,z+1.38,3.18,.22,2.84,0x202e39,metal);
      for(const u of [.89,2.31]){
        g.wallBox(e,u,.17,z+1.29,1.32,.08,2.46,0x375661,K.pane);
        g.wallBox(e,u,.24,z+1.22,1.32,.06,.12,0xffcf48,metal);
        g.wallBox(e,u+(u<1?.52:-.52),.28,z+1.12,.05,.06,.72,silver,metal);
      }
      g.wallBox(e,1.6,.6,z+2.72,3.6,1.58,.13,0x454e57,metal);
      g.wallBox(e,1.6,.95,z+2.64,2.9,.09,.04,0xfff0ce,K.light);
    }else{
      // Open street stairhead. No opaque glass kiosk over the entrance.
      for(const v of [.52,2.68]){
        g.wallBox(e,v,-.95,z+.25,.13,2.75,.5,0x938e84,con);
        for(const d of [.3,-2.2])g.wallBox(e,v,d,z+.65,.08,.08,1.3,iron,metal);
        g.wallBox(e,v,-.95,z+1.29,.08,2.7,.09,iron,metal);
      }
      for(let j=0;j<9;j++)g.wallBox(e,1.6,.21-.28*j,z+.035,2.05,.26,.06,shade(0x989891,1-j*.1),con);
      g.wallBox(e,.52,.33,z+1.61,.14,.15,3.22,iron,metal);
    }
    const w=sf.attached?3.6:2.44,u=sf.attached?1.6:.52,d=sf.attached?1.34:.38;
    g.wallBox(e,u,d,z+3.16,w,.18,.79,stripe,metal);
    const uv=labels.get(sf.name,main?'#172739':metro?'#205483':'#ae2633','#ffffff','stop',main?.ref|| (metro?'М':sf.badge||'ЖД'));
    lines.forEach((line,i)=>{
      const span=w/lines.length;
      g.wallBox(e,u-w/2+(i+.5)*span,d+.01,z+3.69,span,.22,.24,parseInt(line.colour.slice(1),16),metal);
    });
    if(uv)g.panel(e,u,d+.101,z+3.16,w,.77,0xffffff,K.sign,uv);
  }else if(kind==='bench')bench(g,x,y,z,a);
  else if(kind==='waste_basket')bin(g,x,y,z);
  else if(kind==='bus_stop'||kind==='tram_stop'){
    if(sf.hide_shelter)return;
    if(sf.board_x!=null)stop(g,{...sf,x:sf.board_x,y:sf.board_y},ground(sf.board_x,sf.board_y)+.19,labels);
    else stop(g,sf,z,labels);
  }
  else if(kind==='traffic_signals'||kind==='crossing'){
    const e=baseline(x,y,a,1), side=(sf.road_width_m||6)*.5+.72;
    if(!sf.road_width_m)return;
    for(const [dir,px,py] of sf.poles||[1,-1].map(d=>[d,...e.at(.5-d*2.35,d*side)])){
      const gz=ground(px,py);
      if(kind==='crossing'){
        if(sf.marked??!['no','unmarked','informal'].includes(sf.crossing_type))crossingSign(g,px,py,gz,a-dir*Math.PI/2);
        if(sf.signal){
          const face=baseline(px,py,(sf.walk_yaw??a)+(dir>0?Math.PI:0));
          if(sf.marked===false)upright(g,[px,py,gz],2.08,.09,silver);
          g.wallBox(face,.5,0,gz+1.7,.32,.24,.63,0x1e2834,metal);
          const phase=18-(sf.signal_phase??signalOffset(a));
          for(let j=0;j<2;j++)g.panel(face,.5,.13,gz+1.84-j*.28,.196,.2,j?0x58f198:0xff4639,
            j?K.signalGreen:K.signalRed,[phase,0,phase,1]);
        }
      }else{
        const r=baseline(px,py,a-dir*Math.PI/2,1);
        upright(g,[px,py,gz],3.54,.123,0x505350);
        g.wallBox(r,.5,0,gz+3.03,.451,.325,1.23,0x262d30);
        for(let i=0;i<3;i++) {
          const phase=sf.signal_phase??signalOffset(a);
          g.panel(r,.5,.17,gz+3.423-i*.394,.254,.252,[0xff3925,0xffbc28,0x4ae785][i],
            K.signalRed+i,[phase,0,phase,1]);
          g.wallBox(r,.5,.218,gz+3.587-i*.394,.389,.24,.046,0x202323);
        }
      }
    }
  }else if(kind==='bike_rack'){
    for(let i=0;i<4;i++){
      const e=baseline(x,y,a,1);
      for(const s of [-1,1])g.wallBox(e,i*.72,.37*s,z+.39,.063,.071,.78,silver);
      g.wallBox(e,i*.72,0,z+.78,.063,.8,.069,silver);
    }
  }else if(kind==='power_pole'){
    upright(g,[x,y,z-.3],sf.height_m||8.7,.215,0x979485,con);
    g.box(x,y,z+7.86,2.32,.132,.146,a,iron);
  }
}

function streetlamp(g,item,ground,rural) {
  const x=item.x_m,y=item.y_m,z=ground(x,y),h=item.tall?9.2:rural?6.7:5.7;
  const a=item.yaw_rad??0,arm=item.tall?2.76:1.39,pt=d=>[x+Math.cos(a)*d,y+Math.sin(a)*d];
  upright(g,[x,y,z-.12],h,.144,0x676c68,metal);
  upright(g,[x,y,z-.28],1.22,.26,0x51534d,con);
  g.beam([x,y,z+h-.53],[...pt(arm*.55),z+h+.18],.099,.098,0x6a6f6b,metal);
  g.beam([...pt(arm*.55),z+h+.18],[...pt(arm),z+h+.23],.099,.098,0x6a6f6b,metal);
  g.box(...pt(arm),z+h+.19,.92,.405,.16,a,0x4c5654,metal);
  g.box(...pt(arm),z+h+.086,.756,.32,.067,a,0xffe6ad,K.lamp);
}

function barrier(g,e,bar,ground) {
  const n=Math.max(1,Math.ceil(e.len/3.35)),len=e.len/n;
  const h=bar.kind==='retaining_wall'?Math.min(.78,bar.height_m||.78):bar.height_m||1.7;
  const hedge=bar.kind==='hedge', rail=bar.kind==='guard_rail'||bar.kind==='handrail';
  const wood=bar.material==='wood',masonry=bar.kind.includes('wall');
  const slats=!hedge&&!rail&&!masonry&&!wood&&!bar.variant && bar.material!=='metal';
  const color=hedge?0x5c7738:masonry?0x9b9389:rail?0xa9aba8:wood?0x966d4a:
    [0x47604c,0x64514a,0x7d4138,0x738487,0x6f6360,0x637664,0x475159][bar.variant||0];
  for(let j=0;j<n;j++){
    const u=j*len,v=u+len;
    const a=ground(...e.at(u)),b=ground(...e.at(v));
    const at=(t,z)=>e.at(t,0,(t===u?a:b)+z);
    if(rail||slats){
      g.beam(at(u,h),at(v,h),.097,rail?.146:.065,color,metal);
      if(slats){
        g.beam(at(u,.23),at(v,.23),.065,.077,color,metal);
        const count=Math.floor(len/.36);
        for(let i=1;i<count;i++){
          const t=i/count;g.wallBox(e,u+t*len,0,a+(b-a)*t+h*.55,.034,.05,h*.87,color,metal,5);
        }
      }
    }else{
      const k=hedge?K.hedge:masonry?con:wood?K.wood:K.corrugated;
      const d=hedge?.78:masonry?.31:.086;
      g.beam(at(u,h*.5-.061),at(v,h*.5-.061),d,h+.16,color,k,true);
      if(!hedge)g.beam(at(u,h+.015),at(v,h+.015),d+.084,.066,shade(color,1.11),metal);
    }
    if(!hedge){
      g.wallBox(e,u,0,a+h*.49,.139,.149,h+.24,iron,metal,1);
      if(j===n-1)g.wallBox(e,v,0,b+h*.49,.135,.145,h+.22,iron,metal,1);
    }
  }
}

function field(g,p,ground) {
  const ring=cleanRing(p.polygon_m), fit=axes(ring);
  if(!fit||fit.d<4||!inside(fit.x,fit.y,ring))return;
  const {x,y,w,d,angle}=fit,e=baseline(x,y,angle,w),z=ground(x,y);
  if(p.kind==='pitch'){
    if(w<9)return;
    for(const sign of [-1,1]){
      const s=w/2+sign*(w/2-1.05),width=Math.min(d*.34,5.96);
      const h=ground(...e.at(s,0));
      if(p.sport==='basketball'){
        g.wallBox(e,s,0,h+1.79,.15,.15,3.57,iron);
        g.wallBox(e,s-sign*.29,0,h+3.31,.105,1.87,1.15,0xdcd9bf);
        g.wallBox(e,s-sign*.64,0,h+3.01,.54,.093,.083,0xc35436);
      }else{
        for(const v of [-1,1])g.wallBox(e,s,v*width/2,h+1.03,.134,.134,2.12,0xe7e2cd);
        g.wallBox(e,s,0,h+2.09,.135,width+.13,.128,0xe7e2cd);
      }
    }
    for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      g.beam([...a,ground(...a)+.071],[...b,ground(...b)+.071],.115,.102,0xeae3d5);
    }
  }else{
    const t=w/2, post=0x836142;
    for(const u of [-.84,.84])for(const v of [-.83,.83])
      g.wallBox(e,t+u,v,z+1.68,.145,.145,3.36,post,K.wood,1);
    g.wallBox(e,t,0,z+1.43,1.91,1.94,.198,0xae763d,K.wood);
    g.wallBox(e,t,0,z+3.35,2.14,2.19,.25,0x477f91,metal);
    g.wallBox(e,t,0,z+3.68,1.49,1.48,.46,0x4c91a5,metal);
    g.wallBox(e,t,0,z+4.036,.735,.78,.28,0x539aab,metal);
    g.beam(e.at(t+.92,0,z+1.49),e.at(t+Math.min(w*.44,3.87),0,z+.16),.99,.138,0xd08b37,metal);
    for(let i=0;i<5;i++)g.wallBox(e,t-1.05,0,z+.34+i*.253,.272,1.15,.095,0xb45639,K.wood);
    if(w>12){
      for(const v of [-1.57,1.57])g.wallBox(e,t-4,v,z+1.24,.137,.129,2.56,iron);
      g.wallBox(e,t-4,0,z+2.5,.128,3.28,.135,iron);
      for(const v of [-.77,.77]){
        for(const side of [-.29,.29])g.wallBox(e,t-4,v+side,z+1.49,.035,.035,1.9,iron);
        g.wallBox(e,t-4,v,z+.49,.36,.755,.093,0x488ba2);
      }
    }
  }
}

function parapet(g,a,b,stone=false){
  const e=edge(a,b),iron=stone?0x354c4b:0x627372;
  if(e.len<.04)return;
  const pt=(t,h)=>e.at(t*e.len,0,a[2]+(b[2]-a[2])*t+h);
  g.beam(pt(0,.045),pt(1,.045),.23,.26,stone?0xaf9685:0xb1b1a6,con);
  g.beam(pt(0,1.08),pt(1,1.08),.105,.093,iron,metal);
  g.beam(pt(0,.38),pt(1,.38),.06,.062,iron,metal);
  const n=Math.ceil(e.len/(stone?1.64:2.55));
  for(let i=0;i<n;i++){
    upright(g,pt(i/n,.13),.96,.098,iron,metal);
    if(stone){
      g.beam(pt(i/n,.39),pt((i+.5)/n,1.05),.04,.04,iron,metal);
      g.beam(pt((i+.5)/n,1.05),pt((i+1)/n,.39),.04,.04,iron,metal);
    }
  }
}

// A shallow segmental arch below a continuous stone coping. Keep the
// carriageway level and never start another arch at an artificial cut.
function arch(g,a,b,z,bounds){
  const e=edge(a,b);
  if(e.len<8||e.len>44||[a,b].some(p=>clipEdge(p,p,bounds)))return;
  const n=Math.ceil(e.len/1.26),rise=Math.min(1.05,e.len*.065);
  const lip=(i,d)=>e.at(i/n*e.len,d,z-.42-rise*(2*i/n-1)**2);
  for(let i=0;i<n;i++){
    const col=i%3===0?0x927c6c:0x9f8979;
    for(const side of [-.24,.24]){
      const u=lip(i,side),v=lip(i+1,side);
      g.quad(u,v,[v[0],v[1],z-.16],[u[0],u[1],z-.16],col,con,undefined,.62,.94);
    }
    g.quad(lip(i,-.24),lip(i+1,-.24),lip(i+1,.24),lip(i,.24),0x6a574a,con);
  }
  for(const u of [0,e.len]){
    g.wallBox(e,u,0,z-1.11,.82,.86,1.96,0x927e70,con);
  }
}

export function bridges(g,env,ground,bounds){
  for(const b of bridgeSurfaces(env)){
    if(b.spans){
      const below=([x,y,z])=>[x,y,z-.62];
      for(const ring of b.spans)for(const [a,c,d] of triangles(cleanRing(ring))){
        g.tri(a,c,d,0x626364,K.asphalt);
        g.tri(below(d),below(c),below(a),0x6a6862,con);
      }
      for(let j=1;j<(b.divider||[]).length;j++){
        const a=b.divider[j-1],c=b.divider[j];
        const e=edge(a,c);
        for(const v of [-.21,.21])g.beam(e.at(0,v,a[2]+.025),e.at(e.len,v,c[2]+.025),.158,.02,0xeee4cc);
      }
      for(const [a,c] of b.parapets){
        g.quad(below(a),below(c),c,a,0xb6aea1,con);
        if(Math.max(a[2]-ground(...a),c[2]-ground(...c))<.32)continue;
        g.beam(a,c,.42,.29,0xb3ada1,con);
        parapet(g,a,c);
      }
      continue;
    }
    if(b.deck_z_m!=null){
      const ring=cleanRing(b.polygon_m),z=b.deck_z_m;
      g.cap(ring,[],z,0x948f86,con);
      g.cap(ring,[],z-.46,0x645e58,con,true);
      for(let j=0;j<ring.length;j++){
        const a=ring[j],c=ring[(j+1)%ring.length];
        if(clipEdge(a,c,bounds))continue;
        g.quad([...a,z-.46],[...c,z-.46],[...c,z],[...a,z],0x97867b,con,undefined,.59,1);
      }
      for(const path of b.railings||[]){
        for(let i=1;i<path.length;i++){
          const a=path[i-1],c=path[i];
          if(clipEdge(a,c,bounds))continue;
          parapet(g,[...a,z],[...c,z],true);
          arch(g,a,c,z,bounds);
          if(i===1||i===path.length-1){
            for(const pt of [i===1?a:null,i===path.length-1?c:null]){
              if(!pt)continue;
              upright(g,[...pt,z],1.16,.33,0x9c8679,con);
              upright(g,[...pt,z+1.16],.11,.42,0xc1ac9d,con);
            }
          }
        }
      }
      continue;
    }
    const p=b.profile,w=b.width_m*.5;
    if(p.length<2)continue;
    const road=roadKinds.has(b.kind),rail=['tram','rail','light_rail','subway'].includes(b.kind);
    const {pts,edges,sections}=bridgeGeometry(b);
    const period=paintPeriod(pts),dash=period*2.9/8.4;
    const marks=road?lanePaint(b,2*w,b.lanes||clamp(Math.round(2*w/3.5),1,5)):[];
    let distance=0;
    for(let i=0;i<edges.length;i++){
      const e=edges[i],a=sections[i],c=sections[i+1];
      const raised=b.profile.slice(i,i+2).some(p=>p.deck_z_m-p.ground_z_m>.32);
      if(!(b.viaduct&&road)&&(!rail||!b.shared))g.quad(a(a.half),c(c.half),c(-c.half),a(-a.half),road?0x626364:0xadaba2,road?K.asphalt:con);
      if(!b.shared){
        if(!b.approach)g.quad(a(-a.half,-.34),c(-c.half,-.34),c(c.half,-.34),a(a.half,-.34),0x6d706d,con);
        for(const s of [-1,1]){
          const v=s*a.half,u=s*c.half;
          const base=pt=>[pt[0],pt[1],b.approach?ground(...pt)-.29:pt[2]-.34];
          g.quad(base(a(v)),base(c(u)),c(u),a(v),0x9a968b,con,undefined,.62,1,[e.uy*s,-e.ux*s,0]);
          if(raised&&!b.station_forks?.some(k=>Math.abs(k-i-.5)<1.5)&&!b.forks?.some(k=>Math.abs(k-i-.5)<2))parapet(g,a(v-.11*s),c(u-.11*s));
        }
      }
      if((b.kind==='steps'||b.station_arm)&&Math.abs(pts[i][2]-pts[i+1][2])>.085){
        const n=Math.ceil(Math.abs(pts[i][2]-pts[i+1][2])/.17);
        for(let j=0;j<n;j++){
          const z=pts[i][2]+(pts[i+1][2]-pts[i][2])*(j+.5)/n;
          g.wallBox(e,(j+.5)*e.len/n,0,z,e.len/n,2*w,.17,0xada99f,con);
        }
      }
      if(!b.shared&&b.kind==='footway'&&(b.covered==='yes'||b.indoor==='yes'||(raised&&b.station))){
        for(const v of [-w,w]){
          if(b.station_forks?.some(k=>Math.abs(k-i-.5)<1.5))continue;
          g.beam(a(v),a(v,3.05),.106,.108,0x5c6973,metal);
          g.quad(a(v,.86),c(v,.86),c(v,2.84),a(v,2.84),0x5a7987,K.pane);
          g.beam(a(v,2.79),c(v,2.79),.14,.15,0xc43935,metal);
        }
        g.quad(a(w+.15,3),c(w+.15,3),c(-w-.15,3),a(-w-.15,3),0x9ca6a6,metal);
      }
      if(rail)for(const d of [-.762,.762])g.beam(a(d,.085),c(d,.085),.121,.122,0xa6a7a4,metal);
      for(const {offset,solid,thickness} of marks){
        // Interpolate on the very same mitres as the deck, including bends
        // and changes of width. A paint stripe needs just one flat quad.
        const side=section=>offset*(section.half-.39)/(w-.39);
        const at=(d,s)=>{
          const l=a(side(a)+s,.016),r=c(side(c)+s,.016);
          return l.map((v,j)=>v+(r[j]-v)*d/e.len);
        };
        const stripe=(u,v)=>{
          if(v-u<.005)return;
          const h=thickness*.5;
          g.quad(at(u,h),at(v,h),at(v,-h),at(u,-h),0xe1dbca);
        };
        if(solid)stripe(0,e.len);
        else for(let d=-((distance+dash*.5)%period);d<e.len;d+=period)
          stripe(Math.max(0,d),Math.min(e.len,d+dash));
      }
      distance+=e.len;
    }
    for(const pier of b.piers||[]){
      let nearest,gap=Infinity,top;
      for(const segment of edges){
        const {a,b}=segment,q=closest(pier.x_m,pier.y_m,a,b);
        if(q.d>=gap)continue;
        nearest=segment;gap=q.d;top=a[2]+(b[2]-a[2])*q.t-.31;
      }
      // Extend the footing beneath even the lowest water surface.
      const z=ground(pier.x_m,pier.y_m)-1.96,h=top-z;
      if(h>.3){
        const center=edge([pier.x_m,pier.y_m], [pier.x_m+nearest.ux,pier.y_m+nearest.uy]);
        const cap=Math.min(.59,(h-1.7)*.28);
        if(cap<=0)continue;
        g.wallBox(center,0,0,z+h-cap*.5,1.68,w*1.65,cap,0x9e9c95,con);
        for(const side of w>=4.5?[-w*.49,w*.49]:[0]){
          g.wallBox(center,0,side,z+(h-cap)*.5,1.16,Math.min(w,1.43),h-cap,0x898982,con);
        }
      }
    }
  }
}

function railSegment(g,e,tram,ground) {
  const count=Math.ceil(e.len/5.6);
  for(let i=0;i<count;i++){
    const u=i/count*e.len,v=(i+1)/count*e.len;
    for(const dir of [-1,1]){
      const a=e.at(u,dir*.762),b=e.at(v,dir*.762);
      a[2]=ground(...a)+(tram?.065:.18);b[2]=ground(...b)+(tram?.065:.18);
      g.beam(a,b,.119,tram?.073:.114,0x93908a,metal);
    }
    if(!tram){
      const size=Math.max(1,Math.floor((v-u)/1.04));
      for(let j=0;j<size;j++){
        const s=u+(j+.1)*(v-u)/size;
        g.wallBox(e,s,0,ground(...e.at(s))+.062,.268,2.52,.153,0x5b5146,K.wood,1);
      }
    }
  }
  if(tram) {
    const n=Math.max(1,Math.ceil(e.len/36));
    for(let i=0;i<n;i++){
      const u=e.len*i/n,v=e.len*(i+1)/n;
      const a=e.at(u),b=e.at(v);
      a[2]=ground(...a)+5.71;b[2]=ground(...b)+5.71;
      g.beam(a,b,.042,.044,0x4d4a3e);
      if(v-u>15){
        const pole=e.at(u,2.53,ground(...e.at(u,2.53)));
        upright(g,pole,6.41,.138,0x676863);
        g.beam([pole[0],pole[1],pole[2]+6.22],a,.071,.071,iron);
      }
    }
  }
}
function power(g,env,ground){
  for(const item of env.power_lines||[]){
    const high=item.kind==='line',width=high?4.7:1.04, h=high?23:7.8;
    const points=item.coords_m;
    for(let i=1;i<points.length;i++){
      const e=edge(points[i-1],points[i]), za=ground(...e.a),zb=ground(...e.b);
      if(high&&e.len>10){
        const a=e.a;
        const support=env.street_furniture.find(p=>p.kind==='power_tower'&&Math.hypot(p.x-a[0],p.y-a[1])<.9);
        if(support){
          for(let j=0;j<4;j++){
            const offset=j*Math.PI/2+e.angle;
            const pt=(o,r,z)=>[a[0]+Math.cos(o)*r,a[1]+Math.sin(o)*r,za+z];
            g.beam(pt(offset,3,-.6),pt(offset,.66,h+1),.213,.21,iron);
            for(let k=0;k<6;k++){
              const rise=h/6;
              g.beam(pt(offset,3-.396*k,k*rise),pt(offset+Math.PI*.5,3-.396*(k+1),(k+1)*rise),.118,.115,silver);
            }
          }
          for(const row of [0,3.8])g.wallBox(e,0,0,za+h-row,.55,width*2+.44,.365,silver,metal);
        }
      }
      const n=Math.ceil(e.len/24);
      for(const off of [-width,0,width]){
        const wire=f=>e.at(e.len*f,off,za*(1-f)+zb*f+h+((off===0&&high)?-3.8:0)-Math.sin(Math.PI*f)*Math.min(high?5:.91,e.len*.021));
        for(let j=0;j<n;j++)g.beam(wire(j/n),wire((j+1)/n),.056,.063,0x424341);
      }
    }
  }
}

function platforms(at,env,ground,labels){
  for(const p of env.platforms){
    const ring=cleanRing(p.polygon_m),box=axes(ring);
    if(!box||box.w<7)continue;
    const g=at(box.x,box.y),train=p.height_m!=null?p.height_m>.5:box.d>4.8&&box.w>20;
    const height=train?.92:.19;
    const point=([x,y])=>[x,y,ground(x,y)+height];
    for(const [a,b,c] of triangles(ring))g.tri(point(a),point(b),point(c),0xa19788,con);
    for(let i=0;i<ring.length;i++){
      const a=point(ring[i]),b=point(ring[(i+1)%ring.length]);
      const below=([x,y,z])=>[x,y,z-height-.22];
      g.quad(below(a),below(b),b,a,0x706d66,con);
      if(Math.hypot(a[0]-b[0],a[1]-b[1])>3)g.beam(a,b,.23,.062,0xf6d676);
    }
    const e=baseline(box.x,box.y,box.angle,box.w),n=Math.max(1,Math.floor(box.w/13));
    for(let j=0;j<n;j++){
      const u=e.len*(j+.5)/n,[x,y]=e.at(u),z=ground(x,y)+height;
      if(!inside(x,y,ring))continue;
      if(train){
        const w=Math.min(5.4,box.d*.71);
        g.wallBox(e,u,0,z+1.78,.27,.39,3.56,silver,metal);
        g.wallBox(e,u,0,z+3.36,.3,w,.26,iron,metal);
        g.wallBox(e,u,0,z+3.56,box.w/n+.02,w,.21,0xc0c6c3,metal);
        for(const v of [-1,1]){
          g.wallBox(e,u,v*w*.49,z+3.46,box.w/n,.112,.14,0xb23939,metal);
          g.wallBox(e,u,v*w*.28,z+3.34,4,.108,.094,0xfff0cc,K.light);
        }
        if(j%2===0)bench(g,x+e.ux*2,y+e.uy*2,z,e.angle);
      }
      if(!p.name||j%2)continue;
      const uv=labels.get(p.name,'#243646','#ffffff');
      if(!uv)continue;
      if(!train)upright(g,[x,y,z],2.65,.112,iron,metal);
      g.wallBox(e,u,0,z+2.45,3.1,.46,.83,iron,metal);
      for(const v of [-1,1])g.panel(e,u,v*.24,z+2.45,3,.75,0xffffff,K.sign,v>0?uv:[uv[2],uv[1],uv[0],uv[3]]);
    }
  }
}

export function streetDetails(at,tile,ground,labels){
  const env=tile.environment;
  platforms(at,env,ground,labels);
  for(const lamp of env.streetlamps)streetlamp(at(lamp.x_m,lamp.y_m),lamp,ground,env.context==='rural');
  for(const sf of env.street_furniture) furniture(at(sf.x,sf.y),sf,ground,labels);
  for(const bar of env.barriers){
    const pts=bar.coords_m;
    for(let i=1;i<pts.length;i++){
      const e=edge(pts[i-1],pts[i]);
      if(e.len>.1)barrier(at(...e.at(e.len*.5)),e,bar,ground);
    }
  }
  for(const play of env.playgrounds)field(at(...play.polygon_m[0]),play,ground);
  for(const rail of env.railways){
    if(rail.underground||rail.bridge||rail.layer>0)continue;
    for(let i=1;i<rail.coords_m.length;i++){
      const e=edge(rail.coords_m[i-1],rail.coords_m[i]);
      if(e.len>.1)railSegment(at(...e.at(e.len*.5)),e,rail.kind==='tram',ground);
    }
  }
  if(env.context!=='rural')for(const ring of env.curb_rings_m){
    let a=ring[0];
    for(let i=1;i<ring.length;i++){
      const b=ring[i],len=Math.hypot(b[0]-a[0],b[1]-a[1]);
      if(len<.52 && i<ring.length-1)continue;
      if(len>.12){
        const e=edge(a,b), count=Math.ceil(len/4.5);
        for(let j=0;j<count;j++){
          const start=e.at(len*j/count),end=e.at(len*(j+1)/count);
          start[2]=ground(...start)+.052;end[2]=ground(...end)+.052;
          at(...start).beam(start,end,.192,.163,0xa39e92,con);
        }
      }
      a=b;
    }
  }
}
function embankments(g,tile,ground){
  const shore=tile.terrain.shore;
  if(!shore)return;
  for(const rings of shore.banks)for(const [j,ring] of rings.entries()){
    const points=cleanRing(ring,j===0);
    for(let i=0;i<points.length;i++){
      const a=points[i],b=points[(i+1)%points.length];
      if(clipEdge(a,b,tile.bounds_m))continue;
      const e=edge(a,b),n=Math.ceil(e.len/2.5);
      if(e.len<.01)continue;
      const stone=bankDepth(shore,...a)>1;
      const vertex=d=>{
        const [x,y]=e.at(d),z=ground(x,y);
        return [[x,y,z-bankDepth(shore,x,y)-.12],[x,y,z+(stone?.09:.028)]];
      };
      let [low,high]=vertex(0);
      for(let k=1;k<=n;k++){
        const [bottom,top]=vertex(e.len*k/n);
        g.quad(bottom,low,high,top,stone?0x99877e:0x887453,stone?K.concrete:K.plain,undefined,.47,.97);
        if(stone){
          g.beam(high,top,.36,.19,0xb7a69a,K.concrete);
          g.beam([low[0],low[1],low[2]+.28],[bottom[0],bottom[1],bottom[2]+.28],.07,.32,0x645b51,K.concrete);
        }
        low=bottom;high=top;
      }
    }
  }
}

export function outerProps(g,tile,ground){
  const {environment:env}=tile;
  embankments(g,tile,ground);
  bridges(g,env,ground,tile.bounds_m);
  power(g,env,ground);
  for(const s of env.street_furniture){
    if(['chimney','mast','water_tower'].includes(s.kind)){
      const h=clamp(s.height_m||23,4,125), w=s.kind==='mast'?.34:s.kind==='chimney'?2.17:3.85;
      const v=ground(s.x,s.y);
      upright(g,[s.x,s.y,v],h,w,0x867c6f,con);
      if(s.kind==='water_tower')g.box(s.x,s.y,v+h-1.6,w*1.6,w*1.6,4.81,0,0x9b624c,metal);
      if(s.kind==='chimney')for(let j=0;j<3;j++)
        g.box(s.x,s.y,v+h*(.97-.085*j),w+.08,w+.08,h*.043,0,0xba5341);
    }
  }
}
