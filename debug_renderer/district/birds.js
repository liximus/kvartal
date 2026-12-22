import * as THREE from '../vendor/three.js';
import {Batch, K, clamp, edge, random, seedOf, shade} from './geometry.js';
import {geometry} from './render.js';

// Bird species: 0 = pigeon (голубь), 1 = sparrow (воробей/синица), 2 = hooded crow (серая ворона)
const SPECIES = [
  {name: 'pigeon', colors: [0x8a94a0, 0x6f7a88, 0x9fa5ab, 0x7c7b82], minS: 1.0, maxS: 1.16, speed: 9.5, flapHz: 11.5, altLo: 6, altHi: 18},
  {name: 'sparrow', colors: [0x9e7a56, 0x8a6949, 0xae8960, 0x99954c], minS: 0.72, maxS: 0.86, speed: 7.8, flapHz: 17.0, altLo: 5, altHi: 13},
  {name: 'crow', colors: [0x8a9098, 0x727880, 0x646a72], minS: 1.28, maxS: 1.46, speed: 11.2, flapHz: 7.8, altLo: 11, altHi: 28},
];

const MAX_PER_SPECIES = 32;

function makeBirdBody(species) {
  const g = new Batch(128);
  // Stylized voxel/low-poly bird facing +X (local Z-up matching Batch convention).
  // K.paint enables per-instance color tinting in shaders.js:31.
  if (species === 0) {
    // Pigeon (голубь): plump slate-grey body, iridescent neck collar, pink legs, tail band
    g.box(-0.01, 0.0, 0.14, 0.30, 0.17, 0.15, 0, 0xe8ecf0, K.paint, 1);
    g.box(0.11, 0.0, 0.14, 0.14, 0.15, 0.13, 0, 0xdce2e8, K.paint, 1);
    // Iridescent slate-blue neck collar
    g.box(0.14, 0.0, 0.21, 0.11, 0.12, 0.06, 0, 0x465866, K.plain, 1);
    // Head
    g.box(0.18, 0.0, 0.27, 0.11, 0.10, 0.10, 0, 0xd0d6de, K.paint, 1);
    // Dark beak
    g.box(0.25, 0.0, 0.26, 0.075, 0.032, 0.028, 0, 0x44403c, K.plain, 1);
    // Tail with dark terminal band
    g.box(-0.19, 0.0, 0.16, 0.14, 0.11, 0.03, 0, 0xc8cfd8, K.paint, 1);
    g.box(-0.27, 0.0, 0.155, 0.06, 0.115, 0.028, 0, 0x3e444b, K.plain, 1);
    // Pinkish-red legs
    for (const s of [-0.042, 0.042]) {
      g.box(-0.02, s, 0.045, 0.024, 0.022, 0.09, 0, 0xb5665d, K.plain, 1);
    }
  } else if (species === 1) {
    // Sparrow / tit (воробей): compact round body, cream belly, dark cap, slim legs
    g.box(0.0, 0.0, 0.13, 0.21, 0.14, 0.13, 0, 0xe8dfd0, K.paint, 1);
    // Pale cream belly
    g.box(0.03, 0.0, 0.09, 0.15, 0.12, 0.065, 0, 0xdad0be, K.plain, 1);
    // Head
    g.box(0.12, 0.0, 0.20, 0.105, 0.105, 0.10, 0, 0xe0d6c6, K.paint, 1);
    // Dark brown cap
    g.box(0.115, 0.0, 0.245, 0.10, 0.10, 0.03, 0, 0x4a3829, K.plain, 1);
    // Tiny dark beak
    g.box(0.185, 0.0, 0.195, 0.055, 0.026, 0.024, 0, 0x3c342e, K.plain, 1);
    // Short perky tail
    g.box(-0.15, 0.0, 0.16, 0.14, 0.075, 0.026, 0, 0xcabca8, K.paint, 1);
    // Slim dark legs
    for (const s of [-0.032, 0.032]) {
      g.box(-0.01, s, 0.04, 0.018, 0.016, 0.08, 0, 0x5c4838, K.plain, 1);
    }
  } else {
    // Hooded crow (серая ворона): sleeker grey torso, black head/bib/tail, heavy beak, longer legs
    g.box(-0.02, 0.0, 0.18, 0.34, 0.165, 0.145, 0, 0xd8dce0, K.paint, 1);
    // Black throat bib & chest
    g.box(0.12, 0.0, 0.20, 0.12, 0.13, 0.13, 0, 0x262a30, K.plain, 1);
    // Black head
    g.box(0.18, 0.0, 0.30, 0.13, 0.11, 0.115, 0, 0x262a30, K.plain, 1);
    // Heavy dark beak
    g.box(0.285, 0.0, 0.285, 0.11, 0.042, 0.04, 0, 0x222428, K.plain, 1);
    // Black tail
    g.box(-0.24, 0.0, 0.18, 0.21, 0.12, 0.032, 0, 0x262a30, K.plain, 1);
    // Longer dark legs
    for (const s of [-0.048, 0.048]) {
      g.box(-0.02, s, 0.06, 0.026, 0.024, 0.125, 0, 0x25272b, K.plain, 1);
    }
  }
  return geometry(g.result());
}

function makeBirdWing(species) {
  const g = new Batch(32);
  // Single wing hinged at origin (0, 0, 0) extending along +Y (left wing)
  if (species === 0) {
    // Pigeon wing with dark double wingbars
    g.box(0.0, 0.15, 0.0, 0.16, 0.30, 0.022, 0, 0xdbe0e6, K.paint, 1);
    g.box(-0.02, 0.14, 0.002, 0.045, 0.24, 0.024, 0, 0x3b4148, K.plain, 1);
    g.box(-0.04, 0.32, 0.0, 0.12, 0.14, 0.018, 0, 0x3b4148, K.plain, 1);
  } else if (species === 1) {
    // Sparrow: short quick wing
    g.box(0.0, 0.11, 0.0, 0.125, 0.22, 0.02, 0, 0xdfd3c0, K.paint, 1);
    g.box(-0.025, 0.23, 0.0, 0.095, 0.10, 0.016, 0, 0x5c4634, K.plain, 1);
  } else {
    // Crow: broad dark wing
    g.box(0.0, 0.20, 0.0, 0.19, 0.40, 0.024, 0, 0x262a30, K.plain, 1);
    g.box(-0.045, 0.42, 0.0, 0.13, 0.17, 0.018, 0, 0x1e2126, K.plain, 1);
  }
  return geometry(g.result());
}

/**
 * Extract perch points and wire segments from ready tiles.
 * Matches power-line catenary formula in street.js:496 and tram wire height 5.71m.
 */
export function extractPerches(tiles) {
  const wires = [];
  const lamps = [];
  const treePerches = [];

  for (const t of tiles) {
    if (!t.ready || !t.data?.environment) continue;
    const env = t.data.environment;
    const ground = t.sample;

    // 1. Power lines (exact catenary formula from street.js:496)
    for (const item of env.power_lines || []) {
      const high = item.kind === 'line';
      const width = high ? 4.7 : 1.04;
      const h = high ? 23 : 7.8;
      const pts = item.coords_m;
      if (!pts || pts.length < 2) continue;
      for (let i = 1; i < pts.length; i++) {
        const e = edge(pts[i - 1], pts[i]);
        if (e.len < 4) continue;
        const za = ground(...e.a), zb = ground(...e.b);
        const sag = Math.min(high ? 5 : 0.91, e.len * 0.021);
        for (const off of [-width, 0, width]) {
          const zOff = h + (off === 0 && high ? -3.8 : 0);
          wires.push({
            kind: 'wire',
            high,
            e,
            za,
            zb,
            off,
            zOff,
            sag,
            len: e.len,
            angle: e.angle,
            midX: (e.a[0] + e.b[0]) * 0.5,
            midY: (e.a[1] + e.b[1]) * 0.5,
          });
        }
      }
    }

    // 2. Tram overhead wires (street.js:462, height 5.71m)
    for (const r of env.railways || []) {
      if (r.kind !== 'tram' || r.bridge || r.layer > 0 || r.underground) continue;
      const pts = r.coords_m;
      if (!pts || pts.length < 2) continue;
      for (let i = 1; i < pts.length; i++) {
        const e = edge(pts[i - 1], pts[i]);
        if (e.len < 5) continue;
        const za = ground(...e.a), zb = ground(...e.b);
        wires.push({
          kind: 'wire',
          high: false,
          e,
          za,
          zb,
          off: 0,
          zOff: 5.71,
          sag: 0,
          len: e.len,
          angle: e.angle,
          midX: (e.a[0] + e.b[0]) * 0.5,
          midY: (e.a[1] + e.b[1]) * 0.5,
        });
      }
    }

    // 3. Streetlamps
    const rural = env.context === 'rural';
    for (const lamp of env.streetlamps || []) {
      const h = lamp.tall ? 9.2 : rural ? 6.7 : 5.7;
      const yaw = lamp.yaw_rad || 0;
      const len = lamp.tall ? 2.76 : 1.39;
      const lx = lamp.x_m + Math.cos(yaw) * len;
      const ly = lamp.y_m + Math.sin(yaw) * len;
      lamps.push({
        kind: 'lamp',
        x: lx,
        y: ly,
        z: ground(lamp.x_m, lamp.y_m) + h + 0.12,
        yaw,
      });
    }

    // 4. Tree canopy perches
    const trees = env.trees || [];
    const stride = trees.length > 600 ? Math.ceil(trees.length / 400) : 1;
    for (let i = 0; i < trees.length; i += stride) {
      const tr = trees[i];
      const rng = random(seedOf('bp_' + Math.round(tr.x_m) + '_' + Math.round(tr.y_m)));
      const offR = (tr.crown_radius_m || 2.2) * (0.25 + rng() * 0.4);
      const ang = rng() * Math.PI * 2;
      treePerches.push({
        kind: 'tree',
        x: tr.x_m + Math.cos(ang) * offR,
        y: tr.y_m + Math.sin(ang) * offR,
        z: ground(tr.x_m, tr.y_m) + (tr.height_m || 8) * (0.72 + rng() * 0.14),
        yaw: rng() * Math.PI * 2,
      });
    }
  }

  return {wires, lamps, treePerches};
}

function evalWire(wire, f) {
  const fClamped = clamp(f, 0.05, 0.95);
  const z = wire.za * (1 - fClamped) + wire.zb * fClamped + wire.zOff - Math.sin(Math.PI * fClamped) * wire.sag;
  const p = wire.e.at(wire.len * fClamped, wire.off, z);
  return {x: p[0], y: p[1], z: p[2]};
}

export class Birds {
  constructor(world) {
    this.world = world;
    this.birds = [];
    this.wires = [];
    this.lamps = [];
    this.treePerches = [];
    this.revision = -1;
    this.lastSpawn = -10;
    this.seedCounter = 1;

    this.bodyMeshes = [0, 1, 2].map(s => new THREE.InstancedMesh(makeBirdBody(s), world.view.mat, MAX_PER_SPECIES));
    this.wingMeshes = [0, 1, 2].map(s => new THREE.InstancedMesh(makeBirdWing(s), world.view.mat, MAX_PER_SPECIES * 2));
    for (const m of [...this.bodyMeshes, ...this.wingMeshes]) {
      m.frustumCulled = false;
      m.count = 0;
      m.visible = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      world.view.scene.add(m);
    }
    this.pivot = new THREE.Object3D();
    this.wingPivot = new THREE.Object3D();
    this.tint = new THREE.Color();
  }

  rebuildPerches() {
    const res = extractPerches(this.world.tiles.values());
    this.wires = res.wires;
    this.lamps = res.lamps;
    this.treePerches = res.treePerches;
    this.revision = this.world.revision;
  }

  _newBird(species, x, y, z, yaw, state, extra = {}) {
    const spec = SPECIES[species];
    const rand = Math.random;
    const baseColor = spec.colors[Math.floor(rand() * spec.colors.length)];
    const scale = spec.minS + rand() * (spec.maxS - spec.minS);
    return {
      species,
      color: shade(baseColor, 0.9 + rand() * 0.22),
      scale,
      x,
      y,
      z,
      yaw,
      pitch: 0,
      roll: 0,
      state, // 'wire' | 'hop' | 'fly' | 'tree' | 'lamp'
      timer: 8 + rand() * 20,
      phase: rand() * Math.PI * 2,
      headTimer: 1 + rand() * 3.5,
      singTimer: 2 + rand() * 8,
      hopTimer: 0.4 + rand() * 2.2,
      hopping: false,
      hopStart: 0,
      hopDur: 0.24,
      hopFrom: [x, y, z],
      hopTo: [x, y, z],
      peckTimer: 0,
      vx: Math.cos(yaw) * spec.speed,
      vy: Math.sin(yaw) * spec.speed,
      vz: 0,
      turnRate: (rand() - 0.5) * 0.35,
      glideTimer: 0,
      targetPerch: null,
      ...extra,
    };
  }

  _pickWireNear(px, py, maxDist) {
    const cands = [];
    for (let i = 0; i < this.wires.length; i++) {
      const w = this.wires[i];
      if (Math.hypot(w.midX - px, w.midY - py) < maxDist + w.len * 0.5) {
        cands.push(w);
      }
    }
    if (!cands.length) return null;
    return cands[Math.floor(Math.random() * cands.length)];
  }

  _pickGroundSpot(px, py, minDist, maxDist) {
    const space = this.world.space;
    for (let attempt = 0; attempt < 18; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = minDist + Math.random() * (maxDist - minDist);
      const x = px + Math.cos(ang) * dist;
      const y = py + Math.sin(ang) * dist;
      if (!space.clear(x, y, 0.42)) continue;
      const surf = space.surface(x, y);
      if (surf === 'asphalt') continue;
      return {x, y, z: this.world.height(x, y)};
    }
    return null;
  }

  _pickTreeNear(px, py, maxDist) {
    const cands = [];
    for (let i = 0; i < this.treePerches.length; i++) {
      const tr = this.treePerches[i];
      if (Math.hypot(tr.x - px, tr.y - py) < maxDist) cands.push(tr);
    }
    if (!cands.length) return null;
    return cands[Math.floor(Math.random() * cands.length)];
  }

  _pickLampNear(px, py, maxDist) {
    const cands = [];
    for (let i = 0; i < this.lamps.length; i++) {
      const lp = this.lamps[i];
      if (Math.hypot(lp.x - px, lp.y - py) < maxDist) cands.push(lp);
    }
    if (!cands.length) return null;
    return cands[Math.floor(Math.random() * cands.length)];
  }

  _spawnBatch(px, py, targetCount) {
    while (this.birds.length < targetCount) {
      const left = targetCount - this.birds.length;
      const roll = Math.random();

      // Wire perch group (1-3 birds spaced 0.45-1.1m apart on same wire)
      if (roll < 0.28 && this.wires.length > 0) {
        const wire = this._pickWireNear(px, py, 95);
        if (wire) {
          const groupSize = Math.min(left, 1 + Math.floor(Math.random() * 3));
          const species = Math.random() < 0.52 ? 0 : Math.random() < 0.78 ? 1 : 2;
          const baseF = 0.15 + Math.random() * 0.70;
          const df = (0.45 + Math.random() * 0.65) / Math.max(4, wire.len);
          const faceSign = Math.random() < 0.5 ? 1 : -1;
          for (let i = 0; i < groupSize; i++) {
            const f = clamp(baseF + (i - groupSize * 0.5) * df, 0.08, 0.92);
            const pt = evalWire(wire, f);
            const yaw = wire.angle + faceSign * (Math.PI * 0.5) + (Math.random() - 0.5) * 0.45;
            this.birds.push(this._newBird(species, pt.x, pt.y, pt.z, yaw, 'wire', {
              wire,
              wireF: f,
              timer: 12 + Math.random() * 23,
            }));
          }
          continue;
        }
      }

      // Ground hopping group (1-3 pigeons/sparrows)
      if (roll < 0.54) {
        const spot = this._pickGroundSpot(px, py, 12, 75);
        if (spot) {
          const groupSize = Math.min(left, 1 + Math.floor(Math.random() * 3));
          const species = Math.random() < 0.58 ? 0 : 1;
          for (let i = 0; i < groupSize; i++) {
            const ox = (Math.random() - 0.5) * 2.8;
            const oy = (Math.random() - 0.5) * 2.8;
            const x = spot.x + ox, y = spot.y + oy;
            if (!this.world.space.clear(x, y, 0.35)) continue;
            const z = this.world.height(x, y);
            this.birds.push(this._newBird(species, x, y, z, Math.random() * Math.PI * 2, 'hop', {
              timer: 16 + Math.random() * 26,
            }));
          }
          continue;
        }
      }

      // Tree canopy perch (singers!)
      if (roll < 0.72 && this.treePerches.length > 0) {
        const tr = this._pickTreeNear(px, py, 75);
        if (tr) {
          const species = Math.random() < 0.72 ? 1 : Math.random() < 0.88 ? 2 : 0;
          this.birds.push(this._newBird(species, tr.x, tr.y, tr.z, tr.yaw, 'tree', {
            timer: 14 + Math.random() * 24,
            singTimer: 1 + Math.random() * 4,
          }));
          continue;
        }
      }

      // Streetlamp fallback perch
      if (roll < 0.78 && this.lamps.length > 0) {
        const lp = this._pickLampNear(px, py, 80);
        if (lp) {
          const species = Math.random() < 0.5 ? 2 : 0;
          this.birds.push(this._newBird(species, lp.x, lp.y, lp.z, lp.yaw + Math.random() * 0.6, 'lamp', {
            timer: 12 + Math.random() * 20,
          }));
          continue;
        }
      }

      // Flying flock (2-3 birds) or solo crow
      const isFlock = left >= 2 && Math.random() < 0.55;
      const species = isFlock ? (Math.random() < 0.55 ? 0 : 1) : (Math.random() < 0.45 ? 2 : 0);
      const spec = SPECIES[species];
      const count = isFlock ? Math.min(left, 2 + Math.floor(Math.random() * 2)) : 1;
      const ang = Math.random() * Math.PI * 2;
      const dist = 28 + Math.random() * 77;
      const cx = px + Math.cos(ang) * dist;
      const cy = py + Math.sin(ang) * dist;
      const baseAlt = this.world.height(cx, cy) + spec.altLo + Math.random() * (spec.altHi - spec.altLo);
      const dir = Math.random() * Math.PI * 2;
      const turnRate = (Math.random() - 0.5) * 0.25;
      for (let i = 0; i < count; i++) {
        const ox = (Math.random() - 0.5) * 6;
        const oy = (Math.random() - 0.5) * 6;
        const oz = (Math.random() - 0.5) * 2.5;
        this.birds.push(this._newBird(species, cx + ox, cy + oy, baseAlt + oz, dir, 'fly', {
          vx: Math.cos(dir) * spec.speed,
          vy: Math.sin(dir) * spec.speed,
          vz: 0,
          turnRate,
          timer: 14 + Math.random() * 22,
        }));
      }
    }
  }

  _spook(b, px, py, sound) {
    const away = Math.atan2(b.y - py, b.x - px) + (Math.random() - 0.5) * 0.7;
    const spec = SPECIES[b.species];
    b.state = 'fly';
    b.yaw = away;
    b.vx = Math.cos(away) * spec.speed * 1.15;
    b.vy = Math.sin(away) * spec.speed * 1.15;
    b.vz = 3.2 + Math.random() * 1.8;
    b.timer = 10 + Math.random() * 14;
    b.targetPerch = null;
    b.hopping = false;
    const dx = b.x - px, dy = b.y - py;
    const dist = Math.hypot(dx, dy);
    const yaw = this.world.player?.yaw || 0;
    const pan = (dx * Math.cos(yaw) + dy * Math.sin(yaw)) / Math.max(2, dist);
    sound?.birdFlutter?.(pan, dist);
  }

  update(dt, time, player, sound = null, below = false) {
    const settings = this.world.settings;
    const weather = settings.weather || 'day';
    const active = !!(settings.life && !below && (weather === 'day' || weather === 'golden'));
    if (!active) {
      for (const m of [...this.bodyMeshes, ...this.wingMeshes]) {
        m.count = 0;
        m.visible = false;
      }
      return;
    }

    if (this.revision !== this.world.revision) {
      this.rebuildPerches();
    }

    const px = player.x, py = player.y, pyaw = player.yaw || 0;
    const q = settings.quality ?? 1;
    const dayScale = weather === 'golden' ? 0.55 : 1.0;
    const targetCount = Math.min(MAX_PER_SPECIES * 3, Math.round([10, 16, 24][q] * dayScale));
    const spookDist = (player.mode === 'drive' || player.mode === 'kick') ? 6.5 : 4.2;

    // Retire birds far from player
    for (let i = this.birds.length - 1; i >= 0; i--) {
      const b = this.birds[i];
      if (Math.hypot(b.x - px, b.y - py) > 155) {
        this.birds.splice(i, 1);
      }
    }

    if (this.birds.length < targetCount && time - this.lastSpawn > 2.2) {
      this._spawnBatch(px, py, targetCount);
      this.lastSpawn = time;
    }

    const bodyCounts = [0, 0, 0];
    const wingCounts = [0, 0, 0];
    const obj = this.pivot;
    const wobj = this.wingPivot;

    for (let i = 0; i < this.birds.length; i++) {
      const b = this.birds[i];
      const spIdx = b.species;
      if (bodyCounts[spIdx] >= MAX_PER_SPECIES) continue;
      const spec = SPECIES[spIdx];
      const dxp = b.x - px, dyp = b.y - py;
      const distP = Math.hypot(dxp, dyp);
      b.timer -= dt;
      b.singTimer -= dt;
      b.headTimer -= dt;

      // Occasional birdsong from perched birds near player
      if (b.state !== 'fly' && b.singTimer <= 0 && distP < 48) {
        const pan = (dxp * Math.cos(pyaw) + dyp * Math.sin(pyaw)) / Math.max(2, distP);
        sound?.birdSong?.(b.species, pan, distP);
        b.singTimer = b.state === 'tree' ? (4.5 + Math.random() * 8) : (9 + Math.random() * 14);
        b.pitch = -0.22; // tilt head up briefly while singing
      }

      if (b.state === 'wire' || b.state === 'tree' || b.state === 'lamp') {
        if (b.headTimer <= 0) {
          b.yaw += (Math.random() - 0.5) * 0.7;
          b.pitch = (Math.random() - 0.5) * 0.22;
          b.headTimer = 1.2 + Math.random() * 3.8;
        } else {
          b.pitch *= Math.exp(-dt * 4);
        }
        // Tiny sideways hop on wires
        if (b.state === 'wire' && b.wire) {
          b.hopTimer -= dt;
          if (b.hopTimer <= 0) {
            const df = ((Math.random() - 0.5) * 0.5) / Math.max(4, b.wire.len);
            b.wireF = clamp(b.wireF + df, 0.08, 0.92);
            const pt = evalWire(b.wire, b.wireF);
            b.x = pt.x; b.y = pt.y; b.z = pt.z;
            b.hopTimer = 3 + Math.random() * 6;
          }
        }
        b.roll = 0;
        if (b.timer <= 0) {
          // Take off into flight
          const takeYaw = Math.random() * Math.PI * 2;
          b.state = 'fly';
          b.yaw = takeYaw;
          b.vx = Math.cos(takeYaw) * spec.speed;
          b.vy = Math.sin(takeYaw) * spec.speed;
          b.vz = 1.8 + Math.random() * 1.4;
          b.timer = 12 + Math.random() * 18;
          b.targetPerch = null;
        }
      } else if (b.state === 'hop') {
        // Player spooking
        if (distP < spookDist) {
          this._spook(b, px, py, sound);
        } else if (b.hopping) {
          b.hopStart += dt;
          const u = clamp(b.hopStart / b.hopDur, 0, 1);
          b.x = b.hopFrom[0] + (b.hopTo[0] - b.hopFrom[0]) * u;
          b.y = b.hopFrom[1] + (b.hopTo[1] - b.hopFrom[1]) * u;
          const groundZ = this.world.height(b.x, b.y);
          b.z = groundZ + Math.sin(u * Math.PI) * 0.13;
          b.pitch = -0.18 * Math.cos(u * Math.PI);
          if (u >= 1) {
            b.hopping = false;
            b.z = groundZ;
            b.pitch = 0;
            b.hopTimer = 0.5 + Math.random() * 1.9;
            b.peckTimer = Math.random() < 0.45 ? (0.45 + Math.random() * 0.7) : 0;
          }
        } else {
          if (b.peckTimer > 0) {
            b.peckTimer -= dt;
            b.pitch = 0.35 + Math.sin(time * 14 + b.phase) * 0.12;
          } else {
            b.pitch *= Math.exp(-dt * 6);
          }
          b.hopTimer -= dt;
          if (b.hopTimer <= 0) {
            const ang = b.yaw + (Math.random() - 0.5) * 1.9;
            const step = 0.35 + Math.random() * 0.55;
            const nx = b.x + Math.cos(ang) * step;
            const ny = b.y + Math.sin(ang) * step;
            if (this.world.space.clear(nx, ny, 0.35) && this.world.space.surface(nx, ny) !== 'asphalt') {
              b.yaw = ang;
              b.hopping = true;
              b.hopStart = 0;
              b.hopDur = 0.22 + Math.random() * 0.08;
              b.hopFrom = [b.x, b.y, b.z];
              b.hopTo = [nx, ny, this.world.height(nx, ny)];
            } else {
              b.yaw += Math.PI * 0.7;
              b.hopTimer = 0.8;
            }
          }
        }
        b.roll = 0;
        if (b.timer <= 0 && b.state === 'hop') {
          this._spook(b, b.x - Math.cos(b.yaw), b.y - Math.sin(b.yaw), null);
        }
      } else if (b.state === 'fly') {
        // Gentle circling or heading toward a perch to land
        if (!b.targetPerch && b.timer < 5) {
          if (this.wires.length > 0 && Math.random() < 0.5) {
            const w = this._pickWireNear(b.x, b.y, 50);
            if (w) {
              const f = 0.15 + Math.random() * 0.7;
              const pt = evalWire(w, f);
              b.targetPerch = {kind: 'wire', wire: w, wireF: f, x: pt.x, y: pt.y, z: pt.z};
            }
          }
          if (!b.targetPerch && this.treePerches.length > 0) {
            const tr = this._pickTreeNear(b.x, b.y, 50);
            if (tr) b.targetPerch = {kind: 'tree', x: tr.x, y: tr.y, z: tr.z};
          }
        }

        if (b.targetPerch) {
          const tp = b.targetPerch;
          const dx = tp.x - b.x, dy = tp.y - b.y, dz = tp.z - b.z;
          const d = Math.hypot(dx, dy, dz);
          if (d < 0.9) {
            b.x = tp.x; b.y = tp.y; b.z = tp.z;
            b.state = tp.kind;
            b.wire = tp.wire || null;
            b.wireF = tp.wireF || 0.5;
            b.timer = 14 + Math.random() * 24;
            b.targetPerch = null;
            b.pitch = 0;
            b.roll = 0;
            continue;
          }
          const desiredYaw = Math.atan2(dy, dx);
          const diff = Math.atan2(Math.sin(desiredYaw - b.yaw), Math.cos(desiredYaw - b.yaw));
          b.yaw += clamp(diff, -dt * 2.2, dt * 2.2);
          b.roll = clamp(-diff * 0.7, -0.5, 0.5);
          const sp = Math.min(spec.speed, 3.2 + d * 0.45);
          b.vx = Math.cos(b.yaw) * sp;
          b.vy = Math.sin(b.yaw) * sp;
          b.vz = clamp(dz * 1.4, -3.5, 3.5);
        } else {
          // Gentle curving flight
          b.yaw += b.turnRate * dt;
          b.roll = clamp(-b.turnRate * 1.3, -0.35, 0.35);
          const minAlt = this.world.height(b.x, b.y) + spec.altLo;
          const maxAlt = minAlt + (spec.altHi - spec.altLo);
          if (b.z < minAlt) b.vz += dt * 3.0;
          else if (b.z > maxAlt) b.vz -= dt * 2.0;
          else b.vz += Math.sin(time * 0.8 + b.phase) * dt * 0.7;
          b.vz = clamp(b.vz, -2.5, 3.8);
          b.vx = Math.cos(b.yaw) * spec.speed;
          b.vy = Math.sin(b.yaw) * spec.speed;
          if (b.timer <= 0) b.timer = 12 + Math.random() * 18;
        }

        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;
        b.pitch = clamp(-b.vz * 0.08, -0.45, 0.45);

        // Wingbeat vs brief glide cycle
        b.glideTimer -= dt;
        if (b.glideTimer < -2.2) b.glideTimer = 0.6 + Math.random() * 1.1;
        b.phase += dt * spec.flapHz * (b.glideTimer > 0 ? 0.1 : 1.0);
      }

      // Render bird body instance (East/North -> Three.js Y-up: x, z, -y)
      const c = b.color;
      this.tint.setRGB((c >> 16) / 226, ((c >> 8) & 255) / 226, (c & 255) / 226);

      const bMesh = this.bodyMeshes[spIdx];
      const wMesh = this.wingMeshes[spIdx];

      obj.position.set(b.x, b.z, -b.y);
      obj.rotation.set(b.roll, b.yaw, b.pitch, 'YXZ');
      obj.scale.setScalar(b.scale);
      obj.updateMatrix();
      bMesh.setMatrixAt(bodyCounts[spIdx], obj.matrix);
      bMesh.setColorAt(bodyCounts[spIdx], this.tint);
      bodyCounts[spIdx]++;

      // Render left & right wings hinged at shoulder
      const flying = b.state === 'fly';
      const flap = flying ? (b.glideTimer > 0 ? 0.12 : Math.sin(b.phase) * 0.88) : -1.25;
      const wingScaleZ = flying ? 1.0 : 0.45;
      const shoulderY = (spIdx === 2 ? 0.19 : spIdx === 1 ? 0.14 : 0.16) * b.scale;
      for (const side of [-1, 1]) {
        if (wingCounts[spIdx] >= MAX_PER_SPECIES * 2) break;
        wobj.position.set(b.x, b.z + shoulderY, -b.y);
        wobj.rotation.set(b.roll + side * flap, b.yaw, b.pitch, 'YXZ');
        wobj.scale.set(b.scale, b.scale, b.scale * side * wingScaleZ);
        wobj.updateMatrix();
        wMesh.setMatrixAt(wingCounts[spIdx], wobj.matrix);
        wMesh.setColorAt(wingCounts[spIdx], this.tint);
        wingCounts[spIdx]++;
      }
    }

    for (let s = 0; s < 3; s++) {
      const bm = this.bodyMeshes[s], wm = this.wingMeshes[s];
      bm.count = bodyCounts[s];
      wm.count = wingCounts[s];
      bm.visible = bodyCounts[s] > 0;
      wm.visible = wingCounts[s] > 0;
      if (bodyCounts[s] > 0) {
        bm.instanceMatrix.clearUpdateRanges();
        bm.instanceMatrix.addUpdateRange(0, bodyCounts[s] * 16);
        bm.instanceColor.clearUpdateRanges();
        bm.instanceColor.addUpdateRange(0, bodyCounts[s] * 3);
        bm.instanceMatrix.needsUpdate = true;
        bm.instanceColor.needsUpdate = true;
      }
      if (wingCounts[s] > 0) {
        wm.instanceMatrix.clearUpdateRanges();
        wm.instanceMatrix.addUpdateRange(0, wingCounts[s] * 16);
        wm.instanceColor.clearUpdateRanges();
        wm.instanceColor.addUpdateRange(0, wingCounts[s] * 3);
        wm.instanceMatrix.needsUpdate = true;
        wm.instanceColor.needsUpdate = true;
      }
    }
  }
}
