import * as THREE from '../vendor/three.js';
import { clamp } from '../district/geometry.js';
import { buildAvatar, updateAvatarPose } from '../district/avatar.js';
import { cabins, worldPoint } from '../district/carriages.js';
import { occupants } from '../district/passengers.js';
import { lanes, inJunction } from '../district/traffic.js';
import { travelOffset } from '../district/life.js';
import { STORYBOARD } from './storyboard.js';
import { TrailerMusic } from './music.js';
import { Graphics } from './graphics.js';

const easeInOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / Math.max(1e-5, b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const angleDiff = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const unwrap = (from, to) => from + angleDiff(from, to);

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (
    (2 * p1) +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

// Evaluate polyline distance, point, and lookahead target
function polylineMetrics(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  return { pts, cum, total: cum[cum.length - 1] || 1 };
}

function samplePolyline(poly, dist) {
  const d = clamp(dist, 0, poly.total);
  let i = 0;
  while (i < poly.cum.length - 2 && poly.cum[i + 1] < d) i++;
  const segLen = Math.max(1e-5, poly.cum[i + 1] - poly.cum[i]);
  const u = clamp((d - poly.cum[i]) / segLen, 0, 1);
  const a = poly.pts[i], b = poly.pts[i + 1];
  const x = a[0] + (b[0] - a[0]) * u;
  const y = a[1] + (b[1] - a[1]) * u;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  // Engine yaw convention: forward = (-sin(yaw), cos(yaw))
  const yaw = Math.atan2(-dx, dy);
  return { x, y, yaw, dx: dx / segLen, dy: dy / segLen };
}

function closestOnPolyline(poly, x, y) {
  let bestD = Infinity, bestS = 0;
  for (let i = 0; i < poly.pts.length - 1; i++) {
    const a = poly.pts[i], b = poly.pts[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-6 ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / len2, 0, 1) : 0;
    const px = a[0] + dx * t, py = a[1] + dy * t;
    const dist = Math.hypot(x - px, y - py);
    if (dist < bestD) {
      bestD = dist;
      bestS = poly.cum[i] + Math.sqrt(len2) * t;
    }
  }
  return { s: bestS, dist: bestD };
}

function makeNameplate(label) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const ctx = c.getContext('2d');
  ctx.font = '600 28px "Adwaita Sans", system-ui, sans-serif';
  const tw = ctx.measureText(label).width;
  const bw = Math.min(240, tw + 36);
  const bx = (256 - bw) / 2;
  ctx.fillStyle = 'rgba(10, 12, 16, 0.72)';
  ctx.beginPath();
  ctx.roundRect(bx, 10, bw, 42, 12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(224, 192, 136, 0.45)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#f8f6f0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(1.35, 0.34, 1);
  sp.position.set(0, 2.08, 0);
  return { sprite: sp, dispose: () => { tex.dispose(); mat.dispose(); } };
}

const CITY_ORIGINS = {
  moscow: { name: 'Москва', prefix: '', lat: 55.8419, lon: 37.5176 },
  spb:    { name: 'Санкт-Петербург', lat: 59.938676, lon: 30.314494 },
  london: { name: 'Лондон', lat: 51.507446, lon: -.127765 },
};

export class TrailerDirector {
  constructor(game, query) {
    this.game = game;
    this.query = query;
    this.manual = query.get('record') === '1';
    this.fps = Math.max(15, Math.min(120, Number(query.get('fps')) || 30));
    this.scenes = this._selectScenes(query.get('scenes'));
    this.overrideFrame = true;
    this.playing = !this.manual;
    this.freeCam = false;
    this.music = new TrailerMusic();

    this.cityCache = new Map();
    const origin = game.world.info.origin;
    const match = Object.entries(CITY_ORIGINS).find(([,c]) =>
      origin && Math.abs(c.lat-origin[0])+Math.abs(c.lon-origin[1]) < .000002);
    this.currentCity = match?.[0] ?? 'custom';
    this.cityCache.set(this.currentCity, game.world.info);

    this.activeTrain = null;
    this.activeBus = null;
    this.friendsActors = [];
    this.activePoly = null;
    this.entering = true;

    let acc = 0;
    this.timeline = this.scenes.map((scene, index) => {
      const start = acc;
      const duration = Math.max(1, Number(scene.duration) || 8);
      acc += duration;
      const scoreStart = STORYBOARD.slice(0, STORYBOARD.indexOf(scene))
        .reduce((sum, shot) => sum + shot.duration, 0);
      return { index, scene, start, end: acc, duration, scoreStart };
    });
    this.totalDuration = acc;
    this.time = 0;
    this.activeIndex = -1;
    this.lastNow = 0;
    this.carSwitched = false;
  }

  _selectScenes(filter) {
    if (!filter) return STORYBOARD.slice();
    const wanted = new Set(filter.split(',').map(s => s.trim()).filter(Boolean));
    const filtered = STORYBOARD.filter(s => wanted.has(s.id));
    if (!filtered.length) throw Error('Нет подходящих сцен трейлера: ' + filter);
    return filtered;
  }

  async init() {
    this._injectStyles();
    this._buildDOM();
    this._bindKeys();

    this.game.close(true);
    this.game.settings.adaptive = false;
    this.game.settings.stats = false;
    this.game.settings.life = true;
    this.game.settings.audio = false;
    this.game.settings.trees = true;
    this.game.settings.shadows = true;
    if (this.query.get('quality') == null) this.game.settings.quality = 2;
    // Extended chunk draw distance & softer horizon fog specifically for cinematic trailer views
    this.game.world.trailerRange = 1.32;
    this.game.settings.trailerShadows = true;
    this.game.settings.trailerFogScale = 0.78;
    this.game.view.camera.far = 2500;
    this.game.view.camera.updateProjectionMatrix();
    this.game.view.scale(1);
    this.game.refresh(false);
    await document.fonts.load('840 82px Adwaita', 'Квартал');

    window.__trailer = {
      director: this,
      totalDuration: this.totalDuration,
      scenes: this.timeline.map(t => ({
        id: t.scene.id,
        label: t.scene.label || t.scene.id,
        start: t.start,
        scoreStart: t.scoreStart,
        end: t.end,
        duration: t.duration,
        mode: t.scene.mode,
        city: t.scene.city || 'moscow',
        weather: t.scene.weather,
        mood: t.scene.mood || 'city',
        announce: t.scene.announce || null,
        locationTag: t.scene.locationTag || '',
        transition: t.scene.transition || 'crossfade',
        intensity: t.scene.intensity ?? 0.6,
      })),
      preloadAll: () => this.preloadAll(),
      seek: (sec) => this.seek(sec),
      step: (dt) => this.step(dt),
      getState: () => ({
        time: this.time,
        totalDuration: this.totalDuration,
        sceneId: this.timeline[this.activeIndex]?.scene.id || null,
        done: this.time >= this.totalDuration,
      }),
    };

    await this._enterScene(0, true);
    this._applyTime(0);
    window.__trailer.ready = true;

    if (!this.manual) {
      this.lastNow = performance.now();
      const unlock = () => {
        if (this.playing && !this.music.muted) this.music.start();
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
      };
      window.addEventListener('pointerdown', unlock, { once: true });
      window.addEventListener('keydown', unlock, { once: true });
    }
  }

  _injectStyles() {
    if (document.getElementById('trailer-css')) return;
    const link = document.createElement('link');
    link.id = 'trailer-css';
    link.rel = 'stylesheet';
    link.href = './trailer/trailer.css';
    document.head.appendChild(link);
  }

  _buildDOM() {
    const root = document.createElement('div');
    root.id = 'trailer-root';
    document.body.appendChild(root);
    this.root = root;
    this.graphics = new Graphics(root);

    this.toast = document.createElement('div');
    this.toast.className = 'tr-toast';
    document.body.appendChild(this.toast);

    if (!this.manual) {
      const bar = document.createElement('div');
      bar.id = 'trailer-controls';
      bar.innerHTML = `
        <button data-act="prev" title="Предыдущая сцена (←)">⏮</button>
        <button data-act="play" title="Пауза / Плей (Space)">⏸</button>
        <button data-act="next" title="Следующая сцена (→)">⏭</button>
        <div class="tr-timeline"><div class="tr-timeline-fill"></div></div>
        <span class="tr-time">0:00 / 0:00</span>
        <span class="tr-scene-name"></span>
        <button data-act="music" title="Музыка (M)">🔊</button>
        <button data-act="copy" title="Копировать камеру (C)">📷 C</button>
        <button data-act="free" title="Свободная камера (F)">✈ F</button>
        <button data-act="hide" title="Скрыть панель (H)">✕</button>
      `;
      document.body.appendChild(bar);
      this.controlsBar = bar;
      this.elPlayBtn = bar.querySelector('[data-act="play"]');
      this.elMusicBtn = bar.querySelector('[data-act="music"]');
      this.elTimeline = bar.querySelector('.tr-timeline');
      this.elTimelineFill = bar.querySelector('.tr-timeline-fill');
      this.elTime = bar.querySelector('.tr-time');
      this.elSceneName = bar.querySelector('.tr-scene-name');

      bar.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-act]');
        if (!btn) return;
        const act = btn.dataset.act;
        if (act === 'play') this.togglePlay();
        else if (act === 'prev') this.jumpScene(-1);
        else if (act === 'next') this.jumpScene(1);
        else if (act === 'music') this.toggleMusic();
        else if (act === 'copy') this.copyCameraPose();
        else if (act === 'free') this.toggleFreeCam();
        else if (act === 'hide') bar.classList.add('hidden');
      });

      this.elTimeline.addEventListener('click', (e) => {
        const rect = this.elTimeline.getBoundingClientRect();
        const frac = clamp((e.clientX - rect.left) / rect.width, 0, 1);
        this.seek(frac * this.totalDuration);
      });
    }
  }

  _bindKeys() {
    if (this.manual) return;
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      const shortcuts = this.freeCam ? ['KeyC','KeyH','KeyF'] : ['KeyC','KeyH','KeyF','Space','ArrowRight','ArrowLeft','KeyM'];
      if (shortcuts.includes(e.code)) e.stopImmediatePropagation();
      if (e.code === 'KeyC') { e.preventDefault(); this.copyCameraPose(); }
      else if (e.code === 'KeyH') { e.preventDefault(); this.controlsBar?.classList.toggle('hidden'); }
      else if (e.code === 'KeyF') { e.preventDefault(); this.toggleFreeCam(); }
      else if (this.freeCam) return;
      else if (e.code === 'Space') { e.preventDefault(); this.togglePlay(); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); this.jumpScene(1); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); this.jumpScene(-1); }
      else if (e.code === 'KeyM') { e.preventDefault(); this.toggleMusic(); }
    }, true);
  }

  _showToast(msg) {
    if (this.manual) return;
    this.toast.textContent = msg;
    this.toast.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.toast.classList.remove('show'), 2400);
  }

  togglePlay() {
    this.playing = !this.playing;
    if (this.elPlayBtn) this.elPlayBtn.textContent = this.playing ? '⏸' : '▶';
    if (this.playing) {
      if (this.time >= this.totalDuration - 0.05) this.seek(0);
      this.lastNow = performance.now();
      if (!this.music.muted) this.music.start();
    } else {
      this.music.stop();
    }
  }

  toggleMusic() {
    this.music.setMuted(!this.music.muted);
    if (!this.music.muted && this.playing) this.music.start();
    if (this.elMusicBtn) this.elMusicBtn.textContent = this.music.muted ? '🔇' : '🔊';
  }

  toggleFreeCam() {
    this.freeCam = !this.freeCam;
    this.root.hidden = this.freeCam;
    if (this.freeCam) {
      this.playing = false;
      this.overrideFrame = false;
      this.music.stop();
      this.game.player.setMode('drone');
      this._showToast('Свободная камера (WASD + мышь). C — копировать координаты, F — назад.');
      if (this.elPlayBtn) this.elPlayBtn.textContent = '▶';
    } else {
      this.overrideFrame = true;
      this.lastNow = performance.now();
      this.seek(this.time);
      this._showToast('Возврат к трейлеру');
    }
  }

  copyCameraPose() {
    const cam = this.game.view.camera;
    const x = +cam.position.x.toFixed(1);
    const y = +(-cam.position.z).toFixed(1);
    const ground = this.game.world.height(x, y);
    const h = +(cam.position.y - ground).toFixed(1);
    const yaw = +cam.rotation.y.toFixed(3);
    const pitch = +cam.rotation.x.toFixed(3);
    const fov = Math.round(cam.fov);
    const snippet = `{ t: 0, x: ${x}, y: ${y}, h: ${h}, yaw: ${yaw}, pitch: ${pitch}, fov: ${fov} }`;
    console.log('[Trailer Camera]', snippet);
    navigator.clipboard?.writeText(snippet).catch(() => {});
    this._showToast('Скопировано: ' + snippet);
  }

  jumpScene(delta) {
    const next = clamp(this.activeIndex + delta, 0, this.timeline.length - 1);
    this.seek(this.timeline[next].start + 0.01);
  }

  async _ensureCity(cityKey) {
    const target = cityKey || 'moscow';
    if (this._cityPromise) await this._cityPromise;
    if (target === this.currentCity) return;
    this._cityPromise = (async () => {
      let info = this.cityCache.get(target);
      if (!info) {
        const def = CITY_ORIGINS[target];
        if (!def) return;
        const resp = await fetch(`/api/city?lat=${def.lat}&lon=${def.lon}`, {
          method: 'POST',
          headers: { 'X-Map': 'city' },
        });
        if (!resp.ok) throw new Error(`City switch failed for ${target}`);
        const { prefix } = await resp.json();
        const chunksInfo = await fetch(`${prefix}/api/chunks`).then(r => r.json());
        info = { ...chunksInfo, prefix };
        this.cityCache.set(target, info);
      }
      this._clearFriends();
      this._clearTrainRide();
      this.game.setCity(info);
      this.currentCity = target;
    })();
    try { await this._cityPromise; } finally { this._cityPromise = null; }
  }

  _hasPendingTiles(requireDetails = true) {
    const world = this.game.world;
    if (world.running > 0) return true;
    if (world.workers?.some(w => w.t)) return true;
    for (const t of world.tiles.values()) {
      if (t.failed) continue;
      if (t.loading || t.active) return true;
      if (!t.ready && world.cache.has(t.id)) return true;
      if (requireDetails && t.ready && t.wantDetails && t.detailVersion !== t.version && !t.errorDetail) return true;
      if (requireDetails && t.ready && t.size && t.res !== t.size && !t.errorDetail) return true;
    }
    return false;
  }

  async _waitPendingTiles(maxIter = 240, requireDetails = true) {
    const world = this.game.world;
    let stable = 0;
    for (let i = 0; i < maxIter; i++) {
      world.pump();
      if (!this._hasPendingTiles(requireDetails)) {
        if (++stable >= 2) break;
      } else {
        stable = 0;
      }
      await new Promise(r => setTimeout(r, 30));
    }
  }

  async _waitTilesAt(x, y, h = 25, maxIter = null) {
    const world = this.game.world;
    const strict = this.manual || !!this.timeline[this.activeIndex]?.scene.map;
    const limit = maxIter ?? (strict ? 2500 : 85);
    let stable = 0;
    for (let i = 0; i < limit; i++) {
      world.recheck = true;
      world.update(x, y, h, this.game.sim);
      world.pump();
      const centerOk = world.ready(x, y) || !world.has(x, y);
      if (strict) {
        if (centerOk && !this._hasPendingTiles(true)) {
          if (++stable >= 3) break;
        } else {
          stable = 0;
        }
      } else {
        // In live preview, wait for center + immediate shell without freezing on far streaming
        if (centerOk && (!world.has(x, y) || world.at(x, y)?.ready)) break;
        if (!world.has(x, y) && i >= 25) break;
      }
      await new Promise(r => setTimeout(r, 35));
    }
    world.recheck = true;
    world.update(x, y, h, this.game.sim);
  }

  async preloadAll() {
    // Pre-fetch city metadata so city switching is instant during recording
    const citiesNeeded = new Set(this.timeline.map(t => t.scene.city || 'moscow'));
    for (const c of citiesNeeded) {
      if (c !== 'moscow') {
        try { await this._ensureCity(c); } catch (e) { console.warn('[trailer] city preload failed:', c, e); }
      }
    }
    await this._ensureCity(this.timeline[0]?.scene.city || 'moscow');
    const [sx, sy, sh] = this._sceneFocusPoint(this.timeline[0].scene);
    await this._waitTilesAt(sx, sy, sh);
    return {
      cities: [...this.cityCache.keys()],
      readyTiles: [...this.game.world.tiles.values()].filter(t => t.ready).length,
      preloadedPoints: this.timeline.length,
    };
  }

  _sceneFocusPoint(scene) {
    if (scene.keyframes?.length) {
      const k0 = scene.keyframes[0];
      const la = k0.lookAt || scene.lookAt;
      if (la) {
        return [
          k0.x * 0.72 + la[0] * 0.28,
          k0.y * 0.72 + la[1] * 0.28,
          Math.max(15, k0.h ?? 25),
        ];
      }
      return [k0.x, k0.y, k0.h ?? 25];
    }
    if (scene.path?.length) {
      const p0 = scene.path[0];
      const p1 = scene.path[Math.min(scene.path.length - 1, 2)];
      return [p0[0] * 0.7 + p1[0] * 0.3, p0[1] * 0.7 + p1[1] * 0.3, 8];
    }
    if (scene.railAnchor) return [scene.railAnchor[0], scene.railAnchor[1], 14];
    if (scene.busAnchor) return [scene.busAnchor[0], scene.busAnchor[1], 10];
    if (scene.start) return [scene.start.x, scene.start.y, scene.start.h ?? 6];
    return [4500, -3000, 25];
  }

  _sceneSamplePoints(scene) {
    if (scene.keyframes?.length) return scene.keyframes.map(k => [k.x, k.y, k.h ?? 20]);
    if (scene.path?.length) return [
      [scene.path[0][0], scene.path[0][1], 6],
      [scene.path[scene.path.length - 1][0], scene.path[scene.path.length - 1][1], 6],
    ];
    if (scene.railAnchor) return [[scene.railAnchor[0], scene.railAnchor[1], 14]];
    if (scene.busAnchor) return [[scene.busAnchor[0], scene.busAnchor[1], 8]];
    if (scene.start) return [[scene.start.x, scene.start.y, scene.start.h ?? 4]];
    return [[1000, -10200, 35]];
  }

  async seek(sec) {
    this.time = clamp(sec, 0, this.totalDuration);
    const idx = this._indexForTime(this.time);
    await this._enterScene(idx, true);
    this._applyTime(0);
  }

  _indexForTime(t) {
    for (let i = 0; i < this.timeline.length; i++) {
      if (t < this.timeline[i].end) return i;
    }
    return this.timeline.length - 1;
  }

  _clearFriends() {
    for (const f of this.friendsActors) {
      this.game.view.scene.remove(f.avatar.root);
      f.nameplate?.dispose();
      f.avatar.dispose?.();
    }
    this.friendsActors = [];
  }

  _clearTrainRide() {
    const pass = this.game.passenger;
    if (pass.ride) {
      pass.ride.riding = false;
      pass.ride.playerSeat = null;
      pass.ride = null;
    }
    pass.hall = null;
    pass.interior = null;
    pass.sitAnim = null;
    this.activeTrain = null;
    this.activeBus = null;
  }

  _seedBurstTraffic(ax, ay, targetCount = 16, artery = null) {
    const life = this.game.life;
    const world = this.game.world;
    life.update(0.05, this.game.sim, this.game.player);
    const bodyTypes = ['sedan', 'hatch', 'suv', 'van', 'estate', 'coupe', 'sedan'];
    const paints = [0x445661, 0xa4a4a0, 0x325475, 0x3c3933, 0xe2dfd3, 0x813631, 0x384c46, 0xdec366, 0x9ca5a9, 0xd4d0c3];
    let added = 0;
    let seedBase = 91000 + Math.floor(Math.abs(ax + ay));

    const segments = [...world.tiles.values()].flatMap(t=>t.ready?t.graph||[]:[])
      .filter(seg=>seg.kind==='road' && !seg.road.underground && seg.e.len>=12 &&
        (artery?seg.road.name===artery:['primary','secondary','trunk'].includes(seg.road.kind)));
    const proximity = seg=>Math.hypot(seg.e.a[0]-ax,seg.e.a[1]-ay);
    segments.sort((a,b)=>proximity(a)-proximity(b));
    for (const seg of segments) {
      if(added>=targetCount)break;
      const count = lanes(seg).count;
      const slots = Math.max(1,Math.floor(seg.e.len/26));
      for (let slot=0;slot<slots;slot++) {
        for(let lane=0;lane<count;lane++) {
          const seed=seedBase++;
          if (seed%5===0 || life.used.has(seed)) continue;
          const s=(slot+.16+.68*((seed*37)%101)/101)*seg.e.len/slots;
          if(inJunction(seg,s))continue;
          const [x,y]=seg.e.at(s,travelOffset(seg,seed,lane));
          const dist=Math.hypot(x-ax,y-ay);
          if(dist>205 || (!artery && dist<14))continue;
          if(life.movers.some(m=>{
            const dx=m.x-x,dy=m.y-y;
            return Math.abs(dx*seg.e.uy-dy*seg.e.ux)<2.95 &&
                   Math.abs(dx*seg.e.ux+dy*seg.e.uy)<(m.type==='bus'?20:13);
          }))continue;
          const type=bodyTypes[seed%bodyTypes.length], col=paints[seed%paints.length];
          const pace=.8+.05*lane+.035*(seed%4);
          const speed=Math.max(8,Math.min(16,seg.cruise||12))*pace;
          life.movers.push({seg,s,seed,type,col,pace,speed,v:speed*.9,angle:seg.e.angle,
            x,y,z:life.elevation(seg,s,x,y),size:1,phase:0,lane});
          life.used.add(seed);
          if(++added>=targetCount)break;
        }
        if(added>=targetCount)break;
      }
      if(added>=targetCount)break;
    }
    for (let i = 0; i < 6; i++) {
      this.game.sim += 0.05;
      life.update(0.05, this.game.sim, this.game.player);
    }
  }

  // Stage a vehicle on a directed edge of the loaded street/track graph.
  // From here the game handles steering, the passengers and the consist.
  _stageTransit(scene) {
    const {life,player,world,sim} = this.game;
    const bus = !!scene.busAnchor;
    const [ax,ay,heading] = scene.busAnchor || scene.railAnchor;
    const type = bus ? 'bus' : 'rail';
    life.update(.01,sim,player);
    let best;
    for (const tile of world.tiles.values()) {
      if (!tile.ready) continue;
      for (const seg of tile.graph || []) {
        const {e,road} = seg;
        if (seg.kind !== (bus?'road':'rail') || road.underground ||
            Math.cos(e.angle-heading)<.94) continue;
        const s = clamp((ax-e.a[0])*e.ux+(ay-e.a[1])*e.uy,0,e.len);
        const [x,y] = e.at(s);
        const d = Math.hypot(ax-x,ay-y);
        if (!best || d<best.d) best={seg,s,d};
      }
    }
    if (!best || best.d>10) throw Error('Нет пути для сцены '+scene.id);
    const {seg,s} = best;
    const seed = scene.seed ?? (bus ? 55501 : 77778);
    const [x,y] = seg.e.at(s,life.offset(seg,type,seed));
    const speed = bus ? 10 : 12;
    const vehicle = {seg,s,seed,type,route:seg.routes?.[0]||null,ref:scene.ref,
      pace:bus?1:.42,speed,v:speed,angle:seg.e.angle,x,y,z:life.elevation(seg,s,x,y),
      phase:0,col:0xffffff,open:0,until:-100};
    life.movers=life.movers.filter(m=>{
      const along=(m.x-x)*seg.e.ux+(m.y-y)*seg.e.uy;
      const across=(m.x-x)*seg.e.uy-(m.y-y)*seg.e.ux;
      if(m.seed!==seed && !(m.seg.kind===seg.kind && Math.abs(across)<2.9 &&
          along>-(bus?15:80) && along<125))return true;
      life.used.delete(m.seed);
      return false;
    });
    life.movers.push(vehicle);
    life.used.add(seed);
    life.update(.01,sim,player);
    return vehicle;
  }

  _setupFriends(scene) {
    this._clearFriends();
    const specs = scene.friends || [
      {
        name: 'Макс',
        offset: -1.0,
        jumpPeriod: 2.3,
        jumpPhase: 0.4,
        appearance: {
          gender: 'male', skin: '#f0c4a0', hairStyle: 'short', hairColor: '#362720',
          hat: 'cap', hatColor: '#242a32', glasses: 'none', beard: false,
          topStyle: 'hoodie', topColor: '#c23b3b', pantsColor: '#1f2329',
          shoesColor: '#e4e0d4', backpack: 'pack', backpackColor: '#242a32',
          height: 1.0, build: 1.0,
        },
      },
      {
        name: 'Аня',
        offset: 1.0,
        jumpPeriod: 2.7,
        jumpPhase: 1.5,
        appearance: {
          gender: 'female', skin: '#fde0c7', hairStyle: 'ponytail', hairColor: '#c69a58',
          hat: 'none', hatColor: '#242a32', glasses: 'shades', beard: false,
          topStyle: 'jacket', topColor: '#e2b93b', pantsColor: '#2d3744',
          shoesColor: '#e4e0d4', backpack: 'pack', backpackColor: '#3a3f46',
          height: 0.96, build: 0.95,
        },
      },
    ];

    for (const sp of specs) {
      const avatar = buildAvatar(sp.appearance, { local: false });
      const nameplate = makeNameplate(sp.name);
      avatar.root.add(nameplate.sprite);
      this.game.view.scene.add(avatar.root);
      this.friendsActors.push({ ...sp, avatar, nameplate });
    }
  }

  async _enterScene(index, waitTiles = false) {
    if (index === this.activeIndex && !waitTiles) return;
    this.entering = true;
    if (!this.manual) this.music.stop();
    try {
      const prevScene = this.timeline[this.activeIndex]?.scene;
      this.activeIndex = index;
      const { scene } = this.timeline[index];
      const g = this.game;
      const p = g.player;

      this.carSwitched = false;
      this.activePoly = scene.path?.length >= 2 ? polylineMetrics(scene.path) : null;

      if (g.modal) g.close(true);
      p.clear();

      // Switch city if needed (e.g. Moscow <-> Saint Petersburg)
      const targetCity = scene.city || 'moscow';
      if (targetCity !== this.currentCity) {
        await this._ensureCity(targetCity);
        waitTiles = true;
      }

      // Clean up temporary actors unless continuing train/bus from ext -> ride
      if (scene.mode !== 'friends') this._clearFriends();
      const keepVehicle =
        (scene.mode === 'train-ride' && prevScene?.mode === 'train-ext') ||
        (scene.mode === 'bus-ride' && prevScene?.mode === 'bus-ext');
      if (!keepVehicle) {
        this._clearTrainRide();
      }
      p.thirdPerson = false;
      p.updateAvatar(0,true);

      // Per-scene traffic density (e.g. heavy bustling highway traffic for car & bus scenes)
      g.settings.traffic = scene.traffic ?? 1.0;

      // Weather snap
      const initWeather = scene.weatherTimeline?.[0]?.weather || scene.weather || 'day';
      g.settings.weather = initWeather;
      g.view.applyWeather(initWeather, true);

      // HUD classes
      document.body.classList.remove('trailer-clean-hud', 'trailer-bodycam-hud', 'trailer-drive-hud');
      if (scene.hud === 'body') document.body.classList.add('trailer-bodycam-hud');
      else if (scene.hud === 'drive') document.body.classList.add('trailer-drive-hud');
      else if (scene.hud !== 'full') document.body.classList.add('trailer-clean-hud');

      g.settings.trailerFogScale = scene.fog ?? .78;
      const [fx, fy, fh] = this._sceneFocusPoint(scene);
      await this._waitTilesAt(fx, fy, fh);
      const anchor = scene.keyframes?.[0];
      if (anchor) {
        this.baseZ = g.world.height(...(scene.groundOrigin ?? [anchor.x, anchor.y]));
        if (scene.burstCars) {
          p.place(fx,fy,anchor.yaw,anchor.pitch,fh,'drone');
          this._seedBurstTraffic(fx,fy,scene.burstCars,scene.artery);
        }
      }
      if (this.manual && !g.world.ready(fx, fy)) {
        throw new Error('В кэше нет участка для сцены ' + scene.id);
      }
      this.graphics.prepare(scene, g.world);

      // Mode-specific setup
      if (scene.mode === 'walk' || scene.mode === 'body' || scene.mode === 'kick') {
        const startPt = this.activePoly ? samplePolyline(this.activePoly, 0) : scene.start;
        p.thirdPerson = !!scene.thirdPerson;
        p.place(startPt.x, startPt.y, startPt.yaw ?? 0, scene.start?.pitch ?? 0.01, scene.start?.h ?? (scene.mode === 'body' ? 1.52 : 1.68), scene.mode);
        g.camera.reset();
      } else if (scene.mode === 'drive') {
        const startPt = this.activePoly ? samplePolyline(this.activePoly, 0) : scene.start;
        p.thirdPerson = false;
        p.place(startPt.x, startPt.y, startPt.yaw ?? 0, 0, 1.68, 'walk');
        p.driving(true);
        // Spawn car already rolling smoothly in traffic (no standing burnout smoke on frame 0)
        if (p.car) {
          p.car.spawnAt(startPt.x, -startPt.y, startPt.yaw, true);
          p.car.enter(startPt.x, -startPt.y, startPt.yaw);
          p.car.state.camView = scene.start?.camView ?? 0;
          const initSpd = scene.startSpeed ?? 8.5;
          if (p.car.state.vel) {
            p.car.state.vel.set(-Math.sin(startPt.yaw) * initSpd, 0, -Math.cos(startPt.yaw) * initSpd);
          }
          p.car.setHeadlights(initWeather === 'evening' || initWeather === 'rain');
          p.x = startPt.x; p.y = startPt.y; p.yaw = startPt.yaw;
        }
        // Immediately populate dense moving traffic around start so street is bustling on frame 0
        this._seedBurstTraffic(startPt.x, startPt.y, scene.burstCars ?? 22);
        g.camera.reset();
      } else if (scene.mode === 'bus-ext') {
        const [ax, ay] = scene.busAnchor;
        p.place(ax, ay, 0, -0.05, 4, 'drone');
        this.activeBus = this._stageTransit(scene);
        this._seedBurstTraffic(ax, ay, scene.burstCars ?? 16);
        g.camera.reset();
      } else if (scene.mode === 'bus-ride') {
        const [ax, ay] = scene.busAnchor;
        p.place(ax, ay, 0, 0, 2, 'walk');
        let bus = this.activeBus;
        if (!bus || !g.life.movers.includes(bus) || !bus.cars?.length) {
          bus = this._stageTransit(scene);
        }
        this.activeBus = bus;
        if (bus && bus.cars?.length) {
          const pass = g.passenger;
          pass.ride = bus;
          bus.riding = true;
          bus.open = 0;
          bus.until = -100;
          bus.v = Math.max(bus.v || 9, 10.5);
          pass.cam = 0;
          const spec = cabins.bus;
          const chair = spec.seats[scene.seat];
          if (!chair || occupants(bus,0)[chair.id]) throw Error('Нет свободного места для '+scene.id);
          bus.playerSeat = {i:0,id:chair.id,hideHead:true};
          pass.seat = {i:0,u:chair.u,v:chair.v};
          pass.heading = bus.cars[0].angle;
          pass.cabin();
        }
        g.camera.reset();
      } else if (scene.mode === 'train-ext') {
        const [ax, ay] = scene.railAnchor;
        p.place(ax, ay, 0, -0.1, 14, 'drone');
        this.activeTrain = this._stageTransit(scene);
        g.camera.reset();
      } else if (scene.mode === 'train-ride') {
        const [ax, ay] = scene.railAnchor;
        p.place(ax, ay, 0, 0, 2, 'walk');
        let train = this.activeTrain;
        if (!train || !g.life.movers.includes(train) || !train.cars?.length) {
          train = this._stageTransit(scene);
        }
        this.activeTrain = train;
        if (train && train.cars?.length) {
          const pass = g.passenger;
          pass.ride = train;
          train.riding = true;
          train.open = 0;
          train.until = -100;
          train.v = train.v || 12;
          // Look along the aisle from the doorway of the second carriage.
          const i = Math.min(1, train.cars.length - 1);
          const car = train.cars[i];
          pass.cam = 0;
          pass.seat = {i,u:-5.94,v:-.22};
          pass.heading = car.angle;
          p.yaw = car.angle - Math.PI * .5 + .18;
          p.pitch = -.05;
          const q = worldPoint(car,pass.seat.u,pass.seat.v);
          pass.pose(q.x,q.y,car.z+cabins.rail.floor);
        }
        g.camera.reset();
      } else if (scene.mode === 'friends') {
        const startPt = this.activePoly ? samplePolyline(this.activePoly, 0) : { x: 80, y: 100, yaw: 0 };
        p.place(startPt.x, startPt.y, startPt.yaw, -0.08, 4, 'drone');
        this._setupFriends(scene);
        g.camera.reset();
      }

    } finally {
      this.entering = false;
    }
  }

  _evalCinematicPose(scene, localT, duration) {
    const kfs = scene.keyframes;
    if (!kfs || !kfs.length) return null;
    const normT = clamp(localT / duration, 0, 1);
    const easedT = scene.easing === 'linear' ? normT : easeInOut(normT);

    let i = 0;
    while (i < kfs.length - 2 && easedT > (kfs[i + 1].t ?? ((i + 1) / (kfs.length - 1)))) i++;
    const t0 = kfs[i].t ?? (i / Math.max(1, kfs.length - 1));
    const t1 = kfs[Math.min(i + 1, kfs.length - 1)].t ?? (Math.min(i + 1, kfs.length - 1) / Math.max(1, kfs.length - 1));
    const u = t1 > t0 ? clamp((easedT - t0) / (t1 - t0), 0, 1) : 0;

    const k0 = kfs[Math.max(0, i - 1)];
    const k1 = kfs[i];
    const k2 = kfs[Math.min(kfs.length - 1, i + 1)];
    const k3 = kfs[Math.min(kfs.length - 1, i + 2)];

    const useSpline = kfs.length >= 3;
    const x = useSpline ? catmullRom(k0.x, k1.x, k2.x, k3.x, u) : k1.x + (k2.x - k1.x) * u;
    const y = useSpline ? catmullRom(k0.y, k1.y, k2.y, k3.y, u) : k1.y + (k2.y - k1.y) * u;
    const h = useSpline
      ? catmullRom(k0.h ?? 20, k1.h ?? 20, k2.h ?? 20, k3.h ?? 20, u)
      : (k1.h ?? 20) + ((k2.h ?? 20) - (k1.h ?? 20)) * u;
    const fov = (k1.fov ?? 52) + ((k2.fov ?? 52) - (k1.fov ?? 52)) * u;
    const roll = (k1.roll ?? 0) + ((k2.roll ?? 0) - (k1.roll ?? 0)) * u;

    const ground = this.baseZ;
    const camY = scene.absH ? h : ground + h;

    let yaw, pitch;
    if (k1.lookAt || scene.lookAt) {
      const la1 = k1.lookAt || scene.lookAt;
      const la2 = k2.lookAt || scene.lookAt || la1;
      const lx = la1[0] + (la2[0] - la1[0]) * u;
      const ly = la1[1] + (la2[1] - la1[1]) * u;
      const lh = (la1[2] ?? 4) + ((la2[2] ?? 4) - (la1[2] ?? 4)) * u;
      const lGround = this.game.world.height(lx, ly);
      const dx = lx - x, dy = ly - y, dz = (lGround + lh) - camY;
      const horiz = Math.max(0.01, Math.hypot(dx, dy));
      yaw = Math.atan2(-dx, dy);
      pitch = Math.atan2(dz, horiz);
    } else {
      const y1 = k1.yaw ?? 0;
      const y2 = unwrap(y1, k2.yaw ?? y1);
      yaw = useSpline ? catmullRom(unwrap(y1,k0.yaw),y1,y2,unwrap(y2,k3.yaw),u) : y1 + (y2 - y1) * u;
      const p1 = k1.pitch ?? 0;
      const p2 = k2.pitch ?? p1;
      pitch = useSpline ? catmullRom(k0.pitch,p1,p2,k3.pitch,u) : p1 + (p2 - p1) * u;
    }

    return { x, y, camY, h, yaw, pitch, fov, roll };
  }

  _updateWeatherTimeline(scene, localT, duration) {
    const tl = scene.weatherTimeline;
    if (!tl || tl.length < 2) return;
    let idx = 0;
    while (idx < tl.length - 1 && localT >= tl[idx + 1].at) idx++;
    const cur = tl[idx];
    const next = tl[idx + 1];
    const blendDur = scene.weatherBlend ?? 1.35;
    let activeId = cur.weather;

    if (next && localT > next.at - blendDur) {
      const mix = clamp((localT - (next.at - blendDur)) / blendDur, 0, 1);
      this.game.view.blendWeather(cur.weather, next.weather, mix);
      activeId = mix >= 0.5 ? next.weather : cur.weather;
    } else {
      this.game.view.blendWeather(cur.weather, cur.weather, 0);
    }
    this.game.settings.weather = activeId;

  }

  _steerAlongPath(mode, dt, localT, scene) {
    if (!this.activePoly) return;
    const p = this.game.player;
    const lookahead = mode === 'drive' ? 24 : mode === 'kick' ? 12 : 8;
    const cur = closestOnPolyline(this.activePoly, p.x, p.y);
    const target = samplePolyline(this.activePoly, Math.min(this.activePoly.total, cur.s + lookahead));
    const desiredYaw = Math.atan2(-(target.x - p.x), target.y - p.y);

    if (mode === 'drive' && p.car) {
      const st = p.car.state;
      // Check curvature ahead so the car smoothly brakes before turning off the highway into a courtyard
      const farPt = samplePolyline(this.activePoly, Math.min(this.activePoly.total, cur.s + 26));
      const nearPt = samplePolyline(this.activePoly, Math.min(this.activePoly.total, cur.s + 9));
      const turnAngle = Math.abs(angleDiff(nearPt.yaw, farPt.yaw));
      const isCorner = turnAngle > 0.35;
      const aimPt = samplePolyline(this.activePoly, Math.min(this.activePoly.total, cur.s + (isCorner ? 11 : 22)));
      const aimYaw = Math.atan2(-(aimPt.x - p.x), aimPt.y - p.y);
      const err = angleDiff(st.yaw, aimYaw);

      const kmh = Math.hypot(st.vel?.x || 0, st.vel?.z || 0) * 3.6;
      const baseMax = scene.maxKmh ?? 58;
      const targetKmh = isCorner ? Math.min(baseMax, scene.cornerKmh ?? 22) : baseMax;
      p.keys.KeyW = kmh < targetKmh;
      p.keys.KeyS = kmh > targetKmh + 8;
      p.keys.KeyA = err > 0.04;
      p.keys.KeyD = err < -0.04;
      if (dt > 0 && Math.abs(err) > 0.015) {
        const assist = isCorner ? 1.85 : 0.85;
        st.yaw += clamp(err, -assist * dt, assist * dt) * 0.72;
      }
      if (scene.camSwitchAt && !this.carSwitched && localT >= scene.camSwitchAt) {
        this.carSwitched = true;
        st.camView = scene.camSwitchTo ?? 2;
        this.game.camera.reset();
      }
    } else if (mode === 'kick') {
      p.keys.KeyW = true;
      if (dt > 0) {
        const err = angleDiff(p.yaw, desiredYaw);
        p.keys.KeyA = err > 0.08;
        p.keys.KeyD = err < -0.08;
        p.yaw += clamp(err, -2.0 * dt, 2.0 * dt) * 0.55;
      }
    } else {
      // walk or bodycam on sidewalk
      p.keys.KeyW = true;
      p.keys.ControlLeft = !!scene.sprint;
      if (dt > 0) {
        const glance = Math.sin(localT * 0.65) * 0.09;
        const err = angleDiff(p.yaw, desiredYaw + glance);
        p.yaw += clamp(err, -2.0 * dt, 2.0 * dt);
        p.pitch = clamp((scene.start?.pitch ?? 0.01) + Math.sin(localT * 0.55) * 0.025, -0.6, 0.5);
      }
    }
  }

  _updateFriendsScene(scene, localT, duration, dt) {
    const g = this.game;
    const p = g.player;
    if (!this.activePoly || !this.friendsActors.length) return;

    const runSpeed = scene.runSpeed ?? 4.6;
    const baseDist = clamp(localT * runSpeed, 0, Math.max(1, this.activePoly.total - 10));
    const center = samplePolyline(this.activePoly, baseDist);
    // Perpendicular right vector to path: (dy, -dx)
    const rx = center.dy, ry = -center.dx;

    let leadX = center.x, leadY = center.y, leadZ = g.world.floor(center.x, center.y);

    this.friendsActors.forEach((f, idx) => {
      const dist = clamp(baseDist + (idx === 0 ? 1.2 : -0.6) + Math.sin(localT * 1.4 + idx * 2) * 0.45, 0, this.activePoly.total);
      const pt = samplePolyline(this.activePoly, dist);
      const lateral = f.offset + Math.sin(localT * 1.6 + idx * 2.1) * 0.25;
      const fx = pt.x + rx * lateral;
      const fy = pt.y + ry * lateral;
      const ground = g.world.floor(fx, fy);

      // Periodic joyful jump arc!
      const cyc = (localT + f.jumpPhase) % f.jumpPeriod;
      const jumpDur = 0.62;
      let jumpH = 0, airborne = false;
      if (cyc < jumpDur) {
        const ju = cyc / jumpDur;
        jumpH = 4 * ju * (1 - ju) * 0.78;
        airborne = jumpH > 0.06;
      }

      // Slightly glance toward each other while running
      const lookOther = Math.sin(localT * 1.1 + idx * 3.1) * 0.22;
      f.avatar.root.position.set(fx, ground + jumpH, -fy);
      f.avatar.root.rotation.set(0, pt.yaw + lookOther, 0);
      updateAvatarPose(f.avatar, {
        mode: 'walk',
        speed: runSpeed + 0.8,
        crouch: false,
        airborne,
        fly: false,
        pitch: airborne ? 0.14 : 0.02,
        isLocal: false,
      }, dt || 0.016);

      if (idx === 0) { leadX = fx; leadY = fy; leadZ = ground; }
    });

    // Smooth tracking camera gliding ahead & slightly to the side looking back at the 2 friends!
    const normT = clamp(localT / duration, 0, 1);
    const camAhead = samplePolyline(this.activePoly, clamp(baseDist + 6.5 - normT * 2.5, 0, this.activePoly.total));
    const sideOff = 3.2 - normT * 0.8;
    const camX = camAhead.x + rx * sideOff;
    const camYPos = camAhead.y + ry * sideOff;
    const camGround = g.world.height(camX, camYPos);
    const camH = camGround + 2.35 + Math.sin(normT * Math.PI) * 0.55;

    const cam = g.view.camera;
    cam.position.set(camX, camH, -camYPos);
    const dx = center.x - camX, dy = center.y - camYPos, dz = (leadZ + 1.35) - camH;
    cam.rotation.set(Math.atan2(dz, Math.max(0.1, Math.hypot(dx, dy))), Math.atan2(-dx, dy), 0, 'YXZ');
    if (Math.abs(cam.fov - 50) > 0.05) { cam.fov = 50; cam.updateProjectionMatrix(); }

    p.x = center.x; p.y = center.y; p.alt = 4;
    g.world.update(center.x, center.y, 4, g.sim);
    if (dt > 0) g.life.update(dt, g.sim, p);
    g.view.uniforms.belowGround.value = 0;
    g.view.uniforms.sheltered.value = 0;
    g.view.draw(g.sim, false);
  }

  _updateTrainExtScene(scene, localT, duration, dt) {
    const g = this.game;
    const p = g.player;
    if (dt > 0) g.life.update(dt, g.sim, p);

    const train = this.activeTrain;
    if (train) {
      train.until = -100;
      train.open = 0;

      const lead = train.cars?.length ? train.cars[Math.min(1, train.cars.length - 1)] : train;
      const lx = lead.x, ly = lead.y;
      const lz = Number.isFinite(lead.z) && lead.z > 1 ? lead.z : g.world.height(lx, ly);
      const a = lead.angle || train.angle || 0;
      const normT = clamp(localT / duration, 0, 1);
      const side = scene.camSide ?? 1;
      const distSide = 36 - normT * 6;
      const distAhead = -32 + normT * 19;
      const cx = lx + Math.cos(a) * distAhead - Math.sin(a) * distSide * side;
      const cy = ly + Math.sin(a) * distAhead + Math.cos(a) * distSide * side;
      const cz = lz + 6 + normT * 5;

      const cam = g.view.camera;
      cam.position.set(cx, cz, -cy);
      const tx = lx + Math.cos(a) * 4;
      const ty = ly + Math.sin(a) * 4;
      const tz = lz + 5.2;
      const dx = tx - cx, dy = ty - cy, dz = tz - cz;
      cam.rotation.set(Math.atan2(dz, Math.max(0.1, Math.hypot(dx, dy))), Math.atan2(-dx, dy), 0, 'YXZ');
      if (Math.abs(cam.fov - 48) > 0.05) { cam.fov = 48; cam.updateProjectionMatrix(); }

      p.x = lx; p.y = ly; p.alt = 12;
      g.world.update(lx, ly, 12, g.sim);
    } else {
      const [ax, ay] = scene.railAnchor;
      const gh = g.world.height(ax, ay);
      const cx = ax - 24, cy = ay - 22, cz = gh + 16;
      g.view.camera.position.set(cx, cz, -cy);
      const dx = ax - cx, dy = ay - cy, dz = (gh + 3) - cz;
      g.view.camera.rotation.set(Math.atan2(dz, Math.hypot(dx, dy)), Math.atan2(-dx, dy), 0, 'YXZ');
      g.world.update(ax, ay, 14, g.sim);
    }
    g.view.uniforms.belowGround.value = 0;
    g.view.uniforms.sheltered.value = 0;
    g.view.draw(g.sim, false);
  }

  _updateTrainRideScene(scene, localT, duration, dt) {
    const g = this.game;
    const p = g.player;
    const train = this.activeTrain;
    if (train) {
      train.until = -100;
      train.open = 0;
      if (train.cars?.length) {
        // Keep passenger view steadily angled diagonally forward & out the carriage window
        const car = train.cars[g.passenger.seat.i] || train.cars[0];
        p.yaw = car.angle - Math.PI * .5 + .18 + .94*smoothstep(.15,duration,localT);
        p.pitch = -.05 + .08*smoothstep(.15,duration,localT);
      }
    }

    g.render(dt, dt);
  }

  _updateBusExtScene(scene, localT, duration, dt) {
    const g = this.game;
    const p = g.player;
    if (dt > 0) g.life.update(dt, g.sim, p);

    const bus = this.activeBus;
    if (bus) {
      bus.until = -100;
      bus.open = 0;

      const lead = bus.cars?.length ? bus.cars[0] : bus;
      const lx = lead.x, ly = lead.y;
      const lz = Number.isFinite(lead.z) ? lead.z : g.world.height(lx, ly);
      const a = lead.angle || bus.angle || 0;
      const normT = clamp(localT / duration, 0, 1);
      // Clean low street-level tracking shot: 3/4 front-side gliding alongside the avenue
      const side = scene.camSide ?? 1;
      const distSide = 10.1 - normT * 1.4;
      const distAhead = 15 - normT * 9;
      const cx = lx + Math.cos(a) * distAhead - Math.sin(a) * distSide * side;
      const cy = ly + Math.sin(a) * distAhead + Math.cos(a) * distSide * side;
      const cz = lz + 2.6 + normT * 0.8;

      const cam = g.view.camera;
      cam.position.set(cx, cz, -cy);
      const tx = lx + Math.cos(a) * 1.5;
      const ty = ly + Math.sin(a) * 1.5;
      const tz = lz + 1.85;
      const dx = tx - cx, dy = ty - cy, dz = tz - cz;
      cam.rotation.set(Math.atan2(dz, Math.max(0.1, Math.hypot(dx, dy))), Math.atan2(-dx, dy), 0, 'YXZ');
      if (Math.abs(cam.fov - 46) > 0.05) { cam.fov = 46; cam.updateProjectionMatrix(); }

      p.x = lx; p.y = ly; p.alt = 4;
      g.world.update(lx, ly, 4, g.sim);
    }
    g.view.uniforms.belowGround.value = 0;
    g.view.uniforms.sheltered.value = 0;
    g.view.draw(g.sim, false);
  }

  _updateBusRideScene(scene, localT, duration, dt) {
    const g = this.game;
    const p = g.player;
    const bus = this.activeBus;
    if (bus) {
      bus.until = -100;
      bus.open = 0;

      if (bus.cars?.length) {
        // Look diagonally forward and out the right-side bus window at the passing city street
        p.yaw = bus.cars[0].angle - Math.PI * 0.5 - (.59 + .64*smoothstep(.5,duration,localT));
        p.pitch = -.08 + .1*smoothstep(.2,duration,localT);
      }
    }

    g.render(dt, dt);
  }

  _applyTime(dt) {
    const item = this.timeline[this.activeIndex];
    if (!item) return;
    const { scene, start, duration } = item;
    const localT = clamp(this.time - start, 0, duration);
    const g = this.game;
    const p = g.player;

    if (dt > 0) g.sim += dt;

    if (scene.weatherTimeline) this._updateWeatherTimeline(scene, localT, duration);
    if (scene.mode === 'cinematic' || scene.mode === 'end-card') {
      const pose = this._evalCinematicPose(scene, localT, duration);
      if (pose) {
        const cam = g.view.camera;
        cam.position.set(pose.x, pose.camY, -pose.y);
        cam.rotation.set(pose.pitch, pose.yaw, pose.roll, 'YXZ');
        if (Math.abs(cam.fov - pose.fov) > 0.01) {
          cam.fov = pose.fov;
          cam.updateProjectionMatrix();
        }
        p.x = pose.x; p.y = pose.y; p.alt = Math.max(2, pose.h);
        g.world.update(pose.x, pose.y, p.alt, g.sim);
        if (dt > 0) g.life.update(dt, g.sim, p);
        g.view.uniforms.belowGround.value = 0;
        g.view.uniforms.sheltered.value = 0;
        g.view.draw(g.sim, false);
      }
    } else if (scene.mode === 'friends') {
      this._updateFriendsScene(scene, localT, duration, dt);
    } else if (scene.mode === 'train-ext') {
      this._updateTrainExtScene(scene, localT, duration, dt);
    } else if (scene.mode === 'train-ride') {
      this._updateTrainRideScene(scene, localT, duration, dt);
    } else if (scene.mode === 'bus-ext') {
      this._updateBusExtScene(scene, localT, duration, dt);
    } else if (scene.mode === 'bus-ride') {
      this._updateBusRideScene(scene, localT, duration, dt);
    } else {
      // Real gameplay simulation with polyline path autopilot (walk, body, drive, kick)
      // A drive-only capture starts with dt=0. The chase camera is initialised
      // by the first physics tick, which otherwise leaves a single hood frame.
      const step = !dt && scene.mode==='drive' && !localT ? 1/this.fps : dt;
      this._steerAlongPath(scene.mode, step, localT, scene);
      g.render(step, step);
    }

    if (!this.manual) {
      this.music.sync(item.scoreStart + localT);
      if (this.playing && !this.music.wanted && !this.music.muted) this.music.start();
    }
    this.graphics.draw(scene, localT, g.view.camera);
    this._updateControlsUI(scene);
  }

  _updateControlsUI(scene) {
    if (!this.controlsBar) return;
    const pct = (this.time / Math.max(0.01, this.totalDuration)) * 100;
    this.elTimelineFill.style.width = pct.toFixed(2) + '%';
    const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    this.elTime.textContent = `${fmt(this.time)} / ${fmt(this.totalDuration)}`;
    this.elSceneName.textContent = `${this.activeIndex + 1}/${this.timeline.length} · ${scene.label || scene.id}`;
  }

  // Deterministic async step for automated video capture (awaits city switches/tiles cleanly)
  async step(dt) {
    this.time = Math.min(this.totalDuration, Math.round((this.time + dt)*1e9)/1e9);
    const idx = this._indexForTime(this.time);
    if (idx !== this.activeIndex) {
      await this._enterScene(idx, true);
    }
    this._applyTime(dt);
    const scene = this.timeline[this.activeIndex]?.scene;
    // Guarantee zero mid-scene or late-scene chunk pop-in during MP4 recording
    if (this.manual && scene && this._hasPendingTiles(false)) {
      await this._waitPendingTiles(180, true);
      const g = this.game;
      g.world.recheck = true;
      g.world.update(g.player.x, g.player.y, Math.max(2, g.player.alt || 10), g.sim);
      g.view.draw(g.sim, scene.mode === 'body');
    }
    return {
      time: this.time,
      done: this.time >= this.totalDuration,
      sceneId: scene?.id,
    };
  }

  // Live requestAnimationFrame tick
  tick(now) {
    if (this.entering) { this.lastNow = now; return; }
    if (!this.lastNow) this.lastNow = now;
    // The edit uses wall time. A slow GPU can drop preview frames without
    // constantly restarting the soundtrack or feeding a huge dt to the car.
    const rawDt = clamp((now - this.lastNow) * .001, 0, 1);
    this.lastNow = now;
    if (!this.playing) return;
    this.time += rawDt;
    if (this.time >= this.totalDuration) {
      this.time = this.totalDuration;
      this.playing = false;
      this.music.stop();
      if (this.elPlayBtn) this.elPlayBtn.textContent = '▶';
      this._applyTime(0);
      return;
    }
    const idx = this._indexForTime(this.time);
    if (idx !== this.activeIndex) {
      this._enterScene(idx, true)
        .then(() => {
          this.lastNow = performance.now();
          this._applyTime(0);
        })
        .catch(err => console.error('[trailer] scene transition failed:', err));
      return;
    }
    this._applyTime(Math.min(rawDt, .06));
  }
}
