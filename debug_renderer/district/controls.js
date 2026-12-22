export const DEFAULT_KEYBINDS = Object.freeze({
  forward: 'KeyW',
  backward: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  sprint: 'ControlLeft',
  crouch: 'ShiftLeft',
  jump: 'Space',
  interact: 'KeyE',
  use: 'KeyF',
  camera: 'KeyV',
  cameraReset: 'KeyZ',
  drift: 'KeyC',
  speedLimit: 'KeyX',
  horn: 'KeyG',
  lights: 'KeyL',
  route: 'KeyR',
  map: 'KeyM',
  weather: 'KeyT',
  multiplayer: 'KeyO',
  chat: 'Enter',
  hideHud: 'KeyH',
  photo: 'KeyP',
  modeWalk: 'Digit1',
  modeBody: 'Digit2',
  modeDrone: 'Digit3',
  modeDrive: 'Digit4',
  modeKick: 'Digit5',
});

export const CONTROL_GROUPS = Object.freeze([
  {
    id: 'movement',
    title: 'Передвижение',
    items: [
      { action: 'forward', label: 'Вперёд / газ' },
      { action: 'backward', label: 'Назад / тормоз' },
      { action: 'left', label: 'Влево / руль влево' },
      { action: 'right', label: 'Вправо / руль вправо' },
      { action: 'sprint', label: 'Бег / ускорение полёта' },
      { action: 'crouch', label: 'Присесть / спуск / медленно' },
      { action: 'jump', label: 'Прыжок / полёт (2×) / ручник' },
    ],
  },
  {
    id: 'vehicle',
    title: 'Транспорт и камера',
    items: [
      { action: 'interact', label: 'Сесть / выйти / вход в метро' },
      { action: 'use', label: 'Действие / осмотр (как ПКМ)' },
      { action: 'camera', label: 'Сменить вид камеры' },
      { action: 'cameraReset', label: 'Сбросить угол камеры' },
      { action: 'drift', label: 'Дрифт / редактор персонажа' },
      { action: 'speedLimit', label: 'Ограничитель скорости' },
      { action: 'horn', label: 'Звуковой сигнал' },
      { action: 'lights', label: 'Фонарик / фары' },
      { action: 'route', label: 'Расписание / вернуть авто' },
    ],
  },
  {
    id: 'interface',
    title: 'Интерфейс и режимы',
    items: [
      { action: 'map', label: 'Карта и поиск' },
      { action: 'weather', label: 'Сменить погоду' },
      { action: 'multiplayer', label: 'Мультиплеер' },
      { action: 'chat', label: 'Чат' },
      { action: 'hideHud', label: 'Скрыть интерфейс' },
      { action: 'photo', label: 'Сохранить кадр' },
      { action: 'modeWalk', label: 'Режим: Пешком' },
      { action: 'modeBody', label: 'Режим: Нагрудная камера' },
      { action: 'modeDrone', label: 'Режим: Дрон' },
      { action: 'modeDrive', label: 'Режим: Автомобиль' },
      { action: 'modeKick', label: 'Режим: Самокат' },
    ],
  },
]);

const ACTION_LABELS = Object.fromEntries(
  CONTROL_GROUPS.flatMap(g => g.items.map(item => [item.action, item.label])),
);

const FORBIDDEN_CODES = new Set([
  'Escape',
  'Tab',
  'MetaLeft',
  'MetaRight',
  'ContextMenu',
  'PrintScreen',
  'Pause',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'F1',
  'F11',
  'F12',
  'Unidentified',
  '',
]);

const FALLBACK_ALIASES = Object.freeze({
  ArrowUp: 'KeyW',
  ArrowDown: 'KeyS',
  ArrowLeft: 'KeyA',
  ArrowRight: 'KeyD',
  ControlRight: 'ControlLeft',
  ShiftRight: 'ShiftLeft',
});

const KEY_NAMES = Object.freeze({
  Space: 'Пробел',
  ControlLeft: 'Ctrl',
  ControlRight: 'R-Ctrl',
  ShiftLeft: 'Shift',
  ShiftRight: 'R-Shift',
  AltLeft: 'Alt',
  AltRight: 'R-Alt',
  Enter: 'Enter',
  NumpadEnter: 'Num Enter',
  Backspace: 'Backspace',
  Delete: 'Del',
  Insert: 'Ins',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
});

export function isBindableCode(code) {
  return typeof code === 'string' && code.length > 0 && code.length <= 24 && !FORBIDDEN_CODES.has(code);
}

export function sanitizeKeybinds(saved) {
  const out = { ...DEFAULT_KEYBINDS };
  if (!saved || typeof saved !== 'object') return out;
  const used = new Set();
  for (const action of Object.keys(DEFAULT_KEYBINDS)) {
    const code = saved[action];
    if (isBindableCode(code) && !used.has(code)) {
      out[action] = code;
      used.add(code);
    }
  }
  // Resolve any collision between customized actions and untouched defaults
  const finalUsed = new Set();
  for (const action of Object.keys(DEFAULT_KEYBINDS)) {
    if (saved[action] && out[action] === saved[action]) {
      finalUsed.add(out[action]);
    }
  }
  for (const action of Object.keys(DEFAULT_KEYBINDS)) {
    if (saved[action] && out[action] === saved[action]) continue;
    if (finalUsed.has(out[action])) {
      // Default collided with a custom binding; leave default only if unique, else keep safe fallback
      const fallback = Object.values(DEFAULT_KEYBINDS).find(c => !finalUsed.has(c));
      if (fallback) out[action] = fallback;
    }
    finalUsed.add(out[action]);
  }
  return out;
}

export function actionLabel(action) {
  return ACTION_LABELS[action] || action;
}

export function rebindAction(keybinds, action, newCode) {
  if (!Object.hasOwn(DEFAULT_KEYBINDS, action) || !isBindableCode(newCode)) {
    return { keybinds: { ...keybinds }, swappedAction: null, changed: false };
  }
  const next = { ...keybinds };
  const prevCode = next[action];
  if (prevCode === newCode) {
    return { keybinds: next, swappedAction: null, changed: false };
  }
  let swappedAction = null;
  for (const other of Object.keys(DEFAULT_KEYBINDS)) {
    if (other !== action && next[other] === newCode) {
      next[other] = prevCode;
      swappedAction = other;
      break;
    }
  }
  next[action] = newCode;
  return { keybinds: next, swappedAction, changed: true };
}

export function resetActionBind(keybinds, action) {
  if (!Object.hasOwn(DEFAULT_KEYBINDS, action)) return { keybinds: { ...keybinds }, swappedAction: null, changed: false };
  return rebindAction(keybinds, action, DEFAULT_KEYBINDS[action]);
}

export function hasCustomKeybinds(keybinds) {
  if (!keybinds) return false;
  for (const action of Object.keys(DEFAULT_KEYBINDS)) {
    if (keybinds[action] && keybinds[action] !== DEFAULT_KEYBINDS[action]) return true;
  }
  return false;
}

const ARROW_CODES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export function resolveKeyCode(keybinds, physicalCode, opts = null) {
  if (!physicalCode) return physicalCode;
  const binds = keybinds || DEFAULT_KEYBINDS;
  for (const action of Object.keys(DEFAULT_KEYBINDS)) {
    if (binds[action] === physicalCode) return DEFAULT_KEYBINDS[action];
  }
  // Right-hand modifiers mirror their left-hand binding if not bound separately
  if (physicalCode === 'ControlRight' || physicalCode === 'ShiftRight') {
    const leftCode = physicalCode === 'ControlRight' ? 'ControlLeft' : 'ShiftLeft';
    for (const action of Object.keys(DEFAULT_KEYBINDS)) {
      if (binds[action] === leftCode) return DEFAULT_KEYBINDS[action];
    }
    return leftCode;
  }
  // In touchpad mode arrows rotate the camera smoothly instead of duplicating WASD.
  if (opts?.touchpad && ARROW_CODES.has(physicalCode)) {
    return physicalCode;
  }
  // Preserve arrow fallbacks unless explicitly bound elsewhere
  if (Object.hasOwn(FALLBACK_ALIASES, physicalCode)) {
    return FALLBACK_ALIASES[physicalCode];
  }
  // If physicalCode was a default key that has been reassigned away, do not trigger the old action
  for (const action of Object.keys(DEFAULT_KEYBINDS)) {
    if (DEFAULT_KEYBINDS[action] === physicalCode) return null;
  }
  return physicalCode;
}

export function classifyWheelGesture(e, { touchpad = false, invert = false } = {}) {
  const scale = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 100 : 1;
  const dx = (Number.isFinite(e.deltaX) ? e.deltaX : 0) * scale;
  const dy = (Number.isFinite(e.deltaY) ? e.deltaY : 0) * scale;
  if (e.ctrlKey || e.metaKey) {
    return { kind: 'zoom', delta: dy * 3.2, pinch: true };
  }
  const sign = invert ? -1 : 1;
  const lookGain = 1.65;
  if (touchpad) {
    return { kind: 'look', dx: dx * lookGain * sign, dy: dy * lookGain * sign, auto: false };
  }
  // Horizontal/diagonal two-finger touchpad swipe works even before enabling touchpad mode.
  if (e.deltaMode === 0 && Math.abs(dx) >= 0.5 && Math.abs(dx) >= Math.abs(dy) * 0.35) {
    return { kind: 'look', dx: dx * lookGain * sign, dy: dy * lookGain * sign, auto: true };
  }
  const raw = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
  return { kind: 'zoom', delta: raw, pinch: false };
}

export function keyboardLookDelta(lookKeys, dt, { speed = 560 } = {}) {
  if (!lookKeys || !Number.isFinite(dt) || dt <= 0) return { dx: 0, dy: 0 };
  const has = typeof lookKeys.has === 'function' ? k => lookKeys.has(k) : k => !!lookKeys[k];
  const sx = Number(has('ArrowRight')) - Number(has('ArrowLeft'));
  const sy = Number(has('ArrowDown')) - Number(has('ArrowUp'));
  if (!sx && !sy) return { dx: 0, dy: 0 };
  const clampedDt = Math.min(dt, 0.08);
  const norm = sx && sy ? Math.SQRT1_2 : 1;
  return { dx: sx * norm * speed * clampedDt, dy: sy * norm * speed * 0.78 * clampedDt };
}

export function formatKeyCode(code) {
  if (!code) return '—';
  if (Object.hasOwn(KEY_NAMES, code)) return KEY_NAMES[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return 'Num ' + code.slice(6);
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return code;
}

export function keyLabel(keybinds, action) {
  const code = keybinds?.[action] || DEFAULT_KEYBINDS[action];
  return formatKeyCode(code);
}

export function movementClusterLabel(keybinds) {
  const f = keyLabel(keybinds, 'forward');
  const l = keyLabel(keybinds, 'left');
  const b = keyLabel(keybinds, 'backward');
  const r = keyLabel(keybinds, 'right');
  if (f === 'W' && l === 'A' && b === 'S' && r === 'D') return 'WASD';
  if (f.length === 1 && l.length === 1 && b.length === 1 && r.length === 1) return f + l + b + r;
  return `${f}/${l}/${b}/${r}`;
}

export function buildModeHints(keybinds, { touchpad = false } = {}) {
  const move = movementClusterLabel(keybinds);
  const k = action => keyLabel(keybinds, action);
  const walkHints = [
    [move, 'Идти'],
    [k('sprint'), 'Бег'],
    [k('crouch'), 'Присесть'],
    [k('camera'), 'Камера'],
    [k('drift'), 'Персонаж'],
    [touchpad ? k('use') : `${k('use')} / ПКМ`, 'Действие'],
  ];
  if (touchpad) walkHints.splice(3, 0, ['←↑↓→ / 2 пальца', 'Обзор']);
  return {
    walk: walkHints,
    body: [
      [move, 'Идти'],
      [k('sprint'), 'Бег'],
      [k('crouch'), 'Присесть'],
      ...(touchpad ? [['←↑↓→ / 2 пальца', 'Обзор']] : []),
      [k('modeWalk'), 'Пешком'],
      ['Esc', 'Меню'],
    ],
    kick: [
      [move, 'Ехать'],
      [k('jump'), 'Тормоз'],
      [k('camera'), 'Камера'],
      [k('interact'), 'Сойти'],
    ],
    drive: [
      [move, 'Ехать'],
      [k('jump'), 'Ручник'],
      [k('camera'), 'Камера'],
      [k('interact'), 'Выйти'],
    ],
    drone: [
      [move, 'Полёт'],
      [`${k('jump')} / ${k('crouch')}`, 'Высота'],
      [touchpad ? '- / =' : 'Колёсико', 'Скорость'],
      [k('sprint'), 'Быстрее'],
      [k('modeWalk'), 'На землю'],
    ],
  };
}
