#!/usr/bin/env node
/**
 * Kvartal Trailer Video Renderer (Headless Chrome + FFmpeg)
 *
 * Usage:
 *   node trailer/render.mjs                           # Full 1920x1080@30fps MP4 (GPU auto)
 *   node trailer/render.mjs --fast                    # Fast lower-bitrate 720p@24fps MP4
 *   node trailer/render.mjs --res 1920x1080 --fps 60  # Full HD 60fps MP4
 *   node trailer/render.mjs --bitrate 2500k --crf 25  # Custom bitrate / CRF
 *   node trailer/render.mjs --cpu                     # Force software SwiftShader (no GPU)
 *   node trailer/render.mjs --scenes moika,roofs,atlas,passenger,final
 *   node trailer/render.mjs --audio my_track.mp3      # Custom soundtrack
 *   node trailer/render.mjs --no-audio                # Silent MP4
 *   node trailer/render.mjs --frames output/frames    # All source frames for recovery
 *   node trailer/render.mjs --proofs output/proofs    # Three JPEG previews per second
 *   node trailer/render.mjs --snapshots               # Quick keyframe PNGs of every scene
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function hasGpuDevice() {
  return fs.existsSync('/dev/dri') || fs.existsSync('/dev/nvidia0');
}

function parseArgs(argv) {
  const opts = {
    res: '1920x1080',
    fps: 30,
    quality: 2,
    crf: 17,
    preset: 'fast',
    bitrate: '',
    jpegQuality: 96,
    fast: false,
    out: path.join(ROOT, 'output', 'kvartal_trailer.mp4'),
    scenes: '',
    audio: '',
    noAudio: false,
    snapshots: false,
    proofs: null,
    frames: null,
    canvas: false,
    port: 0,
    url: '',
    gpu: hasGpuDevice(),
  };
  const explicit = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--res') { opts.res = argv[++i]; explicit.add('res'); }
    else if (a === '--fps') { opts.fps = Number(argv[++i]) || 30; explicit.add('fps'); }
    else if (a === '--quality') { opts.quality = Number(argv[++i]); explicit.add('quality'); }
    else if (a === '--crf') { opts.crf = Number(argv[++i]); explicit.add('crf'); }
    else if (a === '--preset') { opts.preset = argv[++i]; explicit.add('preset'); }
    else if (a === '--bitrate') { opts.bitrate = argv[++i]; explicit.add('bitrate'); }
    else if (a === '--jpeg-quality') { opts.jpegQuality = Number(argv[++i]) || 85; explicit.add('jpegQuality'); }
    else if (a === '--fast') opts.fast = true;
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a === '--scenes') opts.scenes = argv[++i];
    else if (a === '--audio') opts.audio = path.resolve(argv[++i]);
    else if (a === '--no-audio') opts.noAudio = true;
    else if (a === '--canvas') opts.canvas = true;
    else if (a === '--frames') opts.frames = path.resolve(argv[++i]);
    else if (a === '--proofs') opts.proofs = path.resolve(argv[++i]);
    else if (a === '--snapshots') opts.snapshots = true;
    else if (a === '--port') opts.port = Number(argv[++i]) || 35299;
    else if (a === '--url') opts.url = argv[++i];
    else if (a === '--gpu') opts.gpu = true;
    else if (a === '--cpu' || a === '--no-gpu') opts.gpu = false;
  }
  if (opts.fast) {
    if (!explicit.has('res')) opts.res = '1280x720';
    if (!explicit.has('fps')) opts.fps = 24;
    if (!explicit.has('quality')) opts.quality = 1;
    if (!explicit.has('crf')) opts.crf = 25;
    if (!explicit.has('preset')) opts.preset = 'veryfast';
    if (!explicit.has('jpegQuality')) opts.jpegQuality = 80;
  }
  return opts;
}

function loadPlaywright() {
  const candidates = [
    'playwright',
    path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'),
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {}
  }
  throw new Error('Playwright not found. Install with: npm i -D playwright');
}

function findChrome() {
  const candidates = [
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function waitForServer(baseUrl, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/chunks`);
      if (res.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`Server did not become ready at ${baseUrl}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const [width, height] = opts.res.split('x').map(Number);
  const { chromium } = loadPlaywright();

  let serverProc = null, browser, tmpDir;
  try {
    const port = opts.port || await pickFreePort();
    const baseUrl = opts.url || `http://127.0.0.1:${port}`;

    if (!opts.url) {
      const py = fs.existsSync(path.join(ROOT, '.venv/bin/python'))
        ? path.join(ROOT, '.venv/bin/python')
        : 'python3';
      console.log(`[trailer] Starting local offline game server on ${baseUrl}...`);
      serverProc = spawn(py, ['play.py', '--no-browser', '--offline', '--port', String(port)], {
        cwd: ROOT,
        // Never leave an unread stdout pipe (64KB buffer deadlock kills chunk/city workers mid-render!)
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      const killServer = () => { try { serverProc?.kill('SIGTERM'); } catch {} };
      process.once('SIGINT', () => { killServer(); process.exit(130); });
      process.once('SIGTERM', () => { killServer(); process.exit(143); });
      serverProc.stderr.on('data', d => {
        const s = d.toString().trim();
        if (s && !s.includes('GET /')) console.error('[server]', s);
      });
      await waitForServer(baseUrl);
    }

    const chromePath = findChrome();
    const launchArgs = [
      '--disable-dev-shm-usage',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--autoplay-policy=no-user-gesture-required',
    ];
    if (opts.gpu) {
      launchArgs.push(
        '--ignore-gpu-blocklist',
        '--use-gl=angle',
        '--use-angle=vulkan',
        '--enable-features=Vulkan',
        '--enable-webgl',
      );
    } else {
      launchArgs.push('--enable-unsafe-swiftshader', '--use-angle=swiftshader');
    }

    console.log(`[trailer] Launching headless Chrome (${width}x${height} @ ${opts.fps}fps, ${opts.gpu ? 'GPU Vulkan' : 'CPU SwiftShader'}${opts.fast ? ', FAST' : ''})...`);
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: launchArgs,
    });

    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      locale: 'ru-RU',
    });
    const page = await context.newPage();
    await page.routeWebSocket(/.*/, ws => ws.close());
    await page.route('**/*', route => {
      const u = route.request().url();
      return (u.startsWith(baseUrl) || u.startsWith('blob:') || u.startsWith('data:'))
        ? route.continue()
        : route.abort();
    });
    page.on('pageerror', err => console.error('[pageerror]', err.message));
    page.on('console', msg => {if(msg.type()==='error') console.error('[game]',msg.text().slice(0,400));});
    page.on('response', res => {
      if (res.url().includes('/api/') && res.status() >= 400) {
        console.error(`[http ${res.status()}] ${res.url()}`);
      }
    });

    const params = new URLSearchParams({
      trailer: '1',
      record: '1',
      fps: String(opts.fps),
      quality: String(opts.quality),
      menu: '0',
    });
    if (opts.scenes) params.set('scenes', opts.scenes);

    const targetUrl = `${baseUrl}/debug_renderer/hq_slice.html?${params.toString()}`;
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.__trailer?.ready || document.querySelector('#recovery:not([hidden])'),
      null, {timeout: 220000});
    if (!await page.evaluate(() => window.__trailer?.ready)) {
      throw new Error(await page.locator('#load-text').textContent());
    }
    const glRenderer = await page.evaluate(() => {
      try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2') || c.getContext('webgl');
        if (!gl) return 'unknown';
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      } catch { return 'unknown'; }
    });
    console.log(`[trailer] WebGL renderer: ${glRenderer}`);

    console.log('[trailer] Preloading all map chunks along storyboard...');
    const preloadInfo = await page.evaluate(() => window.__trailer.preloadAll());
    console.log(`[trailer] Preloaded ${preloadInfo.readyTiles} tiles (${preloadInfo.preloadedPoints} checkpoints).`);

    const meta = await page.evaluate(() => ({
      totalDuration: window.__trailer.totalDuration,
      scenes: window.__trailer.scenes,
    }));

    if (opts.snapshots) {
      const snapDir = path.join(ROOT, 'output', 'trailer_snapshots', opts.scenes ? 'selection' : 'full');
      fs.mkdirSync(snapDir, { recursive: true });
      const cdp = await context.newCDPSession(page);
      for (const sc of meta.scenes) {
        const idx = String(meta.scenes.indexOf(sc) + 1).padStart(2, '0');
        const dynamic = sc.mode === "drive";
        const probes = sc.id==='atlas' ? [.01,.09,.19,.28,.37,.407,.46,.58,.67,.73,.77,.82,.87,.94,.998] : dynamic ? [.05,.4,.59,.65,.95] : [.13,.52,.94];
        await page.evaluate(async t => { await window.__trailer.seek(t); }, sc.start + 0.05);
        let curT = sc.start + 0.05;
        for (let p = 0; p < probes.length; p++) {
          const targetT = sc.start + sc.duration * probes[p];
          const isSim = ['walk', 'body', 'drive', 'kick', 'bus-ext', 'bus-ride', 'train-ext', 'train-ride'].includes(sc.mode);
          if (isSim) {
            const steps = Math.max(4, Math.min(28, Math.round((targetT - curT) * 6)));
            const stepDt = (targetT - curT) / steps;
            for (let i = 0; i < steps; i++) {
              await page.evaluate(async d => { await window.__trailer.step(d); }, stepDt);
            }
          } else {
            await page.evaluate(async d => { await window.__trailer.step(d); }, Math.max(0.01, targetT - curT));
          }
          curT = targetT;
          const suffix = probes.length > 1 ? '_' + p : '';
          const file = path.join(snapDir, `${idx}_${sc.id}${suffix}.png`);
          const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(file, Buffer.from(data, 'base64'));
          console.log(`[snapshot] ${path.relative(ROOT, file)} (${sc.label})`);
        }
      }
      console.log(`[trailer] Done! Snapshots saved in ${snapDir}`);
      return;
    }

    // Prepare audio track
    let audioPath = opts.audio;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvartal-trailer-'));
    if (!opts.noAudio && !audioPath) {
      const timelineJson = path.join(tmpDir, 'timeline.json');
      const wavPath = path.join(tmpDir, 'soundtrack.wav');
      fs.writeFileSync(timelineJson, JSON.stringify(meta, null, 2));
      const py = fs.existsSync(path.join(ROOT, '.venv/bin/python'))
        ? path.join(ROOT, '.venv/bin/python')
        : 'python3';
      const res = spawnSync(py, [path.join(ROOT, 'trailer/synth_audio.py'), '--timeline', timelineJson, '--out', wavPath], {
        stdio: 'inherit',
      });
      if (res.status !== 0 || !fs.existsSync(wavPath)) throw Error('Score generation failed');
      audioPath = wavPath;
    }

    // Spawn FFmpeg video encoder reading JPEG frames from stdin
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    const ffArgs = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-framerate', String(opts.fps),
      '-i', '-',
    ];
    if (audioPath) {
      ffArgs.push('-i', audioPath, '-af', 'apad', '-c:a', 'aac', '-b:a', opts.fast ? '160k' : '256k', '-shortest');
    }
    ffArgs.push(
      '-vf', 'scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p',
      '-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-color_range','tv',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', opts.preset,
    );
    if (opts.bitrate) {
      ffArgs.push('-b:v', opts.bitrate, '-maxrate', opts.bitrate, '-bufsize', '2M');
    } else {
      ffArgs.push('-crf', String(opts.crf));
    }
    ffArgs.push(
      '-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
      '-metadata', 'title=KVARTAL — А если бы твой город стал игрой?',
      '-movflags', '+faststart',
      opts.out,
    );

    const ff = spawn('ffmpeg', ffArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
    let ffErr = '';
    ff.stderr.on('data', d => { ffErr += d.toString(); });

    const cdp = await context.newCDPSession(page);
    if (opts.frames) fs.mkdirSync(opts.frames, {recursive:true});
    if (opts.proofs) fs.mkdirSync(opts.proofs, {recursive:true});
    const totalFrames = Math.ceil(meta.totalDuration * opts.fps);
    const dt = 1 / opts.fps;
    const tStart = Date.now();

    ff.stdin.on('error', err => console.error(err.message, ffErr.slice(-800)));

    for (let f = 0; f < totalFrames; f++) {
      const jpeg = await page.evaluate(async ({t,canvas,quality}) => {
        const tr = window.__trailer;
        await tr.step(t - tr.getState().time);
        const {graphics,game} = tr.director;
        // The CSS map projection needs the browser compositor. For all
        // other shots copy WebGL before the browser discards its buffer.
        if (!canvas || !graphics.plane.hidden) return null;
        const dest = graphics.exportCanvas ??= document.createElement('canvas');
        if(dest.width!==innerWidth || dest.height!==innerHeight) {
          dest.width=innerWidth;
          dest.height=innerHeight;
        }
        const ctx = dest.getContext('2d',{alpha:false});
        ctx.drawImage(game.view.renderer.domElement,0,0,dest.width,dest.height);
        ctx.drawImage(graphics.canvas,0,0);
        return dest.toDataURL('image/jpeg',quality/100).split(',')[1];
      }, {t: f*dt, canvas:opts.canvas, quality:opts.jpegQuality});
      const data = jpeg ?? (await cdp.send('Page.captureScreenshot',
        {format:'jpeg', quality:opts.jpegQuality, optimizeForSpeed:true})).data;
      const buf = Buffer.from(data, 'base64');
      if (opts.frames) fs.writeFileSync(path.join(opts.frames, String(f).padStart(5,'0')+'.jpg'),buf);
      if (opts.proofs && f%Math.max(1,Math.round(opts.fps/3))===0) {
        fs.writeFileSync(path.join(opts.proofs, String(f).padStart(5,'0')+'.jpg'),buf);
      }
      if (ff.exitCode !== null) throw new Error(ffErr.slice(-1000));
      if (!ff.stdin.write(buf)) {
        await new Promise(resolve => ff.stdin.once('drain', resolve));
      }
      if ((f + 1) % opts.fps === 0 || f === totalFrames - 1) {
        const pct = (((f + 1) / totalFrames) * 100).toFixed(1);
        const elapsedSec = (Date.now() - tStart) / 1000;
        const fpsReal = (f + 1) / Math.max(0.1, elapsedSec);
        const etaSec = Math.max(0, (totalFrames - f - 1) / Math.max(0.1, fpsReal));
        process.stdout.write(
          `\r[render] ${f + 1}/${totalFrames} frames (${pct}%) · ${fpsReal.toFixed(1)} fps · ${elapsedSec.toFixed(1)}s elapsed · ETA ${Math.ceil(etaSec)}s   `
        );
      }
    }
    console.log('\n[render] Finalizing MP4...');
    ff.stdin.end();

    const code = await new Promise(resolve => ff.on('close', resolve));
    if (code !== 0) {
      console.error(ffErr.slice(-1500));
      throw new Error(`ffmpeg exited with code ${code}`);
    }
    console.log(`[trailer] Saved -> ${opts.out}`);
  } finally {
    if (serverProc) serverProc.kill('SIGTERM');
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    await browser?.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
