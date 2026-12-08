// server/http/replayContent.js — on-demand read-only content set synthesis for battle replay.
//
// Allows the replay viewer to check whether the server has the gameplay plugins recorded in a replay,
// synthesize the matching read-only content set into `contents` (so `/cs/<cs16>/...` can be fetched
// and verified without modifying any room or lobby plugin settings), and report missing/mismatched plugins.

import { DEFAULT_VERSION, versionById } from '../../shared/versions.js';
import { csUrlPart, isContentHash } from '../../shared/plugins/identity.js';
import { sendJson, sendError } from './common.js';

const MAX_BODY_BYTES = 32 * 1024;
const MAX_PLUGINS = 32;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Parse plugin specs from `["id@ver", "id", { id, version?, settings? }]`. */
function parsePluginSpecs(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_PLUGINS) break;
    let id = null;
    let version = null;
    let settings = null;
    if (typeof item === 'string') {
      const at = item.indexOf('@');
      if (at > 0) {
        id = item.slice(0, at).trim();
        version = item.slice(at + 1).trim() || null;
      } else {
        id = item.trim();
      }
    } else if (isObj(item) && typeof item.id === 'string') {
      id = item.id.trim();
      version = typeof item.version === 'string' && item.version.trim() ? item.version.trim() : null;
      if (isObj(item.settings)) settings = item.settings;
    }
    if (!id || !PLUGIN_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, version, settings });
  }
  return out;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('invalid json'), { status: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

/**
 * Create the `/api/replay/content-set` handler.
 * @param {{ registry: { plugin: (id: string) => any } | null, contents: ReturnType<typeof import('../plugins/contentSets.js').createContentSets> | null }} deps
 */
export function createReplayContentHandler({ registry = null, contents = null } = {}) {
  return {
    handles(rawPath) {
      return rawPath === '/api/replay/content-set';
    },
    async handle(req, res) {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        sendError(res, 405, '不支持的请求方法 · Method not allowed');
        return;
      }
      if (!registry || !contents) {
        sendJson(req, res, 200, { ok: false, reason: 'unavailable', missing: [], mismatched: [], cs: null, matched: false });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendError(req, res, err?.status || 400, err?.message || 'Bad request');
        return;
      }
      if (!isObj(body)) {
        sendError(req, res, 400, 'Bad request');
        return;
      }

      const expectedCs = isContentHash(body.expectedCs) ? body.expectedCs : null;
      const specs = parsePluginSpecs(body.plugins);
      if (expectedCs && contents.file(csUrlPart(expectedCs), 'index.json')) {
        const cachedPlugins = specs.map((sp) => {
          const p = registry.plugin(sp.id);
          return {
            id: sp.id,
            name: p?.manifest?.name || sp.id,
            version: p?.manifest?.version || sp.version || null,
          };
        });
        sendJson(req, res, 200, {
          ok: true,
          cs: expectedCs,
          matched: true,
          cached: true,
          missing: [],
          mismatched: [],
          indexUrl: `/cs/${csUrlPart(expectedCs)}/index.json`,
          plugins: cachedPlugins,
        });
        return;
      }

      const version = typeof body.version === 'string' && versionById(body.version)
        ? versionById(body.version).id
        : DEFAULT_VERSION;
      const settings = isObj(body.settings) ? { ...body.settings } : {};
      const missing = [];
      const mismatched = [];
      const contentIds = [];

      for (const sp of specs) {
        if (sp.settings && !settings[sp.id]) settings[sp.id] = sp.settings;
        const p = registry.plugin(sp.id);
        if (!p || p.status !== 'loaded') {
          missing.push(sp.version ? `${sp.id}@${sp.version}` : sp.id);
          continue;
        }
        const actualVer = p.manifest?.version || null;
        if (sp.version && actualVer && sp.version !== actualVer) {
          mismatched.push({ id: sp.id, expected: sp.version, actual: actualVer });
        }
        if (p.content) contentIds.push(sp.id);
      }

      if (missing.length) {
        sendJson(req, res, 200, {
          ok: false,
          reason: 'missing-plugins',
          cs: null,
          matched: false,
          cached: false,
          missing,
          mismatched,
        });
        return;
      }

      if (!contentIds.length) {
        sendJson(req, res, 200, {
          ok: false,
          reason: 'no-content-plugins',
          cs: null,
          matched: false,
          cached: false,
          missing: [],
          mismatched,
        });
        return;
      }

      const resolved = contents.resolve(contentIds, { settings, version });
      if (!resolved || !resolved.ok || !resolved.set) {
        sendJson(req, res, 200, {
          ok: false,
          reason: resolved?.error || 'build-failed',
          detail: resolved?.detail || '',
          cs: null,
          matched: false,
          cached: false,
          missing: [],
          mismatched,
        });
        return;
      }

      const cs = resolved.set.cs;
      const matched = !expectedCs || cs === expectedCs;
      sendJson(req, res, 200, {
        ok: true,
        cs,
        matched,
        cached: false,
        missing: [],
        mismatched,
        indexUrl: `/cs/${csUrlPart(cs)}/index.json`,
        plugins: (resolved.set.plugins || []).map((p) => ({
          id: p.id,
          name: registry.plugin(p.id)?.manifest?.name || p.id,
          version: p.version,
        })),
      });
    },
  };
}
