import {color,seedOf} from './geometry.js';

// Fallback finishes are deterministic per building, across detail passes and
// tile reloads. Surveyed colours and user corrections always take precedence.
const plaster=['#debc81','#adc4b2','#e1cb9f','#cc9982','#aac0ca','#d8b8a5',
  '#c6c7ad','#ddcaad','#d5a976','#b5bfb9','#e0c498','#b1c6c6'];
const finishes={
  brick_historic:plaster,
  modern_residential:['#e1d7c6','#c8bcab','#d6d7ce','#b5babc','#e6d9bb','#b97c5d'],
  lowrise:['#9fbaad','#cca073','#86a6b0','#baa488','#d5ba85','#aa7662','#b9bca1'],
  generic_lowrise:['#bdab91','#caa789','#c5bca9','#bfc1b6','#b79887','#d8c59f'],
  industrial_service:['#999b95','#acaaa0','#ac7964','#aaa794','#a7b3b8','#b39273'],
  civic:['#e0c596','#d2bca9','#d3cbbb','#adc0bf','#dacdb2'],
  glass_modern:['#65818e','#708488','#617584','#829596','#697580'],
  business:['#aaaeb1','#9d9890','#b6c1c6','#c4b8ac'],
  retail:['#a8b0af','#b4aba2','#97a4ad','#ada9a2','#c6c1b6'],
  religious:['#e8dbc1','#c59473','#ecdcb9','#f2e7d4','#c77c61'],
  brick_soviet:['#c58a68','#ceae8b','#be795e','#cbbda3','#be8266','#bba58c','#ceac79'],
  panel_soviet:['#cdc9bf','#bdbbb2','#cbc6b1','#c4c6c2','#c3b4a1'],
  block_soviet:['#c4b8aa','#c8c2b9','#bfc4be','#d5c6ac'],
};
const railings=['#527d7c','#a96849','#94a7b0','#768763','#914f46','#ad916b','#507187','#cec6af'];
const contemporary=['#5c6873','#804738','#ac673c','#51595d','#667c75','#9e8059'];
const siding=['#e2dac7','#7f9c9b','#a1b4bf','#a08573','#c9bc9c','#7592a9','#ad7760'];
function mix(a,b,t){
  const u=color(a),v=color(b);
  return '#'+[16,8,0].map(k=>Math.round(((u>>k)&255)*(1-t)+((v>>k)&255)*t).toString(16).padStart(2,'0')).join('');
}
// Separate maintenance histories for individual flats, but a common finish
// down a stack of loggias. Never vary a specified or observed balcony colour.
export function balconyFinish(app,seed,column,floor,modern){
  if(!app.estimatedBalcony)return app.balcony_hex;
  const stack=seedOf(seed+'|'+column),flat=seedOf(stack+'|'+floor);
  const c=app.balcony_hex;
  if(modern)return mix(c,'#eeeadf',(stack%3)*.035);
  if(flat%7===0)return mix(c,siding[(flat>>>7)%siding.length],.76);
  return mix(c,stack&8?'#faf0dc':'#332f30',.035+(stack%5)*.032);
}
export function localFinish(b,app){
  if(!app)return app;
  const p=b.passport,seed=seedOf(b.id),[lat,lon]=b.centroid_wgs||[];
  const core=Math.hypot((lat-59.938676)*111200,(lon-30.314494)*55700)<3400;
  const period=core&&(!p.year||p.year<1920)&&!p.series&&p.levels>=2&&p.levels<=7&&
    ['brick_historic','brick_soviet','generic_lowrise','civic'].includes(p.arch_class)&&
    !/glass|metal|wood|стекл|дерев/i.test(p.wall_material||'');
  const a={...app};
  const modern=p.arch_class==='modern_residential';
  const historic=period||p.arch_class==='brick_historic';
  const accents=modern?contemporary:railings;
  const paint=accents[(seed>>>8)%accents.length];
  if(app.source==='fallback_passport'&&!p.osm_colour){
    const choices=period?plaster:finishes[p.arch_class];
    if(choices){
      const wall=choices[seed%choices.length];
      a.pri_hex=a.wall_primary_hex=mix(wall,seed&16?'#ffefd3':'#736456',.02+(seed%7)*.009);
      a.base_hex=mix(a.pri_hex,'#443b3c',period?.49:.58);
      a.acc_hex=a.accent_hex=historic?mix(a.pri_hex,'#fff8e7',.79):
        mix(a.pri_hex,paint,modern?.88:.73);
      if(historic&&(app.roof_source==='fallback'||!app.roof_source)){
        a.roof_hex=['#6c7776','#717772','#637c76','#7b6d64','#70787c'][seed%5];
      }
      if(period){a.periodFinish=true;a.source='district';}
    }
  }
  if(!a.balcony_hex&&(p.balconies!=='none'||a.periodFinish)){
    const accent=a.accent_hex||a.acc_hex||a.pri_hex;
    a.balcony_hex=historic?'#344344':mix(accent,paint,modern?.16:.52);
    a.estimatedBalcony=true;
  }
  return a;
}
