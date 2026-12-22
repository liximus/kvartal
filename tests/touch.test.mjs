import test from 'node:test';
import assert from 'node:assert/strict';
import { stickToKeys } from '../debug_renderer/district/touch.js';

test('stickToKeys respects deadzone', () => {
  const k = stickToKeys(4, 3, 50);
  assert.deepEqual(k, { KeyW: false, KeyS: false, KeyA: false, KeyD: false, ControlLeft: false });
});

test('stickToKeys maps cardinal directions without sprint at moderate deflection', () => {
  assert.deepEqual(stickToKeys(0, -30, 50), { KeyW: true, KeyS: false, KeyA: false, KeyD: false, ControlLeft: false });
  assert.deepEqual(stickToKeys(0, 30, 50), { KeyW: false, KeyS: true, KeyA: false, KeyD: false, ControlLeft: false });
  assert.deepEqual(stickToKeys(-30, 0, 50), { KeyW: false, KeyS: false, KeyA: true, KeyD: false, ControlLeft: false });
  assert.deepEqual(stickToKeys(30, 0, 50), { KeyW: false, KeyS: false, KeyA: false, KeyD: true, ControlLeft: false });
});

test('stickToKeys maps diagonals and enables sprint beyond 82% radius', () => {
  const diag = stickToKeys(35, -35, 50); // dist ~= 49.5 (99%)
  assert.equal(diag.KeyW, true);
  assert.equal(diag.KeyD, true);
  assert.equal(diag.KeyS, false);
  assert.equal(diag.KeyA, false);
  assert.equal(diag.ControlLeft, true);
});

test('stickToKeys handles invalid inputs safely', () => {
  const k = stickToKeys(NaN, 10, 0);
  assert.deepEqual(k, { KeyW: false, KeyS: false, KeyA: false, KeyD: false, ControlLeft: false });
});

import {TouchControls,flySpeedToSlider,sliderToFlySpeed} from '../debug_renderer/district/touch.js';

test('flySpeedToSlider and sliderToFlySpeed map [3, 120] smoothly and clamp bounds',()=>{
  assert.equal(flySpeedToSlider(3),0);
  assert.equal(flySpeedToSlider(120),100);
  assert.equal(flySpeedToSlider(0),0);
  assert.equal(flySpeedToSlider(999),100);
  assert.ok(Math.abs(sliderToFlySpeed(0)-3)<1e-6);
  assert.ok(Math.abs(sliderToFlySpeed(100)-120)<1e-6);
  const midSlider=flySpeedToSlider(12);
  assert.ok(midSlider>20&&midSlider<55,`Expected 12 m/s near lower-middle of log slider, got ${midSlider}`);
  assert.ok(Math.abs(sliderToFlySpeed(midSlider)-12)<.6);
});

test('timetable waits for the targeted click before replacing the HUD',()=>{
  const btn=new EventTarget();
  const touch=new TouchControls({player:{sound:{activate(){}}}});
  touch.active=()=>true;
  let opens=0;
  touch._bindReleaseTap(btn,()=>opens++);
  for(const type of ['pointerdown','pointerup'])btn.dispatchEvent(new Event(type));
  assert.equal(opens,0);
  btn.dispatchEvent(new Event('click'));
  assert.equal(opens,1);
  btn.hidden=true;
  btn.dispatchEvent(new Event('click'));
  assert.equal(opens,1);
});
