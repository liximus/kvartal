import * as THREE from '../vendor/three.js';
import { buildSportsCarMesh } from '../car_engine.js';
import { cabins } from './carriages.js';
import { clamp } from './geometry.js';
import { $, node, icon } from './icons.js';
import { P2PRoom, LobbyDiscovery, randomId, makeRoomCode } from './p2p.js';
import { DEFAULT_CHARACTER, buildAvatar, hexToInt, sanitizeCharacter, updateAvatarPose } from './avatar.js';

const NICK_KEY = 'district.mp.nick';
const PEER_COLORS = [
  0xffcb61, 0x5eead4, 0xf87171, 0x60a5fa, 0xc084fc,
  0x4ade80, 0xfb923c, 0xf472b6, 0x38bdf8, 0xa3e635,
];
const SEAT_OFFSETS = {
  1: { x: 0.355, y: 1.217, z: 0.118, exitSide: 1 },   // front right
  2: { x: -0.355, y: 1.19, z: 0.72, exitSide: -1 },   // rear left
  3: { x: 0.355, y: 1.19, z: 0.72, exitSide: 1 },     // rear right
};

// Pure helpers exported for Node unit tests
export function resolveCarClaim(current, incoming) {
  if (!incoming || !incoming.peerId) return current || null;
  if (!current || !current.peerId) return incoming;
  if (incoming.ts < current.ts) return incoming;
  if (incoming.ts > current.ts) return current;
  return incoming.peerId < current.peerId ? incoming : current;
}

export function assignPassengerSeat(occupiedSeats, requesterId) {
  const taken = new Set();
  for (const [seat, pid] of Object.entries(occupiedSeats || {})) {
    if (pid && pid !== requesterId) taken.add(Number(seat));
  }
  for (const s of [1, 2, 3]) {
    if (!taken.has(s)) return s;
  }
  return null;
}

export function applyTransitSnapshot(life, snapshots, simTime, ownerId) {
  if (!Array.isArray(snapshots) || !life) return;
  const slots = (life.remoteSlots ??= new Set());
  for (const snap of snapshots) {
    if (!snap || !snap.netId || !snap.type || !cabins[snap.type]) continue;
    if (snap.slot) slots.add(snap.slot);
    let m = life.movers.find(v => v.netId === snap.netId);
    const cars = Array.isArray(snap.cars) && snap.cars.length
      ? snap.cars.map(c => ({ x: c.x, y: c.y, z: c.z, angle: c.angle, pitch: c.pitch || 0 }))
      : [{ x: snap.x, y: snap.y, z: snap.z, angle: snap.angle, pitch: snap.pitch || 0 }];
    if (!m) {
      const stubSeg = {
        kind: snap.type === 'bus' ? 'road' : snap.type,
        road: { underground: snap.type === 'subway' },
        t: { ready: true },
        e: { len: 100, angle: snap.angle, ux: Math.cos(snap.angle), uy: Math.sin(snap.angle) },
      };
      m = {
        netId: snap.netId,
        slot: snap.slot,
        remote: true,
        ownerId,
        type: snap.type,
        ref: snap.ref || '',
        route: snap.routeId != null ? { id: snap.routeId, ref: snap.ref || '', to: snap.routeTo || '' } : null,
        seg: stubSeg,
        x: snap.x,
        y: snap.y,
        z: snap.z,
        angle: snap.angle,
        pitch: snap.pitch || 0,
        v: snap.v || 0,
        open: snap.open || 0,
        side: snap.side || 1,
        until: snap.until || 0,
        station: snap.station || '',
        nextName: snap.nextName || '',
        cars,
        target: { x: snap.x, y: snap.y, z: snap.z, angle: snap.angle, pitch: snap.pitch || 0, v: snap.v || 0, open: snap.open || 0, cars },
        lastNet: simTime,
      };
      life.movers.push(m);
    } else if (m.remote) {
      m.ownerId = ownerId;
      m.lastNet = simTime;
      m.side = snap.side ?? m.side;
      m.until = snap.until ?? m.until;
      if (snap.station != null) m.station = snap.station;
      if (snap.nextName != null) m.nextName = snap.nextName;
      m.target = { x: snap.x, y: snap.y, z: snap.z, angle: snap.angle, pitch: snap.pitch || 0, v: snap.v || 0, open: snap.open || 0, cars };
    } else if (m.netId === snap.netId && ownerId && !m.riding) {
      // Host wins ownership over non-ridden duplicates
      m.remote = true;
      m.ownerId = ownerId;
      m.lastNet = simTime;
      m.target = { x: snap.x, y: snap.y, z: snap.z, angle: snap.angle, pitch: snap.pitch || 0, v: snap.v || 0, open: snap.open || 0, cars };
    }
  }
}

function colorForPeer(peerId) {
  let h = 0;
  for (let i = 0; i < peerId.length; i++) h = ((h * 31) + peerId.charCodeAt(i)) | 0;
  return PEER_COLORS[Math.abs(h) % PEER_COLORS.length];
}

function hexColor(num) {
  return '#' + num.toString(16).padStart(6, '0');
}

function makeNameplate(text, colorHex) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 56;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = '600 24px Inter, "Segoe UI", Arial, sans-serif';
  const metrics = ctx.measureText(text);
  const pad = 16;
  const w = clamp(metrics.width + pad * 2, 64, 248);
  const x = (canvas.width - w) / 2;
  ctx.fillStyle = 'rgba(16, 26, 26, 0.84)';
  ctx.beginPath();
  ctx.roundRect(x, 8, w, 40, 12);
  ctx.fill();
  ctx.strokeStyle = colorHex;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fillStyle = '#f6f6ed';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, 29, w - 14);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.4, 0.525, 1);
  sprite.renderOrder = 10;
  return { sprite, tex, mat };
}

function tagObject(obj, key, value) {
  obj.traverse(child => {
    child.userData[key] = value;
  });
}

function unwrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

export class Multiplayer {
  constructor(game) {
    this.game = game;
    this.peerId = randomId(20);
    this.nick = this._loadNick();
    this.color = this.game.character?.topColor
      ? hexToInt(this.game.character.topColor, colorForPeer(this.peerId))
      : colorForPeer(this.peerId);
    this.room = null;
    this.roomId = null;
    this.roomName = '';
    this.maxPlayers = 12;
    this.joinedAt = 0;

    this.lobby = null;
    this.peers = new Map();     // peerId -> peer record
    this.cars = new Map();      // carId -> shared car record (remote mesh + state)
    this.claims = new Map();    // carId -> { peerId, ts }
    this.localCarId = null;     // carId of our own spawned car

    this.ridingCar = null;      // { carId, seat, camView, lookYaw, lookPitch }
    this.chatOpen = false;
    this.chatFadeTimer = null;
    this.lastStateSend = 0;
    this.lastTransitSend = 0;
    this.lastSimSend = 0;
    this.lastUiRefresh = 0;
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();

    this._initUI();
  }

  _loadNick() {
    try {
      const saved = localStorage.getItem(NICK_KEY);
      if (saved && saved.trim()) return saved.trim().slice(0, 20);
    } catch {}
    return 'Игрок-' + this.peerId.slice(0, 4).toUpperCase();
  }

  setNick(nick) {
    const clean = (nick || '').trim().slice(0, 20) || ('Игрок-' + this.peerId.slice(0, 4).toUpperCase());
    this.nick = clean;
    try { localStorage.setItem(NICK_KEY, clean); } catch {}
    if (this.room) {
      this.room.broadcastEvent({
        t: 'hello',
        nick: this.nick,
        color: this.color,
        appearance: this.game.character || null,
        joinedAt: this.joinedAt,
      });
      this._updateLobbyAd();
      this.renderUI();
    }
  }

  syncAppearance(appearance) {
    const clean = sanitizeCharacter(appearance);
    this.color = hexToInt(clean.topColor, this.color);
    if (this.room) {
      this.room.broadcastEvent({
        t: 'appearance',
        appearance: clean,
        color: this.color,
      });
      this.renderUI();
    }
  }

  openLobby() {
    if (this.lobby) return;
    this.lobby = new LobbyDiscovery(this.peerId, {
      useTrackers: !this.game.world.info.cache_only,
      onChange: () => {
        if (this.game.modal === 'mp') this.renderRoomList();
      },
    });
  }

  closeLobby() {
    if (this.room) return;
    this.lobby?.close();
    this.lobby = null;
  }

  _updateLobbyAd() {
    if (!this.lobby) return;
    if (this.room && this.isHost()) {
      const loc = this.game.world.nearby(this.game.player.x, this.game.player.y);
      this.lobby.advertise({
        roomId: this.roomId,
        name: this.roomName || ('Комната ' + this.roomId),
        hostName: this.nick,
        city: loc.place || loc.road || 'Kvartal',
        origin: this.game.world.info?.origin || null,
        players: this.peers.size + 1,
        maxPlayers: this.maxPlayers,
      });
    } else {
      this.lobby.advertise(null);
    }
  }

  isHost() {
    if (!this.room) return false;
    for (const [id, peer] of this.peers) {
      if (peer.joinedAt < this.joinedAt) return false;
      if (peer.joinedAt === this.joinedAt && id < this.peerId) return false;
    }
    return true;
  }

  hostId() {
    if (!this.room) return null;
    let bestId = this.peerId;
    let bestAt = this.joinedAt;
    for (const [id, peer] of this.peers) {
      if (peer.joinedAt < bestAt || (peer.joinedAt === bestAt && id < bestId)) {
        bestAt = peer.joinedAt;
        bestId = id;
      }
    }
    return bestId;
  }

  createRoom(name, maxPlayers = 12) {
    const code = makeRoomCode();
    const title = (name || '').trim().slice(0, 32) || ('Комната ' + code);
    this.maxPlayers = clamp(Number(maxPlayers) || 12, 2, 24);
    this._joinInternal(code, title);
    this.game.notify('Создана комната ' + code);
  }

  joinRoom(roomId, name = '') {
    const clean = String(roomId || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
    if (!clean) {
      this.game.notify('Введите код комнаты');
      return;
    }
    this._joinInternal(clean, name || ('Комната ' + clean));
    this.game.notify('Подключение к комнате ' + clean + '…');
  }

  _joinInternal(code, title) {
    this.leaveRoom(true);
    this.roomId = code;
    this.roomName = title;
    this.joinedAt = Date.now();
    this.localCarId = this.game.player.car?.state?.spawned ? (this.peerId + ':car') : null;

    this.room = new P2PRoom('room:' + code, this.peerId, {
      useTrackers: !this.game.world.info.cache_only,
      onPeerJoin: id => this._onPeerJoin(id),
      onPeerLeave: id => this._onPeerLeave(id),
      onState: (id, data) => this._onState(id, data),
      onEvent: (id, data) => this._onEvent(id, data),
      onStatus: () => {
        if (this.game.modal === 'mp') this.renderUI();
      },
    });

    this._addChatLine('Система', '#ffd071', 'Вы вошли в комнату ' + code + ' (' + title + ')');
    this._updateLobbyAd();
    this._syncChatVisibility();
    this.renderUI();
    this._updateBadge();
  }

  leaveRoom(silent = false) {
    if (this.ridingCar) this.exitCarPassenger(true);
    if (this.room) {
      this.room.close();
      this.room = null;
    }
    for (const peer of this.peers.values()) this._disposePeerVisual(peer);
    this.peers.clear();
    for (const car of this.cars.values()) this._disposeCarVisual(car);
    this.cars.clear();
    this.claims.clear();
    this.roomId = null;
    this.roomName = '';
    this.game.life.remoteSlots?.clear();
    this._updateLobbyAd();
    this._syncChatVisibility();
    this._updateBadge();
    if (!silent) {
      this.game.notify('Вы вышли из комнаты');
      this.renderUI();
    }
  }

  _onPeerJoin(id) {
    if (!this.peers.has(id)) {
      this.peers.set(id, {
        id,
        nick: 'Игрок-' + id.slice(0, 4).toUpperCase(),
        color: colorForPeer(id),
        joinedAt: Date.now() + 5000,
        state: null,
        target: null,
        avatar: null,
        plate: null,
        walkPhase: 0,
      });
    }
    this.room.sendEvent(id, {
      t: 'hello',
      nick: this.nick,
      color: this.color,
      appearance: this.game.character || null,
      joinedAt: this.joinedAt,
    });
    if (this.isHost()) {
      this.room.sendEvent(id, { t: 'sim_sync', sim: this.game.sim, weather: this.game.settings.weather });
    }
    this._updateLobbyAd();
    this._updateBadge();
    this.renderUI();
  }

  _onPeerLeave(id) {
    const peer = this.peers.get(id);
    if (peer) {
      this._addChatLine('Система', '#a9b5b2', peer.nick + ' вышел из комнаты');
      this._disposePeerVisual(peer);
      this.peers.delete(id);
    }
    // If we were riding in a car driven by this peer, safely eject
    if (this.ridingCar) {
      const car = this.cars.get(this.ridingCar.carId);
      if (car && car.driverId === id) {
        this.exitCarPassenger(true);
        this.game.notify('Водитель отключился');
      }
    }
    // Release driver/passenger seats owned by this peer
    for (const car of this.cars.values()) {
      if (car.driverId === id) car.driverId = null;
      for (const [seat, pid] of Object.entries(car.seats || {})) {
        if (pid === id) delete car.seats[seat];
      }
    }
    this._updateLobbyAd();
    this._updateBadge();
    this.renderUI();
  }

  _onEvent(id, msg) {
    if (!msg || !msg.t) return;
    if (msg.t === 'hello') {
      let peer = this.peers.get(id);
      const isNew = !peer || !peer.greeted;
      if (!peer) {
        peer = { id, state: null, target: null, avatar: null, plate: null, walkPhase: 0 };
        this.peers.set(id, peer);
      }
      peer.nick = String(msg.nick || 'Игрок').slice(0, 20);
      peer.color = typeof msg.color === 'number' ? msg.color : colorForPeer(id);
      peer.joinedAt = Number(msg.joinedAt) || Date.now();
      peer.greeted = true;
      if (msg.appearance) {
        peer.appearance = sanitizeCharacter(msg.appearance);
        if (peer.avatar) {
          this.game.view.scene.remove(peer.avatar.root);
          peer.avatar.dispose?.();
          peer.avatar = null;
        }
      }
      if (peer.plate) {
        this.game.view.scene.remove(peer.plate.sprite);
        peer.plate.tex.dispose();
        peer.plate.mat.dispose();
        peer.plate = null;
      }
      if (isNew) {
        this._addChatLine('Система', '#a9b5b2', peer.nick + ' присоединился');
      }
      this._updateLobbyAd();
      this.renderUI();
      return;
    }

    if (msg.t === 'appearance') {
      let peer = this.peers.get(id);
      if (!peer) {
        peer = { id, nick: 'Игрок-' + id.slice(0, 4).toUpperCase(), color: colorForPeer(id), joinedAt: Date.now(), state: null, target: null, avatar: null, plate: null, walkPhase: 0 };
        this.peers.set(id, peer);
      }
      if (msg.appearance) {
        peer.appearance = sanitizeCharacter(msg.appearance);
        peer.color = typeof msg.color === 'number' ? msg.color : hexToInt(peer.appearance.topColor, peer.color);
        if (peer.avatar) {
          this.game.view.scene.remove(peer.avatar.root);
          peer.avatar.dispose?.();
          peer.avatar = null;
        }
        if (peer.plate) {
          this.game.view.scene.remove(peer.plate.sprite);
          peer.plate.tex.dispose();
          peer.plate.mat.dispose();
          peer.plate = null;
        }
        this.renderUI();
      }
      return;
    }

    if (msg.t === 'chat') {
      const nick = String(msg.nick || this.peers.get(id)?.nick || 'Игрок').slice(0, 20);
      const color = hexColor(typeof msg.color === 'number' ? msg.color : colorForPeer(id));
      const text = String(msg.text || '').slice(0, 240);
      if (text) this._addChatLine(nick, color, text);
      return;
    }

    if (msg.t === 'sim_sync') {
      if (id === this.hostId() && Number.isFinite(msg.sim)) {
        const diff = msg.sim - this.game.sim;
        if (Math.abs(diff) > 2.5) this.game.sim = msg.sim;
        else this.game.sim += diff * 0.25;
      }
      return;
    }

    if (msg.t === 'car_claim') {
      const incoming = { peerId: id, ts: Number(msg.ts) || Date.now() };
      const winner = resolveCarClaim(this.claims.get(msg.carId), incoming);
      this.claims.set(msg.carId, winner);
      const car = this.cars.get(msg.carId);
      if (car && winner.peerId === id) {
        car.driverId = id;
      }
      if (this.localCarId === msg.carId && winner.peerId === id && this.game.player.mode !== 'drive') {
        // Someone else claimed our parked car
        if (this.game.player.car) this.game.player.car.hide();
        this.localCarId = null;
      }
      return;
    }

    if (msg.t === 'car_seat') {
      const car = this.cars.get(msg.carId);
      if (!car) return;
      car.seats ??= {};
      if (msg.seat == null) {
        for (const [s, pid] of Object.entries(car.seats)) {
          if (pid === id) delete car.seats[s];
        }
      } else {
        car.seats[msg.seat] = id;
      }
      return;
    }

    if (msg.t === 'transit_sync') {
      applyTransitSnapshot(this.game.life, msg.list, this.game.sim, id);
      return;
    }
  }

  _onState(id, data) {
    if (!data || typeof data.x !== 'number' || typeof data.y !== 'number') return;
    let peer = this.peers.get(id);
    if (!peer) {
      peer = {
        id,
        nick: 'Игрок-' + id.slice(0, 4).toUpperCase(),
        color: colorForPeer(id),
        joinedAt: Date.now(),
        state: null,
        target: null,
        avatar: null,
        plate: null,
        walkPhase: 0,
      };
      this.peers.set(id, peer);
    }
    peer.target = data;
    if (!peer.state) peer.state = { ...data };
    peer.lastSeen = performance.now();

    // Update shared car record from player's active or parked car
    if (data.car) {
      const c = data.car;
      if (c.id && c.id !== this.localCarId) {
        let car = this.cars.get(c.id);
        if (!car) {
          car = {
            id: c.id,
            ownerId: id,
            driverId: c.driverId ?? null,
            style: c.style || 'gt',
            color: c.color || 0xe11d48,
            state: { ...c },
            target: { ...c },
            seats: c.seats ? { ...c.seats } : {},
            meshObj: null,
            lastSeen: performance.now(),
          };
          this.cars.set(c.id, car);
        } else {
          // Don't overwrite if we're currently driving it
          car.ownerId = id;
          car.driverId = c.driverId ?? null;
          car.style = c.style || car.style;
          car.color = c.color || car.color;
          car.target = { ...c };
          car.lastSeen = performance.now();
          if (c.seats) {
            car.seats = { ...car.seats, ...c.seats };
          }
        }
      }
    }
  }

  _sendState() {
    if (!this.room) return;
    const p = this.game.player;
    const car = p.car;
    const passenger = this.game.passenger;

    let carPayload = null;
    if (p.mode === 'drive' && car?.state?.spawned) {
      if (!this.localCarId) this.localCarId = this.peerId + ':car';
      const s = car.state;
      carPayload = {
        id: this.localCarId,
        driverId: this.peerId,
        x: s.pos.x,
        y: -s.pos.z,
        z: s.pos.y,
        yaw: s.yaw,
        pitch: s.groundPitch || 0,
        roll: s.groundRoll || 0,
        speed: s.speedKmh || 0,
        steer: s.steerAngle || 0,
        wheelSpin: s.wheelSpin || 0,
        headlights: !!s.headlightsOn,
        braking: (s.brake || 0) > 0.1 || !!s.handbrake,
        style: this.game.settings.carStyle || 'gt',
        color: this.game.settings.carStyle === 'estate' ? 0x335579 : this.game.settings.carStyle === 'saloon' ? 0xaab3b7 : 0xe11d48,
      };
    } else if (car?.state?.spawned && this.localCarId) {
      const s = car.state;
      carPayload = {
        id: this.localCarId,
        driverId: null,
        x: s.pos.x,
        y: -s.pos.z,
        z: s.pos.y,
        yaw: s.yaw,
        pitch: s.groundPitch || 0,
        roll: s.groundRoll || 0,
        speed: 0,
        steer: s.steerAngle || 0,
        wheelSpin: s.wheelSpin || 0,
        headlights: !!s.headlightsOn,
        braking: false,
        style: this.game.settings.carStyle || 'gt',
        color: this.game.settings.carStyle === 'estate' ? 0x335579 : this.game.settings.carStyle === 'saloon' ? 0xaab3b7 : 0xe11d48,
      };
    }

    const msg = {
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      pitch: p.pitch,
      speed: p.mode === 'drive' ? (car?.state?.speedMs || 0) : Math.hypot(p.vx, p.vy),
      mode: this.ridingCar ? 'passenger' : (passenger.ride ? 'transit' : p.mode),
      crouch: !!p.crouch,
      car: carPayload,
      carId: this.ridingCar?.carId || (p.mode === 'drive' ? this.localCarId : null),
      carSeat: this.ridingCar?.seat ?? null,
    };
    this.room.broadcastState(msg);
  }

  _sendTransit(simTime) {
    if (!this.room || !this.game.life?.movers?.length) return;
    const isHost = this.isHost();
    const list = [];
    for (const m of this.game.life.movers) {
      if (!cabins[m.type] || m.remote) continue;
      if (!isHost && !m.riding) continue;
      if (!m.netId) continue;
      list.push({
        netId: m.netId,
        slot: m.slot,
        type: m.type,
        ref: m.ref || '',
        routeId: m.route?.id ?? null,
        routeTo: m.route?.to || '',
        x: m.x,
        y: m.y,
        z: m.z,
        angle: m.angle,
        pitch: m.pitch || 0,
        v: m.v || 0,
        open: m.open || 0,
        side: m.side || 1,
        until: m.until || 0,
        station: m.station || '',
        nextName: m.nextName || '',
        cars: (m.cars || []).map(c => ({ x: c.x, y: c.y, z: c.z, angle: c.angle, pitch: c.pitch || 0 })),
      });
    }
    if (list.length) {
      this.room.broadcastEvent({ t: 'transit_sync', list, sim: simTime });
    }
  }

  update(dt, simTime) {
    const now = performance.now();

    // Tag local parked car mesh for RMB pickup
    if (this.game.player.car?.mesh?.root) {
      const root = this.game.player.car.mesh.root;
      if (!root.userData._taggedLocal) {
        tagObject(root, 'localCar', true);
        root.userData._taggedLocal = true;
      }
    }

    if (!this.room) return;

    // Network ticks
    if (now - this.lastStateSend >= 66) {
      this.lastStateSend = now;
      this._sendState();
    }
    if (now - this.lastTransitSend >= 125) {
      this.lastTransitSend = now;
      this._sendTransit(simTime);
    }
    if (this.isHost() && now - this.lastSimSend >= 4000) {
      this.lastSimSend = now;
      this.room.broadcastEvent({ t: 'sim_sync', sim: simTime, weather: this.game.settings.weather });
    }

    // Interpolate remote cars
    const k = 1 - Math.exp(-Math.max(0, dt) * 14);
    for (const [carId, car] of this.cars) {
      if (now - car.lastSeen > 8000 && (!this.ridingCar || this.ridingCar.carId !== carId)) {
        this._disposeCarVisual(car);
        this.cars.delete(carId);
        continue;
      }
      const s = car.state;
      const t = car.target;
      s.x += (t.x - s.x) * k;
      s.y += (t.y - s.y) * k;
      s.z += (t.z - s.z) * k;
      s.yaw += unwrapAngle(t.yaw - s.yaw) * k;
      s.pitch = (s.pitch || 0) + ((t.pitch || 0) - (s.pitch || 0)) * k;
      s.roll = (s.roll || 0) + ((t.roll || 0) - (s.roll || 0)) * k;
      s.steer = (s.steer || 0) + ((t.steer || 0) - (s.steer || 0)) * k;
      s.wheelSpin = t.wheelSpin || 0;
      s.speed = t.speed || 0;
      s.headlights = !!t.headlights;
      s.braking = !!t.braking;

      if (!car.meshObj) {
        car.meshObj = buildSportsCarMesh(this.game.view.scene, { remote: true });
        tagObject(car.meshObj.root, 'mpCarId', carId);
      }
      const m = car.meshObj;
      m.root.visible = carId !== this.localCarId;
      m.root.position.set(s.x, s.z, -s.y);
      m.root.rotation.set(s.pitch, s.yaw, s.roll, 'YXZ');
      const isCockpitPassenger = this.ridingCar?.carId === carId && this.ridingCar.camView === 0;
      m.bodyStyle(car.style || 'gt', isCockpitPassenger);
      m.paintMat.color.setHex(car.color || 0xe11d48);
      m.wheel.rotation.z = s.steer * 3.1;
      m.headMat.emissiveIntensity = s.headlights ? 1.8 : 0.4;
      m.tailMat.emissiveIntensity = s.braking ? 2.4 : (s.headlights ? 1.0 : 0.5);
      for (const w of m.wheels) {
        if (w.front) w.steerGroup.rotation.y = s.steer;
        w.spinGroup.rotation.x = s.wheelSpin;
      }
    }

    // Interpolate remote peer avatars
    for (const peer of this.peers.values()) {
      if (!peer.state || !peer.target) continue;
      const s = peer.state;
      const t = peer.target;
      s.x += (t.x - s.x) * k;
      s.y += (t.y - s.y) * k;
      s.z += (t.z - s.z) * k;
      s.yaw += unwrapAngle(t.yaw - s.yaw) * k;
      s.pitch += (t.pitch - s.pitch) * k;
      s.mode = t.mode;
      s.speed = t.speed || 0;
      s.crouch = !!t.crouch;

      if (!peer.avatar) {
        const look = peer.appearance || { ...DEFAULT_CHARACTER, topColor: hexColor(peer.color) };
        peer.avatar = buildAvatar(look, { isLocal: false });
        this.game.view.scene.add(peer.avatar.root);
      }
      if (!peer.plate) {
        peer.plate = makeNameplate(peer.nick, hexColor(peer.color));
        this.game.view.scene.add(peer.plate.sprite);
      }

      const av = peer.avatar;
      const hiddenInCar = s.mode === 'drive' || s.mode === 'passenger';
      av.root.visible = !hiddenInCar;
      av.root.position.set(s.x, s.z, -s.y);
      av.root.rotation.set(0, s.yaw, 0);
      updateAvatarPose(av, {
        mode: s.mode,
        speed: s.speed,
        crouch: s.crouch,
        pitch: s.pitch,
        isLocal: false,
      }, dt);

      const heightScale = av.appearance?.height || 1;
      peer.plate.sprite.position.set(s.x, s.z + (s.mode === 'drive' ? 2.15 : 2.1 * heightScale), -s.y);
      peer.plate.sprite.visible = true;
    }

    if (this.game.modal === 'mp' && now - this.lastUiRefresh > 800) {
      this.lastUiRefresh = now;
      this.renderUI();
    }
  }

  pickVehicle(nx, ny) {
    if (this.ridingCar) return false;
    const p = this.game.player;
    if (p.mode === 'drive' || this.game.passenger.ride) return false;

    const targets = [];
    if (p.car?.mesh?.root?.visible) targets.push(p.car.mesh.root);
    for (const car of this.cars.values()) {
      if (car.meshObj?.root?.visible) targets.push(car.meshObj.root);
    }
    if (!targets.length) return false;

    this.pointer.set(nx, ny);
    this.raycaster.setFromCamera(this.pointer, this.game.view.camera);
    this.raycaster.far = 9.5;
    const hits = this.raycaster.intersectObjects(targets, true);
    if (!hits.length) return false;

    const hitObj = hits[0].object;
    if (hitObj.userData?.localCar) {
      p.setMode('drive');
      return true;
    }
    const carId = hitObj.userData?.mpCarId;
    if (!carId) return false;
    const car = this.cars.get(carId);
    if (!car) return false;

    if (!car.driverId) {
      this.claimCarAsDriver(carId);
    } else if (car.driverId !== this.peerId) {
      this.enterCarPassenger(carId);
    }
    return true;
  }

  claimCarAsDriver(carId) {
    const car = this.cars.get(carId);
    if (!car) return;
    const claim = { peerId: this.peerId, ts: Date.now() };
    const winner = resolveCarClaim(this.claims.get(carId), claim);
    this.claims.set(carId, winner);
    if (this.room) {
      this.room.broadcastEvent({ t: 'car_claim', carId, ts: claim.ts });
    }
    if (winner.peerId !== this.peerId) {
      this.game.notify('Машину уже занял другой игрок');
      return;
    }
    if (this.ridingCar?.carId === carId) {
      this.exitCarPassenger(true);
    }
    car.driverId = this.peerId;
    this.localCarId = carId;
    if (car.meshObj) car.meshObj.root.visible = false;

    const s = car.state;
    const p = this.game.player;
    this.game.settings.carStyle = car.style || this.game.settings.carStyle;
    p.driving(false);
    p.car.spawnAt(s.x, -s.y, s.yaw, true);
    p.car.enter(s.x, -s.y, s.yaw);
    p.x = s.x;
    p.y = s.y;
    p.z = s.z;
    p.yaw = s.yaw;
    this.game.notify('Вы сели за руль');
  }

  enterCarPassenger(carId) {
    const car = this.cars.get(carId);
    if (!car) return;
    const seat = assignPassengerSeat(car.seats, this.peerId);
    if (seat == null) {
      this.game.notify('В машине нет свободных мест');
      return;
    }
    car.seats ??= {};
    car.seats[seat] = this.peerId;
    this.ridingCar = { carId, seat, camView: 0, lookYaw: 0, lookPitch: -0.06 };
    if (this.room) {
      this.room.broadcastEvent({ t: 'car_seat', carId, seat });
    }
    const hint = $('transit');
    if (hint) {
      hint.hidden = false;
      hint.textContent = 'Пассажир · V · Камера · E · Выйти';
    }
    this.game.notify('Вы сели пассажиром');
  }

  exitCarPassenger(silent = false) {
    if (!this.ridingCar) return;
    const { carId, seat } = this.ridingCar;
    const car = this.cars.get(carId);
    this.ridingCar = null;
    if (car?.seats && car.seats[seat] === this.peerId) {
      delete car.seats[seat];
    }
    if (this.room) {
      this.room.broadcastEvent({ t: 'car_seat', carId, seat: null });
    }
    const p = this.game.player;
    if (car) {
      const side = SEAT_OFFSETS[seat]?.exitSide || 1;
      const s = car.state;
      p.x = s.x + side * 1.9 * Math.cos(s.yaw);
      p.y = s.y + side * 1.9 * Math.sin(s.yaw);
      p.z = this.game.world.floor(p.x, p.y, s.z);
      p.yaw = s.yaw;
      p.pitch = -0.03;
      p.eye = p.z + 1.68;
      p.syncCamera(0);
    }
    const hint = $('transit');
    if (hint) hint.hidden = true;
    if (!silent) this.game.notify('Вы вышли из машины');
  }

  cyclePassengerCamera() {
    if (!this.ridingCar) return;
    this.ridingCar.camView = (this.ridingCar.camView + 1) % 2;
    this.game.notify(this.ridingCar.camView === 0 ? 'Вид из салона' : 'Вид снаружи');
  }

  onPassengerLook(dx, dy) {
    if (!this.ridingCar) return;
    const sens = (this.game.settings?.sensitivity ?? 1) * 0.0022;
    const ySign = this.game.settings?.invertY ? -1 : 1;
    this.ridingCar.lookYaw = clamp(this.ridingCar.lookYaw - dx * sens, -1.7, 1.7);
    this.ridingCar.lookPitch = clamp(this.ridingCar.lookPitch - dy * ySign * sens, -0.85, 0.85);
  }

  updatePassengerCamera() {
    if (!this.ridingCar) return false;
    const car = this.cars.get(this.ridingCar.carId);
    if (!car) {
      this.exitCarPassenger(true);
      return false;
    }
    const s = car.state;
    const p = this.game.player;
    p.x = s.x;
    p.y = s.y;
    p.z = s.z;
    p.yaw = s.yaw;
    p.alt = 2;

    const cam = this.game.view.camera;
    const off = SEAT_OFFSETS[this.ridingCar.seat] || SEAT_OFFSETS[1];
    if (this.ridingCar.camView === 0) {
      const local = new THREE.Vector3(off.x, off.y, off.z);
      local.applyEuler(new THREE.Euler(s.pitch || 0, s.yaw, s.roll || 0, 'YXZ'));
      cam.position.set(s.x + local.x, s.z + local.y, -s.y + local.z);
      cam.rotation.set((s.pitch || 0) + this.ridingCar.lookPitch, s.yaw + this.ridingCar.lookYaw, (s.roll || 0) * 0.4, 'YXZ');
    } else {
      const yaw = s.yaw + this.ridingCar.lookYaw;
      const dist = 6.8;
      cam.position.set(s.x + Math.sin(yaw) * dist, s.z + 2.5 - this.ridingCar.lookPitch * 2.2, -s.y + Math.cos(yaw) * dist);
      cam.lookAt(s.x, s.z + 1.1, -s.y);
    }

    const hint = $('transit');
    if (hint) {
      hint.hidden = false;
      hint.textContent = car.driverId
        ? 'Пассажир · V · Камера · E · Выйти'
        : 'Водитель вышел · R · Сесть за руль · E · Выйти';
    }
    return true;
  }

  takeOverIfEmpty() {
    if (!this.ridingCar) return false;
    const car = this.cars.get(this.ridingCar.carId);
    if (!car || car.driverId) return false;
    this.claimCarAsDriver(car.id);
    return true;
  }

  teleportToPeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer?.state) {
      this.game.notify('Позиция игрока ещё не получена');
      return;
    }
    this.game.close(true);
    this.game.travel({ x_m: peer.state.x, y_m: peer.state.y, h: 1.68, exact: true, yaw: peer.state.yaw || 0 });
  }

  getMinimapPeers() {
    if (!this.room) return [];
    const list = [];
    for (const peer of this.peers.values()) {
      if (!peer.state) continue;
      list.push({
        x: peer.state.x,
        y: peer.state.y,
        color: hexColor(peer.color),
        nick: peer.nick,
      });
    }
    return list;
  }

  _disposePeerVisual(peer) {
    if (peer.avatar) {
      this.game.view.scene.remove(peer.avatar.root);
      peer.avatar.dispose?.();
      peer.avatar = null;
    }
    if (peer.plate) {
      this.game.view.scene.remove(peer.plate.sprite);
      peer.plate.tex.dispose();
      peer.plate.mat.dispose();
      peer.plate = null;
    }
  }

  _disposeCarVisual(car) {
    if (car.meshObj) {
      this.game.view.scene.remove(car.meshObj.root);
      car.meshObj = null;
    }
  }

  // --- Chat ---
  sendChat(text) {
    const clean = String(text || '').trim().slice(0, 240);
    if (!clean || !this.room) return;
    this.room.broadcastEvent({ t: 'chat', nick: this.nick, color: this.color, text: clean, ts: Date.now() });
    this._addChatLine(this.nick, hexColor(this.color), clean);
  }

  _addChatLine(nick, color, text) {
    const log = $('mp-chat-log');
    if (!log) return;
    const row = node('div', null, 'mp-msg');
    const name = node('b', nick + ': ');
    name.style.color = color;
    row.append(name, document.createTextNode(text));
    log.append(row);
    while (log.children.length > 40) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
    this._wakeChat();
  }

  _wakeChat() {
    const box = $('mp-chat');
    if (!box) return;
    box.classList.remove('idle');
    clearTimeout(this.chatFadeTimer);
    if (!this.chatOpen) {
      this.chatFadeTimer = setTimeout(() => {
        if (!this.chatOpen) box.classList.add('idle');
      }, 9000);
    }
  }

  _syncChatVisibility() {
    const box = $('mp-chat');
    if (!box) return;
    box.hidden = !this.room;
    if (this.room) this._wakeChat();
  }

  openChat() {
    if (!this.room) return;
    const input = $('mp-chat-input');
    const form = $('mp-chat-form');
    if (!input || !form) return;
    if (document.pointerLockElement) document.exitPointerLock();
    this.chatOpen = true;
    form.hidden = false;
    $('mp-chat')?.classList.remove('idle');
    clearTimeout(this.chatFadeTimer);
    this.game.player.clear();
    input.focus();
  }

  closeChat() {
    const input = $('mp-chat-input');
    const form = $('mp-chat-form');
    this.chatOpen = false;
    if (input) input.value = '';
    if (form) form.hidden = true;
    input?.blur();
    this._wakeChat();
  }

  // --- UI ---
  _updateBadge() {
    const badge = $('mp-badge');
    if (!badge) return;
    if (!this.room) {
      badge.hidden = true;
    } else {
      badge.hidden = false;
      badge.textContent = String(this.peers.size + 1);
    }
  }

  _initUI() {
    const nickInput = $('mp-nick');
    if (nickInput) {
      nickInput.value = this.nick;
      nickInput.onchange = () => this.setNick(nickInput.value);
    }
    const createBtn = $('mp-create');
    if (createBtn) {
      createBtn.onclick = () => {
        const name = $('mp-room-name')?.value || '';
        this.createRoom(name);
      };
    }
    const joinBtn = $('mp-join-btn');
    if (joinBtn) {
      joinBtn.onclick = () => {
        const code = $('mp-join-code')?.value || '';
        this.joinRoom(code);
      };
    }
    const leaveBtn = $('mp-leave');
    if (leaveBtn) leaveBtn.onclick = () => this.leaveRoom();
    const copyBtn = $('mp-copy');
    if (copyBtn) {
      copyBtn.onclick = () => {
        if (!this.roomId) return;
        navigator.clipboard?.writeText(this.roomId).then(() => {
          this.game.notify('Код скопирован: ' + this.roomId);
        }).catch(() => this.game.notify('Код комнаты: ' + this.roomId));
      };
    }
    const refreshBtn = $('mp-refresh');
    if (refreshBtn) refreshBtn.onclick = () => this.renderRoomList();

    const chatForm = $('mp-chat-form');
    const chatInput = $('mp-chat-input');
    if (chatForm && chatInput) {
      chatForm.onsubmit = e => {
        e.preventDefault();
        if (chatInput.value.trim()) this.sendChat(chatInput.value);
        this.closeChat();
      };
      chatInput.onkeydown = e => {
        e.stopPropagation();
        if (e.code === 'Escape') {
          e.preventDefault();
          this.closeChat();
        }
      };
    }
  }

  renderRoomList() {
    const box = $('mp-rooms');
    if (!box) return;
    const rooms = this.lobby?.rooms() || [];
    box.replaceChildren();
    if (!rooms.length) {
      box.append(node('div', 'Активных комнат пока не найдено. Создайте свою или войдите по коду.', 'mp-empty'));
      return;
    }
    for (const r of rooms) {
      const row = node('div', null, 'mp-room-row');
      const info = node('div', null, 'mp-room-meta');
      info.append(
        node('b', r.name || r.roomId),
        node('small', `${r.hostName || 'Хост'} · ${r.city || 'Город'} · ${r.players || 1}/${r.maxPlayers || 12} · ${r.roomId}`)
      );
      const btn = node('button', 'Войти', 'outline');
      btn.onclick = () => this.joinRoom(r.roomId, r.name);
      row.append(info, btn);
      box.append(row);
    }
  }

  renderUI() {
    const lobbyView = $('mp-lobby-view');
    const roomView = $('mp-room-view');
    if (!lobbyView || !roomView) return;

    this._updateBadge();
    if (!this.room) {
      $('mp-status').textContent = this.game.world.info.cache_only ? 'Автономно · только вкладки на этом устройстве' : 'Можно войти по коду или выбрать комнату';
      lobbyView.hidden = false;
      roomView.hidden = true;
      this.renderRoomList();
      return;
    }
    lobbyView.hidden = true;
    roomView.hidden = false;
    const title = $('mp-active-title');
    if (title) title.textContent = this.roomName || this.roomId;
    const code = $('mp-active-code');
    if (code) code.textContent = this.roomId;
    const status = $('mp-status');
    if (status) {
      const tr = this.room.trackerCount();
      status.textContent = (this.isHost() ? 'Вы хост · ' : '') + 'Игроков: ' + (this.peers.size + 1) + (tr ? ` · Трекеры: ${tr}` : ' · Локально');
    }

    const list = $('mp-players');
    if (list) {
      list.replaceChildren();
      const me = node('div', null, 'mp-player-row');
      const myDot = node('span', null, 'mp-dot');
      myDot.style.background = hexColor(this.color);
      me.append(myDot, node('span', this.nick + ' (вы)'), node('small', this.isHost() ? 'Хост' : ''));
      list.append(me);

      for (const peer of this.peers.values()) {
        const row = node('div', null, 'mp-player-row');
        const dot = node('span', null, 'mp-dot');
        dot.style.background = hexColor(peer.color);
        const info = node('span', peer.nick);
        const btn = node('button', 'К нему', 'outline');
        btn.onclick = () => this.teleportToPeer(peer.id);
        row.append(dot, info, btn);
        list.append(row);
      }
    }
  }
}
