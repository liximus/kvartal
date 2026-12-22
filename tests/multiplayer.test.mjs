import test from 'node:test';
import assert from 'node:assert/strict';
import { sha1Bytes } from '../debug_renderer/district/p2p.js';
import { resolveCarClaim, assignPassengerSeat, applyTransitSnapshot } from '../debug_renderer/district/multiplayer.js';
import { Life } from '../debug_renderer/district/life.js';

const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

test('sha1Bytes matches known SHA-1 vector for "abc"', () => {
  assert.equal(toHex(sha1Bytes('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(sha1Bytes('hello').length, 20);
});

test('resolveCarClaim picks earliest timestamp and breaks ties deterministically by peerId', () => {
  const a = { peerId: 'peer_b', ts: 100 };
  const b = { peerId: 'peer_a', ts: 100 };
  const c = { peerId: 'peer_z', ts: 95 };
  assert.deepEqual(resolveCarClaim(null, a), a);
  assert.deepEqual(resolveCarClaim(a, b), b);
  assert.deepEqual(resolveCarClaim(b, a), b);
  assert.deepEqual(resolveCarClaim(b, c), c);
  assert.deepEqual(resolveCarClaim(c, b), c);
});

test('assignPassengerSeat fills seats 1, 2, 3 and returns null when full', () => {
  assert.equal(assignPassengerSeat({}, 'p1'), 1);
  assert.equal(assignPassengerSeat({ 1: 'p1' }, 'p2'), 2);
  assert.equal(assignPassengerSeat({ 1: 'p1', 2: 'p2' }, 'p3'), 3);
  assert.equal(assignPassengerSeat({ 1: 'p1', 2: 'p2', 3: 'p3' }, 'p4'), null);
  // Existing requester keeps their seat eligibility
  assert.equal(assignPassengerSeat({ 1: 'p1', 2: 'p2', 3: 'p3' }, 'p2'), 2);
});

test('applyTransitSnapshot creates and updates remote mover and advanceRemote interpolates it', () => {
  const life = Object.create(Life.prototype);
  life.movers = [];
  life.remoteSlots = new Set();
  let drawn = 0;
  life.drawConsist = () => { drawn++; };
  life.shadow = { count: 0, setMatrixAt() {} };
  life.obj = { position: { set() {} }, rotation: { set() {} }, scale: { set() {} }, updateMatrix() {} };

  applyTransitSnapshot(life, [{
    netId: 'stop1@100',
    slot: 'stop1',
    type: 'bus',
    ref: '10',
    x: 0, y: 0, z: 0,
    angle: 0, pitch: 0, v: 5, open: 0, side: 1,
    until: 0, station: 'Центр', nextName: 'Вокзал',
    cars: [{ x: 0, y: 0, z: 0, angle: 0, pitch: 0 }],
  }], 10, 'host1');

  assert.equal(life.movers.length, 1);
  assert.ok(life.remoteSlots.has('stop1'));
  const m = life.movers[0];
  assert.equal(m.remote, true);
  assert.equal(m.station, 'Центр');

  applyTransitSnapshot(life, [{
    netId: 'stop1@100',
    slot: 'stop1',
    type: 'bus',
    x: 10, y: 0, z: 0,
    angle: 0.5, pitch: 0, v: 8, open: 1, side: 1,
    station: 'Центр', nextName: 'Вокзал',
  }], 11, 'host1');

  assert.equal(life.advance(m, 0.2, { x: 0, y: 0 }, 11.2, true), true);
  assert.ok(m.x > 0 && m.x < 10);
  assert.ok(m.angle > 0 && m.angle < 0.5);
  assert.equal(drawn, 1);

  // Stale non-ridden remote mover expires after 5s
  assert.equal(life.advance(m, 0.1, { x: 0, y: 0 }, 17, false), false);

  // Ridden remote mover stays alive even if packets pause
  m.riding = true;
  assert.equal(life.advance(m, 0.1, { x: 0, y: 0 }, 20, false), true);
});
