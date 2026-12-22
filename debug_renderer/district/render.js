import * as THREE from '../vendor/three.js';
import {worldVertex,worldFragment,skyVertex,skyFragment} from './shaders.js';
import {forestFactory} from './forest.js';
import {random,clamp,bankDepth,triangles,terrainSampler,K} from './geometry.js';

export function geometry(data) {
  const geo=new THREE.BufferGeometry();
  const floats=new THREE.InterleavedBuffer(new Float32Array(data.vertices),5);
  geo.setAttribute('position',new THREE.InterleavedBufferAttribute(floats,3,0,false));
  geo.setAttribute('uv',new THREE.InterleavedBufferAttribute(floats,2,3,false));
  geo.setAttribute('nKind',new THREE.BufferAttribute(new Int8Array(data.normals),4,true));
  geo.setAttribute('tintAO',new THREE.BufferAttribute(new Uint8Array(data.tints),4,true));
  geo.setIndex(new THREE.BufferAttribute(data.indices,1));
  geo.computeBoundingSphere();
  return geo;
}

export function texture(bitmap) {
  const map=new THREE.Texture(bitmap);
  map.flipY=false;
  map.anisotropy=4; map.needsUpdate=true;
  return map;
}

// Small R8 irradiance field for all static lights. Nearby lamps still light
// actual geometry. Distant lamps no longer disappear when the nearest eight change.
export function lightField(tile) {
  const size=320,field=new Uint8Array(size*size),bounds=tile.bounds_m;
  const scale=size/(bounds.max_x-bounds.min_x);
  function radial(x,y,range,energy) {
    const u=(x-bounds.min_x)*scale-.5,v=(bounds.max_y-y)*scale-.5,r=range*scale;
    for(let i=Math.max(0,Math.floor(v-r));i<=Math.min(size-1,v+r);i++)
      for(let j=Math.max(0,Math.floor(u-r));j<=Math.min(size-1,u+r);j++){
        const w=Math.max(0,1-((u-j)**2+(v-i)**2)/(r*r)),k=i*size+j;
        field[k]=Math.min(255,field[k]+Math.round(energy*w*w*w));
      }
  }
  for(const a of tile.environment.streetlamps.concat(tile.environment.border_lamps||[])){
    const len=a.tall?2.76:1.39,yaw=a.yaw_rad||0;
    radial(a.x_m+Math.cos(yaw)*len,a.y_m+Math.sin(yaw)*len,a.tall?14.1:10.4,a.tall?192:229);
  }
  for(const b of tile.buildings)for(const e of b.entrances||[]){
    const [dx,dy]=e.normal_m||[0,0];
    radial(e.x_m+dx*1.65,e.y_m+dy*1.65,4.92,178);
  }
  for(const s of tile.environment.storefronts)radial(s.x_m,s.y_m,6.1,199);
  const texture=new THREE.DataTexture(field,size,size,THREE.RedFormat,THREE.UnsignedByteType);
  texture.magFilter=texture.minFilter=THREE.LinearFilter;
  texture.needsUpdate=true;
  return texture;
}

export function terrain(tile) {
  const h=tile.terrain.heights_m, b=tile.bounds_m;
  const rows=h.length,cols=h[0].length;
  const g=new THREE.PlaneGeometry(b.width_m,b.height_m,cols-1,rows-1);
  g.rotateX(-Math.PI*.5);g.translate((b.min_x+b.max_x)*.5,0,-(b.min_y+b.max_y)*.5);
  const normals=[],tints=[];
  for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
    g.attributes.position.setY(y*cols+x,h[y][x]);
    g.attributes.uv.setXY(y*cols+x,x/(cols-1),y/(rows-1));
  }
  g.computeVertexNormals();
  for(const [side,slopes] of (tile.terrain.edge_slopes||[]).entries()){
    slopes.forEach(([dx,dz],i)=>{
      const idx=side<2?i*cols+side*(cols-1):(side-2)*(rows-1)*cols+i;
      const s=1/Math.hypot(1,dx,dz);
      g.attributes.normal.setXYZ(idx,-dx*s,s,-dz*s);
    });
  }
  for(let i=0;i<rows*cols;i++){
    const n=g.attributes.normal;
    normals.push(n.getX(i),n.getY(i),n.getZ(i),1/127);
    tints.push(1,1,1,1);
  }
  const shore=tile.terrain.shore;
  if(shore){
    // Retain original land indices and smooth normals. Duplicate only
    // submerged vertices and the two lips of each cut through the bank.
    const positions=Array.from(g.attributes.position.array),uv=Array.from(g.attributes.uv.array);
    const sample=terrainSampler(tile.terrain,b),indices=[],submerged=new Map();
    const flags=new Uint8Array(g.index.count/3);
    for(const i of shore.wet)flags[i]=1;
    for(const i of shore.cut)flags[i]=2;
    const add=(x,y,wet)=>{
      const idx=positions.length/3, u=(x-b.min_x)/b.width_m,v=(b.max_y-y)/b.height_m;
      positions.push(x,sample(x,y)-(wet?bankDepth(shore,x,y):0),-y);
      uv.push(u,v);
      const nearest=Math.round(v*(rows-1))*cols+Math.round(u*(cols-1));
      normals.push(...normals.slice(nearest*4,nearest*4+3),(wet?K.water:K.ground)/127);
      tints.push(1,1,1,1);
      return idx;
    };
    for(let i=0;i<flags.length;i++){
      if(flags[i]===2)continue;
      for(let j=0;j<3;j++){
        const k=g.index.array[i*3+j];
        if(!flags[i])indices.push(k);
        else{
          if(!submerged.has(k))submerged.set(k,add(positions[3*k],-positions[3*k+2],true));
          indices.push(submerged.get(k));
        }
      }
    }
    for(const [wet,[outer,...holes]] of shore.pieces){
      for(const tri of triangles(outer,holes))for(const [x,y] of tri)indices.push(add(x,y,wet));
    }
    g.setIndex(indices);
    g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    g.deleteAttribute('normal');
  }
  g.setAttribute('nKind',new THREE.Float32BufferAttribute(normals,4));
  g.setAttribute('tintAO',new THREE.Float32BufferAttribute(tints,4));
  return g;
}

const weather = {
  day:{dir:[-.59,.72,.36], sky:[.179,.413,.63], horizon:[.849,.874,.88],
    sun:[1.11,.932,.725], fill:[.409,.506,.635],fog:.00164,rain:0,night:0},
  golden:{dir:[-.81,.191,.45],sky:[.144,.277,.494],horizon:[.903,.648,.541],
    sun:[1.46,.821,.451],fill:[.291,.351,.538],fog:.00157,rain:0,night:.245},
  rain:{dir:[.3,.81,.54],sky:[.286,.344,.397],horizon:[.68,.735,.762],
    sun:[.22,.224,.239],fill:[.444,.508,.575],fog:.00348,rain:1,night:.39},
  evening:{dir:[.41,.58,-.69],sky:[.015,.043,.115],horizon:[.25,.285,.427],
    sun:[.067,.105,.202],fill:[.088,.114,.206],fog:.00241,rain:0,night:1},
};
const postFragment=`
uniform sampler2D image,depthTex;
uniform vec2 pixel,lens;
uniform vec3 up;
uniform float reflections;
uniform float time,rain,body,ao,nearClip,farClip,night,grade;
varying vec2 v;
float noise(vec2 p) {return fract(52.982*fract(dot(p,vec2(.06711056,.00583715))));}
float distanceAt(vec2 uv) {
  float d=texture2D(depthTex,uv).r;
  return nearClip*farClip/(farClip-d*(farClip-nearClip));
}
// Only surfaces which explicitly wrote a reflectivity in alpha cast rays.
// Depth rejection prevents mirrored foreground objects bleeding into puddles.
vec3 reflected(vec3 color,vec2 uv,float z,float strength){
  vec3 eyeRay=vec3((uv*2.-1.)/lens,-1.);
  vec3 direction=reflect(normalize(eyeRay),up);
  if(dot(direction,up)<.02)return color;
  vec3 pos=eyeRay*z;
  float previous=0.;
  float grain=noise(floor(gl_FragCoord.xy*.5));
  for(int i=1;i<=13;i++){
    float stepLen=.095*float(i*i)+.055*float(i);
    float t=stepLen*clamp(z*.12,1.,4.);
    vec3 loc=pos+direction*t;
    if(loc.z>-.2)break;
    vec2 sampleUV=.5-.5*lens*loc.xy/loc.z;
    if(min(min(sampleUV.x,sampleUV.y),min(1.-sampleUV.x,1.-sampleUV.y))<.003)break;
    float sceneZ=distanceAt(sampleUV);
    float delta=-loc.z-sceneZ;
    if(delta>0.){
      if(delta>1.3+(t-previous)*1.5||t<.22)break;
      float lo=previous,hi=t;
      for(int j=0;j<3;j++){
        float mid=(lo+hi)*.5;
        vec3 p=pos+direction*mid;
        vec2 st=.5-.5*lens*p.xy/p.z;
        if(-p.z>distanceAt(st))hi=mid;else lo=mid;
      }
      vec3 p=pos+direction*hi;
      vec2 st=.5-.5*lens*p.xy/p.z;
      vec2 border=min(st,1.-st);
      float fade=smoothstep(.008,.11,min(border.x,border.y))*(1.-smoothstep(.3,1.7,-p.z-distanceAt(st)));
      float ripple=sin(st.x*232.+time*1.6)*sin(uv.y*920.+time*2.7);
      st.y+=(ripple*.0028+(grain-.5)*.004)*strength;
      vec3 col=texture2D(image,st).rgb;
      col=(2.*col+texture2D(image,st+pixel*vec2(1.,2.)).rgb+texture2D(image,st-pixel*vec2(1.,2.)).rgb)*.25;
      return mix(color,col*vec3(.84,.9,.95),fade*strength*.72);
    }
    previous=t;
  }
  return color;
}
float drops(vec2 uv,vec2 grid,float speed,float seed){
  vec2 st=uv*grid;
  st.x+=st.y*.43;
  st.y+=time*speed+seed+noise(vec2(floor(st.x),seed))*12.;
  float id=noise(floor(st)+seed);
  vec2 d=abs(fract(st)-.5);
  return smoothstep(.967,1.,id)*(1.-smoothstep(.03,.38,d.x))*(1.-smoothstep(.07,.49,d.y));
}
void main(){
  vec2 q=v-.5;
  float r2=dot(q,q);
  vec2 uv=v;
  if(body>.5){
    float k=.19;
    uv=.5+q*(1.+k*r2)/(1.+k*.5);
  }
  vec4 scenePixel=texture2D(image,uv);
  vec3 source=scenePixel.rgb;
  vec3 c=source;
  if(body>.5){
    vec2 ca=q*r2*.0075;
    c.r=texture2D(image,clamp(uv+ca,vec2(.001),vec2(.999))).r;
    c.b=texture2D(image,clamp(uv-ca,vec2(.001),vec2(.999))).b;
  }
  float z=distanceAt(uv);
  vec3 bloom=vec3(0.);
  if(grade>.0){
    float acc=0.;
    float ang=noise(floor(gl_FragCoord.xy))*.45;
    vec2 d=vec2(cos(ang),sin(ang));
    // Opposite taps cancel planar slopes. Keep contact shadows shallow to avoid halos.
    float radius=clamp(.19/(max(z,.01)*pixel.y),2.,11.);
    for(int i=0;i<5;i++){
      vec2 s=d*pixel;
      if(ao>.1 && z<155.){
        float za=distanceAt(uv+s*radius),zb=distanceAt(uv-s*radius);
        float a=(z-za), b=(z-zb);
        float scale=.012*z+.089;
        float fall=1.-smoothstep(.0,scale*8.,max(abs(a),abs(b)));
        acc+=max(0.,atan((a+b)*.88/scale))*.63662*fall;
      }
      vec3 k=texture2D(image,uv+s*(3.+float(i)*1.8)).rgb;
      bloom+=max(k-vec3(.74,.725,.68),vec3(0.));
      d=mat2(-.809,.588,-.588,-.809)*d;
    }
    c*=1.-acc*ao*.104;
    c+=bloom*(.059+night*.22)*(1.-.33*body);
    // Edge-local two-tap antialiasing that keeps small facade and sign details sharp.
    vec3 n=texture2D(image,uv+vec2(0.,pixel.y)).rgb;
    vec3 e=texture2D(image,uv+vec2(pixel.x,0.)).rgb;
    vec3 w=texture2D(image,uv-vec2(pixel.x,0.)).rgb;
    vec3 s=texture2D(image,uv-vec2(0.,pixel.y)).rgb;
    float contrast=length(max(max(n,s),max(w,e))-min(min(n,s),min(w,e)));
    vec3 detail=source-(n+s+w+e)*.25;
    c=mix(c,(n+s+w+e+c*3.)/7.,smoothstep(.21,.89,contrast)*mix(.58,.36,body));
    c+=body*clamp(detail*.24,vec3(-.022),vec3(.022))*(1.-smoothstep(.32,.85,contrast));
    c=(c-.41)*1.069+.417;
    c=mix(vec3(dot(c,vec3(.29,.585,.125))),c,.953);
    c+=vec3(.019,.011,-.008)*(1.-night);
    c*=1.-r2*.22*(1.-body);
  }
  if(reflections>.5&&scenePixel.a<.963&&z<160.)c=reflected(c,uv,z,1.-scenePixel.a);
  if(rain>.005){
    vec2 coord=uv*vec2(pixel.y/pixel.x,1.);
    float streak=drops(coord,vec2(282.,35.),18.,7.)*.115 + drops(coord,vec2(551.,77.),32.,2.)*.13;
    c+=vec3(.81,.89,1.)*streak*rain*smoothstep(.7,5.,z);
  }
  if(body>.5){
    c=(c-.46)*1.08+.46;
    float lum=dot(c,vec3(.299,.587,.114));
    c=mix(vec3(lum),c,.88);
    c+=vec3(-.012,.002,.014)*(1.-lum);
    c*=1.-r2*.56;
    float g=noise(gl_FragCoord.xy+fract(time*17.3)*127.1)-.5;
    c+=g*(.016+night*.022);
  }
  c+=(noise(gl_FragCoord.xy)-.5)*.006;
  gl_FragColor=vec4(clamp(c,.0,1.),1.);
}`;

export function createRenderer(canvas, settings) {
  const renderer=new THREE.WebGLRenderer({canvas,antialias:false,powerPreference:'high-performance',alpha:false});
  renderer.info.autoReset=false;
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(69,1,.115,1520);
  camera.rotation.order='YXZ';
  const shadowCam=new THREE.OrthographicCamera(-121,121,121,-121,.9,520);
  shadowCam.layers.set(2);
  const depthPass=new THREE.MeshDepthMaterial({side:THREE.DoubleSide});
  depthPass.colorWrite=false;
  const rt=(w,h)=>new THREE.WebGLRenderTarget(w,h,{depthTexture:new THREE.DepthTexture(w,h,THREE.UnsignedIntType)});
  const depth=rt(2048,2048),target=rt(1,1);
  const uniforms={
    time:{value:0}, sun:{value:new THREE.Vector3()}, zenith:{value:new THREE.Vector3()},
    sunColor:{value:new THREE.Vector3()}, horizon:{value:new THREE.Vector3()}, ambient:{value:new THREE.Vector3()},
    fogDensity:{value:.002},night:{value:0},rain:{value:0},quality:{value:settings.quality},
    inPassage:{value:0},sheltered:{value:0},
    stairOpenings:{value:Array.from({length:6},()=>new THREE.Vector4())},stairCount:{value:0},
    room:{value:new THREE.Vector4()},roomSize:{value:new THREE.Vector4(0,0,0,0)},
    indoor:{value:0},belowGround:{value:0},
    localOrigin:{value:new THREE.Vector3()},localEye:{value:new THREE.Vector3()},
    shadowReach:{value:164},eye:{value:camera.position},lightVP:{value:new THREE.Matrix4()},shadowMapLocal:{value:depth.depthTexture},
    shadowTexel:{value:1/2048},shadows:{value:1},torch:{value:0},
    torchPos:{value:new THREE.Vector3()},torchDir:{value:new THREE.Vector3()},
    beamScale:{value:new Float32Array(5).fill(1)},
    headlights:{value:Array.from({length:5},()=>new THREE.Vector4(0,-1e5,0,0))},
    lamps:{value:Array.from({length:8},()=>new THREE.Vector4(0,0,0,0))},
  };
  const makeMaterial=(groundMap=null,labelMap=null)=>new THREE.ShaderMaterial({
    vertexShader:worldVertex,fragmentShader:worldFragment,side:THREE.DoubleSide,
    uniforms:{...uniforms,groundMap:{value:groundMap},labelMap:{value:labelMap},lightField:{value:null},
        focusMap:{value:null},focusArea:{value:new THREE.Vector3()}}
  });
  const mat=makeMaterial();
  const sky=new THREE.Mesh(new THREE.SphereGeometry(1300,32,20),new THREE.ShaderMaterial({
    uniforms,vertexShader:skyVertex,fragmentShader:skyFragment,depthWrite:false,side:THREE.BackSide,
  }));
  sky.frustumCulled=false;sky.renderOrder=10;scene.add(sky);
  const ambient=new THREE.HemisphereLight(0xfff8ea,0x897e68,2.4);
  const key=new THREE.DirectionalLight(0xffefd7,2.2);
  scene.add(ambient,key);
  const postScene=new THREE.Scene(),postCamera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  const post=new THREE.ShaderMaterial({
    uniforms:{image:{value:target.texture},depthTex:{value:target.depthTexture},pixel:{value:new THREE.Vector2(1,1)},
      time:uniforms.time,night:uniforms.night,rain:{value:0},
      reflections:{value:0},up:{value:new THREE.Vector3()},lens:{value:new THREE.Vector2()},body:{value:0},ao:{value:1},grade:{value:1},
      nearClip:{value:camera.near},farClip:{value:camera.far}},
    vertexShader:'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}',fragmentShader:postFragment,
    depthTest:false,depthWrite:false,
  });
  postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),post));
  const forest=forestFactory(geometry,mat);
  const anchor=new THREE.Vector3(1e6,0,0);
  let dirty=true, lastShadow=-10, w=0,h=0, ratio=1, resolution=1, frameNo=0;
  let mode='day';
  const cloneWeather=a=>({dir:a.dir.slice(),sky:a.sky.slice(),horizon:a.horizon.slice(),
    sun:a.sun.slice(),fill:a.fill.slice(),fog:a.fog,rain:a.rain,night:a.night});
  const curWeather=cloneWeather(weather[settings.weather in weather?settings.weather:'day']);
  let targetWeather=weather[settings.weather in weather?settings.weather:'day'];
  function syncWeatherUniforms(){
    const a=curWeather;
    uniforms.sun.value.fromArray(a.dir).normalize();
    uniforms.zenith.value.fromArray(a.sky);
    uniforms.horizon.value.fromArray(a.horizon);
    uniforms.sunColor.value.fromArray(a.sun);
    uniforms.ambient.value.fromArray(a.fill);
    uniforms.night.value=a.night;uniforms.rain.value=a.rain;
    key.position.copy(uniforms.sun.value).multiplyScalar(15);
    key.color.setRGB(...a.sun);ambient.intensity=2.2-a.night*1.1;dirty=true;
    uniforms.fogDensity.value=a.fog;
  }
  let blendStart=0,previousWeather=null;
  function stepWeather(){
    if(!previousWeather)return;
    const t=targetWeather,p=previousWeather,c=curWeather;
    const phase=clamp((performance.now()-blendStart)/1450,0,1);
    const k=phase*phase*(3-2*phase);
    for(const name of ['dir','sky','horizon','sun','fill']){
      for(let i=0;i<3;i++)c[name][i]=p[name][i]+(t[name][i]-p[name][i])*k;
    }
    for(const name of ['fog','rain','night'])c[name]=p[name]+(t[name]-p[name])*k;
    syncWeatherUniforms();
    if(phase===1)previousWeather=null;
  }
  function applyWeather(name,instant=false) {
    stepWeather();
    mode=name in weather?name:'day';
    targetWeather=weather[mode];
    previousWeather=cloneWeather(curWeather);
    blendStart=performance.now();
    if(instant||settings.motion===false){
      previousWeather=null;
      Object.assign(curWeather,cloneWeather(targetWeather));
      syncWeatherUniforms();
    }
  }
  function blendWeather(fromName,toName,mix){
    const p=weather[fromName in weather?fromName:'day'];
    const t=weather[toName in weather?toName:'day'];
    const k=clamp(mix,0,1),s=k*k*(3-2*k);
    previousWeather=null;mode=k<.5?fromName:toName;
    for(const name of ['dir','sky','horizon','sun','fill']){
      for(let i=0;i<3;i++)curWeather[name][i]=p[name][i]+(t[name][i]-p[name][i])*s;
    }
    for(const name of ['fog','rain','night'])curWeather[name]=p[name]+(t[name]-p[name])*s;
    syncWeatherUniforms();
  }
  function resize(force=false){
    const W=Math.max(2,canvas.clientWidth),H=Math.max(2,canvas.clientHeight),q=settings.quality;
    const dpr=Math.min(devicePixelRatio,[1,1.35,1.66][q],Math.sqrt([1.1e6,2073600,3.8e6][q]/(W*H)))*resolution;
    const wide=settings.trailerShadows && q===2;
    const shadowSize=wide?4096:[1024,2048,3072][q];
    if(!force && W===w && H===h && dpr===ratio && depth.width===shadowSize)return;
    w=W;h=H;ratio=dpr;
    camera.aspect=w/h;camera.updateProjectionMatrix();
    renderer.setPixelRatio(1);
    const rw=Math.max(2,Math.round(w*dpr)),rh=Math.max(2,Math.round(h*dpr));
    if(canvas.width!==rw||canvas.height!==rh)renderer.setSize(rw,rh,false);
    target.setSize(rw,rh);
    post.uniforms.pixel.value.set(1/rw,1/rh);
    post.uniforms.depthTex.value=target.depthTexture;

    const radius=wide?211:121;
    Object.assign(shadowCam,{left:-radius,right:radius,top:radius,bottom:-radius});
    shadowCam.updateProjectionMatrix();
    uniforms.shadowReach.value=wide?284:164;

    if(depth.width!==shadowSize){
      depth.setSize(shadowSize,shadowSize);
      uniforms.shadowMapLocal.value=depth.depthTexture;
      uniforms.shadowTexel.value=1/shadowSize;
    }
    dirty=true;
  }
  const dark=new THREE.Color(0x11151b);
  function draw(time,body=false) {
    resize();
    // Keep procedural UVs fixed throughout a walk. Rebase only after long travel.
    const origin=uniforms.localOrigin.value;
    if(camera.position.distanceToSquared(origin)>8192**2){
      origin.set(Math.round(camera.position.x/4096)*4096,0,Math.round(camera.position.z/4096)*4096);
      dirty=true;
    }
    uniforms.localEye.value.subVectors(camera.position,origin);
    frameNo++;
    renderer.info.reset();
    stepWeather();
    const underground=uniforms.belowGround.value>.5;
    sky.visible=!underground;
    scene.background=underground?dark:null;
    sky.position.copy(camera.position);uniforms.time.value=time;
    const quality=settings.quality;
    uniforms.fogDensity.value=curWeather.fog*(quality===0?1.32:1)*(settings.trailerFogScale||1);
    uniforms.quality.value=quality;
    uniforms.shadows.value=settings.shadows?1:0;
    post.uniforms.nearClip.value=camera.near;
    post.uniforms.farClip.value=camera.far;
    post.uniforms.body.value=body?1:0;
    post.uniforms.grade.value=settings.grade?1:0;
    post.uniforms.ao.value=settings.ao?1:0;
    if(settings.shadows && !underground && (dirty||camera.position.distanceToSquared(anchor)>144) && time-lastShadow>.12){
      anchor.copy(camera.position);
      shadowCam.position.copy(anchor).addScaledVector(uniforms.sun.value,261);
      shadowCam.lookAt(anchor);
      shadowCam.updateMatrixWorld();
      uniforms.lightVP.value.multiplyMatrices(shadowCam.projectionMatrix,shadowCam.matrixWorldInverse);
      uniforms.lightVP.value.multiply(new THREE.Matrix4().makeTranslation(origin.x,0,origin.z));
      scene.overrideMaterial=depthPass;
      renderer.setRenderTarget(depth);renderer.render(scene,shadowCam);
      scene.overrideMaterial=null;
      lastShadow=time;dirty=false;
    }
    post.uniforms.rain.value=underground||uniforms.sheltered.value>.5?0:uniforms.rain.value;
    post.uniforms.reflections.value=quality>0&&!underground?1:0;
    const usePost=settings.grade||body||post.uniforms.rain.value>.001;
    displayTarget.value=usePost?1:0;
    if(usePost){
      renderer.setRenderTarget(target);renderer.render(scene,camera);
      post.uniforms.up.value.setFromMatrixColumn(camera.matrixWorldInverse,1);
      post.uniforms.lens.value.set(camera.projectionMatrix.elements[0],camera.projectionMatrix.elements[5]);
      renderer.setRenderTarget(null);renderer.render(postScene,postCamera);
    }else {
      renderer.setRenderTarget(null);renderer.render(scene,camera);
    }
  }
  applyWeather(settings.weather,true);resize(true);
  function scale(value) {
    const next=clamp(value,.62,1);
    if(Math.abs(resolution-next)<.02)return;
    // Change the drawing buffer just before the next render. Resizing here,
    // after presenting a frame, would make a blank frame visible.
    resolution=next;
  }
  // The GT uses standard Three materials. The district shader writes display
  // colours, while MeshStandardMaterial usually outputs linear RGB to an RTT.
  // Match them and use a soft procedural sky as the metallic paint reflection.
  const displayTarget={value:1};
  function prepareCar(root) {
    const shadow=new THREE.Mesh(new THREE.PlaneGeometry(2.17,4.52).rotateX(-Math.PI*.5),
      new THREE.MeshBasicMaterial({color:0x111618,transparent:true,opacity:.58,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1}));
    shadow.position.y=.052;root.add(shadow);
    root.traverse(obj=>{
      const m=obj.material;
      if(!m?.isMeshStandardMaterial)return;
      m.metalness=Math.min(.48,m.metalness);
      m.onBeforeCompile=shader=>{
        Object.assign(shader.uniforms,{dSky:uniforms.zenith,dHorizon:uniforms.horizon,dNight:uniforms.night,dDisplay:displayTarget});
        shader.fragmentShader='uniform vec3 dSky,dHorizon;uniform float dNight,dDisplay;\n'+shader.fragmentShader
          .replace('#include <opaque_fragment>',`
            vec3 refDir = inverseTransformDirection(reflect(-normalize(vViewPosition),normal),viewMatrix);
            vec3 reflected = mix(dHorizon,dSky,clamp(.24+refDir.y,.0,1.));
            float rim = pow(1.-abs(dot(normal,normalize(vViewPosition))),3.);
            float refl = (.05+.36*rim)*(.95-roughness)*smoothstep(-.4,.15,refDir.y);
            outgoingLight += reflected*reflected*refl+diffuse*.227*(1.-dNight*.73);
            #include <opaque_fragment>`)
          .replace('#include <colorspace_fragment>',`
            #include <colorspace_fragment>
            if(dDisplay>.5)gl_FragColor.rgb=sqrt(max(gl_FragColor.rgb,vec3(.0)));`);
      };
    });
  }
  return {renderer,scene,camera,mat,makeMaterial,uniforms,forest,prepareCar,applyWeather,blendWeather,draw,resize,scale,
    get resolution(){return resolution;},invalidate:()=>{dirty=true;}};
}
