// The stabilizer follows deliberate turns quickly. Its slower gait cycle is
// independent of the footstep clock, so sprinting never doubles the camera shake.
const follow=(from,to,rate,dt)=>from+(to-from)*(-Math.expm1(-rate*dt));

export class Bodycam {
  reset(yaw,pitch){
    this.yaw=this.targetYaw=yaw;this.pitch=this.targetPitch=pitch;
    this.phase=this.time=this.weight=this.lean=this.run=0;
    this.side=this.lift=this.roll=this.nod=this.pan=0;
  }
  update(dt,yaw,pitch,speed,lateral,grounded,enabled){
    // Two damped stages ease into a turn without overshooting on release.
    // Catch up faster on a large mouse sweep so the view stays controllable.
    const rate=22+Math.min(18,Math.max(0,Math.abs(yaw-this.yaw)-.18)*36);
    this.targetYaw=follow(this.targetYaw,yaw,rate,dt);
    this.targetPitch=follow(this.targetPitch,pitch,25,dt);
    this.yaw=follow(this.yaw,this.targetYaw,rate,dt);
    this.pitch=follow(this.pitch,this.targetPitch,25,dt);
    const pace=grounded?Math.min(1,speed/3.3):0;
    this.run=follow(this.run,Math.max(0,Math.min(1,(speed-3.64)/3.7)),6,dt);
    this.weight=follow(this.weight,enabled?pace:0,7,dt);
    this.lean=follow(this.lean,enabled&&grounded?Math.max(-.018,Math.min(.018,lateral*.004)):0,5,dt);
    this.time+=dt;
    this.phase+=dt*(4.8+1.6*this.run);
    const t=this.phase,w=this.weight,breath=enabled?Math.sin(this.time*1.52)*(1-.7*w):0;
    this.side=.058*w*Math.sin(t);
    this.lift=w*(-.022*Math.cos(2*t-.35))+.004*breath;
    this.roll=this.lean+.012*w*Math.sin(t-.3)+.001*breath;
    this.nod=.008*w*Math.sin(2*t-.5)+.0022*breath;
    this.pan=.004*w*Math.sin(t+.2);
  }
}
