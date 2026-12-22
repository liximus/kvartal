import * as THREE from '../vendor/three.js';
import {
  DEFAULT_CHARACTER,
  CHARACTER_PRESETS,
  SKIN_PALETTE,
  HAIR_PALETTE,
  CLOTH_PALETTE,
  PANTS_PALETTE,
  SHOE_PALETTE,
  GENDERS,
  HAIR_STYLES,
  HAT_STYLES,
  GLASSES_STYLES,
  TOP_STYLES,
  BACKPACK_STYLES,
  buildAvatar,
  updateAvatarPose,
  sanitizeCharacter,
  randomCharacter,
  saveCharacter,
} from './avatar.js';
import { $, node } from './icons.js';

const GENDER_LABELS = {
  male: 'Мужской',
  female: 'Женский',
};

const HAIR_LABELS = {
  short: 'Короткие',
  long: 'Длинные',
  bob: 'Каре',
  ponytail: 'Хвост',
  buns: 'Пучки',
  mohawk: 'Ирокез',
  bald: 'Нет',
};

const HAT_LABELS = {
  none: 'Нет',
  cap: 'Кепка',
  beanie: 'Шапка',
  hood: 'Капюшон',
  beret: 'Берет',
};

const GLASSES_LABELS = {
  none: 'Нет',
  classic: 'Очки',
  shades: 'Тёмные',
};

const TOP_LABELS = {
  jacket: 'Куртка',
  hoodie: 'Худи',
  tee: 'Футболка',
  coat: 'Пальто',
  dress: 'Платье',
  skirt: 'Юбка',
};

const BACKPACK_LABELS = {
  none: 'Нет',
  pack: 'Рюкзак',
  courier: 'Короб',
};

export class CharacterEditor {
  constructor(game) {
    this.game = game;
    this.draft = sanitizeCharacter(game.character || DEFAULT_CHARACTER);
    this.pose = 'idle';
    this.yaw = Math.PI + 0.35; // face camera with slight 3/4 turn
    this.dragging = null;
    this.raf = 0;
    this.lastFrame = 0;

    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.avatar = null;
    this.controlsBuilt = false;
    this.syncers = [];
  }

  _ensurePreview() {
    if (this.renderer) return;
    const canvas = $('char-preview');
    if (!canvas) return;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
    this.camera.position.set(0, 1.18, 3.65);
    this.camera.lookAt(0, 0.94, 0);

    const hemi = new THREE.HemisphereLight(0xf3f7ff, 0x3b4958, 1.25);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff4e0, 1.45);
    key.position.set(2.5, 4.2, 3.2);
    key.castShadow = true;
    key.shadow.mapSize.set(512, 512);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 12;
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x7cc4ff, 0.72);
    rim.position.set(-2.6, 2.2, -2.8);
    this.scene.add(rim);

    // Subtle circular pedestal
    const pedGeo = new THREE.CylinderGeometry(0.68, 0.74, 0.08, 32);
    const pedMat = new THREE.MeshStandardMaterial({
      color: 0x1e2e3d,
      roughness: 0.78,
      metalness: 0.18,
    });
    const pedestal = new THREE.Mesh(pedGeo, pedMat);
    pedestal.position.y = -0.04;
    pedestal.receiveShadow = true;
    this.scene.add(pedestal);

    const ringGeo = new THREE.RingGeometry(0.66, 0.70, 48);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffca66, side: THREE.DoubleSide, transparent: true, opacity: 0.45 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.002;
    this.scene.add(ring);

    // Turntable drag rotation
    canvas.addEventListener('pointerdown', e => {
      this.dragging = { id: e.pointerId, x: e.clientX };
      try { canvas.setPointerCapture(e.pointerId); } catch {}
    });
    canvas.addEventListener('pointermove', e => {
      if (!this.dragging || this.dragging.id !== e.pointerId) return;
      const dx = e.clientX - this.dragging.x;
      this.dragging.x = e.clientX;
      this.yaw += dx * 0.012;
    });
    const stopDrag = e => {
      if (this.dragging && this.dragging.id === e.pointerId) this.dragging = null;
    };
    canvas.addEventListener('pointerup', stopDrag);
    canvas.addEventListener('pointercancel', stopDrag);
    canvas.addEventListener('lostpointercapture', stopDrag);

    this._rebuildAvatar();
  }

  _resizePreview() {
    if (!this.renderer || !this.camera) return;
    const canvas = $('char-preview');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width || 280));
    const h = Math.max(160, Math.round(rect.height || 340));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _rebuildAvatar() {
    if (!this.scene) return;
    if (this.avatar) {
      this.scene.remove(this.avatar.root);
      this.avatar.dispose?.();
      this.avatar = null;
    }
    this.avatar = buildAvatar(this.draft, { preview: true });
    this.avatar.root.rotation.y = this.yaw;
    this.scene.add(this.avatar.root);
  }

  _apply(patch, persist = true) {
    this.draft = sanitizeCharacter({ ...this.draft, ...patch });
    this._rebuildAvatar();
    for (const fn of this.syncers) fn();
    if (persist) {
      saveCharacter(this.draft);
      this.game.character = { ...this.draft };
      this.game.player.setCharacter(this.draft);
      this.game.mp?.syncAppearance(this.draft);
    }
  }

  _buildControls() {
    if (this.controlsBuilt) return;
    const container = $('char-controls');
    if (!container) return;
    this.controlsBuilt = true;
    container.replaceChildren();
    this.syncers = [];

    const addSection = (title) => {
      const h = node('h3', title, 'char-sec-title');
      container.append(h);
      const grp = node('div', null, 'char-sec-body');
      container.append(grp);
      return grp;
    };

    const addPills = (parent, key, options, labels) => {
      const row = node('div', null, 'char-pills');
      const buttons = [];
      for (const opt of options) {
        const btn = node('button', labels[opt] || opt);
        btn.type = 'button';
        btn.onclick = () => this._apply({ [key]: opt });
        row.append(btn);
        buttons.push([opt, btn]);
      }
      parent.append(row);
      this.syncers.push(() => {
        for (const [opt, btn] of buttons) {
          btn.classList.toggle('on', this.draft[key] === opt);
        }
      });
    };

    const addSwatches = (parent, label, key, palette) => {
      const wrap = node('div', null, 'char-color-row');
      if (label) wrap.append(node('span', label, 'char-sub-label'));
      const list = node('div', null, 'char-swatches');
      const buttons = [];
      for (const hex of palette) {
        const sw = node('button', null, 'char-swatch');
        sw.type = 'button';
        sw.style.background = hex;
        sw.title = hex;
        sw.setAttribute('aria-label', hex);
        sw.onclick = () => this._apply({ [key]: hex });
        list.append(sw);
        buttons.push([hex.toLowerCase(), sw]);
      }
      const picker = node('input', null, 'char-picker');
      picker.type = 'color';
      picker.title = 'Свой цвет';
      picker.oninput = () => this._apply({ [key]: picker.value });
      list.append(picker);
      wrap.append(list);
      parent.append(wrap);
      this.syncers.push(() => {
        const cur = String(this.draft[key] || '').toLowerCase();
        for (const [hex, sw] of buttons) sw.classList.toggle('on', hex === cur);
        picker.value = cur;
      });
    };

    const addRange = (parent, label, key, min, max, step, fmt) => {
      const row = node('label', null, 'char-range-row');
      row.append(node('span', label));
      const ctl = node('div', null, 'char-range-ctl');
      const input = node('input');
      input.type = 'range';
      input.min = min;
      input.max = max;
      input.step = step;
      const val = node('small');
      input.oninput = () => this._apply({ [key]: Number(input.value) });
      ctl.append(input, val);
      row.append(ctl);
      parent.append(row);
      this.syncers.push(() => {
        input.value = String(this.draft[key]);
        val.textContent = fmt(this.draft[key]);
      });
    };

    // Identity & Presets
    const idGrp = addSection('Имя и готовые образы');
    const nickRow = node('label', null, 'char-nick-row');
    nickRow.append(node('span', 'Ник'));
    const nickInput = node('input');
    nickInput.type = 'text';
    nickInput.id = 'char-nick';
    nickInput.maxLength = 20;
    nickInput.autocomplete = 'off';
    nickInput.placeholder = 'Игрок';
    nickInput.onchange = () => {
      this.game.mp?.setNick(nickInput.value);
      const mpNick = $('mp-nick');
      if (mpNick) mpNick.value = this.game.mp?.nick || '';
    };
    nickRow.append(nickInput);
    idGrp.append(nickRow);
    this.syncers.push(() => {
      if (this.game.mp && document.activeElement !== nickInput) {
        nickInput.value = this.game.mp.nick;
      }
    });

    const presetRow = node('div', null, 'char-pills char-presets');
    for (const p of CHARACTER_PRESETS) {
      const b = node('button', p.name);
      b.type = 'button';
      b.onclick = () => this._apply(p.data);
      presetRow.append(b);
    }
    idGrp.append(presetRow);

    // Appearance: gender, skin, hair, beard, proportions
    const faceGrp = addSection('Внешность');
    faceGrp.append(node('span', 'Пол / силуэт', 'char-sub-label'));
    const genderRow = node('div', null, 'char-pills');
    const genderBtns = [];
    for (const opt of GENDERS) {
      const btn = node('button', GENDER_LABELS[opt]);
      btn.type = 'button';
      btn.onclick = () => {
        const patch = { gender: opt };
        if (opt === 'female' && this.draft.beard) patch.beard = false;
        this._apply(patch);
      };
      genderRow.append(btn);
      genderBtns.push([opt, btn]);
    }
    faceGrp.append(genderRow);
    this.syncers.push(() => {
      for (const [opt, btn] of genderBtns) btn.classList.toggle('on', this.draft.gender === opt);
    });
    addSwatches(faceGrp, 'Тон кожи', 'skin', SKIN_PALETTE);
    faceGrp.append(node('span', 'Причёска', 'char-sub-label'));
    addPills(faceGrp, 'hairStyle', HAIR_STYLES, HAIR_LABELS);
    addSwatches(faceGrp, 'Цвет волос', 'hairColor', HAIR_PALETTE);

    const beardRow = node('label', null, 'char-toggle-row');
    beardRow.append(node('span', 'Борода'));
    const beardChk = node('input');
    beardChk.type = 'checkbox';
    beardChk.onchange = () => this._apply({ beard: beardChk.checked });
    beardRow.append(beardChk);
    faceGrp.append(beardRow);
    this.syncers.push(() => { beardChk.checked = !!this.draft.beard; });

    addRange(faceGrp, 'Рост', 'height', 0.88, 1.14, 0.01, v => Math.round(v * 175) + ' см');
    addRange(faceGrp, 'Телосложение', 'build', 0.88, 1.14, 0.01, v => Math.round(v * 100) + '%');

    // Clothes
    const clothGrp = addSection('Одежда и обувь');
    clothGrp.append(node('span', 'Верх', 'char-sub-label'));
    addPills(clothGrp, 'topStyle', TOP_STYLES, TOP_LABELS);
    addSwatches(clothGrp, 'Цвет верха', 'topColor', CLOTH_PALETTE);
    addSwatches(clothGrp, 'Брюки', 'pantsColor', PANTS_PALETTE);
    addSwatches(clothGrp, 'Обувь', 'shoesColor', SHOE_PALETTE);

    // Accessories
    const accGrp = addSection('Аксессуары');
    accGrp.append(node('span', 'Головной убор', 'char-sub-label'));
    addPills(accGrp, 'hat', HAT_STYLES, HAT_LABELS);
    addSwatches(accGrp, 'Цвет убора', 'hatColor', CLOTH_PALETTE);
    accGrp.append(node('span', 'Очки', 'char-sub-label'));
    addPills(accGrp, 'glasses', GLASSES_STYLES, GLASSES_LABELS);
    accGrp.append(node('span', 'За спиной', 'char-sub-label'));
    addPills(accGrp, 'backpack', BACKPACK_STYLES, BACKPACK_LABELS);
    addSwatches(accGrp, 'Цвет рюкзака', 'backpackColor', CLOTH_PALETTE);

    // Static modal buttons
    const poseBar = $('char-poses');
    if (poseBar) {
      poseBar.querySelectorAll('button[data-pose]').forEach(btn => {
        btn.onclick = () => {
          this.pose = btn.dataset.pose;
          poseBar.querySelectorAll('button[data-pose]').forEach(x => x.classList.toggle('on', x === btn));
        };
      });
    }
    const randBtn = $('char-random');
    if (randBtn) randBtn.onclick = () => this._apply(randomCharacter());
    const resetBtn = $('char-reset');
    if (resetBtn) resetBtn.onclick = () => this._apply(DEFAULT_CHARACTER);

    const thirdChk = $('char-third-person');
    if (thirdChk) {
      thirdChk.onchange = () => {
        this.game.player.toggleThirdPerson(thirdChk.checked);
        this.game.refresh(true);
      };
      this.syncers.push(() => { thirdChk.checked = !!this.game.player.thirdPerson; });
    }
  }

  _tick = (now) => {
    if (!this.renderer || this.game.modal !== 'char') {
      this.raf = 0;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - (this.lastFrame || now)) * 0.001));
    this.lastFrame = now;
    if (this.avatar) {
      if (!this.dragging && this.pose === 'idle') {
        this.yaw += dt * 0.22;
      }
      this.avatar.root.rotation.y = this.yaw;
      const speed = this.pose === 'run' ? 6.2 : this.pose === 'walk' ? 2.6 : 0;
      updateAvatarPose(this.avatar, { mode: 'walk', speed, crouch: false, isLocal: true }, dt);
    }
    this.renderer.render(this.scene, this.camera);
    this.raf = requestAnimationFrame(this._tick);
  };

  open() {
    this.draft = sanitizeCharacter(this.game.character || DEFAULT_CHARACTER);
    this._buildControls();
    this._ensurePreview();
    this._rebuildAvatar();
    for (const fn of this.syncers) fn();
    requestAnimationFrame(() => this._resizePreview());
    if (!this.raf) {
      this.lastFrame = performance.now();
      this.raf = requestAnimationFrame(this._tick);
    }
  }

  close() {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.dragging = null;
  }
}
