// server/http/remoteHost.js — local-first remote host relay ("连接房主").
// (i18n-ignore-file: HTTP status pages and log lines only; browser UI strings live in public/js/ui/remoteHost.js)
//
// Lets a player who already deployed Stronghold Protocol locally run their own local server (http://localhost:<port>)
// and connect to a friend's host (e.g. over LAN / virtual LAN / tunnel) without modifying the host server:
//
//   * /ws is relayed bidirectionally to ws(s)://<host>/ws (with permessage-deflate on the upstream leg);
//   * /healthz, /data/assets.json, /data/local-assets.json, /data/local-fx.json, /plugins/, /vs/, /packs/, /emotes/,
//     /x/ come from the host so rooms, plugins, versions and art manifests match the host;
//   * content-hashed art / fonts / audio (/assets/~<hash16>/…, /fonts/~<hash16>/…, /media/~<hash16>/…) and plugin
//     files (/p/<id>/<hash8>/…) are verified against local disk hashes first — on a match they are served directly
//     from local disk with 0 bytes downloaded from the host; only missing or mismatched files stream from the host;
//   * /sim/, /shared/, /data.js and gameplay /data/*.json are served locally when host `content.vanilla` equals the
//     local `cs` (byte-for-byte identical), and proxied from the host otherwise to guarantee deterministic combat;
//   * control endpoints (/__remote/*) and proxying are restricted to loopback clients (127.0.0.1 / ::1, no forwarding
//     headers), preventing LAN or internet peers from hijacking the target or turning this process into an open proxy.

import http from 'node:http';
import https from 'node:https';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isIP } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { APP_VERSION, PROTOCOL_VERSION, ROOM_CODE_LEN } from '../../shared/constants.js';
import { AUDIO_EXTS, MEDIA_PREFIX } from '../../shared/media.js';
import { SCENE_MESH_ALIAS, splitHashedPath } from '../../shared/assetPaths.js';
import { csUrlPart } from '../../shared/plugins/identity.js';
import { extOf, isPackPath, isPluginId } from '../../shared/plugins/manifest.js';
import { FILE_URL_DIGITS, PLUGIN_AUDIO_EXTS, PLUGIN_FILES_URL } from '../../shared/plugins/visual.js';
import { normalizeIp } from '../net.js';
import { sameIdentity, statIdentity } from '../plugins/registry.js';
import { forwardedAddresses, isLocalHost, isLoopback } from '../studio/gate.js';
import { hash16 } from './assetIndex.js';
import { sendError, sendJson } from './common.js';
import { noopLog } from './config.js';

export const REMOTE_CONTROL_PREFIX = '/__remote/';
const DEFAULT_HOST_PORT = 3000;
const PROBE_TIMEOUT_MS = 5000;
const PROXY_TIMEOUT_MS = 30000;
const MAX_CONTROL_BODY = 4096;
const INDEX_WAIT_MS = 5000;

const CS_FILE = /^\/cs\/([0-9a-f]{16})\/([A-Za-z0-9._/-]{1,200})$/;
const FILE_HASH_RE = new RegExp(`^[0-9a-f]{${FILE_URL_DIGITS}}$`);
const ART_URL_RE = /^\/(?:assets|fonts)\/./;
const HOST_ART_MANIFESTS = new Set(['/data/assets.json', '/data/local-assets.json', '/data/local-fx.json']);
const ALWAYS_REMOTE_PREFIXES = ['/plugins/', '/vs/', '/packs/', '/x/', '/emotes/'];
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailers', 'transfer-encoding', 'upgrade',
]);
const FORWARD_REQ_HEADERS = [
  'accept', 'accept-encoding', 'accept-language', 'if-none-match',
  'if-modified-since', 'range', 'if-range', 'user-agent',
];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSpineObj = (o) => isObj(o) && typeof o.skel === 'string' && o.skel.startsWith('/') && /\.skel$/.test(o.skel);

function defaultPortOf(protocol) {
  return protocol === 'https:' ? 443 : 80;
}

function effectivePort(url) {
  return url.port ? Number(url.port) : defaultPortOf(url.protocol);
}

/**
 * Normalise a user-entered host target (`192.168.1.5`, `192.168.1.5:3000`, `http://10.0.0.2:3000/?room=ABCD`,
 * `[fd00::1]:3000`, `https://host.example`). Extracts an optional `?room=CODE` invite code.
 * @param {unknown} raw
 * @returns {{ origin: string, wsUrl: string, host: string, hostname: string, port: number, protocol: 'http:'|'https:', roomCode: string | null }}
 */
export function normalizeRemoteTarget(raw) {
  let s = String(raw ?? '').trim();
  if (!s) throw new RangeError('empty remote host');
  if (s.length > 512) throw new RangeError('remote host too long');

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if (!hasScheme) {
    // Bare IPv6 literal without brackets (e.g. `fd00::1`)
    if (isIP(s) === 6) s = `http://[${s}]:${DEFAULT_HOST_PORT}`;
    else {
      // Split authority from optional path/query before deciding whether to append :3000
      const slash = s.search(/[/?#]/);
      const authority = slash >= 0 ? s.slice(0, slash) : s;
      const tail = slash >= 0 ? s.slice(slash) : '';
      const hasPort = authority.startsWith('[')
        ? /\]:\d+$/.test(authority)
        : /:\d+$/.test(authority);
      s = `http://${authority}${hasPort ? '' : `:${DEFAULT_HOST_PORT}`}${tail}`;
    }
  }

  let parsed;
  try { parsed = new URL(s); } catch {
    throw new RangeError('invalid remote host URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RangeError('only http:// and https:// hosts are supported');
  }
  if (parsed.username || parsed.password) {
    throw new RangeError('credentials in host URL are not allowed');
  }
  if (!parsed.hostname) {
    throw new RangeError('missing hostname');
  }
  const port = effectivePort(parsed);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError('invalid port');
  }

  let roomCode = null;
  const rawRoom = parsed.searchParams.get('room');
  if (rawRoom) {
    const code = rawRoom.trim().toUpperCase();
    if (/^[A-Z0-9]+$/.test(code) && code.length >= ROOM_CODE_LEN && code.length <= ROOM_CODE_LEN + 2) {
      roomCode = code;
    }
  }

  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return {
    origin: parsed.origin,
    wsUrl: `${wsProto}//${parsed.host}/ws`,
    host: parsed.host,
    hostname: parsed.hostname,
    port,
    protocol: parsed.protocol,
    roomCode,
  };
}

/** Does `target` point back at this server's own loopback port (which would create an infinite proxy loop)? */
export function isSelfTarget(target, listenPort) {
  if (!target || !Number.isInteger(listenPort) || listenPort <= 0) return false;
  if (target.port !== listenPort) return false;
  const host = String(target.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0' || host === '::') return true;
  const norm = normalizeIp(host);
  return !!norm && isLoopback(norm);
}

/** Unhashed relative path under public/ from a manifest URL, or null. */
function plainRelOf(url) {
  if (typeof url !== 'string' || !ART_URL_RE.test(url) || /[?#]/.test(url)) return null;
  let decoded;
  try { decoded = decodeURIComponent(url); } catch { return null; }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const plain = splitHashedPath(decoded).path;
  const segs = plain.slice(1).split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return null;
  return segs.join('/');
}

function spineUrlsOf(o) {
  const out = [o.skel];
  if (typeof o.atlas === 'string' && o.atlas) out.push(o.atlas);
  const pages = Array.isArray(o.textures) ? o.textures.filter((u) => typeof u === 'string' && u) : [];
  out.push(...(pages.length ? pages : [o.skel.replace(/\.skel$/, '.png')]));
  return out;
}

/**
 * Extract Spine model member rel-path lists from a remote host's `assets.json` or `local-assets.json`
 * so local Spine files can still match the host's model hash even when the local manifest lacks that entry.
 * @param {any} doc
 * @param {'assets.json'|'local-assets.json'} name
 * @returns {string[][]}
 */
export function extractSpineModels(doc, name) {
  const models = [];
  const pushUrls = (urls) => {
    const rels = urls.map(plainRelOf);
    if (rels.length && rels.every(Boolean)) models.push(rels);
  };
  const walk = (v) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (isSpineObj(v)) { pushUrls(spineUrlsOf(v)); return; }
    for (const x of Object.values(v)) walk(x);
  };
  if (name === 'local-assets.json' && isObj(doc) && isObj(doc.groups)) {
    for (const [g, entries] of Object.entries(doc.groups)) {
      if (g.startsWith('spine/') && isObj(entries)) {
        const names = Object.keys(entries).filter((n) => isObj(entries[n]) && typeof entries[n].path === 'string').sort();
        const [, kind, id, face] = g.split('/');
        const operator = kind === 'char' ? doc.chars?.[id]?.spine?.[face] : null;
        const urls = isSpineObj(operator) ? spineUrlsOf(operator) : names.map((n) => entries[n].path);
        if (urls.length) pushUrls(urls);
      } else {
        walk(entries);
      }
    }
    walk({ ...doc, groups: null });
    return models;
  }
  walk(doc);
  return models;
}

/** Strict loopback gate: only this machine, no forwarding headers, local Host header. */
export function isLoopbackRequest(req) {
  const peer = normalizeIp(req?.socket?.remoteAddress);
  if (!peer || !isLoopback(peer)) return false;
  if (forwardedAddresses(req?.headers).length > 0) return false;
  if (!isLocalHost(req?.headers?.host)) return false;
  return true;
}

/** CSRF guard for POST control endpoints (same pattern as server/studio/gate.js). */
function isControlMutationAllowed(req) {
  if (!isLoopbackRequest(req)) return false;
  const h = req.headers || {};
  if (h['x-sp-remote'] !== '1') return false;
  const site = h['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const origin = h.origin;
  if (origin === undefined) return true;
  try { return new URL(String(origin)).host.toLowerCase() === String(h.host || '').toLowerCase(); } catch { return false; }
}

/** Read a small UTF-8 request body up to `maxBytes`. */
function readBody(req, maxBytes = MAX_CONTROL_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Safe WS close code (RFC 6455 forbids passing 1005/1006/1015 to ws.close). */
function safeCloseCode(code) {
  if (!Number.isInteger(code)) return 1000;
  if (code === 1005 || code === 1006 || code === 1015) return 1000;
  if (code < 1000 || code >= 5000) return 1000;
  return code;
}

/** Minimal floating disconnect bar injected ONLY when index.html is proxied from a mismatched-version host. */
const FALLBACK_BAR_JS = `// Local remote-host fallback disconnect bar (same-origin)
(function () {
  if (document.getElementById('sp-remote-bar')) return;
  fetch('/__remote/status', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (st) {
    if (!st || !st.active) return;
    var bar = document.createElement('div');
    bar.id = 'sp-remote-bar';
    bar.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;display:flex;align-items:center;gap:8px;padding:6px 10px;background:rgba(10,15,14,.92);border:1px solid #4ed8af;color:#e6f4ef;font:12px/1.4 system-ui,sans-serif;border-radius:4px;box-shadow:0 4px 16px rgba(0,0,0,.45)';
    var label = document.createElement('span');
    label.textContent = 'Remote: ' + (st.targetHost || st.target || '');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Disconnect';
    btn.style.cssText = 'padding:2px 8px;background:#4ed8af;color:#08100e;border:0;border-radius:2px;font:inherit;font-weight:600;cursor:pointer';
    btn.onclick = function () {
      btn.disabled = true;
      fetch('/__remote/disconnect', { method: 'POST', headers: { 'X-SP-Remote': '1' } })
        .finally(function () { location.href = '/'; });
    };
    bar.appendChild(label);
    bar.appendChild(btn);
    document.body.appendChild(bar);
  }).catch(function () {});
})();
`;

/**
 * Create the local-first remote host relay.
 * @param {{
 *   publicDir: string, dataDir: string, sharedDir: string, simDir: string,
 *   serveStatic: (req: any, res: any, rawPath: string, query: string) => Promise<void>,
 *   assetIndex?: ReturnType<typeof import('./assetIndex.js').createAssetIndex> | null,
 *   content?: { cs: string } | null,
 *   visual?: ReturnType<typeof import('../plugins/visualSet.js').createVisualSets> | null,
 *   versions?: { file: (cs16: string, rel: string) => any, servedDirs: () => string[] } | null,
 *   getListenPort?: () => number | null,
 *   fetch?: typeof fetch,
 *   log?: object,
 * }} deps
 */
export function createRemoteHost({
  publicDir, dataDir, sharedDir, simDir, serveStatic,
  assetIndex = null, content = null, visual = null, versions = null,
  getListenPort = () => null, fetch: fetchImpl = globalThis.fetch, log = noopLog,
}) {
  const pubRoot = path.resolve(publicDir);
  const dataRoot = path.resolve(dataDir);
  const sharedRoot = path.resolve(sharedDir);
  const simRoot = path.resolve(simDir);

  /** @type {ReturnType<typeof normalizeRemoteTarget> | null} */
  let target = null;
  /** @type {{ version?: number, app?: string, build?: string, content?: { vanilla?: string, plugins?: number, notices?: boolean }, versions?: any } | null} */
  let hostInfo = null;
  /** @type {Map<string, Set<string[]>>} lower-case rel → remote Spine model member lists */
  let remoteModelsByRel = new Map();
  /** @type {Map<string, { size: number, mtimeMs: number, hash: string }>} on-demand hash fallback when assetIndex is absent/stale */
  const onDemandHashes = new Map();
  /** @type {Set<{ client: WebSocket, upstream: WebSocket }>} */
  const wsPairs = new Set();
  const relayWss = new WebSocketServer({ noServer: true, clientTracking: false });

  const stats = { localHits: 0, localBytes: 0, remoteHits: 0, remoteBytes: 0, wsTotal: 0 };

  function resetStats() {
    stats.localHits = 0;
    stats.localBytes = 0;
    stats.remoteHits = 0;
    stats.remoteBytes = 0;
  }

  function closeAllWs(code = 1001, reason = 'remote host changed') {
    for (const pair of [...wsPairs]) {
      wsPairs.delete(pair);
      try { pair.client.close(safeCloseCode(code), reason); } catch { try { pair.client.terminate(); } catch { /* ignore */ } }
      try { pair.upstream.close(safeCloseCode(code), reason); } catch { try { pair.upstream.terminate(); } catch { /* ignore */ } }
    }
  }

  function compatibility() {
    const protocol = !hostInfo || hostInfo.version === PROTOCOL_VERSION;
    const app = !hostInfo || !hostInfo.app || hostInfo.app === APP_VERSION;
    const sameContent = !!(hostInfo?.content?.vanilla && content?.cs && hostInfo.content.vanilla === content.cs);
    return { protocol, app, content: sameContent };
  }

  function snapshot() {
    return {
      available: true,
      active: !!target,
      target: target?.origin || null,
      targetHost: target?.host || null,
      hostInfo: hostInfo ? {
        version: hostInfo.version ?? null,
        app: hostInfo.app ?? null,
        build: hostInfo.build ?? null,
        content: hostInfo.content ?? null,
      } : null,
      local: {
        version: PROTOCOL_VERSION,
        app: APP_VERSION,
        content: content?.cs || null,
      },
      compatible: compatibility(),
      stats: {
        localHits: stats.localHits,
        localBytes: stats.localBytes,
        remoteHits: stats.remoteHits,
        remoteBytes: stats.remoteBytes,
        wsActive: wsPairs.size,
        wsTotal: stats.wsTotal,
      },
    };
  }

  /** Probe `<origin>/healthz` with timeout. */
  async function probeHost(origin) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => { try { ctrl?.abort(); } catch { /* ignore */ } }, PROBE_TIMEOUT_MS);
    timer.unref?.();
    try {
      const res = await fetchImpl(`${origin}/healthz`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: ctrl?.signal,
      });
      if (!res || !res.ok) {
        throw Object.assign(new Error(`HTTP ${res ? res.status : '???'}`), { code: 'HOST_HTTP', status: res?.status || 502 });
      }
      const body = await res.json();
      if (!body || body.ok !== true || !Number.isFinite(body.version)) {
        throw Object.assign(new Error('not a Stronghold Protocol server'), { code: 'NOT_SP_HOST' });
      }
      return body;
    } catch (e) {
      if (e?.code === 'HOST_HTTP' || e?.code === 'NOT_SP_HOST') throw e;
      if (e?.name === 'AbortError') throw Object.assign(new Error('timeout'), { code: 'HOST_TIMEOUT' });
      throw Object.assign(new Error(e?.message || 'unreachable'), { code: 'HOST_UNREACHABLE', cause: e });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Connect to a remote host after probing its `/healthz`. */
  async function connect(rawTarget, { skipProbe = false } = {}) {
    const next = normalizeRemoteTarget(rawTarget);
    const listenPort = getListenPort?.();
    if (isSelfTarget(next, listenPort)) {
      throw Object.assign(new RangeError('cannot connect to this local server itself'), { code: 'SELF_TARGET' });
    }
    const info = skipProbe ? null : await probeHost(next.origin);
    closeAllWs(1000, 'switching host');
    target = next;
    hostInfo = info;
    remoteModelsByRel = new Map();
    resetStats();
    // Kick off local asset hashing right away if still waiting on the startup delay.
    if (assetIndex && !assetIndex.ready) void assetIndex.refresh();
    log.info?.(`[remote] connected to ${next.origin}${info?.app ? ` (v${info.app})` : ''}`);
    return { ...snapshot(), roomCode: next.roomCode };
  }

  /** Disconnect and return to serving locally. */
  function disconnect() {
    const prev = target?.origin;
    target = null;
    hostInfo = null;
    remoteModelsByRel = new Map();
    resetStats();
    closeAllWs(1000, 'disconnected from remote host');
    if (prev) log.info?.(`[remote] disconnected from ${prev}`);
    return snapshot();
  }

  function registerRemoteModels(doc, name) {
    try {
      const models = extractSpineModels(doc, name);
      for (const list of models) {
        for (const rel of list) {
          const key = rel.toLowerCase();
          let set = remoteModelsByRel.get(key);
          if (!set) remoteModelsByRel.set(key, (set = new Set()));
          set.add(list);
        }
      }
    } catch { /* non-fatal: local assetIndex models still apply */ }
  }

  /** Ensure assetIndex has finished its initial build (bounded wait). */
  async function ensureIndexReady() {
    if (!assetIndex || assetIndex.ready) return;
    void assetIndex.refresh();
    await Promise.race([
      assetIndex.whenReady(),
      new Promise((resolve) => { const t = setTimeout(resolve, INDEX_WAIT_MS); t.unref?.(); }),
    ]);
  }

  /** Local file content hash (16 hex chars), using assetIndex first then an on-demand file hash cache. */
  async function localHashOf(rel, absPath, stat) {
    if (assetIndex) {
      const h = assetIndex.hashOf(rel, stat);
      if (h) return h;
    }
    const cached = onDemandHashes.get(absPath);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.hash;
    try {
      const buf = await fsp.readFile(absPath);
      const h = hash16(buf);
      if (onDemandHashes.size > 4096) onDemandHashes.clear();
      onDemandHashes.set(absPath, { size: stat.size, mtimeMs: stat.mtimeMs, hash: h });
      return h;
    } catch {
      return null;
    }
  }

  /** Check whether `rel` belongs to a host-declared Spine model whose local members combine to `urlHash`. */
  async function matchesRemoteModel(rel, urlHash) {
    const lists = remoteModelsByRel.get(rel.toLowerCase());
    if (!lists || !lists.size) return false;
    for (const members of lists) {
      const hashes = [];
      let allFound = true;
      for (const memberRel of members) {
        const abs = safeJoin(pubRoot, memberRel.split('/'));
        if (!abs) { allFound = false; break; }
        const st = await fsp.stat(abs).catch(() => null);
        if (!st?.isFile()) { allFound = false; break; }
        const h = await localHashOf(memberRel, abs, st);
        if (!h) { allFound = false; break; }
        hashes.push(h);
      }
      if (allFound && hash16(hashes.join('\n')) === urlHash) return true;
    }
    return false;
  }

  /** Safely resolve segments inside `baseDir` (no traversal, no dotfiles). */
  function safeJoin(baseDir, segments) {
    if (!segments.length || segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) return null;
    const abs = path.join(baseDir, ...segments);
    if (abs !== baseDir && !abs.startsWith(baseDir + path.sep)) return null;
    return abs;
  }

  /** Resolve a `/media/<rest>` unhashed path to a local audio file `{ absPath, stat, rel }`, or null. */
  async function resolveLocalMedia(rest) {
    const root = path.join(pubRoot, 'assets', 'audio');
    const segments = String(rest || '').split('/').filter((s) => s.length > 0);
    if (!segments.length || rest.endsWith('/')) return null;
    if (segments.some((s) => s === '..' || s === '.' || s.startsWith('.') || s.endsWith('.'))) return null;
    const last = segments[segments.length - 1];
    const given = path.extname(last).toLowerCase();
    const wanted = AUDIO_EXTS.includes(given) ? given : '';
    const stem = wanted ? last.slice(0, -wanted.length) : last;
    if (!stem || stem.startsWith('.')) return null;
    const dir = path.join(root, ...segments.slice(0, -1));
    if (dir !== root && !dir.startsWith(root + path.sep)) return null;
    const order = wanted ? [wanted, ...AUDIO_EXTS.filter((e) => e !== wanted)] : AUDIO_EXTS;
    for (const ext of order) {
      const absPath = path.join(dir, stem + ext);
      if (!absPath.startsWith(root + path.sep)) continue;
      const stat = await fsp.stat(absPath).catch(() => null);
      if (stat?.isFile()) {
        return { absPath, stat, rel: ['assets', 'audio', ...segments.slice(0, -1), stem + ext].join('/') };
      }
    }
    return null;
  }

  /** Resolve a `/assets/...` or `/fonts/...` unhashed path to `{ absPath, stat, rel }`, or null. */
  async function resolveLocalPublicFile(plainPath) {
    const segments = plainPath.slice(1).split('/').filter((s) => s.length > 0);
    const absPath = safeJoin(pubRoot, segments);
    if (!absPath) return null;
    const stat = await fsp.stat(absPath).catch(() => null);
    if (!stat?.isFile()) return null;
    return { absPath, stat, rel: segments.join('/') };
  }

  /** Serve locally via `serveStatic` while tagging source & updating local hit stats. */
  async function serveLocal(req, res, rawPath, query, estimatedBytes = 0) {
    res.setHeader('X-SP-Resource-Source', 'local');
    stats.localHits++;
    if (req.method !== 'HEAD' && estimatedBytes > 0) stats.localBytes += estimatedBytes;
    await serveStatic(req, res, rawPath, query);
  }

  /** Stream an HTTP GET/HEAD response from the remote host. */
  function proxyStream(req, res, rawPath, query, { keepCsp = false, injectBar = false } = {}) {
    return new Promise((resolve) => {
      if (!target) {
        sendError(req, res, 502, '未连接房主 · Not connected to remote host');
        resolve();
        return;
      }
      const mod = target.protocol === 'https:' ? https : http;
      const reqPath = query ? `${rawPath}?${query}` : rawPath;
      /** @type {Record<string, string | string[]>} */
      const headers = { host: target.host };
      for (const name of FORWARD_REQ_HEADERS) {
        const v = req.headers[name];
        if (v !== undefined) headers[name] = v;
      }
      // If we need to inject the fallback disconnect bar into proxied HTML, ask for uncompressed HTML.
      if (injectBar) headers['accept-encoding'] = 'identity';

      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };

      const upstreamReq = mod.request({
        protocol: target.protocol,
        hostname: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port,
        path: reqPath,
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        timeout: PROXY_TIMEOUT_MS,
      }, (upstreamRes) => {
        const status = upstreamRes.statusCode || 502;
        const outHeaders = {};
        for (const [k, v] of Object.entries(upstreamRes.headers)) {
          const lower = k.toLowerCase();
          if (HOP_BY_HOP.has(lower) || v === undefined) continue;
          if (lower === 'content-security-policy' && !keepCsp) continue;
          if (lower === 'x-content-type-options' || lower === 'referrer-policy') continue;
          outHeaders[k] = v;
        }
        outHeaders['X-SP-Resource-Source'] = 'remote';

        if (injectBar && status === 200 && req.method !== 'HEAD'
          && /text\/html/i.test(String(outHeaders['content-type'] || ''))
          && !outHeaders['content-encoding']) {
          const chunks = [];
          upstreamRes.on('data', (c) => chunks.push(c));
          upstreamRes.on('end', () => {
            let html = Buffer.concat(chunks).toString('utf8');
            const tag = '<script src="/__remote/bar.js" defer></script>';
            if (html.includes('</body>')) html = html.replace('</body>', `${tag}</body>`);
            else html += tag;
            const body = Buffer.from(html, 'utf8');
            delete outHeaders['content-length'];
            outHeaders['Content-Length'] = body.length;
            stats.remoteHits++;
            stats.remoteBytes += body.length;
            if (!res.headersSent) res.writeHead(status, outHeaders);
            res.end(body);
            done();
          });
          upstreamRes.on('error', () => {
            if (!res.headersSent) sendError(req, res, 502, '房主连接中断 · Remote host error');
            else res.destroy();
            done();
          });
          return;
        }

        if (status !== 304) stats.remoteHits++;
        if (!res.headersSent) res.writeHead(status, outHeaders);
        if (req.method === 'HEAD') {
          upstreamRes.resume();
          res.end();
          done();
          return;
        }
        upstreamRes.on('data', (chunk) => { stats.remoteBytes += chunk.length; });
        upstreamRes.pipe(res);
        upstreamRes.on('end', done);
        upstreamRes.on('error', () => { res.destroy(); done(); });
      });

      upstreamReq.on('timeout', () => { upstreamReq.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })); });
      upstreamReq.on('error', (err) => {
        log.debug?.('[remote] proxy error', reqPath, err?.code || err?.message);
        if (!res.headersSent) sendError(req, res, 502, '无法连接房主 · Remote host unavailable', target?.host || '');
        else res.destroy();
        done();
      });
      res.on('close', () => { if (!res.writableEnded) upstreamReq.destroy(); });
      upstreamReq.end();
    });
  }

  /** Fetch host JSON manifest (assets.json / local-assets.json), harvest Spine models, and forward to browser. */
  async function proxyArtManifest(req, res, rawPath, query) {
    if (!target) { sendError(req, res, 502, '未连接房主 · Not connected'); return; }
    const url = `${target.origin}${rawPath}${query ? `?${query}` : ''}`;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => { try { ctrl?.abort(); } catch { /* ignore */ } }, PROXY_TIMEOUT_MS);
    timer.unref?.();
    try {
      const upstream = await fetchImpl(url, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: { accept: 'application/json' },
        signal: ctrl?.signal,
      });
      const text = req.method === 'HEAD' ? '' : await upstream.text();
      if (upstream.ok && text) {
        try {
          const name = rawPath === '/data/local-assets.json' ? 'local-assets.json' : 'assets.json';
          registerRemoteModels(JSON.parse(text), name);
        } catch { /* invalid JSON is still passed through */ }
      }
      const buf = Buffer.from(text, 'utf8');
      stats.remoteHits++;
      if (req.method !== 'HEAD') stats.remoteBytes += buf.length;
      const outHeaders = {
        'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
        'Cache-Control': upstream.headers.get('cache-control') || 'no-cache',
        'X-SP-Resource-Source': 'remote',
      };
      const etag = upstream.headers.get('etag');
      if (etag) outHeaders.ETag = etag;
      if (req.method !== 'HEAD') outHeaders['Content-Length'] = buf.length;
      res.writeHead(upstream.status, outHeaders);
      res.end(req.method === 'HEAD' ? undefined : buf);
    } catch (e) {
      log.debug?.('[remote] manifest fetch failed', rawPath, e?.message || e);
      sendError(req, res, 502, '无法读取房主资源清单 · Remote manifest unavailable');
    } finally {
      clearTimeout(timer);
    }
  }

  /** Proxy `/healthz` from the host and keep cached `hostInfo` fresh. */
  async function proxyHealthz(req, res) {
    if (!target) { sendJson(req, res, 502, { ok: false, error: 'not connected' }); return; }
    try {
      const body = await probeHost(target.origin);
      hostInfo = body;
      res.setHeader('X-SP-Resource-Source', 'remote');
      sendJson(req, res, 200, body);
    } catch (e) {
      sendJson(req, res, 502, { ok: false, error: e?.code || 'HOST_UNREACHABLE' });
    }
  }

  /** Check whether a cosmetic/UI plugin file `/p/<id>/<hash8>/<path>` exists locally with the exact same hash. */
  async function matchLocalPluginFile(decoded) {
    if (!visual) return null;
    const [id, hash, ...segments] = decoded.slice(PLUGIN_FILES_URL.length).split('/');
    const rel = segments.join('/');
    const ok = isPluginId(id) && FILE_HASH_RE.test(hash || '') && segments.length > 0 && isPackPath(rel)
      && !segments.some((x) => x === '' || x === '.' || x === '..' || x.startsWith('.'));
    if (!ok) return null;
    let f = visual.file(id, rel);
    if (!f && !extOf(rel)) {
      const found = PLUGIN_AUDIO_EXTS.map((e) => visual.file(id, rel + e)).filter(Boolean);
      f = found.find((x) => x.urlHashes.has(hash)) || null;
    }
    if (!f || !f.urlHashes.has(hash)) return null;
    const st = await fsp.lstat(f.abs).catch(() => null);
    const real = st && st.isFile() ? await fsp.realpath(f.abs).catch(() => null) : null;
    if (!st || !st.isFile() || !real || real !== f.real) return null;
    if (!sameIdentity(statIdentity(st), f)) return null;
    return st;
  }

  /** Control API handler (`/__remote/*`). */
  async function handleControl(req, res, rawPath) {
    if (!isLoopbackRequest(req)) {
      sendError(req, res, 404, '页面不存在 · Not found');
      return;
    }
    if (rawPath === `${REMOTE_CONTROL_PREFIX}status` && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(req, res, 200, snapshot());
      return;
    }
    if (rawPath === `${REMOTE_CONTROL_PREFIX}bar.js` && (req.method === 'GET' || req.method === 'HEAD')) {
      const body = Buffer.from(FALLBACK_BAR_JS, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': body.length,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if (rawPath === `${REMOTE_CONTROL_PREFIX}connect` && req.method === 'POST') {
      if (!isControlMutationAllowed(req)) {
        sendJson(req, res, 403, { ok: false, code: 'FORBIDDEN' });
        return;
      }
      let payload;
      try {
        const text = await readBody(req);
        payload = text ? JSON.parse(text) : {};
      } catch (e) {
        sendJson(req, res, e?.status || 400, { ok: false, code: 'BAD_BODY' });
        return;
      }
      try {
        const result = await connect(payload?.target);
        sendJson(req, res, 200, { ok: true, ...result });
      } catch (e) {
        const code = e?.code || (e instanceof RangeError ? 'INVALID_TARGET' : 'CONNECT_FAILED');
        const status = code === 'INVALID_TARGET' || code === 'SELF_TARGET' ? 400 : 502;
        sendJson(req, res, status, { ok: false, code, error: e?.message || code });
      }
      return;
    }
    if (rawPath === `${REMOTE_CONTROL_PREFIX}disconnect` && req.method === 'POST') {
      if (!isControlMutationAllowed(req)) {
        sendJson(req, res, 403, { ok: false, code: 'FORBIDDEN' });
        return;
      }
      sendJson(req, res, 200, { ok: true, ...disconnect() });
      return;
    }
    if (rawPath.startsWith(REMOTE_CONTROL_PREFIX)) {
      res.setHeader('Allow', 'GET, HEAD, POST');
      sendError(req, res, 405, '不支持的请求方法 · Method not allowed');
    }
  }

  /** Main HTTP handler when connected to a remote host. */
  async function handleHttp(req, res, rawPath, query) {
    if (!isLoopbackRequest(req)) {
      sendError(req, res, 403, '仅限本机访问远端代理 · Localhost only while connected to a remote host');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendError(req, res, 405, '不支持的请求方法 · Method not allowed');
      return;
    }
    let decoded;
    try { decoded = decodeURIComponent(rawPath); } catch {
      sendError(req, res, 400, '请求地址无效 · Bad request');
      return;
    }
    if (!decoded.startsWith('/') || decoded.includes('\0') || decoded.includes('\\')) {
      sendError(req, res, 400, '请求地址无效 · Bad request');
      return;
    }

    // 1. Host health
    if (decoded === '/healthz') {
      await proxyHealthz(req, res);
      return;
    }

    // 2. Host art manifests (always from host so browser knows the host's art & hashes)
    if (HOST_ART_MANIFESTS.has(decoded)) {
      if (decoded === '/data/local-fx.json') await proxyStream(req, res, rawPath, query);
      else await proxyArtManifest(req, res, rawPath, query);
      return;
    }

    // 3. Content-hashed assets / fonts / audio (exact SHA-256 verification against local disk!)
    const hashed = splitHashedPath(decoded);
    const plainPath = hashed.path.replace(SCENE_MESH_ALIAS, '$1.bin');
    if (hashed.hash) {
      await ensureIndexReady();
      const local = plainPath.startsWith(MEDIA_PREFIX)
        ? await resolveLocalMedia(plainPath.slice(MEDIA_PREFIX.length))
        : await resolveLocalPublicFile(plainPath);
      if (local) {
        let ok = !!assetIndex?.urlHashOk(local.rel, local.stat, hashed.hash);
        if (!ok) ok = (await localHashOf(local.rel, local.absPath, local.stat)) === hashed.hash;
        if (!ok) ok = await matchesRemoteModel(local.rel, hashed.hash);
        if (ok) {
          await serveLocal(req, res, rawPath, query, local.stat.size);
          return;
        }
      }
      await proxyStream(req, res, rawPath, query);
      return;
    }

    // 4. Cosmetic & UI plugin files (/p/<id>/<hash8>/…)
    if (decoded.startsWith(PLUGIN_FILES_URL)) {
      const st = await matchLocalPluginFile(decoded);
      if (st) {
        await serveLocal(req, res, rawPath, query, st.size);
        return;
      }
      await proxyStream(req, res, rawPath, query, { keepCsp: true });
      return;
    }

    // 5. Always-remote host metadata & plugin APIs
    if (ALWAYS_REMOTE_PREFIXES.some((p) => decoded.startsWith(p))) {
      await proxyStream(req, res, rawPath, query);
      return;
    }

    // 6. Unhashed art / fonts / audio / icons (local-first if present on disk)
    if (plainPath.startsWith(MEDIA_PREFIX)) {
      const local = await resolveLocalMedia(plainPath.slice(MEDIA_PREFIX.length));
      if (local) { await serveLocal(req, res, rawPath, query, local.stat.size); return; }
      await proxyStream(req, res, rawPath, query);
      return;
    }
    if (plainPath.startsWith('/assets/') || plainPath.startsWith('/fonts/') || plainPath.startsWith('/icons/')) {
      const local = await resolveLocalPublicFile(plainPath);
      if (local) { await serveLocal(req, res, rawPath, query, local.stat.size); return; }
      await proxyStream(req, res, rawPath, query);
      return;
    }

    const compat = compatibility();

    // 7. Content sets (/cs/<cs16>/…)
    if (decoded.startsWith('/cs/')) {
      if (content && decoded === `/cs/${csUrlPart(content.cs)}/index.json`) {
        await serveLocal(req, res, rawPath, query, 0);
        return;
      }
      const m = CS_FILE.exec(decoded);
      const safe = !!m && !m[2].split('/').some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.'));
      if (safe && m[2] !== 'index.json' && versions) {
        const f = versions.file(m[1], m[2]);
        if (f) { await serveLocal(req, res, rawPath, query, f.body?.length || 0); return; }
      }
      await proxyStream(req, res, rawPath, query);
      return;
    }

    // 8. Official version data (/data/versions/<slug>/…)
    if (decoded.startsWith('/data/versions/')) {
      const segs = decoded.slice('/data/'.length).split('/').filter(Boolean);
      const abs = safeJoin(dataRoot, segs);
      const st = abs ? await fsp.stat(abs).catch(() => null) : null;
      if (st?.isFile()) {
        const vMatch = /(?:^|&)v=([0-9a-f]{8})(?:&|$)/i.exec(query || '');
        if (vMatch) {
          const h = await localHashOf(`data/${segs.join('/')}`, abs, st);
          if (h && h.startsWith(vMatch[1].toLowerCase())) {
            await serveLocal(req, res, rawPath, query, st.size);
            return;
          }
        } else if (compat.content) {
          await serveLocal(req, res, rawPath, query, st.size);
          return;
        }
      }
      await proxyStream(req, res, rawPath, query);
      return;
    }

    // 9. Deterministic gameplay data, simulation & shared code
    if (decoded === '/data.js' || decoded.startsWith('/sim/') || decoded.startsWith('/shared/') || decoded.startsWith('/data/')) {
      if (compat.content) {
        if (decoded === '/data.js') { await serveLocal(req, res, rawPath, query, 256); return; }
        const base = decoded.startsWith('/sim/') ? simRoot : decoded.startsWith('/shared/') ? sharedRoot : dataRoot;
        const prefix = decoded.startsWith('/sim/') ? '/sim/' : decoded.startsWith('/shared/') ? '/shared/' : '/data/';
        const abs = safeJoin(base, decoded.slice(prefix.length).split('/').filter(Boolean));
        const st = abs ? await fsp.stat(abs).catch(() => null) : null;
        if (st?.isFile()) { await serveLocal(req, res, rawPath, query, st.size); return; }
      }
      await proxyStream(req, res, rawPath, query);
      return;
    }

    // 10. Browser UI shell & static assets (/, /index.html, /js/*, /css/*, /vendor/*, /i18n/*, /sw.js, /manifest.json)
    if (compat.protocol && compat.app) {
      if (decoded === '/' || decoded === '/index.html') {
        const st = await fsp.stat(path.join(pubRoot, 'index.html')).catch(() => null);
        if (st?.isFile()) { await serveLocal(req, res, rawPath, query, st.size); return; }
      } else if (decoded === '/CHANGELOG.md') {
        const st = await fsp.stat(path.resolve(pubRoot, '..', 'CHANGELOG.md')).catch(() => null);
        if (st?.isFile()) { await serveLocal(req, res, rawPath, query, st.size); return; }
      } else {
        const local = await resolveLocalPublicFile(decoded);
        if (local) { await serveLocal(req, res, rawPath, query, local.stat.size); return; }
      }
    }
    const isIndex = decoded === '/' || decoded === '/index.html';
    await proxyStream(req, res, rawPath, query, { injectBar: isIndex && !(compat.protocol && compat.app) });
  }

  /** Relay `/ws` WebSocket upgrade from local browser to remote host `/ws`. */
  function handleUpgrade(req, socket, head) {
    if (!target || !isLoopbackRequest(req)) {
      try { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); } catch { socket.destroy(); }
      return;
    }
    const wsUrl = target.wsUrl;
    relayWss.handleUpgrade(req, socket, head, (clientWs) => {
      const upstreamWs = new WebSocket(wsUrl, {
        perMessageDeflate: true,
        handshakeTimeout: PROBE_TIMEOUT_MS,
      });
      const pair = { client: clientWs, upstream: upstreamWs };
      wsPairs.add(pair);
      stats.wsTotal++;

      /** @type {{ data: any, isBinary: boolean }[]} */
      const queued = [];
      let closed = false;

      const teardown = (fromUpstream, code, reason) => {
        if (closed) return;
        closed = true;
        wsPairs.delete(pair);
        const textReason = typeof reason === 'string' ? reason : Buffer.isBuffer(reason) ? reason.toString('utf8').slice(0, 120) : '';
        const other = fromUpstream ? clientWs : upstreamWs;
        if (other.readyState === WebSocket.OPEN || other.readyState === WebSocket.CONNECTING) {
          try { other.close(safeCloseCode(code), textReason); } catch { try { other.terminate(); } catch { /* ignore */ } }
        }
      };

      upstreamWs.on('open', () => {
        for (const msg of queued.splice(0)) {
          if (upstreamWs.readyState === WebSocket.OPEN) {
            try { upstreamWs.send(msg.data, { binary: msg.isBinary }); } catch { /* handled by close/error */ }
          }
        }
      });

      clientWs.on('message', (data, isBinary) => {
        if (upstreamWs.readyState === WebSocket.OPEN) {
          try { upstreamWs.send(data, { binary: isBinary }); } catch { teardown(false, 1011, 'upstream send failed'); }
        } else if (upstreamWs.readyState === WebSocket.CONNECTING && queued.length < 64) {
          queued.push({ data, isBinary });
        }
      });

      upstreamWs.on('message', (data, isBinary) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          try { clientWs.send(data, { binary: isBinary }); } catch { teardown(true, 1011, 'client send failed'); }
        }
      });

      clientWs.on('close', (code, reason) => teardown(false, code, reason));
      upstreamWs.on('close', (code, reason) => teardown(true, code, reason));
      clientWs.on('error', () => teardown(false, 1011, 'client socket error'));
      upstreamWs.on('error', (err) => {
        log.debug?.('[remote] upstream ws error', wsUrl, err?.code || err?.message);
        teardown(true, 1011, 'remote host unreachable');
      });
    });
  }

  return {
    isActive: () => !!target,
    target: () => target?.origin || null,
    targetHost: () => target?.host || null,
    handlesControl: (rawPath) => typeof rawPath === 'string' && rawPath.startsWith(REMOTE_CONTROL_PREFIX),
    handleControl,
    handleHttp,
    handleUpgrade,
    connect,
    disconnect,
    status: snapshot,
    close() {
      closeAllWs(1001, 'shutdown');
      try { relayWss.close(); } catch { /* ignore */ }
    },
  };
}
