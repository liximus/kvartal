import * as THREE from '../vendor/three.js';
import { clamp } from './geometry.js';

export const CHAR_STORAGE_KEY = 'district.character.v1';

export const SKIN_PALETTE = [
  '#fde0c7', '#f0c4a0', '#e0ab82', '#c88c61', '#a06a44', '#6d442d',
];

export const HAIR_PALETTE = [
  '#191614', '#362720', '#5c3c28', '#8d5d38', '#c69a58',
  '#9c3b28', '#b8b4ac', '#2e5c9a', '#8c3c7e', '#2f7a5e',
];

export const CLOTH_PALETTE = [
  '#35607d', '#242a32', '#e8e4da', '#c23b3b', '#2f7d57',
  '#d9822b', '#e2b93b', '#52459c', '#c74d82', '#1d8a99',
  '#6b5442', '#75818a',
];

export const PANTS_PALETTE = [
  '#2d3744', '#1f2329', '#3d5170', '#5c5244', '#7e7970', '#485947', '#6c3939',
];

export const SHOE_PALETTE = [
  '#e4e0d4', '#23262b', '#5a4332', '#b83232', '#2d5b88', '#d9a441',
];

export const GENDERS = ['male', 'female'];
export const HAIR_STYLES = ['short', 'long', 'bob', 'ponytail', 'buns', 'mohawk', 'bald'];
export const HAT_STYLES = ['none', 'cap', 'beanie', 'hood', 'beret'];
export const GLASSES_STYLES = ['none', 'classic', 'shades'];
export const TOP_STYLES = ['jacket', 'hoodie', 'tee', 'coat', 'dress', 'skirt'];
export const BACKPACK_STYLES = ['none', 'pack', 'courier'];

export const DEFAULT_CHARACTER = Object.freeze({
  gender: 'male',
  skin: '#f0c4a0',
  hairStyle: 'short',
  hairColor: '#362720',
  hat: 'none',
  hatColor: '#2c3d52',
  glasses: 'none',
  beard: false,
  topStyle: 'jacket',
  topColor: '#35607d',
  pantsColor: '#2d3744',
  shoesColor: '#e4e0d4',
  backpack: 'none',
  backpackColor: '#3a3f46',
  height: 1.0,
  build: 1.0,
});

export const CHARACTER_PRESETS = [
  {
    name: 'Горожанин',
    data: { ...DEFAULT_CHARACTER },
  },
  {
    name: 'Горожанка',
    data: {
      gender: 'female',
      skin: '#fde0c7',
      hairStyle: 'long',
      hairColor: '#5c3c28',
      hat: 'none',
      hatColor: '#2c3d52',
      glasses: 'none',
      beard: false,
      topStyle: 'skirt',
      topColor: '#e8e4da',
      pantsColor: '#3d5170',
      shoesColor: '#5a4332',
      backpack: 'none',
      backpackColor: '#3a3f46',
      height: 0.96,
      build: 0.95,
    },
  },
  {
    name: 'Летний',
    data: {
      gender: 'female',
      skin: '#f0c4a0',
      hairStyle: 'ponytail',
      hairColor: '#c69a58',
      hat: 'none',
      hatColor: '#e2b93b',
      glasses: 'shades',
      beard: false,
      topStyle: 'dress',
      topColor: '#c74d82',
      pantsColor: '#2d3744',
      shoesColor: '#e4e0d4',
      backpack: 'none',
      backpackColor: '#3a3f46',
      height: 0.97,
      build: 0.94,
    },
  },
  {
    name: 'Стрит',
    data: {
      gender: 'female',
      skin: '#e0ab82',
      hairStyle: 'buns',
      hairColor: '#8c3c7e',
      hat: 'none',
      hatColor: '#242a32',
      glasses: 'shades',
      beard: false,
      topStyle: 'hoodie',
      topColor: '#c23b3b',
      pantsColor: '#1f2329',
      shoesColor: '#e4e0d4',
      backpack: 'pack',
      backpackColor: '#242a32',
      height: 0.96,
      build: 0.96,
    },
  },
  {
    name: 'Курьер',
    data: {
      gender: 'male',
      skin: '#e0ab82',
      hairStyle: 'short',
      hairColor: '#191614',
      hat: 'cap',
      hatColor: '#e2b93b',
      glasses: 'none',
      beard: false,
      topStyle: 'jacket',
      topColor: '#e2b93b',
      pantsColor: '#2d3744',
      shoesColor: '#23262b',
      backpack: 'courier',
      backpackColor: '#d9a441',
      height: 1.0,
      build: 1.02,
    },
  },
  {
    name: 'Классика',
    data: {
      gender: 'male',
      skin: '#f0c4a0',
      hairStyle: 'short',
      hairColor: '#5c3c28',
      hat: 'beret',
      hatColor: '#5a4332',
      glasses: 'classic',
      beard: true,
      topStyle: 'coat',
      topColor: '#6b5442',
      pantsColor: '#2d3744',
      shoesColor: '#5a4332',
      backpack: 'none',
      backpackColor: '#3a3f46',
      height: 1.05,
      build: 1.02,
    },
  },
];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function cleanHex(value, fallback) {
  if (typeof value === 'string' && HEX_RE.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return '#' + (Math.max(0, Math.min(0xffffff, Math.floor(value)))).toString(16).padStart(6, '0');
  }
  return fallback;
}

function cleanEnum(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

export function hexToInt(hex, fallback = 0x35607d) {
  if (typeof hex === 'number' && Number.isFinite(hex)) {
    return Math.max(0, Math.min(0xffffff, Math.floor(hex)));
  }
  if (typeof hex === 'string' && HEX_RE.test(hex.trim())) {
    return parseInt(hex.trim().slice(1), 16);
  }
  return fallback;
}

export function sanitizeCharacter(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_CHARACTER;
  const h = Number(src.height);
  const b = Number(src.build);
  return {
    gender: cleanEnum(src.gender, GENDERS, d.gender),
    skin: cleanHex(src.skin, d.skin),
    hairStyle: cleanEnum(src.hairStyle, HAIR_STYLES, d.hairStyle),
    hairColor: cleanHex(src.hairColor, d.hairColor),
    hat: cleanEnum(src.hat, HAT_STYLES, d.hat),
    hatColor: cleanHex(src.hatColor, d.hatColor),
    glasses: cleanEnum(src.glasses, GLASSES_STYLES, d.glasses),
    beard: typeof src.beard === 'boolean' ? src.beard : d.beard,
    topStyle: cleanEnum(src.topStyle, TOP_STYLES, d.topStyle),
    topColor: cleanHex(src.topColor, d.topColor),
    pantsColor: cleanHex(src.pantsColor, d.pantsColor),
    shoesColor: cleanHex(src.shoesColor, d.shoesColor),
    backpack: cleanEnum(src.backpack, BACKPACK_STYLES, d.backpack),
    backpackColor: cleanHex(src.backpackColor, d.backpackColor),
    height: Number.isFinite(h) ? Math.round(clamp(h, 0.88, 1.14) * 100) / 100 : d.height,
    build: Number.isFinite(b) ? Math.round(clamp(b, 0.88, 1.14) * 100) / 100 : d.build,
  };
}

export function randomCharacter(rng = Math.random) {
  const pick = arr => arr[Math.floor(clamp(rng(), 0, 0.999999) * arr.length)];
  const female = rng() < 0.5;
  const hairPool = female ? ['long', 'bob', 'ponytail', 'buns', 'short'] : ['short', 'mohawk', 'bald', 'long', 'bob'];
  const topPool = female ? ['dress', 'skirt', 'jacket', 'hoodie', 'tee', 'coat'] : ['jacket', 'hoodie', 'tee', 'coat'];
  return sanitizeCharacter({
    gender: female ? 'female' : 'male',
    skin: pick(SKIN_PALETTE),
    hairStyle: pick(hairPool),
    hairColor: pick(HAIR_PALETTE),
    hat: rng() < 0.4 ? pick(HAT_STYLES.slice(1)) : 'none',
    hatColor: pick(CLOTH_PALETTE),
    glasses: rng() < 0.35 ? pick(GLASSES_STYLES.slice(1)) : 'none',
    beard: female ? false : rng() < 0.28,
    topStyle: pick(topPool),
    topColor: pick(CLOTH_PALETTE),
    pantsColor: pick(PANTS_PALETTE),
    shoesColor: pick(SHOE_PALETTE),
    backpack: rng() < 0.4 ? pick(BACKPACK_STYLES.slice(1)) : 'none',
    backpackColor: pick(CLOTH_PALETTE),
    height: (female ? 0.92 : 0.95) + rng() * 0.13,
    build: (female ? 0.90 : 0.94) + rng() * 0.14,
  });
}

export function loadCharacter() {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_CHARACTER };
    const raw = localStorage.getItem(CHAR_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CHARACTER };
    return sanitizeCharacter(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CHARACTER };
  }
}

export function saveCharacter(cfg) {
  const clean = sanitizeCharacter(cfg);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CHAR_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {}
  return clean;
}

function makeMat(hex, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color: hexToInt(hex),
    roughness: opts.roughness ?? 0.72,
    metalness: opts.metalness ?? 0.05,
  });
}

function addBox(parent, w, h, d, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y, z);
  if (rx || ry || rz) mesh.rotation.set(rx, ry, rz);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

// Build an articulated 3D character facing -Z (matching player.js yaw=0 forward direction).
export function buildAvatar(appearance = DEFAULT_CHARACTER, opts = {}) {
  const cfg = sanitizeCharacter(appearance);
  const root = new THREE.Group();
  const body = new THREE.Group();
  body.scale.set(cfg.build, cfg.height, cfg.build);
  root.add(body);

  const skinMat = makeMat(cfg.skin, { roughness: 0.74, metalness: 0.02 });
  const hairMat = makeMat(cfg.hairColor, { roughness: 0.85, metalness: 0.02 });
  const topMat = makeMat(cfg.topColor, { roughness: 0.68, metalness: 0.06 });
  const topDarkMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(hexToInt(cfg.topColor)).multiplyScalar(0.76),
    roughness: 0.75,
    metalness: 0.06,
  });
  const pantsMat = makeMat(cfg.pantsColor, { roughness: 0.82, metalness: 0.03 });
  const shoeMat = makeMat(cfg.shoesColor, { roughness: 0.65, metalness: 0.08 });
  const soleMat = makeMat('#22262b', { roughness: 0.9 });
  const hatMat = makeMat(cfg.hatColor, { roughness: 0.74, metalness: 0.05 });
  const hatDarkMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(hexToInt(cfg.hatColor)).multiplyScalar(0.72),
    roughness: 0.8,
  });
  const packMat = makeMat(cfg.backpackColor, { roughness: 0.62, metalness: 0.08 });
  const eyeMat = makeMat('#23201e', { roughness: 0.4 });
  const metalMat = makeMat('#8d97a0', { roughness: 0.35, metalness: 0.65 });
  const lensMat = makeMat(cfg.glasses === 'shades' ? '#171c22' : '#9cc8e6', {
    roughness: 0.15,
    metalness: cfg.glasses === 'shades' ? 0.6 : 0.2,
  });
  const frameMat = makeMat('#24272c', { roughness: 0.4, metalness: 0.4 });

  const lipMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(hexToInt(cfg.skin)).lerp(new THREE.Color(0xc85d64), 0.45),
    roughness: 0.55,
  });
  const female = cfg.gender === 'female';
  const isDress = cfg.topStyle === 'dress';
  const isSkirt = cfg.topStyle === 'skirt';
  const torsoW = female ? 0.34 : 0.42;
  const torsoD = female ? 0.21 : 0.24;

  // Pelvis / hips
  addBox(body, female ? 0.36 : 0.34, 0.16, female ? 0.23 : 0.22, isDress ? topMat : pantsMat, 0, 0.84, 0);

  // Torso group
  const torso = new THREE.Group();
  torso.position.set(0, 1.15, 0);
  body.add(torso);

  if (isDress) {
    // Fitted bodice + flared A-line skirt
    addBox(torso, torsoW, 0.38, torsoD, topMat, 0, 0.09, 0);
    addBox(torso, torsoW * 0.9, 0.16, torsoD * 0.92, topMat, 0, -0.14, 0);
    // Waist belt
    addBox(torso, torsoW * 0.94, 0.04, torsoD * 0.96, topDarkMat, 0, -0.14, 0);
    // Neckline skin hint
    addBox(torso, 0.15, 0.06, 0.02, skinMat, 0, 0.25, -(torsoD * 0.5 + 0.004));
    // Flared skirt over hips & thighs
    addBox(body, female ? 0.42 : 0.44, 0.18, 0.28, topMat, 0, 0.80, 0);
    addBox(body, female ? 0.48 : 0.50, 0.20, 0.32, topMat, 0, 0.64, 0);
  } else if (isSkirt) {
    // Fitted top/blouse + flared skirt in pantsMat
    addBox(torso, torsoW, 0.44, torsoD, topMat, 0, 0.06, 0);
    addBox(torso, 0.15, 0.055, 0.02, skinMat, 0, 0.25, -(torsoD * 0.5 + 0.004));
    addBox(body, female ? 0.42 : 0.44, 0.16, 0.27, pantsMat, 0, 0.82, 0);
    addBox(body, female ? 0.48 : 0.50, 0.20, 0.31, pantsMat, 0, 0.66, 0);
  } else if (cfg.topStyle === 'coat') {
    addBox(torso, torsoW, 0.56, torsoD + 0.01, topMat, 0, 0.02, 0);
    // Lower coat skirt
    addBox(torso, torsoW + 0.03, 0.28, torsoD + 0.03, topMat, 0, -0.34, 0.005);
    // Collar + lapel stripe
    addBox(torso, torsoW * 0.62, 0.09, torsoD + 0.03, topDarkMat, 0, 0.29, -0.01);
    addBox(torso, 0.05, 0.68, 0.02, topDarkMat, 0, -0.04, -(torsoD * 0.5 + 0.01));
  } else if (cfg.topStyle === 'hoodie') {
    addBox(torso, torsoW, 0.56, torsoD + 0.01, topMat, 0, 0.02, 0);
    // Front kangaroo pocket
    addBox(torso, torsoW * 0.62, 0.16, 0.035, topDarkMat, 0, -0.14, -(torsoD * 0.5 + 0.01));
    // Drawstrings
    addBox(torso, 0.022, 0.14, 0.018, shoeMat, -0.05, 0.16, -(torsoD * 0.5 + 0.015));
    addBox(torso, 0.022, 0.14, 0.018, shoeMat, 0.05, 0.16, -(torsoD * 0.5 + 0.015));
    // Folded hood at back of neck
    addBox(torso, torsoW * 0.62, 0.11, 0.14, topDarkMat, 0, 0.28, 0.12);
  } else if (cfg.topStyle === 'tee') {
    addBox(torso, torsoW - 0.02, 0.52, torsoD - 0.01, topMat, 0, 0.02, 0);
    // Neckline skin hint
    addBox(torso, 0.14, 0.05, 0.02, skinMat, 0, 0.255, -(torsoD * 0.5));
  } else {
    // jacket
    addBox(torso, torsoW, 0.54, torsoD, topMat, 0, 0.02, 0);
    // Collar + center zipper
    addBox(torso, torsoW * 0.58, 0.07, torsoD + 0.02, topDarkMat, 0, 0.28, 0);
    addBox(torso, 0.032, 0.50, 0.018, topDarkMat, 0, 0.01, -(torsoD * 0.5 + 0.005));
    addBox(torso, 0.02, 0.08, 0.02, metalMat, 0, 0.20, -(torsoD * 0.5 + 0.012));
  }

  // Backpack / Courier bag (on back = +Z)
  const backpack = new THREE.Group();
  body.add(backpack);
  if (cfg.backpack === 'pack') {
    addBox(backpack, 0.30, 0.40, 0.16, packMat, 0, 1.18, 0.20);
    addBox(backpack, 0.24, 0.16, 0.05, soleMat, 0, 1.08, 0.29);
    // Shoulder straps
    for (const s of [-1, 1]) {
      addBox(backpack, 0.045, 0.44, 0.03, soleMat, s * 0.12, 1.22, -0.13);
      addBox(backpack, 0.045, 0.04, 0.30, soleMat, s * 0.12, 1.44, 0.02);
    }
  } else if (cfg.backpack === 'courier') {
    addBox(backpack, 0.40, 0.46, 0.34, packMat, 0, 1.20, 0.29);
    // Reflective strip on back
    addBox(backpack, 0.36, 0.055, 0.02, makeMat('#f5f1e6', { roughness: 0.3 }), 0, 1.18, 0.465);
    // Lid seam
    addBox(backpack, 0.41, 0.05, 0.35, soleMat, 0, 1.41, 0.29);
    for (const s of [-1, 1]) {
      addBox(backpack, 0.05, 0.46, 0.03, soleMat, s * 0.13, 1.22, -0.13);
    }
  }
  backpack.visible = cfg.backpack !== 'none';

  // Head pivot at neck
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.44, 0);
  body.add(headPivot);

  // Neck
  addBox(headPivot, female ? 0.11 : 0.13, 0.11, female ? 0.11 : 0.13, skinMat, 0, 0.03, 0);
  // Head
  addBox(headPivot, female ? 0.225 : 0.24, 0.26, 0.23, skinMat, 0, 0.19, -0.01);
  // Ears
  for (const s of [-1, 1]) {
    addBox(headPivot, 0.03, 0.07, 0.05, skinMat, s * (female ? 0.122 : 0.13), 0.18, 0);
  }
  // Eyes & eyebrows (face is at -Z)
  for (const s of [-1, 1]) {
    addBox(headPivot, 0.034, 0.034, 0.016, eyeMat, s * 0.052, 0.20, -0.128);
    if (female) {
      addBox(headPivot, 0.044, 0.012, 0.016, eyeMat, s * 0.056, 0.22, -0.129);
    }
    addBox(headPivot, 0.050, 0.013, 0.016, hairMat, s * 0.052, 0.24, -0.128);
  }
  // Nose hint
  addBox(headPivot, 0.028, 0.045, 0.025, skinMat, 0, 0.165, -0.132);
  // Lip tint for female character
  if (female) {
    addBox(headPivot, 0.068, 0.018, 0.016, lipMat, 0, 0.115, -0.128);
  }

  // Beard
  const beardGroup = new THREE.Group();
  addBox(beardGroup, 0.23, 0.095, 0.07, hairMat, 0, 0.10, -0.098);
  for (const s of [-1, 1]) {
    addBox(beardGroup, 0.035, 0.09, 0.12, hairMat, s * 0.112, 0.125, -0.035);
  }
  beardGroup.visible = !!cfg.beard;
  headPivot.add(beardGroup);

  // Hair geometry (hidden if hood is worn)
  const hairGroup = new THREE.Group();
  if (cfg.hairStyle === 'short') {
    addBox(hairGroup, 0.265, 0.09, 0.255, hairMat, 0, 0.305, 0);
    addBox(hairGroup, 0.26, 0.16, 0.06, hairMat, 0, 0.21, 0.095);
    for (const s of [-1, 1]) {
      addBox(hairGroup, 0.03, 0.11, 0.12, hairMat, s * 0.12, 0.23, 0.03);
    }
  } else if (cfg.hairStyle === 'bob') {
    addBox(hairGroup, 0.275, 0.10, 0.265, hairMat, 0, 0.305, 0);
    addBox(hairGroup, 0.28, 0.24, 0.08, hairMat, 0, 0.16, 0.09);
    for (const s of [-1, 1]) {
      addBox(hairGroup, 0.045, 0.23, 0.16, hairMat, s * 0.13, 0.165, 0.02);
    }
  } else if (cfg.hairStyle === 'long') {
    addBox(hairGroup, 0.275, 0.10, 0.265, hairMat, 0, 0.305, 0);
    addBox(hairGroup, 0.27, 0.38, 0.085, hairMat, 0, 0.10, 0.098);
    for (const s of [-1, 1]) {
      addBox(hairGroup, 0.045, 0.30, 0.15, hairMat, s * 0.13, 0.13, 0.025);
    }
  } else if (cfg.hairStyle === 'ponytail') {
    addBox(hairGroup, 0.265, 0.095, 0.255, hairMat, 0, 0.305, 0);
    addBox(hairGroup, 0.26, 0.16, 0.06, hairMat, 0, 0.21, 0.095);
    // Hair tie + high ponytail extending back (+Z)
    addBox(hairGroup, 0.09, 0.06, 0.06, hatMat, 0, 0.28, 0.135);
    addBox(hairGroup, 0.085, 0.24, 0.085, hairMat, 0, 0.16, 0.17, 0.22, 0, 0);
  } else if (cfg.hairStyle === 'buns') {
    addBox(hairGroup, 0.265, 0.095, 0.255, hairMat, 0, 0.305, 0);
    addBox(hairGroup, 0.25, 0.14, 0.06, hairMat, 0, 0.21, 0.095);
    for (const s of [-1, 1]) {
      addBox(hairGroup, 0.105, 0.105, 0.105, hairMat, s * 0.135, 0.355, 0.02);
    }
  } else if (cfg.hairStyle === 'mohawk') {
    addBox(hairGroup, 0.085, 0.11, 0.24, hairMat, 0, 0.365, -0.01);
    addBox(hairGroup, 0.075, 0.06, 0.16, hairMat, 0, 0.29, 0.09);
  }
  hairGroup.visible = cfg.hairStyle !== 'bald' && cfg.hat !== 'hood';
  headPivot.add(hairGroup);

  // Glasses
  const glassesGroup = new THREE.Group();
  if (cfg.glasses === 'classic' || cfg.glasses === 'shades') {
    const lensH = cfg.glasses === 'shades' ? 0.056 : 0.046;
    const lensW = cfg.glasses === 'shades' ? 0.086 : 0.074;
    for (const s of [-1, 1]) {
      addBox(glassesGroup, lensW, lensH, 0.018, frameMat, s * 0.058, 0.20, -0.135);
      addBox(glassesGroup, lensW - 0.016, lensH - 0.016, 0.02, lensMat, s * 0.058, 0.20, -0.138);
      // Side temple arm
      addBox(glassesGroup, 0.014, 0.016, 0.15, frameMat, s * 0.125, 0.205, -0.06);
    }
    // Bridge
    addBox(glassesGroup, 0.04, 0.016, 0.018, frameMat, 0, 0.208, -0.137);
  }
  glassesGroup.visible = cfg.glasses !== 'none';
  headPivot.add(glassesGroup);

  // Hat
  const hatGroup = new THREE.Group();
  if (cfg.hat === 'cap') {
    addBox(hatGroup, 0.27, 0.095, 0.265, hatMat, 0, 0.335, 0);
    // Front visor facing -Z
    addBox(hatGroup, 0.26, 0.024, 0.13, hatDarkMat, 0, 0.295, -0.165);
  } else if (cfg.hat === 'beanie') {
    addBox(hatGroup, 0.275, 0.13, 0.27, hatMat, 0, 0.35, 0);
    addBox(hatGroup, 0.29, 0.065, 0.285, hatDarkMat, 0, 0.295, 0);
    addBox(hatGroup, 0.07, 0.07, 0.07, hatDarkMat, 0, 0.435, 0.01);
  } else if (cfg.hat === 'hood') {
    addBox(hatGroup, 0.30, 0.30, 0.26, topMat, 0, 0.21, 0.04);
    addBox(hatGroup, 0.31, 0.05, 0.28, topDarkMat, 0, 0.35, 0.03);
  } else if (cfg.hat === 'beret') {
    addBox(hatGroup, 0.30, 0.06, 0.29, hatMat, 0.02, 0.355, 0.01, 0, 0, -0.12);
    addBox(hatGroup, 0.25, 0.035, 0.24, hatDarkMat, 0, 0.315, 0);
  }
  hatGroup.visible = cfg.hat !== 'none';
  headPivot.add(hatGroup);

  // Arms
  const makeArm = (side) => {
    const pivot = new THREE.Group();
    const armX = female ? 0.228 : 0.27;
    const armW = female ? 0.105 : 0.125;
    pivot.position.set(side * armX, 1.37, 0);
    if (cfg.topStyle === 'tee' || isDress) {
      addBox(pivot, armW, 0.22, armW + 0.01, topMat, 0, -0.09, 0);
      addBox(pivot, armW - 0.018, 0.30, armW - 0.008, skinMat, 0, -0.34, 0);
    } else {
      addBox(pivot, armW, 0.46, armW + 0.01, topMat, 0, -0.22, 0);
      // Hand
      addBox(pivot, armW - 0.022, 0.11, armW - 0.018, skinMat, 0, -0.49, 0);
    }
    body.add(pivot);
    return pivot;
  };
  const armLPivot = makeArm(-1);
  const armRPivot = makeArm(1);

  // Legs
  const makeLeg = (side) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * (female ? 0.098 : 0.105), 0.78, 0);
    const legMat = (isDress || isSkirt) ? skinMat : pantsMat;
    addBox(pivot, female ? 0.135 : 0.15, 0.67, female ? 0.15 : 0.165, legMat, 0, -0.335, 0);
    // Shoe (toe pointing -Z)
    addBox(pivot, female ? 0.14 : 0.155, 0.10, 0.23, shoeMat, 0, -0.71, -0.035);
    // Sole
    addBox(pivot, female ? 0.145 : 0.16, 0.032, 0.24, soleMat, 0, -0.764, -0.035);
    body.add(pivot);
    return pivot;
  };
  const legLPivot = makeLeg(-1);
  const legRPivot = makeLeg(1);

  // Remote scooter prop (hidden by default; shown for peers in kick mode)
  const scooter = new THREE.Group();
  const sDark = makeMat('#23262b', { roughness: 0.7 });
  const sAccent = makeMat('#ffc516', { roughness: 0.45, metalness: 0.25 });
  addBox(scooter, 0.18, 0.06, 0.80, sDark, 0, 0.12, 0);
  addBox(scooter, 0.06, 0.96, 0.06, sAccent, 0, 0.62, -0.36);
  addBox(scooter, 0.50, 0.045, 0.045, sDark, 0, 1.10, -0.36);
  scooter.visible = false;
  root.add(scooter);

  // Remote drone prop (hidden by default; shown for peers in drone mode)
  const drone = new THREE.Group();
  addBox(drone, 0.34, 0.10, 0.34, sDark, 0, 0, 0);
  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(0.08, 8, 8),
    new THREE.MeshBasicMaterial({ color: hexToInt(cfg.topColor) }),
  );
  glow.position.y = -0.06;
  drone.add(glow);
  drone.visible = false;
  root.add(drone);

  const dispose = () => {
    const mats = new Set();
    const geos = new Set();
    root.traverse(obj => {
      if (obj.geometry) geos.add(obj.geometry);
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach(m => mats.add(m));
        else mats.add(obj.material);
      }
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
  };

  return {
    root,
    body,
    headPivot,
    armLPivot,
    armRPivot,
    legLPivot,
    legRPivot,
    scooter,
    drone,
    appearance: cfg,
    walkPhase: 0,
    dispose,
    options: opts,
  };
}

export function updateAvatarPose(avatar, state = {}, dt = 0) {
  if (!avatar) return;
  const mode = state.mode || 'walk';
  const speed = Number.isFinite(state.speed) ? Math.max(0, state.speed) : 0;
  const crouch = !!state.crouch;
  const airborne = !!(state.airborne || state.fly);
  const pitch = Number.isFinite(state.pitch) ? state.pitch : 0;
  const isLocal = !!state.isLocal;

  if (mode === 'drone') {
    avatar.body.visible = false;
    avatar.scooter.visible = false;
    avatar.drone.visible = !isLocal;
    return;
  }

  avatar.body.visible = true;
  avatar.drone.visible = false;
  avatar.scooter.visible = mode === 'kick' && !isLocal;

  if (mode === 'kick') {
    avatar.body.position.y = -0.02;
    avatar.body.rotation.x = -0.10;
    avatar.armLPivot.rotation.x = 0.72;
    avatar.armRPivot.rotation.x = 0.72;
    avatar.legLPivot.rotation.x = -0.08;
    avatar.legRPivot.rotation.x = 0.14;
    avatar.headPivot.rotation.x = clamp(pitch * 0.35, -0.35, 0.35);
    return;
  }

  // Smooth crouch lowering (no accumulating vertical walk bounce)
  const targetY = crouch ? -0.22 : 0;
  const k = dt > 0 ? (1 - Math.exp(-Math.max(0, dt) * 14)) : 1;
  const limbK = dt > 0 ? (1 - Math.exp(-Math.max(0, dt) * 16)) : 1;
  avatar.crouchY = (avatar.crouchY ?? 0) + (targetY - (avatar.crouchY ?? 0)) * k;
  avatar.body.position.y = avatar.crouchY;

  const moving = !airborne && speed > 0.18;
  const runFactor = moving ? clamp((speed - 3.8) / 3.8, 0, 1) : 0;
  const targetTilt = crouch ? -0.22 : (airborne ? -0.06 : -runFactor * 0.13);
  avatar.body.rotation.x += (targetTilt - avatar.body.rotation.x) * k;

  let legL = 0, legR = 0, armL = 0, armR = 0, bodyRoll = 0;
  if (airborne) {
    legL = 0.22;
    legR = -0.18;
    armL = -0.28;
    armR = -0.28;
  } else if (moving) {
    const walkWeight = clamp(speed / 3.6, 0, 1.25);
    const stepAmp = walkWeight * 0.46;
    avatar.walkPhase += Math.max(0, dt) * (4.2 + speed * 0.95);
    const sw = Math.sin(avatar.walkPhase) * stepAmp;
    legL = sw;
    legR = -sw;
    armL = -sw * 0.72;
    armR = sw * 0.72;
    bodyRoll = Math.sin(avatar.walkPhase) * 0.022 * Math.min(1, walkWeight);
  }

  avatar.legLPivot.rotation.x += (legL - avatar.legLPivot.rotation.x) * limbK;
  avatar.legRPivot.rotation.x += (legR - avatar.legRPivot.rotation.x) * limbK;
  avatar.armLPivot.rotation.x += (armL - avatar.armLPivot.rotation.x) * limbK;
  avatar.armRPivot.rotation.x += (armR - avatar.armRPivot.rotation.x) * limbK;
  avatar.body.rotation.z += (bodyRoll - avatar.body.rotation.z) * k;

  const targetHeadX = clamp(pitch * 0.45, -0.45, 0.45);
  avatar.headPivot.rotation.x += (targetHeadX - avatar.headPivot.rotation.x) * limbK;
}
