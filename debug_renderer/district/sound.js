// All ambience is synthesised locally. The audio context is created only on a
// user gesture, so reading the map or opening a shared link stays silent.
const clamp=(v,lo,hi)=>v<lo?lo:v>hi?hi:v;
const isRailType=type=>type==='tram'||type==='subway'||type==='rail';

export class Soundscape {
  constructor(settings){
    this.settings=settings;
    this.ctx=null;
    this.lastCall=0;
    this.nextBird=0;
    this.nextMotor=0;
    this._prevVehicle=null;
    this._prevSpeed=0;
    this._prevAngle=0;
    this._prevVehicleTime=0;
    this._smoothAccel=0;
    this._smoothTurn=0;
    this._smoothThrottle=0;
    this._lastRailSpeed=0;
    this._lastRailWeight=0;
    this._lastRailUnderground=false;
  }

  activate(){
    if(!this.settings.audio || !window.AudioContext)return;
    if(this.ctx){
      if(this.ctx.state==='suspended')this.ctx.resume().catch(()=>{});
      return;
    }
    const a=this.ctx=new AudioContext(),sr=a.sampleRate;

    // Gentle master dynamics compressor to keep layered ambience clean.
    const comp=this.compressor=a.createDynamicsCompressor();
    comp.threshold.value=-8;
    comp.knee.value=12;
    comp.ratio.value=4;
    comp.attack.value=.01;
    comp.release.value=.15;

    this.master=a.createGain();
    this.master.gain.value=(this.settings.volume??.7)*.75;
    comp.connect(this.master);
    this.master.connect(a.destination);

    // Shared 4-second white noise buffer.
    const white=this.noise=a.createBuffer(1,sr*4,sr);
    const wData=white.getChannelData(0);
    for(let i=0;i<wData.length;i++)wData[i]=Math.random()*2-1;

    // Shared 4-second Paul Kellet 7-stage pink noise buffer, normalized to [-1, 1].
    const pink=this.pink=a.createBuffer(1,sr*4,sr);
    const pData=pink.getChannelData(0);
    let b0=0,b1=0,b2=0,b3=0,b4=0,b5=0,b6=0,maxAbs=0;
    for(let i=0;i<pData.length;i++){
      const w=Math.random()*2-1;
      b0=.99886*b0+w*.0555179;
      b1=.99332*b1+w*.0750759;
      b2=.96900*b2+w*.1538520;
      b3=.86650*b3+w*.3104856;
      b4=.55000*b4+w*.5329522;
      b5=-.7616*b5-w*.0168980;
      const sample=b0+b1+b2+b3+b4+b5+b6+w*.5362;
      b6=w*.115926;
      pData[i]=sample;
      const abs=Math.abs(sample);
      if(abs>maxAbs)maxAbs=abs;
    }
    const norm=maxAbs>0?1/maxAbs:1;
    for(let i=0;i<pData.length;i++)pData[i]*=norm;

    const bed=(buf,type,freq,q,output)=>{
      const s=a.createBufferSource(),f=a.createBiquadFilter(),v=a.createGain();
      s.buffer=buf;s.loop=true;
      f.type=type;f.frequency.value=freq;f.Q.value=q;
      v.gain.value=0;
      s.connect(f).connect(v).connect(output);
      s.start(0,Math.random()*3);
      return {gain:v.gain,filter:f};
    };

    // --- Exterior ambience bus with dynamic cabin/indoor occlusion ---
    const extFilter=this.extFilter=a.createBiquadFilter();
    extFilter.type='lowpass';
    extFilter.frequency.value=18000;
    extFilter.Q.value=.7;
    const extGain=this.extGain=a.createGain();
    extGain.gain.value=1;
    extFilter.connect(extGain).connect(comp);

    this.wind=bed(pink,'lowpass',320,.65,extFilter);
    this.rainBed=bed(pink,'bandpass',1600,.65,extFilter);
    this.drops=bed(white,'highpass',3400,.7,extFilter);
    this.road=bed(pink,'lowpass',145,.75,extFilter);
    this.hiss=bed(white,'bandpass',1150,.65,extFilter);

    this.pan=a.createStereoPanner();
    this.pan.connect(extFilter);
    this.tyres=bed(pink,'bandpass',620,.85,this.pan);

    const carOsc=a.createOscillator(),carLp=a.createBiquadFilter(),carGain=a.createGain();
    carOsc.type='triangle';
    carOsc.frequency.value=75;
    carLp.type='lowpass';
    carLp.frequency.value=240;
    carLp.Q.value=.8;
    carGain.gain.value=0;
    carOsc.connect(carLp).connect(carGain).connect(this.pan);
    carOsc.start();
    this.carPass={osc:carOsc,filter:carLp,gain:carGain.gain};

    // --- Underground, cabin & weather interior layers (bypass extFilter) ---
    this.tunnelAir=bed(pink,'bandpass',115,1.1,comp);
    this.tunnelCavity=bed(pink,'bandpass',340,2.0,comp);

    const cabLp=a.createBiquadFilter(),cabGain=a.createGain();
    cabLp.type='lowpass';
    cabLp.frequency.value=170;
    cabLp.Q.value=.7;
    cabGain.gain.value=0;
    cabLp.connect(cabGain).connect(comp);
    const cabOsc1=a.createOscillator(),cabOsc2=a.createOscillator();
    const cabG1=a.createGain(),cabG2=a.createGain();
    cabOsc1.type='sine';cabOsc1.frequency.value=50;cabG1.gain.value=.65;
    cabOsc2.type='triangle';cabOsc2.frequency.value=100;cabG2.gain.value=.35;
    cabOsc1.connect(cabG1).connect(cabLp);
    cabOsc2.connect(cabG2).connect(cabLp);
    cabOsc1.start();cabOsc2.start();
    this.cabinHum={gain:cabGain.gain,oscs:[cabOsc1,cabOsc2]};

    this.rainRoof=bed(pink,'bandpass',500,1.1,comp);

    // Kick-scooter layers.
    const kickLp=a.createBiquadFilter(),kickGain=a.createGain();
    kickLp.type='lowpass';
    kickLp.frequency.value=900;
    kickLp.Q.value=.7;
    kickGain.gain.value=0;
    kickLp.connect(kickGain).connect(comp);
    const kickOscs=[1,2].map(ratio=>{
      const o=a.createOscillator(),g=a.createGain();
      o.type=ratio===1?'triangle':'sine';
      o.frequency.value=120*ratio;
      g.gain.value=ratio===1?.7:.3;
      o.connect(g).connect(kickLp);
      o.start();
      return {osc:o,ratio};
    });
    this.kickHum={gain:kickGain.gain,filter:kickLp,oscs:kickOscs};
    this.kickRoll=bed(pink,'bandpass',520,.9,comp);

    // --- Dedicated transit & vehicle synthesis bus ---
    this.motorPan=a.createStereoPanner();
    this.vehicleFilter=a.createBiquadFilter();
    this.vehicleFilter.type='lowpass';
    this.vehicleFilter.frequency.value=16000;
    this.vehicleFilter.Q.value=.7;
    this.motorPan.connect(this.vehicleFilter).connect(comp);

    this.rollLow=bed(pink,'bandpass',115,1.2,this.motorPan);
    this.rollSteel=bed(pink,'bandpass',320,1.6,this.motorPan);

    // Subtle flange brush on sharp rail curves (warmed bandpass, no piercing sine).
    this.flangeNoise=bed(white,'bandpass',1550,7,this.motorPan);
    const flangeOsc=a.createOscillator(),flangeOscGain=a.createGain();
    flangeOsc.type='sine';
    flangeOsc.frequency.value=1550;
    flangeOscGain.gain.value=0;
    flangeOsc.connect(flangeOscGain).connect(this.motorPan);
    flangeOsc.start();
    this.flangeTone={osc:flangeOsc,gain:flangeOscGain.gain};

    // Electric traction motors (tram / subway / rail).
    const tracLp=a.createBiquadFilter();
    tracLp.type='lowpass';
    tracLp.frequency.value=1500;
    tracLp.Q.value=.7;
    tracLp.connect(this.motorPan);
    this.traction={
      filter:tracLp,
      oscs:[1,2.0,3.01].map((ratio,idx)=>{
        const osc=a.createOscillator(),gain=a.createGain();
        osc.type=idx===0?'triangle':'sine';
        gain.gain.value=0;
        osc.connect(gain).connect(tracLp);
        osc.start();
        return {osc,gain:gain.gain,ratio};
      })
    };

    // Electric inverter / IGBT singing (tram / subway / rail).
    const invBp=a.createBiquadFilter();
    invBp.type='bandpass';
    invBp.frequency.value=1200;
    invBp.Q.value=.7;
    invBp.connect(this.motorPan);
    this.inverter={
      filter:invBp,
      oscs:[1,1.5].map(ratio=>{
        const osc=a.createOscillator(),gain=a.createGain();
        osc.type='sine';
        gain.gain.value=0;
        osc.connect(gain).connect(invBp);
        osc.start();
        return {osc,gain:gain.gain,ratio};
      })
    };

    // Diesel / combustion engine (bus & nearby road vehicles).
    const dslLp=a.createBiquadFilter();
    dslLp.type='lowpass';
    dslLp.frequency.value=150;
    dslLp.Q.value=.9;
    dslLp.connect(this.motorPan);
    this.diesel={
      filter:dslLp,
      oscs:[1,1.5].map((ratio,idx)=>{
        const osc=a.createOscillator(),gain=a.createGain();
        osc.type=idx===0?'sawtooth':'triangle';
        gain.gain.value=0;
        osc.connect(gain).connect(dslLp);
        osc.start();
        return {osc,gain:gain.gain,ratio};
      })
    };
  }

  _formatAnnouncement(name,road=false,arrival=false,following=''){
    const clean=s=>String(s||'').slice(0,72).replace(/[^\p{L}\p{N}_ «»–-]/gu,' ').trim();
    const here=clean(name),after=clean(following);
    if(!here)return '';
    const title=road?'остановка':'станция';
    if(!arrival)return `Следующая ${title} ${here}.`;
    const head=`${title[0].toUpperCase()+title.slice(1)} ${here}.`;
    return after&&after!==here?`${head} Следующая ${title} ${after}.`:head;
  }

  cancelAnnouncement(){
    this.announcement=null;
    try{this.speaker?.stop();}catch{}
    this.speaker=null;
    try{window.AndroidTTS?.stop();}catch{}
  }

  async announce(name,road,arrival=false,following=''){
    if(!this.ctx||!name||!this.settings.voice||!this.settings.audio)return;
    const token=this.announcement={};
    const speakNative=()=>{
      if(this.announcement!==token||!this.settings.voice||!this.settings.audio)return false;
      const bridge=window.AndroidTTS;
      if(!bridge||typeof bridge.speak!=='function')return false;
      if(typeof bridge.isAvailable==='function'&&!bridge.isAvailable())return false;
      const text=this._formatAnnouncement(name,Boolean(Number(road)),Boolean(Number(arrival)),following);
      if(!text)return false;
      try{bridge.speak(text);return true;}catch{return false;}
    };
    try{
      const params=new URLSearchParams({name,road:Number(road),arrival:Number(arrival),following:following||''});
      const response=await fetch('/api/announcement?'+params);
      if(response.status!==200){speakNative();return;}
      const buffer=await this.ctx.decodeAudioData(await response.arrayBuffer());
      if(this.announcement!==token||!this.settings.voice||!this.settings.audio)return;
      try{this.speaker?.stop();}catch{}
      const src=this.speaker=this.ctx.createBufferSource(),gain=this.ctx.createGain();
      src.buffer=buffer;
      gain.gain.value=.86;
      src.connect(gain).connect(this.master);
      src.start();
    }catch{ speakNative(); }
  }

  tone(hz,level,length,delay=0,type='sine',output=this.motorPan){
    if(!this.ctx)return;
    const a=this.ctx,t=a.currentTime+delay;
    const osc=a.createOscillator(),gain=a.createGain();
    osc.type=type;
    osc.frequency.setValueAtTime(hz,t);
    gain.gain.setValueAtTime(.00001,t);
    gain.gain.exponentialRampToValueAtTime(Math.max(.00002,level),t+.012);
    gain.gain.exponentialRampToValueAtTime(.00001,t+length);
    osc.connect(gain).connect(output||this.compressor||this.master);
    osc.start(t);
    osc.stop(t+length+.02);
  }

  _noiseBurst(buf,filterType,startFreq,endFreq,q,level,length,delay=0,output=this.motorPan){
    if(!this.ctx||!buf)return;
    const a=this.ctx,t=a.currentTime+delay;
    const s=a.createBufferSource(),f=a.createBiquadFilter(),g=a.createGain();
    s.buffer=buf;
    f.type=filterType;
    f.frequency.setValueAtTime(Math.max(20,startFreq),t);
    if(endFreq!=null&&endFreq!==startFreq){
      f.frequency.exponentialRampToValueAtTime(Math.max(20,endFreq),t+length);
    }
    f.Q.value=q;
    g.gain.setValueAtTime(.00001,t);
    g.gain.exponentialRampToValueAtTime(Math.max(.00002,level),t+Math.min(.025,length*.2));
    g.gain.exponentialRampToValueAtTime(.00001,t+length);
    s.connect(f).connect(g).connect(output||this.compressor||this.master);
    s.start(t,Math.random()*2);
    s.stop(t+length+.03);
  }

  _axleHit(type,weight,underground,delay=0){
    const a=this.ctx,t=a.currentTime+delay;
    const heavy=type==='subway'||type==='rail';
    const startHz=type==='subway'?95:type==='rail'?115:125;
    const endHz=type==='subway'?38:type==='rail'?42:46;
    const thumpLevel=(heavy?.11:.08)*weight*(underground?1.2:1);
    const osc=a.createOscillator(),gain=a.createGain();
    osc.type=heavy?'sine':'triangle';
    osc.frequency.setValueAtTime(startHz,t);
    osc.frequency.exponentialRampToValueAtTime(endHz,t+.065);
    gain.gain.setValueAtTime(.00001,t);
    gain.gain.exponentialRampToValueAtTime(Math.max(.00002,thumpLevel),t+.006);
    gain.gain.exponentialRampToValueAtTime(.00001,t+.075);
    osc.connect(gain).connect(this.motorPan);
    osc.start(t);
    osc.stop(t+.085);

    const clackLevel=(type==='tram'?.075:heavy?.065:.055)*weight;
    const clackFreq=type==='tram'?980:type==='subway'?720:850;
    this._noiseBurst(this.noise,'bandpass',clackFreq,clackFreq*.6,2.2,clackLevel,.045,delay,this.motorPan);
  }

  railJoint(type,speed,weight,underground=false){
    if(!this.ctx||speed<=.5||weight<=.005)return;
    if(type==='rail'){
      const dt1=clamp(2.2/speed,.08,.26);
      const dt2=clamp(4.6/speed,.18,.55);
      this._axleHit(type,weight,underground,0);
      this._axleHit(type,weight*.85,underground,dt1);
      this._axleHit(type,weight*.95,underground,dt2);
      this._axleHit(type,weight*.8,underground,dt2+dt1);
    }else{
      const dt1=clamp((type==='subway'?2.0:1.8)/speed,.08,.28);
      this._axleHit(type,weight,underground,0);
      this._axleHit(type,weight*.82,underground,dt1);
    }
  }

  airBrake(weight){
    if(!this.ctx||weight<=.01)return;
    this._noiseBurst(this.noise,'bandpass',1900,1150,1.4,.045*weight,.42,0,this.motorPan);
  }

  doorSound(type,isOpen,weight){
    if(!this.ctx||weight<=.01)return;
    if(isOpen){
      this._noiseBurst(this.noise,'bandpass',2300,1100,1.3,.05*weight,.5,0,this.motorPan);
    }else{
      const chimes={
        tram:[987,1244],
        subway:[740,587],
        rail:[659,880],
        bus:[587,740]
      };
      const [h1,h2]=chimes[type]||chimes.bus;
      this.tone(h1,.065*weight,.42,0,'sine',this.motorPan);
      this.tone(h2,.055*weight,.38,.18,'sine',this.motorPan);
      this._noiseBurst(this.noise,'bandpass',2100,950,1.4,.048*weight,.48,.05,this.motorPan);
      // Soft closing latch thud.
      const a=this.ctx,t=a.currentTime+.55;
      const osc=a.createOscillator(),gain=a.createGain();
      osc.type='sine';
      osc.frequency.setValueAtTime(90,t);
      osc.frequency.exponentialRampToValueAtTime(45,t+.08);
      gain.gain.setValueAtTime(.00001,t);
      gain.gain.exponentialRampToValueAtTime(Math.max(.00002,.07*weight),t+.008);
      gain.gain.exponentialRampToValueAtTime(.00001,t+.09);
      osc.connect(gain).connect(this.motorPan);
      osc.start(t);
      osc.stop(t+.1);
    }
  }

  vehicles(time,p,movers,ride,below){
    if(!this.ctx||!this.settings.audio)return;
    const t=this.ctx.currentTime;
    if(t<(this.nextMotor||0))return;
    this.nextMotor=t+.065;

    let weight=0,best=null,pan=0;
    if(ride){
      best=ride;
      weight=1;
      pan=0;
    }else{
      for(const m of movers){
        if(m.type==='walk')continue;
        const mUnder=!!m.seg?.road?.underground;
        if(!!below!==mUnder)continue;
        const dx=m.x-p.x,dy=m.y-p.y,d=Math.hypot(dx,dy,m.z-p.z);
        const radius=m.type==='rail'?135:m.type==='subway'?110:m.type==='tram'?85:m.type==='bus'?60:36;
        const baseScale=m.type==='rail'?.9:m.type==='subway'?.88:m.type==='tram'?.85:m.type==='bus'?.72:.44;
        const volume=Math.max(0,1-d/radius)**2*baseScale;
        if(volume>weight){
          weight=volume;
          best=m;
          pan=(dx*Math.cos(p.yaw)+dy*Math.sin(p.yaw))/Math.max(2,d);
        }
      }
    }

    const type=best?.type||'';
    const rail=isRailType(type);
    const bus=type==='bus';
    const speed=Math.max(0,best?.v||0);
    const riding=!!ride;

    // Smooth per-frame acceleration and curve turn rate.
    const dt=Math.max(.02,Math.min(.25,time-(this._prevVehicleTime||time)));
    if(best&&best===this._prevVehicle){
      const rawAccel=(speed-this._prevSpeed)/dt;
      const dAng=Math.atan2(Math.sin((best.angle||0)-this._prevAngle),Math.cos((best.angle||0)-this._prevAngle));
      const rawTurn=Math.abs(dAng)/dt;
      this._smoothAccel+=clamp(rawAccel-this._smoothAccel,-4,4)*.28;
      this._smoothTurn+=clamp(rawTurn-this._smoothTurn,-2,2)*.3;
      if((bus||type==='subway'||type==='rail')&&this._prevSpeed>1.2&&speed<=.15){
        this.airBrake(weight*(bus?1.45:1));
      }
    }else{
      this._smoothAccel=0;
      this._smoothTurn=0;
      this._smoothThrottle=0;
    }
    if(best){
      const targetThrottle=typeof best.throttle==='number'?clamp(best.throttle,-1,1):clamp(this._smoothAccel/1.4,-1,1);
      if(best===this._prevVehicle){
        this._smoothThrottle+=(targetThrottle-this._smoothThrottle)*.35;
      }else{
        this._smoothThrottle=targetThrottle;
      }
      if(Math.abs(this._smoothThrottle)<.02&&targetThrottle===0)this._smoothThrottle=0;
    }
    this._prevVehicle=best;
    this._prevSpeed=speed;
    this._prevAngle=best?.angle||0;
    this._prevVehicleTime=time;

    const power=clamp(this._smoothThrottle,0,1);
    const brake=speed>.35?clamp(-this._smoothThrottle,0,1):0;
    const driveActive=Math.max(power,brake);
    const speedNorm=clamp(speed/14,0,1);

    // Track rail speed/weight for underground tunnel rush in update().
    this._lastRailSpeed=rail?speed:0;
    this._lastRailWeight=rail?weight:0;
    this._lastRailUnderground=!!(rail&&(below||best?.seg?.road?.underground));

    this.motorPan.pan.setTargetAtTime(clamp(pan,-1,1),t,.11);
    const vCut=riding?16000:1200+weight*14000;
    this.vehicleFilter.frequency.setTargetAtTime(vCut,t,.12);

    // Low bogie / chassis rolling rumble.
    const rollScale=type==='subway'?.34:type==='rail'?.30:type==='tram'?.22:bus?.19:.07;
    this.rollLow.gain.setTargetAtTime(weight*clamp(speed/11,0,1)*rollScale+(below&&!best?.seg?.road?.underground?.02:0),t,.12);
    this.rollLow.filter.frequency.setTargetAtTime((rail?95:85)+speed*4.5,t,.14);

    // Warm steel-on-rail rolling (rail vehicles only, audible while coasting).
    const steelScale=type==='tram'?.12:type==='subway'?.14:type==='rail'?.11:0;
    this.rollSteel.gain.setTargetAtTime(rail?weight*clamp(speed/9,0,1)*steelScale:0,t,.12);
    this.rollSteel.filter.frequency.setTargetAtTime(320+speed*16,t,.14);

    // Subtle flange brush on sharp rail curves (capped <= 0.009, no pure sine whistle).
    const squealActive=rail&&speed>2.2&&this._smoothTurn>.055;
    const squealMult=type==='tram'?1:type==='subway'?.65:.55;
    const squealRaw=squealActive?weight*clamp((this._smoothTurn-.055)/.22,0,1)*clamp(speed/7,0,1)*.009*squealMult:0;
    const squealLvl=Math.min(.009,squealRaw);
    this.flangeNoise.gain.setTargetAtTime(squealLvl,t,.18);
    this.flangeNoise.filter.frequency.setTargetAtTime(1550+clamp(this._smoothTurn*260,0,260),t,.2);
    this.flangeTone.gain.setTargetAtTime(0,t,.2);

    // Electric traction motors (tram, subway, rail) — ONLY on accel or regen braking.
    if(rail){
      const baseHz=type==='tram'?58+speed*11:type==='subway'?52+speed*13:46+speed*9.5;
      const lpFreq=type==='tram'?clamp(420+speed*30+power*140,420,880)
        :type==='subway'?clamp(460+speed*42+power*180,460,1300)
        :clamp(420+speed*34+power*140,420,1150);
      const speedGate=power>0?Math.max(.25,clamp(speed/1.8,0,1)):clamp(speed/1.8,0,1);
      const brakeScale=brake>power?.78:1;
      const motorGain=type==='subway'?.085:type==='tram'?.068:.062;
      const tracLvl=weight*motorGain*driveActive*speedGate*brakeScale;
      this.traction.filter.frequency.setTargetAtTime(lpFreq,t,.12);
      for(const {osc,gain,ratio} of this.traction.oscs){
        osc.frequency.setTargetAtTime(baseHz*ratio,t,.09);
        const div=ratio===1?1:ratio===2?2.4:4.5;
        gain.setTargetAtTime(tracLvl/div,t,.11);
      }

      // Warm converter / gearbox shimmer — ONLY when accelerating or braking.
      const invBase=type==='tram'?240+speed*28:type==='subway'?280+speed*32:220+speed*22;
      const invBp=type==='tram'?420+speed*25:type==='subway'?500+speed*30:400+speed*22;
      const invGain=type==='subway'?.018:type==='tram'?.015:.014;
      const invFade=speed>.2&&speed<15?clamp((speed-.2)/1.0,0,1)*clamp((15-speed)/4.0,0,1):0;
      const invLvl=driveActive>.05&&speed>.2?weight*invGain*driveActive*invFade:0;
      this.inverter.filter.frequency.setTargetAtTime(clamp(invBp,360,1100),t,.1);
      for(const {osc,gain,ratio} of this.inverter.oscs){
        osc.frequency.setTargetAtTime(invBase*ratio,t,.08);
        gain.setTargetAtTime(invLvl/(ratio===1?1:2.1),t,.1);
      }
    }else{
      for(const {gain} of this.traction.oscs)gain.setTargetAtTime(0,t,.12);
      for(const {gain} of this.inverter.oscs)gain.setTargetAtTime(0,t,.12);
    }

    // Diesel / combustion engine (bus & nearby road cars).
    if(best&&!rail){
      const dBase=bus?36+speed*3.4:50+speed*3.1;
      const dGain=bus?weight*(.085+.11*power+.045*brake):weight*(.028+speed*.0012);
      const dCut=bus?clamp(210+speed*16+power*280,210,880):clamp(150+speed*14,150,620);
      this.diesel.filter.frequency.setTargetAtTime(dCut,t,.11);
      for(const {osc,gain,ratio} of this.diesel.oscs){
        osc.frequency.setTargetAtTime(dBase*ratio,t,.1);
        gain.setTargetAtTime(dGain/(ratio===1?1:(bus?1.35:1.7)),t,.1);
      }
    }else{
      for(const {gain} of this.diesel.oscs)gain.setTargetAtTime(0,t,.12);
    }

    if(!best)return;

    // Rhythmic rail joints.
    if(rail&&speed>2&&time>=(best.nextJoint||0)){
      const spacing=type==='rail'?25:type==='subway'?14:15;
      const jitter=.92+Math.random()*.16;
      best.nextJoint=time+(spacing/speed)*jitter;
      this.railJoint(type,speed,weight,!!(below||best.seg?.road?.underground));
    }

    // Door opening / closing transitions & chimes.
    const openVal=best.open||0;
    if(openVal>.08&&!best._doorOpen){
      best._doorOpen=true;
      this.doorSound(type,true,weight);
    }else if(openVal>.3){
      best.wasOpen=true;
    }
    if(best.wasOpen&&openVal<.85&&best.until-time<1.3){
      best.wasOpen=false;
      best._doorOpen=false;
      this.doorSound(type,false,weight);
    }else if(openVal<=.05&&!best.wasOpen){
      best._doorOpen=false;
    }
  }

  setVolume(v){
    if(this.ctx&&this.master){
      this.master.gain.setTargetAtTime(Math.max(0,Math.min(1,v))*.75,this.ctx.currentTime,.04);
    }
  }

  mute(paused){
    if(!this.ctx)return;
    if(paused||!this.settings.audio)this.ctx.suspend().catch(()=>{});
    else this.ctx.resume().catch(()=>{});
  }

  step(surface,running=false){
    if(!this.ctx||!this.settings.audio)return;
    const a=this.ctx,t=a.currentTime;
    const jitter=.88+Math.random()*.24;
    const runBoost=running?1.35:1;
    const out=this.compressor||this.master;

    if(surface==='grass'){
      const s=a.createBufferSource(),f=a.createBiquadFilter(),v=a.createGain();
      s.buffer=this.pink;
      f.type='bandpass';
      f.frequency.setValueAtTime(1750*jitter,t);
      f.Q.value=.9;
      v.gain.setValueAtTime(.0001,t);
      v.gain.exponentialRampToValueAtTime(.068*runBoost*jitter,t+.012);
      v.gain.exponentialRampToValueAtTime(.0001,t+.18);
      s.connect(f).connect(v).connect(out);
      s.start(t,Math.random()*2);
      s.stop(t+.21);
    }else if(surface==='paving'){
      // Crisp stone heel click + subtle low thud.
      this._noiseBurst(this.noise,'bandpass',1800*jitter,750,1.6,.07*runBoost*jitter,.055,0,out);
      this._noiseBurst(this.pink,'lowpass',460*jitter,180,.9,.08*runBoost*jitter,.11,0,out);
    }else{
      // Gritty asphalt mid-low thud.
      this._noiseBurst(this.pink,'lowpass',780*jitter,170,.85,.095*runBoost*jitter,.135,0,out);
    }
  }

  birdSong(species=1,pan=0,dist=15){
    if(!this.ctx||!this.settings.audio||dist>=55)return;
    const a=this.ctx,t=a.currentTime;
    const atten=Math.pow(clamp(1-dist/55,0,1),1.6);
    if(atten<.02)return;
    const birdPan=a.createStereoPanner();
    birdPan.pan.value=clamp(pan,-1,1);
    birdPan.connect(this.extFilter);

    if(species===0){
      // Pigeon: soft low-mid undulating coo
      const notes=2+Math.floor(Math.random()*2);
      const base=430+Math.random()*130;
      for(let i=0;i<notes;i++){
        const s=a.createOscillator(),amp=a.createGain();
        const start=t+i*(.24+Math.random()*.08);
        s.type='sine';
        s.frequency.setValueAtTime(base*.92,start);
        s.frequency.exponentialRampToValueAtTime(base*1.12,start+.09);
        s.frequency.exponentialRampToValueAtTime(base*.88,start+.2);
        amp.gain.setValueAtTime(.00001,start);
        amp.gain.exponentialRampToValueAtTime(.014*atten,start+.04);
        amp.gain.exponentialRampToValueAtTime(.00001,start+.21);
        s.connect(amp).connect(birdPan);
        s.start(start);s.stop(start+.22);
      }
    }else if(species===2){
      // Crow: subtle distant 2-note raspy caw
      const base=950+Math.random()*300;
      for(let i=0;i<2;i++){
        const s=a.createOscillator(),bp=a.createBiquadFilter(),amp=a.createGain();
        const start=t+i*(.32+Math.random()*.12);
        s.type='sawtooth';
        s.frequency.setValueAtTime(base*(1-i*.06),start);
        s.frequency.exponentialRampToValueAtTime(base*.78,start+.22);
        bp.type='bandpass';bp.frequency.value=base*1.2;bp.Q.value=2.4;
        amp.gain.setValueAtTime(.00001,start);
        amp.gain.exponentialRampToValueAtTime(.009*atten,start+.03);
        amp.gain.exponentialRampToValueAtTime(.00001,start+.24);
        s.connect(bp).connect(amp).connect(birdPan);
        s.start(start);s.stop(start+.25);
      }
    }else{
      // Sparrow / songbird: crisp melodious 2-5 note warble
      const freq=2300+Math.random()*1800;
      const notes=2+Math.floor(Math.random()*4);
      for(let i=0;i<notes;i++){
        const s=a.createOscillator(),amp=a.createGain();
        const start=t+i*(.095+Math.random()*.065);
        const nf=freq*(.88+Math.random()*.24);
        s.frequency.setValueAtTime(nf*.84,start);
        s.frequency.exponentialRampToValueAtTime(nf*1.18,start+.045);
        s.frequency.exponentialRampToValueAtTime(nf*(.9+i*.06),start+.095);
        amp.gain.setValueAtTime(.00001,start);
        amp.gain.exponentialRampToValueAtTime((.014+Math.random()*.006)*atten,start+.016);
        amp.gain.exponentialRampToValueAtTime(.00001,start+.095);
        s.connect(amp).connect(birdPan);
        s.start(start);s.stop(start+.11);
      }
    }
  }

  birdFlutter(pan=0,dist=6){
    if(!this.ctx||!this.settings.audio||dist>=35)return;
    const atten=Math.pow(clamp(1-dist/35,0,1),1.4);
    if(atten<.05)return;
    const birdPan=this.ctx.createStereoPanner();
    birdPan.pan.value=clamp(pan,-1,1);
    birdPan.connect(this.extFilter);
    const pulses=2+Math.floor(Math.random()*2);
    for(let i=0;i<pulses;i++){
      const freq=900+Math.random()*700;
      this._noiseBurst(this.pink,'bandpass',freq,freq*.75,1.2,.042*atten,.09,i*.09,birdPan);
    }
  }

  update(time,rural,density,pass=0,pan=0,inside=false,env={}){
    if(!this.ctx||!this.settings.audio||time-this.lastCall<.22)return;
    this.lastCall=time;
    const a=this.ctx,t=a.currentTime;
    const rain=this.settings.weather==='rain';
    const dark=this.settings.weather==='evening';

    const below=!!env.below;
    const hall=!!env.hall;
    const ride=env.ride||null;
    const interior=!!env.interior;
    const driving=!!env.driving;
    const kickSpeed=env.kickSpeed||0;
    const passSpeed=env.passSpeed||0;
    const treeDensity=clamp(env.treeDensity||0,0,1);
    const underground=below||hall;

    // --- Dynamic exterior occlusion ---
    let extCut=18000,extLvl=1;
    if(underground){
      extCut=180;
      extLvl=0;
    }else if(interior){
      extCut=320;
      extLvl=.14;
    }else if(ride){
      const open=clamp(ride.open||0,0,1);
      extCut=360+open*2600;
      extLvl=.15+open*.48;
    }else if(driving){
      extCut=650;
      extLvl=.28;
    }else if(inside){
      extCut=420;
      extLvl=.18;
    }
    this.extFilter.frequency.setTargetAtTime(extCut,t,.18);
    this.extGain.gain.setTargetAtTime(extLvl,t,.18);

    // --- Exterior beds (routed through extFilter) ---
    const gust=Math.sin(time*.687)*.5+.5;
    this.wind.filter.frequency.setTargetAtTime(240+gust*240,t,.6);
    this.wind.gain.setTargetAtTime((rain?.18:.07)+.028*Math.sin(time*.687),t,.7);
    this.rainBed.gain.setTargetAtTime(rain?.085:0,t,.5);
    this.drops.gain.setTargetAtTime(rain?.055:0,t,.45);
    this.road.gain.setTargetAtTime((rural?.018:.06)+.085*density,t,.5);
    this.hiss.gain.setTargetAtTime(.026*density,t,.4);

    this.pan.pan.setTargetAtTime(clamp(pan,-1,1),t,.11);
    this.tyres.filter.frequency.setTargetAtTime(420+clamp(passSpeed,0,25)*22,t,.14);
    this.tyres.gain.setTargetAtTime((rain?.22:.13)*pass,t,.12);
    this.carPass.osc.frequency.setTargetAtTime(52+clamp(passSpeed,0,25)*2.6,t,.14);
    this.carPass.gain.setTargetAtTime(.045*pass,t,.12);

    // --- Underground tunnel acoustics ---
    const railRush=this._lastRailUnderground?clamp(this._lastRailSpeed/14,0,1)*this._lastRailWeight:0;
    const stationVent=underground?.032:0;
    this.tunnelAir.gain.setTargetAtTime(stationVent+railRush*.22,t,.25);
    this.tunnelAir.filter.frequency.setTargetAtTime(105+railRush*110,t,.25);
    this.tunnelCavity.gain.setTargetAtTime(railRush*.085,t,.22);
    this.tunnelCavity.filter.frequency.setTargetAtTime(300+railRush*150,t,.22);

    // --- Electric cabin converter / HVAC hum (tram, subway, rail) ---
    const ridingRail=ride&&isRailType(ride.type);
    this.cabinHum.gain.setTargetAtTime(ridingRail?(ride.type==='tram'?.022:.028):0,t,.25);

    // --- Soft rain on carriage roof ---
    const onSurfaceRide=ride&&!underground;
    this.rainRoof.gain.setTargetAtTime(rain&&onSurfaceRide?.062:0,t,.45);

    // --- Player kick-scooter layers ---
    const kActive=kickSpeed>.15;
    const kNorm=clamp(kickSpeed/7,0,1);
    this.kickHum.gain.setTargetAtTime(kActive?.032*kNorm:0,t,.1);
    this.kickHum.filter.frequency.setTargetAtTime(420+kNorm*750,t,.1);
    for(const {osc,ratio} of this.kickHum.oscs){
      osc.frequency.setTargetAtTime((105+kickSpeed*28)*ratio,t,.09);
    }
    this.kickRoll.gain.setTargetAtTime(kActive?.055*kNorm:0,t,.1);
    this.kickRoll.filter.frequency.setTargetAtTime(380+kNorm*420,t,.12);

    // --- Birds (routed through extFilter with stereo pan) ---
    if(underground||interior||ride||inside||rain||dark||time<this.nextBird)return;
    if(treeDensity>.5){
      this.nextBird=time+1.4+Math.random()*3.2;
    }else if(rural||treeDensity>.2){
      this.nextBird=time+2.4+Math.random()*6.5;
    }else{
      this.nextBird=time+3.5+Math.random()*12;
    }
    const freq=1950+Math.random()*1350;
    const notes=treeDensity>.5?(3+Math.floor(Math.random()*3)):(2+Math.floor(Math.random()*3));
    const birdPan=a.createStereoPanner();
    birdPan.pan.value=Math.random()*1.4-.7;
    birdPan.connect(this.extFilter);
    for(let i=0;i<notes;i++){
      const s=a.createOscillator(),amp=a.createGain();
      const start=t+i*(.115+Math.random()*.065);
      const nf=freq*(.9+Math.random()*.2);
      s.frequency.setValueAtTime(nf*.84,start);
      s.frequency.exponentialRampToValueAtTime(nf*1.16,start+.055);
      s.frequency.exponentialRampToValueAtTime(nf*(.9+i*.07),start+.11);
      amp.gain.setValueAtTime(.00001,start);
      amp.gain.exponentialRampToValueAtTime(.014+Math.random()*.006,start+.018);
      amp.gain.exponentialRampToValueAtTime(.00001,start+.105);
      s.connect(amp).connect(birdPan);
      s.start(start);
      s.stop(start+.12);
    }
  }
}
