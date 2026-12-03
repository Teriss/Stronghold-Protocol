// Headless Chromium baker for Arknights dynamic avatars (Spine 3.8 + UIParticle)
// and dynamic namecards (nc_p3r_1 short/long Unity particle & raindrop shaders).
// Driven by tools/local-extract/player_profile.py with a JSON jobs file.

import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const VENDOR_DIR = path.join(REPO_ROOT, 'public', 'vendor');

const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.atlas': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

async function findBrowser() {
  for (const p of BROWSER_CANDIDATES) {
    try {
      await fs.access(p);
      return p;
    } catch { /* next candidate */ }
  }
  throw new Error('Chrome/Edge executable not found; set CHROME_PATH env var');
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith('--') && i + 1 < argv.length) {
      args[k.slice(2)] = argv[++i];
    }
  }
  return args;
}

function startStaticServer(workDir) {
  const htmlPage = `<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;background:transparent">
<script src="/vendor/pixi.min.js"></script>
<script src="/vendor/pixi-spine.js"></script>
<script>
function lerpAlphaCurve(u, keys) {
  if (!keys || !keys.length) return 1;
  if (u <= keys[0][1]) return keys[0][0];
  for (let i = 1; i < keys.length; i++) {
    if (u <= keys[i][1]) {
      const span = Math.max(1e-6, keys[i][1] - keys[i - 1][1]);
      const t = (u - keys[i - 1][1]) / span;
      return keys[i - 1][0] + (keys[i][0] - keys[i - 1][0]) * t;
    }
  }
  return keys[keys.length - 1][0];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load ' + url));
    img.src = url;
  });
}

const CONFETTI_COLORS = ['#67e8f9', '#fb7185', '#fde047', '#38bdf8', '#4ade80'];
const FRAGMENT_COLORS = ['#c4b5fd', '#818cf8', '#f472b6', '#67e8f9'];

function makeTintedSheet(srcImg, cols) {
  return cols.map((hex) => {
    const c = document.createElement('canvas');
    c.width = srcImg.width;
    c.height = srcImg.height;
    const cx = c.getContext('2d');
    cx.drawImage(srcImg, 0, 0);
    cx.globalCompositeOperation = 'source-in';
    cx.fillStyle = hex;
    cx.fillRect(0, 0, c.width, c.height);
    return c;
  });
}

function makeAvatarParticles(fx) {
  if (!fx || !fx.kind) return [];
  const rand = mulberry32(fx.seed || 1337);
  const count = fx.count || 14;
  const list = [];
  for (let i = 0; i < count; i++) {
    list.push({
      phase: i / count + (rand() - 0.5) * (0.6 / count),
      x0: rand() * 180,
      y0: rand() * 180,
      vx: (rand() - 0.5) * (fx.vxSpan || 14),
      vy: (fx.vyMin || -18) + rand() * (fx.vySpan || 12),
      tileX: Math.floor(rand() * (fx.tilesX || 1)),
      tileY: Math.floor(rand() * (fx.tilesY || 1)),
      scale: (fx.sizeMin || 0.7) + rand() * ((fx.sizeMax || 1.15) - (fx.sizeMin || 0.7)),
      rot0: rand() * Math.PI * 2,
      rotSpd: (rand() - 0.5) * (fx.rotSpd || 1.2),
      cycles: fx.cycles || 1,
      hueIdx: i,
    });
  }
  return list;
}

function drawAvatarFx(ctx, outW, outH, fx, fxSheets, particles, tNorm) {
  if (!fx || !fx.kind) return;
  const sx = outW / 180;
  const sy = outH / 180;
  ctx.save();
  ctx.scale(sx, sy);

  if (fx.kind === 'confetti' && fxSheets && fxSheets.length) {
    // avatar_dyn_02 Amiya rainbow confetti (color_paper_uip_sheet 2x2)
    const cw = fxSheets[0].width / 2;
    const ch = fxSheets[0].height / 2;
    for (const p of particles) {
      const sheet = fxSheets[p.hueIdx % fxSheets.length];
      const u = ((p.phase + tNorm * p.cycles) % 1 + 1) % 1;
      const alpha = lerpAlphaCurve(u, [[0, 0], [0.85, 0.14], [0.9, 0.72], [0, 1]]);
      const px = 90 + (p.x0 - 90) * (0.55 + u * 0.65) + p.vx * u;
      const py = 122 + p.vy * u * 3.8 + u * u * 18;
      const sz = 11 * p.scale;
      ctx.save();
      ctx.globalAlpha = alpha * 0.88;
      ctx.translate(px, py);
      ctx.rotate(p.rot0 + p.rotSpd * u * 6.28);
      ctx.drawImage(sheet, p.tileX * cw, p.tileY * ch, cw, ch, -sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }
  } else if (fx.kind === 'dots') {
    // avatar_dyn_04 Rabbit Wishing Star soft glowing bokeh dots
    ctx.globalCompositeOperation = 'lighter';
    for (const p of particles) {
      const u = ((p.phase + tNorm * p.cycles) % 1 + 1) % 1;
      const alpha = lerpAlphaCurve(u, [[0, 0], [0.75, 0.25], [0.75, 0.72], [0, 1]]);
      const px = (p.x0 + p.vx * u + 180) % 180;
      const py = (p.y0 - 24 * u + 180) % 180;
      const r = (2.2 + p.scale * 2.2);
      const grad = ctx.createRadialGradient(px, py, 0, px, py, r * 2.2);
      grad.addColorStop(0, 'rgba(180, 245, 255, ' + (alpha * 0.9).toFixed(3) + ')');
      grad.addColorStop(0.45, 'rgba(95, 210, 255, ' + (alpha * 0.4).toFixed(3) + ')');
      grad.addColorStop(1, 'rgba(95, 210, 255, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(px, py, r * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (fx.kind === 'fragments' && fxSheets && fxSheets.length) {
    // avatar_dyn_08 fragmented P3R shards (fragment_sheet 2x2)
    const cw = fxSheets[0].width / 2;
    const ch = fxSheets[0].height / 2;
    for (const p of particles) {
      const sheet = fxSheets[p.hueIdx % fxSheets.length];
      const u = ((p.phase + tNorm * p.cycles) % 1 + 1) % 1;
      const alpha = lerpAlphaCurve(u, [[0, 0], [0.72, 0.2], [0.72, 0.78], [0, 1]]);
      const px = p.x0 + p.vx * u;
      const py = (p.y0 + p.vy * u * 1.8 + 180) % 180;
      const sz = 14 * p.scale;
      ctx.save();
      ctx.globalAlpha = alpha * 0.78;
      ctx.translate(px, py);
      ctx.rotate(p.rot0 + p.rotSpd * u * 3.14);
      ctx.drawImage(sheet, p.tileX * cw, p.tileY * ch, cw, ch, -sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }
  } else if (fx.kind === 'glass_shards' && fxSheets && fxSheets.length) {
    // avatar_dyn_07 subtle falling red/cyan glass glints from left half of imf_fx_add (2x1)
    const cw = fxSheets[0].width / 2;
    const ch = fxSheets[0].height;
    ctx.globalCompositeOperation = 'lighter';
    for (const p of particles) {
      const sheet = fxSheets[p.hueIdx % fxSheets.length];
      const u = ((p.phase + tNorm * p.cycles) % 1 + 1) % 1;
      const alpha = lerpAlphaCurve(u, [[0, 0], [0.55, 0.25], [0.55, 0.75], [0, 1]]);
      const px = p.x0 + p.vx * u;
      const py = (p.y0 - p.vy * u * 2.2 + 180) % 180;
      const sz = 26 * p.scale;
      ctx.save();
      ctx.globalAlpha = alpha * 0.65;
      ctx.translate(px, py);
      ctx.rotate(p.rot0 + p.rotSpd * u * 2.0);
      ctx.drawImage(sheet, 0, 0, cw, ch, -sz / 2, -sz / 2, sz, sz * (ch / cw));
      ctx.restore();
    }
  } else if (fx.kind === 'warm_motes') {
    // avatar_dyn_03 gentle warm sunlight motes
    ctx.globalCompositeOperation = 'lighter';
    for (const p of particles) {
      const u = ((p.phase + tNorm * p.cycles) % 1 + 1) % 1;
      const alpha = lerpAlphaCurve(u, [[0, 0], [0.45, 0.28], [0.45, 0.72], [0, 1]]);
      const px = (p.x0 + p.vx * u + 180) % 180;
      const py = (p.y0 + p.vy * u + 180) % 180;
      const r = 4.0 * p.scale;
      const grad = ctx.createRadialGradient(px, py, 0, px, py, r * 2.4);
      grad.addColorStop(0, 'rgba(255, 226, 175, ' + (alpha * 0.65).toFixed(3) + ')');
      grad.addColorStop(1, 'rgba(255, 200, 130, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(px, py, r * 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

window.__renderSpineAvatar = async function (job) {
  const W = 180;
  const H = 180;
  const outW = job.outW || 150;
  const outH = job.outH || 150;
  const app = new PIXI.Application({
    width: W,
    height: H,
    backgroundAlpha: 0,
    antialias: true,
    preserveDrawingBuffer: true,
    resolution: 1,
  });

  const asset = await PIXI.Assets.load({
    src: job.jsonUrl,
    data: { spineAtlasFile: job.atlasUrl },
  });
  const spine = new PIXI.spine.Spine(asset.spineData);
  const anims = (asset.spineData.animations || []).map((a) => a.name);
  const animName = anims.includes(job.animName) ? job.animName : (anims[0] || 'loop');
  const clip = asset.spineData.findAnimation(animName);
  const duration = job.duration || (clip && clip.duration) || 4.0;
  const frameCount = Math.max(2, Math.round(duration * (job.fps || 16)));
  const dt = duration / frameCount;

  spine.autoUpdate = false;
  spine.scale.set(job.scale || 1, job.scale || 1);
  spine.x = W / 2 + (job.offsetX || 0);
  spine.y = H / 2 - (job.offsetY || 0);
  spine.state.setAnimation(0, animName, true);
  spine.update(0);
  app.stage.addChild(spine);

  const fxImg = job.fx && job.fx.texUrl ? await loadImg(job.fx.texUrl) : null;
  let fxSheets = null;
  if (fxImg && job.fx) {
    if (job.fx.kind === 'confetti') fxSheets = makeTintedSheet(fxImg, CONFETTI_COLORS);
    else if (job.fx.kind === 'fragments') fxSheets = makeTintedSheet(fxImg, FRAGMENT_COLORS);
    else if (job.fx.kind === 'glass_shards') fxSheets = makeTintedSheet(fxImg, ['#38bdf8', '#fb7185', '#e0f2fe']);
    else fxSheets = [fxImg];
  }
  const particles = makeAvatarParticles(job.fx);

  const comp = document.createElement('canvas');
  comp.width = outW;
  comp.height = outH;
  const ctx = comp.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    if (i > 0) spine.update(dt);
    app.renderer.render(app.stage);
    ctx.clearRect(0, 0, outW, outH);
    ctx.drawImage(app.view, 0, 0, outW, outH);
    drawAvatarFx(ctx, outW, outH, job.fx, fxSheets, particles, i / frameCount);
    frames.push(comp.toDataURL('image/png').split(',')[1]);
  }

  app.destroy(true, { children: true });
  await PIXI.Assets.unload(job.jsonUrl).catch(() => {});
  return {
    width: outW,
    height: outH,
    durationMs: Math.max(20, Math.round(dt * 1000)),
    totalDuration: duration,
    frames,
  };
};

function buildCardClipMask(baseImg) {
  // Unity card sprites carry outer drop shadow (alpha < 235); keep effects inside the card plate only
  const c = document.createElement('canvas');
  c.width = baseImg.width;
  c.height = baseImg.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(baseImg, 0, 0);
  const im = ctx.getImageData(0, 0, c.width, c.height);
  const d = im.data;
  let minX = c.width;
  let minY = c.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const idx = (y * c.width + x) * 4;
      const a = d[idx + 3];
      d[idx] = 255;
      d[idx + 1] = 255;
      d[idx + 2] = 255;
      if (a >= 235) {
        d[idx + 3] = 255;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else {
        d[idx + 3] = 0;
      }
    }
  }
  ctx.putImageData(im, 0, 0);
  const cx = maxX >= minX ? (minX + maxX + 1) / 2 : c.width / 2;
  const cy = maxY >= minY ? (minY + maxY + 1) / 2 : c.height / 2;
  return { canvas: c, cx, cy };
}

window.__renderNamecard = async function (job) {
  const [baseImg, streakImg, dotsImg] = await Promise.all([
    loadImg(job.baseUrl),
    loadImg(job.raindropUrl),
    loadImg(job.raindotsUrl),
  ]);
  const W = baseImg.width;
  const H = baseImg.height;
  const mask = buildCardClipMask(baseImg);
  const cx = mask.cx;
  const cy = mask.cy;

  const fxCanvas = document.createElement('canvas');
  fxCanvas.width = W;
  fxCanvas.height = H;
  const fctx = fxCanvas.getContext('2d');

  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  const octx = outCanvas.getContext('2d');

  const frameCount = job.frameCount || 60;
  const duration = job.duration || 5.0;
  const dtMs = Math.max(20, Math.round((duration / frameCount) * 1000));

  // Build deterministic seamless particles for emitter specs from prefab
  const rand = mulberry32(job.seed || 5454);
  const drops = [];
  for (const em of job.emitters || []) {
    for (let i = 0; i < em.count; i++) {
      drops.push({
        phase: i / em.count + (rand() - 0.5) * (0.7 / em.count),
        rx: (rand() - 0.5) * em.boxW,
        ry: (rand() - 0.5) * em.boxH,
        cx: cx + em.x,
        cy: cy - em.y,
        vy: em.vyMin + rand() * (em.vyMax - em.vyMin),
        sz: em.szMin + rand() * (em.szMax - em.szMin),
        rot: rand() * Math.PI * 2,
        addAlpha: em.addAlpha ?? 0.8,
        darkAlpha: em.darkAlpha ?? 0.35,
      });
    }
  }

  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    const u = i / frameCount;

    // 1. Render rain streaks + particles + surface bokeh onto fxCanvas
    fctx.clearRect(0, 0, W, H);
    fctx.drawImage(baseImg, 0, 0);

    // Raindrop sheets scrolling smoothly vertically across exact prefab rectangles
    for (const r of job.streaks || []) {
      const rx = cx + r.x;
      const ry = cy - r.y;
      const rw = r.w;
      const rh = r.h;
      const tileH = rh * 0.85;
      const scrollY = (u * tileH) % tileH;
      const swayX = Math.sin(u * Math.PI * 2) * 2.2;
      fctx.save();
      fctx.beginPath();
      fctx.rect(rx - rw / 2, ry - rh / 2, rw, rh);
      fctx.clip();
      fctx.translate(rx + swayX, ry);
      if (r.flipX) fctx.scale(-1, 1);

      // Dark refraction pass (mat_raindrop)
      fctx.globalCompositeOperation = 'multiply';
      fctx.globalAlpha = (r.darkAlpha ?? 0.42) * 0.8;
      for (let ty = -tileH + scrollY; ty < rh; ty += tileH) {
        fctx.drawImage(streakImg, -rw / 2, ty - rh / 2, rw, tileH);
      }

      // Additive specular highlight pass (mat_raindrop_add)
      fctx.globalCompositeOperation = 'lighter';
      fctx.globalAlpha = (r.addAlpha ?? 0.28);
      for (let ty = -tileH + scrollY; ty < rh; ty += tileH) {
        fctx.drawImage(streakImg, -rw / 2 + 1.2, ty - rh / 2 + 1.5, rw, tileH);
      }
      fctx.restore();
    }

    // Condensation droplets fading in/out along prefab ColorOverLifetime gradient
    const dropCurve = [[0, 0], [1, 0.28], [1, 0.65], [0, 1]];
    for (const p of drops) {
      const pu = ((p.phase + u) % 1 + 1) % 1;
      const a = lerpAlphaCurve(pu, dropCurve);
      if (a <= 0.01) continue;
      const px = p.cx + p.rx;
      const py = p.cy + p.ry + pu * p.vy * duration;
      const s = p.sz;

      fctx.save();
      fctx.translate(px, py);
      fctx.rotate(p.rot);
      fctx.globalCompositeOperation = 'multiply';
      fctx.globalAlpha = a * p.darkAlpha;
      fctx.drawImage(dotsImg, -s / 2, -s / 2, s, s);
      fctx.globalCompositeOperation = 'lighter';
      fctx.globalAlpha = a * p.addAlpha * 0.45;
      fctx.drawImage(dotsImg, -s / 2 + 0.8, -s / 2 + 0.8, s, s);
      fctx.restore();
    }

    // Water-surface light & bokeh glow pulsing smoothly over T=5.0s
    const glowCurve = [[0, 0], [0.49, 0.16], [1, 0.27], [0.47, 0.49], [0, 1]];
    for (const g of job.glows || []) {
      const gu = (((g.phase || 0) + u) % 1 + 1) % 1;
      const a = lerpAlphaCurve(gu, glowCurve) * (g.alpha || 0.22);
      if (a <= 0.005) continue;
      const gx = cx + g.x;
      const gy = cy - g.y;
      const rad = g.r;
      fctx.save();
      fctx.globalCompositeOperation = 'lighter';
      const grad = fctx.createRadialGradient(gx, gy, 0, gx, gy, rad);
      grad.addColorStop(0, 'rgba(' + g.rgb + ',' + a.toFixed(3) + ')');
      grad.addColorStop(0.5, 'rgba(' + g.rgb + ',' + (a * 0.45).toFixed(3) + ')');
      grad.addColorStop(1, 'rgba(' + g.rgb + ',0)');
      fctx.fillStyle = grad;
      fctx.beginPath();
      fctx.arc(gx, gy, rad, 0, Math.PI * 2);
      fctx.fill();
      fctx.restore();
    }

    // Mask FX strictly inside card silhouette, keeping original base shadow untouched
    fctx.globalCompositeOperation = 'destination-in';
    fctx.drawImage(mask.canvas, 0, 0);
    fctx.globalCompositeOperation = 'source-over';

    octx.clearRect(0, 0, W, H);
    octx.drawImage(baseImg, 0, 0);
    octx.drawImage(fxCanvas, 0, 0);
    frames.push(outCanvas.toDataURL('image/png').split(',')[1]);
  }

  return {
    width: W,
    height: H,
    durationMs: dtMs,
    totalDuration: duration,
    frames,
  };
};
</script>
</body>
</html>`;

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(reqUrl.pathname);
      if (pathname === '/' || pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(htmlPage);
        return;
      }
      let filePath = null;
      if (pathname.startsWith('/vendor/')) {
        const rel = pathname.slice('/vendor/'.length);
        const resolved = path.resolve(VENDOR_DIR, rel);
        if (resolved.startsWith(VENDOR_DIR + path.sep)) filePath = resolved;
      } else if (pathname.startsWith('/work/')) {
        const rel = pathname.slice('/work/'.length);
        const resolved = path.resolve(workDir, rel);
        if (resolved.startsWith(workDir + path.sep)) filePath = resolved;
      }
      if (!filePath) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === 'object' && addr ? addr.port : 0 });
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.jobs) {
    console.error('Usage: node bake_dyn_profile.mjs --jobs <jobs.json>');
    process.exit(2);
  }
  const manifest = JSON.parse(await fs.readFile(args.jobs, 'utf8'));
  const workDir = path.resolve(manifest.workDir);
  const jobs = Array.isArray(manifest.jobs) ? manifest.jobs : [];
  if (!jobs.length) {
    console.log(JSON.stringify({ ok: true, results: [] }));
    return;
  }

  const executablePath = await findBrowser();
  const { server, port } = await startStaticServer(workDir);
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ],
  });

  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(60000);
    page.on('pageerror', (err) => console.error('PAGEERROR:', err.message));
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load' });

    const results = [];
    for (const job of jobs) {
      const outDir = path.resolve(job.outDir);
      await fs.mkdir(outDir, { recursive: true });
      const res = job.kind === 'namecard'
        ? await page.evaluate((j) => globalThis.__renderNamecard(j), job)
        : await page.evaluate((j) => globalThis.__renderSpineAvatar(j), job);

      const framePaths = [];
      for (let i = 0; i < res.frames.length; i++) {
        const fp = path.join(outDir, `frame_${String(i).padStart(4, '0')}.png`);
        await fs.writeFile(fp, Buffer.from(res.frames[i], 'base64'));
        framePaths.push(fp);
      }
      results.push({
        id: job.id,
        targetPath: job.targetPath,
        width: res.width,
        height: res.height,
        durationMs: res.durationMs,
        totalDuration: res.totalDuration,
        frameCount: framePaths.length,
        framePaths,
      });
      console.error(`baked ${job.id}: ${framePaths.length} frames (${res.width}x${res.height}, ${res.durationMs}ms/frame)`);
    }

    console.log(JSON.stringify({ ok: true, results }));
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
