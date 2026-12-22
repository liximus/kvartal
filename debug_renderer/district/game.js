import {board,refreshBoard} from './timetable.js';
import {$,node,icon,weatherIcons} from './icons.js';
import {createRenderer} from './render.js';
import {World,cell} from './world.js';
import {CameraDirector} from './camera.js';
import {Player,modes} from './player.js';
import {Passenger} from './transit.js';
import {Life} from './life.js';
import {Atlas,distance,distTo} from './atlas.js';
import {dossier} from './dossier.js';
import {clamp} from './geometry.js';
import {Multiplayer} from './multiplayer.js';
import {TouchControls,isTouchDevice} from './touch.js';
import {loadCharacter} from './avatar.js';
import {CharacterEditor} from './character_editor.js';
import {
  CONTROL_GROUPS,
  DEFAULT_KEYBINDS,
  actionLabel,
  buildModeHints,
  classifyWheelGesture,
  formatKeyCode,
  hasCustomKeybinds,
  isBindableCode,
  keyLabel,
  keyboardLookDelta,
  rebindAction,
  resetActionBind,
  resolveKeyCode,
  sanitizeKeybinds,
} from './controls.js';

const query=new URLSearchParams(location.search);
const preferences='district.settings.v1';
const skyNames={day:'День',golden:'Закат',evening:'Ночь',rain:'Дождь'};
const switches={motion:'Плавные переходы',adaptive:'Автоматическое разрешение',shadows:'Солнечные тени',ao:'Контактные тени',grade:'Цвет и сглаживание',
  trees:'Деревья',life:'Машины и прохожие',audio:'Звук улицы и двигателя',voice:'Объявления · локальный голос',bob:'Покачивание камеры',
  invertY:'Инверсия оси Y',doubleTapFly:'Полёт двойным прыжком',touchpad:'Режим тачпада',touchpadInvert:'Инверсия жеста тачпада',touch:'Экранное управление',radar:'Мини-карта',stats:'Показывать FPS'};
const compass=['С','СВ','В','ЮВ','Ю','ЮЗ','З','СЗ'];
const canvas=$('view');
const sleepFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
let alertTimer;
function notify(msg) {
  clearTimeout(alertTimer);
  const el=$('message');el.textContent=msg;el.classList.add('visible');
  alertTimer=setTimeout(()=>el.classList.remove('visible'),3100);
}
function defaultSettings(){
  const mobile=isTouchDevice();
  const motion=!matchMedia('(prefers-reduced-motion: reduce)').matches;
  return {quality:mobile?0:1,weather:'golden',adaptive:true,shadows:true,ao:!mobile,grade:!mobile,trees:true,
    audio:true,voice:true,volume:.7,carStyle:'gt',traffic:1,accel:1,steering:1,sensitivity:1,
    invertY:false,sprintMode:'hold',crouchMode:'hold',doubleTapFly:true,touchpad:false,touchpadInvert:false,
    bob:motion,motion,thirdPerson:false,touch:mobile,touchScale:1,touchOpacity:.86,touchSensitivity:1,
    keybinds:sanitizeKeybinds(),life:true,radar:!mobile,stats:false};
}
function getSettings(){
  const o=defaultSettings();
  try{
    const saved=JSON.parse(localStorage.getItem(preferences)||'{}');
    for(const k in switches)if(typeof saved[k]==='boolean')o[k]=saved[k];
    if(typeof saved.thirdPerson==='boolean')o.thirdPerson=saved.thirdPerson;
    if(['gt','estate','saloon'].includes(saved.carStyle))o.carStyle=saved.carStyle;
    if(['hold','toggle'].includes(saved.sprintMode))o.sprintMode=saved.sprintMode;
    if(['hold','toggle'].includes(saved.crouchMode))o.crouchMode=saved.crouchMode;
    if(Number.isFinite(saved.touchScale))o.touchScale=clamp(saved.touchScale,.88,1.25);
    if(Number.isFinite(saved.touchOpacity))o.touchOpacity=clamp(saved.touchOpacity,.35,1);
    if(Number.isFinite(saved.touchSensitivity))o.touchSensitivity=clamp(saved.touchSensitivity,.5,2);
    if(Number.isFinite(saved.volume))o.volume=clamp(saved.volume,0,1);
    for(const k of ['traffic','accel','steering','sensitivity'])if(Number.isFinite(saved[k]))o[k]=clamp(saved[k],k==='traffic'?0:.25,k==='traffic'?2:k==='sensitivity'?3:1);
    if([0,1,2].includes(saved.quality))o.quality=saved.quality;
    if(Object.hasOwn(skyNames,saved.weather))o.weather=saved.weather;
    o.keybinds=sanitizeKeybinds(saved.keybinds);
  }catch{}
  if(query.has('mobile')||query.has('touch'))o.touch=isTouchDevice();
  if(query.get('touchpad')==='1')o.touchpad=true;
  if(query.get('touchpad')==='0')o.touchpad=false;
  if(Object.hasOwn(skyNames,query.get('weather')))o.weather=query.get('weather');
  if(['0','1','2'].includes(query.get('quality')))o.quality=Number(query.get('quality'));
  return o;
}
const resumeKey='district.position.v1';
function savedStart(){
  if(query.has('trailer')||query.has('x')||query.has('q'))return;
  try{
    const p=JSON.parse(localStorage.getItem(resumeKey));
    if(!p||![p.lat,p.lon,p.x_m,p.y_m,p.h,p.yaw,p.pitch].every(Number.isFinite)||
       Math.abs(p.lat)>85||Math.abs(p.lon)>180||Math.max(Math.abs(cell(p.x_m)),Math.abs(cell(p.y_m)))>500||
       !Object.hasOwn(modes,p.mode))return;
    return {resume:true,lat:p.lat,lon:p.lon,x_m:p.x_m,y_m:p.y_m,exact:p.exact===true,
      h:clamp(p.h,1.12,425),yaw:p.yaw,pitch:clamp(p.pitch,-1.54,1.54),mode:p.mode};
  }catch{}
}
function welcome(world){
  const [x,y]=world.info.welcome||[0,0];
  if(world.info.cache_only&&!world.has(x,y)&&world.info.chunks.length){
    const distance=c=>(c.cx*world.size-x)**2+(c.cy*world.size-y)**2;
    const c=world.info.chunks.reduce((a,b)=>distance(a)<=distance(b)?a:b);
    return {x_m:c.cx*world.size,y_m:c.cy*world.size,intro:true};
  }
  return {x_m:x,y_m:y,intro:true};
}
function initial(home) {
  if(!query.has('x')||!query.has('y'))return home;
  const x=+query.get('x'),y=+query.get('y');
  if(!Number.isFinite(x+y)||Math.max(Math.abs(cell(x)),Math.abs(cell(y)))>500)return home;
  const h=clamp(Number(query.get('h'))||1.68,1.12,425);
  const mode=query.get('mode');
  return {x_m:x,y_m:y,mode:Object.hasOwn(modes,mode)?mode:h>5?'drone':'walk',exact:true,h,
    yaw:Number(query.get('yaw'))||0,pitch:clamp(Number(query.get('pitch'))||0,-1.54,1.54)};
}
let loadFade;
function showLoad(text,progress,place=''){
  const el=$('loading');
  loadFade?.cancel();loadFade=null;
  el.style.pointerEvents='';
  if(el.hidden){
    el.hidden=false;
    if(document.body.dataset.motion!=='reduce')el.animate?.([{opacity:0},{opacity:1}],{duration:195});
  }
  $('load-destination').textContent=place;
  $('load-text').textContent=text;
  el.style.setProperty('--progress',progress+'%');
}
function finishLoad(game){
  const el=$('loading');
  el.style.setProperty('--progress','100%');
  document.body.dataset.ready='yes';
  if(!game.settings.motion||!el.animate){el.hidden=true;return;}
  const ticket=game.travelId;
  el.style.pointerEvents='none';
  loadFade=el.animate([{opacity:1},{opacity:0}],{duration:430,easing:'ease-out'});
  loadFade.onfinish=()=>{
    loadFade=null;
    if(ticket===game.travelId&&!game.travelling)el.hidden=true;
    el.style.pointerEvents='';
  };
}
function recover(text){
  $('loading').hidden=false;$('load-text').textContent=text;
  $('recovery').hidden=false;$('cancel').hidden=true;
  $('loading').querySelector('.progress').hidden=true;
}
export class Game {
  constructor(info){
    this.settings=getSettings();this.character=loadCharacter();this.view=createRenderer(canvas,this.settings);
    this.world=new World(this.view,this.settings,info,notify);this.player=new Player(this.world,notify,this.character);
    this.life=new Life(this.world);this.passenger=new Passenger(this);this.notify=notify;
    this.atlas=new Atlas(this);this.mp=new Multiplayer(this);this.charEditor=new CharacterEditor(this);this.touch=new TouchControls(this,$('touch-ui'));this.travelling=true;this.placed=false;
    this.travelId=0;this.modal='';this.returnModal='';this.settingsTab='graphics';
    this.hasStarted=false;this.bgTransition=0;this.pendingMode=null;
    this.camera=new CameraDirector(this.view,this.world,this.settings,()=>{
      $('camera-fade').animate?.([{opacity:.81},{opacity:0}],{duration:255,easing:'ease-out'});
    });
    this.frames=0;this.sim=0;this.lastHud=-100;this.lastTime=0;this.lookKeys=new Set();this._touchpadHintShown=false;
    this.frame=this.frame.bind(this);this.startSample=performance.now();
    this.home=welcome(this.world);
    this.configure();this.bind();this.refresh();
    requestAnimationFrame(this.frame);
  }
  async start(){
    const saved=savedStart();
    let start=initial(this.home);
    if(saved){
      const [lat,lon]=this.world.info.origin;
      if(Math.abs(saved.lat-lat)+Math.abs(saved.lon-lon)>.000002)
        start={...saved,outside:true};
      else if(!this.world.info.cache_only||this.world.has(saved.x_m,saved.y_m))start=saved;
    }
    if(query.get('q')){
      const data=await fetch('/api/geocode?q='+encodeURIComponent(query.get('q'))).then(r=>r.json()).catch(()=>null);
      const p=data?.results?.[0];
      if(p)start=p;
    }
    await this.travel(start);
    if(this.placed&&!query.has('x')&&!query.has('q')&&query.get('menu')!=='0')this.open('title');
    else this.hasStarted=true;
  }
  savePosition(){
    if(!this.placed||!this.hasStarted||this.travelling||query.has('trailer'))return;
    const [lat,lon]=this.world.info.origin;
    const pos=this.position();
    if(!this.world.ready(pos.x_m,pos.y_m))return;
    if(!pos.exact||this.mp.ridingCar||this.passenger.hall)
      Object.assign(pos,{exact:false,mode:'walk',h:1.68});
    try{localStorage.setItem(resumeKey,JSON.stringify({...pos,lat,lon}));}catch{}
  }
  async changeCity(p){
    if(this.placed&&!this.travelling)this.previous=this.position();
    this.pendingMode=null;this.close(true);this.release();
    const ticket=++this.travelId;
    this.travelling=true;this.player.sound.mute(true);
    $('cancel').hidden=!this.placed;
    showLoad('Открываю карту города',12,p.name);
    try{
      const response=await fetch('/api/city?lat='+p.lat+'&lon='+p.lon,{method:'POST',headers:{'X-Map':'city'}});
      if(!response.ok)throw Error();
      const {prefix}=await response.json();
      const info=await fetch(prefix+'/api/chunks').then(r=>r.json());
      if(ticket!==this.travelId)return;
      if(!info.chunks||info.cache_only&&!info.chunks.length)throw Error();
      if(p.resume&&info.cache_only&&!info.chunks.some(c=>c.cx===cell(p.x_m)&&c.cy===cell(p.y_m)))throw Error();
      this.backCity={info:this.world.info,home:this.home,name:p.name};
      this.setCity({...info,prefix});
      return this.travel(p.resume?{...p,outside:false}:{...this.home,name:p.name,mode:p.mode});
    }catch{
      if(ticket!==this.travelId)return;
      notify('Не удалось открыть город. Проверьте подключение и координаты');
      return this.travel(this.previous||this.home);
    }
  }
  setCity(info){
    this.world.switchCity(info);
    this.atlas.reset();
    if(this.player.car)this.player.car.state.spawned=false;
    this.home=welcome(this.world);
  }
  async travel(p) {
    if(this.pendingMode&&!p.exact&&!p.mode)p={...p,mode:this.pendingMode};
    if(p.outside)return this.changeCity(p);
    if(this.placed&&!this.travelling)this.previous=this.position();
    if(this.backCity&&p===this.previous){
      this.setCity(this.backCity.info);
      this.home=this.backCity.home;
      this.backCity=null;
    }
    const {x_m:x,y_m:y}=p;
    const world=this.world;
    if(!Number.isFinite(x+y)||Math.max(Math.abs(cell(x)),Math.abs(cell(y)))>500){
      notify('Место за пределами текущей сетки');return;
    }
    if(!world.has(x,y)&&world.info.cache_only&&this.placed&&!this.travelling){
      notify('Для этого участка нужна загрузка карты из сети');return;
    }
    this.pendingMode=null;this.close(true);this.release();
    const ticket=++this.travelId;
    this.destination=p;this.travelling=true;this.player.clear();this.touch?.sync();this.player.sound.mute(true);
    this.camera.reset();this.pendingMode=null;
    $('recovery').hidden=true;$('cancel').hidden=!this.placed;
    $('loading').querySelector('.progress').hidden=false;
    showLoad(world.has(x,y)?'Загружаю улицы и здания':'Загружаю карту местности',24,p.name);
    const wait=world.focus(x,y,p.h||1.68);
    const started=performance.now();
    const timer=setInterval(()=>{
      if(ticket!==this.travelId){clearInterval(timer);return;}
      world.pump();
      const center=world.at(x,y);
      if(center?.data)showLoad('Собираю рельеф и дома',63,p.name);
      else if(performance.now()-started>2800)showLoad('Загружаю карту · '+Math.floor((performance.now()-started)/1000)+' с',30,p.name);
    },440);
    let expired;
    const limit=new Promise(resolve=>{expired=setTimeout(()=>resolve(false),105000);});
    const ok=await Promise.race([wait,limit]);
    clearTimeout(expired);clearInterval(timer);
    if(ticket!==this.travelId)return;
    if(!ok){
      if(p.resume&&!this.placed){
        notify('Сохранённое место недоступно. Открываю стартовый район');
        return this.travel(this.home);
      }
      if(this.placed&&p!==this.previous){
        notify('Участок недоступен. Возвращаюсь на прежнее место');
        return this.travel(this.previous);
      }
      recover(world.info.cache_only?'Для этого места нет сохранённой карты.':('Не удалось построить карту. Проверьте подключение и повторите попытку.'+(world.lastError?' ('+world.lastError.slice(0,140)+')':'')));
      return;
    }
    if(this.backCity&&!p.resume){
      const [lat,lon]=world.info.origin;
      try{
        const recent=JSON.parse(localStorage.getItem('district.regions')||'[]');
        const region={lat,lon,x_m:0,y_m:0,kind:'Город',name:this.backCity.name,cached:true,outside:true};
        localStorage.setItem('district.regions',JSON.stringify([region,...recent.filter(p=>p.lat!==lat||p.lon!==lon)].slice(0,5)));
      }catch{}
    }
    this.backCity=null;
    const t=world.at(x,y);
    let loc;
    if(p.exact||p.kind==='Моё место'||p.kind==='Вы здесь')loc={x,y,yaw:p.yaw||0,pitch:p.pitch};
    else {
      const target=['Дом','Здание','Адрес'].includes(p.kind)?t.data.buildings.find(b=>
        p.buildingId?b.id===p.buildingId:Math.hypot(b.centroid_m[0]-x,b.centroid_m[1]-y)<4):null;
      const explore=p.intro||['Деревня','Село','СНТ','Квартал','Район','Город'].includes(p.kind);
      const streetView=(explore||target)&&world.space.vista(t,x,y,target);
      loc=streetView&&world.ready(streetView.x,streetView.y)?streetView:world.locate(x,y,p.intro?'intro':'walk');
    }
    this.passenger.reset();this.life.started=false;this.life.frustum=null;this.life.dispatched?.clear();this.life.call?.clear();
    const aerial=p.mode==='drone'&&!p.exact;
    this.player.place(loc.x,loc.y,loc.yaw,aerial?-.53:loc.pitch??.059,p.h||(aerial?38:1.68),p.mode||'walk',p.resume);
    if(this.atlas.target&&distTo(this.player,this.atlas.target)<75)this.atlas.target=null;
    this.previous=this.position();
    this.placed=true;
    document.body.dataset.ready='loading';
    showLoad('Расставляю детали',86,p.name);
    const end=performance.now()+820;
    while(ticket===this.travelId&&t.ready&&!t.detailMat&&performance.now()<end)await sleepFrame();
    if(ticket!==this.travelId)return;
    this.lastTime=performance.now();this.frames=0;this.startSample=this.lastTime;
    this.lastHud=-100;this.travelling=false;this.returnModal='';this.world.recheck=true;this.view.invalidate();
    this.player.sound.mute(document.hidden);
    this.lastMode=null;this.render(.016);
    finishLoad(this);canvas.focus({preventScroll:true});
  }
  position(){
    const a=this.player;
    // Altitude above terrain includes the height of bridges and platforms.
    // Restoring that value as eye height would put a walker into flight.
    const h=a.mode==='drone'||a.fly?a.alt:1.68;
    const exact=!(this.passenger.below||this.passenger.interior||this.passenger.ride);
    return {x_m:a.x,y_m:a.y,exact,mode:a.mode,yaw:a.yaw,pitch:a.pitch,h};
  }
  release(){
    if(document.pointerLockElement)document.exitPointerLock();
    this.drag=null;this.clearTouches?.();this.touch?.releaseAll();this.pressedCodes?.clear();this.lookKeys?.clear();this.player.clear();
  }
  applyLook(dx,dy){
    if(!dx&&!dy)return;
    if(this.mp?.ridingCar)this.mp.onPassengerLook(dx,dy);
    else{
      const prevYaw=this.player.yaw;
      this.player.look(dx,dy);
      this.passenger.clampSeatYaw(prevYaw);
    }
  }
  hideOverlays(){
    this.mp.closeLobby();
    this.charEditor?.close();
    $('panel').hidden=true;$('shade').hidden=true;$('mode-menu').hidden=true;
    $('main-menu').hidden=true;$('pause-menu').hidden=true;$('settings-modal').hidden=true;$('mp-modal').hidden=true;
    if($('char-modal'))$('char-modal').hidden=true;
    this.atlas.close();
  }
  close(forceGameplay=false){
    this.cancelRebind();
    const prev=this.modal;
    this.board=null;
    if(!forceGameplay&&this.returnModal){
      const back=this.returnModal;this.returnModal='';
      this.open(back);return;
    }
    this.returnModal='';this.modal='';this.hideOverlays();
    this.stopVoicePoll();
    if(prev&&this.settings.motion&&!this.travelling){
      canvas.animate?.([{filter:'brightness(.76)'},{filter:'brightness(1)'}],{duration:210,easing:'ease-out'});
    }
    document.body.classList.remove('dialog');
    $('hud').inert=false;canvas.inert=false;
    this.player.clear();this.player.sound.mute(this.travelling||document.hidden);
    this.startSample=this.lastTime=performance.now();this.frames=0;
    if(this.placed&&this.pendingMode&&!this.travelling&&!this.passenger.ride&&!this.passenger.hall&&!this.passenger.interior&&!this.mp.ridingCar){
      this.player.setMode(this.pendingMode);
    }
    this.pendingMode=null;
    if(prev==='title'&&this.placed){
      this.camera.restore();
      this.view.invalidate();
    }
    if(!this.travelling){
      this.hasStarted=true;canvas.focus({preventScroll:true});
      if(prev==='title'){this.player.sound.activate();this.hint();}
    }
    this.touch?.sync();
  }
  playLabel(){
    if(this.hasStarted)return 'Продолжить';
    return {drive:'Начать поездку',kick:'Начать поездку',drone:'Начать полёт'}[this.pendingMode||this.player.mode]||'Начать прогулку';
  }
  selectTab(tab){
    this.cancelRebind();
    this.settingsTab=tab;
    document.querySelector('.settings-body').scrollTop=0;
    for(const btn of $('settings-modal').querySelectorAll('[data-tab]')){
      const active=btn.dataset.tab===tab;
      btn.classList.toggle('on',active);btn.setAttribute('aria-selected',String(active));btn.tabIndex=active?0:-1;
    }
    for(const pane of $('settings-modal').querySelectorAll('[data-pane]')){
      pane.hidden=pane.dataset.pane!==tab;
    }
  }
  open(name,b=null){
    if(this.travelling)return;
    if(name==='menu')name='pause';
    this.cancelRebind();
    const prev=this.modal;
    this.board=null;this.release();this.hideOverlays();
    this.player.sound.mute(true);document.body.classList.add('dialog');
    $('hud').inert=true;canvas.inert=true;this.modal=name;this.touch?.sync();
    if(name==='pause'||name==='title')this.savePosition();
    if(name==='title'){
      this.modal='title';this.returnModal='';
      $('main-menu').hidden=false;
      const loc=this.world.nearby(this.player.x,this.player.y);
      $('menu-location').textContent=loc.place||loc.road||loc.house||'Выбранный район';
      $('btn-play').querySelector('span').textContent=this.playLabel();
      $('btn-menu-home').hidden=!this.hasStarted;
      const info=this.world.info;
      $('menu-status').textContent=info.cache_only?'Карта офлайн':info.hq_enabled?'Онлайн · анализ панорам':'Карта онлайн';
      const [x,y]=[this.player.x,this.player.y];
      $('menu-coordinates').textContent='';
      fetch((info.prefix||'')+'/api/position?x='+x+'&y='+y).then(r=>r.json()).then(({lat,lon})=>{
        if(this.world.info===info&&Number.isFinite(lat+lon))$('menu-coordinates').textContent=
          Math.abs(lat).toFixed(5)+'° '+(lat<0?'S':'N')+'   '+Math.abs(lon).toFixed(5)+'° '+(lon<0?'W':'E');
      }).catch(()=>{});
      if(this.camera.shot!=='title')this.camera.frameTitle(this.player);
      if(!this.hasStarted)this.camera.reset();
      this.lastTime=performance.now();
      this.refresh();
      $('btn-play').focus({preventScroll:true});
      return;
    }
    if(name==='mode'){
      this.modal='mode';this.returnModal='';
      $('mode-menu').hidden=false;$('shade').hidden=false;
      this.refresh();
      $('mode-menu').querySelector('.grid5 .on')?.focus({preventScroll:true});
      return;
    }
    if(name==='pause'){
      this.modal='pause';this.returnModal='';
      $('pause-menu').hidden=false;$('shade').hidden=false;
      const loc=this.world.nearby(this.player.x,this.player.y);
      $('pause-subtitle').textContent=(loc.road||loc.place||loc.house||'Kvartal')+' · '+(modes[this.player.mode]||'');
      this.lastTime=performance.now();
      this.refresh();
      $('pause-menu').querySelector('.primary').focus({preventScroll:true});
      return;
    }
    if(name==='settings'){
      if(prev==='title'||prev==='pause')this.returnModal=prev;
      this.modal='settings';
      $('settings-modal').hidden=false;$('shade').hidden=false;
      this.selectTab(typeof b==='string'?b:this.settingsTab||'graphics');
      this.lastTime=performance.now();
      this.refresh();
      this.refreshVoiceStatus();
      $('settings-modal').querySelector('.close').focus({preventScroll:true});
      return;
    }
    if(name==='map'){
      if(prev==='title'||prev==='pause')this.returnModal=prev;
      this.modal='map';this.atlas.open();return;
    }
    if(name==='mp'){
      if(prev==='title'||prev==='pause')this.returnModal=prev;
      this.modal='mp';
      $('mp-modal').hidden=false;$('shade').hidden=false;
      this.mp.openLobby();this.mp.renderUI();
      $('mp-modal').querySelector('.close').focus({preventScroll:true});
      return;
    }
    if(name==='char'){
      if(prev==='title'||prev==='pause'||prev==='mp')this.returnModal=prev;
      this.modal='char';
      $('char-modal').hidden=false;$('shade').hidden=false;
      this.charEditor.open();
      $('char-modal').querySelector('.close').focus({preventScroll:true});
      return;
    }
    this.modal=name;
    $('panel').hidden=false;$('shade').hidden=false;
    $('journey').hidden=name!=='journey';
    $('dossier').hidden=!b;
    if(b)dossier(this,b);
    this.refresh();$('panel').scrollTop=0;
    $('panel').querySelector('.close').focus({preventScroll:true});
  }
  configure(){
    const s=this.settings;
    for(const [target,group] of [['mode-options','grid5'],['weather-options','grid4']]){
      const source=$('main-menu').querySelector('.'+group);
      for(const slot of document.querySelectorAll('.'+target))slot.replaceWith(source.cloneNode(true));
    }
    for(const el of document.querySelectorAll('.close,.bar button,#query button')){
      if(!el.hasAttribute('aria-label')&&el.title)el.setAttribute('aria-label',el.title);
    }
    for(const el of document.querySelectorAll('.modal-card, #panel, #atlas')){
      el.setAttribute('role','dialog');el.setAttribute('aria-modal','true');
    }
    this.settingSyncs=[];
    const addSwitch=(container,id,title,desc)=>{
      const row=node('label',null,'setting-row');
      const meta=node('div',null,'setting-meta');
      meta.append(node('span',title));if(desc)meta.append(node('small',desc));
      const el=node('input');el.type='checkbox';el.checked=s[id];el.id='set-'+id;
      el.onchange=()=>{
        s[id]=el.checked;
        if(id==='audio'){
          if(s.audio)this.player.sound.activate();
          this.player.sound.mute(!!this.modal);this.player.car?.setAudioMuted(!s.audio||this.player.mode!=='drive');
        }
        if((id==='voice'||id==='audio')&&!s[id])this.player.sound.cancelAnnouncement();
        if(id==='adaptive')this.view.scale(1);
        if(id==='touchpad'){
          if(!s.touchpad)this.lookKeys?.clear();
          if(this.hasStarted)this.hint();
        }
        this.refresh(true);
      };
      row.append(meta,el);container.append(row);
      this.settingSyncs.push(()=>{el.checked=s[id];});
    };
    const addRange=(container,key,title,desc,min,max,step,onChange)=>{
      const row=node('label',null,'setting-row');
      const meta=node('div',null,'setting-meta');
      meta.append(node('span',title));if(desc)meta.append(node('small',desc));
      const ctl=node('div',null,'setting-ctl');
      const val=node('span',null,'setting-val');
      const range=node('input');range.type='range';range.min=min;range.max=max;range.step=step;range.id='set-'+key;
      const sync=()=>{range.value=Math.round(s[key]*100);val.textContent=Math.round(s[key]*100)+'%';};
      sync();
      range.oninput=()=>{s[key]=Number(range.value)/100;val.textContent=range.value+'%';onChange?.(s[key]);};
      range.onchange=()=>this.refresh(true);
      ctl.append(range,val);row.append(meta,ctl);container.append(row);
      this.settingSyncs.push(sync);
    };

    const gBox=$('settings-graphics');
    addSwitch(gBox,'adaptive','Автоматическое разрешение','Снижает разрешение при падении FPS');
    addSwitch(gBox,'shadows','Солнечные тени','Динамические тени от зданий и деревьев');
    addSwitch(gBox,'ao','Контактные тени','Мягкое затемнение углов и стыков (AO)');
    addSwitch(gBox,'grade','Цвет и сглаживание','Постобработка кадра, bloom и тонирование');
    addSwitch(gBox,'trees','Деревья и зелень','Отображать парки, скверы и посадки');
    addSwitch(gBox,'life','Машины и прохожие','Городской трафик, транспорт и люди');
    addRange(gBox,'traffic','Плотность трафика','Количество машин на дорогах',0,200,5);

    const aBox=$('settings-audio');
    addRange(aBox,'volume','Общая громкость','Шум города, ветер, транспорт и голос',0,100,5,v=>this.player.sound.setVolume(v));
    addSwitch(aBox,'audio','Звук улицы и двигателя','Синтезированный фон города и авто');
    addSwitch(aBox,'voice','Объявления остановок','Локальный голос в транспорте');
    const voiceRow=node('div',null,'setting-row');
    const voiceMeta=node('div',null,'setting-meta');
    voiceMeta.append(node('span','Голос диктора (Silero)'));
    const voiceDesc=node('small','Проверка…');
    voiceMeta.append(voiceDesc);
    const voiceBtn=node('button','Скачать диктора','outline');
    voiceBtn.type='button';
    voiceBtn.style.cssText='width:auto;margin:0;padding:7px 14px;min-height:36px;flex-shrink:0';
    voiceRow.append(voiceMeta,voiceBtn);
    aBox.append(voiceRow);
    this.voiceUI={desc:voiceDesc,btn:voiceBtn,status:'missing'};
    voiceBtn.onclick=async()=>{
      const st=this.voiceUI?.status;
      if(st==='downloading')return;
      voiceBtn.disabled=true;
      const endpoint=st==='ready'?'/api/voice/remove':'/api/voice/download';
      try{
        const resp=await fetch(endpoint,{method:'POST'});
        const data=await resp.json();
        this.applyVoiceStatus(data);
        if(st!=='ready'&&data.status==='downloading')this.startVoicePoll();
        if(st==='ready')notify('Модель диктора удалена');
      }catch{
        notify('Не удалось связаться с сервером');
        this.refreshVoiceStatus();
      }
    };
    this.refreshVoiceStatus();

    const addSelect=(container,key,title,desc,options)=>{
      const row=node('label',null,'setting-row');
      const meta=node('div',null,'setting-meta');
      meta.append(node('span',title),node('small',desc));
      const select=node('select');select.id='set-'+key;
      for(const [value,label] of options){
        const option=node('option',label);option.value=value;select.append(option);
      }
      const sync=()=>{select.value=s[key];};
      sync();
      select.onchange=()=>{s[key]=select.value;this.refresh(true);};
      row.append(meta,select);container.append(row);
      this.settingSyncs.push(sync);
    };

    const cBox=$('settings-controls');
    addSwitch(cBox,'touchpad','Режим тачпада','Обзор двумя пальцами и стрелками, щипок — зум, клик в захвате — действие');
    addSwitch(cBox,'touchpadInvert','Инверсия жеста тачпада','Поменять направление обзора при свайпе двумя пальцами');
    addRange(cBox,'sensitivity','Чувствительность камеры','Скорость поворота камеры',25,300,5);
    addSwitch(cBox,'invertY','Инверсия оси Y','Обратное направление обзора вверх и вниз');
    addSwitch(cBox,'bob','Покачивание камеры','Плавное движение головы при ходьбе');
    addSelect(cBox,'sprintMode','Режим бега','Удерживать клавишу или переключать одним нажатием',[['hold','Удержание'],['toggle','Переключение']]);
    addSelect(cBox,'crouchMode','Режим приседания','Удерживать клавишу или переключать одним нажатием',[['hold','Удержание'],['toggle','Переключение']]);
    addSwitch(cBox,'doubleTapFly','Полёт двойным прыжком','Взлёт при быстром двойном нажатии прыжка');

    const vBox=$('settings-vehicle');
    addSelect(vBox,'carStyle','Тип автомобиля','Внешний вид и физика машины',[['gt','Купе GT'],['saloon','Седан'],['estate','Универсал']]);
    addRange(vBox,'accel','Сила разгона','Отзывчивость педали газа',25,100,5);
    addRange(vBox,'steering','Чувствительность руля','Острота поворота колёс',25,100,5);

    const tBox=$('settings-touch');
    addSwitch(tBox,'touch','Экранное управление','Виртуальный джойстик и кнопки для телефона');
    addRange(tBox,'touchScale','Размер кнопок','Джойстик и кнопки действий',88,125,1,()=>this.scaleTouch());
    addRange(tBox,'touchOpacity','Непрозрачность кнопок','Видимость поверх игры',35,100,5,()=>this.scaleTouch());
    addRange(tBox,'touchSensitivity','Чувствительность касаний','Скорость поворота камеры пальцем',50,200,5);

    const kBox=$('settings-keybinds');
    this.keybindButtons=new Map();
    for(const group of CONTROL_GROUPS){
      const card=node('div',null,'keybind-group');
      card.append(node('h3',group.title));
      for(const item of group.items){
        const row=node('div',null,'keybind-row');
        row.append(node('span',item.label,'keybind-label'));
        const ctl=node('div',null,'keybind-ctl');
        const btn=node('button',null,'keybind-btn');
        btn.type='button';
        btn.dataset.bind=item.action;
        btn.onclick=ev=>{
          ev.stopPropagation();
          if(this.rebinding===item.action){this.cancelRebind();return;}
          this.startRebind(item.action);
        };
        const resetBtn=node('button',null,'keybind-reset');
        resetBtn.type='button';
        resetBtn.title='Вернуть клавишу по умолчанию';
        resetBtn.setAttribute('aria-label','Вернуть клавишу по умолчанию: '+item.label);
        const ico=node('i');icon('rotate',ico);resetBtn.append(ico);
        resetBtn.onclick=ev=>{
          ev.stopPropagation();
          this.cancelRebind();
          const res=resetActionBind(this.settings.keybinds,item.action);
          if(res.changed){
            this.settings.keybinds=res.keybinds;
            this.syncKeybindsUI();
            this.refresh(true);
            if(!this.modal||this.hasStarted)this.hint();
          }
        };
        ctl.append(btn,resetBtn);
        row.append(ctl);
        card.append(row);
        this.keybindButtons.set(item.action,{btn,resetBtn});
      }
      kBox.append(card);
    }
    this.settingSyncs.push(()=>this.syncKeybindsUI());
    this.syncKeybindsUI();

    const iBox=$('settings-interface');
    addSwitch(iBox,'motion','Плавные переходы','Перелёты камеры и анимация меню');
    addSwitch(iBox,'radar','Мини-карта','Радар района в левом нижнем углу');
    addSwitch(iBox,'stats','Показывать FPS','Счётчик кадров, вызовов и треугольников');

    const info=this.world.info;
    $('local-info').textContent=info.cache_only?'Локальная карта':info.hq_enabled?'Карта с анализом панорам':'Загрузка карты из сети';
  }
  startRebind(action){
    this.cancelRebind();
    this.rebinding=action;
    this.syncKeybindsUI();
  }
  cancelRebind(){
    if(!this.rebinding)return;
    this.rebinding=null;
    this.syncKeybindsUI();
  }
  syncKeybindsUI(){
    if(!this.keybindButtons)return;
    const binds=this.settings.keybinds||DEFAULT_KEYBINDS;
    for(const [action,{btn,resetBtn}] of this.keybindButtons){
      const listening=this.rebinding===action;
      const custom=binds[action]!==DEFAULT_KEYBINDS[action];
      btn.textContent=listening?'Нажмите клавишу…':formatKeyCode(binds[action]);
      btn.classList.toggle('listening',listening);
      btn.classList.toggle('custom',!listening&&custom);
      resetBtn.hidden=!custom||listening;
    }
    const resetAll=$('settings-modal').querySelector('[data-action=reset-keybinds]');
    if(resetAll)resetAll.disabled=!hasCustomKeybinds(binds);
  }
  scaleTouch(){
    const root=$('touch-ui');
    root.style.setProperty('--control-scale',this.settings.touchScale);
    root.style.setProperty('--control-opacity',this.settings.touchOpacity);
    for(const id of ['touchScale','touchOpacity','touchSensitivity']){
      $('set-'+id)?.closest('label')&&($('set-'+id).closest('label').hidden=!this.settings.touch);
    }
    const tpInv=$('set-touchpadInvert')?.closest('label');
    if(tpInv)tpInv.hidden=!this.settings.touchpad;
  }
  stopVoicePoll(){
    clearInterval(this.voiceTimer);
    this.voiceTimer=null;
  }
  startVoicePoll(){
    if(this.voiceTimer)return;
    this.voiceTimer=setInterval(()=>this.refreshVoiceStatus(),500);
  }
  applyVoiceStatus(data){
    const ui=this.voiceUI;
    if(!ui||!data)return;
    const prev=ui.status;
    ui.status=data.status;
    const mb=n=>(n/1048576).toFixed(1).replace('.',',');
    if(data.torch_available===false&&window.AndroidTTS){
      ui.desc.textContent='Системный голос Android (TTS) · работает офлайн';
      ui.btn.textContent='Встроен';
      ui.btn.disabled=true;
      this.stopVoicePoll();
      return;
    }
    if(data.status==='ready'){
      ui.desc.textContent=`Установлен (${mb(data.size_bytes||0)} МБ) · работает офлайн`;
      ui.btn.textContent='Удалить';
      ui.btn.disabled=false;
      this.stopVoicePoll();
      if(prev==='downloading'){
        this.settings.voice=true;
        this.syncSettingsUI();
        this.refresh(true);
        notify('Диктор установлен и готов к работе');
      }
    }else if(data.status==='downloading'){
      const pct=data.total>0?Math.min(99,Math.round(data.downloaded*100/data.total))+'% ':'';
      const progress=data.total>0?`${mb(data.downloaded)} / ${mb(data.total)} МБ`:`${mb(data.downloaded)} МБ`;
      ui.desc.textContent=`Скачивание… ${pct}(${progress})`;
      ui.btn.textContent='Загрузка…';
      ui.btn.disabled=true;
      this.startVoicePoll();
    }else if(data.status==='error'){
      ui.desc.textContent=`Ошибка: ${data.error||'не удалось скачать'}`;
      ui.btn.textContent='Повторить';
      ui.btn.disabled=false;
      this.stopVoicePoll();
    }else{
      ui.desc.textContent='Локальная озвучка остановок (~100 МБ)';
      ui.btn.textContent='Скачать диктора';
      ui.btn.disabled=false;
      this.stopVoicePoll();
    }
  }
  async refreshVoiceStatus(){
    if(!this.voiceUI)return;
    try{
      const data=await fetch('/api/voice/status').then(r=>r.json());
      this.applyVoiceStatus(data);
    }catch{
      this.voiceUI.desc.textContent='Недоступно';
      this.voiceUI.btn.disabled=true;
    }
  }
  syncSettingsUI(){
    for(const fn of this.settingSyncs||[])fn();
  }
  refresh(save=false){
    const settings=this.settings;
    $('radar').hidden=!settings.radar;$('performance').hidden=!settings.stats;
    this.touch?.sync();
    this.scaleTouch();
    document.body.dataset.motion=settings.motion?'full':'reduce';
    const sound=$('main-menu').querySelector('[data-action=sound]');
    icon(settings.audio?'volume':'mute',sound.querySelector('i'));
    sound.setAttribute('aria-pressed',String(settings.audio));
    sound.title=settings.audio?'Выключить звук':'Включить звук';
    icon(this.player.mode==='drive'?'car':this.player.mode,$('mode-tool').querySelector('i'));
    icon(weatherIcons[settings.weather],$('light').querySelector('i'));
    const switching=this.pendingMode&&this.pendingMode!==this.player.mode;
    $('pause-menu').querySelector('.primary span').textContent=switching?
      ({drive:'Сесть за руль',walk:'Идти пешком',kick:'Взять самокат',body:'Включить камеру',drone:'Запустить дрон'})[this.pendingMode]:'Продолжить';
    $('btn-play').querySelector('span').textContent=this.playLabel();
    $('light').title=skyNames[settings.weather]+' · Сменить погоду ('+keyLabel(settings.keybinds,'weather')+')';
    for(const k of ['mode','weather','quality']){
      const value=k==='mode'?(this.pendingMode||this.player.mode):settings[k];
      for(const button of document.querySelectorAll('button[data-'+k+']')){
        const active=String(value)===button.dataset[k];
        button.classList.toggle('on',active);button.setAttribute('aria-pressed',String(active));
      }
    }
    if(save){
      try{localStorage.setItem(preferences,JSON.stringify(settings));}catch{}
      this.world.recheck=true;this.view.invalidate();
      if(this.placed&&!this.travelling&&this.modal!=='title'&&this.returnModal!=='title')this.render(0);
    }
  }
  weather(name){
    this.settings.weather=name;this.view.applyWeather(name);this.bgTransition=1.8;
    if(this.player.mode==='drive')this.player.car?.setHeadlights(name==='rain'||name==='evening');
    this.refresh(true);
  }
  action(name){
    if(name==='retry'){location.reload();return;}
    if(name==='cancel'&&this.cancelSleep)return this.cancelSleep();
    if(name==='cancel'){if(this.previous)this.travel(this.previous);return;}
    if(this.travelling&&name!=='home')return;
    if(name==='resume')return this.close(true);
    if(name==='title')return this.open('title');
    if(name==='settings')return this.open('settings','graphics');
    if(name==='controls')return this.open('settings','controls');
    if(name==='respawn'){
      if(this.mp.ridingCar)this.mp.exitCarPassenger();
      this.pendingMode=null;this.close(true);this.passenger.reset();this.player.key('KeyR');return;
    }
    if(name==='reset-keybinds'){
      this.cancelRebind();
      this.settings.keybinds=sanitizeKeybinds();
      this.syncKeybindsUI();
      this.refresh(true);
      if(this.hasStarted)this.hint();
      notify('Клавиши сброшены');return;
    }
    if(name==='reset-settings'){
      this.cancelRebind();
      Object.assign(this.settings,defaultSettings());
      this.syncSettingsUI();
      this.view.applyWeather(this.settings.weather);this.bgTransition=1.8;
      this.view.scale(1);
      this.player.sound.setVolume(this.settings.volume);
      this.refresh(true);
      if(this.hasStarted)this.hint();
      notify('Настройки сброшены');return;
    }
    if(name==='map'||name==='menu'||name==='mode'||name==='pause'||name==='mp'||name==='char')return this.open(name);
    if(name==='close')return this.close();
    if(name==='sound'){
      this.settings.audio=!this.settings.audio;
      this.player.sound.mute(!this.settings.audio||!!this.modal);
      this.syncSettingsUI();this.refresh(true);return;
    }
    if(name==='weather'){
      const opts=Object.keys(skyNames);
      this.weather(opts[(opts.indexOf(this.settings.weather)+1)%opts.length]);return;
    }
    if(name==='full'){
      if(!document.fullscreenElement&&!document.documentElement.requestFullscreen){notify('Полноэкранный режим недоступен');return;}
      const promise=document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen?.();
      promise?.catch(()=>notify('Полноэкранный режим недоступен'));return;
    }
    if(name==='photo'){
      const p=this.player,passenger=this.passenger;
      this.view.uniforms.belowGround.value=Number(!!passenger.below&&p.eye<this.world.height(p.x,p.y)-2);
      this.view.draw(this.sim,p.mode==='body'&&!passenger.cam);
      canvas.toBlob(blob=>{
        if(!blob){notify('Кадр не сохранён');return;}
        const anchor=node('a');
        anchor.download='Kvartal — '+$('street').textContent.replace(/[\\/:?*"<>|]/g,'')+' — '+Date.now()+'.png';
        anchor.href=URL.createObjectURL(blob);anchor.click();
        setTimeout(()=>URL.revokeObjectURL(anchor.href),15000);
        notify('Кадр сохранён');
      });return;
    }
    this.atlas.action(name);
  }
  openTimetable(){
    if(this.passenger.stops?.length)board(this.passenger);
    else if(this.passenger.ride)this.passenger.routeMenu();
  }
  interact(nx,ny){
    if(this.passenger.interior?.click?.(nx,ny))return;
    if(this.passenger.ride){
      if(!this.passenger.cam)this.passenger.clickSeat(nx,ny,true);
      return;
    }
    if(this.mp?.pickVehicle(nx,ny))return;
    if(this.passenger.pickStop(nx,ny))return;
    if(this.passenger.pickPortal(nx,ny))return;
    const b=this.world.pick(nx,ny);
    if(b&&b.kind!=='Точка на карте')this.open('house',b);
  }
  bind(){
    const portrait=matchMedia('(orientation:portrait) and (max-width:740px)');
    const rotate=()=>{
      this.rotateRequired=portrait.matches&&isTouchDevice();
      $('rotate-device').hidden=!this.rotateRequired;
      if(this.rotateRequired)this.release();
      this.player.sound.mute(this.rotateRequired||!!this.modal||this.travelling||document.hidden);
      this.lastTime=this.startSample=performance.now();
    };
    portrait.addEventListener('change',rotate);rotate();
    document.addEventListener('fullscreenchange',()=>{
      if(document.fullscreenElement&&isTouchDevice())screen.orientation?.lock?.('landscape').catch(()=>{});
    });
    this.pressedCodes=new Map();
    document.addEventListener('click',e=>{
      if(this.rebinding&&!e.target.closest?.('.keybind-btn'))this.cancelRebind();
      const b=e.target.closest('button');
      if(!b)return;
      const {action,mode,weather,quality,tab}=b.dataset;
      if(tab){this.selectTab(tab);return;}
      if(action)this.action(action);
      if(mode&&(this.passenger.ride||this.passenger.interior||this.passenger.hall||this.mp.ridingCar)){
        notify('Сначала выйдите из транспорта или здания');return;
      }
      if(mode){
        if(this.modal==='title'||this.modal==='pause'){
          this.pendingMode=mode;this.refresh();
          if(this.modal==='title')$('btn-play').querySelector('span').textContent=this.playLabel();
        }else{
          this.player.setMode(mode);this.close(true);
        }
      }
      if(weather)this.weather(weather);
      if(quality!=null){this.settings.quality=+quality;this.view.scale(1);this.refresh(true);}
    });
    $('shade').onclick=()=>this.close();
    $('transit').onclick=()=>{
      if(this.modal||this.travelling)return;
      if(this.passenger.ride)this.passenger.routeMenu();
      else if(this.passenger.canStationMenu())this.passenger.openStationMenu();
      else if(this.passenger.stops?.length)board(this.passenger);
    };
    document.addEventListener('pointerdown',()=>document.body.classList.remove('using-keyboard'),true);
    document.addEventListener('keydown',e=>{
      if(this.rebinding){
        e.preventDefault();e.stopPropagation();
        if(e.code==='Escape'){this.cancelRebind();return;}
        if(!isBindableCode(e.code)){notify('Эту клавишу нельзя назначить');return;}
        const action=this.rebinding;
        const res=rebindAction(this.settings.keybinds,action,e.code);
        this.settings.keybinds=res.keybinds;
        this.cancelRebind();
        this.syncKeybindsUI();
        this.refresh(true);
        if(this.hasStarted)this.hint();
        if(res.swappedAction){
          notify(`${formatKeyCode(e.code)} → ${actionLabel(action)} (обмен с «${actionLabel(res.swappedAction)}»)`);
        }
        return;
      }
      if(e.code==='Tab')document.body.classList.add('using-keyboard');
      if(this.modal&&e.code==='Tab'){
        const active=document.querySelector('#main-menu:not([hidden]),.modal-card:not([hidden]),#atlas:not([hidden]),#panel:not([hidden])');
        const items=active&&[...active.querySelectorAll('button:not(:disabled),input,select,a,summary')].filter(n=>n.tabIndex>=0&&n.getClientRects().length);
        if(items?.length){
          const idx=items.indexOf(document.activeElement);
          if(idx<0||idx===0&&e.shiftKey||idx===items.length-1&&!e.shiftKey){
            e.preventDefault();items.at(e.shiftKey?-1:0).focus();
          }
        }
        return;
      }
      if(this.modal==='journey'&&['ArrowUp','ArrowDown'].includes(e.code)){
        const list=[...$('journey').querySelectorAll('button:enabled')];
        if(!list.length)return;
        const i=list.indexOf(e.target),step=e.code==='ArrowUp'?-1:1;
        e.preventDefault();
        list[i<0?(step>0?0:list.length-1):(i+step+list.length)%list.length].focus();
        return;
      }
      if(this.modal==='settings'&&e.target.dataset?.tab&&['ArrowRight','ArrowLeft','ArrowUp','ArrowDown'].includes(e.code)){
        const list=Array.from(document.querySelectorAll('.settings-tabs button'));
        const next=list[(list.indexOf(e.target)+(/Right|Down/.test(e.code)?1:-1)+list.length)%list.length];
        e.preventDefault();this.selectTab(next.dataset.tab);next.focus();return;
      }
      const code=resolveKeyCode(this.settings.keybinds,e.code,{touchpad:this.settings.touchpad});
      if(e.altKey||e.metaKey||e.ctrlKey&&!['ControlLeft','ControlRight','KeyW','KeyS','KeyA','KeyD','Space','ShiftLeft','ShiftRight','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(code||''))return;
      if(!this.modal&&e.ctrlKey&&['KeyW','KeyS','KeyA','KeyD','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(code||''))e.preventDefault();
      if(this.modal==='sleep')return;
      if(e.code==='Escape'){
        if(this.travelling){if(this.placed)this.action('cancel');return;}
        if(!e.repeat&&!document.pointerLockElement){
          if(this.modal==='title'){if(this.hasStarted)this.close(true);}
          else this.modal?this.close():this.open('pause');
        }
        return;
      }
      if(this.travelling||['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName))return;
      if(['title','pause'].includes(this.modal)&&!e.repeat){
        const menu=$(this.modal==='title'?'main-menu':'pause-menu');
        if(code==='KeyT'){e.preventDefault();this.action('weather');return;}
        if(/^Digit[1-5]$/.test(code||'')){
          e.preventDefault();menu.querySelectorAll('[data-mode]')[Number(code.at(-1))-1].click();return;
        }
        if(e.code==='Enter'&&e.target.closest?.('.segments')){
          e.preventDefault();this.close(true);return;
        }
        if(['ArrowLeft','ArrowRight'].includes(e.code)){
          const row=e.target.closest?.('.segments')||menu.querySelector('.grid5');
          const buttons=[...row.querySelectorAll('button')],i=buttons.indexOf(row.querySelector('.on'));
          const target=buttons[(i+buttons.length+(e.code==='ArrowRight'?1:-1))%buttons.length];
          e.preventDefault();target.focus();target.click();return;
        }
      }
      if(!code)return;
      const passenger=this.passenger;
      if(code==='KeyR'&&this.board&&!e.repeat)return this.close();
      if(!this.modal&&code==='KeyR'&&this.passenger.stops?.length&&!this.passenger.ride&&!e.repeat)return board(this.passenger);
      if(!this.modal&&code==='KeyV'&&this.passenger.ride&&!e.repeat)return this.passenger.cycleCamera();
      if(code==='KeyR'&&this.passenger.ride&&!e.repeat){
        this.modal==='journey'?this.close():this.passenger.routeMenu();return;
      }
      if(code==='KeyE'&&!e.repeat&&!this.passenger.ride&&(this.modal==='journey'||!this.modal&&this.passenger.canStationMenu())){
        this.modal==='journey'?this.close():this.passenger.openStationMenu();return;
      }
      if(code==='Slash'&&!e.repeat){e.preventDefault();this.open('map');$('address').focus();return;}
      if(code==='KeyM'&&!e.repeat){
        e.preventDefault();this.modal==='map'?this.close():this.open('map');return;
      }
      if(code==='KeyO'&&!e.repeat){
        e.preventDefault();this.modal==='mp'?this.close():this.open('mp');return;
      }
      if(!this.modal&&code==='F5'){
        e.preventDefault();
        if(!e.repeat){
          if(this.mp?.ridingCar)this.mp.cyclePassengerCamera();
          else if(this.passenger.ride)this.passenger.cycleCamera();
          else if(this.player.mode==='drive'||this.player.mode==='kick')this.player.key('KeyV');
          else if(this.player.mode==='walk')this.player.toggleThirdPerson();
        }
        return;
      }
      if(!this.modal&&code==='KeyC'&&this.player.mode!=='drive'&&!this.passenger.ride&&!this.mp?.ridingCar&&!e.repeat){
        e.preventDefault();this.open('char');return;
      }
      if(!this.modal&&(code==='Enter'||code==='KeyY')&&this.mp?.room&&!e.repeat){
        e.preventDefault();this.mp.openChat();return;
      }
      if(!this.modal&&this.mp?.ridingCar&&!e.repeat){
        if(code==='KeyE'){this.mp.exitCarPassenger();return;}
        if(code==='KeyV'){this.mp.cyclePassengerCamera();return;}
        if(code==='KeyR'){this.mp.takeOverIfEmpty();return;}
      }
      if(this.modal)return;
      if(this.settings.touchpad&&/^Arrow(Up|Down|Left|Right)$/.test(code)){
        e.preventDefault();
        this.lookKeys.add(code);
        return;
      }
      if(code==='Minus'||code==='BracketLeft'){
        e.preventDefault();this.player.wheel(110);return;
      }
      if(code==='Equal'||code==='BracketRight'){
        e.preventDefault();this.player.wheel(-110);return;
      }
      if(e.repeat)return;
      this.player.sound.activate();
      if(['Space','ArrowLeft','ArrowUp','ArrowDown','ArrowRight','Tab'].includes(e.code)||code==='Space')e.preventDefault();
      if((code==='ShiftLeft'||code==='ShiftRight')&&this.passenger.ride?.playerSeat){
        this.passenger.standUp(true);return;
      }
      if(code==='KeyF'){this.interact(0,0);return;}
      if(code==='KeyH'){document.body.classList.toggle('cinema');return;}
      if(code==='KeyT')return this.action('weather');
      if(code==='KeyP')return this.action('photo');
      if(e.code==='Tab')return this.open('pause');
      if(e.code==='F1'){e.preventDefault();this.open('settings','controls');return;}
      if((this.passenger.ride||this.passenger.interior||this.passenger.hall)&&
         /^(Digit[1-5]|Key[BELR]|Space)$/.test(code))return;
      this.pressedCodes.set(e.code,code);
      this.player.key(code);this.player.keys[code]=true;
    });
    window.addEventListener('keyup',e=>{
      this.lookKeys?.delete(e.code);
      const mapped=this.pressedCodes?.get(e.code)??resolveKeyCode(this.settings.keybinds,e.code,{touchpad:this.settings.touchpad});
      if(mapped){
        delete this.player.keys[mapped];
        this.lookKeys?.delete(mapped);
      }
      this.pressedCodes?.delete(e.code);
    });
    window.addEventListener('blur',()=>{this.release();this.player.sound.mute(true);});
    window.addEventListener('focus',()=>this.player.sound.mute(!!this.modal||this.travelling));
    window.addEventListener('pagehide',()=>this.savePosition());
    setInterval(()=>{if(!document.hidden&&!this.modal)this.savePosition();},5000);
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)this.savePosition();
      this.release();this.player.sound.mute(document.hidden||!!this.modal||this.travelling);
      this.lastTime=this.startSample=performance.now();this.frames=0;
    });
    document.addEventListener('pointerlockchange',()=>{
      document.body.classList.toggle('locked',!!document.pointerLockElement);
      $('reticle').hidden=!document.pointerLockElement;
      this.drag=null;this.lookKeys?.clear();this.player.clear();
    });
    canvas.oncontextmenu=e=>e.preventDefault();
    const touchPts=new Map();
    let pinchDist=0;
    this.clearTouches=()=>{touchPts.clear();pinchDist=0;};
    const clearTouchPts=id=>{touchPts.delete(id);if(touchPts.size<2)pinchDist=0;};
    canvas.onpointerdown=e=>{
      if(this.modal||this.travelling)return;
      this.player.sound.activate();
      if(e.pointerType==='touch'){
        touchPts.set(e.pointerId,{x:e.clientX,y:e.clientY});
        if(touchPts.size===2){
          const [a,b]=[...touchPts.values()];
          pinchDist=Math.hypot(a.x-b.x,a.y-b.y);
          this.drag=null;
          return;
        }
      }
      if(e.button===2){
        e.preventDefault();
        const lock=!!document.pointerLockElement;
        this.interact(lock?0:e.clientX/innerWidth*2-1,lock?0:1-e.clientY/innerHeight*2);
      }else if(!e.button&&document.pointerLockElement&&this.settings.touchpad){
        e.preventDefault();
        this.interact(0,0);
      }else if(!e.button&&!document.pointerLockElement){
        this.drag={id:e.pointerId,x:e.clientX,y:e.clientY,t:performance.now(),moved:false};
        canvas.setPointerCapture(e.pointerId);
      }
    };
    document.addEventListener('mousemove',e=>{
      if(document.pointerLockElement===canvas&&!this.modal&&!this.travelling){
        this.applyLook(e.movementX,e.movementY);
      }
    });
    canvas.onpointermove=e=>{
      if(e.pointerType==='touch'&&touchPts.has(e.pointerId)){
        touchPts.set(e.pointerId,{x:e.clientX,y:e.clientY});
        if(touchPts.size===2){
          const [a,b]=[...touchPts.values()];
          const d=Math.hypot(a.x-b.x,a.y-b.y);
          if(pinchDist>0&&Math.abs(d-pinchDist)>1.5){
            this.player.wheel((pinchDist-d)*3.2,true);
            pinchDist=d;
          }
          return;
        }
      }
      if(!this.drag||this.drag.id!==e.pointerId||document.pointerLockElement)return;
      const dx=e.clientX-this.drag.x,dy=e.clientY-this.drag.y;
      if(!this.drag.moved&&Math.hypot(dx,dy)<(e.pointerType==='touch'?8:3))return;
      this.drag={...this.drag,x:e.clientX,y:e.clientY,moved:true};
      const gain=e.pointerType==='touch'?((this.passenger?.ride&&this.passenger.cam===1?1.8:2.8)*(this.settings.touchSensitivity??1)):1;
      this.applyLook(dx*gain,dy*gain);
    };
    canvas.onpointerup=e=>{
      if(e.pointerType==='touch')clearTouchPts(e.pointerId);
      if(this.drag&&this.drag.id===e.pointerId&&!this.drag.moved&&!e.button){
        if(e.pointerType==='touch'){
          if(performance.now()-this.drag.t<280){
            this.interact(e.clientX/innerWidth*2-1,1-e.clientY/innerHeight*2);
          }
        }else{
          try{canvas.requestPointerLock?.()?.catch(()=>notify('Поворачивайте камеру с зажатой кнопкой мыши'));}catch{}
        }
      }
      if(!this.drag||this.drag.id===e.pointerId)this.drag=null;
    };
    canvas.onpointercancel=e=>{
      if(e.pointerType==='touch')clearTouchPts(e.pointerId);
      if(!this.drag||this.drag.id===e.pointerId)this.drag=null;
    };
    canvas.onlostpointercapture=canvas.onpointercancel;
    window.addEventListener('wheel',e=>{
      if(e.ctrlKey||e.metaKey)e.preventDefault();
      if(this.modal||this.travelling)return;
      if(!e.ctrlKey&&!e.metaKey&&e.target?.closest?.('#mp-chat-log'))return;
      e.preventDefault();
      const g=classifyWheelGesture(e,{touchpad:this.settings.touchpad,invert:this.settings.touchpadInvert});
      if(g.kind==='look'){
        this.applyLook(g.dx,g.dy);
        if(g.auto&&!this._touchpadHintShown){
          this._touchpadHintShown=true;
          notify('Тачпад · включите «Режим тачпада» в Настройках → Управление для обзора стрелками и двумя пальцами');
        }
      }else if(g.delta){
        this.player.wheel(g.delta,g.pinch);
      }
    },{passive:false,capture:true});
    // Safari on macOS fires gesture* events instead of ctrl+wheel for trackpad pinch.
    let safariScale=1;
    canvas.addEventListener('gesturestart',e=>{
      e.preventDefault();
      safariScale=Number.isFinite(e.scale)&&e.scale>0?e.scale:1;
    },{passive:false});
    canvas.addEventListener('gesturechange',e=>{
      e.preventDefault();
      if(this.modal||this.travelling)return;
      const s=Number.isFinite(e.scale)&&e.scale>0?e.scale:safariScale;
      const ratio=s/safariScale;
      safariScale=s;
      if(Math.abs(ratio-1)>.003)this.player.wheel(-Math.log(ratio)*320,true);
    },{passive:false});
    canvas.addEventListener('gestureend',e=>{e.preventDefault();safariScale=1;},{passive:false});
    canvas.addEventListener('webglcontextlost',e=>{
      e.preventDefault();this.travelling=true;this.player.sound.mute(true);
      recover('Браузер потерял графический контекст. Перезапустите игру.');
    });
    window.addEventListener('resize',()=>{if(this.modal&&this.placed&&!this.travelling)this.view.draw(this.sim,this.player.mode==='body');});
  }
  hint(){
    const el=$('lesson');
    clearTimeout(this.hintTimer);
    el.replaceChildren();
    const hints=buildModeHints(this.settings.keybinds,{touchpad:this.settings.touchpad});
    for(const [key,text] of hints[this.player.mode]||[]){
      const group=node('span');group.append(node('kbd',key),document.createTextNode(text));el.append(group);
    }
    el.classList.remove('out');
    this.hintTimer=setTimeout(()=>el.classList.add('out'),9200);
  }
  hud(){
    const a=this.player,mode=a.mode;
    if(this.lastMode!==mode){
      this.lastMode=mode;this.hint();this.refresh();
      $('speed').hidden=mode!=='drive'&&mode!=='kick';$('record').hidden=mode!=='body';
      this.lastHud=-1e4;
    }
    this.touch?.sync();
    if(mode==='kick'){
      const kmh=Math.round(a.kick.speed*3.6);
      $('kmh').textContent=kmh;$('gear').textContent='⚡';
      $('rpm').firstElementChild.style.width=Math.min(100,kmh*4)+'%';
      $('car-info').textContent=this.settings.touch?'Самокат':`${keyLabel(this.settings.keybinds,'crouch')} · Медленно   ${keyLabel(this.settings.keybinds,'cameraReset')} · Вид прямо`;
    }else if(mode==='drive'){
      const d=a.car.getHudData();
      $('kmh').textContent=d.speedKmh;$('gear').textContent=d.gearLabel;
      $('rpm').firstElementChild.style.width=(100*d.rpmNorm)+'%';
      $('car-info').textContent=(d.isDrifting?'ЗАНОС '+d.driftAngle+'°':d.presetName)+'  ·  '+d.speedLimitLabel;
    }
    if(this.sim-this.lastHud>.28){
      this.lastHud=this.sim;
      const location=this.world.nearby(a.x,a.y);
      const rural=location.context==='rural';
      $('street').textContent=rural&&location.place?
        location.place+(location.road?' · '+location.road:''):
        location.road||location.house||location.place||(rural?'За городом':'Kvartal');
      if(this.passenger.hall)$('street').textContent=this.passenger.hall.name;
      else if(this.passenger.surfacePlan?.name)$('street').textContent=this.passenger.surfacePlan.name;

      if(this.passenger.ride)$('street').textContent=this.passenger.ride.until>this.sim?this.passenger.ride.station||'Остановка':this.passenger.ride.nextName||'В пути';
      $('movement').textContent=this.mp?.ridingCar?'Пассажир':this.passenger.ride?'Пассажир':this.passenger.hall?'Метро':a.fly?'Полёт · '+Math.round(a.flySpeed*3.6)+' км/ч':modes[mode]+(mode==='drone'?' · '+Math.round(a.alt)+' м · '+Math.round(a.flySpeed*3.6)+' км/ч':'');
      if(mode==='body')$('record').querySelector('time').textContent=new Date().toLocaleTimeString('ru');
      this.rural=location.context==='rural';
      $('task').hidden=true;
      const pending=[...this.world.tiles.values()].filter(t=>t.dist<130&&!t.ready&&!t.failed);
      if(pending.some(t=>t.stalled)){$('task').textContent='Не удаётся загрузить участок, повторяю…';$('task').hidden=false;}
      else if(pending.length){$('task').textContent='Загружаю соседние улицы…';$('task').hidden=false;}
    }
    let yaw=a.yaw;
    if(mode==='drive'&&a.car.state.camView<2)yaw+=a.car.state.camOrbitYaw;
    const heading=((Math.round(-yaw*180/Math.PI)%360)+360)%360;
    $('direction').textContent=compass[Math.round(heading/45)%8]+' '+heading+'°';
    document.querySelector('.compass i').style.transform='rotate('+(-yaw)+'rad)';
    const target=this.atlas.target;
    $('target').hidden=!target;
    if(target){
      const meters=distTo(a,target);
      const ang=Math.atan2(target.x_m-a.x,target.y_m-a.y)+yaw;
      $('target').querySelector('i').style.transform='rotate('+ang+'rad)';
      $('target').querySelector('span').textContent=target.name+' · '+distance(meters);
      if(meters<6){notify('Вы на месте');this.atlas.target=null;}
    }
    this.atlas.miniMap(this.sim);
  }
  render(dt,trafficDt=dt){
    this.camera.restore();
    const p=this.player;
    const route=this.passenger.ride?.route?.id;
    const ride=this.passenger.ride;
    this.world.approachTile=ride?.approachTile;
    if(route&&ride.type!=='bus'){
      // Near a four-tile corner give the track ahead priority over side tiles.
      this.world.trackTile=this.world.id(ride.x+280*Math.cos(ride.angle),ride.y+280*Math.sin(ride.angle));
    }else this.world.trackTile=null;
    if(route!==this.world.rideRoute){
      this.world.rideRoute=route;
      this.world.lastQ=-1;
    }
    this.world.update(p.x,p.y,p.alt,this.sim);
    if(dt>0&&this.lookKeys?.size&&!this.modal&&!this.travelling){
      const {dx,dy}=keyboardLookDelta(this.lookKeys,dt);
      this.applyLook(dx,dy);
    }
    if(dt>0&&!this.board&&!this.passenger.ride&&!this.passenger.hall&&!this.passenger.interior&&!this.mp?.ridingCar)p.update(dt);
    else p.updateAvatar(dt,!!(this.passenger.ride||this.passenger.hall||this.passenger.interior||this.mp?.ridingCar));
    p.riding=!!this.passenger.ride||!!this.mp?.ridingCar;
    this.life.update(trafficDt,this.sim,p);
    if(this.board){
      if(this.sim>=(this.nextBoard||0)){refreshBoard(this);this.nextBoard=this.sim+.45;}
    }else this.passenger.update(dt);
    this.mp?.update(dt,this.sim);
    if(this.mp?.ridingCar)this.mp.updatePassengerCamera(dt);
    this.hud();
    let density=0,pass=0,pan=0,passSpeed=0;
    const passenger=this.passenger;
    if(this.settings.life&&!passenger.below)for(const m of this.life.movers){
      if(m.seg.kind!=='road'||m===passenger.ride)continue;
      if(Math.abs(m.z-p.eye)>12)continue;
      const dx=m.x-p.x,dy=m.y-p.y,d=Math.hypot(dx,dy,m.z-p.eye);
      density+=clamp(1-d/54,0,1);
      const volume=clamp(m.v/10,0,1)*clamp(1-d/28,0,1)**2;
      if(volume>pass){
        pass=volume;passSpeed=m.v||0;pan=(dx*Math.cos(p.yaw)+dy*Math.sin(p.yaw))/Math.max(d,2);
      }
    }
    let nearbyTrees=0;
    for(const t of this.world.tiles.values()){
      if(!t.ready||t.dist>80)continue;
      const trees=t.data.environment.trees||[];
      for(let i=0;i<trees.length;i++){
        if(Math.hypot(trees[i].x_m-p.x,trees[i].y_m-p.y)<45)nearbyTrees++;
      }
    }
    const treeDensity=clamp(nearbyTrees/40,0,1);
    const env={
      below:!!passenger.below,
      hall:!!passenger.hall,
      ride:passenger.ride||null,
      interior:!!passenger.interior,
      escalator:!!passenger.escalator,
      kickSpeed:p.mode==='kick'?(p.kick?.speed||0):0,
      driving:p.mode==='drive',
      passSpeed,
      treeDensity,
    };
    p.sound.vehicles(this.sim,p,this.settings.life?this.life.movers:[],passenger.ride,passenger.below);
    p.sound.update(this.sim,this.rural,Math.min(1,density*.5),pass,pan,!!(passenger.below||passenger.ride||passenger.interior),env);
    // Pedestrian tunnels use indoor lighting on their own geometry. The
    // surface visible through the stairwell should keep its daylight and sky.
    this.view.uniforms.belowGround.value=Number(!!passenger.below&&p.eye<this.world.height(p.x,p.y)-2);
    this.view.uniforms.sheltered.value=Number(!!(passenger.interior||passenger.hall||
      passenger.ride&&passenger.cam!==2||p.mode==='drive'&&p.car?.state.camView===2));
    const shot=this.mp?.ridingCar?'shared-'+this.mp.ridingCar.camView:passenger.ride?'rider-'+passenger.cam:
      passenger.interior?.plan?.underpass?p.mode:passenger.interior?'interior':passenger.hall?'station':p.mode==='drive'?'drive-'+p.car.state.camView:
      p.mode==='kick'?'kick-'+p.kick.first:(p.mode==='walk'&&p.thirdPerson?'walk-3p':p.mode);
    this.camera.present(shot,performance.now(),!!(passenger.below||passenger.interior||passenger.hall));
    this.view.draw(this.sim,p.mode==='body'&&!this.passenger.cam);
  }
  frame(now){
    if(this.trailer?.overrideFrame){
      if(!this.trailer.manual){
        this.trailer.tick(now);
        requestAnimationFrame(this.frame);
      }
      return;
    }
    if(!this.placed||this.travelling||document.hidden||this.rotateRequired){requestAnimationFrame(this.frame);return;}
    const onTitle=this.modal==='title'||(this.modal==='settings'&&this.returnModal==='title');
    if(onTitle){
      const dt=clamp((now-this.lastTime)*.001,.001,.06);
      this.lastTime=now;this.sim+=dt;
      const p=this.player;
      try{
        const height=this.camera.title(p,dt);
        this.world.update(p.x,p.y,height,this.sim);
        this.camera.present('title',now);
        this.life.update(dt,this.sim,p);
        this.view.uniforms.belowGround.value=0;this.view.uniforms.sheltered.value=0;
        this.view.draw(this.sim,false);
      }catch(err){console.error(err);}
      requestAnimationFrame(this.frame);return;
    }
    if(this.modal&&!this.board){
      if(this.bgTransition>0){
        const dt=clamp((now-this.lastTime)*.001,.001,.06);
        this.lastTime=now;this.sim+=dt;this.bgTransition=Math.max(0,this.bgTransition-dt);
        this.view.draw(this.sim,this.player.mode==='body'&&!this.passenger.cam);
      }
      requestAnimationFrame(this.frame);return;
    }
    const duration=now-this.lastTime;
    const dt=clamp(duration*.001,.001,.079);
    // Traffic signals and vehicles share elapsed time even on slower GPUs.
    // Keep the smaller player physics cap and discard long tab pauses.
    const trafficDt=clamp(duration*.001,.001,.24);
    this.sim+=trafficDt;this.lastTime=now;this.frames++;
    try{this.render(dt,trafficDt);}
    catch(err){console.error(err);this.travelling=true;recover('Не удалось показать сцену. Попробуйте снова.');}
    const elapsed=now-this.startSample;
    if(elapsed>1440){
      const fps=this.frames*1000/elapsed,view=this.view,info=view.renderer.info;
      if(this.settings.stats)$('performance').textContent=Math.round(fps)+' FPS · '+Math.round(view.resolution*100)+'% · '+this.world.live+' уч.\n'+info.render.calls+' вызовов · '+Math.round(info.render.triangles/1000)+' тыс. тр.';
      if(this.settings.adaptive&&this.frames>=3&&!this.world.running){
        if(fps<34)view.scale(view.resolution-(fps<21?.145:.065));
        if(fps>55)view.scale(view.resolution+.035);
      }
      this.frames=0;this.startSample=now;
    }
    requestAnimationFrame(this.frame);
  }
}

async function manifest(){
  for(let i=0;;i++){
    try{
      const r=await fetch('/api/chunks',{cache:'no-store',signal:AbortSignal.timeout?.(12000)});
      if(!r.ok)throw Error('Сервер карты недоступен · '+r.status);
      return await r.json();
    }catch(error){
      if(i>=2)throw error;
      showLoad('Восстанавливаю связь с картой',10);
      await new Promise(resolve=>setTimeout(resolve,300*(i+1)));
    }
  }
}
async function boot(){
  const game=new Game(await manifest());
  if(query.get('debug')==='1'||query.has('trailer'))window.district=game;
  await game.start();
  if(query.has('trailer')){
    const {TrailerDirector}=await import('../trailer/director.js');
    game.trailer=new TrailerDirector(game,query);
    await game.trailer.init();
  }
}
boot().catch(error=>{
  console.error(error);
  const issue=/WebGL|context/i.test(error.message)?'Для игры нужен WebGL 2. Проверьте аппаратное ускорение браузера.':
    'Не удалось запустить карту. Откройте игру через локальный сервер.';
  recover(issue);
  document.querySelector('[data-action=retry]').onclick=()=>location.reload();
  $('recovery').querySelector('[data-action=home]').onclick=()=>location.assign('/');
});
