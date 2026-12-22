import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_KEYBINDS,
  CONTROL_GROUPS,
  sanitizeKeybinds,
  isBindableCode,
  rebindAction,
  resetActionBind,
  hasCustomKeybinds,
  resolveKeyCode,
  classifyWheelGesture,
  keyboardLookDelta,
  formatKeyCode,
  movementClusterLabel,
  buildModeHints,
} from '../debug_renderer/district/controls.js';

test('DEFAULT_KEYBINDS has unique canonical codes covering every CONTROL_GROUPS item', () => {
  const values = Object.values(DEFAULT_KEYBINDS);
  assert.equal(new Set(values).size, values.length, 'default keybind codes must be unique');
  const listed = CONTROL_GROUPS.flatMap(g => g.items.map(i => i.action));
  assert.deepEqual(new Set(listed), new Set(Object.keys(DEFAULT_KEYBINDS)));
});

test('rebindAction swaps conflicting bindings cleanly and resetActionBind restores defaults', () => {
  const base = sanitizeKeybinds();
  assert.equal(hasCustomKeybinds(base), false);

  // Swap sprint (ControlLeft) with crouch (ShiftLeft)
  const r1 = rebindAction(base, 'sprint', 'ShiftLeft');
  assert.equal(r1.changed, true);
  assert.equal(r1.swappedAction, 'crouch');
  assert.equal(r1.keybinds.sprint, 'ShiftLeft');
  assert.equal(r1.keybinds.crouch, 'ControlLeft');
  assert.equal(hasCustomKeybinds(r1.keybinds), true);

  // Physical ShiftLeft now resolves to canonical sprint (ControlLeft),
  // and ShiftRight mirrors ShiftLeft -> ControlLeft too
  assert.equal(resolveKeyCode(r1.keybinds, 'ShiftLeft'), 'ControlLeft');
  assert.equal(resolveKeyCode(r1.keybinds, 'ShiftRight'), 'ControlLeft');
  assert.equal(resolveKeyCode(r1.keybinds, 'ControlLeft'), 'ShiftLeft');
  assert.equal(resolveKeyCode(r1.keybinds, 'ControlRight'), 'ShiftLeft');

  // Rebind forward to KeyI: KeyW should no longer trigger forward
  const r2 = rebindAction(base, 'forward', 'KeyI');
  assert.equal(r2.swappedAction, null);
  assert.equal(resolveKeyCode(r2.keybinds, 'KeyI'), 'KeyW');
  assert.equal(resolveKeyCode(r2.keybinds, 'KeyW'), null);
  // ArrowUp still works as fallback unless explicitly bound
  assert.equal(resolveKeyCode(r2.keybinds, 'ArrowUp'), 'KeyW');

  const restored = resetActionBind(r2.keybinds, 'forward');
  assert.equal(restored.keybinds.forward, 'KeyW');
  assert.equal(hasCustomKeybinds(restored.keybinds), false);
});

test('sanitizeKeybinds rejects forbidden or duplicate codes', () => {
  assert.equal(isBindableCode('Escape'), false);
  assert.equal(isBindableCode('MetaLeft'), false);
  assert.equal(isBindableCode('KeyQ'), true);

  const clean = sanitizeKeybinds({
    forward: 'Escape',
    jump: 'KeyF',
    interact: 'KeyF', // duplicate
  });
  assert.equal(clean.forward, 'KeyW');
  assert.equal(clean.jump, 'KeyF');
  assert.notEqual(clean.interact, 'KeyF');
  assert.equal(new Set(Object.values(clean)).size, Object.keys(DEFAULT_KEYBINDS).length);
});

test('formatKeyCode and buildModeHints reflect customized keybinds', () => {
  assert.equal(formatKeyCode('Space'), 'Пробел');
  assert.equal(formatKeyCode('ControlLeft'), 'Ctrl');
  assert.equal(formatKeyCode('KeyW'), 'W');
  assert.equal(formatKeyCode('ArrowUp'), '↑');

  const custom = { ...DEFAULT_KEYBINDS, forward: 'KeyI', left: 'KeyJ', backward: 'KeyK', right: 'KeyL', sprint: 'ShiftLeft', crouch: 'ControlLeft' };
  assert.equal(movementClusterLabel(DEFAULT_KEYBINDS), 'WASD');
  assert.equal(movementClusterLabel(custom), 'IJKL');
  const hints = buildModeHints(custom);
  assert.equal(hints.walk[0][0], 'IJKL');
  assert.equal(hints.walk[1][0], 'Shift');
  assert.equal(hints.walk[2][0], 'Ctrl');

  const tpHints = buildModeHints(DEFAULT_KEYBINDS, { touchpad: true });
  assert.ok(tpHints.walk.some(([k]) => k.includes('←↑↓→')));
  assert.ok(tpHints.drone.some(([k]) => k === '- / ='));
});

test('touchpad mode preserves arrow keys for camera look and classifies wheel gestures', () => {
  assert.equal(resolveKeyCode(DEFAULT_KEYBINDS, 'ArrowUp', { touchpad: false }), 'KeyW');
  assert.equal(resolveKeyCode(DEFAULT_KEYBINDS, 'ArrowUp', { touchpad: true }), 'ArrowUp');
  assert.equal(resolveKeyCode(DEFAULT_KEYBINDS, 'ArrowLeft', { touchpad: true }), 'ArrowLeft');
  // Explicit user rebind of ArrowUp still takes priority even in touchpad mode
  const rebound = rebindAction(DEFAULT_KEYBINDS, 'forward', 'ArrowUp').keybinds;
  assert.equal(resolveKeyCode(rebound, 'ArrowUp', { touchpad: true }), 'KeyW');

  // Classic vertical mouse wheel zooms when touchpad mode is off
  const mouseWheel = classifyWheelGesture({ deltaX: 0, deltaY: 120, deltaMode: 0, ctrlKey: false });
  assert.equal(mouseWheel.kind, 'zoom');
  assert.equal(mouseWheel.pinch, false);
  assert.equal(mouseWheel.delta, 120);

  // Horizontal two-finger swipe auto-rotates camera even when touchpad mode is off
  const autoSwipe = classifyWheelGesture({ deltaX: 24, deltaY: 4, deltaMode: 0, ctrlKey: false });
  assert.equal(autoSwipe.kind, 'look');
  assert.equal(autoSwipe.auto, true);
  assert.ok(autoSwipe.dx > 0);

  // In touchpad mode vertical & horizontal two-finger swipes rotate camera, pinch zooms
  const tpSwipe = classifyWheelGesture({ deltaX: 0, deltaY: 18, deltaMode: 0, ctrlKey: false }, { touchpad: true });
  assert.equal(tpSwipe.kind, 'look');
  assert.equal(tpSwipe.auto, false);
  assert.ok(tpSwipe.dy > 0);

  const tpInverted = classifyWheelGesture({ deltaX: 10, deltaY: 18, deltaMode: 0, ctrlKey: false }, { touchpad: true, invert: true });
  assert.equal(tpInverted.kind, 'look');
  assert.ok(tpInverted.dx < 0 && tpInverted.dy < 0);

  const tpPinch = classifyWheelGesture({ deltaX: 0, deltaY: -12, deltaMode: 0, ctrlKey: true }, { touchpad: true });
  assert.equal(tpPinch.kind, 'zoom');
  assert.equal(tpPinch.pinch, true);
  assert.ok(tpPinch.delta < 0);

  // Keyboard look produces smooth diagonal-normalized deltas
  const rightOnly = keyboardLookDelta(new Set(['ArrowRight']), 0.05);
  assert.ok(rightOnly.dx > 0 && rightOnly.dy === 0);
  const diag = keyboardLookDelta(new Set(['ArrowRight', 'ArrowUp']), 0.05);
  assert.ok(diag.dx > 0 && diag.dx < rightOnly.dx && diag.dy < 0);
  assert.deepEqual(keyboardLookDelta(new Set(), 0.05), { dx: 0, dy: 0 });
});
