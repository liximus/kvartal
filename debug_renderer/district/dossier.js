import {mapLinks} from './maplinks.js';
import {$,node,icon} from './icons.js';
import {styles,roofNames,singleVolume} from './corrections.js';
const types={apartments:'Многоквартирный дом',house:'Частный дом',service:'Служебное здание',garages:'Гаражи',garage:'Гараж',industrial:'Промышленное здание',warehouse:'Склад',retail:'Магазин',commercial:'Торговое здание',roof:'Навес',church:'Церковь',transportation:'Транспорт',office:'Офисное здание',dormitory:'Общежитие',university:'Университет',school:'Школа',kindergarten:'Детский сад',hospital:'Больница',parking:'Паркинг',train_station:'Станция',hotel:'Гостиница',public:'Общественное здание',detached:'Частный дом',construction:'Стройка',residential:'Жилой дом',greenhouse:'Теплица',guardhouse:'Пост охраны',kiosk:'Киоск',barn:'Амбар',shed:'Сарай',farm_auxiliary:'Хозпостройка'};
const model={khrushchevka_5:'Кирпичная пятиэтажка',private_house:'Индивидуальный',soviet_panel_9_12:'Панельный',stalinka_brick:'Кирпичный довоенный или послевоенный',modern_monolith:'Монолитный',glass_tower:'Высотный с остеклением',block_tower:'Блочная башня',block_5:'Блочная пятиэтажка',soviet_panel_ii68:'Серия II-68',soviet_panel_p44:'Серия П-44',pre_rev_brick:'Исторический кирпичный',brick_tower:'Кирпичная башня',panel_5:'Панельная пятиэтажка'};
const mat={wood:'Дерево',metal:'Металл',panel:'Панели',brick:'Кирпич',plaster:'Штукатурка',stone:'Камень',glass:'Стекло',concrete:'Бетон',concrete_panels:'Бетонные панели',blocks:'Блоки',wooden:'Дерево',tiles:'Плитка',steel:'Сталь',cement_block:'Цементный блок'};
const roofs={flat:'Плоская',hipped:'Вальмовая',gabled:'Двускатная',dome:'Купол',round:'Сводчатая',pyramidal:'Шатровая',skillion:'Односкатная',mansard:'Мансардная'};
const source={district:'По палитре района · оценка',neighbour:'По соседним домам',local:'Ваши изменения',street_survey:'Уличные панорамы',photo_street:'Фото и панорамы',osm:'OpenStreetMap',osm_photo:'Карта и фото',hq_rectified_pano:'Панорама',landmark:'По типу здания',
  '2GIS':'Фотографии 2ГИС',fallback_passport:'По типу здания',satellite:'Спутниковый снимок',inferred:'Оценка',satellite_fit:'Адрес и снимок крыши','2gis':'2ГИС',passport:'Паспорт дома',height:'По высоте'};
Object.assign(types,{mall:'Торговый центр',supermarket:'Супермаркет',hypermarket:'Гипермаркет',
  department_store:'Универмаг',commercial:'Деловое здание',chapel:'Часовня',cathedral:'Собор',
  mosque:'Мечеть',synagogue:'Синагога',place_of_worship:'Культовое здание',temple:'Храм',religious:'Культовое здание'});
Object.assign(model,{shopping_centre:'Торговый комплекс',retail_commercial:'Магазин',business:'Деловой центр',place_of_worship:'Культовое здание'});
export function dossier(game,b){
  const c=$('dossier'),a=b.appearance||{},p=b.passport;
  const name=b.name||b.address||types[p.building_type]||'Здание';
  const displayType=types[p.building_type]||'Здание';
  c.replaceChildren(node('h2',name),node('p',b.address&&b.name?b.address:displayType));
  const [lat,lon]=b.centroid_wgs;
  c.append(node('small',lat.toFixed(6)+', '+lon.toFixed(6)),mapLinks(lat,lon));
  const rows=node('dl');
  function add(k,v){if(v!=null&&v!=='')rows.append(node('dt',k),node('dd',String(v)));}
  const estimate=(source,score)=>source==='neural'?' · ИИ '+Math.round(score*100)+'%':source==='local'?' · ваше':
    ['osm','passport','2gis'].includes(source)?'':' · оценка';
  if(name!==displayType||p.type_source==='neural')add('Назначение',displayType+estimate(p.type_source,p.type_score));
  add('Серия',p.series);add('Модель',model[p.archetype]);
  add('Постройка',p.year);
  const levels=Math.max(p.levels||1,...b.sections.map(s=>s.levels||0));
  add('Этажей',levels+estimate(p.levels_source,p.levels_score));
  add('До верха стен',Math.max(...b.sections.map(s=>s.base_m+s.height_m)).toFixed(1)+' м');
  add('Стены',mat[p.wall_material]||p.wall_material);
  add('Крыша',roofNames[p.roof_shape]||roofs[p.roof_shape]);
  add('Секций',b.sections.length>1?b.sections.length:null);
  add('Контур',source[b.geometry_source]||'Оценка');
  add('Цвет фасада',source[a.source]||'Оценка');
  const survey=a.evidence?.street;
  if(survey&&['street_survey','photo_street'].includes(a.source))add('Совпало ракурсов',survey.support+' из '+survey.passed);
  if(a.panorama_views)add('Похожие ракурсы',a.panorama_support+' из '+a.panorama_views);
  add('Цвет крыши',source[a.roof_source]||'Оценка');
  c.append(rows);
  const palette=node('div',null,'palette');
  for(const [caption,k] of [['Фасад','pri_hex'],['Детали','acc_hex'],['Балконы','balcony_hex'],['Цоколь','base_hex'],['Кровля','roof_hex']]){
    if(!/^#[a-f0-9]{6}$/i.test(a[k]))continue;
    const swatch=node('div');swatch.title=caption+' '+a[k];swatch.style.backgroundColor=a[k];palette.append(swatch);
  }
  c.append(palette);
  const edit=houseEditor(game,b);
  c.append(edit.panel);
  const button=node('button','На карте','outline');button.prepend(icon('pin'));
  button.onclick=()=>{
    game.open('map');game.atlas.choose({kind:'Здание',buildingId:b.id,address:b.address,name,lat,lon,x_m:b.centroid_m[0],y_m:b.centroid_m[1]});
  };
  c.append(button);
  const photos=node('button',game.world.info.cache_only?'Панорамы из кеша':'Проверить панорамы','outline');
  c.append(photos);
  photos.onclick=async()=>{
    photos.textContent='Ищу виды фасада…';photos.disabled=true;
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),30000);
    try{
      const data=await fetch((game.world.info.prefix||'')+'/api/building/inspect',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({building:b}),signal:controller.signal}).then(r=>r.json());
      if(!data.ok)throw Error('inspect');
      if(!photos.isConnected)return;
      if(!data.panoramas.length){
        photos.textContent=game.world.info.cache_only?'В кеше нет панорам этого дома':'Нет подходящих панорам';return;
      }
      photos.remove();
      for(const img of data.panoramas.slice(0,4)){
        if(!img.photo_b64?.startsWith('data:image/'))continue;
        const el=node('img');el.src=img.photo_b64;el.alt=name;
        el.title='Щёлкните по стене, чтобы взять цвет фасада';
        el.onclick=e=>edit.pick(el,e);
        c.append(el,node('small','Яндекс Панорамы · '+(img.date_label||'дата неизвестна')+' · '+Math.round(img.dist_m)+' м'));
      }
      const help=node('p','Нажмите на освещённую часть стены, чтобы взять её цвет.');
      c.insertBefore(help,c.querySelector('img'));
      help.scrollIntoView({block:'start'});
    }catch{photos.textContent='Панорамы недоступны · Повторить';photos.disabled=false;}
    finally{clearTimeout(timeout);}
  };
}

function houseEditor(game,b){
  const store=game.world.corrections,raw=store.original(b);
  const patch={...store.edits.get(b.id)};
  const panel=node('details',null,'house-editor');
  panel.append(node('summary',store.edits.has(b.id)?'Ваши изменения':'Настроить дом'));
  const controls=node('form');
  const pickers={};
  function field(text,input,key){
    const row=node('label',text);
    input.name=key;
    row.append(input);controls.append(row);
    return input;
  }
  for(const [text,key,fallback] of [
    ['Стены','pri_hex','#bead98'],['Детали','acc_hex','#dedad1'],['Балконы','balcony_hex',b.appearance.accent_hex||b.appearance.acc_hex||'#999389'],['Цоколь','base_hex','#736e64'],['Крыша','roof_hex','#817b76']
  ]){
    const input=field(text,node('input'),key);
    input.type='color';input.value=b.appearance[key]||fallback;
    input.oninput=()=>{patch[key]=input.value;};
    pickers[key]=input;
  }
  function select(text,key,options){
    const input=field(text,node('select'),key);
    input.add(new Option('Как на карте',''));
    for(const [v,title] of Object.entries(options))input.add(new Option(Array.isArray(title)?title[0]:title,v));
    input.value=patch[key]||'';
    input.onchange=()=>{patch[key]=input.value;};
  }
  if(singleVolume(raw)){
    select('Тип дома','style',styles);
    const floors=field('Этажей',node('input'),'levels');
    floors.type='number';floors.min='1';floors.max='140';floors.step='1';
    floors.placeholder=String(raw.passport.levels);
    floors.value=patch.levels||'';
    floors.oninput=()=>{patch.levels=Number(floors.value);};
  }
  select('Форма крыши','roof_shape',roofNames);
  controls.append(node('p',singleVolume(raw)?'Изменения хранятся только в этом браузере.':
    'У дома несколько объёмов или открытое основание. Высота секций сохранится. Изменения хранятся в этом браузере.'));
  const actions=node('div',null,'action-row');
  const save=node('button','Применить','primary');
  save.type='submit';actions.append(save);
  const error=node('p');
  function commit(value) {
    try{
      game.world.correct(b,value);
      game.close();
      game.notify(value?'Обновляю дом':'Возвращаю данные карты');
    }catch{error.textContent='Изменения не сохранены. Проверьте доступ к хранилищу браузера.';}
  }
  if(store.edits.has(b.id)){
    const reset=node('button','Сбросить','outline');
    reset.type='button';reset.onclick=()=>commit(null);actions.append(reset);
  }
  controls.append(actions,error);
  controls.onsubmit=e=>{e.preventDefault();commit(patch);};
  panel.append(controls);
  function pick(img,event) {
    const rect=img.getBoundingClientRect();
    const x=(event.clientX-rect.x)/rect.width*img.naturalWidth;
    const y=(event.clientY-rect.y)/rect.height*img.naturalHeight;
    const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
    ctx.drawImage(img,Math.max(0,Math.min(x-3,img.naturalWidth-7)),Math.max(0,Math.min(y-3,img.naturalHeight-7)),7,7,0,0,7,7);
    const data=ctx.getImageData(0,0,7,7).data;
    const color='#'+[0,1,2].map(channel=>{
      const values=Array.from({length:49},(_,i)=>data[4*i+channel]);
      return values.sort((a,b)=>a-b)[24].toString(16).padStart(2,'0');
    }).join('');
    patch.pri_hex=pickers.pri_hex.value=color;
    panel.open=true;panel.scrollIntoView({block:'nearest'});
    game.notify('Образец стены · '+color);
  }
  return {panel,pick};
}
