// Colour constants and the off-screen composite are in display space. Geometry is
// lit in linear space before the film grade. All times of day use the same shaders.
export const worldVertex = `
attribute vec4 nKind;
attribute vec4 tintAO;
varying vec3 wp,wn;
uniform vec3 localOrigin,localEye;
varying vec2 materialGrid;
varying vec2 tex;
varying vec4 tint;
varying float kind, windowScale;
uniform float time;
void main(){
  vec4 p=vec4(position,1.);
  vec3 n=nKind.xyz;
  kind=floor(nKind.w*127.+.5);
  windowScale=1.;
  // The ten facade materials have eight optional measured width variants.
  // Cache these in unused material numbers so vertex size stays unchanged.
  if(kind>=40. && kind<120.){
    windowScale=.68+floor((kind-40.)*.1)*.09;
    kind=2.+mod(kind-40.,10.);
  }
  tint=tintAO;
  tex=uv;
  // Project before instancing so paint and upholstery move with each car.
  materialGrid=abs(n.y)>.54?position.xz:vec2(dot(position.xz,vec2(-n.z,n.x)),position.y);
  #ifdef USE_INSTANCING
    p=instanceMatrix*p;
    n=normalize(mat3(instanceMatrix)*n);
    #ifdef USE_INSTANCING_COLOR
      if(kind==18.||kind==31.||kind==24.)tint.rgb*=instanceColor;
    #endif
  #endif
  wp=(modelMatrix*p).xyz-localOrigin;
  wn=normalize(mat3(modelMatrix)*n);
  if(kind==18.||kind==32.){
    float breeze=sin(time*1.6+wp.x*.26+wp.z*.11)+.4*sin(time*2.7+wp.z*.29);
    float f=kind==32.?tex.y*.42:1.;
    wp.x+=breeze*.043*f;wp.z+=breeze*.017*f;
  }
  gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*(wp-localEye),1.);
}
`;

const shared=`
uniform vec3 sun, zenith, horizon, sunColor, ambient;
uniform float fogDensity,night,rain,time;
float hash(vec2 p){
  vec3 q=fract(vec3(p.xyx)*.1031);
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
float noise(vec2 p) {
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
             mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
float sq(float a){return a*a;}
float sat(float v){return clamp(v,0.,1.);}
vec3 air(vec3 dir) {
  float sundot=max(0.,dot(dir,sun));
  float h=sat(dir.y);
  float gradient=1.-exp(-h*(1.9+.43*h));
  float sunset=(1.-smoothstep(.24,.34,sun.y))*(1.-rain);
  float glow=pow(sundot,3.);
  vec3 dusk=mix(vec3(.565,.502,.624),vec3(.967,.579,.332),glow);
  vec3 c=mix(mix(horizon,dusk,sunset),zenith,gradient);
  c+=sunset*vec3(.143,.046,.039)*exp(-abs(h-.144)*9.)*(.46+.54*glow);
  return c+sunColor*(.068*pow(sundot,5.)+.071*pow(sundot,24.))*(1.-rain*.86);
}
`;

export const skyVertex = `
varying vec3 ray;
void main(){
  ray=(modelMatrix*vec4(position,1.)).xyz-cameraPosition;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  gl_Position.z=gl_Position.w;
}`;
export const skyFragment=shared+`
varying vec3 ray;
void main(){
  vec3 d=normalize(ray);
  float h=sat(d.y), nd=max(0.,dot(sun,d));
  vec3 sky=air(d);
  vec2 uv=d.xz/(max(.0,d.y)+.084)*1.49+vec2(time*.005,time*.0017);
  mat2 m=mat2(1.71,1.26,-1.26,1.71);
  float cloud=noise(uv)*.436;
  uv=m*uv; cloud+=noise(uv)*.25;
  uv=m*uv; cloud+=noise(uv)*.156;
  uv=m*uv; cloud+=noise(uv)*.091;
  uv=m*uv; cloud+=noise(uv)*.048;
  uv=m*uv; cloud+=noise(uv)*.024;
  float opacity=smoothstep(.473-rain*.29,.636,cloud)*smoothstep(.005,.135,h)*.894;
  vec3 tint=mix(horizon*1.105,zenith*.38+horizon*.59,smoothstep(.583,.86,cloud));
  tint+=sunColor*.2*(1.-rain)*smoothstep(.75,1.,nd);
  tint+=.067*sunColor*(1.-smoothstep(.51,.66,cloud));
  float sunset=1.-smoothstep(.24,.34,sun.y);
  vec3 fringe=mix(vec3(.98,.57,.44),vec3(1.,.798,.446),pow(nd,6.));
  tint=mix(tint,mix(fringe,vec3(.40,.345,.486),smoothstep(.51,.77,cloud)),.83*sunset);
  float lunar=smoothstep(.62,.95,night);
  float core=smoothstep(.99968,.99978,nd);
  float halo=.115*pow(nd,55.)+.18*pow(nd,660.)+.24*pow(nd,1770.);
  sky+=mix(vec3(1.,.77,.48),vec3(.52,.67,1.),lunar)*halo*(1.-rain)*mix(1.,.46,lunar);
  vec2 dome=d.xz/(h+.48)*246.;
  float star=hash(floor(dome));
  float point=1.-smoothstep(.0,.32,length(fract(dome)-.5));
  sky+=vec3(.83,.88,1.)*point*smoothstep(.994,1.,star)*lunar*smoothstep(.08,.47,h);
  vec3 moon=vec3(.86,.91,1.)*(.92+.08*noise(d.xz*640.));
  sky=mix(sky,mix(vec3(1.,.954,.784),moon,lunar),core*(1.-rain));
  sky=mix(sky,tint,opacity*(1.-core*.58));
  gl_FragColor=vec4(sky,1.);
}`;

export const worldFragment=shared+`
varying vec3 wp,wn;
uniform vec3 localOrigin,localEye;
varying vec2 materialGrid;
varying vec2 tex;
varying vec4 tint;
varying float kind, windowScale;
uniform vec4 room,roomSize,stairOpenings[6];
uniform int stairCount;
uniform float inPassage;
uniform float indoor,belowGround;
uniform sampler2D groundMap, labelMap, shadowMapLocal, focusMap, lightField;
uniform vec3 focusArea;
uniform mat4 lightVP;
uniform float shadowReach, shadows, shadowTexel, torch, quality;
uniform vec3 torchPos, torchDir;
uniform vec4 lamps[8],headlights[5];
uniform float beamScale[5];
uniform vec3 eye;
float visibility(vec3 n,float lambert,float dist) {
  if(shadows<.5 || lambert<.001 || dist>shadowReach)return 1.;
  vec3 uvz=(lightVP*vec4(wp+n*(.057+shadowTexel*77.),1.)).xyz*.5+.5;
  float fade=smoothstep(.416,.497,max(abs(uvz.x-.5),abs(uvz.y-.5)));
  if(fade>=.99||uvz.z>=1.||uvz.z<=0.)return 1.;
  float compareZ=uvz.z-.000295-(1.-lambert)*.00041;
  float v=0.;
  // Fade a fixed-size PCF kernel at the edge of the local sun map.
  vec2 offset=shadowTexel*vec2(.89,.43);
  v+=step(compareZ,texture2D(shadowMapLocal,uvz.xy+offset).x);
  v+=step(compareZ,texture2D(shadowMapLocal,uvz.xy-offset).x);
  offset=vec2(-offset.y,offset.x);
  v+=step(compareZ,texture2D(shadowMapLocal,uvz.xy+offset).x);
  v+=step(compareZ,texture2D(shadowMapLocal,uvz.xy-offset).x);
  return mix(v*.25,1.,fade);
}
float square(vec2 pos, vec2 halfSize, float softness) {
  vec2 delta=abs(pos)-halfSize;
  float e=max(delta.x,delta.y);
  return 1.-smoothstep(-softness,softness,e);
}
vec3 glass(vec2 pane,vec2 cell,vec3 r,float id,out float emissive) {
  vec2 key=cell+vec2(floor(id*277.),floor(id*17.));
  float seed=hash(key);
  float variant=hash(key+vec2(71.,57.));
  float lamp=hash(key.yx-93.);
  // Glazing reflects both the tree line and the sky. A small parallax shift
  // gives the painted blinds some depth behind the frame, without rooms.
  float skyY=r.y+pane.y*.12;
  float canopy=noise(floor((r.xz+r.y*.32+pane*vec2(.076,.031))*82.)*.093);
  float skyPart=smoothstep(-.105,.135,skyY-(canopy-.49)*.53);
  vec3 glazing=mix(vec3(.095,.13,.142),vec3(.39,.53,.638),skyPart);
  glazing+=vec3(.04,.04,.021)*(canopy-.38);
  glazing*=.58+variant*.69;
  vec2 fabric=pane+clamp(r.xy,-.98,.98)*.054;
  float curtainWidth=.11+.226*variant;
  float curtain=step(.49-curtainWidth,abs(fabric.x+.087*(seed-.5)))*step(.48,seed);
  float blind=step(.735,variant)*step(.32-.57*lamp,fabric.y);
  float lines=.83+.17*step(.28,fract(pane.y*19.));
  float folds=.79+.146*step(.48,fract(pane.x*13.))+.065*sin(pane.x*57.);
  vec3 cloth=mix(vec3(.81,.758,.633),vec3(.687,.716,.703),step(.51,lamp));
  glazing=mix(glazing,cloth*folds,.78*curtain);
  glazing=mix(glazing,cloth*lines,.84*blind);
  // A few rooms change occupancy independently, slowly enough that
  // a row of flats never switches on as a single luminous sheet.
  float clock=time*.047+seed*79.;
  float eventSeed=hash(key+floor(clock));
  float change=mix(hash(key+floor(clock)-1.),eventSeed,smoothstep(.0,.045,fract(clock)));
  float glow=smoothstep(.625,.686,lamp+(change-.5)*.24)*night;
  vec3 bulbs=mix(vec3(1.,.648,.282),vec3(1.,.911,.708),variant);
  if(seed<.16) bulbs=vec3(.711,.861,1.);
  float cover=(1.-blind*.47)*(1.-curtain*.36);
  glazing=mix(glazing,bulbs*cover*(.95+.19*seed),glow);
  glazing*=.84+.16*step(-.364,pane.y);
  emissive=glow*(.71+.29*cover);
  return glazing;
}
void main(){
  if(roomSize.x>0. && wp.y>roomSize.z && wp.y<roomSize.w){
    vec2 delta=vec2(wp.x,-wp.z)-(room.xy-vec2(localOrigin.x,-localOrigin.z));
    if(abs(dot(delta,room.zw))<roomSize.x && abs(dot(delta,vec2(room.w,-room.z)))<roomSize.y) discard;
  }
  vec3 eyeVec=localEye-wp;
  float dist=length(eyeVec);
  vec3 V=eyeVec/max(.001,dist);
  vec3 N=normalize(wn);
  vec3 refl=reflect(-V,N);
  int k=int(kind+.5);
  if(k==38&&inPassage>.5)discard;
  vec3 col=tint.rgb;
  float ao=tint.a;
  float gloss=.025,emission=0.,skyReflect=0.,mirror=0.;
  float small=1.-smoothstep(42.,138.,dist);
  float close=1.-smoothstep(14.,55.,dist);
  vec2 plane=vec2(dot(wp.xz,vec2(-N.z,N.x)),wp.y);
  vec2 grid=abs(N.y)>.54?wp.xz:plane;
  if(k==14||k==28||k==31)grid=materialGrid;
  float voxel=hash(floor(grid*8.6));
  float grain=hash(floor(grid*23.));
  float sunD=max(0.,dot(N,sun));
  float wet=rain;
  if(k==1||k==23||k==37) {
    if(k==1){
      if(dist<85.){
        for(int i=0;i<6;i++){
          if(i>=stairCount)break;
          vec4 f=stairOpenings[i];
          vec2 off=vec2(wp.x,-wp.z)-(f.xy-vec2(localOrigin.x,-localOrigin.z));
          if(abs(dot(off,f.zw))<1.46&&abs(dot(off,vec2(f.w,-f.z)))<2.66)discard;
        }
      }
      col=texture2D(groundMap,tex).rgb;
      if(focusArea.z>0.) {
        vec2 uv=(wp.xz-(vec2(focusArea.x,-focusArea.y)-localOrigin.xz))*focusArea.z;
        float border=max(abs(uv.x),abs(uv.y));
        if(border<.497){
          vec3 high=texture2D(focusMap,uv+.5).rgb;
          col=mix(high,col,smoothstep(.35,.494,border));
        }
      }
    }
    float green=col.g-max(col.r*.91,col.b);
    bool water=k==37||(col.b>col.g+.027&&col.g>col.r+.05);
    bool grass=green>.041&&col.g>col.b+.079;
    float patchNoise=noise(wp.xz*.126);
    float stains=noise(wp.xz*.61);
    float fine=(voxel-.5)*.084+(grain-.5)*.09;
    if(water){
      float ripples=noise(vec2(wp.x*.82+time*.53,wp.z*4.6-time*.62));
      float wave=noise(wp.xz*vec2(2.5,.51)+vec2(-time*.78,time*.32));
      ripples=mix(ripples,wave,.38);
      if(rain>.1){
        vec2 p=wp.xz*2.7;
        float age=fract(hash(floor(p))+time*1.6);
        float ring=length(fract(p)-.5)-age*.46;
        ripples+=.27*(1.-age)*cos(58.*ring)*(1.-smoothstep(.02,.13,abs(ring)));
      }
      N=normalize(vec3(.17*(ripples-.5),1.,(stains-.5)*.125));
      refl=reflect(-V,N);
      float fresnel=pow(1.-max(0.,dot(N,V)),3.);
      col=mix(vec3(.152,.324,.331),vec3(.235,.407,.395),stains);
      col*=.89+ripples*.17;
      skyReflect=.15+fresnel*.67;
      gloss=.57+wave*.22;
      mirror=(.49+fresnel*.49)*(1.-smoothstep(100.,300.,dist));
    }else if(grass) {
      // Feathered light/dark tufts and a coarser quantised field of vegetation.
      float leafy=hash(floor(wp.xz*4.7));
      col*=.71+.30*patchNoise+.15*stains+small*((leafy-.5)*.17+fine*1.53);
      col+=vec3(.047,.024,-.016)*smoothstep(.5,.76,patchNoise);
      col*=1.-rain*.14;
      gloss=.017;
    }else{
      float asphalt=1.-smoothstep(.03,.094,abs(col.r-col.b));
      col*=.88+.09*stains+.11*patchNoise+small*fine;
      float dust=noise(floor(wp.xz*7.)*.013);
      col+=close*asphalt*((grain-.5)*.053+(dust-.5)*.04);
      // Seams between pavers are in world metres and cross tile boundaries.
      if(col.r>.55 && col.r-col.b>.025 && col.r-col.b<.146) {
        vec2 join=abs(fract(wp.xz*vec2(1.7,2.4))-.5);
        col*=1.-.117*close*step(.479,max(join.x,join.y));
      }
      float puddle=smoothstep(.41,.70,stains*.34+patchNoise*.54+voxel*.12)*wet*asphalt;
      skyReflect=(.013+wet*.11+puddle*.35)*pow(1.-max(0.,N.y*V.y),2.);
      gloss=.044+wet*.28+puddle*.61;
      mirror=(wet*.145+puddle*.38)*asphalt*(1.-smoothstep(28.,93.,dist));
      col*=1.-wet*.29;
    }
  }else if(k>=2&&k<=11||k==16||k==25||k==33) {
    float wallID=hash(floor(N.xz*127.+tint.rg*vec2(511.,257.)));
    float macro=noise(plane*.22);
    col*=.915+macro*.115+(voxel-.5)*.079*small;
    if(k==2||k==10) {
      float row=floor(plane.y/.117);
      vec2 brick=vec2(plane.x/.309+mod(row,2.)*.5,plane.y/.117);
      vec2 gap=fract(brick);
      float mortar=smoothstep(.06,.099,gap.y)*smoothstep(.016,.039,gap.x);
      float hue=hash(floor(brick));
      col*=1.+small*(hue-.5)*.129;
      col=mix(col,mix(col*.68,vec3(.71,.64,.53),.38),close*(1.-mortar)*.77);
    }
    if(k==3||k==11||k==6) {
      vec2 blocks=vec2(tex.x,tex.y);
      if(k==11)blocks*=vec2(1.,3.);
      if(k==6)blocks*=vec2(2.,2.);
      vec2 seam=abs(fract(blocks)-.5);
      col*=1.-small*smoothstep(.486,.498,max(seam.x,seam.y))*(k==6?.17:.285);
      col*=.957+hash(floor(blocks)+wallID)*.074;
      if(k==6)col*=1.-.064*step(.92,fract(tex.y));
    }
    if(k==5||k==25||k==8||k==33){
      float board=k==5?plane.y*5.7:plane.x*7.7;
      col*=1.+close*(.058*sin(board*6.283)-step(.91,fract(board))*.187);
    }
    if(k==7)gloss=.18;
    bool facade=k!=25 && tex.x>=0.;

    if(facade) {
      vec2 cell=floor(tex);
      vec2 local=fract(tex);
      float wide=(k==7?.9:k==10?.39:k==9||k==16?.64:k==8||k==33?.51:k==5?.45:.49)*windowScale;
      float high=k==7?.868:k==10?.591:k==16?.77:.533;
      vec2 center=vec2(.5,k==10?.545:.548);
      vec2 size=vec2(wide,high);
      vec2 p=(local-center)/size;
      float aa=clamp(max(fwidth(p.x),fwidth(p.y))*.5,.007,.13);
      float aperture=square(p,vec2(.502),aa);
      float shadow=square(p-vec2(.015,-.034),vec2(.562,.57),aa+.024);
      float drip=step(abs(p.x),.53)*smoothstep(-1.06,-.55,p.y)*step(p.y,-.48);
      float streak=.36+.64*hash(vec2(floor(plane.x*6.),cell.y));
      col*=1.-(shadow*.285+drip*streak*.123)*small;
      if(aperture>.001){
        float lit;
        vec3 windowColor=glass(p,cell,refl,wallID,lit);
        float mull=step(.37,hash(cell+vec2(13.,wallID)));
        float vertical=abs(p.x+mix(.0,.118,mull));
        if(k==7||k==9||k==16||wide>.55)vertical=abs(abs(p.x)-.16);
        float horizontal=abs(p.y-.205);
        if(k!=10 && k!=9 && k!=5 && (mull<.5||p.x>-.115))horizontal=1.;
        if(k==7||k==16) horizontal=1.;
        float frame=max(1.-square(p,vec2(.437,.444),aa),
          1.-smoothstep(.012,.025+aa*.62,min(vertical,horizontal)));
        float painted=step(.81,hash(cell+.967+wallID));
        vec3 frameCol=mix(vec3(.824,.81,.76),vec3(.51,.428,.351),painted);
        if(k==7||k==16)frameCol=vec3(.28,.32,.326);
        float inner=smoothstep(-.43,-.305,p.x)*smoothstep(-.42,-.237,-p.y);
        vec3 win=mix(windowColor*(.59+inner*.41),frameCol,frame*(.78+.22*small));
        win*=1.-.44*(1.-square(p,vec2(.487,.484),aa+.004))*small;
        win*=1.-.21*step(.455,p.y);
        col=mix(col,win,aperture);
        gloss=mix(gloss,.23,aperture);
        skyReflect=(1.-frame)*aperture*(k==7?.198:.047)*(1.-lit);
        emission=lit*(1.-frame)*aperture;
      }
    }
  }else if(k==12||k==13||k==14||k==17||k==28||k==31){
    col*=.923+.119*noise(grid*.67)+small*((voxel-.5)*.105+(grain-.5)*.048);
    if(k==12){
      float u=dot(wp.xz,vec2(-N.z,N.x))*1.85+wp.y*.014;
      col*=1.-small*step(.946,fract(u))*.21;
      gloss=.152+wet*.26;
    }
    if(k==14)gloss=.169+wet*.25;
    if(k==31){gloss=.333+wet*.24;skyReflect=.022+.076*pow(1.-abs(dot(N,V)),3.);}
    if(k==17) col*=1.-small*step(.93,fract(grid.y*6.))*.17;
    if(k==13)col*=1.-small*step(.981,fract(grid.y*.86))*.114;
  }else if(k==120){
    // Continuous curtain glazing. Anti-alias mullions and slab bands at
    // distance instead of drawing thousands of individual window meshes.
    vec2 p=abs(fract(tex)-.5);
    vec2 aa=min(vec2(.48),.55*fwidth(tex)+.002);
    vec2 joint=smoothstep(vec2(.478,.484)-aa,vec2(.478,.484)+aa,p);
    float frame=max(joint.x,joint.y);
    float band=.325+.104*hash(floor(tint.rb*53.));
    float spandrel=smoothstep(band-aa.y,band+aa.y,p.y);
    float suite=hash(floor(tex*vec2(.22,1.))+floor(tint.rb*31.));
    float shimmer=hash(floor(tex)+floor(tint.rg*57.));
    float glow=step(.73,suite)*step(.19,shimmer)*night*(1.-spandrel)*(1.-frame);
    vec3 pane=col*(.84+.28*suite+.14*shimmer);
    pane=mix(pane,vec3(.98,.85,.61),glow*.92);
    col=mix(pane*(1.-spandrel*.29),col*.51,frame*.87);
    skyReflect=(.27+.27*pow(1.-abs(dot(N,V)),2.))*(1.-frame*.87)*(1.-.65*spandrel)*(1.-glow);
    gloss=.27;emission=glow*.81;
  }else if(k==39){
    vec2 p=fract(tex);
    vec2 back=p+clamp(vec2(dot(V.xz,vec2(-N.z,N.x)),V.y),-.85,.85)*.31;
    float shelf=step(.16,back.y)*step(back.y,.66);
    vec2 stock=back*vec2(11.,6.);
    float item=hash(floor(stock)+floor(tex)*11.);
    float label=step(.12,fract(stock.x))*step(.15,fract(stock.y))*shelf;
    vec3 goods=mix(vec3(.39,.25,.15),vec3(.87,.75,.49),item)*(.55+.45*label);
    float lamp=step(.86,back.y)*step(back.y,.913)*step(.15,fract(back.x*1.7));
    col=mix(col,goods,.46*shelf)+vec3(.55,.45,.28)*lamp;
    emission=.12+night*(.23+.28*shelf)+.49*lamp;
    skyReflect=.13+.33*pow(1.-abs(dot(N,V)),3.);
    gloss=.27;
  }else if(k==15||k==30){
    vec2 p=fract(tex)-.5;
    float lit=0.;
    vec3 pane=glass(p,floor(tex),refl,hash(floor(N.xz*127.+tint.bg*255.)),lit);
    float frame=1.-square(p,vec2(.457,.462),.011);
    col=mix(col,pane,k==30?.81:.38)*(1.-.37*frame);
    if(k==30){
      col=mix(col,vec3(.746,.724,.678),frame*.77);
      emission=lit*(1.-frame);
    }
    gloss=.33; skyReflect=k==30?.064:.14;
  }else if(k==18||k==24) {
    vec2 clump=floor(grid*5.36);
    float n=hash(clump);
    col*=.81+.289*n+small*(grain-.5)*.147;
    col+=vec3(.04,.04,.008)*step(.75,n);
    sunD=sunD*.78+.146;
    if(k==18)ao*=.96+.04*n;
    gloss=.007;
  }else if(k==32) {
    col*=.92+grain*.19;sunD=.72;gloss=.009;
  }else if(k==19||k==20){
    float patchNoise=hash(floor(vec2(plane.x*4.,wp.y*9.)));
    col*=.82+patchNoise*.27+small*(grain-.5)*.092;
    if(k==20)col*=1.-step(.79,patchNoise)*.63;
  }else if(k>=34&&k<=36){
    float phase=mod(time+tex.x,36.);
    bool activeLamp=k==34?phase>=17.:k==35?(phase>=14.&&phase<17.):phase<14.;
    if(activeLamp)emission=1.;else col=vec3(.132,.156,.155);
  }else if(k==21){
    col=texture2D(labelMap,tex).rgb;
    emission=.29+night*.62;
  }else if(k==22||k==26||k==29){
    emission=k==22?.25+night*.74:k==26?.28+night*.92:1.;
  }
  float vis=visibility(N,sunD,dist);
  vec3 base=col*col;
  float skyMix=.78+.22*N.y;
  vec3 fill=ambient*skyMix;
  fill+=max(-N.y,0.)*vec3(.11,.075,.05)*(1.-night);
  vec3 lit=base*(fill+sunColor*(sunD*vis))*ao*ao;
  if(k==18)lit+=base*max(0.,dot(-V,sun))*.21*sunColor*vis;
  float spec=pow(max(0.,dot(refl,sun)),mix(21.,84.,gloss));
  lit+=sunColor*spec*gloss*vis*sunD*.94;
  if(skyReflect>0.) {
    vec3 sky=air(refl);
    if(k==120){
      float above=smoothstep(-.17,.16,refl.y);
      sky*=mix(vec3(.39,.46,.54),vec3(1.),above)*(.36+1.1*tint.rgb);
    }
    lit=mix(lit,sky*sky,skyReflect*(.72+.28*vis));
  }
  if(night>.025&&k==1){
    float pool=texture2D(lightField,tex).r*night;
    lit+=base*vec3(1.43,.929,.43)*pool;
    lit+=vec3(.132,.076,.031)*pool*rain*(.25+.75*voxel);
  }
  if(night>.025&&dist<90.){
    for(int j=0;j<8;j++){
      vec3 delta=(lamps[j].xyz-localOrigin)-wp;
      float falloff=sq(sat(1.-length(delta)*.077))*lamps[j].w;
      lit+=base*vec3(4.5,2.61,1.14)*falloff*night*max(.1,dot(normalize(delta),N))*(k==1?.24:1.);
    }
  }
  if(night>.025&&dist<80.&&(k==1||k==23||k==28)){
    for(int j=0;j<5;j++){
      vec4 lamp=headlights[j];
      vec3 d=wp-(lamp.xyz-localOrigin);
      d.xz/=beamScale[j];
      vec2 axis=vec2(cos(lamp.w),-sin(lamp.w));
      float u=dot(d.xz,axis),v=abs(dot(d.xz,vec2(-axis.y,axis.x)));
      if(u<=0.||u>=22.)continue;
      float beam=smoothstep(.0,1.8,u)*(1.-smoothstep(8.,22.,u));
      beam*=1.-smoothstep(.72+.13*u,1.5+.24*u,v);
      beam*=1.-smoothstep(.7,2.1,abs(d.y+.63));
      lit+=base*vec3(2.42,2.17,1.65)*night*beam*beamScale[j];
    }
  }
  if(torch>.0 && dist<50.){
    vec3 dir=wp-(torchPos-localOrigin);
    float cone=smoothstep(.84,.986,dot(normalize(dir),torchDir));
    lit+=base*vec3(1.,.89,.71)*cone*torch*(12./(1.+dot(dir,dir)*.036))*max(.08,dot(V,N));
  }
  lit=mix(lit,base*(1.+emission*.47),clamp(emission,0.,1.));
  vec3 rgb=sqrt(max(vec3(.00001),lit));
  float haze=1.-exp(-dist*fogDensity*(.5+smoothstep(18.,490.,dist)*mix(.44,.77,rain)));
  float horizonFade=smoothstep(418.+quality*112.,618.+quality*192.,dist);
  haze=mix(haze,1.,horizonFade);
  if(belowGround>.5 || indoor>.5){
    vec3 artificial=col*(.66+.23*max(0.,N.y))+vec3(.035,.045,.06);
    rgb=mix(mix(artificial,col*1.35,sat(emission)),vec3(.045,.054,.067),smoothstep(16.,110.,dist));
  }else rgb=mix(rgb,air(-V),sat(haze));
  gl_FragColor=vec4(rgb,1.-mirror);
}
`;
