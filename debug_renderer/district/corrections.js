import {localFinish} from './palette.js';
// User observations override the display in this browser only. Source values
// are retained separately, including newer ones received during an HQ update.
export const styles={
  house:       ['Частный дом','house','private_house','lowrise','wood','none',2.98],
  brick:       ['Кирпичный дом','apartments','khrushchevka_5','brick_soviet','brick','balcony',2.94],
  panel:       ['Панельный дом','apartments','soviet_panel_9_12','panel_soviet','panel','loggia',2.88],
  block:       ['Блочный дом','apartments','block_tower','block_soviet','blocks','balcony',2.91],
  residential: ['Современный дом','apartments','modern_monolith','modern_residential','concrete','loggia',3.17],
  heritage:    ['Исторический дом','public','pre_rev_brick','brick_historic','brick','none',3.77],
  glass:       ['Стеклянная башня','office','glass_tower','glass_modern','glass','none',3.71],
  shop:        ['Магазин','retail','retail_commercial','retail','metal','none',3.85],
  mall:        ['Торговый центр','mall','shopping_centre','retail','metal','none',4.65],
  office:      ['Офисный центр','office','business','business','concrete','none',3.65],
  religious:   ['Культовое здание','place_of_worship','place_of_worship','religious','stone','none',5.2],
  school:      ['Школа','school','school','civic','brick','none',3.55],
  workshop:    ['Промышленное','industrial','industrial','industrial_service','concrete','none',5.4],
  garage:      ['Гараж','garage','utility','utility','metal','none',2.83]
};
export const roofNames={flat:'Плоская',hipped:'Вальмовая',gabled:'Двускатная',dome:'Купол',round:'Сводчатая',pyramidal:'Шатровая',skillion:'Односкатная',mansard:'Мансардная',gambrel:'Ломаная',saltbox:'Асимметричная',cone:'Коническая'};
export function singleVolume(b){
  return b.sections.length===1 && b.sections[0].base_m===0 && b.passport.arch_class!=='open_structure';
}
function clean(p) {
  const values={};
  if(!p||typeof p!=='object')return values;
  for(const name of ['pri_hex','roof_hex','acc_hex','balcony_hex','base_hex'])
    if(typeof p[name]==='string'&&/^#[a-f0-9]{6}$/i.test(p[name])) values[name]=p[name];
  if(Object.hasOwn(styles,p.style))values.style=p.style;
  if(Object.hasOwn(roofNames,p.roof_shape))values.roof_shape=p.roof_shape;
  if(Number.isInteger(p.levels)&&p.levels>=1&&p.levels<=140)values.levels=p.levels;
  return values;
}

export class Corrections {
  constructor(origin){
    this.key='district.houses.'+origin.join('_');
    this.originals=new WeakMap();
    this.edits=new Map();
    try{
      const data=JSON.parse(localStorage.getItem(this.key)||'{}');
      for(const [id,change] of Object.entries(data))this.edits.set(id,clean(change));
    }catch{}
  }
  initialise(b){b.appearance=localFinish(b,b.appearance);this.apply(b);}
  original(b){return this.originals.get(b)||b;}
  update(b,newAppearance) {
    const source=this.original(b);
    newAppearance=localFinish(source,newAppearance);
    if(JSON.stringify(source.appearance)===JSON.stringify(newAppearance))return false;
    source.appearance=newAppearance;
    this.apply(b);
    return true;
  }
  save(b,changes){
    const data=clean(changes);
    const next=new Map(this.edits);
    if(!Object.keys(data).length)next.delete(b.id);
    else next.set(b.id,data);
    localStorage.setItem(this.key,JSON.stringify(Object.fromEntries(next)));
    this.edits=next;
    this.apply(b);
  }
  apply(b) {
    const edit=this.edits.get(b.id);
    if(this.originals.has(b))Object.assign(b,this.originals.get(b));
    if(!edit){this.originals.delete(b);return;}
    const source={passport:b.passport,sections:b.sections,appearance:b.appearance};
    this.originals.set(b,source);
    const p=b.passport={...source.passport},a=b.appearance={...source.appearance};
    const sections=b.sections=source.sections.map(v=>({...v}));
    for(const key of ['pri_hex','acc_hex','balcony_hex','base_hex','roof_hex'])if(edit[key])a[key]=edit[key];
    if(edit.balcony_hex)a.estimatedBalcony=false;
    if(edit.pri_hex) {
      a.wall_primary_hex=edit.pri_hex;a.source='local';
      for(const sec of sections)sec.wall_hex=edit.pri_hex;
    }
    if(edit.acc_hex)a.accent_hex=edit.acc_hex;
    if(edit.roof_hex){
      a.roof_source='local';
      for(const sec of sections)sec.roof_hex=edit.roof_hex;
    }
    if(edit.roof_shape){
      a.roof_shape=p.roof_shape=edit.roof_shape;
      p.roof_height_m=null;p.mapped_roof=true;
      for(const sec of sections){sec.roof_shape=edit.roof_shape;sec.roof_height_m=null;}
    }
    if(!singleVolume(source))return;
    const sec=sections[0],style=styles[edit.style];
    if(style){
      [,p.building_type,p.archetype,p.arch_class,p.wall_material,p.balconies]=style;
      a.periodFinish=false;
      p.type_source='local';p.landmark=null;p.series=null;
      sec.material=p.wall_material;
      a.edges_meta=[];a.material=p.wall_material;
    }
    if(edit.levels){
      const meters=style?.[6]||Math.max(2.56,Math.min(4.6,sec.height_m/Math.max(1,sec.levels)));
      sec.levels=p.levels=edit.levels;
      sec.height_m=Math.round(meters*edit.levels*100)/100;
      p.osm_height_m=sec.osm_height_m=null;
      p.levels_source='local';
    }
  }
}
