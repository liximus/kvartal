import {Batch,K} from './geometry.js';

// Local +v is the right hand side facing the concourse. Both flights
// keep moving independently of the observer, with one shared balustrade.
export function escalator(g,e,animate=false){
  const z=e.a[2],l=e.len,dz=e.b[2]-z;
  const n=Math.ceil(Math.max(l/.39,Math.abs(dz)/.177)),run=l/n;
  const at=(u,v,h)=>e.at(u,v,z+u/l*dz+h);
  const rail=(v,h,w,d,c,k=K.metal)=>g.beam(at(0,v,h),at(l,v,h),w,d,c,k);
  for(const v of [-1.33,0,1.33]){
    rail(v,.12,.19,.53,0x59646e);
    rail(v,.58,.095,.64,0x456272,K.pane);
    rail(v,.88,.15,.058,0xf6e2b2,K.light);
    rail(v,.96,.167,.112,0x1e252a);
    for(const dir of [-1,1]){
      const u=dir<0?0:l;
      const p=(a,h)=>e.at(u+dir*a,v,z+(dir>0?dz:0)+h);
      g.beam(p(0,.96),p(.19,.89),.16,.11,0x1e252a,K.metal);
      g.beam(p(.19,.89),p(.26,.65),.16,.1,0x1e252a,K.metal);
      g.wallBox(e,u+dir*.09,v,z+(dir>0?dz:0)+.4,.29,.19,.8,0x56636d,K.metal);
      if(v)g.wallBox(e,u+dir*.243,v,z+(dir>0?dz:0)+.62,.026,.13,.09,v*dir<0?0x3ef4a0:0xff4a39,K.light);
    }
  }
  const flights=[];
  for(const dir of [-1,1]){
    const t=animate?new Batch(n*120):g,v=dir*.665;
    for(let i=0;i<n;i++){
      const u=(i+.5)*run,h=z+u*dz/l;
      t.wallBox(e,u,v,h-.109,run+.004,1.16,.217,0x38434c,K.metal);
      t.wallBox(e,u,v,h,run+.001,1.16,.025,0x899397,K.metal);
      t.wallBox(e,u-Math.sign(dz)*run*.43,v,h+.016,.036,1.15,.011,0xffc448,K.paint);
      for(const side of [-1,1])t.wallBox(e,u,v+side*.55,h+.016,run,.024,.011,0xd7ae4c,K.paint);
    }
    if(animate)flights.push({dir,t});
  }
  return {e,run,flights,progress:0};
}

// Concrete/granite staircase with yellow safety strips and metal handrails.
export function stairs(g,e,centerRail=true){
  const z=e.a[2],l=e.len,dz=e.b[2]-z;
  const n=Math.max(3,Math.ceil(Math.max(l/.31,Math.abs(dz)/.165))),run=l/n;
  const at=(u,v,h)=>e.at(u,v,z+u/l*dz+h);
  for(let i=0;i<n;i++){
    const u=(i+.5)*run,h=z+(i+.5)/n*dz;
    const stepH=Math.max(.18,Math.abs(dz)/n+.08);
    g.wallBox(e,u,0,h-stepH*.5,run+.02,2.76,stepH,i%2?0x9e9b93:0x939088,K.concrete);
    g.wallBox(e,u+(dz<0?run*.42:-run*.42),0,h+.012,.045,2.74,.014,0xf0be44,K.paint);
  }
  for(const v of centerRail?[-1.32,0,1.32]:[-1.32,1.32]){
    g.beam(at(0,v,.94),at(l,v,.94),.07,.07,0x49545e,K.metal);
    for(const u of [0,l*.5,l]){
      g.wallBox(e,u,v,z+u/l*dz+.47,.06,.06,.94,0x49545e,K.metal);
    }
  }
}
