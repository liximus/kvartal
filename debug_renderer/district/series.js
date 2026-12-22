// Procedural architectural profiles for common Russian / post-Soviet building series
// and building types. Works across all cities from passport metadata alone, and blends
// seamlessly with panorama-observed appearance data when available.

function normSeries(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[\s.\u2010-\u2015_/-]+/g, '')
    .replace(/П/g, 'P')
    .replace(/К/g, 'K')
    .replace(/М/g, 'M')
    .replace(/Т/g, 'T')
    .replace(/А/g, 'A')
    .replace(/В/g, 'B')
    .replace(/С/g, 'C')
    .replace(/Е/g, 'E')
    .replace(/Н/g, 'H')
    .replace(/О/g, 'O')
    .replace(/Р/g, 'R')
    .replace(/Х/g, 'X')
    .replace(/I/g, '1');
}

export function seriesProfile(p) {
  const ser = normSeries(p.series);
  const arch = p.archetype || '';
  const cls = p.arch_class || '';
  const bt = (p.building_type || '').toLowerCase();
  const levels = p.levels || 0;
  const year = p.year || 0;

  // 1. P-44 / P-44T / P-44K / P-44M (iconic 12-17 story panel with bay windows & pitched attic crown)
  if (/P44/.test(ser) || arch === 'soviet_panel_p44') {
    const isT = /P44[TK]/.test(ser) || (year >= 1997 && levels >= 14);
    return {
      id: isT ? 'p44t' : 'p44',
      erker: isT ? 'trapezoid' : 'triangle',
      balconyMode: 'paired_loggia',
      stairStyle: 'ribbon',
      portalStyle: 'soviet_box',
      techFloor: true,
      pitchedCrown: isT,
      baySpacing: 3.3,
      podiumFloors: 0,
      pilasters: false,
      panelJoints: true,
      parapetColor: isT ? 0xa95c46 : 0xcbc7bc,
    };
  }

  // 2. II-68 (12-16 story tower/slab with continuous horizontal ribbon of loggias)
  if (/^(1168|P68|И68)/.test(ser) || arch === 'soviet_panel_ii68') {
    return {
      id: 'ii68',
      erker: null,
      balconyMode: 'ribbon_loggia',
      stairStyle: 'ribbon',
      portalStyle: 'soviet_box',
      techFloor: true,
      pitchedCrown: false,
      baySpacing: 3.1,
      podiumFloors: 0,
      pilasters: false,
      panelJoints: true,
      parapetColor: null,
    };
  }

  // 3. I-209A / II-18 / Block towers (12-14 story block towers with corner loggias)
  if (/^(И209|1118|P18|И18)/.test(ser) || arch === 'block_tower') {
    return {
      id: 'block_tower',
      erker: null,
      balconyMode: 'corner_loggia',
      stairStyle: 'ribbon',
      portalStyle: 'soviet_box',
      techFloor: levels >= 12,
      pitchedCrown: false,
      baySpacing: 3.05,
      podiumFloors: 0,
      pilasters: false,
      panelJoints: true,
      parapetColor: null,
    };
  }

  // 4. Vulykh Tower / SM-6 / II-29 / Soviet brick towers (deep brick loggias with white concrete parapets)
  if (/ВУЛЫХ|CM6|1167|1129/.test(ser) || arch === 'brick_tower') {
    return {
      id: 'brick_tower',
      erker: null,
      balconyMode: 'vulykh_loggia',
      stairStyle: 'shifted',
      portalStyle: 'soviet_box',
      techFloor: levels >= 12,
      pitchedCrown: false,
      baySpacing: 3.35,
      podiumFloors: 0,
      pilasters: false,
      panelJoints: false,
      parapetColor: 0xe2dfd4,
    };
  }

  // 5. P-3 / P-46 / KOPE / P-30 / P-55 (12-22 story late Soviet & 1990s panels)
  if (/^(P3|P46|KOPE|P30|P55|ИP46)/.test(ser)) {
    const hasErker = /^(P46M|P3M|P30|P55)/.test(ser);
    return {
      id: 'late_panel',
      erker: hasErker ? 'box' : null,
      balconyMode: 'paired_loggia',
      stairStyle: 'ribbon',
      portalStyle: 'soviet_box',
      techFloor: levels >= 9,
      pitchedCrown: false,
      baySpacing: 3.25,
      podiumFloors: 0,
      pilasters: false,
      panelJoints: true,
      parapetColor: null,
    };
  }

  // 6. II-49 / 1-515-9 / 1605 / 9-12 story Soviet panel slabs
  if (/^(1149|1605|1515)/.test(ser) && levels >= 7 || arch === 'soviet_panel_9_12' || arch === 'panel_slab') {
    return {
      id: 'panel_slab_9',
      erker: null,
      balconyMode: 'alternating_pairs',
      stairStyle: 'ribbon',
      portalStyle: 'soviet_box',
      techFloor: levels >= 9,
      pitchedCrown: false,
      baySpacing: 3.05,
      podiumFloors: 0,
      pilasters: false,
      panelJoints: true,
      parapetColor: null,
    };
  }

  // 7. Modern monolith & modern panel (post-2003 residential)
  if (cls === 'modern_residential' || arch === 'modern_monolith' || arch === 'modern_panel') {
    return {
      id: 'modern_res',
      erker: null,
      balconyMode: 'panoramic_loggia',
      stairStyle: 'modern_strip',
      portalStyle: 'modern_lobby',
      techFloor: false,
      pitchedCrown: false,
      baySpacing: 3.35,
      podiumFloors: levels >= 14 ? 2 : levels >= 6 ? 1 : 0,
      pilasters: false,
      panelJoints: false,
      acBasket: true,
      parapetColor: null,
    };
  }

  // 8. Stalinka (1926-1958 brick/stucco monumental housing)
  if (arch === 'stalinka_brick' || /^(1410|1114|1101|1105|1108)/.test(ser)) {
    return {
      id: 'stalinka',
      erker: null,
      balconyMode: 'stalinka_balcony',
      stairStyle: 'shifted',
      portalStyle: 'classic',
      techFloor: false,
      pitchedCrown: false,
      baySpacing: 3.35,
      podiumFloors: 1,
      rusticatedBase: true,
      pilasters: true,
      panelJoints: false,
      parapetColor: null,
    };
  }

  // 9. Pre-revolutionary / historic brick (< 1926)
  if (cls === 'brick_historic' || arch === 'pre_rev_brick') {
    return {
      id: 'historic',
      erker: null,
      balconyMode: 'juliet',
      stairStyle: 'none',
      portalStyle: 'classic',
      techFloor: false,
      pitchedCrown: false,
      baySpacing: 3.25,
      podiumFloors: 1,
      rusticatedBase: true,
      pilasters: true,
      panelJoints: false,
      parapetColor: null,
    };
  }

  // 10. 5-story panel/block Khrushchevka (1-510, 1-515-5, K-7, 1-464)
  if (arch === 'panel_5' || arch === 'block_5' || (/^(K7|1510|1515|1464|1MГ)/.test(ser) && levels <= 6)) {
    return {
      id: 'khrush_panel',
      erker: null,
      balconyMode: 'khrush_balcony',
      stairStyle: 'shifted',
      portalStyle: 'soviet_box',
      techFloor: false,
      pitchedCrown: false,
      baySpacing: 2.95,
      podiumFloors: 0,
      pilasters: false,
      panelJoints: true,
      parapetColor: null,
    };
  }

  // 11. 5-story brick Khrushchevka (1-511, 1-447)
  if (arch === 'khrushchevka_5' || /^(1511|1447|1466|1128|1143)/.test(ser)) {
    return {
      id: 'khrush_brick',
      erker: null,
      balconyMode: 'khrush_balcony',
      stairStyle: 'shifted',
      portalStyle: 'visor',
      techFloor: false,
      pitchedCrown: false,
      baySpacing: 3.0,
      podiumFloors: 0,
      pilasters: false,
      panelJoints: false,
      parapetColor: null,
    };
  }

  // 12. Schools, kindergartens, hospitals, universities, civic buildings
  if (arch === 'school' || arch === 'public_civic' || cls === 'civic' ||
      ['school', 'kindergarten', 'college', 'university', 'hospital'].includes(bt)) {
    return {
      id: 'civic_school',
      erker: null,
      balconyMode: 'none',
      stairStyle: 'ribbon',
      portalStyle: 'civic_portico',
      techFloor: false,
      pitchedCrown: false,
      baySpacing: bt === 'kindergarten' ? 3.2 : 3.55,
      podiumFloors: 0,
      pilasters: true,
      ribbonWindows: true,
      panelJoints: false,
      parapetColor: null,
    };
  }

  // 13. Industrial / factories / warehouses
  if (cls === 'industrial_service' || arch === 'industrial') {
    return {
      id: 'industrial',
      erker: null,
      balconyMode: 'none',
      stairStyle: 'none',
      portalStyle: 'industrial_gate',
      techFloor: false,
      pitchedCrown: false,
      baySpacing: 5.4,
      podiumFloors: 0,
      pilasters: true,
      clerestory: true,
      panelJoints: false,
      parapetColor: null,
    };
  }

  return {
    id: 'generic',
    erker: null,
    balconyMode: 'default',
    stairStyle: 'none',
    portalStyle: 'visor',
    techFloor: false,
    pitchedCrown: false,
    baySpacing: null,
    podiumFloors: 0,
    pilasters: false,
    panelJoints: false,
    parapetColor: null,
  };
}

// Deterministic balcony column selector per architectural series
export function hasBalconyInBay(profile, i, n, stylePhase, loggia, isEndFace) {
  switch (profile.balconyMode) {
    case 'none':
    case 'juliet':
      return false;
    case 'ribbon_loggia':
      // II-68: nearly continuous loggias along main faces, inset by 1 bay at edges if wide
      return n >= 5 ? (i >= 1 && i <= n - 2) : (i % 2 === 0);
    case 'corner_loggia':
      // I-209A / II-18: corner and flanking loggias
      return i === 0 || i === n - 1 || (n >= 6 && (i === 1 || i === n - 2 || i === Math.floor(n / 2)));
    case 'vulykh_loggia':
      // Vulykh / brick towers: wide paired loggias in the central bays
      return n >= 4 ? (i >= 1 && i <= n - 2 && i % 3 !== 0) : (i === 1);
    case 'paired_loggia':
      // P-44 / P-3 / KOPE: distinct paired loggias separated by windows / bay windows
      return (i % 5 === 1 || i % 5 === 2);
    case 'alternating_pairs':
      // II-49 / 9-story slab: alternating pairs of balconies
      return ((i + stylePhase) % 4 === 0 || (i + stylePhase) % 4 === 1);
    case 'panoramic_loggia':
      // Modern monolith: clean vertical stacks of glazed loggias
      return (i + stylePhase) % 3 === 1 || (n >= 7 && (i === 0 || i === n - 1));
    case 'stalinka_balcony':
      // Stalinka: symmetrical spaced balconies on central/flanking bays
      return !isEndFace && n >= 5 && (i === Math.floor(n / 2) || (n >= 8 && (i === 2 || i === n - 3)));
    case 'khrush_balcony':
      // 5-story Khrushchevka: open balconies on every 2nd bay (skipping corners)
      return !isEndFace && i >= 1 && i <= n - 2 && (i + stylePhase) % 2 === 0;
    default:
      return (i + stylePhase) % 4 === (loggia ? 0 : 1) || (loggia && (i + stylePhase) % 4 === 1);
  }
}

// Bay window (erker) column selector for P-44, P-44T, P-46M, P-3M
export function hasErkerInBay(profile, i, n, len) {
  if (!profile.erker || len < 14 || n < 5) return false;
  if (profile.id === 'p44t' || profile.id === 'p44') {
    // Classic P-44 bay windows sit in bays alternating with the paired loggias (i % 5 === 3)
    return i >= 1 && i <= n - 2 && (i % 5 === 3);
  }
  if (profile.erker === 'box') {
    return i >= 1 && i <= n - 2 && (i % 5 === 0);
  }
  return false;
}
