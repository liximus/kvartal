// Detailed cinematic dark cartographic flyover across Russia (zero personal addresses).
// Deterministic canvas renderer driven purely by normalized time u (0..1).

// High-detail recognizable Russia mainland silhouette [lon, lat]
const RUSSIA_MAIN = [
  // Finland / Karelia / Kola Peninsula
  [27.8, 60.5], [29.8, 61.3], [31.3, 62.6], [30.1, 64.2], [29.9, 65.8],
  [28.5, 67.2], [29.0, 68.8], [30.8, 69.7], [33.1, 69.3], [36.4, 69.0],
  [40.4, 67.7], [41.1, 66.8], [39.5, 66.2], [36.2, 66.4], [34.2, 66.8],
  [33.4, 65.6], [35.0, 64.5], [37.0, 63.9], [38.2, 64.7], [40.5, 64.6],
  // White Sea -> Kanin -> Pechora -> Yamal
  [41.5, 66.0], [43.5, 66.4], [43.4, 67.8], [44.2, 68.6], [46.4, 67.6],
  [47.8, 66.9], [50.2, 67.9], [53.2, 68.4], [56.8, 68.6], [60.2, 69.6],
  [61.5, 68.9], [65.2, 68.7], [67.8, 69.3], [67.0, 71.2], [68.8, 72.9],
  [71.8, 72.8], [72.6, 70.6], [72.8, 67.5], [74.5, 68.2], [75.0, 71.6],
  // Gydan -> Taymyr -> Laptev -> East Siberian -> Chukotka
  [78.5, 72.4], [81.0, 71.5], [84.5, 73.2], [89.5, 74.8], [96.0, 76.4],
  [104.3, 77.7], [108.5, 76.2], [112.5, 74.4], [114.2, 73.2], [120.5, 73.1],
  [126.5, 73.5], [130.5, 71.5], [136.5, 71.6], [141.5, 72.6], [147.0, 71.9],
  [153.0, 70.8], [160.2, 69.6], [168.0, 69.9], [174.5, 68.4], [179.5, 66.7],
  [178.0, 65.0], [174.5, 64.5], [178.5, 62.6], [175.0, 61.6], [170.5, 60.2],
  // Kamchatka Peninsula -> Sea of Okhotsk -> Primorye
  [165.8, 59.8], [163.5, 58.2], [162.8, 56.2], [160.2, 54.0], [157.0, 51.0],
  [156.2, 53.2], [155.8, 56.4], [158.2, 58.8], [161.2, 60.8], [158.5, 61.5],
  [153.5, 59.2], [148.5, 59.5], [143.2, 59.2], [138.8, 56.8], [136.5, 54.4],
  [139.0, 53.5], [141.2, 52.8], [140.4, 49.5], [138.6, 46.8], [136.2, 44.5],
  [135.0, 43.2], [132.8, 42.8], [131.1, 42.6], [130.6, 43.8],
  // Southern border: Amur -> Transbaikalia -> Altai -> Kazakhstan -> Caspian -> Black Sea -> West
  [133.2, 45.2], [134.8, 48.2], [130.5, 48.0], [127.5, 49.9], [125.0, 52.6],
  [121.6, 53.3], [119.8, 50.2], [117.5, 49.6], [113.0, 49.7], [108.5, 49.2],
  [104.2, 50.4], [99.0, 51.3], [94.8, 50.0], [90.2, 50.2], [87.2, 49.2],
  [84.0, 50.2], [80.8, 51.2], [77.5, 53.5], [73.4, 54.1], [69.0, 55.1],
  [64.5, 54.5], [61.2, 53.0], [58.5, 51.0], [54.2, 50.8], [50.5, 50.4],
  [48.2, 49.0], [47.2, 47.0], [48.5, 46.2], [47.2, 44.5], [47.8, 42.8],
  [48.3, 41.7], [45.5, 42.2], [43.0, 43.0], [40.1, 43.4], [38.2, 44.6],
  [36.7, 45.3], [38.0, 46.4], [39.0, 47.2], [38.4, 48.0], [39.9, 49.5],
  [37.8, 50.2], [35.4, 50.6], [33.5, 52.1], [31.5, 52.6], [31.2, 54.8],
  [28.2, 56.2], [27.5, 57.8], [28.0, 59.5],
];

const KALININGRAD = [
  [19.9, 54.9], [21.3, 55.2], [22.8, 54.8], [22.6, 54.3], [20.4, 54.4], [19.9, 54.9],
];

const SAKHALIN = [
  [142.3, 54.3], [143.2, 52.8], [143.1, 50.2], [143.8, 48.8], [142.8, 47.6],
  [143.3, 46.1], [142.1, 46.0], [141.9, 48.4], [142.1, 51.5], [141.9, 53.5],
];

const NOVAYA_ZEMLYA = [
  [53.5, 71.0], [55.5, 73.2], [60.5, 75.5], [66.5, 76.9], [68.8, 76.4],
  [65.5, 75.2], [59.8, 73.4], [57.2, 71.5], [55.0, 70.5],
];

const CRIMEA = [
  [33.5, 46.1], [35.4, 45.4], [36.5, 45.3], [35.6, 44.8], [34.1, 44.4], [32.6, 45.3],
];

const BAIKAL = [
  [109.6, 55.7], [108.9, 54.6], [108.1, 53.3], [106.5, 52.2], [104.2, 51.6],
  [103.8, 51.8], [105.6, 52.6], [107.3, 53.7], [108.4, 54.8], [109.2, 55.8],
];

const LADOGA = [
  [30.2, 61.3], [31.7, 61.6], [32.8, 60.8], [32.1, 60.1], [31.0, 60.1], [30.1, 60.7],
];

// Subtle Eurasian backdrop so Russia sits naturally in context
const EURASIA_BACKDROP = [
  [10.0, 58.0], [14.0, 63.0], [18.0, 69.0], [27.0, 70.5], [30.8, 69.7],
  [27.8, 60.5], [28.0, 59.5], [27.5, 57.8], [28.2, 56.2], [31.2, 54.8],
  [33.5, 52.1], [39.9, 49.5], [38.0, 46.4], [40.1, 43.4], [48.3, 41.7],
  [54.0, 40.0], [64.0, 41.0], [76.0, 42.0], [88.0, 44.0], [104.0, 43.0],
  [120.0, 41.0], [131.0, 42.5], [130.0, 35.0], [115.0, 32.0], [85.0, 32.0],
  [50.0, 34.0], [26.0, 38.0], [10.0, 44.0],
];

// Major rivers for rich topographic texture
const RIVERS = [
  // Volga
  [[32.6, 57.2], [36.0, 56.8], [39.8, 57.6], [44.0, 56.3], [49.0, 55.7], [48.4, 53.2], [46.0, 51.5], [44.6, 48.7], [48.0, 46.3]],
  // Ob
  [[85.0, 52.5], [82.9, 55.0], [80.0, 58.5], [76.5, 61.0], [69.0, 61.1], [66.6, 66.5]],
  // Yenisei
  [[94.4, 51.7], [92.8, 56.0], [92.1, 58.5], [89.0, 62.5], [87.0, 66.5], [84.0, 70.0]],
  // Lena
  [[107.5, 54.0], [106.0, 57.0], [114.0, 60.2], [122.0, 60.8], [129.7, 62.0], [126.5, 67.0], [127.0, 72.2]],
  // Amur
  [[121.6, 53.3], [127.5, 50.2], [131.5, 47.9], [135.1, 48.5], [138.0, 50.6], [140.7, 53.1]],
];

const CITIES = [
  { id: 'klg', name: 'Калининград',      lon: 20.51, lat: 54.71, tier: 2, dx: 8,  dy: -10 },
  { id: 'spb', name: 'Санкт-Петербург',  lon: 30.31, lat: 59.94, tier: 1, dx: 12, dy: -8, dest: true },
  { id: 'msk', name: 'Москва',           lon: 37.62, lat: 55.75, tier: 1, dx: 12, dy: 4,  origin: true },
  { id: 'nnv', name: 'Нижний Новгород',  lon: 44.00, lat: 56.33, tier: 2, dx: 10, dy: -2 },
  { id: 'soc', name: 'Сочи',             lon: 39.73, lat: 43.59, tier: 2, dx: 10, dy: 4 },
  { id: 'kzn', name: 'Казань',           lon: 49.12, lat: 55.79, tier: 1, dx: 10, dy: 6 },
  { id: 'ekb', name: 'Екатеринбург',     lon: 60.60, lat: 56.84, tier: 1, dx: 10, dy: -4 },
  { id: 'nsk', name: 'Новосибирск',      lon: 82.92, lat: 55.01, tier: 1, dx: 10, dy: -4 },
  { id: 'kja', name: 'Красноярск',       lon: 92.85, lat: 56.01, tier: 2, dx: 10, dy: -6 },
  { id: 'ikt', name: 'Иркутск',          lon: 104.28, lat: 52.29, tier: 2, dx: 10, dy: 6 },
  { id: 'khv', name: 'Хабаровск',        lon: 135.07, lat: 48.48, tier: 2, dx: 10, dy: -6 },
  { id: 'vvo', name: 'Владивосток',      lon: 131.89, lat: 43.12, tier: 1, dx: 10, dy: 6 },
];

// Ambient night-light clusters along populated corridors
const LIGHT_CLUSTERS = [
  [30.3, 59.9, 1.3], [37.6, 55.8, 1.6], [39.2, 51.7, 0.7], [39.7, 47.2, 0.85],
  [44.0, 56.3, 0.9], [49.1, 55.8, 0.95], [50.1, 53.2, 0.8], [56.0, 54.7, 0.75],
  [60.6, 56.8, 1.0], [61.4, 55.2, 0.75], [65.5, 57.1, 0.65], [73.4, 55.0, 0.75],
  [82.9, 55.0, 1.0], [86.1, 55.3, 0.65], [92.9, 56.0, 0.75], [104.3, 52.3, 0.7],
  [135.1, 48.5, 0.65], [131.9, 43.1, 0.85], [44.5, 48.7, 0.7], [38.9, 45.0, 0.75],
];

const NETWORK_ROUTES = [
  ['vvo', 'khv', 0.02],
  ['khv', 'ikt', 0.07],
  ['ikt', 'kja', 0.13],
  ['kja', 'nsk', 0.19],
  ['nsk', 'ekb', 0.25],
  ['ekb', 'kzn', 0.32],
  ['kzn', 'nnv', 0.38],
  ['nnv', 'msk', 0.43],
  ['msk', 'soc', 0.48],
  ['msk', 'klg', 0.52],
];

const easeInOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeOut = t => 1 - Math.pow(1 - t, 3);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function cityById(id) {
  return CITIES.find(c => c.id === id);
}

// Smooth closed or open polygon path using quadratic midpoint smoothing
function traceSmooth(ctx, pts, closed = true) {
  if (pts.length < 2) return;
  ctx.beginPath();
  if (!closed) {
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
      const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0], last[1]);
    return;
  }
  const n = pts.length;
  const startX = (pts[n - 1][0] + pts[0][0]) * 0.5;
  const startY = (pts[n - 1][1] + pts[0][1]) * 0.5;
  ctx.moveTo(startX, startY);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const next = pts[(i + 1) % n];
    const mx = (p[0] + next[0]) * 0.5;
    const my = (p[1] + next[1]) * 0.5;
    ctx.quadraticCurveTo(p[0], p[1], mx, my);
  }
  ctx.closePath();
}

export function drawRussiaMap(canvas, u) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  // Camera choreography:
  // 0.00 -> 0.58: majestic wide view of ALL Russia (Kaliningrad to Vladivostok & Kamchatka) gliding west
  // 0.58 -> 1.00: smooth sweep from Moscow directly onto Saint Petersburg, zooming in ready for 3D zoom-in handoff!
  const p1 = easeInOut(clamp(u / 0.68, 0, 1));
  const p2 = easeInOut(clamp((u - 0.56) / 0.44, 0, 1));

  const camLon = 88 - 44 * p1 - 13.7 * p2;         // 88°E (center of Russia) -> 44°E -> 30.3°E (SPb)
  const camLat = 60.8 - 2.6 * p1 + 1.7 * p2;       // 60.8°N -> 58.2°N -> 59.9°N (SPb)
  const zoom = 0.66 + 0.52 * p1 + 1.65 * Math.pow(p2, 1.35);

  // Albers-like pseudo-conic projection centered on Russia (92°E) for authentic full-country silhouette
  const baseScale = Math.min(w / 145, h / 52) * zoom;
  const project = (lon, lat) => {
    const refLon = 92;
    const dCenter = (lon - refLon) * Math.PI / 180;
    const dCam = (camLon - refLon) * Math.PI / 180;
    const cone = 0.62;
    const r = (92 - lat) * 1.18;
    const rCam = (92 - camLat) * 1.18;

    const px = r * Math.sin(dCenter * cone);
    const py = -r * Math.cos(dCenter * cone);
    const cx = rCam * Math.sin(dCam * cone);
    const cy = -rCam * Math.cos(dCam * cone);

    return [
      w * 0.50 + (px - cx) * baseScale * 1.68,
      h * 0.54 - (py - cy) * baseScale * 1.56,
    ];
  };

  // 1. Deep night-ocean background with subtle atmospheric radial light
  const bg = ctx.createRadialGradient(w * 0.48, h * 0.46, w * 0.04, w * 0.5, h * 0.5, w * 0.78);
  bg.addColorStop(0, '#101826');
  bg.addColorStop(0.52, '#0a1019');
  bg.addColorStop(1, '#05080d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // 2. Subtle cartographic graticule (parallels & meridians)
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.055)';
  ctx.lineWidth = 1;
  for (let lon = 10; lon <= 180; lon += 10) {
    const pts = [];
    for (let lat = 36; lat <= 78; lat += 4) pts.push(project(lon, lat));
    traceSmooth(ctx, pts, false);
    ctx.stroke();
  }
  for (let lat = 40; lat <= 75; lat += 5) {
    const pts = [];
    for (let lon = 10; lon <= 180; lon += 5) pts.push(project(lon, lat));
    traceSmooth(ctx, pts, false);
    ctx.stroke();
  }

  // 3. Muted Eurasian continent backdrop (so Russia sits naturally in geography)
  const eurPts = EURASIA_BACKDROP.map(([lo, la]) => project(lo, la));
  traceSmooth(ctx, eurPts, true);
  ctx.fillStyle = '#0e141e';
  ctx.fill();
  ctx.strokeStyle = 'rgba(120, 148, 185, 0.09)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // 4. Russia landmass with layered depth shadow, rich topographic gradient & crisp golden border
  const drawLand = (coords, withGlow = true) => {
    const pts = coords.map(([lo, la]) => project(lo, la));
    if (withGlow) {
      ctx.save();
      traceSmooth(ctx, pts, true);
      ctx.shadowColor = 'rgba(224, 185, 118, 0.22)';
      ctx.shadowBlur = 18;
      ctx.fillStyle = '#182130';
      ctx.fill();
      ctx.restore();
    }

    traceSmooth(ctx, pts, true);
    const landGrad = ctx.createLinearGradient(0, h * 0.15, w, h * 0.85);
    landGrad.addColorStop(0, '#1e293b');
    landGrad.addColorStop(0.5, '#192231');
    landGrad.addColorStop(1, '#141c28');
    ctx.fillStyle = landGrad;
    ctx.fill();

    // Crisp outer border
    ctx.strokeStyle = 'rgba(232, 198, 138, 0.56)';
    ctx.lineWidth = 1.45;
    ctx.stroke();

    return pts;
  };

  const mainPts = drawLand(RUSSIA_MAIN, true);
  drawLand(KALININGRAD, false);
  drawLand(SAKHALIN, false);
  drawLand(NOVAYA_ZEMLYA, false);
  drawLand(CRIMEA, false);

  // 5. Clipped interior details: elevation contour texture, rivers, lakes, warm city night lights
  ctx.save();
  traceSmooth(ctx, mainPts, true);
  ctx.clip();

  // Soft topographic shading bands
  ctx.strokeStyle = 'rgba(220, 232, 250, 0.032)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 20; i++) {
    const baseLat = 43 + i * 1.85;
    const pts = [];
    for (let lon = 26; lon <= 178; lon += 6) {
      const wave = Math.sin(lon * 0.12 + i * 0.85) * 1.2 + Math.cos(lon * 0.055 - i * 0.7) * 0.85;
      pts.push(project(lon, baseLat + wave));
    }
    traceSmooth(ctx, pts, false);
    ctx.stroke();
  }

  // Major rivers (Volga, Ob, Yenisei, Lena, Amur)
  ctx.strokeStyle = 'rgba(92, 152, 214, 0.28)';
  ctx.lineWidth = 1.35;
  for (const r of RIVERS) {
    traceSmooth(ctx, r.map(([lo, la]) => project(lo, la)), false);
    ctx.stroke();
  }

  // Lakes (Baikal, Ladoga)
  for (const lake of [BAIKAL, LADOGA]) {
    traceSmooth(ctx, lake.map(([lo, la]) => project(lo, la)), true);
    ctx.fillStyle = 'rgba(42, 92, 148, 0.62)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(128, 186, 240, 0.35)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
  }

  // Ambient city night lights glow
  for (const [lo, la, strength] of LIGHT_CLUSTERS) {
    const [gx, gy] = project(lo, la);
    const rad = (14 + strength * 16) * Math.min(2.2, Math.sqrt(zoom));
    const rg = ctx.createRadialGradient(gx, gy, 0, gx, gy, rad);
    rg.addColorStop(0, `rgba(255, 206, 130, ${(0.24 * strength).toFixed(3)})`);
    rg.addColorStop(0.45, `rgba(230, 170, 95, ${(0.09 * strength).toFixed(3)})`);
    rg.addColorStop(1, 'rgba(230, 170, 95, 0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(gx, gy, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 6. Country-wide glowing route network
  const drawArc = (a, b, prog, color, width, withSpark = false) => {
    if (prog <= 0) return;
    const [x0, y0] = project(a.lon, a.lat);
    const [x1, y1] = project(b.lon, b.lat);
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const mx = (x0 + x1) * 0.5;
    const my = (y0 + y1) * 0.5 - dist * 0.16;

    const steps = 36;
    ctx.beginPath();
    let tipX = x0, tipY = y0;
    for (let s = 0; s <= steps; s++) {
      const t = (s / steps) * prog;
      const omt = 1 - t;
      const px = omt * omt * x0 + 2 * omt * t * mx + t * t * x1;
      const py = omt * omt * y0 + 2 * omt * t * my + t * t * y1;
      if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      tipX = px; tipY = py;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.stroke();

    if (withSpark && prog < 0.995) {
      const sg = ctx.createRadialGradient(tipX, tipY, 0, tipX, tipY, 12);
      sg.addColorStop(0, 'rgba(255, 248, 224, 0.98)');
      sg.addColorStop(0.4, 'rgba(236, 198, 128, 0.55)');
      sg.addColorStop(1, 'rgba(236, 198, 128, 0)');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(tipX, tipY, 12, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  for (const [aid, bid, tStart] of NETWORK_ROUTES) {
    const a = cityById(aid), b = cityById(bid);
    if (!a || !b) continue;
    const prog = easeOut(clamp((u - tStart) / 0.24, 0, 1));
    drawArc(a, b, prog, 'rgba(224, 192, 136, 0.42)', 1.35, false);
  }

  // Hero animated flight arc: Moscow -> Saint Petersburg (leads right into the next 3D scene!)
  const msk = cityById('msk');
  const spb = cityById('spb');
  const heroProg = easeInOut(clamp((u - 0.44) / 0.36, 0, 1));
  if (heroProg > 0) {
    drawArc(msk, spb, heroProg, 'rgba(242, 206, 138, 0.35)', 5.5, false);
    drawArc(msk, spb, heroProg, 'rgba(255, 240, 205, 0.95)', 2.1, true);
  }

  // 7. City beacons & clean editorial labels with subtle dark halo for legibility
  ctx.textBaseline = 'middle';
  CITIES.forEach((city, idx) => {
    const [x, y] = project(city.lon, city.lat);
    if (x < -120 || x > w + 120 || y < -60 || y > h + 60) return;

    const appear = clamp((u - idx * 0.032) / 0.16, 0, 1);
    if (appear <= 0) return;

    const isFocus = city.dest && u > 0.62;
    const focusBoost = isFocus ? easeOut(clamp((u - 0.62) / 0.28, 0, 1)) : 0;
    const pulse = 0.5 + 0.5 * Math.sin(u * 16 + idx * 1.4);

    // Expanding destination beacon ring on Saint Petersburg
    if (city.dest && u > 0.55) {
      const ringT = (u * 2.4) % 1;
      const ringR = 7 + ringT * 28;
      ctx.beginPath();
      ctx.arc(x, y, ringR, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(244, 212, 148, ${((1 - ringT) * 0.65 * focusBoost).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Soft outer halo
    const haloR = (city.tier === 1 ? 8 : 5.5) + pulse * 3.5 + focusBoost * 4;
    ctx.beginPath();
    ctx.arc(x, y, haloR, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(232, 198, 138, ${(0.34 * appear * (1 - pulse * 0.45) + focusBoost * 0.3).toFixed(3)})`;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Crisp city dot
    ctx.beginPath();
    ctx.arc(x, y, (city.tier === 1 ? 3.8 : 2.6) + focusBoost * 1.3, 0, Math.PI * 2);
    ctx.fillStyle = isFocus ? '#fff9eb' : `rgba(248, 245, 238, ${appear.toFixed(3)})`;
    ctx.fill();

    // Label (skip tier-2 labels when very zoomed out early if crowded, show cleanly as zoom rises)
    const labelAlpha = appear * (city.tier === 1 ? 0.96 : clamp((zoom - 1.05) * 0.9 + 0.45, 0.45, 0.82));
    ctx.font = city.tier === 1
      ? `600 ${Math.round(13 + focusBoost * 3)}px "Adwaita Sans", system-ui, sans-serif`
      : '500 11px "Adwaita Sans", system-ui, sans-serif';
    const lx = x + (city.dx ?? 10);
    const ly = y + (city.dy ?? -2);
    ctx.strokeStyle = `rgba(6, 10, 16, ${(labelAlpha * 0.85).toFixed(3)})`;
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.strokeText(city.name, lx, ly);
    ctx.fillStyle = isFocus
      ? `rgba(255, 244, 216, ${labelAlpha.toFixed(3)})`
      : `rgba(246, 243, 236, ${labelAlpha.toFixed(3)})`;
    ctx.fillText(city.name, lx, ly);
  });

  // 8. Subtle coordinate telemetry footer in bottom-right corner
  const coordAlpha = clamp(u * 3, 0, 1) * clamp((1 - u) * 3.5, 0, 1) * 0.55;
  if (coordAlpha > 0.02) {
    ctx.font = '500 11px "Adwaita Mono", ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.fillStyle = `rgba(224, 198, 148, ${coordAlpha.toFixed(3)})`;
    ctx.fillText(
      `${camLat.toFixed(2)}° N  ·  ${camLon.toFixed(2)}° E`,
      w - Math.max(36, w * 0.055),
      h - Math.max(58, h * 0.115),
    );
    ctx.textAlign = 'left';
  }

  ctx.restore();
}
