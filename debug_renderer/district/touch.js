// Pointer capture lets the left thumb keep moving while the right turns the camera.

export function isTouchDevice() {
  if (typeof window === 'undefined') return false;
  try {
    const q = new URLSearchParams(location.search);
    if (q.get('mobile') === '1' || q.get('touch') === '1') return true;
    if (q.get('mobile') === '0' || q.get('touch') === '0') return false;
  } catch {}
  return !!(
    (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
  );
}

// A radial dead zone preserves direction at every speed. A little travel
// is reserved for a measured walking pace before sprint starts at the rim.
export function stickMotion(dx,dy,radius=56){
  const dist=Math.hypot(dx,dy);
  if(!Number.isFinite(dist)||!Number.isFinite(radius)||radius<=0||dist<=radius*.18){
    return {forward:0,right:0,sprint:false};
  }
  const norm=dist/radius,magnitude=Math.min(1,(norm-.18)/.59);
  return {forward:-dy/dist*magnitude,right:dx/dist*magnitude,sprint:norm>.82};
}

export function movementAxes(player){
  const k=player.keys;
  if(player.stick)return player.stick;
  return {forward:Number(!!(k.KeyW||k.ArrowUp))-Number(!!(k.KeyS||k.ArrowDown)),
    right:Number(!!(k.KeyD||k.ArrowRight))-Number(!!(k.KeyA||k.ArrowLeft)),
    sprint:!!(k.ControlLeft||k.ControlRight)};
}

export function stickToKeys(dx,dy,radius=56){
  const {forward,right,sprint}=stickMotion(dx,dy,radius);
  const limit=Math.hypot(forward,right)*.38;
  return {KeyW:forward>limit,KeyS:forward< -limit,KeyA:right< -limit,KeyD:right>limit,ControlLeft:sprint};
}

const ICONS = {
  jump: '<path d="M12 19V6"/><path d="m6.5 11.5 5.5-5.5 5.5 5.5"/>',
  crouch: '<path d="m7 9 5 5 5-5"/><path d="M7 16h10"/>',
  interact: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8" stroke-dasharray="3 3"/>',
  car: '<path d="M4 14l2-5h12l2 5"/><rect x="3" y="13" width="18" height="5" rx="1.5"/><circle cx="7.5" cy="18" r="1.5"/><circle cx="16.5" cy="18" r="1.5"/>',
  scooter: '<path d="M13 3L5 13h6l-1 8 8-10h-6l1-8z"/>',
  light: '<path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  land: '<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 19h14"/>',
  fast: '<path d="m6 7 5 5-5 5"/><path d="m13 7 5 5-5 5"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  gas: '<path d="M12 19V5"/><path d="m6.5 10.5 5.5-5.5 5.5 5.5"/><path d="M8 19h8"/>',
  brake: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
  handbrake: '<circle cx="12" cy="12" r="8"/><path d="M10 15.5v-7h2.6a2 2 0 0 1 0 4H10"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 4 8z"/><circle cx="12" cy="13.5" r="3"/>',
  route: '<path d="M6 6h12"/><path d="M6 12h12"/><path d="M6 18h8"/>',
  seat: '<path d="M7 5v8a2 2 0 0 0 2 2h8"/><path d="M7 15v4"/><path d="M17 15v4"/><path d="M7 11h7a2 2 0 0 1 2 2v2"/>',
  stand: '<circle cx="12" cy="5.5" r="2"/><path d="M12 8v6"/><path d="M9.5 20l2.5-6 2.5 6"/><path d="M8.5 12h7"/>',
  exit: '<path d="M10 5H6a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 6 19h4"/><path d="M15 16l4-4-4-4"/><path d="M19 12H9"/>',
};

const FLY_MIN=3,FLY_MAX=120,FLY_LOG=Math.log(FLY_MAX/FLY_MIN);
export function flySpeedToSlider(speed){
  const s=Math.max(FLY_MIN,Math.min(FLY_MAX,Number.isFinite(speed)?speed:12));
  return Math.round(Math.log(s/FLY_MIN)/FLY_LOG*100);
}
export function sliderToFlySpeed(val){
  const v=Math.max(0,Math.min(100,Number.isFinite(val)?val:0));
  return FLY_MIN*Math.pow(FLY_MAX/FLY_MIN,v/100);
}

function makeEl(tag, className) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return el;
}

export class TouchControls {
  constructor(game, root) {
    this.game = game;
    this.root = root;
    this.stickPointer = null;
    this.stickOrigin = { x: 0, y: 0 };
    this.stickRadius = 46;
    this.held = new Map(); // pointerId -> { code, el }
    this.toggled = new Set(); // toggled codes (crouch, drone fast)
    this.lastLayout = '';
    this.built = false;
    this.knob = null;
    this.scheduleBtn = null;
    this.limitBtn = null;
    this.flySpeedBar = null;
    this.flySpeedRange = null;
    this.flySpeedVal = null;
    this.flySpeedHold = null;
    this.flySpeedDragging = false;
  }

  active() {
    return !!(this.game.settings.touch && !this.game.modal && !this.game.travelling && !document.body.classList.contains('cinema'));
  }

  _setKey(code, down) {
    const keys = this.game.player.keys;
    if (down) keys[code] = true;
    else if (!this._isCodeStillHeld(code)) delete keys[code];
  }

  _isCodeStillHeld(code) {
    if (this.toggled.has(code)) return true;
    for (const entry of this.held.values()) {
      if (entry.code === code) return true;
    }
    return false;
  }

  _clearStick() {
    this.stickPointer = null;
    this.game.player.stick = null;
    this.knob?.parentElement?.classList.remove('moving','sprint');
    if (this.knob) this.knob.style.transform = 'translate(0px, 0px)';
  }

  _clearFlyHold() {
    if (this.flySpeedHold) {
      clearInterval(this.flySpeedHold);
      this.flySpeedHold = null;
    }
    this.flySpeedDragging = false;
  }

  releaseAll() {
    this._clearStick();
    this._clearFlyHold();
    for (const [, entry] of this.held) {
      entry.el.classList.remove('active');
    }
    const prevHeld = [...this.held.values()].map(e => e.code);
    this.held.clear();
    for (const code of prevHeld) this._setKey(code, false);
    for (const code of [...this.toggled]) {
      this.toggled.delete(code);
      this._setKey(code, false);
    }
    if (this.root) {
      for (const btn of this.root.querySelectorAll('.touch-btn.active')) {
        btn.classList.remove('active');
      }
    }
  }

  _layoutKey() {
    const p = this.game.player;
    const passenger = this.game.passenger;
    if (this.game.mp?.ridingCar) return 'mp-car';
    if (passenger?.ride) {
      if (passenger.cam === 2) return 'passenger-free';
      if (passenger.ride.playerSeat) return 'passenger-sit';
      return 'passenger-walk';
    }
    if (passenger?.interior || passenger?.hall) return 'inside';
    if (p.mode === 'drive' || p.mode === 'kick') return p.mode;
    if (p.mode === 'drone') return 'drone';
    return 'walk';
  }

  _bindHold(btn, code) {
    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      if(!this.active())return;
      this.game.player.sound.activate();
      try { btn.setPointerCapture(e.pointerId); } catch {}
      this.held.set(e.pointerId, { code, el: btn });
      btn.classList.add('active');
      this.game.player.keys[code] = true;
    });
    const end = e => {
      const entry = this.held.get(e.pointerId);
      if (!entry) return;
      this.held.delete(e.pointerId);
      entry.el.classList.remove('active');
      this._setKey(entry.code, false);
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
    btn.addEventListener('lostpointercapture', end);
  }

  _bindTap(btn, fn) {
    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      if(!this.active())return;
      this.game.player.sound.activate();
      btn.classList.add('active');
      fn(btn);
    });
    const up = () => btn.classList.remove('active');
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('pointerleave', up);
  }

  _bindReleaseTap(btn, fn) {
    // Open only after WebView has targeted the compatibility click. Hiding
    // the HUD on pointerup can send that click to a newly created row.
    btn.addEventListener('pointerdown', e => {
      e.stopPropagation();
      if (this.active()) this.game.player.sound.activate();
    });
    btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (this.active() && !btn.hidden) fn(btn);
    });
  }

  _bindToggle(btn, code) {
    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      if(!this.active())return;
      this.game.player.sound.activate();
      if (this.toggled.has(code)) {
        this.toggled.delete(code);
        btn.classList.remove('active');
        this._setKey(code, false);
      } else {
        this.toggled.add(code);
        btn.classList.add('active');
        this.game.player.keys[code] = true;
      }
    });
  }

  _buildStick() {
    const pad = makeEl('div', 'touch-stick');
    pad.setAttribute('aria-label','Джойстик движения');
    const ring = makeEl('div', 'touch-stick-ring');
    const knob = makeEl('div', 'touch-knob');
    ring.append(knob);
    pad.append(ring);
    this.knob = knob;

    const update = (clientX, clientY) => {
      const dx = clientX - this.stickOrigin.x;
      const dy = clientY - this.stickOrigin.y;
      const dist = Math.hypot(dx, dy);
      const r = this.stickRadius;
      const scale = dist > r ? r / dist : 1;
      knob.style.transform = `translate(${(dx * scale).toFixed(1)}px, ${(dy * scale).toFixed(1)}px)`;

      const motion=stickMotion(dx,dy,r);
      this.game.player.stick=motion;
      ring.classList.toggle('moving',!!(motion.forward||motion.right));
      ring.classList.toggle('sprint',motion.sprint);
    };

    pad.addEventListener('pointerdown', e => {
      if (this.stickPointer !== null||!this.active()) return;
      e.preventDefault();
      e.stopPropagation();
      if(!this.active())return;
      this.game.player.sound.activate();
      this.stickPointer = e.pointerId;
      try { pad.setPointerCapture(e.pointerId); } catch {}
      const rect = ring.getBoundingClientRect();
      this.stickOrigin = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      this.stickRadius = Math.max(34, rect.width * 0.41);
      update(e.clientX, e.clientY);
    });
    pad.addEventListener('pointermove', e => {
      if (e.pointerId !== this.stickPointer) return;
      e.preventDefault();
      e.stopPropagation();
      update(e.clientX, e.clientY);
    });
    const end = e => {
      if (e.pointerId !== this.stickPointer) return;
      this._clearStick();
    };
    pad.addEventListener('pointerup', end);
    pad.addEventListener('pointercancel', end);
    pad.addEventListener('lostpointercapture', end);
    return pad;
  }

  _btn(iconName, label, cls = '') {
    const b = makeEl('button', 'touch-btn' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[iconName] || ''}</svg>`;
    return b;
  }

  _bindJumpHold(btn) {
    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      if(!this.active())return;
      this.game.player.sound.activate();
      try { btn.setPointerCapture(e.pointerId); } catch {}
      const wasFlying = this.game.player.fly;
      this.game.player.key('Space');
      if (wasFlying && !this.game.player.fly && this.toggled.has('ShiftLeft')) {
        this.toggled.delete('ShiftLeft');
        this._setKey('ShiftLeft', false);
        this.root?.querySelector('[data-crouch]')?.classList.remove('active');
      }
      this.held.set(e.pointerId, { code: 'Space', el: btn });
      btn.classList.add('active');
      this.game.player.keys.Space = true;
    });
    const end = e => {
      const entry = this.held.get(e.pointerId);
      if (!entry) return;
      this.held.delete(e.pointerId);
      entry.el.classList.remove('active');
      this._setKey(entry.code, false);
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
    btn.addEventListener('lostpointercapture', end);
  }

  _bindCrouchOrDown(btn) {
    btn.dataset.crouch = '1';
    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      if(!this.active())return;
      this.game.player.sound.activate();
      if (this.game.player.fly) {
        try { btn.setPointerCapture(e.pointerId); } catch {}
        this.held.set(e.pointerId, { code: 'ShiftLeft', el: btn });
        btn.classList.add('active');
        this.game.player.keys.ShiftLeft = true;
        return;
      }
      if (this.toggled.has('ShiftLeft')) {
        this.toggled.delete('ShiftLeft');
        btn.classList.remove('active');
        this._setKey('ShiftLeft', false);
      } else {
        this.toggled.add('ShiftLeft');
        btn.classList.add('active');
        this.game.player.keys.ShiftLeft = true;
      }
    });
    const end = e => {
      const entry = this.held.get(e.pointerId);
      if (!entry) return;
      this.held.delete(e.pointerId);
      entry.el.classList.remove('active');
      this._setKey(entry.code, false);
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
    btn.addEventListener('lostpointercapture', end);
  }

  _isFlying() {
    const p = this.game.player;
    return !!(p.fly || p.mode === 'drone');
  }

  _buildFlySpeed() {
    const bar = makeEl('div', 'touch-fly-speed');
    bar.hidden = !this._isFlying();
    bar.addEventListener('pointerdown', e => e.stopPropagation());
    bar.addEventListener('pointermove', e => e.stopPropagation());

    const minus = makeEl('button', 'touch-fly-step');
    minus.type = 'button';
    minus.textContent = '−';
    minus.setAttribute('aria-label', 'Медленнее');

    const mid = makeEl('div', 'touch-fly-mid');
    const val = makeEl('span', 'touch-fly-val');
    const range = makeEl('input', 'touch-fly-range');
    range.type = 'range';
    range.min = '0';
    range.max = '100';
    range.step = '1';
    range.setAttribute('aria-label', 'Скорость полёта');

    const plus = makeEl('button', 'touch-fly-step');
    plus.type = 'button';
    plus.textContent = '+';
    plus.setAttribute('aria-label', 'Быстрее');

    const nudge = dir => {
      if (!this.active() || !this._isFlying()) return;
      const factor = dir > 0 ? 1.12 : 1 / 1.12;
      this.game.player.setFlySpeed(this.game.player.flySpeed * factor, true);
      this._syncFlySpeed(true);
    };
    const bindStep = (btn, dir) => {
      btn.addEventListener('pointerdown', e => {
        e.preventDefault();
        e.stopPropagation();
        if (!this.active() || !this._isFlying()) return;
        this.game.player.sound.activate();
        try { btn.setPointerCapture(e.pointerId); } catch {}
        btn.classList.add('active');
        this._clearFlyHold();
        nudge(dir);
        this.flySpeedHold = setInterval(() => nudge(dir), 110);
      });
      const stop = () => {
        btn.classList.remove('active');
        this._clearFlyHold();
      };
      btn.addEventListener('pointerup', stop);
      btn.addEventListener('pointercancel', stop);
      btn.addEventListener('lostpointercapture', stop);
    };
    bindStep(minus, -1);
    bindStep(plus, 1);

    range.addEventListener('pointerdown', e => {
      e.stopPropagation();
      this.flySpeedDragging = true;
      if (this.active()) this.game.player.sound.activate();
    });
    const endDrag = () => { this.flySpeedDragging = false; };
    range.addEventListener('pointerup', endDrag);
    range.addEventListener('pointercancel', endDrag);
    range.addEventListener('change', endDrag);
    range.addEventListener('input', e => {
      e.stopPropagation();
      if (!this.active() || !this._isFlying()) return;
      this.game.player.setFlySpeed(sliderToFlySpeed(Number(range.value)), true);
      val.textContent = Math.round(this.game.player.flySpeed * 3.6) + ' км/ч';
    });

    mid.append(val, range);
    bar.append(minus, mid, plus);
    this.flySpeedBar = bar;
    this.flySpeedRange = range;
    this.flySpeedVal = val;
    this._syncFlySpeed(true);
    return bar;
  }

  _syncFlySpeed(force = false) {
    if (!this.flySpeedBar) return;
    const flying = this._isFlying();
    if (this.flySpeedBar.hidden === flying) {
      this.flySpeedBar.hidden = !flying;
      if (!flying) this._clearFlyHold();
    }
    if (!flying) return;
    const kmh = Math.round(this.game.player.flySpeed * 3.6) + ' км/ч';
    if (this.flySpeedVal && this.flySpeedVal.textContent !== kmh) {
      this.flySpeedVal.textContent = kmh;
    }
    if (this.flySpeedRange && (force || !this.flySpeedDragging)) {
      const target = String(flySpeedToSlider(this.game.player.flySpeed));
      if (this.flySpeedRange.value !== target) this.flySpeedRange.value = target;
    }
  }

  _rebuild(layout) {
    this.releaseAll();
    this.root.replaceChildren();
    this.knob = null;
    this.scheduleBtn = null;
    this.limitBtn = null;
    this.flySpeedBar = null;
    this.flySpeedRange = null;
    this.flySpeedVal = null;

    const left = makeEl('div', 'touch-left');
    const right = makeEl('div', 'touch-right');

    if (layout === 'drive' || layout === 'kick') {
      const steer = makeEl('div', 'touch-steer');
      const l = this._btn('left', 'Влево', 'touch-lg');
      const r = this._btn('right', 'Вправо', 'touch-lg');
      this._bindHold(l, 'KeyA');
      this._bindHold(r, 'KeyD');
      steer.append(l, r);
      left.append(steer);

      const topRow = makeEl('div', 'touch-row');
      if (layout === 'drive') {
        const limit = this._btn('', 'Ограничитель скорости', 'touch-sm touch-limit');
        this._bindTap(limit, () => {
          this.game.player.key('KeyX');
          this._syncLimitBtn();
        });
        this.limitBtn = limit;
        topRow.append(limit);
        this._syncLimitBtn();
      }
      const hand = this._btn(layout==='kick'?'crouch':'handbrake', layout==='kick'?'Медленный ход':'Ручник', 'touch-sm');
      const cam = this._btn('camera', 'Сменить камеру', 'touch-sm');
      const exit = this._btn('exit', 'Выйти', 'touch-sm');
      this._bindHold(hand, layout==='kick'?'ShiftLeft':'Space');
      this._bindTap(cam, () => this.game.player.key('KeyV'));
      this._bindTap(exit, () => this.game.player.key('KeyE'));
      topRow.append(hand, cam, exit);

      const pedals = makeEl('div', 'touch-pedals');
      const brake = this._btn('brake', layout==='kick'?'Тормоз':'Тормоз / задний ход', 'touch-brake');
      const gas = this._btn('gas', 'Газ', 'touch-gas');
      this._bindHold(brake, 'KeyS');
      this._bindHold(gas, 'KeyW');
      pedals.append(brake, gas);

      right.append(topRow, pedals);
    } else if (layout === 'mp-car') {
      const row = makeEl('div', 'touch-row');
      const cam = this._btn('camera', 'Сменить камеру', 'touch-md');
      const exit = this._btn('exit', 'Выйти', 'touch-md');
      this._bindTap(cam, () => this.game.mp.cyclePassengerCamera());
      this._bindTap(exit, () => this.game.mp.exitCarPassenger());
      row.append(cam, exit);
      right.append(row);
    } else if (layout === 'passenger-walk' || layout === 'passenger-sit' || layout === 'passenger-free') {
      if (layout === 'passenger-walk' || layout === 'passenger-free') {
        left.append(this._buildStick());
      }
      const topRow = makeEl('div', 'touch-row');
      const cam = this._btn('camera', 'Сменить камеру', 'touch-sm');
      const route = this._btn('route', 'Маршрут', 'touch-sm');
      this._bindTap(cam, () => this.game.passenger.cycleCamera());
      this._bindReleaseTap(route, () => this.game.passenger.routeMenu());
      topRow.append(cam, route);

      if (layout === 'passenger-walk') {
        const cluster = makeEl('div', 'touch-cluster');
        const use = this._btn('interact', 'Действие', 'slot-top touch-md');
        const crouch = this._btn('crouch', 'Присесть', 'slot-left touch-md');
        const sit = this._btn('seat', 'Сесть на место', 'slot-main');
        this._bindTap(use, () => this.game.interact(0, 0));
        this._bindToggle(crouch, 'ShiftLeft');
        this._bindTap(sit, () => {
          this.game.passenger.clickSeat(0, 0, true, true);
          this.sync();
        });
        cluster.append(use, crouch, sit);
        right.append(topRow, cluster);
      } else if (layout === 'passenger-sit') {
        const cluster = makeEl('div', 'touch-cluster');
        const use = this._btn('interact', 'Действие', 'slot-top touch-md');
        const stand = this._btn('stand', 'Встать с места', 'slot-main');
        this._bindTap(use, () => this.game.interact(0, 0));
        this._bindTap(stand, () => {
          this.game.passenger.standUp(true);
          this.sync();
        });
        cluster.append(use, stand);
        right.append(topRow, cluster);
      } else {
        const cluster = makeEl('div', 'touch-cluster');
        const up = this._btn('up', 'Выше', 'slot-top');
        const down = this._btn('down', 'Ниже', 'slot-main');
        this._bindHold(up, 'Space');
        this._bindHold(down, 'ShiftLeft');
        cluster.append(up, down);
        right.append(topRow, cluster);
      }
    } else if (layout === 'drone') {
      left.append(this._buildFlySpeed(), this._buildStick());
      const cluster = makeEl('div', 'touch-cluster');
      const up = this._btn('up', 'Выше', 'slot-top');
      const down = this._btn('down', 'Ниже', 'slot-main');
      const fast = this._btn('fast', 'Ускорение', 'slot-left touch-md');
      const land = this._btn('land', 'Спуститься на землю', 'slot-alt touch-md');
      this._bindHold(up, 'Space');
      this._bindHold(down, 'ShiftLeft');
      this._bindToggle(fast, 'ControlLeft');
      this._bindTap(land, () => this.game.player.key('Digit1'));
      cluster.append(land, up, fast, down);
      right.append(cluster);
    } else {
      // Keep essential actions under the same thumb when entering a building.
      if (layout !== 'inside') left.append(this._buildFlySpeed());
      left.append(this._buildStick());

      const utils = makeEl('div', 'touch-util-col');
      const schedule = this._btn('route', 'Расписание', 'touch-sm');
      schedule.hidden = !(this.game.passenger?.stops?.length > 0);
      this._bindReleaseTap(schedule, () => this.game.openTimetable());
      this.scheduleBtn = schedule;

      const car = this._btn('car', 'Сесть в машину', 'touch-sm');
      this._bindTap(car, () => this.game.player.key('KeyE'));
      utils.append(schedule);
      if(layout!=='inside'){
        const cam = this._btn('camera', 'Вид от 1-го / 3-го лица', 'touch-sm');
        this._bindTap(cam, () => this.game.player.toggleThirdPerson());
        utils.append(cam, car);
      }

      const cluster = makeEl('div', 'touch-cluster');
      const jump = this._btn('jump', 'Прыжок / Вверх (двойное нажатие — полёт)', 'slot-alt');
      const use = this._btn('interact', 'Действие', 'slot-top touch-md');
      const crouch = this._btn('crouch', 'Присесть / Вниз', 'slot-left touch-md');
      this._bindJumpHold(jump);
      this._bindTap(use, () => this.game.interact(0, 0));
      this._bindCrouchOrDown(crouch);
      jump.classList.replace('slot-alt','slot-main');
      if(layout!=='inside')cluster.append(jump);
      cluster.append(use, crouch);

      right.append(utils, cluster);
    }

    this.root.dataset.layout=layout;
    this.root.append(left, right);
    this.lastLayout = layout;
    this.built = true;
  }

  _syncLimitBtn() {
    if (!this.limitBtn) return;
    const kmh = this.game.player.car?.getTelemetry?.()?.speedLimitKmh ?? 0;
    this.limitBtn.textContent = kmh > 0 ? String(kmh) : 'MAX';
    this.limitBtn.classList.toggle('lit', kmh > 0);
  }

  sync() {
    if (!this.root) return;
    const on = this.active();
    const reticle = document.getElementById('reticle');
    if (reticle && !document.pointerLockElement) {
      reticle.hidden = !(on && this.game.passenger?.ride && !this.game.passenger.cam);
    }
    document.body.classList.toggle('mobile-ui', !!this.game.settings.touch);
    if (!on) {
      if (!this.root.hidden) {
        this.root.hidden = true;
        this.releaseAll();
      }
      return;
    }
    const layout = this._layoutKey();
    if (!this.built || layout !== this.lastLayout) {
      this._rebuild(layout);
    }
    if (this.scheduleBtn) {
      this.scheduleBtn.hidden = !(this.game.passenger?.stops?.length > 0);
    }
    if (this.limitBtn) {
      this._syncLimitBtn();
    }
    if (this.flySpeedBar) {
      this._syncFlySpeed();
    }
    if(this.root.hidden)this.root.hidden = false;
  }
}
