// Serverless P2P transport using WebRTC DataChannels signaled over public
// WebTorrent WebSocket trackers, plus BroadcastChannel for instant local tabs.

const DEFAULT_TRACKERS = [
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
  'wss://tracker.btorrent.xyz',
  'wss://tracker.files.fm:7073/announce',
];

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const encoder = new TextEncoder();

export function sha1Bytes(str) {
  const data = typeof str === 'string' ? encoder.encode(str) : str;
  const len = data.length;
  const bitLen = len * 8;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Int32Array(80);

  for (let i = 0; i < paddedLen; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getInt32(i + j * 4, false);
    for (let j = 16; j < 80; j++) {
      const t = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
      w[j] = (t << 1) | (t >>> 31);
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let j = 0; j < 80; j++) {
      let f, k;
      if (j < 20) {
        f = (b & c) | ((~b) & d);
        k = 0x5a827999;
      } else if (j < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (j < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[j]) | 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = temp;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, h0, false);
  ov.setUint32(4, h1, false);
  ov.setUint32(8, h2, false);
  ov.setUint32(12, h3, false);
  ov.setUint32(16, h4, false);
  return out;
}

export function bytesToBinaryString(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

export function randomId(len = 20) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint8Array(len);
    crypto.getRandomValues(arr);
    for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
  } else {
    for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
export { makeRoomCode };

function waitForIce(pc, timeoutMs = 1500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', onChange);
      clearTimeout(timer);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

export class P2PRoom {
  constructor(roomKey, peerId, options = {}) {
    this.roomKey = roomKey;
    this.peerId = peerId;
    this.trackers = options.trackers || DEFAULT_TRACKERS;
    this.infoHash = bytesToBinaryString(sha1Bytes('kvartaly:' + roomKey));
    this.closed = false;

    this.onPeerJoin = options.onPeerJoin || null;
    this.onPeerLeave = options.onPeerLeave || null;
    this.onState = options.onState || null;
    this.onEvent = options.onEvent || null;
    this.onStatus = options.onStatus || null;

    this.sockets = new Map();       // url -> WebSocket
    this.rtcPeers = new Map();      // peerId -> { pc, stateCh, eventsCh, open }
    this.localPeers = new Map();    // peerId -> lastSeenMs (via BroadcastChannel)
    this.joinedPeers = new Map();   // peerId -> 'rtc' | 'local'
    this.pendingOffers = new Map(); // offerId -> { pc, stateCh, eventsCh, createdAt }
    this.intervals = [];
    this.bc = null;

    this._initBroadcastChannel();
    if (options.useTrackers !== false && typeof WebSocket !== 'undefined' && typeof RTCPeerConnection !== 'undefined') {
      this._initTrackers();
    }
    this._startMaintenance();
  }

  _initBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.bc = new BroadcastChannel('kvartaly-p2p:' + this.roomKey);
      this.bc.onmessage = ev => this._onLocalMessage(ev.data);
      this._postLocal({ k: 'hello', from: this.peerId });
    } catch {
      this.bc = null;
    }
  }

  _postLocal(msg) {
    if (!this.bc || this.closed) return;
    try { this.bc.postMessage(msg); } catch {}
  }

  _onLocalMessage(msg) {
    if (this.closed || !msg || !msg.from || msg.from === this.peerId) return;
    const from = msg.from;
    if (msg.to && msg.to !== this.peerId) return;
    this.localPeers.set(from, Date.now());
    if (msg.k === 'hello') {
      if (!this.joinedPeers.has(from)) {
        this._markJoined(from, 'local');
      }
      this._postLocal({ k: 'hi', from: this.peerId, to: from });
    } else if (msg.k === 'hi') {
      if (!this.joinedPeers.has(from)) {
        this._markJoined(from, 'local');
      }
    } else if (msg.k === 'bye') {
      this.localPeers.delete(from);
      if (!this._hasRtcOpen(from)) this._markLeft(from);
    } else if (msg.k === 'state') {
      if (!this.joinedPeers.has(from)) this._markJoined(from, 'local');
      this.onState?.(from, msg.d);
    } else if (msg.k === 'event') {
      if (!this.joinedPeers.has(from)) this._markJoined(from, 'local');
      this.onEvent?.(from, msg.d);
    }
  }

  _hasRtcOpen(peerId) {
    const entry = this.rtcPeers.get(peerId);
    return !!(entry && (entry.eventsCh?.readyState === 'open' || entry.stateCh?.readyState === 'open'));
  }

  _markJoined(peerId, transport) {
    const prev = this.joinedPeers.get(peerId);
    this.joinedPeers.set(peerId, transport);
    if (!prev) {
      this.onPeerJoin?.(peerId, transport);
    }
  }

  _markLeft(peerId) {
    if (this.joinedPeers.delete(peerId)) {
      this.onPeerLeave?.(peerId);
    }
  }

  _initTrackers() {
    for (const url of this.trackers) {
      this._connectTracker(url);
    }
  }

  _connectTracker(url) {
    if (this.closed) return;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      return;
    }
    this.sockets.set(url, ws);

    ws.onopen = () => {
      if (this.closed) { ws.close(); return; }
      this.onStatus?.();
      this._announce(ws, 4);
    };

    ws.onmessage = ev => {
      if (this.closed) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      this._onTrackerMessage(ws, msg);
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };

    ws.onclose = () => {
      if (this.sockets.get(url) === ws) this.sockets.delete(url);
      this.onStatus?.();
      if (!this.closed) {
        const t = setTimeout(() => this._connectTracker(url), 10000);
        this.intervals.push({ clear: () => clearTimeout(t) });
      }
    };
  }

  async _createOfferEntry() {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const eventsCh = pc.createDataChannel('events', { ordered: true });
    const stateCh = pc.createDataChannel('state', { ordered: false, maxRetransmits: 0 });
    const entry = { pc, eventsCh, stateCh, createdAt: Date.now(), peerId: null, open: false };
    this._wireChannels(entry);
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIce(pc, 1500);
      if (this.closed || !pc.localDescription) {
        pc.close();
        return null;
      }
      return entry;
    } catch {
      pc.close();
      return null;
    }
  }

  _wireChannels(entry) {
    const markOpen = () => {
      if (this.closed || !entry.peerId) return;
      entry.open = true;
      this._markJoined(entry.peerId, 'rtc');
    };
    const attach = (ch, kind) => {
      ch.onopen = markOpen;
      ch.onmessage = ev => {
        if (this.closed || !entry.peerId) return;
        let data;
        try { data = JSON.parse(ev.data); } catch { return; }
        if (kind === 'state') this.onState?.(entry.peerId, data);
        else this.onEvent?.(entry.peerId, data);
      };
      ch.onclose = () => {
        if (entry.peerId && !this._hasRtcOpen(entry.peerId)) {
          this.rtcPeers.delete(entry.peerId);
          if (!this.localPeers.has(entry.peerId)) this._markLeft(entry.peerId);
        }
      };
    };
    if (entry.eventsCh) attach(entry.eventsCh, 'event');
    if (entry.stateCh) attach(entry.stateCh, 'state');

    entry.pc.onconnectionstatechange = () => {
      const st = entry.pc.connectionState;
      if (st === 'failed' || st === 'closed' || st === 'disconnected') {
        if (entry.peerId && this.rtcPeers.get(entry.peerId) === entry) {
          this.rtcPeers.delete(entry.peerId);
          if (!this.localPeers.has(entry.peerId)) this._markLeft(entry.peerId);
        }
      }
    };
  }

  async _announce(ws, numwant = 4) {
    if (this.closed || ws.readyState !== 1) return;
    const offers = [];
    for (let i = 0; i < numwant; i++) {
      const entry = await this._createOfferEntry();
      if (!entry || this.closed) break;
      const offerId = randomId(20);
      this.pendingOffers.set(offerId, entry);
      offers.push({ offer_id: offerId, offer: { type: 'offer', sdp: entry.pc.localDescription.sdp } });
    }
    if (this.closed || ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify({
        action: 'announce',
        info_hash: this.infoHash,
        peer_id: this.peerId,
        numwant: offers.length || 4,
        uploaded: 0,
        downloaded: 0,
        left: 1,
        offers,
      }));
    } catch {}
  }

  async _onTrackerMessage(ws, msg) {
    if (msg.action !== 'announce') return;
    const remoteId = msg.peer_id;
    if (!remoteId || remoteId === this.peerId) return;

    // Incoming offer from another peer
    if (msg.offer && msg.offer_id) {
      if (this._hasRtcOpen(remoteId)) return;
      // Glare resolution: if we already have a connecting RTC peer to remoteId, let lower peerId win as offerer
      const existing = this.rtcPeers.get(remoteId);
      if (existing && existing.pc.connectionState !== 'failed' && this.peerId < remoteId) return;

      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      const entry = { pc, eventsCh: null, stateCh: null, peerId: remoteId, createdAt: Date.now(), open: false };
      this.rtcPeers.set(remoteId, entry);

      pc.ondatachannel = ev => {
        const ch = ev.channel;
        if (ch.label === 'events') entry.eventsCh = ch;
        else entry.stateCh = ch;
        this._wireChannels(entry);
      };

      try {
        await pc.setRemoteDescription(msg.offer);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await waitForIce(pc, 1500);
        if (this.closed || ws.readyState !== 1 || !pc.localDescription) {
          pc.close();
          return;
        }
        ws.send(JSON.stringify({
          action: 'announce',
          info_hash: this.infoHash,
          peer_id: this.peerId,
          to_peer_id: remoteId,
          offer_id: msg.offer_id,
          answer: { type: 'answer', sdp: pc.localDescription.sdp },
        }));
      } catch {
        pc.close();
        if (this.rtcPeers.get(remoteId) === entry) this.rtcPeers.delete(remoteId);
      }
      return;
    }

    // Incoming answer to one of our pooled offers
    if (msg.answer && msg.offer_id) {
      const entry = this.pendingOffers.get(msg.offer_id);
      if (!entry) return;
      this.pendingOffers.delete(msg.offer_id);
      if (this._hasRtcOpen(remoteId)) {
        try { entry.pc.close(); } catch {}
        return;
      }
      entry.peerId = remoteId;
      this.rtcPeers.set(remoteId, entry);
      try {
        await entry.pc.setRemoteDescription(msg.answer);
      } catch {
        entry.pc.close();
        if (this.rtcPeers.get(remoteId) === entry) this.rtcPeers.delete(remoteId);
      }
    }
  }

  _startMaintenance() {
    // Periodic tracker re-announce + offer cleanup
    const reannounce = setInterval(() => {
      if (this.closed) return;
      const now = Date.now();
      for (const [id, entry] of this.pendingOffers) {
        if (now - entry.createdAt > 45000) {
          this.pendingOffers.delete(id);
          try { entry.pc.close(); } catch {}
        }
      }
      for (const ws of this.sockets.values()) {
        if (ws.readyState === 1) this._announce(ws, 2);
      }
    }, 18000);
    this.intervals.push({ clear: () => clearInterval(reannounce) });

    // Local BroadcastChannel heartbeat + timeout
    const hb = setInterval(() => {
      if (this.closed) return;
      this._postLocal({ k: 'hello', from: this.peerId });
      const now = Date.now();
      for (const [id, ts] of this.localPeers) {
        if (now - ts > 10000) {
          this.localPeers.delete(id);
          if (!this._hasRtcOpen(id)) this._markLeft(id);
        }
      }
    }, 3000);
    this.intervals.push({ clear: () => clearInterval(hb) });
  }

  sendState(peerId, obj) {
    if (this.closed) return;
    const rtc = this.rtcPeers.get(peerId);
    if (rtc?.stateCh?.readyState === 'open') {
      try { rtc.stateCh.send(JSON.stringify(obj)); } catch {}
      return;
    }
    if (this.localPeers.has(peerId)) {
      this._postLocal({ k: 'state', from: this.peerId, to: peerId, d: obj });
    }
  }

  broadcastState(obj) {
    if (this.closed) return;
    const payload = JSON.stringify(obj);
    let sentLocal = false;
    for (const [id, rtc] of this.rtcPeers) {
      if (rtc.stateCh?.readyState === 'open') {
        try { rtc.stateCh.send(payload); } catch {}
      } else if (this.localPeers.has(id)) {
        sentLocal = true;
      }
    }
    if (sentLocal || this.localPeers.size > 0) {
      // BroadcastChannel deduplicates by peerId on receivers that already have RTC
      for (const id of this.localPeers.keys()) {
        if (!this._hasRtcOpen(id)) {
          this._postLocal({ k: 'state', from: this.peerId, to: id, d: obj });
        }
      }
    }
  }

  sendEvent(peerId, obj) {
    if (this.closed) return;
    const rtc = this.rtcPeers.get(peerId);
    if (rtc?.eventsCh?.readyState === 'open') {
      try { rtc.eventsCh.send(JSON.stringify(obj)); } catch {}
      return;
    }
    if (this.localPeers.has(peerId)) {
      this._postLocal({ k: 'event', from: this.peerId, to: peerId, d: obj });
    }
  }

  broadcastEvent(obj) {
    if (this.closed) return;
    const payload = JSON.stringify(obj);
    for (const rtc of this.rtcPeers.values()) {
      if (rtc.eventsCh?.readyState === 'open') {
        try { rtc.eventsCh.send(payload); } catch {}
      }
    }
    for (const id of this.localPeers.keys()) {
      if (!this._hasRtcOpen(id)) {
        this._postLocal({ k: 'event', from: this.peerId, to: id, d: obj });
      }
    }
  }

  peerIds() {
    return [...this.joinedPeers.keys()];
  }

  trackerCount() {
    let n = 0;
    for (const ws of this.sockets.values()) if (ws.readyState === 1) n++;
    return n;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this._postLocal({ k: 'bye', from: this.peerId });
    for (const it of this.intervals) it.clear();
    this.intervals = [];
    for (const entry of this.pendingOffers.values()) {
      try { entry.pc.close(); } catch {}
    }
    this.pendingOffers.clear();
    for (const entry of this.rtcPeers.values()) {
      try { entry.eventsCh?.close(); } catch {}
      try { entry.stateCh?.close(); } catch {}
      try { entry.pc.close(); } catch {}
    }
    this.rtcPeers.clear();
    for (const ws of this.sockets.values()) {
      try { ws.close(); } catch {}
    }
    this.sockets.clear();
    try { this.bc?.close(); } catch {}
    this.bc = null;
    this.localPeers.clear();
    this.joinedPeers.clear();
  }
}

export class LobbyDiscovery {
  constructor(peerId, options = {}) {
    this.peerId = peerId;
    this.ad = null;
    this.found = new Map(); // roomId -> { ...ad, seenAt }
    this.onChange = options.onChange || null;
    this.room = new P2PRoom('kvartaly:lobby:v1', peerId, {
      useTrackers: options.useTrackers,
      onPeerJoin: id => {
        if (this.ad) this.room.sendEvent(id, { t: 'room_ad', ...this.ad, ts: Date.now() });
      },
      onEvent: (_id, msg) => {
        if (!msg || msg.t !== 'room_ad' || !msg.roomId) return;
        this.found.set(msg.roomId, { ...msg, seenAt: Date.now() });
        this.onChange?.(this.rooms());
      },
    });
    this.timer = setInterval(() => {
      if (this.ad) {
        this.room.broadcastEvent({ t: 'room_ad', ...this.ad, ts: Date.now() });
      }
      const now = Date.now();
      let changed = false;
      for (const [id, r] of this.found) {
        if (now - r.seenAt > 12000) {
          this.found.delete(id);
          changed = true;
        }
      }
      if (changed) this.onChange?.(this.rooms());
    }, 3000);
  }

  advertise(info) {
    this.ad = info || null;
    if (this.ad) {
      this.room.broadcastEvent({ t: 'room_ad', ...this.ad, ts: Date.now() });
    }
  }

  rooms() {
    const now = Date.now();
    const list = [];
    for (const r of this.found.values()) {
      if (now - r.seenAt <= 12000) list.push(r);
    }
    return list.sort((a, b) => b.seenAt - a.seenAt);
  }

  close() {
    clearInterval(this.timer);
    this.room.close();
  }
}
