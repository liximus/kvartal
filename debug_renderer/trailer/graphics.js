import {Matrix4,Vector3} from '../vendor/three.js';
import {TRAILER_META} from './storyboard.js';

const amber='#ffcb59', paper='#fffaf1';
const ramp=(a,b,t)=>Math.max(0,Math.min(1,(t-a)/(b-a)));
function smooth(a,b,t){
  const u=ramp(a,b,t);
  return u*u*(3-2*u);
}

// Draw the actual game tiles once per shot. The canvas is a plane in metres,
// projected by the same view and lens as the city underneath the wipe.
function plan(world,map){
  const canvas=document.createElement('canvas');
  const [x,y]=map.pin, elevation=world.height(x,y);
  const half=800, density=2.5;
  canvas.width=canvas.height=2*half*density;
  const c=canvas.getContext('2d',{alpha:false});
  c.fillStyle='#102032';
  c.fillRect(0,0,canvas.width,canvas.height);
  c.scale(density,-density);
  c.translate(half-x,-half-y);
  c.lineJoin=c.lineCap='round';
  const tiles=Array.from(world.tiles.values()).filter(t=>t.ready&&
    Math.abs(t.cx*world.size-x)<half+world.size/2&&Math.abs(t.cy*world.size-y)<half+world.size/2).map(t=>t.data);
  function trace(points,close=true){
    if(!points?.length)return;
    c.moveTo(...points[0]);
    for(let i=1;i<points.length;i++)c.lineTo(...points[i]);
    if(close)c.closePath();
  }
  for(const [key,color] of [['green_areas','#1c4646'],['water','#167090'],['sidewalks','#334554'],
    ['unified_asphalt','#75868b'],['buildings','#304860']]){
    c.fillStyle=color;
    for(const tile of tiles)for(const obj of (key==='buildings'?tile.buildings:tile.environment[key])||[]){
      c.beginPath();
      trace(obj.exterior_m||obj.footprint_m||obj.polygon_m);
      for(const hole of obj.holes_m||[])trace(hole);
      c.fill('evenodd');
      if(key==='buildings'){
        c.strokeStyle='#8198a8'; c.lineWidth=.52; c.stroke();
      }
    }
  }
  const crossings=[];
  for(const tile of tiles)for(const bridge of tile.environment.bridges||[]){
    const pts=bridge.profile.map(p=>[p.x_m,p.y_m]);
    c.beginPath();trace(pts,false);
    c.lineWidth=bridge.width_m;c.strokeStyle='#75868b';c.stroke();
    if(bridge.kind==='primary'&&pts.some(([a,b])=>Math.hypot(a-x,b-y)<30))crossings.push(pts);
  }
  for(const tile of tiles)for(const road of tile.environment.roads_centerlines){
    if(road.underground)continue;
    c.beginPath();trace(road.coords_m,false);
    const focus=road.name===map.road;
    c.lineWidth=focus?3.5:road.kind==='service'?.45:1;
    c.strokeStyle=focus?amber:'#c2d3d9';
    c.stroke();
  }
  for(const pts of crossings){
    c.beginPath();trace(pts,false);c.strokeStyle=amber;c.lineWidth=3.5;c.stroke();
  }
  const model=new Matrix4().set(
    1/density,0,0,x-half,
    0,0,1,elevation,
    0,1/density,0,-y-half,
    0,0,0,1);
  return {canvas,model,pin:new Vector3(x,elevation,-y)};
}

function type(c,value,x,y,size,weight,color,tracking=0,align='left'){
  c.font=weight+' '+size+'px Adwaita, sans-serif';
  c.letterSpacing=tracking+'px';
  c.fillStyle=color;
  c.textAlign=align;
  c.fillText(value,x,y);
}

// A graphic match between the chosen name and the city in the next shot.
// Times of the eight keystrokes and confirmation match the soundtrack.
function citySearch(c,H,t,name){
  const show=smooth(.03,.46,t);
  const confirm=smooth(3.21,3.46,t);
  const exit=smooth(3.63,4,t);
  c.save();
  c.globalAlpha=show*(1-exit);
  c.fillStyle='#051224a8';c.fillRect(0,0,1920,H);
  c.translate(960,H*.5+22*(1-show));
  c.shadowColor='#03081299';c.shadowBlur=14;
  type(c,'Перенесись в любой город',0,-70,88,850,paper,-2,'center');
  c.shadowBlur=0;
  const u=smooth(.4,.8,t);
  c.globalAlpha*=u;
  c.translate(0,65+24*(1-u));
  c.fillStyle='#0a1a2c';
  c.beginPath();c.roundRect(-415,-72,830,144,72);c.fill();
  c.lineWidth=3;c.strokeStyle=confirm>0?amber:'#fffcf0b0';c.stroke();
  c.strokeStyle=amber;c.lineWidth=6;c.lineCap='round';
  c.beginPath();c.arc(-342,-4,19,0,2*Math.PI);
  c.moveTo(-328,10);c.lineTo(-313,25);c.stroke();
  const text=name.slice(0,[1.02,1.21,1.39,1.58,1.74,1.91,2.03,2.21].filter(at=>t>=at).length);
  type(c,text,-273,22,65,790,paper,-1);
  if(t<2.6||t<3.19&&t>2.91){
    c.fillStyle=amber;c.fillRect(-269+c.measureText(text).width,-32,4,65);
  }
  c.translate(340,0);
  const button=1-.12*Math.sin(confirm*Math.PI);
  c.scale(button,button);
  c.beginPath();c.arc(0,0,51,0,2*Math.PI);c.fillStyle=amber;c.fill();
  c.strokeStyle='#0b1c2d';c.lineJoin='round';
  c.beginPath();c.moveTo(-20,0);c.lineTo(19,0);
  c.moveTo(2,-17);c.lineTo(19,0);c.lineTo(2,17);c.stroke();
  c.restore();
}

export class Graphics {
  constructor(root){
    root.innerHTML='<div class="plan"></div><canvas class="titles"></canvas>';
    this.plane=root.firstChild;
    this.canvas=root.lastChild;
    this.ctx=this.canvas.getContext('2d');
  }
  prepare(scene,world){
    this.plane.replaceChildren();
    this.map=scene.map?plan(world,scene.map):null;
    if(this.map)this.plane.append(this.map.canvas);
  }
  draw(scene,t,camera){
    const c=this.ctx,canvas=this.canvas;
    const w=innerWidth,h=innerHeight;
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    // Work in a 1920-wide layout. The text stays optically stable while the camera dives.
    const W=1920,H=h*W/w;
    c.setTransform(w/W,0,0,w/W,0,0);
    c.clearRect(0,0,W,H);
    const progress=scene.map?ramp(...scene.map.reveal,t):1;
    const cut=smooth(0,1,progress);
    const opacity=scene.map?.enter?smooth(...scene.map.enter,t):1;
    this.plane.style.opacity=opacity;
    this.plane.hidden=cut>=1||!opacity;
    if(!this.plane.hidden){
      const {model,pin,canvas:sheet}=this.map;
      const vp=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      const screen=new Matrix4().set(w/2,0,0,w/2,0,-h/2,0,h/2,0,0,0,0,0,0,0,1);
      const m=screen.multiply(vp).multiply(model);
      // The plane is flat. Keep a non-singular Z axis for CSS compositors.
      m.elements[10]=1;
      sheet.style.transform='matrix3d('+m.elements.join(',')+')';
      this.plane.style.clipPath='inset(0 0 0 '+cut*100+'%)';
      const p=pin.clone().project(camera),x=(p.x+1)*W/2,y=(1-p.y)*H/2;
      c.save();
      const pinTime=scene.map.enter?.[1]??0;
      c.globalAlpha=opacity*smooth(pinTime-.08,pinTime+.30,t)*(1-smooth(.2,.43,cut));
      const cycle=t%1;
      c.strokeStyle=amber;
      c.lineWidth=3;
      c.beginPath();c.arc(x,y,15+cycle*65,0,2*Math.PI);
      c.save();c.globalAlpha*=1-cycle;c.stroke();c.restore();
      c.beginPath();c.arc(x,y,13,0,2*Math.PI);c.fillStyle=amber;c.fill();
      c.strokeStyle=paper;c.lineWidth=4;c.stroke();
      c.shadowColor='#081729';c.shadowBlur=6;
      c.font='720 28px Adwaita, sans-serif';c.letterSpacing='0px';
      const labelWidth=c.measureText(scene.map.street).width+44;
      c.fillStyle='#06182ef5';c.beginPath();
      c.roundRect(x-labelWidth/2,y-74,labelWidth,52,16);c.fill();
      type(c,scene.map.street,x,y-37,28,720,paper,0,'center');
      c.restore();
      if(cut>0){
        c.save();c.shadowColor=amber;c.shadowBlur=15;
        c.fillStyle=amber;c.fillRect(cut*W-2,0,4,H);
        c.restore();
      }
    }
    const vignette=c.createRadialGradient(960,H*.45,365,960,H*.45,1160);
    vignette.addColorStop(0,'#07132300');vignette.addColorStop(1,'#06132259');
    c.fillStyle=vignette;c.fillRect(0,0,W,H);
    if(scene.destination)citySearch(c,H,t,scene.destination);
    if(scene.opening!=null && t<6){
      const time=scene.opening+t;
      const enter=smooth(.19,.75,time),out=1-smooth(5.36,5.92,time);
      c.save();
      const shade=c.createLinearGradient(0,H*.39,0,H);
      shade.addColorStop(0,'#05132400');
      shade.addColorStop(.83,'#051324c7');
      shade.addColorStop(1,'#051324b8');
      c.globalAlpha=enter*out;
      c.fillStyle=shade;c.fillRect(0,0,W,H);
      c.shadowColor='#080c1aab';c.shadowBlur=12*w/W;
      const y=H*.718;
      type(c,'А если бы твой город',960,y+24*(1-enter),89,820,paper,-2,'center');
      const u=smooth(2.42,2.98,time);
      c.globalAlpha=u*out;
      type(c,'стал игрой?',960,y+112+25*(1-u),112,870,amber,-3,'center');
      c.restore();
      if(time<1.2){
        c.save();
        c.globalAlpha=1-smooth(0,1.2,time);
        c.fillStyle="#000";c.fillRect(0,0,W,H);
        c.restore();
      }
    }
    for(const [a,b,label,line,accent] of scene.cues||[]){
      if(t<a||t>=b)continue;
      c.save();
      const top=['car','bus','rail'].includes(scene.id);
      const entry=smooth(a,a+.37,t),fade=1-smooth(b-.34,b,t);
      const baseline=top?198:H-(accent?196:108);
      const y=baseline-89;
      const grad=c.createLinearGradient(0,top?0:H,0,top?361:H-(accent?550:386));
      grad.addColorStop(0,'#05101ef5');grad.addColorStop(.52,'#05101e9e');grad.addColorStop(1,'#05101e00');
      c.globalAlpha=entry*fade;
      c.fillStyle=grad;c.fillRect(0,0,W,H);
      c.fillStyle=amber;
      if(scene.mode==='bus-ride'){
        // Public address indicator in the same position as the location rule.
        for(let i=0;i<7;i++){
          const level=5+(9+7*Math.sin(t*21+i*3.86))*Math.sin(Math.PI*i/6);
          c.fillRect(111+i*8,y-10-level,5,level*2);
        }
      }else c.fillRect(112,y-13,52*entry,5);
      c.shadowColor='#05101e99';c.shadowBlur=6*w/W;
      type(c,label.toUpperCase(),187,y,28,750,paper,3.8);
      for(const [i,text] of [line,accent].entries()){
        if(!text)continue;
        const u=smooth(a+.065+i*.12,a+.47+i*.12,t);
        c.globalAlpha=u*fade;
        type(c,text,107,baseline+88*i+20*(1-u),accent?84:74,840,i?amber:paper,-2);
      }
      c.restore();
    }
    if(scene.mode==='end-card'){
      c.save();
      c.fillStyle='rgba(4,14,30,'+(.72*smooth(0,1.3,t))+')';
      c.fillRect(0,0,W,H);
      c.translate(960,H*.5);
      const scale=1+.026*t/scene.duration;
      c.scale(scale,scale);
      for(let i=0;i<TRAILER_META.title.length;i++){
        const u=smooth(.14+i*.055,.65+i*.055,t);
        c.globalAlpha=u;
        type(c,TRAILER_META.title[i],(i-3)*152,-42+34*(1-u),198,900,paper,0,'center');
      }
      c.globalAlpha=smooth(.88,1.34,t);
      type(c,'ДОСТУПНО НА',0,78,33,740,amber,5,'center');
      const platforms=TRAILER_META.platforms;
      c.font='740 59px Adwaita, sans-serif';c.letterSpacing='-1px';
      const widths=platforms.map(name=>c.measureText(name).width);
      let x=-.5*(widths.reduce((sum,v)=>sum+v,0)+88*(platforms.length-1));
      platforms.forEach((name,i)=>{
        const u=smooth(1.09+i*.07,1.52+i*.07,t);
        c.globalAlpha=u;
        if(i){c.fillStyle=amber;c.beginPath();c.arc(x-44,153,6,0,2*Math.PI);c.fill();}
        type(c,name,x,174+15*(1-u),59,740,paper,-1);
        x+=widths[i]+88;
      });
      c.globalAlpha=.87*smooth(1.24,1.74,t);
      type(c,'Данные карты © OpenStreetMap contributors',0,H*.415,26,550,paper,.4,'center');
      c.restore();
    }
    const black=scene.mode==='end-card'?smooth(scene.duration-1,scene.duration-.08,t):
      scene.opening===0?1-smooth(0,.27,t):0;
    if(black>0){c.fillStyle='rgba(0,0,0,'+black+')';c.fillRect(0,0,W,H);}
  }
}
