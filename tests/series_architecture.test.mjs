import test from 'node:test';
import assert from 'node:assert/strict';
import {seriesProfile, hasBalconyInBay, hasErkerInBay} from '../debug_renderer/district/series.js';
import {buildHouse} from '../debug_renderer/district/buildings.js';
import {Batch} from '../debug_renderer/district/geometry.js';

test('seriesProfile distinguishes major Russian architectural series even with identical color', () => {
  const p44t = seriesProfile({series: 'П44Т-1/17 тип 1', archetype: 'soviet_panel_p44', arch_class: 'panel_soviet', levels: 17});
  const ii68 = seriesProfile({series: 'II-68-01/16Ю', archetype: 'soviet_panel_ii68', arch_class: 'panel_soviet', levels: 16});
  const i209 = seriesProfile({series: 'И-209А', archetype: 'block_tower', arch_class: 'block_soviet', levels: 14});
  const vulykh = seriesProfile({series: 'Башня Вулыха', archetype: 'brick_tower', arch_class: 'brick_soviet', levels: 14});
  const khrush = seriesProfile({series: '1-511-3/М', archetype: 'khrushchevka_5', arch_class: 'brick_soviet', levels: 5});
  const stalinka = seriesProfile({series: 'II-01', archetype: 'stalinka_brick', arch_class: 'brick_soviet', levels: 5});
  const modern = seriesProfile({series: null, archetype: 'modern_monolith', arch_class: 'modern_residential', levels: 22});
  const school = seriesProfile({series: 'И-1194', archetype: 'school', arch_class: 'civic', building_type: 'school', levels: 3});
  const ind = seriesProfile({series: null, archetype: 'industrial', arch_class: 'industrial_service', building_type: 'industrial', levels: 2});

  assert.equal(p44t.id, 'p44t');
  assert.equal(p44t.erker, 'trapezoid');
  assert.equal(p44t.pitchedCrown, true);
  assert.equal(p44t.techFloor, true);

  assert.equal(ii68.id, 'ii68');
  assert.equal(ii68.balconyMode, 'ribbon_loggia');

  assert.equal(i209.id, 'block_tower');
  assert.equal(i209.balconyMode, 'corner_loggia');

  assert.equal(vulykh.id, 'brick_tower');
  assert.equal(vulykh.balconyMode, 'vulykh_loggia');
  assert.equal(vulykh.parapetColor, 0xe2dfd4);

  assert.equal(khrush.id, 'khrush_brick');
  assert.equal(khrush.stairStyle, 'shifted');

  assert.equal(stalinka.id, 'stalinka');
  assert.equal(stalinka.rusticatedBase, true);
  assert.equal(stalinka.portalStyle, 'classic');

  assert.equal(modern.id, 'modern_res');
  assert.equal(modern.balconyMode, 'panoramic_loggia');
  assert.equal(modern.acBasket, true);

  assert.equal(school.id, 'civic_school');
  assert.equal(school.portalStyle, 'civic_portico');
  assert.equal(school.balconyMode, 'none');

  assert.equal(ind.id, 'industrial');
  assert.equal(ind.clerestory, true);
});

test('P-44T bay windows and distinct balcony rhythms generate different geometry for same footprint and color', () => {
  const makeBuilding = (passport, appearance = {}) => ({
    id: 'test:' + passport.archetype,
    centroid_m: [15, 6],
    ground_elevation_m: 0,
    foundation_skirt_m: 1.5,
    footprint_m: [[0, 0], [32, 0], [32, 12], [0, 12]],
    holes_m: [],
    sections: [{
      base_m: 0,
      height_m: passport.levels * 2.85,
      levels: passport.levels,
      footprint_m: [[0, 0], [32, 0], [32, 12], [0, 12]],
      holes_m: [],
    }],
    entrances: [{x_m: 16, y_m: 0, normal_m: [0, -1], yaw_rad: -Math.PI / 2, number: '1'}],
    passport: {roof_shape: 'flat', balconies: 'loggia', ...passport},
    appearance: {pri_hex: '#d0ccc4', base_hex: '#6d6b66', acc_hex: '#9a9890', roof_hex: '#84837f', ...appearance},
  });

  const ground = () => 0;
  const gP44 = new Batch(4096);
  const gII68 = new Batch(4096);
  const gModern = new Batch(4096);

  buildHouse(gP44, makeBuilding({series: 'П44Т-1/17', archetype: 'soviet_panel_p44', arch_class: 'panel_soviet', levels: 17}), ground, true, null);
  buildHouse(gII68, makeBuilding({series: 'II-68-01/16Ю', archetype: 'soviet_panel_ii68', arch_class: 'panel_soviet', levels: 17}), ground, true, null);
  buildHouse(gModern, makeBuilding({series: null, archetype: 'modern_monolith', arch_class: 'modern_residential', levels: 17}), ground, true, null);

  assert.ok(gP44.i > 0 && gII68.i > 0 && gModern.i > 0);
  // Different architectural series produce genuinely distinct vertex/index geometry
  assert.notEqual(gP44.i, gII68.i);
  assert.notEqual(gP44.i, gModern.i);

  assert.equal(hasErkerInBay(seriesProfile({series: 'П44Т'}), 3, 10, 32), true);
  assert.equal(hasErkerInBay(seriesProfile({series: 'II-68'}), 3, 10, 32), false);
  assert.equal(hasBalconyInBay(seriesProfile({series: 'II-68'}), 4, 10, 0, true, false), true);
});
