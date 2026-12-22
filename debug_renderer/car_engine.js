import * as THREE from './vendor/three.js';

/**
 * District driving, camera and vehicle dynamics
 * - 120 Hz sub-stepped bicycle/4-wheel tire physics with Pacejka-like slip curves
 * - Speed-sensitive progressive steering + Forza-style drift/counter-steer assist
 * - 6-speed + R automatic transmission with torque curve, shift cut & rev limiter
 * - 4-corner terrain alignment, dynamic weight transfer (squat/dive/roll)
 * - Multi-layer procedural Web Audio (V6/V8 harmonics, waveshaper growl, turbo spool + BOV,
 *   exhaust pops/burbles, surface-aware tire squeal, wind/road noise, dual-tone horn, impacts)
 * - Sculpted 3D GT Sports Coupe with steering/spinning/suspended wheels, headlights, brake/reverse lights,
 *   exhaust backfire flashes, tire smoke particles, and persistent road skidmarks
 * - Forza chase (near/far), hood, and bumper cameras with dynamic FOV & drift swing
 */

const DEG2RAD = Math.PI / 180;

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothExp(cur, target, rate, dt) {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}

// ============================================================================
// 1. MULTI-LAYER PROCEDURAL WEB AUDIO ENGINE
// ============================================================================
class CarAudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.running = false;
    this.muted = false;
    this.hornActive = false;
    this.nodes = null;
    this.noiseBuf = null;
    this.lastBovTime = 0;
    this.lastPopTime = 0;
  }

  _makeDistortionCurve(amount = 28) {
    const n = 2048;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      // Asymmetric warm tube-like saturation for combustion growl
      curve[i] = Math.tanh(x * (1 + amount * 0.14) + 0.08 * x * x);
    }
    return curve;
  }

  start(externalAudioCtx) {
    if (this.running) {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      this.ctx = externalAudioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      const ctx = this.ctx;

      // Shared 2-second white noise buffer
      const sr = ctx.sampleRate;
      this.noiseBuf = ctx.createBuffer(1, sr * 2, sr);
      const nd = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

      this.master = ctx.createGain();
      this.master.gain.value = 0.0001;
      this.master.connect(ctx.destination);

      // --- ENGINE SYNTH BUS (warm, calm, refined GT purr) ---
      const engBus = ctx.createGain();
      engBus.gain.value = 0.55;

      const shaper = ctx.createWaveShaper();
      shaper.curve = this._makeDistortionCurve(7);
      shaper.oversample = '2x';

      const engLP = ctx.createBiquadFilter();
      engLP.type = 'lowpass';
      engLP.frequency.value = 210;
      engLP.Q.value = 0.9;

      // Warm exhaust formant peak around 120-320 Hz
      const engFormant = ctx.createBiquadFilter();
      engFormant.type = 'peaking';
      engFormant.frequency.value = 175;
      engFormant.Q.value = 1.1;
      engFormant.gain.value = 3.5;

      // Subtle sub-bass exhaust warmth
      const engSubBoost = ctx.createBiquadFilter();
      engSubBoost.type = 'lowshelf';
      engSubBoost.frequency.value = 95;
      engSubBoost.gain.value = 3.5;

      const engOut = ctx.createGain();
      engOut.gain.value = 0.20;

      engBus.connect(shaper);
      shaper.connect(engLP);
      engLP.connect(engFormant);
      engFormant.connect(engSubBoost);
      engSubBoost.connect(engOut);
      engOut.connect(this.master);

      // Multi-harmonic oscillators (smooth, warm V6/GT harmonics without harsh buzz)
      const oscSub = ctx.createOscillator();
      oscSub.type = 'sine';
      const gSub = ctx.createGain();
      gSub.gain.value = 0.48;

      const osc1 = ctx.createOscillator();
      osc1.type = 'triangle';
      const g1 = ctx.createGain();
      g1.gain.value = 0.44;

      const osc15 = ctx.createOscillator();
      osc15.type = 'sine';
      const g15 = ctx.createGain();
      g15.gain.value = 0.16;

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      const g2 = ctx.createGain();
      g2.gain.value = 0.18;

      const osc3 = ctx.createOscillator();
      osc3.type = 'sine';
      const g3 = ctx.createGain();
      g3.gain.value = 0.08;

      // Gentle idle combustion pulse LFO
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 12;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 0.03;
      lfo.connect(lfoGain);
      lfoGain.connect(engOut.gain);

      oscSub.connect(gSub).connect(engBus);
      osc1.connect(g1).connect(engBus);
      osc15.connect(g15).connect(engBus);
      osc2.connect(g2).connect(engBus);
      osc3.connect(g3).connect(engBus);

      // Intake induction roar (filtered noise that opens up under throttle)
      const intakeSrc = ctx.createBufferSource();
      intakeSrc.buffer = this.noiseBuf;
      intakeSrc.loop = true;
      const intakeFilt = ctx.createBiquadFilter();
      intakeFilt.type = 'bandpass';
      intakeFilt.frequency.value = 520;
      intakeFilt.Q.value = 1.2;
      const intakeGain = ctx.createGain();
      intakeGain.gain.value = 0.0;
      intakeSrc.connect(intakeFilt).connect(intakeGain).connect(this.master);

      // Turbocharger spool whine
      const turboOsc = ctx.createOscillator();
      turboOsc.type = 'sine';
      turboOsc.frequency.value = 1400;
      const turboGain = ctx.createGain();
      turboGain.gain.value = 0.0;
      turboOsc.connect(turboGain).connect(this.master);

      // --- TIRE SCREECH / SLIP BUS ---
      const skidSrc = ctx.createBufferSource();
      skidSrc.buffer = this.noiseBuf;
      skidSrc.loop = true;
      const skidBP1 = ctx.createBiquadFilter();
      skidBP1.type = 'bandpass';
      skidBP1.frequency.value = 1150;
      skidBP1.Q.value = 5.5;
      const skidBP2 = ctx.createBiquadFilter();
      skidBP2.type = 'bandpass';
      skidBP2.frequency.value = 2350;
      skidBP2.Q.value = 4.0;
      const skidGain = ctx.createGain();
      skidGain.gain.value = 0.0;

      // Gravel/grass slide layer
      const dirtSrc = ctx.createBufferSource();
      dirtSrc.buffer = this.noiseBuf;
      dirtSrc.loop = true;
      const dirtBP = ctx.createBiquadFilter();
      dirtBP.type = 'bandpass';
      dirtBP.frequency.value = 460;
      dirtBP.Q.value = 0.8;
      const dirtGain = ctx.createGain();
      dirtGain.gain.value = 0.0;

      skidSrc.connect(skidBP1).connect(skidGain);
      skidSrc.connect(skidBP2).connect(skidGain);
      skidGain.connect(this.master);
      dirtSrc.connect(dirtBP).connect(dirtGain).connect(this.master);

      // --- WIND & ROAD ROLL ---
      const roadSrc = ctx.createBufferSource();
      roadSrc.buffer = this.noiseBuf;
      roadSrc.loop = true;
      const roadFilt = ctx.createBiquadFilter();
      roadFilt.type = 'lowpass';
      roadFilt.frequency.value = 220;
      const roadGain = ctx.createGain();
      roadGain.gain.value = 0.0;
      roadSrc.connect(roadFilt).connect(roadGain).connect(this.master);

      // --- DUAL-TONE CAR HORN ---
      const horn1 = ctx.createOscillator();
      const horn2 = ctx.createOscillator();
      horn1.type = 'sawtooth';
      horn2.type = 'sawtooth';
      horn1.frequency.value = 405;
      horn2.frequency.value = 508;
      const hornFilt = ctx.createBiquadFilter();
      hornFilt.type = 'bandpass';
      hornFilt.frequency.value = 920;
      hornFilt.Q.value = 1.4;
      const hornGain = ctx.createGain();
      hornGain.gain.value = 0.0;
      horn1.connect(hornFilt);
      horn2.connect(hornFilt);
      hornFilt.connect(hornGain).connect(this.master);

      const now = ctx.currentTime;
      oscSub.start(now);
      osc1.start(now);
      osc15.start(now);
      osc2.start(now);
      osc3.start(now);
      lfo.start(now);
      intakeSrc.start(now);
      turboOsc.start(now);
      skidSrc.start(now);
      dirtSrc.start(now);
      roadSrc.start(now);
      horn1.start(now);
      horn2.start(now);

      this.nodes = {
        oscSub, osc1, osc15, osc2, osc3,
        gSub, g1, g15, g2, g3,
        lfo, lfoGain,
        engLP, engFormant, engOut,
        intakeFilt, intakeGain,
        turboOsc, turboGain,
        skidBP1, skidBP2, skidGain,
        dirtBP, dirtGain,
        roadFilt, roadGain,
        hornGain,
      };
      this.running = true;
    } catch (_) {
      this.running = false;
    }
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0.0001 : 0.42, this.ctx.currentTime, 0.06);
    }
  }

  fadeOut() {
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.14);
    }
    this.setHorn(false);
  }

  fadeIn() {
    if (this.master && this.ctx && !this.muted) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      this.master.gain.setTargetAtTime(0.42, this.ctx.currentTime, 0.12);
    }
  }

  setHorn(active) {
    this.hornActive = active;
    if (!this.running || !this.nodes || !this.ctx) return;
    const target = (active && !this.muted) ? 0.11 : 0.0;
    this.nodes.hornGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  playExhaustPop(intensity = 0.8) {
    if (!this.running || this.muted || !this.ctx || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    if (now - this.lastPopTime < 0.14) return;
    this.lastPopTime = now;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(145 + Math.random() * 90, now);
    filt.Q.value = 1.4;
    const g = this.ctx.createGain();
    const vol = clamp(0.065 * intensity, 0.02, 0.085);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.07 + Math.random() * 0.03);
    src.connect(filt).connect(g).connect(this.master);
    src.start(now, Math.random() * 1.2, 0.12);
  }

  playTurboBov(boostLevel = 0.7) {
    if (!this.running || this.muted || !this.ctx || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBovTime < 0.65) return;
    this.lastBovTime = now;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(2400, now);
    filt.frequency.exponentialRampToValueAtTime(1150, now + 0.20);
    filt.Q.value = 2.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(clamp(0.032 * boostLevel, 0.01, 0.042), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    src.connect(filt).connect(g).connect(this.master);
    src.start(now, Math.random(), 0.24);
  }

  playImpact(strength = 0.5) {
    if (!this.running || this.muted || !this.ctx || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    const s = clamp(strength, 0.15, 1.0);

    // Low body thud
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    const og = this.ctx.createGain();
    og.gain.setValueAtTime(0.32 * s, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(og).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.2);

    // Metallic scrape/crunch
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = 780;
    filt.Q.value = 1.4;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.18 * s, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    src.connect(filt).connect(ng).connect(this.master);
    src.start(now, Math.random(), 0.18);
  }

  update(state) {
    if (!this.running || !this.nodes || !this.ctx) return;
    const n = this.nodes;
    const now = this.ctx.currentTime;
    const rpmNorm = clamp((state.rpm - 800) / 7200, 0, 1.05);
    const load = clamp(state.throttle, 0, 1);

    // Fundamental firing frequency (deeper, calmer touring GT pitch)
    const f0 = 28 + (state.rpm / 60) * 2.15;
    n.oscSub.frequency.setTargetAtTime(f0 * 0.5, now, 0.025);
    n.osc1.frequency.setTargetAtTime(f0, now, 0.025);
    n.osc15.frequency.setTargetAtTime(f0 * 1.498, now, 0.025);
    n.osc2.frequency.setTargetAtTime(f0 * 2.003, now, 0.025);
    n.osc3.frequency.setTargetAtTime(f0 * 3.005, now, 0.025);

    // Subtle idle throb LFO
    n.lfo.frequency.setTargetAtTime(10 + rpmNorm * 16, now, 0.05);
    n.lfoGain.gain.setTargetAtTime((1 - rpmNorm * 0.8) * 0.028, now, 0.05);

    // Smooth, warm low-pass filter (mellow cruise, soft sporty tone under load)
    const cutoff = 135 + rpmNorm * 580 + load * (200 + rpmNorm * 420);
    n.engLP.frequency.setTargetAtTime(cutoff, now, 0.04);
    n.engFormant.frequency.setTargetAtTime(125 + rpmNorm * 240, now, 0.05);

    // Calm engine volume envelope
    const shiftDip = state.shiftTimer > 0 ? 0.72 : 1.0;
    const engVol = (0.11 + rpmNorm * 0.075 + load * 0.075) * shiftDip;
    n.engOut.gain.setTargetAtTime(engVol, now, 0.035);

    // Gentle intake air sound under throttle
    n.intakeFilt.frequency.setTargetAtTime(320 + rpmNorm * 780, now, 0.05);
    n.intakeGain.gain.setTargetAtTime(load * (0.006 + rpmNorm * 0.022), now, 0.05);

    // Very subtle turbo spool
    const boost = clamp(state.turboBoost, 0, 1);
    n.turboOsc.frequency.setTargetAtTime(1200 + boost * 1900 + rpmNorm * 450, now, 0.06);
    n.turboGain.gain.setTargetAtTime(boost * 0.008 * (0.3 + load * 0.7), now, 0.06);

    // Softened tire screech vs grass/dirt slide
    const slip = clamp(state.tireSlip, 0, 1);
    const speedNorm = clamp(state.speedKmh / 140, 0, 1.5);
    const isOffroad = state.surface === 'grass';
    const isWet = state.isWet;

    if (isOffroad) {
      n.skidGain.gain.setTargetAtTime(0.0, now, 0.06);
      n.dirtBP.frequency.setTargetAtTime(300 + speedNorm * 320, now, 0.06);
      n.dirtGain.gain.setTargetAtTime(slip * 0.08 + speedNorm * 0.02, now, 0.05);
    } else {
      const screech = slip > 0.24 ? clamp((slip - 0.24) / 0.68, 0, 1) : 0;
      const wetFactor = isWet ? 0.45 : 1.0;
      n.skidBP1.frequency.setTargetAtTime(860 + screech * 260 + speedNorm * 140, now, 0.05);
      n.skidBP2.frequency.setTargetAtTime(1750 + screech * 380, now, 0.05);
      n.skidGain.gain.setTargetAtTime(screech * 0.065 * wetFactor, now, 0.045);
      n.dirtBP.frequency.setTargetAtTime(isWet ? 1200 : 380, now, 0.06);
      n.dirtGain.gain.setTargetAtTime(isWet ? clamp(speedNorm * 0.045 + slip * 0.035, 0, 0.08) : 0.0, now, 0.06);
    }

    // Soft cabin road roll + wind rush
    n.roadFilt.frequency.setTargetAtTime(120 + speedNorm * 360, now, 0.07);
    n.roadGain.gain.setTargetAtTime(clamp(speedNorm * 0.045, 0, 0.065), now, 0.07);
  }
}

// ============================================================================
// 2. SCULPTED 3D GT SPORTS COUPE + WHEELS + LIGHTS + SKIDMARKS + SMOKE
// ============================================================================
export function buildSportsCarMesh(scene, opts = {}) {
  const remote = !!opts.remote;
  const root = new THREE.Group();
  root.visible = false;

  // Pivot for suspension pitch/roll/heave
  const bodyPivot = new THREE.Group();
  bodyPivot.rotation.order = 'YXZ';
  root.add(bodyPivot);

  // Materials
  const paintMat = new THREE.MeshStandardMaterial({
    color: 0xe11d48, // Forza crimson-red metallic
    roughness: 0.20,
    metalness: 0.65,
  });
  const carbonMat = new THREE.MeshStandardMaterial({
    color: 0x161b22,
    roughness: 0.42,
    metalness: 0.35,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.08,
    metalness: 0.85,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x222934,
    roughness: 0.55,
    metalness: 0.4,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xd8e0ea,
    roughness: 0.25,
    metalness: 0.82,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x181a1e,
    roughness: 0.86,
    metalness: 0.05,
  });
  const caliperMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.35,
    metalness: 0.5,
  });
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: new THREE.Color(0xfff6e5),
    emissiveIntensity: 1.4,
    roughness: 0.1,
  });
  const tailMat = new THREE.MeshStandardMaterial({
    color: 0x991111,
    emissive: new THREE.Color(0xff1818),
    emissiveIntensity: 0.7,
    roughness: 0.2,
  });
  const revMat = new THREE.MeshStandardMaterial({
    color: 0xdbeafe,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.0,
    roughness: 0.2,
  });
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xffaa33,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });

  // --- LOWER CHASSIS & SIDE SKIRTS (nose points -Z, length ~4.55m, width ~1.96m) ---
  const addBox = (w, h, d, x, y, z, mat, rx = 0, ry = 0, rz = 0, cast = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    if (rx) m.rotation.x = rx;
    if (ry) m.rotation.y = ry;
    if (rz) m.rotation.z = rz;
    m.castShadow = cast;
    m.receiveShadow = true;
    bodyPivot.add(m);
    return m;
  };

  // Main sculpted lower body
  addBox(1.92, 0.46, 4.38, 0, 0.54, 0.0, paintMat);
  // Wide rear haunches (GT fenders)
  addBox(2.02, 0.42, 1.55, 0, 0.58, 1.12, paintMat);
  // Front fenders
  addBox(1.98, 0.38, 1.38, 0, 0.55, -1.25, paintMat);
  // Sloped hood
  addBox(1.56, 0.14, 1.55, 0, 0.80, -1.16, paintMat, 0.075);
  // Carbon hood vent
  addBox(0.62, 0.04, 0.42, 0, 0.88, -1.15, carbonMat, 0.075, 0, 0, false);

  // Carbon front splitter & side skirts & rear diffuser
  addBox(1.96, 0.08, 0.38, 0, 0.27, -2.18, carbonMat);
  addBox(1.98, 0.08, 2.55, 0, 0.27, 0.0, carbonMat);
  addBox(1.88, 0.22, 0.30, 0, 0.32, 2.14, carbonMat);
  // Front intake grille
  addBox(1.52, 0.22, 0.08, 0, 0.41, -2.20, carbonMat, 0, 0, 0, false);

  // The roof is shorter than the belt line. The four panes are separate
  // so the driver's view never sits inside a solid tinted box.
  addBox(1.51,.074,1.51,0,1.486,.18,paintMat);
  addBox(1.50,.038,1.5,0,1.437,.18,carbonMat);
  const interiorMat = new THREE.MeshStandardMaterial({ color: 0x252a33, roughness: 0.88, metalness: 0.05 });
  addBox(1.5,.016,1.32,0,.776,-.012,interiorMat);
  const glazing=[
    addBox(1.47,.038,1.01,0,1.146,-.965,glassMat,-.67),
    addBox(1.47,.038,1.05,0,1.145,1.325,glassMat,.63)
  ];
  for(const side of [-1,1]){
    glazing.push(addBox(.032,.609,1.51,side*.743,1.14,.18,glassMat));
    addBox(.072,.072,1.027,side*.73,1.146,-.965,paintMat,-.67);
    addBox(.076,.076,1.062,side*.73,1.145,1.325,paintMat,.63);
    addBox(.072,.66,.074,side*.747,1.14,.37,trimMat);
    addBox(.145,.24,2.77,side*.8,.763,.1,paintMat);
    addBox(.52,.46,.17,side*.39,.95,.56,carbonMat,-.16);
  }
  addBox(1.51,.22,.52,0,.828,-.86,carbonMat);
  addBox(1.42,.045,.045,0,.931,-.623,trimMat);
  addBox(.415,.15,.044,-.36,.976,-.72,carbonMat);
  for(let i=0;i<11;i++)addBox(.015,.036,.012,-.52+i*.032,.995,-.691,i<9?headMat:tailMat);
  const wheelMount=new THREE.Group();
  wheelMount.position.set(-.365,.965,-.375);
  wheelMount.rotation.x=-.22;
  const colGeo=new THREE.CylinderGeometry(.032,.038,.28,12);
  const column=new THREE.Mesh(colGeo,interiorMat);
  column.rotation.x=Math.PI/2;
  column.position.set(0,0,-.14);
  wheelMount.add(column);
  const wheel=new THREE.Group();
  const rim=new THREE.Mesh(new THREE.TorusGeometry(.155,.018,8,32),trimMat);
  wheel.add(rim);
  for(const a of [0,Math.PI,Math.PI*1.5]){
    const spoke=new THREE.Mesh(new THREE.BoxGeometry(.16,.031,.025),rimMat);
    spoke.rotation.z=a;spoke.position.set(.08*Math.cos(a),.08*Math.sin(a),0);
    wheel.add(spoke);
  }
  wheel.add(new THREE.Mesh(new THREE.BoxGeometry(.115,.088,.048),carbonMat));
  const skinMat=new THREE.MeshStandardMaterial({color:0xd8a484,roughness:.78,metalness:.02});
  const sleeveMat=new THREE.MeshStandardMaterial({color:0x263142,roughness:.88,metalness:.04});
  const hands=new THREE.Group();
  for(const side of [-1,1]){
    const hand=new THREE.Group();
    hand.position.set(side*.152,.012,.012);
    const palm=new THREE.Mesh(new THREE.BoxGeometry(.046,.068,.052),skinMat);
    hand.add(palm);
    const fingers=new THREE.Mesh(new THREE.BoxGeometry(.036,.056,.028),skinMat);
    fingers.position.set(-side*.012,0,-.024);
    hand.add(fingers);
    const thumb=new THREE.Mesh(new THREE.BoxGeometry(.038,.022,.022),skinMat);
    thumb.position.set(-side*.026,.022,.018);
    hand.add(thumb);
    const wrist=new THREE.Mesh(new THREE.BoxGeometry(.044,.046,.055),skinMat);
    wrist.position.set(side*.012,-.014,.052);
    hand.add(wrist);
    const sleeve=new THREE.Mesh(new THREE.BoxGeometry(.066,.068,.28),sleeveMat);
    sleeve.position.set(side*.045,-.055,.195);
    sleeve.rotation.set(.26,-side*.22,0);
    hand.add(sleeve);
    hands.add(hand);
  }
  hands.visible=false;
  wheel.add(hands);
  wheelMount.add(wheel);
  bodyPivot.add(wheelMount);

  // Side mirrors
  addBox(0.22, 0.11, 0.16, -1.04, 0.88, -0.52, paintMat);
  addBox(0.22, 0.11, 0.16, 1.04, 0.88, -0.52, paintMat);

  // Alternate rear bodywork on the same wheelbase and collision envelope.
  const gt=[
    addBox(1.82,.06,.28,0,1.08,2.04,carbonMat,-.10),
    ...[-1,1].map(side=>addBox(.06,.26,.18,side*.62,.93,2.02,carbonMat))
  ];
  const estate=[
    addBox(1.52,.075,1.03,0,1.486,1.45,paintMat),
    addBox(1.55,.65,.055,0,1.12,1.94,glassMat,.1),
    addBox(1.66,.25,.18,0,.81,1.95,paintMat)
  ];
  const saloon=[addBox(1.77,.18,.72,0,.822,1.78,paintMat)];
  for(const side of [-1,1]){
    estate.push(addBox(.054,.6,.96,side*.74,1.14,1.44,glassMat),
      addBox(.1,.68,.13,side*.734,1.14,1.91,paintMat,.11),
      addBox(.1,.17,1.12,side*.755,.83,1.46,paintMat),
      addBox(.065,.065,2.06,side*.594,1.557,.71,trimMat));
    saloon.push(addBox(.056,.57,.12,side*.736,1.12,1.05,paintMat));
  }
  function bodyStyle(style,cockpit){
    for(const obj of gt)obj.visible=style==='gt';
    for(const obj of estate)obj.visible=style==='estate';
    for(const obj of saloon)obj.visible=style==='saloon';
    for(const [i,pane] of glazing.entries())pane.visible=!cockpit&&(i!==1||style!=='estate');
    hands.visible=!!cockpit;
  }
  bodyStyle('gt',false);

  // Headlights (sleek angled LEDs)
  addBox(0.42, 0.10, 0.14, -0.68, 0.65, -2.16, headMat, 0, 0.14, 0, false);
  addBox(0.42, 0.10, 0.14, 0.68, 0.65, -2.16, headMat, 0, -0.14, 0, false);

  // Taillights (full-width GT lightbar + clusters)
  addBox(1.72, 0.09, 0.08, 0, 0.68, 2.20, tailMat, 0, 0, 0, false);
  // Reverse lights
  addBox(0.22, 0.07, 0.06, -0.42, 0.56, 2.21, revMat, 0, 0, 0, false);
  addBox(0.22, 0.07, 0.06, 0.42, 0.56, 2.21, revMat, 0, 0, 0, false);

  // Belts, reflectors and keyed trim remain readable from the chase camera.
  addBox(1.59, .05, .09, 0, .795, 2.163, trimMat);
  addBox(.585, .161, .034, 0, .486, 2.203, trimMat);
  addBox(.51, .119, .04, 0, .491, 2.216, rimMat);
  for (const sign of [-1, 1]) {
    addBox(.076, .046, .044, sign*.1, .49, 2.224, trimMat);
    addBox(.164, .058, .042, sign*.796, .416, 2.206, tailMat);
    addBox(.064, .14, .28, sign*.84, .277, 2.204, trimMat);
    addBox(.034, .066, .236, sign*.958, .695, .24, rimMat);
    addBox(.058, .07, 2.465, sign*.993, .339, .0, trimMat);
    addBox(.04, .293, .066, sign*.75, 1.03, .256, trimMat);
    addBox(.112, .085, 1.012, sign*.703, 1.025, 1.117, paintMat, -.4);
  }
  // Dual exhaust tips + backfire flame cones
  const exGeo = new THREE.CylinderGeometry(0.065, 0.065, 0.22, 12);
  exGeo.rotateX(Math.PI / 2);
  const flameGeo = new THREE.ConeGeometry(0.09, 0.55, 8);
  flameGeo.rotateX(Math.PI / 2);
  const flames = [];
  for (const sx of [-0.56, 0.56]) {
    const tip = new THREE.Mesh(exGeo, rimMat);
    tip.position.set(sx, 0.30, 2.24);
    bodyPivot.add(tip);
    const fl = new THREE.Mesh(flameGeo, flameMat);
    fl.position.set(sx, 0.30, 2.52);
    bodyPivot.add(fl);
    flames.push(fl);
  }

  // Real projected headlights (SpotLights)
  let headLightL = null;
  let headLightR = null;
  if (!remote) {
    headLightL = new THREE.SpotLight(0xfff5e0, 0, 62, Math.PI * 0.24, 0.55, 1.4);
    headLightL.position.set(-0.68, 0.66, -2.18);
    const headTgtL = new THREE.Object3D();
    headTgtL.position.set(-0.8, 0.1, -24);
    bodyPivot.add(headLightL, headTgtL);
    headLightL.target = headTgtL;

    headLightR = new THREE.SpotLight(0xfff5e0, 0, 62, Math.PI * 0.24, 0.55, 1.4);
    headLightR.position.set(0.68, 0.66, -2.18);
    const headTgtR = new THREE.Object3D();
    headTgtR.position.set(0.8, 0.1, -24);
    bodyPivot.add(headLightR, headTgtR);
    headLightR.target = headTgtR;
  }

  // --- 4 ARTICULATED WHEELS (FL, FR, RL, RR) ---
  const wheelRadius = 0.35;
  const wheelWidth = 0.29;
  const tireGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 20);
  tireGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(wheelRadius * 0.68, wheelRadius * 0.68, wheelWidth + 0.015, 14);
  rimGeo.rotateZ(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(wheelWidth + 0.025, wheelRadius * 1.24, 0.055);
  const calGeo = new THREE.BoxGeometry(0.14, 0.22, 0.14);

  const wheelDefs = [
    { name: 'FL', x: -0.94, z: -1.38, front: true },
    { name: 'FR', x:  0.94, z: -1.38, front: true },
    { name: 'RL', x: -0.96, z:  1.34, front: false },
    { name: 'RR', x:  0.96, z:  1.34, front: false },
  ];
  const wheels = [];
  for (const wd of wheelDefs) {
    const steerGroup = new THREE.Group();
    steerGroup.position.set(wd.x, wheelRadius, wd.z);
    root.add(steerGroup);

    // Brake caliper stays non-spinning inside steerGroup
    const cal = new THREE.Mesh(calGeo, caliperMat);
    cal.position.set(wd.x < 0 ? 0.05 : -0.05, 0.02, wd.front ? 0.14 : -0.14);
    steerGroup.add(cal);

    const spinGroup = new THREE.Group();
    steerGroup.add(spinGroup);

    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.castShadow = true;
    tire.receiveShadow = true;
    spinGroup.add(tire);

    const rim = new THREE.Mesh(rimGeo, rimMat);
    spinGroup.add(rim);

    // 5-spoke visual rotation cue
    for (let s = 0; s < 3; s++) {
      const sp = new THREE.Mesh(spokeGeo, trimMat);
      sp.rotation.x = (s * Math.PI) / 3;
      spinGroup.add(sp);
    }

    wheels.push({ ...wd, steerGroup, spinGroup, baseY: wheelRadius });
  }

  scene.add(root);

  // --- TIRE SMOKE & DIRT PARTICLE POOL ---
  let spawnSmoke = () => {};
  let updateSmoke = () => {};
  let addSkidMark = () => {};
  if (!remote) {
    const SMOKE_N = 90;
    const smokePositions = new Float32Array(SMOKE_N * 3);
    const smokeLife = new Float32Array(SMOKE_N);
    const smokeVel = new Float32Array(SMOKE_N * 3);
    for (let i = 0; i < SMOKE_N; i++) {
      smokePositions[i * 3 + 1] = -9999;
      smokeLife[i] = 0;
    }
    const smokeGeo = new THREE.BufferGeometry();
    smokeGeo.setAttribute('position', new THREE.BufferAttribute(smokePositions, 3));
    const smokeMat = new THREE.PointsMaterial({
      color: 0xdce4ee,
      size: 1.55,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const smokePoints = new THREE.Points(smokeGeo, smokeMat);
    smokePoints.frustumCulled = false;
    scene.add(smokePoints);
    let smokeCursor = 0;

    spawnSmoke = function spawnSmoke(wx, wy, wz, vx, vy, vz, isDirt) {
      const i = smokeCursor;
      smokeCursor = (smokeCursor + 1) % SMOKE_N;
      smokePositions[i * 3] = wx + (Math.random() - 0.5) * 0.25;
      smokePositions[i * 3 + 1] = wy + 0.15;
      smokePositions[i * 3 + 2] = wz + (Math.random() - 0.5) * 0.25;
      smokeVel[i * 3] = vx * 0.25 + (Math.random() - 0.5) * 1.1;
      smokeVel[i * 3 + 1] = 0.8 + Math.random() * 0.9;
      smokeVel[i * 3 + 2] = vz * 0.25 + (Math.random() - 0.5) * 1.1;
      smokeLife[i] = 0.85 + Math.random() * 0.45;
      smokeMat.color.setHex(isDirt ? 0x9c8b70 : 0xdce4ee);
    };

    updateSmoke = function updateSmoke(dt) {
      let dirty = false;
      for (let i = 0; i < SMOKE_N; i++) {
        if (smokeLife[i] > 0) {
          smokeLife[i] -= dt;
          smokePositions[i * 3] += smokeVel[i * 3] * dt;
          smokePositions[i * 3 + 1] += smokeVel[i * 3 + 1] * dt;
          smokePositions[i * 3 + 2] += smokeVel[i * 3 + 2] * dt;
          smokeVel[i * 3] *= Math.exp(-dt * 2.2);
          smokeVel[i * 3 + 2] *= Math.exp(-dt * 2.2);
          if (smokeLife[i] <= 0) smokePositions[i * 3 + 1] = -9999;
          dirty = true;
        }
      }
      if (dirty) smokeGeo.attributes.position.needsUpdate = true;
    };

    // --- ROAD SKIDMARK POOL (Instanced dark tire quads) ---
    const MAX_SKIDS = 420;
    const skidGeo = new THREE.PlaneGeometry(0.28, 0.85);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      color: 0x0d0f12,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const skidMesh = new THREE.InstancedMesh(skidGeo, skidMat, MAX_SKIDS);
    skidMesh.frustumCulled = false;
    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_SKIDS; i++) skidMesh.setMatrixAt(i, zeroMat);
    skidMesh.instanceMatrix.needsUpdate = true;
    scene.add(skidMesh);
    let skidCursor = 0;
    const _skidDummy = new THREE.Object3D();

    addSkidMark = function addSkidMark(wx, wy, wz, yaw, len = 0.85) {
      _skidDummy.position.set(wx, wy + 0.04, wz);
      _skidDummy.rotation.set(0, yaw, 0);
      _skidDummy.scale.set(1, 1, clamp(len / 0.85, 0.5, 2.2));
      _skidDummy.updateMatrix();
      skidMesh.setMatrixAt(skidCursor, _skidDummy.matrix);
      skidCursor = (skidCursor + 1) % MAX_SKIDS;
      skidMesh.instanceMatrix.needsUpdate = true;
    };
  }

  return {
    root,
    bodyPivot,bodyStyle,wheel,
    wheels,
    wheelRadius,
    paintMat,
    headMat,
    tailMat,
    revMat,
    flameMat,
    headLightL,
    headLightR,
    spawnSmoke,
    updateSmoke,
    addSkidMark,
  };
}

// ============================================================================
// 3. FORZA HORIZON DRIVING CONTROLLER (PHYSICS + CAMERA + AUDIO + VISUALS)
// ============================================================================
export function createForzaCarSystem(deps) {
  const {
    scene,
    camera,
    getGroundHeight,
    controls={},
    detectSurface,
    resolveCollisions,
    getWeather,
    getAudioCtx,
    isAudioEnabled,
    onImpactShake,
  } = deps;

  const mesh = buildSportsCarMesh(scene);
  deps.prepareCar?.(mesh.root);
  const audio = new CarAudioEngine();

  // Car presets: SPORT (balanced AWD-biased GT) & DRIFT (tail-happy RWD)
  const PRESETS = {
    sport: {
      name: 'SPORT GT',
      color: 0xe11d48,
      enginePower: 1.0,
      rearGrip: 1.13,
      frontGrip: 1.15,
      driftAssist: 0.72,
      awdFrontBias: 0.37,
      maxSteerLow: 0.626,
      maxSteerHigh: 0.135,
    },
    drift: {
      name: 'DRIFT SPEC',
      color: 0x0284c7,
      enginePower: 1.12,
      rearGrip: 0.78,
      frontGrip: 1.18,
      driftAssist: 0.86,
      awdFrontBias: 0.0, // Pure RWD!
      maxSteerLow: 0.64,
      maxSteerHigh: 0.19,
    },
  };

  // 6-speed sports gearbox ratios
  const GEAR_RATIOS = [-3.1, 0, 3.35, 2.28, 1.66, 1.28, 1.02, 0.82]; // index 0=R, 1=N, 2..7 = 1..6
  const FINAL_DRIVE = 3.65;
  const IDLE_RPM = 880;
  const REDLINE_RPM = 7800;

  // Selectable city/highway speed limiter (km/h, 0 = unlimited)
  const SPEED_LIMITS = [20, 40, 60, 90, 110, 140, 0];

  const state = {
    active: false,
    spawned: false,
    presetKey: 'sport',
    speedLimitIdx: 3, // Default: 90 km/h (comfortable, controllable city cruising)
    pos: new THREE.Vector3(14, 2, 96),
    vel: new THREE.Vector3(0, 0, 0),
    yaw: 0,
    yawRate: 0,
    steerAngle: 0,
    steerInputSmooth: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    boost: false,
    gear: 2, // 2 = 1st gear
    rpm: IDLE_RPM,
    shiftTimer: 0,
    reverseHoldTimer: 0,
    turboBoost: 0,
    prevThrottle: 0,
    backfireTimer: 0,

    // Telemetry
    speedMs: 0,
    speedKmh: 0,
    vLong: 0,
    vLat: 0,
    tireSlip: 0,
    driftAngleDeg: 0,
    surface: 'asphalt',
    isWet: false,

    // Suspension & weight transfer
    pitchDyn: 0,
    pitchVel: 0,
    rollDyn: 0,
    rollVel: 0,
    groundPitch: 0,
    groundRoll: 0,
    heaveDyn: 0,
    wheelSpin: 0,
    headlightsOn: false,

    // Camera state
    camView: 0, // 0: Chase Near, 1: Chase Far, 2: Cockpit, 3: Bumper
    camPos: new THREE.Vector3(),
    camTarget: new THREE.Vector3(),
    camOrbitYaw: 0,
    camOrbitPitch: 0.08, // Persistent user height/pitch (never auto-resets!)
    camDistScale: 1.0,   // Persistent user zoom distance (wheel closer/farther!)
    camOrbitIdle: 0,
    camShake: 0,
    camFov: 70,
    camLagZ: 0,

    // Skidmark accumulator
    skidAccum: 0,
    smokeAccum: 0,
  };

  const CAM_VIEWS = ['Погоня (близко)', 'Погоня (далеко)', 'В салоне', 'Бампер'];

  function getPreset() {
    return PRESETS[state.presetKey];
  }

  function setPreset(key) {
    if (!PRESETS[key]) return;
    state.presetKey = key;
    mesh.paintMat.color.setHex(PRESETS[key].color);
  }

  function togglePreset() {
    setPreset(state.presetKey === 'sport' ? 'drift' : 'sport');
    return getPreset().name;
  }

  function cycleSpeedLimit() {
    state.speedLimitIdx = (state.speedLimitIdx + 1) % SPEED_LIMITS.length;
    const lim = SPEED_LIMITS[state.speedLimitIdx];
    return lim > 0 ? `${lim} км/ч` : 'Без лимита';
  }

  function cycleCameraView() {
    state.camView = (state.camView + 1) % CAM_VIEWS.length;
    state.camOrbitYaw = 0;
    return CAM_VIEWS[state.camView];
  }

  function resetCameraAngle() {
    state.camOrbitYaw = 0;
  }

  function onMouseWheel(deltaY) {
    if (!state.active) return null;
    const factor = deltaY > 0 ? 1.12 : (1 / 1.12);
    state.camDistScale = clamp(state.camDistScale * factor, 0.55, 2.8);
    const baseDist = state.camView === 1 ? 8.2 : 6.1;
    return (baseDist * state.camDistScale).toFixed(1);
  }

  function setHeadlights(on) {
    state.headlightsOn = !!on;
    const inten = state.headlightsOn ? 65.0 : 0.0;
    mesh.headLightL.intensity = inten;
    mesh.headLightR.intensity = inten;
    mesh.headMat.emissiveIntensity = state.headlightsOn ? 3.2 : 1.1;
  }

  function spawnAt(x, z, yaw = 0, resetVelocity = true) {
    const gz = getGroundHeight(x, -z, 120);
    state.pos.set(x, gz, z);
    state.yaw = yaw;
    if (resetVelocity) {
      state.vel.set(0, 0, 0);
      state.speedMs = state.speedKmh = 0;
      state.yawRate = 0;
      state.steerAngle = 0;
      state.steerInputSmooth = 0;
      state.gear = 2;
      state.rpm = IDLE_RPM;
      state.pitchDyn = 0;
      state.rollDyn = 0;
    }
    // Push out of any building at spawn point
    const tmp = state.pos.clone();
    tmp.y += 1.0;
    resolveCollisions(tmp, 2.2);
    state.pos.x = tmp.x;
    state.pos.z = tmp.z;
    state.pos.y = getGroundHeight(state.pos.x, -state.pos.z, state.pos.y + 2.0);

    state.spawned = true;
    mesh.root.visible = true;
    mesh.root.position.copy(state.pos);
    mesh.root.rotation.set(0, state.yaw, 0);

    // Snap camera immediately behind car
    const fwdX = -Math.sin(state.yaw);
    const fwdZ = -Math.cos(state.yaw);
    state.camPos.set(state.pos.x - fwdX * 7.2, state.pos.y + 2.6, state.pos.z - fwdZ * 7.2);
    state.camTarget.set(state.pos.x + fwdX * 4.0, state.pos.y + 1.15, state.pos.z + fwdZ * 4.0);
    state.camOrbitYaw = 0;
    state.camOrbitPitch = 0;
  }

  function enter(x, z, yaw) {
    // If car isn't spawned yet or is > 22m away, summon it right where the player is
    const dist = state.spawned ? Math.hypot(state.pos.x - x, state.pos.z - z) : 999;
    if (!state.spawned || dist > 22) {
      spawnAt(x, z, yaw, true);
    }
    state.active = true;
    mesh.root.visible = true;
    const weather = getWeather();
    if (weather === 'evening' || weather === 'rain') setHeadlights(true);
    if (isAudioEnabled()) {
      audio.start(getAudioCtx());
      audio.setMuted(false);
      audio.fadeIn();
    }
  }

  function exit() {
    mesh.bodyStyle(controls.carStyle||'gt',false);
    state.active = false;
    // Leaving the car parks it in place. Do not let an unoccupied car coast
    // through walls or across an unloaded part of the map.
    state.vel.set(0,0,0);
    state.speedMs = state.speedKmh = state.yawRate = 0;
    state.throttle = 0;
    state.brake = 0;
    state.handbrake = false;
    audio.fadeOut();
  }

  function setAudioMuted(muted) {
    audio.setMuted(muted);
  }

  function onMouseLook(dx, dy) {
    if (!state.active) return;
    state.camOrbitYaw = clamp(state.camOrbitYaw - dx * 0.0028, -Math.PI, Math.PI);
    state.camOrbitPitch = clamp(state.camOrbitPitch + dy * 0.0026, -0.14, 1.05);
    state.camOrbitIdle = 0;
  }

  function resetOnRoad() {
    if (!state.spawned) return;
    spawnAt(state.pos.x, state.pos.z, state.yaw, true);
  }

  // Torque curve normalized 0..1 as a function of RPM
  function engineTorqueCurve(rpm) {
    const t = clamp((rpm - IDLE_RPM) / (REDLINE_RPM - IDLE_RPM), 0, 1);
    // Broad meaty sports torque curve: strong low-mid grunt, peaks at 65% RPM, tapers gently near redline
    return 0.58 + 0.48 * Math.sin(t * Math.PI * 0.86) - 0.14 * Math.pow(t, 4);
  }

  // Fixed-timestep physics step (120 Hz)
  function stepPhysics(dt, input) {
    const preset = getPreset();
    const weather = getWeather();
    const isWet = weather === 'rain';
    state.isWet = isWet;

    const fwdX = -Math.sin(state.yaw);
    const fwdZ = -Math.cos(state.yaw);
    const rightX = Math.cos(state.yaw);
    const rightZ = -Math.sin(state.yaw);

    // Local velocity components
    let vLong = state.vel.x * fwdX + state.vel.z * fwdZ;
    let vLat = state.vel.x * rightX + state.vel.z * rightZ;
    const absSpeed = Math.hypot(vLong, vLat);
    const speedKmh = absSpeed * 3.6;

    // Surface grip & rolling resistance
    const surf = state.surface;
    let surfGrip = 1.08;
    let rollDrag = 0.22;
    if (surf === 'paving') { surfGrip = 0.96; rollDrag = 0.28; }
    else if (surf === 'grass') { surfGrip = 0.68; rollDrag = 0.72; }
    if (isWet && surf !== 'grass') surfGrip *= 0.84;

    // --- THROTTLE / BRAKE / SMART REVERSE (Forza-style) ---
    let rawAccel = input.accel ? 1 : 0;
    let rawBrake = input.brake ? 1 : 0;
    const handbrake = !!input.handbrake;
    const boost = !!input.boost && rawAccel > 0 && state.gear >= 2;
    state.handbrake = handbrake;
    state.boost = boost;

    let throttle = 0;
    let brake = 0;

    if (state.gear === 0) {
      // Currently in Reverse
      if (rawAccel && vLong > -1.2) {
        // Shift back to 1st smoothly
        state.gear = 2;
        state.shiftTimer = 0.10;
        throttle = rawAccel;
      } else if (rawAccel) {
        brake = 1.0;
      } else {
        throttle = rawBrake;
      }
    } else {
      // Forward gears
      if (rawBrake && vLong < 0.8 && absSpeed < 1.8) {
        state.reverseHoldTimer += dt;
        if (state.reverseHoldTimer > 0.22) {
          state.gear = 0; // Engage Reverse
          state.shiftTimer = 0.12;
          throttle = rawBrake;
        } else {
          brake = 1.0;
        }
      } else {
        state.reverseHoldTimer = 0;
        throttle = rawAccel;
        brake = rawBrake;
      }
    }

    state.throttle = smoothExp(state.throttle, throttle * (controls.accel ?? 1), throttle ? 5.8 : 10, dt);
    state.brake = smoothExp(state.brake, brake, 18, dt);

    // Turbo spool & BOV trigger on throttle lift at high boost
    const targetBoost = (state.throttle > 0.45 && state.rpm > 2800)
      ? clamp((state.rpm - 2600) / 4200, 0, 1) * (boost ? 1.2 : 1.0)
      : 0;
    if (state.prevThrottle > 0.65 && state.throttle < 0.25 && state.turboBoost > 0.48) {
      audio.playTurboBov(state.turboBoost);
      if (state.rpm > 4500) {
        audio.playExhaustPop(0.7);
        state.backfireTimer = 0.08;
      }
    }
    state.turboBoost = smoothExp(state.turboBoost, targetBoost, targetBoost > state.turboBoost ? 3.8 : 7.5, dt);
    state.prevThrottle = state.throttle;

    // --- 6-SPEED AUTOMATIC TRANSMISSION & RPM ---
    if (state.shiftTimer > 0) state.shiftTimer = Math.max(0, state.shiftTimer - dt);
    if (state.backfireTimer > 0) state.backfireTimer = Math.max(0, state.backfireTimer - dt);

    const gearRatio = Math.abs(GEAR_RATIOS[state.gear]);
    const wheelRpm = (Math.abs(vLong) / (2 * Math.PI * mesh.wheelRadius)) * 60;
    const coupledRpm = wheelRpm * gearRatio * FINAL_DRIVE;

    // Slipping clutch at launch / handbrake revving
    const targetRpm = handbrake
      ? lerp(IDLE_RPM, 6200, state.throttle)
      : Math.max(IDLE_RPM + state.throttle * 1450, coupledRpm * (1 + state.tireSlip * 0.22));
    state.rpm = smoothExp(state.rpm, clamp(targetRpm, IDLE_RPM, REDLINE_RPM + 150), 14, dt);

    // Auto upshift / downshift
    if (state.gear >= 2 && state.shiftTimer <= 0) {
      if (state.rpm > 7250 && state.gear < 7 && state.throttle > 0.2) {
        state.gear++;
        state.shiftTimer = 0.11;
        state.pitchVel += 0.45; // crisp shift kick!
        audio.playExhaustPop(0.95);
        state.backfireTimer = 0.095;
      } else if (state.rpm < 2450 && state.gear > 2) {
        state.gear--;
        state.shiftTimer = 0.09;
      }
    }

    // --- SPEED-SENSITIVE PROGRESSIVE STEERING + COUNTER-STEER ASSIST ---
    const rawSteer = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    // Smooth rise (snappy but never instant twitch) & faster recenter
    const steerRate = rawSteer !== 0
      ? lerp(8.5, 4.4, clamp(speedKmh / 160, 0, 1))
      : 11.5;
    state.steerInputSmooth = smoothExp(state.steerInputSmooth, rawSteer, steerRate * (rawSteer ? controls.steering ?? 1 : 1), dt);

    // Progressive max steering angle shrinks smoothly with speed
    const speedFactor = clamp(speedKmh / 155, 0, 1);
    const maxSteer = lerp(preset.maxSteerLow, preset.maxSteerHigh, Math.pow(speedFactor, 0.72));

    // Forza-style drift counter-steer assist: helps catch slides naturally on keyboard!
    let assistSteer = 0;
    if (absSpeed > 5.5 && vLong > 1.0) {
      const slipBody = Math.atan2(vLat, Math.abs(vLong)); // positive when sliding right
      // Counter-steer into the slide gently so slides hold a clean angle instead of spinning out
      assistSteer = clamp(-slipBody * 0.46 * preset.driftAssist, -0.32, 0.32);
    }
    state.steerAngle = clamp(state.steerInputSmooth * maxSteer + assistSteer, -0.68, 0.68);

    // --- LONGITUDINAL DRIVE & BRAKE FORCES ---
    const mass = controls.carStyle==='estate'?1680:controls.carStyle==='saloon'?1550:1480;
    const torqueMul = engineTorqueCurve(state.rpm) * preset.enginePower * (boost ? 1.38 : 1.0);
    const shiftCut = state.shiftTimer > 0 ? 0.18 : 1.0;

    let driveForce = 0;
    let limiterDrag = 0;
    const limitKmh = SPEED_LIMITS[state.speedLimitIdx];
    if (state.gear === 0) {
      // Reverse capped smoothly around 38 km/h
      const revCap = clamp(1 - (-vLong / 10.6), 0, 1);
      driveForce = -state.throttle * 7600 * revCap * shiftCut;
    } else if (state.gear >= 2) {
      // Smooth, controllable GT acceleration + soft proportional speed limiter
      const gearForce = 3350 * gearRatio * torqueMul * shiftCut;
      let limScale = 1.0;
      if (limitKmh > 0) {
        const limitMs = limitKmh / 3.6;
        const marginMs = 2.4; // smooth taper over last ~8.5 km/h
        if (vLong >= limitMs) {
          limScale = 0.0;
          limiterDrag = -(vLong - limitMs) * 1400; // gentle governor braking if above limit
        } else if (vLong > limitMs - marginMs) {
          limScale = clamp((limitMs - vLong) / marginMs, 0, 1);
        }
      }
      driveForce = state.throttle * gearForce * limScale;
    }

    // Braking force (ABS-like strong deceleration)
    const brakeForceMag = state.brake * 15500 * surfGrip;
    let brakeForce = 0;
    if (Math.abs(vLong) > 0.15) {
      brakeForce = -Math.sign(vLong) * brakeForceMag;
    } else if (state.brake > 0.1) {
      vLong *= 0.8;
    }

    // Handbrake locks rear wheels -> strong longitudinal drag + breaks rear lateral grip!
    const hbDrag = handbrake ? -Math.sign(vLong || 1) * Math.min(Math.abs(vLong) * 900, 6200) : 0;

    // Aerodynamic drag + rolling resistance
    const aeroDrag = -0.44 * vLong * Math.abs(vLong);
    const rolling = -vLong * rollDrag * 95;
    const engineBrake = (state.throttle < 0.05 && state.gear >= 2) ? -Math.sign(vLong) * Math.min(Math.abs(vLong) * 65, 950) : 0;

    const totalLongForce = driveForce + brakeForce + hbDrag + limiterDrag + aeroDrag + rolling + engineBrake;
    const axLong = totalLongForce / mass;

    // --- PACEJKA-INSPIRED FRONT & REAR LATERAL TIRE MODEL ---
    const lf = 1.36; // CG to front axle (m)
    const lr = 1.32; // CG to rear axle (m)
    const Iz = 2350; // Yaw moment of inertia

    // Dynamic weight transfer (shifts load rearwards on accel, forwards on brake)
    const weightShift = clamp(axLong * 0.016, -0.18, 0.18);
    const loadF = mass * 9.81 * (0.50 - weightShift);
    const loadR = mass * 9.81 * (0.50 + weightShift);

    // Slip angles at front and rear axles
    const vLongSafe = Math.max(Math.abs(vLong), 2.2);
    const signLong = vLong >= -0.05 ? 1 : -1;

    // Note: rightX is +Right, +yawRate turns LEFT (towards -Right), so front axle moves at vLat - yawRate * lf!
    // Wait: let's verify sign!
    // fwd = (-sin(yaw), 0, -cos(yaw)), right = (cos(yaw), 0, -sin(yaw)).
    // d(fwd)/dt = (-cos(yaw), 0, sin(yaw)) * yawRate = -right * yawRate!
    // So a point at +lf*fwd has velocity along +right equal to: vLat - yawRate * lf.
    // And a point at -lr*fwd (rear) has velocity along +right equal to: vLat + yawRate * lr.
    // Steering LEFT (+steerAngle) points front wheels toward -right, so wheel lateral slip is:
    // alphaF = atan2(vLat - yawRate * lf, vLongSafe) + steerAngle * signLong
    const alphaF = Math.atan2(vLat - state.yawRate * lf, vLongSafe) + state.steerAngle * signLong;
    const alphaR = Math.atan2(vLat + state.yawRate * lr, vLongSafe);

    // Peak lateral grip per axle
    const muF = 1.18 * surfGrip * preset.frontGrip;
    // Handbrake & heavy rear throttle reduce rear lateral grip (friction circle -> natural powerslides!)
    const rearPowerOversteer = (preset===PRESETS.sport ? .54 : 1) * state.throttle * (1 - preset.awdFrontBias) * (state.gear <= 3 ? 0.34 : 0.18);
    const muR = 1.16 * surfGrip * preset.rearGrip * (handbrake ? 0.32 : (1.0 - rearPowerOversteer * (Math.abs(state.steerAngle) > 0.08 ? 1.0 : 0.25)));

    // Smooth Pacejka-like saturation: sin(C * atan(B * alpha))
    const pacejka = (alpha, B, C, peak) => -peak * Math.sin(C * Math.atan(B * alpha));

    const fyF = pacejka(alphaF, 6.2, 1.48, muF * loadF);
    const fyR = pacejka(alphaR, 5.8, 1.45, muR * loadR);

    // At very low speed (< 1.5 m/s), blend toward clean kinematic steering so there's zero jitter at standstill
    const lowSpeedBlend = clamp((absSpeed - 0.3) / 2.2, 0, 1);

    // Yaw torque: front lateral force pushes nose right (+fyF) -> decreases yaw (-yawRate),
    // rear lateral force pushes tail right (+fyR) -> increases yaw (+yawRate)
    const yawTorque = (-fyF * lf + fyR * lr);
    const yawDamping = -state.yawRate * (1850 + absSpeed * 120) * (handbrake ? 0.55 : 1.0);

    let newVLong = vLong + (axLong - vLat * state.yawRate * lowSpeedBlend) * dt;
    let newVLat = vLat + ((fyF + fyR) / mass + vLong * state.yawRate) * dt * lowSpeedBlend;
    if (lowSpeedBlend < 1) {
      newVLat *= (1 - (1 - lowSpeedBlend) * 0.35);
    }

    // Yaw rate update (with low-speed kinematic steering)
    const kinYawRate = (vLong / (lf + lr)) * Math.tan(state.steerAngle);
    const dynYawRate = state.yawRate + ((yawTorque + yawDamping) / Iz) * dt;
    state.yawRate = lerp(kinYawRate, dynYawRate, lowSpeedBlend);

    // Ease excessive rear slip without taking steering control away during a handbrake turn.
    if (preset === PRESETS.sport && !handbrake && vLong > 5) {
      const slip = clamp((Math.abs(alphaR) - .073) / .16, 0, 1);
      const target = clamp(kinYawRate, -10.6 * surfGrip / vLong, 10.6 * surfGrip / vLong);
      state.yawRate = smoothExp(state.yawRate, target, 4.2 * slip, dt);
      newVLat *= Math.exp(-1.75 * slip * dt);
    }

    // Prevent infinite micro-creep when stopped and no input
    if (Math.abs(newVLong) < 0.08 && Math.abs(newVLat) < 0.08 && state.throttle < 0.05) {
      newVLong = 0;
      newVLat = 0;
      state.yawRate = 0;
    }

    // Integrate heading & world velocity
    state.yaw += state.yawRate * dt;
    const nFwdX = -Math.sin(state.yaw);
    const nFwdZ = -Math.cos(state.yaw);
    const nRightX = Math.cos(state.yaw);
    const nRightZ = -Math.sin(state.yaw);

    state.vel.x = nFwdX * newVLong + nRightX * newVLat;
    state.vel.z = nFwdZ * newVLong + nRightZ * newVLat;
    state.pos.x += state.vel.x * dt;
    state.pos.z += state.vel.z * dt;

    // --- SMOOTH GLANCING BUILDING COLLISIONS (2-POINT CAPSULE: FRONT + REAR) ---
    const preX = state.pos.x;
    const preZ = state.pos.z;
    const carRadius = 1.18;
    const offsets = [-1.15, 1.15];
    let hitWall = false;
    let pushX = 0, pushZ = 0;

    for (let oi = 0; oi < offsets.length; oi++) {
      const off = offsets[oi];
      const pt = new THREE.Vector3(
        state.pos.x + nFwdX * off,
        state.pos.y + 0.9,
        state.pos.z + nFwdZ * off
      );
      const bx = pt.x, bz = pt.z;
      resolveCollisions(pt, carRadius);
      const dx = pt.x - bx, dz = pt.z - bz;
      if (dx * dx + dz * dz > 1e-6) {
        hitWall = true;
        pushX += dx;
        pushZ += dz;
        state.pos.x += dx;
        state.pos.z += dz;
      }
    }

    if (hitWall) {
      const pLen = Math.hypot(pushX, pushZ) || 1;
      const nx = pushX / pLen, nz = pushZ / pLen;
      const vn = state.vel.x * nx + state.vel.z * nz;
      if (vn < 0) {
        // Glancing slide along wall: remove inward velocity + subtle bounce, preserve tangential slide!
        const impactSpeed = -vn;
        state.vel.x -= (1.18 * vn) * nx;
        state.vel.z -= (1.18 * vn) * nz;
        // Slight friction on scrape
        state.vel.x *= 0.88;
        state.vel.z *= 0.88;
        state.yawRate *= 0.6;
        if (impactSpeed > 2.2) {
          const str = clamp((impactSpeed - 2.0) / 18.0, 0.15, 1.0);
          audio.playImpact(str);
          state.camShake = Math.max(state.camShake, str * 0.19);
          if (onImpactShake) onImpactShake(str);
        }
      }
    }

    // --- TELEMETRY & TIRE SLIP CALCULATION ---
    state.vLong = newVLong;
    state.vLat = newVLat;
    state.speedMs = Math.hypot(newVLong, newVLat);
    state.speedKmh = state.speedMs * 3.6;

    const slipLat = clamp((Math.abs(alphaR) * 1.45 + Math.abs(alphaF) * 0.55) - 0.14, 0, 1);
    const burnoutSlip = (state.throttle > 0.7 && state.gear === 2 && state.speedKmh < 35) ? 0.55 : 0;
    const hbSlip = (handbrake && state.speedMs > 3.5) ? 0.85 : 0;
    const rawSlip = clamp(Math.max(slipLat * clamp(state.speedMs / 6, 0, 1), burnoutSlip, hbSlip), 0, 1);
    state.tireSlip = smoothExp(state.tireSlip, rawSlip, 12, dt);

    state.driftAngleDeg = state.speedMs > 4.0
      ? Math.abs(Math.atan2(newVLat, Math.abs(newVLong)) / DEG2RAD)
      : 0;

    // --- SPRING-DAMPED WEIGHT TRANSFER (PITCH & ROLL) ---
    const targetPitch = clamp(axLong * 0.0052, -0.055, 0.055);
    const latAccel = (fyF + fyR) / mass;
    // Turning left -> body leans right -> negative roll around Z
    const targetRoll = clamp(latAccel * 0.0062, -0.085, 0.085);

    const kP = 42, dP = 8.5;
    state.pitchVel += ((targetPitch - state.pitchDyn) * kP - state.pitchVel * dP) * dt;
    state.pitchDyn += state.pitchVel * dt;

    const kR = 38, dR = 7.8;
    state.rollVel += ((targetRoll - state.rollDyn) * kR - state.rollVel * dR) * dt;
    state.rollDyn += state.rollVel * dt;

    // Wheel spin angle
    state.wheelSpin -= (newVLong / mesh.wheelRadius) * dt;
  }

  function updateVisualsAndTerrain(dt) {
    const fwdX = -Math.sin(state.yaw);
    const fwdZ = -Math.cos(state.yaw);
    const rightX = Math.cos(state.yaw);
    const rightZ = -Math.sin(state.yaw);

    // Sample 4-corner terrain height for smooth slope & bridge alignment!
    const hFL = getGroundHeight(state.pos.x - rightX * 0.94 + fwdX * 1.38, -(state.pos.z - rightZ * 0.94 + fwdZ * 1.38), state.pos.y + 1.5);
    const hFR = getGroundHeight(state.pos.x + rightX * 0.94 + fwdX * 1.38, -(state.pos.z + rightZ * 0.94 + fwdZ * 1.38), state.pos.y + 1.5);
    const hRL = getGroundHeight(state.pos.x - rightX * 0.96 - fwdX * 1.34, -(state.pos.z - rightZ * 0.96 - fwdZ * 1.34), state.pos.y + 1.5);
    const hRR = getGroundHeight(state.pos.x + rightX * 0.96 - fwdX * 1.34, -(state.pos.z + rightZ * 0.96 - fwdZ * 1.34), state.pos.y + 1.5);

    const avgH = (hFL + hFR + hRL + hRR) * 0.25;
    state.pos.y = smoothExp(state.pos.y, avgH, 22, dt);

    const frontH = (hFL + hFR) * 0.5;
    const rearH = (hRL + hRR) * 0.5;
    const leftH = (hFL + hRL) * 0.5;
    const rightH = (hFR + hRR) * 0.5;

    const gPitch = Math.atan2(frontH - rearH, 2.72);
    const gRoll = Math.atan2(rightH - leftH, 1.90);
    state.groundPitch = smoothExp(state.groundPitch, clamp(gPitch, -0.35, 0.35), 14, dt);
    state.groundRoll = smoothExp(state.groundRoll, clamp(gRoll, -0.35, 0.35), 14, dt);

    // Subtle road micro-vibration based on surface & speed
    const roadBump = state.speedMs > 1.5
      ? Math.sin(performance.now() * 0.042) * (state.surface === 'grass' ? 0.018 : (state.surface === 'paving' ? 0.004 : 0.0006)) * clamp(state.speedKmh / 60, 0, 1)
      : 0;

    mesh.root.position.copy(state.pos);
    mesh.root.rotation.order = 'YXZ';
    mesh.root.rotation.set(state.groundPitch, state.yaw, state.groundRoll);

    mesh.bodyPivot.position.y = roadBump;
    mesh.bodyPivot.rotation.set(state.pitchDyn, 0, state.rollDyn);

    // Update 4 wheels (steering + spin + suspension)
    for (let i = 0; i < mesh.wheels.length; i++) {
      const w = mesh.wheels[i];
      w.steerGroup.rotation.y = w.front ? state.steerAngle : 0;
      w.spinGroup.rotation.x = state.wheelSpin;
    }

    // Brake, reverse & backfire lights
    mesh.tailMat.emissiveIntensity = (state.brake > 0.1 || state.handbrake) ? 3.8 : (state.headlightsOn ? 1.4 : 0.65);
    mesh.revMat.emissiveIntensity = (state.gear === 0 && state.active) ? 2.8 : 0.0;
    mesh.flameMat.opacity = state.backfireTimer > 0 ? clamp(state.backfireTimer * 12, 0, 0.95) : 0.0;

    // Skidmarks & Tire Smoke when slipping!
    if (state.active && state.tireSlip > 0.24 && state.speedMs > 2.5) {
      state.skidAccum += state.speedMs * dt;
      if (state.skidAccum > 0.65) {
        state.skidAccum = 0;
        const travelYaw = Math.atan2(-state.vel.x, -state.vel.z);
        // Rear left & rear right wheel world positions
        for (const sx of [-0.94, 0.94]) {
          const wx = state.pos.x + rightX * sx - fwdX * 1.34;
          const wz = state.pos.z + rightZ * sx - fwdZ * 1.34;
          const wy = getGroundHeight(wx, -wz, state.pos.y + 1.0);
          mesh.addSkidMark(wx, wy, wz, travelYaw, Math.max(0.75, state.speedMs * 0.055));
        }
      }

      state.smokeAccum += dt * (8 + state.tireSlip * 26);
      while (state.smokeAccum >= 1) {
        state.smokeAccum -= 1;
        const sx = Math.random() < 0.5 ? -0.94 : 0.94;
        const wx = state.pos.x + rightX * sx - fwdX * 1.34;
        const wz = state.pos.z + rightZ * sx - fwdZ * 1.34;
        mesh.spawnSmoke(wx, state.pos.y, wz, state.vel.x, 0, state.vel.z, state.surface === 'grass');
      }
    }
    mesh.updateSmoke(dt);
  }

  function updateCamera(dt) {
    if (!state.active) return;

    // Keep user-adjusted camera orbit, height (pitch), and zoom distance persistent — NEVER auto-reset!

    // Dynamic FOV (Forza speed rush!)
    const cockpit=state.camView===2;
    const style=controls.carStyle||'gt';
    mesh.bodyStyle(style,cockpit);
    mesh.paintMat.color.setHex(style==='estate'?0x335579:style==='saloon'?0xaab3b7:getPreset().color);
    mesh.wheel.rotation.z=state.steerAngle*3.1;
    const baseFov = cockpit?80:state.camView >= 2 ? 78 : 70;
    const targetFov = baseFov + clamp(state.speedKmh / 210, 0, 1) * (cockpit?3:10) + (state.boost ? 5.5 : 0);
    state.camFov = smoothExp(state.camFov, targetFov, 5.5, dt);
    if (Math.abs(camera.fov - state.camFov) > 0.05) {
      camera.fov = state.camFov;
      camera.updateProjectionMatrix();
    }

    // Camera shake decay
    state.camShake *= Math.exp(-dt * 11);
    const shakeX = (Math.random() - 0.5) * state.camShake;
    const shakeY = (Math.random() - 0.5) * state.camShake;

    const fwdX = -Math.sin(state.yaw);
    const fwdZ = -Math.cos(state.yaw);

    if (state.camView === 0 || state.camView === 1) {
      // --- FORZA CHASE CAM (NEAR / FAR, PERSISTENT HEIGHT & ZOOM) ---
      const isFar = state.camView === 1;
      const baseDist = (isFar ? 8.2 : 6.1) * state.camDistScale;
      const baseH = (isFar ? 2.65 : 2.05) * (0.65 + 0.35 * state.camDistScale);

      // Velocity-aligned heading swing (shows drift angle beautifully!)
      let desiredYaw = state.yaw;
      if (state.speedMs > 4.5 && state.vLong > 1.0) {
        const velYaw = Math.atan2(-state.vel.x, -state.vel.z);
        let diff = velYaw - state.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        desiredYaw = state.yaw + diff * 0.42;
      }

      const finalYaw = desiredYaw + state.camOrbitYaw;
      const dirX = -Math.sin(finalYaw);
      const dirZ = -Math.cos(finalYaw);

      // Subtle launch pullback / braking close-in
      const targetLag = clamp(state.throttle * 0.65 - state.brake * 0.45 + (state.boost ? 0.55 : 0), -0.5, 1.15);
      state.camLagZ = smoothExp(state.camLagZ, targetLag, 4.5, dt);
      const dist = Math.max(3.0, baseDist + state.camLagZ);
      const pitchOff = state.camOrbitPitch;

      const idealPos = new THREE.Vector3(
        state.pos.x - dirX * dist * Math.cos(pitchOff),
        state.pos.y + baseH + Math.sin(pitchOff) * dist * 0.85,
        state.pos.z - dirZ * dist * Math.cos(pitchOff)
      );

      // Keep camera above ground
      const camGround = getGroundHeight(idealPos.x, -idealPos.z, idealPos.y + 2.0);
      if (idealPos.y < camGround + 0.65) idealPos.y = camGround + 0.65;

      // Smooth spring follow
      const followRate = 11.5;
      state.camPos.x = smoothExp(state.camPos.x, idealPos.x, followRate, dt);
      state.camPos.y = smoothExp(state.camPos.y, idealPos.y, followRate * 0.85, dt);
      state.camPos.z = smoothExp(state.camPos.z, idealPos.z, followRate, dt);

      const lookAhead = new THREE.Vector3(
        state.pos.x + fwdX * 3.8,
        state.pos.y + 1.12,
        state.pos.z + fwdZ * 3.8
      );
      state.camTarget.lerp(lookAhead, 1 - Math.exp(-16 * dt));

      camera.position.set(state.camPos.x + shakeX, state.camPos.y + shakeY, state.camPos.z);
      camera.lookAt(state.camTarget);
    } else if (state.camView === 2) {
      const pitch=state.groundPitch+state.pitchDyn*.22;
      const eye=new THREE.Vector3(-.335,1.217,.118).applyEuler(mesh.root.rotation);
      camera.position.copy(state.pos).add(eye);
      camera.rotation.set(pitch-.153,state.yaw+clamp(state.camOrbitYaw,-1.28,1.28),state.groundRoll*.44,'YXZ');
    } else {
      // --- BUMPER CAM (visceral speed!) ---
      const camLocal = new THREE.Vector3(0, 0.72, -2.25);
      camLocal.applyEuler(mesh.root.rotation);
      camera.position.set(
        state.pos.x + camLocal.x + shakeX * 0.35,
        state.pos.y + camLocal.y + shakeY * 0.35,
        state.pos.z + camLocal.z
      );
      camera.lookAt(
        state.pos.x + fwdX * 30,
        state.pos.y + 0.72 + Math.sin(state.groundPitch) * 28,
        state.pos.z + fwdZ * 30
      );
    }
  }

  function update(dt, keys) {
    if (!state.spawned) return;

    if (state.active) {
      state.surface = detectSurface(state.pos.x, -state.pos.z);

      const input = {
        accel: !!(keys['KeyW'] || keys['ArrowUp']),
        brake: !!(keys['KeyS'] || keys['ArrowDown']),
        left: !!(keys['KeyA'] || keys['ArrowLeft']),
        right: !!(keys['KeyD'] || keys['ArrowRight']),
        handbrake: !!keys['Space'],
        boost: !!(keys['ShiftLeft'] || keys['ShiftRight']),
      };

      audio.setHorn(!!keys['KeyG']);

      // Sub-step physics at 120 Hz for crisp, rock-solid tire simulation
      const FIXED_DT = 1 / 120;
      const steps = Math.min(6, Math.max(1, Math.ceil(dt / FIXED_DT)));
      const subDt = dt / steps;
      for (let s = 0; s < steps; s++) {
        stepPhysics(subDt, input);
      }

      if (isAudioEnabled()) {
        if (!audio.running) {
          audio.start(getAudioCtx());
          audio.fadeIn();
        }
        audio.update(state);
      }
    } else {
      // Parked car gently settles to a stop if exited while rolling
      if (state.speedMs > 0.05) {
        state.vel.multiplyScalar(Math.exp(-dt * 4.5));
        state.pos.x += state.vel.x * dt;
        state.pos.z += state.vel.z * dt;
        state.speedMs = Math.hypot(state.vel.x, state.vel.z);
        state.speedKmh = state.speedMs * 3.6;
        state.wheelSpin -= (state.speedMs / mesh.wheelRadius) * dt;
      }
      state.brake = 0;
      state.throttle = 0;
      state.tireSlip = 0;
    }

    updateVisualsAndTerrain(dt);
    updateCamera(dt);
  }

  function getHudData() {
    const gearLabels = ['R', 'N', '1', '2', '3', '4', '5', '6'];
    const limitKmh = SPEED_LIMITS[state.speedLimitIdx];
    return {
      speedKmh: Math.round(state.speedKmh),
      rpm: Math.round(state.rpm),
      rpmNorm: clamp((state.rpm - 700) / (REDLINE_RPM - 700), 0, 1),
      gearLabel: gearLabels[state.gear] || '1',
      driftAngle: Math.round(state.driftAngleDeg),
      isDrifting: state.driftAngleDeg > 11 && state.speedKmh > 24,
      boost: state.boost,
      handbrake: state.handbrake,
      presetName: getPreset().name,
      speedLimitKmh: limitKmh,
      speedLimitLabel: limitKmh > 0 ? `LIM ${limitKmh}` : 'MAX',
      camViewName: CAM_VIEWS[state.camView],
      surface: state.surface,
      headlightsOn: state.headlightsOn,
    };
  }

  return {
    state,
    mesh,
    enter,
    exit,
    spawnAt,
    resetOnRoad,
    update,
    onMouseLook,
    onMouseWheel,
    resetCameraAngle,
    cycleCameraView,
    togglePreset,
    cycleSpeedLimit,
    setHeadlights,
    setAudioMuted,
    hide() {
      exit();
      state.spawned = false;
      mesh.root.visible = false;
    },
    getHudData,
  };
}
