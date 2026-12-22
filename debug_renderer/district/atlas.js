import {mapLinks} from './maplinks.js';
import {Basemap} from './basemap.js';
import {$,node,icon} from './icons.js';
import {cell,key} from './world.js';
import {clamp} from './geometry.js';
import {LabelSpace,houseAt,sameHouse,roadLabels} from './cartography.js';

export const distance=d=>d>=1000?(d/1000).toFixed(1).replace('.',',')+' км':Math.round(d)+' м';
export const distTo=(player,p)=>Math.hypot(player.x-p.x_m,player.y-p.y_m);
const quantize=p=>Math.round(p.x_m)+','+Math.round(p.y_m);
const format=p=>p.lat==null?null:p.lat.toFixed(5)+', '+p.lon.toFixed(5);
const targetIcon=p=>p.kind==='Дом'||p.kind==='Здание'?'building':p.kind==='Улица'?'map':'pin';

function simplify(t){
  if(t.overview)return t.overview;
  const env=t.data.environment;
  return t.overview={
    r:env.roads_centerlines.map(r=>[r.coords_m,r.width_m,r.name]),
    l:env.railways.filter(r=>!r.underground&&r.kind!=='subway').map(r=>r.coords_m),
    metro:env.railways.filter(r=>r.kind==='subway').map(r=>[r.coords_m,r.routes?.[0]?.color]),
    stops:env.rail_stops||[],
    b:t.data.buildings.map(b=>b.footprint_m),
    houses:t.data.buildings.map(b=>[...b.centroid_m,b.address,b.name,b.id,b.holes_m]),
    g:env.green_areas.map(g=>g.polygon_m||g.exterior_m),
    gh:env.green_areas.map(g=>g.holes_m),wh:env.water.map(w=>w.holes_m),
    w:env.water.map(w=>w.polygon_m||w.exterior_m),p:env.paths?.filter(p=>!p.underground).map(a=>a.coords_m)||[],
    br:env.bridges.map(b=>[b.profile.map(p=>[p.x_m,p.y_m]),b.width_m]),
    shops:(env.storefronts||[]).map(p=>[p.x_m,p.y_m,p.name]),
    n:t.data.buildings.filter(b=>b.address).map(b=>[...b.centroid_m,b.address?.split(', ').pop()]),
  };
}
function arrow(c,u,v,yaw,r){
  c.save();c.translate(u,v);c.rotate(-yaw);
  c.beginPath();c.moveTo(0,-r*1.22);c.lineTo(r*.86,r*.9);c.lineTo(0,r*.54);c.lineTo(-r*.86,r*.9);c.closePath();
  c.strokeStyle='#16221f';c.lineWidth=r*.32;c.stroke();
  c.fillStyle='#ffcd68';c.fill();c.restore();
}
function marker(c,u,v,selected){
  c.beginPath();c.arc(u,v,selected?9:5,0,Math.PI*2);
  c.fillStyle=selected?'#ffcd68':'#fff3c8';c.fill();c.lineWidth=2.6;c.strokeStyle='#222924';c.stroke();
  if(selected){c.beginPath();c.arc(u,v,3,0,Math.PI*2);c.fillStyle='#15211e';c.fill();}
}
function base(c,x,y,scale,width,height,world,tileFor,selected){
  const u=width/2,v=height/2,s=world.size,px=1/scale;
  const a=cell(x-u*px,s),b=cell(x+u*px,s),f=cell(y-v*px,s),g=cell(y+v*px,s);
  const tiles=[];
  c.save();c.translate(u,v);c.scale(scale,-scale);c.translate(-x,-y);
  function path(pts,close=false){
    if(!pts?.length)return;
    c.moveTo(pts[0][0],pts[0][1]);
    for(let i=1;i<pts.length;i++)c.lineTo(pts[i][0],pts[i][1]);
    if(close)c.closePath();
  }
  function line(pts,color,w){
    c.beginPath();path(pts);c.strokeStyle=color;c.lineWidth=w;c.stroke();
  }
  function polygon(pts,holes,color,edge,weight){
    c.beginPath();path(pts,true);
    if(holes)for(const hole of holes)path(hole,true);
    c.fillStyle=color;c.fill('evenodd');
    if(edge){c.strokeStyle=edge;c.lineWidth=weight*px;c.stroke();}
  }
  for(const entry of world.cache.values()){
    const {cx,cy}=entry;
    if(cx<a||cx>b||cy<f||cy>g)continue;
    const t=tileFor(entry.key);
    if(t)tiles.push(t);
    c.fillStyle=t?'#1e3242':world.info.cache_only?'#294556':'#29455666';
    c.fillRect((cx-.5)*s,(cy-.5)*s,s+.65*px,s+.65*px);
  }
  c.lineCap=c.lineJoin='round';
  for(const t of tiles){
    for(let i=0;i<t.g.length;i++)polygon(t.g[i],t.gh?.[i],'#2d564e');
    for(let i=0;i<t.w.length;i++)polygon(t.w[i],t.wh?.[i],'#226c97');
    if(scale>.54)for(const z of t.p||[])line(z,'#8dacaa85',Math.max(px,1.22));
  }
  if(scale>.095)for(const t of tiles){
    for(let i=0;i<t.b.length;i++)polygon(t.b[i],t.houses?.[i]?.[5],
      '#52687b',scale>.48?'#142d40':null,1);
  }
  for(const t of tiles){
    for(const z of t.l)line(z,'#bb98aa',Math.max(1.7,1.3*px));
    if(scale>.52){
      c.setLineDash([3.2,3.8]);
      for(const z of t.l)line(z,'#493f55',1);
      c.setLineDash([]);
    }
    if(scale>.38)for(const [z,w] of t.r)line(z,'#182c3f',w+1.9*px);
  }
  for(const t of tiles){
    for(const [z,w] of t.r)line(z,w>8?'#d9b786':w>4?'#96aaba':'#698496',Math.max(w,1.08*px));
    for(const [z,w] of t.br||[])line(z,'#c7c7b6',Math.max(w,px));
  }
  for(const t of tiles){
    for(const [z,color] of t.metro||[])line(z,/^#[a-f0-9]{6}$/i.test(color)?color:'#42c1dd',Math.max(3,2.4*px));
    for(const p of t.stops||[]){
      c.beginPath();c.arc(p.x,p.y,4*px,0,Math.PI*2);c.fillStyle='#fffcde';c.fill();
      c.strokeStyle=p.mode==='subway'?'#2086a1':'#a13643';c.lineWidth=1.6*px;c.stroke();
    }
    if(selected&&scale>.095)for(let i=0;i<t.b.length;i++){
      const h=t.houses?.[i];
      if(sameHouse(h,selected))polygon(t.b[i],h[5],'#ffc46ca3','#ffda86',2.2);
    }
  }
  c.restore();return tiles;
}

export class Atlas {
  constructor(game){
    Object.assign(this,{game,world:game.world,player:game.player,labels:[],regions:[],summaries:new Map(),requested:new Set(),
      selected:null,target:null,scale:.92,queryId:0,stamp:-1,lastMini:0});
    this.canvas=$('map');this.ctx=this.canvas.getContext('2d',{alpha:false});
    this.mini=$('mini').getContext('2d',{alpha:false});
    this.drawer=$('atlas').querySelector('.drawer');
    this.stopFlight=()=>{cancelAnimationFrame(this.flight);this.flight=0;};
    this.listen();
    this.background=new Basemap(this);
    this.reset();
  }
  reset(){
    this.background.clear();
    this.target=this.selected=null;this.stamp=-1;
    this.summaries.clear();this.requested.clear();this.labels=[];this.regions=[];
    $('target').hidden=true;
    this.storage='district.saved.'+this.world.info.origin.join('_');
    try{this.saved=JSON.parse(localStorage.getItem(this.storage)||'[]').filter(p=>Number.isFinite(p.x_m+p.y_m));}
    catch{this.saved=[];}
    const info=this.world.info;
    fetch((info.prefix||'')+'/api/regions').then(r=>r.json()).then(data=>{
      if(info!==this.world.info)return;
      this.regions=data.regions;this.labels=data.labels;
      this.collections();this.dirty();
    }).catch(()=>this.collections());
  }
  get active(){return !$('atlas').hidden;}
  get sheet(){return !!$('grip').offsetHeight;}
  miniMap(time) {
    if(time-this.lastMini<.119||this.active||document.body.classList.contains('cinema')||!this.game.settings.radar)return;
    this.lastMini=time;
    const {x,y,yaw,alt,mode}=this.player,c=this.mini;
    const scale=mode==='drive'?.945:mode==='drone'?clamp(125/alt,.38,1.42):1.66;
    if(!this.back)this.back=new OffscreenCanvas(540,540);
    if(this.stamp!==this.world.revision||Math.abs(this.mx-x)*scale>68||Math.abs(this.my-y)*scale>68||Math.abs(this.ms-scale)>.07){
      this.mx=x;this.my=y;this.ms=scale;this.stamp=this.world.revision;
      const back=this.back.getContext('2d',{alpha:false});
      back.fillStyle='#1c2727';back.fillRect(0,0,540,540);
      base(back,x,y,scale,540,540,this.world,id=>{
        const t=this.world.tiles.get(id);return t?.ready?simplify(t):null;
      });
    }
    const mx=90+(x-this.mx)*this.ms,my=90-(y-this.my)*this.ms;
    c.drawImage(this.back,mx,my,360,360,0,0,360,360);
    c.lineWidth=2;c.strokeStyle='#ffd57945';c.fillStyle='#ffd2781c';
    c.beginPath();c.moveTo(180,180);c.arc(180,180,118,-yaw-2.17,-yaw-.97);c.closePath();c.fill();
    c.beginPath();c.arc(180,180,36,0,Math.PI*2);c.stroke();
    if(this.target){
      const dx=this.target.x_m-x,dy=y-this.target.y_m,s=Math.min(this.ms,150/Math.max(1,Math.hypot(dx,dy)));
      marker(c,180+dx*s,180+dy*s,true);
    }
    const mpPeers=this.game.mp?.getMinimapPeers?.();
    if(mpPeers?.length){
      for(const peer of mpPeers){
        const dx=peer.x-x,dy=y-peer.y,d=Math.hypot(dx,dy);
        const s=Math.min(this.ms,152/Math.max(1,d));
        c.beginPath();c.arc(180+dx*s,180+dy*s,6.5,0,Math.PI*2);
        c.fillStyle=peer.color||'#5eead4';c.fill();
        c.lineWidth=2;c.strokeStyle='#ffffff';c.stroke();
      }
    }
    arrow(c,180,180,yaw,19);
  }
  tile(id) {
    const t=this.world.tiles.get(id);
    if(t?.ready)return simplify(t);
    return this.summaries.get(id);
  }
  async more(ids) {
    if(this.pending||!ids.length)return;
    this.pending=true;
    const keys=ids.slice(0,18);
    keys.forEach(n=>this.requested.add(n));
    try{
      const info=this.world.info;
      const data=await fetch((info.prefix||'')+'/api/map?keys='+keys.join(',')).then(r=>r.json());
      if(info!==this.world.info)return;
      for(const [id,m] of Object.entries(data.tiles)){
        this.summaries.set(id,m);
        if(this.summaries.size>115){
          const old=this.summaries.keys().next().value;
          this.summaries.delete(old);this.requested.delete(old);
        }
      }
    }catch{this.game.notify('Часть карты недоступна');}
    finally{this.pending=false;this.dirty();}
  }
  open(){
    $('atlas').hidden=false;$('map-content').scrollTop=0;this.fold(false);
    this.visibleTiles=[];$('clear-search').hidden=true;$('quick').hidden=false;
    this.scale=1.02;this.x=this.player.x;this.y=this.player.y;
    this.selected=null;
    $('chosen').hidden=true;$('results').replaceChildren();$('address').value='';
    this.collections();this.dirty();
    if(!this.sheet&&!this.game.settings.touch)$('address').focus({preventScroll:true});
    else this.drawer.querySelector('.close').focus({preventScroll:true});
  }
  close(){
    this.queryId++;clearTimeout(this.timer);
    this.stopFlight();this.clearGestures();this.visibleTiles=[];
    this.background.clear();$('atlas').hidden=true;
  }
  dirty(){
    if(!this.active||this.paintPending)return;
    this.paintPending=true;requestAnimationFrame(()=>{this.paintPending=false;if(this.active)this.paint();});
  }
  fold(compact){
    $('atlas').classList.toggle('compact',compact);
    $('grip').setAttribute('aria-expanded',String(!compact));
    $('grip').setAttribute('aria-label',compact?'Показать список':'Свернуть список');
    if(compact)$('address').blur();
    this.dirty();
  }
  flyTo(x,y,scale){
    this.stopFlight();
    scale=clamp(scale,.001,6);
    const x0=this.x,y0=this.y,s0=this.scale;
    const d=Math.hypot(x0-x,y0-y)*Math.min(scale,s0);
    const duration=this.game.settings.motion?clamp(185+d*.22+Math.abs(Math.log(scale/s0))*65,190,510):0;
    const zoomOut=Math.min(3.2,Math.log1p(d/1000));
    const start=performance.now();
    const update=now=>{
      const t=duration?clamp((now-start)/duration,0,1):1;
      const ease=t*t*(3-2*t);
      this.x=x0+(x-x0)*ease;this.y=y0+(y-y0)*ease;
      this.scale=t===1?scale:Math.max(.001,s0*Math.exp(Math.log(scale/s0)*ease-4*ease*(1-ease)*zoomOut));
      this.flight=t<1?requestAnimationFrame(update):0;
      this.dirty();
    };
    update(start);
  }
  viewport(){
    const left=this.sheet?0:this.drawer.offsetLeft+this.drawer.offsetWidth;
    const height=this.sheet?this.drawer.offsetTop:innerHeight;
    return {left,width:Math.max(1,innerWidth-left),height:Math.max(1,height)};
  }
  paint(){
    const c=this.ctx,s=this.scale,dpr=Math.min(devicePixelRatio,1.75);
    const {left,width:w,height:h}=this.viewport();
    if(this.canvas.width!==Math.floor(innerWidth*dpr)||this.canvas.height!==Math.floor(innerHeight*dpr)){
      this.canvas.width=innerWidth*dpr;this.canvas.height=innerHeight*dpr;
    }
    c.setTransform(dpr,0,0,dpr,0,0);c.fillStyle='#132232';c.fillRect(0,0,innerWidth,innerHeight);
    c.save();c.translate(left,0);
    const u=x=>w*.5+(x-this.x)*s,v=y=>h*.5-(y-this.y)*s;
    const stride=Math.pow(10,Math.ceil(Math.log10(42/s)));
    c.strokeStyle='#e3f6e90a';c.lineWidth=1;
    for(let x=u(0)% (stride*s);x<w;x+=stride*s){c.beginPath();c.moveTo(x,0);c.lineTo(x,h);c.stroke();}
    for(let y=v(0)% (stride*s);y<h;y+=stride*s){c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();}
    const cellOf=n=>cell(n,this.world.size);
    const x0=cellOf(this.x-w/(2*s)),x1=cellOf(this.x+w/(2*s)),y0=cellOf(this.y-h/(2*s)),y1=cellOf(this.y+h/(2*s));
    const need=(x1-x0+1)*(y1-y0+1);
    let known=0;
    if(need<=80)for(let i=x0;i<=x1;i++)for(let j=y0;j<=y1;j++)if(this.world.cache.has(key(i,j)))known++;
    const missing=[];
    const detailed=s>.07&&need<=86;
    if(!detailed||known<need)this.background.paint(c,this.x,this.y,s,w,h);else this.background.clear();
    const chosen=this.selected||this.target;
    const tiles=base(c,this.x,this.y,s,w,h,this.world,id=>{
      if(!detailed)return null;
      const tile=this.tile(id);
      if(!tile&&!this.requested.has(id))missing.push(id);
      return tile;
    },chosen);
    this.visibleTiles=tiles;
    if(!this.flight)this.more(missing);
    const space=new LabelSpace(w,h);
    const draw=(text,x,y,size,color,repeat=0)=>space.draw(c,text,x,y,size,color,0,repeat);
    space.reserve(u(this.player.x),v(this.player.y),30,30,0,true);
    if(chosen&&!chosen.outside)space.reserve(u(chosen.x_m),v(chosen.y_m),23,23,0,true);
    for(const p of this.saved)space.reserve(u(p.x_m),v(p.y_m),14,14,0,true);
    for(const el of [$('atlas-tools'),$('scale'),$('legend'),$('atlas').querySelector('.attribution')]){
      if(el.offsetWidth)space.reserve(el.offsetLeft-left+el.offsetWidth/2,el.offsetTop+el.offsetHeight/2,el.offsetWidth,el.offsetHeight,0,true);
    }
    for(const t of tiles)for(const p of t.stops||[])if(s>.18)draw(p.name,u(p.x),v(p.y)-17,14,'#ffe7b5',340);
    for(const p of (detailed?this.labels:this.regions)){
      if(p.kind==='СНТ'&&s<.38)continue;
      const station=['Станция','Метро'].includes(p.kind);
      if(station&&s<.28)continue;
      const px=u(p.x_m),py=v(p.y_m);
      if(p.kind==='Метро'&&/^Метро · (?:Вход|[0-9])/i.test(p.name)){
        if(s<.95)continue;
        const entry=p.name.replace(/^Метро · /,'');
        draw('М'+(entry==='Вход'?'':' · '+entry),px,py,12,'#ffb4bc',80);continue;
      }
      draw(p.name,px,py,station?14:15,station?'#ffb4bc':'#ffedcb',Math.max(260,380*s));
    }
    if(s>.32)roadLabels(space,c,tiles,u,v);
    if(s>1.5)for(const t of tiles)for(const [x,y,name] of t.shops||[])if(name)draw(name,u(x),v(y),12,'#ffc980');
    if(s>1.16)for(const t of tiles)for(const [x,y,number] of t.n||[]){
      if(number?.length<8&&/\d/.test(number))draw(number,u(x),v(y),11,'#d4dfd9');
    }
    for(const p of this.saved)marker(c,u(p.x_m),v(p.y_m),false);
    arrow(c,u(this.player.x),v(this.player.y),this.player.yaw,12);
    if(chosen&&!chosen.outside)marker(c,u(chosen.x_m),v(chosen.y_m),true);
    c.restore();
    const length=[5,10,20,50,100,200,500,1000,2000,5000,10000,20000].find(n=>n*s>59)||50000;
    $('scale').textContent=distance(length);$('scale').style.width=length*s+'px';
  }
  row(p,fn,star=false){
    const button=node('button',null,'row');
    const title=node('span',p.name);
    button.title=p.name;
    const kind=p.kind||'Место';
    title.append(node('small',kind+(p.outside?' · Другой регион':' · '+distance(distTo(this.player,p)))));
    button.append(icon(star?'star':targetIcon(p)),title);
    button.onclick=fn;
    return button;
  }
  collections(){
    const recent=$('recent');
    recent.replaceChildren();
    try{
      const history=JSON.parse(localStorage.getItem('district.regions')||'[]').filter(p=>
        Math.abs(p.lat-this.world.info.origin[0])+Math.abs(p.lon-this.world.info.origin[1])>.00002);
      if(history.length)recent.append(node('h2','Недавние города'),...history.map(p=>this.row(p,()=>this.choose(p))));
    }catch{}
    $('regions').replaceChildren(...this.regions.map(p=>this.row(p,()=>this.choose(p))));
    $('saved').replaceChildren();
    if(this.saved.length){
      $('saved').append(node('h2','Избранное'),...this.saved.map(p=>this.row(p,()=>this.choose(p),true)));
    }
    let near=[];
    const names=new Set();
    for(const t of this.world.tiles.values())if(t.ready){
      const env=t.data.environment;
      for(const b of t.data.buildings){
        if(b.name&&b.area_m2>150)near.push({kind:'Здание',name:b.name,x_m:b.centroid_m[0],y_m:b.centroid_m[1]});
      }
      for(const w of env.water)if(w.name) {
        const [x_m,y_m]=(w.polygon_m||w.exterior_m)[0];
        near.push({kind:'Водоём',name:w.name,x_m,y_m});
      }
      for(const sf of env.street_furniture)if(sf.name&&sf.kind.endsWith('_stop'))near.push({kind:'Остановка',name:sf.name,x_m:sf.x,y_m:sf.y});
    }
    near=near.concat(this.labels.filter(p=>distTo(this.player,p)<2600)).sort((a,b)=>distTo(this.player,a)-distTo(this.player,b));
    const local=$('local');local.replaceChildren();
    const here={x_m:this.player.x,y_m:this.player.y,name:$('street').textContent,kind:'Вы здесь',yaw:this.player.yaw};
    local.append(this.row(here,()=>this.choose(here)));
    for(const p of near){
      if(names.has(p.name))continue;
      local.append(this.row(p,()=>this.choose(p)));names.add(p.name);
      if(names.size===5)break;
    }
    $('map-status').textContent=this.world.cache.size+' участков по '+this.world.size+' м. '+
      (this.world.info.cache_only?'Доступны загруженные участки.':'Новые места загружаются из сети.')+
      ' Выберите точку на карте или найдите адрес.';
  }
  async search(online=false){
    const q=$('address').value.trim(),seq=++this.queryId;
    const out=$('results');
    out.replaceChildren();this.cursor=-1;
    if(!q||q.length<2&&!online)return;
    $('map-content').scrollTop=0;
    out.append(node('div','Ищу…','note'));
    try{
      const url=(this.world.info.prefix||'')+'/api/geocode?q='+encodeURIComponent(q)+'&'+this.world.params()+(online?'':'&local=1');
      const data=await fetch(url).then(r=>r.json());
      if(seq!==this.queryId||!this.active)return;
      out.replaceChildren();
      if(!data.results?.length){
        const reason=data.error?'Сервис поиска недоступен.':online||this.world.info.cache_only?'Совпадений нет. Попробуйте координаты.':'Нажмите Enter для поиска в сети.';
        out.append(node('div',reason,'note'));return;
      }
      for(const p of data.results)out.append(this.row(p,()=>this.choose(p)));
      if(online&&data.results.length===1)this.choose(data.results[0]);
      else if(!online&&!this.world.info.cache_only)out.append(node('div',this.game.settings.touch?'Стрелка в поиске — искать в сети':'Enter — искать в сети','note'));
    }catch{
      if(seq===this.queryId)out.replaceChildren(node('div','Не удалось выполнить поиск','note'));
    }
  }
  choose(p,move=true) {
    this.selected=p;this.fold(false);
    $('quick').hidden=true;$('clear-search').hidden=false;
    this.queryId++;clearTimeout(this.timer);
    $('results').replaceChildren();$('address').blur();
    if(move&&!p.outside)this.flyTo(p.x_m,p.y_m,['Дом','Здание','Адрес'].includes(p.kind)?2.36:1.04);
    const cached=this.world.has(p.x_m,p.y_m);
    const tooFar=p.outside||Math.max(Math.abs(cell(p.x_m)),Math.abs(cell(p.y_m)))>500;
    $('chosen').hidden=false;$('chosen-title').textContent=p.name;
    const subtitle=()=>{
      $('point-links').replaceChildren(mapLinks(p.lat,p.lon));
      $('chosen-kind').textContent=(p.kind||'Место')+(format(p)?' · '+format(p):'');
    };
    subtitle();
    if(!format(p)&&!tooFar){
      fetch((this.world.info.prefix||'')+'/api/position?x='+p.x_m+'&y='+p.y_m).then(r=>r.json()).then(data=>{
        if(this.selected===p&&Number.isFinite(data.lat)){
          Object.assign(p,data);subtitle();
          if(p.kind==='Точка на карте')$('chosen-title').textContent=p.name=format(p);
        }
      }).catch(()=>{});
    }
    const available=tooFar?!!format(p)&&(!this.world.info.cache_only||p.cached):cached||!this.world.info.cache_only;
    $('travel-note').textContent=tooFar?(available?'Игра откроет новую карту этого региона.':'В офлайн-режиме доступна только сохранённая карта.'):
      cached?(p.address&&p.name!==p.address?p.address+' · ':'')+'До места '+distance(distTo(this.player,p)):'Участка ещё нет в кеше.'+(available?' Нужен интернет.':' Запустите игру с загрузкой карты.');
    document.querySelector('[data-action=go]').disabled=!available;
    document.querySelector('[data-action=pin]').disabled=tooFar;
    $('save').disabled=tooFar;$('save').querySelector('span').textContent=this.saved.some(a=>quantize(a)===quantize(p))?'Убрать':'Сохранить';
    $('map-content').scrollTop=0;this.dirty();
  }
  action(name){
    const p=this.selected;
    if(name==='go'&&p)this.game.travel(p);
    if(name==='home')this.game.travel(this.game.home);
    if(name==='pin'&&p){this.target=p;this.game.close();}
    if(name==='clear'){this.target=null;$('target').hidden=true;}
    if(name==='save'&&p){
      const pos=this.saved.findIndex(a=>quantize(a)===quantize(p));
      if(pos>=0)this.saved.splice(pos,1);else this.saved.unshift({...p,kind:p.kind==='Вы здесь'?'Моё место':p.kind});
      this.saved=this.saved.slice(0,40);
      try{localStorage.setItem(this.storage,JSON.stringify(this.saved));}catch{this.game.notify('Не удалось сохранить в браузере');}
      this.collections();this.choose(p,false);
    }
    if(name==='zoomIn'||name==='zoomOut')this.flyTo(this.x,this.y,this.scale*(name==='zoomIn'?1.5:1/1.5));
    if(name==='here')this.flyTo(this.player.x,this.player.y,1.22);
    if(name==='extent'){
      const all=[...this.world.cache.values()];
      if(!all.length)return;
      const xs=all.map(n=>n.cx*this.world.size),ys=all.map(n=>n.cy*this.world.size);
      const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
      const box=this.viewport();
      this.flyTo((x0+x1)/2,(y0+y1)/2,Math.min(box.width/(x1-x0+1200),box.height/(y1-y0+1200))*.88);
    }
  }
  listen(){
    const canvas=this.canvas;
    const point=e=>{
      const {left,width,height}=this.viewport();
      return {x_m:this.x+(e.clientX-left-width*.5)/this.scale,y_m:this.y-(e.clientY-height*.5)/this.scale};
    };
    canvas.addEventListener('wheel',e=>{
      e.preventDefault();this.stopFlight();
      const scaleMul=e.deltaMode===1?33:e.deltaMode===2?100:1;
      const dx=(Number.isFinite(e.deltaX)?e.deltaX:0)*scaleMul;
      const dy=(Number.isFinite(e.deltaY)?e.deltaY:0)*scaleMul;
      if(e.ctrlKey||e.metaKey){
        const p=point(e);
        this.scale=clamp(this.scale*Math.exp(clamp(-dy*.01,-.72,.72)),.001,6);
        const q=point(e);this.x+=p.x_m-q.x_m;this.y+=p.y_m-q.y_m;this.dirty();
        return;
      }
      const pan=this.game.settings.touchpad||(e.deltaMode===0&&Math.abs(dx)>=.5&&Math.abs(dx)>=Math.abs(dy)*.35);
      if(pan){
        this.x+=dx/this.scale;this.y-=dy/this.scale;this.dirty();
        return;
      }
      const p=point(e);
      this.scale=clamp(this.scale*Math.exp(clamp(-dy*.0028,-.72,.72)),.001,6);
      const q=point(e);this.x+=p.x_m-q.x_m;this.y+=p.y_m-q.y_m;this.dirty();
    },{passive:false});
    // Safari macOS trackpad pinch-to-zoom on 2D map.
    let safariScale=1;
    canvas.addEventListener('gesturestart',e=>{
      e.preventDefault();
      safariScale=Number.isFinite(e.scale)&&e.scale>0?e.scale:1;
    },{passive:false});
    canvas.addEventListener('gesturechange',e=>{
      e.preventDefault();this.stopFlight();
      const s=Number.isFinite(e.scale)&&e.scale>0?e.scale:safariScale;
      const ratio=s/safariScale;
      safariScale=s;
      if(Math.abs(ratio-1)>.002){
        const p=point(e);
        this.scale=clamp(this.scale*ratio,.001,6);
        const q=point(e);this.x+=p.x_m-q.x_m;this.y+=p.y_m-q.y_m;this.dirty();
      }
    },{passive:false});
    canvas.addEventListener('gestureend',e=>{e.preventDefault();safariScale=1;},{passive:false});
    const pointers=new Map();
    let drag=null,pinch=null,pinched=false;
    this.clearGestures=()=>{pointers.clear();drag=pinch=null;pinched=false;};
    const startPinch=()=>{
      const [a,b]=[...pointers.values()];
      const {left,width,height}=this.viewport();
      const mx=(a.x+b.x)/2,my=(a.y+b.y)/2;
      pinch={
        dist:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),
        scale:this.scale,
        wx:this.x+(mx-left-width*.5)/this.scale,
        wy:this.y-(my-height*.5)/this.scale,
      };
      pinched=true;
      drag=null;
    };
    canvas.onpointerdown=e=>{
      if(e.button)return;
      this.stopFlight();
      pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      try{canvas.setPointerCapture(e.pointerId);}catch{}
      if(pointers.size===2){
        startPinch();
      }else if(pointers.size===1){
        pinched=false;
        drag={id:e.pointerId,x:e.clientX,y:e.clientY,u:this.x,v:this.y};
      }
    };
    canvas.onpointermove=e=>{
      if(!pointers.has(e.pointerId))return;
      pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(pointers.size>=2&&pinch){
        const [a,b]=[...pointers.values()];
        const dist=Math.max(1,Math.hypot(a.x-b.x,a.y-b.y));
        const mx=(a.x+b.x)/2,my=(a.y+b.y)/2;
        const {left,width,height}=this.viewport();
        this.scale=clamp(pinch.scale*(dist/pinch.dist),.001,6);
        this.x=pinch.wx-(mx-left-width*.5)/this.scale;
        this.y=pinch.wy+(my-height*.5)/this.scale;
        this.dirty();
        return;
      }
      if(!drag||drag.id!==e.pointerId)return;
      this.x=drag.u-(e.clientX-drag.x)/this.scale;this.y=drag.v+(e.clientY-drag.y)/this.scale;this.dirty();
    };
    const endPointer=(e,allowTap)=>{
      if(!pointers.has(e.pointerId))return;
      pointers.delete(e.pointerId);
      if(allowTap&&!pinched&&drag&&drag.id===e.pointerId&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<(e.pointerType==='touch'?8:5)){
        const p=point(e);
        if(this.scale<.13){
          this.flyTo(p.x_m,p.y_m,Math.min(.71,this.scale*7.5));
        }else{
          const house=houseAt(this.visibleTiles,p.x_m,p.y_m);
          if(this.sheet||house)this.flyTo(house?.x_m??p.x_m,house?.y_m??p.y_m,house?Math.max(this.scale,1.85):this.scale);
          this.choose(house||{...p,name:'Выбранное место',kind:'Точка на карте'},false);
        }
      }
      if(pointers.size===1){
        const [[id,pt]]=[...pointers.entries()];
        pinch=null;
        drag={id,x:pt.x,y:pt.y,u:this.x,v:this.y};
      }else if(pointers.size===0){
        drag=null;pinch=null;pinched=false;
      }
    };
    canvas.onpointerup=e=>endPointer(e,true);
    canvas.onpointercancel=e=>endPointer(e,false);
    canvas.onlostpointercapture=canvas.onpointercancel;
    const grip=$('grip');
    let gripY=null;
    grip.onpointerdown=e=>{gripY=e.clientY;grip.setPointerCapture(e.pointerId);};
    grip.onpointercancel=()=>{gripY=null;};
    grip.onclick=e=>{
      const dy=gripY===null||!e.detail?0:e.clientY-gripY;
      this.fold(Math.abs(dy)>12?dy>0:!$('atlas').classList.contains('compact'));
      gripY=null;
    };
    $('address').onfocus=()=>this.fold(false);
    $('clear-search').onclick=()=>{
      const a=$('address');a.value='';a.oninput();a.focus({preventScroll:true});
    };
    $('address').oninput=()=>{
      $('clear-search').hidden=!$('address').value;$('quick').hidden=false;
      this.selected=null;this.cursor=-1;$('results').replaceChildren();$('chosen').hidden=true;this.dirty();
  
      this.queryId++;clearTimeout(this.timer);this.timer=setTimeout(()=>this.search(),180);
    };
    for(const b of $('quick').children)b.onclick=()=>{
      const a=$('address');a.value=b.textContent==='Станции'?'станция':b.textContent;
      a.oninput();clearTimeout(this.timer);
      this.search(!['Станции','Метро'].includes(b.textContent));
    };
    $('address').onkeydown=e=>{
      const rows=Array.from($('results').querySelectorAll('button'));
      if(e.key==='Escape'&&$('address').value){
        e.stopPropagation();$('address').value='';$('address').oninput();return;
      }
      if(!rows.length)return;
      if(e.key==='Enter'&&rows[this.cursor]){e.preventDefault();rows[this.cursor].click();return;}
      if(!['ArrowDown','ArrowUp'].includes(e.key))return;
      e.preventDefault();
      this.cursor=(this.cursor<0?(e.key==='ArrowDown'?0:rows.length-1):(this.cursor+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length);
      rows.forEach((b,i)=>b.classList.toggle('current',i===this.cursor));
      rows[this.cursor].scrollIntoView({block:'nearest'});
    };
    $('query').onsubmit=e=>{e.preventDefault();clearTimeout(this.timer);this.search(true);};
    window.addEventListener('resize',()=>{
      if(!this.sheet&&this.active)this.fold(false);
      this.dirty();
    });
    this.observer=new ResizeObserver(()=>this.dirty());
    this.observer.observe(this.drawer);
  }
}

