import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { startServer, connectFromArgv } from '../server/index.js';
import { normalizeRemoteTarget, isSelfTarget } from '../server/http/remoteHost.js';
import { parseArgs } from '../scripts/launch.mjs';

async function makeTempInstall(t, { extraAssets = {}, assetsManifest = null } = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sp-remote-test-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}));
  const publicDir = path.join(dir, 'public');
  const dataDir = path.join(dir, 'data');
  const packsDir = path.join(dir, 'packs');
  const pluginsDir = path.join(dir, 'plugins');
  await fsp.mkdir(publicDir, { recursive: true });
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(packsDir, { recursive: true });
  await fsp.mkdir(pluginsDir, { recursive: true });

  await fsp.writeFile(path.join(publicDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');
  // Copy minimal gameplay data files from repo so startServer loads cleanly
  const repoData = path.resolve('data');
  for (const name of fs.readdirSync(repoData)) {
    const src = path.join(repoData, name);
    if (!fs.statSync(src).isFile() || !name.endsWith('.json')) continue;
    if (name === 'assets.json' && assetsManifest) continue;
    await fsp.copyFile(src, path.join(dataDir, name));
  }
  if (assetsManifest) {
    await fsp.writeFile(path.join(dataDir, 'assets.json'), JSON.stringify(assetsManifest));
  }
  for (const [rel, body] of Object.entries(extraAssets)) {
    const abs = path.join(publicDir, rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, body);
  }
  return { dir, publicDir, dataDir, packsDir, pluginsDir };
}

async function wsClient(t, port, name) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  t.after(() => { try { ws.terminate(); } catch { /* ignore */ } });
  await once(ws, 'open');
  const frames = [];
  ws.on('message', (raw) => frames.push(JSON.parse(raw.toString())));
  const find = async (pred) => {
    for (let i = 0; i < 300; i++) {
      const hit = frames.find(pred);
      if (hit) return hit;
      await delay(10);
    }
    assert.fail(`${name} timed out waiting for frame (${frames.map((f) => f.t).join(', ')})`);
  };
  let rid = 0;
  const request = async (type, fields = {}) => {
    const id = ++rid;
    ws.send(JSON.stringify({ t: type, rid: id, ...fields }));
    return find((f) => f.rid === id);
  };
  const welcome = await request('hello', { name, version: 1 });
  assert.equal(welcome.t, 'welcome');
  return { ws, frames, request, find, welcome };
}

test('normalizeRemoteTarget & CLI argument parsing', () => {
  const a = normalizeRemoteTarget('192.168.1.5');
  assert.equal(a.origin, 'http://192.168.1.5:3000');
  assert.equal(a.wsUrl, 'ws://192.168.1.5:3000/ws');
  assert.equal(a.roomCode, null);

  const b = normalizeRemoteTarget('10.147.20.8:3005');
  assert.equal(b.origin, 'http://10.147.20.8:3005');

  const c = normalizeRemoteTarget('http://192.168.1.5:3000/?room=ab12');
  assert.equal(c.origin, 'http://192.168.1.5:3000');
  assert.equal(c.roomCode, 'AB12');

  const d = normalizeRemoteTarget('https://play.example.com/?room=XYZ9');
  assert.equal(d.origin, 'https://play.example.com');
  assert.equal(d.wsUrl, 'wss://play.example.com/ws');
  assert.equal(d.roomCode, 'XYZ9');

  const v6 = normalizeRemoteTarget('[fd00::1]:3002');
  assert.equal(v6.origin, 'http://[fd00::1]:3002');
  assert.equal(v6.port, 3002);

  assert.throws(() => normalizeRemoteTarget(''), RangeError);
  assert.throws(() => normalizeRemoteTarget('ftp://192.168.1.5:3000'), RangeError);
  assert.throws(() => normalizeRemoteTarget('http://user:pass@192.168.1.5:3000'), RangeError);

  assert.equal(isSelfTarget(normalizeRemoteTarget('127.0.0.1:3000'), 3000), true);
  assert.equal(isSelfTarget(normalizeRemoteTarget('localhost:3000'), 3000), true);
  assert.equal(isSelfTarget(normalizeRemoteTarget('127.0.0.1:3001'), 3000), false);
  assert.equal(isSelfTarget(normalizeRemoteTarget('192.168.1.5:3000'), 3000), false);

  assert.equal(connectFromArgv(['--connect', '192.168.1.5:3000']), '192.168.1.5:3000');
  assert.equal(connectFromArgv(['--connect=10.0.0.2:3001']), '10.0.0.2:3001');
  assert.equal(connectFromArgv([]), null);
  assert.throws(() => connectFromArgv(['--connect']), RangeError);

  const parsed = parseArgs(['--port', '3002', '--connect', '192.168.1.5:3000']);
  assert.equal(parsed.port, 3002);
  assert.equal(parsed.connect, '192.168.1.5:3000');
  assert.deepEqual(parsed.setupArgs, []);
});

test('local-first remote host relay serves matching assets locally, falls back on mismatch/missing, and relays WebSocket rooms', { timeout: 25000 }, async (t) => {
  const manifest = {
    ui: {
      same: '/assets/ui/same.png',
      diff: '/assets/ui/diff.png',
      hostOnly: '/assets/ui/host-only.png',
    },
    audio: {
      bgm: { theme: '/assets/audio/bgm/theme.mp3' },
    },
    chars: {
      char_test: {
        spine: {
          front: {
            skel: '/assets/spine/char_test.skel',
            atlas: '/assets/spine/char_test.atlas',
            textures: ['/assets/spine/char_test.png'],
          },
        },
      },
    },
  };

  const hostFs = await makeTempInstall(t, {
    assetsManifest: manifest,
    extraAssets: {
      'assets/ui/same.png': Buffer.from('SAME-PNG-BYTES-123456'),
      'assets/ui/diff.png': Buffer.from('HOST-NEW-PNG-BYTES-999'),
      'assets/ui/host-only.png': Buffer.from('ONLY-ON-HOST-PNG'),
      'assets/audio/bgm/theme.mp3': Buffer.from('SAME-AUDIO-BYTES-MP3'),
      'assets/spine/char_test.skel': Buffer.from('SPINE-SKEL-BYTES'),
      'assets/spine/char_test.atlas': Buffer.from('SPINE-ATLAS-BYTES'),
      'assets/spine/char_test.png': Buffer.from('SPINE-PAGE-BYTES'),
    },
  });
  const localFs = await makeTempInstall(t, {
    assetsManifest: { ui: { same: '/assets/ui/same.png' } },
    extraAssets: {
      'assets/ui/same.png': Buffer.from('SAME-PNG-BYTES-123456'),
      'assets/ui/diff.png': Buffer.from('LOCAL-OLD-PNG-BYTES-000'),
      'assets/audio/bgm/theme.mp3': Buffer.from('SAME-AUDIO-BYTES-MP3'),
      // Local has the exact same Spine files even though local assets.json does not list them!
      'assets/spine/char_test.skel': Buffer.from('SPINE-SKEL-BYTES'),
      'assets/spine/char_test.atlas': Buffer.from('SPINE-ATLAS-BYTES'),
      'assets/spine/char_test.png': Buffer.from('SPINE-PAGE-BYTES'),
    },
  });

  const host = await startServer({
    port: 0, host: '127.0.0.1', quiet: true, studio: false,
    publicDir: hostFs.publicDir, dataDir: hostFs.dataDir, packsDir: hostFs.packsDir, pluginsDir: hostFs.pluginsDir,
    assetIndex: { cacheFile: null, delayMs: 0 },
    versions: { enabled: ['act2autochess'] },
  });
  t.after(() => host.close());
  await host.assetIndex.whenReady();
  await host.views.rebuildAll();

  const local = await startServer({
    port: 0, host: '127.0.0.1', quiet: true, studio: false,
    publicDir: localFs.publicDir, dataDir: localFs.dataDir, packsDir: localFs.packsDir, pluginsDir: localFs.pluginsDir,
    assetIndex: { cacheFile: null, delayMs: 0 },
    versions: { enabled: ['act2autochess'] },
  });
  t.after(() => local.close());
  await local.assetIndex.whenReady();

  // Security gates on /__remote/*
  const noHeader = await fetch(`${local.url}/__remote/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target: `127.0.0.1:${host.port}` }),
  });
  assert.equal(noHeader.status, 403);

  const forwarded = await fetch(`${local.url}/__remote/status`, {
    headers: { 'X-Forwarded-For': '8.8.8.8' },
  });
  assert.equal(forwarded.status, 404);

  const selfRefuse = await fetch(`${local.url}/__remote/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SP-Remote': '1' },
    body: JSON.stringify({ target: `127.0.0.1:${local.port}` }),
  });
  assert.equal(selfRefuse.status, 400);
  assert.equal((await selfRefuse.json()).code, 'SELF_TARGET');

  // Connect local server to host server via control API (including an invite room code!)
  const connectRes = await fetch(`${local.url}/__remote/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SP-Remote': '1' },
    body: JSON.stringify({ target: `http://127.0.0.1:${host.port}/?room=ARK9` }),
  });
  assert.equal(connectRes.status, 200);
  const connected = await connectRes.json();
  assert.equal(connected.ok, true);
  assert.equal(connected.active, true);
  assert.equal(connected.roomCode, 'ARK9');
  assert.equal(connected.compatible.content, true);

  // Fetch /data/assets.json — comes from host and registers host's hashed URLs & Spine models
  const manifestRes = await fetch(`${local.url}/data/assets.json`);
  assert.equal(manifestRes.status, 200);
  assert.equal(manifestRes.headers.get('x-sp-resource-source'), 'remote');
  const servedManifest = await manifestRes.json();
  assert.match(servedManifest.ui.same, /^\/assets\/~[0-9a-f]{16}\/ui\/same\.png$/);

  // 1. Matching file -> served locally (0 requests to host for this asset!)
  const hostAssetsBefore = host.traffic.snapshot().http.assets.requests;
  const sameRes = await fetch(`${local.url}${servedManifest.ui.same}`);
  assert.equal(sameRes.status, 200);
  assert.equal(sameRes.headers.get('x-sp-resource-source'), 'local');
  assert.equal(await sameRes.text(), 'SAME-PNG-BYTES-123456');
  assert.equal(host.traffic.snapshot().http.assets.requests, hostAssetsBefore, 'host must not be hit for identical local asset');

  // 2. Different bytes at same path -> hash mismatch -> fetched from host!
  const diffRes = await fetch(`${local.url}${servedManifest.ui.diff}`);
  assert.equal(diffRes.status, 200);
  assert.equal(diffRes.headers.get('x-sp-resource-source'), 'remote');
  assert.equal(await diffRes.text(), 'HOST-NEW-PNG-BYTES-999');

  // 3. Host-only asset -> missing locally -> fetched from host!
  const hostOnlyRes = await fetch(`${local.url}${servedManifest.ui.hostOnly}`);
  assert.equal(hostOnlyRes.status, 200);
  assert.equal(hostOnlyRes.headers.get('x-sp-resource-source'), 'remote');
  assert.equal(await hostOnlyRes.text(), 'ONLY-ON-HOST-PNG');

  // 4. Extensionless /media/~<hash>/bgm/theme -> hits local!
  const bgmUrl = servedManifest.audio.bgm.theme.replace('/assets/', '/media/').replace('/audio/', '/').replace(/\.mp3$/, '');
  const hostAudioBefore = host.traffic.snapshot().http.audio.requests;
  const bgmRes = await fetch(`${local.url}${bgmUrl}`);
  assert.equal(bgmRes.status, 200);
  assert.equal(bgmRes.headers.get('x-sp-resource-source'), 'local');
  assert.equal(await bgmRes.text(), 'SAME-AUDIO-BYTES-MP3');
  assert.equal(host.traffic.snapshot().http.audio.requests, hostAudioBefore, 'host must not be hit for identical local audio');

  // 5. Spine model (skel + atlas + png sharing host's model hash) -> hits local even though local assets.json lacked it!
  const spine = servedManifest.chars.char_test.spine.front;
  const hostAssetsBeforeSpine = host.traffic.snapshot().http.assets.requests;
  for (const [u, expected] of [
    [spine.skel, 'SPINE-SKEL-BYTES'],
    [spine.atlas, 'SPINE-ATLAS-BYTES'],
    [spine.textures[0], 'SPINE-PAGE-BYTES'],
  ]) {
    const r = await fetch(`${local.url}${u}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-sp-resource-source'), 'local');
    assert.equal(await r.text(), expected);
  }
  assert.equal(host.traffic.snapshot().http.assets.requests, hostAssetsBeforeSpine, 'host must not be hit for identical local Spine model');

  // 6. WebSocket multiplayer relay: Client A connects via Local, Client B connects directly to Host -> same room!
  const clientA = await wsClient(t, local.port, 'AliceLocal');
  const created = await clientA.request('room.create', { mode: 'coop' });
  assert.equal(created.t, 'ok');
  const roomA = await clientA.find((f) => f.t === 'room.state');
  assert.ok(host.lobby.rooms.has(roomA.code), 'room must live on host server');
  assert.equal(local.lobby.rooms.size, 0, 'local server must not host the relayed room');

  const clientB = await wsClient(t, host.port, 'BobHost');
  const joined = await clientB.request('room.join', { code: roomA.code });
  assert.equal(joined.t, 'ok');
  const bothSeated = await clientA.find((f) => f.t === 'room.state'
    && f.seats.filter((s) => s?.playerId).length === 2);
  assert.equal(bothSeated.seats.some((s) => s?.name === 'BobHost'), true);

  // Verify stats recorded local hits and remote hits
  const statusAfter = await (await fetch(`${local.url}/__remote/status`)).json();
  assert.ok(statusAfter.stats.localHits >= 5);
  assert.ok(statusAfter.stats.localBytes > 0);
  assert.ok(statusAfter.stats.remoteHits >= 3);
  assert.ok(statusAfter.stats.wsActive >= 1);

  // 7. Disconnect returns cleanly to local server
  const discRes = await fetch(`${local.url}/__remote/disconnect`, {
    method: 'POST',
    headers: { 'X-SP-Remote': '1' },
  });
  assert.equal(discRes.status, 200);
  const disc = await discRes.json();
  assert.equal(disc.active, false);
  const afterDisc = await fetch(`${local.url}/healthz`);
  assert.equal(afterDisc.status, 200);
  assert.equal(afterDisc.headers.get('x-sp-resource-source'), null);
});

test('startServer({ connect }) connects on boot', { timeout: 15000 }, async (t) => {
  const host = await startServer({
    port: 0, host: '127.0.0.1', quiet: true, assetIndex: false, studio: false,
    versions: { enabled: ['act2autochess'] },
  });
  t.after(() => host.close());

  const local = await startServer({
    port: 0, host: '127.0.0.1', quiet: true, assetIndex: false, studio: false,
    versions: { enabled: ['act2autochess'] },
    connect: `127.0.0.1:${host.port}`,
  });
  t.after(() => local.close());

  assert.equal(local.remoteHost.isActive(), true);
  assert.equal(local.remoteHost.target(), `http://127.0.0.1:${host.port}`);
  const st = await (await fetch(`${local.url}/__remote/status`)).json();
  assert.equal(st.active, true);
  assert.equal(st.targetHost, `127.0.0.1:${host.port}`);
});

test('mismatched content.vanilla proxies sim/data from host while still serving matching hashed assets locally', { timeout: 20000 }, async (t) => {
  const manifest = { ui: { same: '/assets/ui/same.png' } };
  const hostFs = await makeTempInstall(t, {
    assetsManifest: manifest,
    extraAssets: { 'assets/ui/same.png': Buffer.from('IDENTICAL-ART-BYTES') },
  });
  const localFs = await makeTempInstall(t, {
    assetsManifest: manifest,
    extraAssets: { 'assets/ui/same.png': Buffer.from('IDENTICAL-ART-BYTES') },
  });
  // Mutate host's data/config.json so host's vanilla content hash differs from local's
  const hostCfgPath = path.join(hostFs.dataDir, 'config.json');
  const hostCfg = JSON.parse(await fsp.readFile(hostCfgPath, 'utf8'));
  hostCfg._remoteTestMarker = 'host-custom-balance';
  await fsp.writeFile(hostCfgPath, JSON.stringify(hostCfg));

  const host = await startServer({
    port: 0, host: '127.0.0.1', quiet: true, studio: false,
    publicDir: hostFs.publicDir, dataDir: hostFs.dataDir, packsDir: hostFs.packsDir, pluginsDir: hostFs.pluginsDir,
    assetIndex: { cacheFile: null, delayMs: 0 },
    versions: { enabled: ['act2autochess'] },
  });
  t.after(() => host.close());
  await host.assetIndex.whenReady();
  await host.views.rebuildAll();

  const local = await startServer({
    port: 0, host: '127.0.0.1', quiet: true, studio: false,
    publicDir: localFs.publicDir, dataDir: localFs.dataDir, packsDir: localFs.packsDir, pluginsDir: localFs.pluginsDir,
    assetIndex: { cacheFile: null, delayMs: 0 },
    versions: { enabled: ['act2autochess'] },
    connect: `127.0.0.1:${host.port}`,
  });
  t.after(() => local.close());
  await local.assetIndex.whenReady();

  const st = await (await fetch(`${local.url}/__remote/status`)).json();
  assert.equal(st.compatible.content, false);

  // Gameplay data must come from host so battle sim stays deterministic with host
  const cfgRes = await fetch(`${local.url}/data/config.json`);
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.headers.get('x-sp-resource-source'), 'remote');
  const servedCfg = await cfgRes.json();
  assert.equal(servedCfg._remoteTestMarker, 'host-custom-balance');

  // Matching hashed art must STILL come from local disk!
  const servedManifest = await (await fetch(`${local.url}/data/assets.json`)).json();
  const artRes = await fetch(`${local.url}${servedManifest.ui.same}`);
  assert.equal(artRes.status, 200);
  assert.equal(artRes.headers.get('x-sp-resource-source'), 'local');
  assert.equal(await artRes.text(), 'IDENTICAL-ART-BYTES');
});

test('unhashed assets fall back to local disk when host disables assetIndex', { timeout: 20000 }, async (t) => {
  const hostFs = await makeTempInstall(t, {
    extraAssets: {
      'assets/ui/plain.png': Buffer.from('PLAIN-LOCAL'),
      'assets/ui/remote-only.png': Buffer.from('PLAIN-REMOTE'),
    },
  });
  const localFs = await makeTempInstall(t, {
    extraAssets: {
      'assets/ui/plain.png': Buffer.from('PLAIN-LOCAL'),
    },
  });

  const host = await startServer({
    port: 0, host: '127.0.0.1', quiet: true, studio: false, assetIndex: false,
    publicDir: hostFs.publicDir, dataDir: hostFs.dataDir, packsDir: hostFs.packsDir, pluginsDir: hostFs.pluginsDir,
    versions: { enabled: ['act2autochess'] },
  });
  t.after(() => host.close());

  const local = await startServer({
    port: 0, host: '127.0.0.1', quiet: true, studio: false, assetIndex: false,
    publicDir: localFs.publicDir, dataDir: localFs.dataDir, packsDir: localFs.packsDir, pluginsDir: localFs.pluginsDir,
    versions: { enabled: ['act2autochess'] },
    connect: `127.0.0.1:${host.port}`,
  });
  t.after(() => local.close());

  const hit = await fetch(`${local.url}/assets/ui/plain.png`);
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get('x-sp-resource-source'), 'local');
  assert.equal(await hit.text(), 'PLAIN-LOCAL');

  const miss = await fetch(`${local.url}/assets/ui/remote-only.png`);
  assert.equal(miss.status, 200);
  assert.equal(miss.headers.get('x-sp-resource-source'), 'remote');
  assert.equal(await miss.text(), 'PLAIN-REMOTE');
});
