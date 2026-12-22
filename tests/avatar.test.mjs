import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CHARACTER,
  CHARACTER_PRESETS,
  GENDERS,
  HAIR_STYLES,
  HAT_STYLES,
  GLASSES_STYLES,
  TOP_STYLES,
  BACKPACK_STYLES,
  sanitizeCharacter,
  randomCharacter,
  hexToInt,
  buildAvatar,
  updateAvatarPose,
} from '../debug_renderer/district/avatar.js';

test('sanitizeCharacter keeps valid values and falls back on invalid fields', () => {
  const clean = sanitizeCharacter({
    gender: 'female',
    skin: '#ABC123',
    hairStyle: 'ponytail',
    hairColor: 'not-a-color',
    hat: 'wizard',
    hatColor: 0x112233,
    glasses: 'shades',
    beard: true,
    topStyle: 'dress',
    topColor: '#ff0000',
    pantsColor: '#12345',
    shoesColor: '#ffffff',
    backpack: 'courier',
    backpackColor: '#00ff00',
    height: 1.5,
    build: 0.2,
  });

  assert.equal(clean.gender, 'female');
  assert.equal(clean.skin, '#abc123');
  assert.equal(clean.hairStyle, 'ponytail');
  assert.equal(clean.hairColor, DEFAULT_CHARACTER.hairColor);
  assert.equal(clean.hat, DEFAULT_CHARACTER.hat);
  assert.equal(clean.hatColor, '#112233');
  assert.equal(clean.glasses, 'shades');
  assert.equal(clean.beard, true);
  assert.equal(clean.topStyle, 'dress');
  assert.equal(clean.topColor, '#ff0000');
  assert.equal(clean.pantsColor, DEFAULT_CHARACTER.pantsColor);
  assert.equal(clean.shoesColor, '#ffffff');
  assert.equal(clean.backpack, 'courier');
  assert.equal(clean.backpackColor, '#00ff00');
  assert.equal(clean.height, 1.14);
  assert.equal(clean.build, 0.88);
  assert.equal(sanitizeCharacter({ gender: 'unknown' }).gender, 'male');
});

test('randomCharacter and CHARACTER_PRESETS always produce valid appearances', () => {
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let seenMale = false;
  let seenFemale = false;
  for (let i = 0; i < 30; i++) {
    const c = randomCharacter(rng);
    if (c.gender === 'male') seenMale = true;
    if (c.gender === 'female') seenFemale = true;
    assert.ok(GENDERS.includes(c.gender));
    assert.ok(HAIR_STYLES.includes(c.hairStyle));
    assert.ok(HAT_STYLES.includes(c.hat));
    assert.ok(GLASSES_STYLES.includes(c.glasses));
    assert.ok(TOP_STYLES.includes(c.topStyle));
    assert.ok(BACKPACK_STYLES.includes(c.backpack));
    assert.ok(c.height >= 0.88 && c.height <= 1.14);
    assert.ok(c.build >= 0.88 && c.build <= 1.14);
    assert.deepEqual(sanitizeCharacter(c), c);
  }
  assert.ok(seenMale && seenFemale);
  assert.ok(CHARACTER_PRESETS.some(p => p.data.gender === 'female'));
  assert.ok(CHARACTER_PRESETS.some(p => p.data.gender === 'male'));
  for (const preset of CHARACTER_PRESETS) {
    assert.deepEqual(sanitizeCharacter(preset.data), preset.data);
  }
});

test('hexToInt parses hex strings and numbers safely', () => {
  assert.equal(hexToInt('#ff00aa'), 0xff00aa);
  assert.equal(hexToInt(0x123456), 0x123456);
  assert.equal(hexToInt('invalid', 0x00ff00), 0x00ff00);
});

test('buildAvatar creates articulated hierarchy, applies scales, and disposes cleanly', () => {
  const av = buildAvatar({
    ...DEFAULT_CHARACTER,
    topStyle: 'hoodie',
    hat: 'cap',
    glasses: 'classic',
    beard: true,
    backpack: 'courier',
    height: 1.08,
    build: 0.94,
  });

  assert.ok(av.root);
  assert.ok(av.body);
  assert.ok(av.headPivot);
  assert.ok(av.armLPivot);
  assert.ok(av.armRPivot);
  assert.ok(av.legLPivot);
  assert.ok(av.legRPivot);
  assert.ok(av.scooter);
  assert.ok(av.drone);
  assert.equal(av.scooter.visible, false);
  assert.equal(av.drone.visible, false);
  assert.equal(av.body.scale.y, 1.08);
  assert.equal(av.body.scale.x, 0.94);
  assert.equal(av.body.scale.z, 0.94);

  // Should dispose without throwing
  assert.doesNotThrow(() => av.dispose());
});

test('buildAvatar supports female silhouette with buns, ponytail, dress, and skirt', () => {
  for (const [hairStyle, topStyle] of [['buns', 'skirt'], ['ponytail', 'dress']]) {
    const av = buildAvatar({
      ...DEFAULT_CHARACTER,
      gender: 'female',
      hairStyle,
      topStyle,
      beard: false,
    });
    assert.equal(av.appearance.gender, 'female');
    assert.equal(av.appearance.hairStyle, hairStyle);
    assert.equal(av.appearance.topStyle, topStyle);
    assert.doesNotThrow(() => av.dispose());
  }
});

test('updateAvatarPose animates walking, crouching, kick, and drone modes', () => {
  const av = buildAvatar(DEFAULT_CHARACTER);

  // Walking animates limbs
  updateAvatarPose(av, { mode: 'walk', speed: 3.6, crouch: false, isLocal: true }, 0.25);
  assert.equal(av.body.visible, true);
  assert.equal(av.drone.visible, false);
  assert.equal(av.scooter.visible, false);
  assert.ok(av.walkPhase > 0);
  assert.ok(Math.abs(av.legLPivot.rotation.x) > 0.01);
  assert.ok(Math.abs(av.legLPivot.rotation.x + av.legRPivot.rotation.x) < 1e-6);

  // Crouch lowers body
  updateAvatarPose(av, { mode: 'walk', speed: 0, crouch: true, isLocal: true }, 1.0);
  assert.ok(av.body.position.y < -0.15);

  // Remote scooter mode shows scooter prop
  updateAvatarPose(av, { mode: 'kick', speed: 5, isLocal: false }, 0.1);
  assert.equal(av.body.visible, true);
  assert.equal(av.scooter.visible, true);
  assert.equal(av.drone.visible, false);

  // Remote drone mode hides body and shows drone prop
  updateAvatarPose(av, { mode: 'drone', speed: 10, isLocal: false }, 0.1);
  assert.equal(av.body.visible, false);
  assert.equal(av.scooter.visible, false);
  assert.equal(av.drone.visible, true);

  // Local drone mode hides both body and drone prop
  updateAvatarPose(av, { mode: 'drone', speed: 10, isLocal: true }, 0.1);
  assert.equal(av.body.visible, false);
  assert.equal(av.drone.visible, false);

  av.dispose();
});

test('updateAvatarPose stays grounded without vertical bouncing during walking/running', () => {
  const av = buildAvatar(DEFAULT_CHARACTER);
  for (let i = 0; i < 120; i++) {
    updateAvatarPose(av, { mode: 'walk', speed: 7.2, crouch: false, isLocal: true }, 1 / 60);
    assert.ok(Math.abs(av.body.position.y) < 1e-6, `Expected grounded body.y=0, got ${av.body.position.y}`);
  }
  av.dispose();
});
