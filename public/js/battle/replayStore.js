// Match battle replay capture (auto-saved by default when a match ends),
// IndexedDB persistence, and replay sharing (JSON file + compressed share code).

import { createStore } from '../store.js';
import { recordId, contentOf, versionOf } from '../ui/stats.js';
import { DEFAULT_VERSION } from '../../../shared/versions.js';

export const REPLAY_KIND = 'stronghold.replay';
export const REPLAY_VERSION = 1;
export const SHARE_PREFIX_GZIP = 'SPREP1:';
export const SHARE_PREFIX_RAW = 'SPREP0:';
export const MAX_REPLAY_BYTES = 16 * 1024 * 1024;
export const MAX_BATTLES_PER_MATCH = 128;

const DB_NAME = 'stronghold_replays_v1';
const STORE_NAME = 'replays';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 96) => (typeof v === 'string' && v.length ? v.slice(0, max) : null);
const int = (v, d = 0) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d);

function deepClone(v) {
  if (v == null) return v;
  try {
    if (typeof structuredClone === 'function') return structuredClone(v);
  } catch { /* fall through */ }
  return JSON.parse(JSON.stringify(v));
}

// ---- reactive index store ---------------------------------------------------------------------

/** Reactive summary of saved replays in IndexedDB: `{ ready, ids: string[], metas: object[] }`. */
export const replayIndexStore = createStore({ ready: false, ids: [], metas: [] });

// ---- in-memory capture buffer (auto-saved on match end) ---------------------------------------

let activeMatchKey = null;
/** @type {Map<string, any>} battleId -> captured entry */
const activeBattles = new Map();
/** Frozen replay package for the latest settlement (null when unavailable). */
let pendingReplay = null;
/** In-flight auto-save promise for the current finalized replay (if any). */
let pendingSavePromise = null;
let pendingSaveId = null;

/** Reactive state for the current settlement screen's pending replay. */
export const pendingReplayStore = createStore({ id: null, battleCount: 0, saved: false });

function syncPendingStore() {
  if (!pendingReplay) {
    pendingReplayStore.set({ id: null, battleCount: 0, saved: false });
    return;
  }
  const saved = replayIndexStore.get().ids.includes(pendingReplay.id);
  pendingReplayStore.set({
    id: pendingReplay.id,
    battleCount: pendingReplay.battles.length,
    saved,
  });
}

/** Reset the live match capture buffer (called when a new match starts or lobby resets). */
export function resetActiveReplayCapture(matchKey = null) {
  activeMatchKey = matchKey;
  activeBattles.clear();
}

/** Clear the pending settlement replay (when leaving settlement or starting a new match). */
export function clearPendingReplay() {
  pendingReplay = null;
  syncPendingStore();
}

/**
 * Capture a BattleSpec from `b.start` into the in-memory match buffer.
 * Does NOT write to disk / IndexedDB.
 * @param {any} msg b.start message
 * @param {{ pub?: any, myId?: string|null, matchKey?: string|null }} [ctx]
 */
export function captureBattleStart(msg, ctx = {}) {
  if (!isObj(msg) || !isObj(msg.spec) || typeof msg.battleId !== 'string' || !msg.battleId) return;
  const key = ctx.matchKey ?? null;
  if (key && activeMatchKey && key !== activeMatchKey) {
    activeBattles.clear();
  }
  if (key) activeMatchKey = key;

  const spec = deepClone(msg.spec);
  const myId = ctx.myId ?? null;
  const players = Array.isArray(spec.players) ? spec.players : [];
  const members = players.map((p) => p?.playerId).filter((id) => typeof id === 'string' && id);
  const own = myId ? members.includes(myId) : !msg.watch;
  const pubPlayers = Array.isArray(ctx.pub?.players) ? ctx.pub.players : [];
  const playerMap = new Map(pubPlayers.filter(isObj).map((p) => [p.playerId, p]));

  const prev = activeBattles.get(msg.battleId);
  if (prev) {
    if (own && !prev.own) prev.own = true;
    return;
  }
  if (activeBattles.size >= MAX_BATTLES_PER_MATCH) return;

  const round = Number.isInteger(spec.round) ? spec.round : int(ctx.pub?.round, 0);
  const kind = str(msg.kind || spec.kind, 24) || 'normal';
  activeBattles.set(msg.battleId, {
    battleId: msg.battleId,
    fieldId: str(msg.fieldId || spec.fieldId, 64),
    round,
    kind,
    stageId: str(spec.stageId, 64),
    bossId: str(spec.bossId, 64),
    own,
    members,
    playerMeta: members.map((pid) => {
      const sp = players.find((x) => x?.playerId === pid);
      const pp = playerMap.get(pid);
      return {
        playerId: pid,
        name: str(pp?.name || sp?.name, 24) || pid,
        seat: int(pp?.seat ?? sp?.seat, 0),
        isBot: !!(pp?.isBot ?? sp?.isBot),
        bandId: str(pp?.bandId ?? sp?.bandId, 64),
        side: sp?.side === 'R' || Number(sp?.colOffset) >= 8 ? 'R' : 'L',
      };
    }),
    capturedAt: Date.now(),
    spec,
  });
}

function kindOrder(kind) {
  if (kind === 'normal') return 0;
  if (kind === 'unite') return 1;
  if (kind === 'boss') return 2;
  if (kind === 'hidden') return 3;
  return 4;
}

/**
 * Freeze the captured battles into a replay package when `m.result` arrives.
 * Prefers server-recorded `res.replayBattles` (full match, all rounds & all player fields, survives mid-match reloads),
 * falling back to client-captured `activeBattles` when absent.
 * Automatically persists to IndexedDB by default (pass `ctx.autoSave = false` to keep in memory only).
 */
export function finalizeMatchReplay(res, ctx = {}) {
  const serverBattles = isObj(res) && Array.isArray(res.replayBattles) && res.replayBattles.length
    ? res.replayBattles
    : null;
  if (!isObj(res) || (!serverBattles && activeBattles.size === 0)) {
    pendingReplay = null;
    syncPendingStore();
    return null;
  }
  const myId = ctx.myId ?? null;
  const id = recordId(res, myId);
  const rawList = serverBattles
    ? serverBattles.slice(0, MAX_BATTLES_PER_MATCH).filter((b) => isObj(b) && isObj(b.spec) && typeof b.battleId === 'string').map((b) => {
      const members = Array.isArray(b.members) ? b.members.filter((m) => typeof m === 'string' && m) : [];
      const own = myId ? members.includes(myId) : false;
      return {
        battleId: b.battleId,
        fieldId: str(b.fieldId || b.spec.fieldId, 64),
        round: Number.isInteger(b.round) ? b.round : int(b.spec.round, 0),
        kind: str(b.kind || b.spec.kind, 24) || 'normal',
        stageId: str(b.stageId || b.spec.stageId, 64),
        bossId: str(b.bossId || b.spec.bossId, 64),
        own,
        members,
        playerMeta: Array.isArray(b.playerMeta) ? deepClone(b.playerMeta) : [],
        capturedAt: int(b.capturedAt, 0),
        spec: deepClone(b.spec),
      };
    })
    : [...activeBattles.values()];
  if (!rawList.length) {
    pendingReplay = null;
    syncPendingStore();
    return null;
  }
  const battles = rawList.sort((a, b) => (
    (a.round - b.round)
    || (kindOrder(a.kind) - kindOrder(b.kind))
    || ((b.own ? 1 : 0) - (a.own ? 1 : 0))
    || (a.capturedAt - b.capturedAt)
  ));
  const players = (Array.isArray(res.players) ? res.players : []).filter(isObj).map((p) => ({
    playerId: str(p.playerId, 64) || '',
    seat: int(p.seat, 0),
    name: str(p.name, 24) || '',
    isBot: !!p.isBot,
    bandId: str(p.bandId, 64),
  })).filter((p) => p.playerId);

  const v = versionOf(ctx.version) ?? versionOf(res.version) ?? null;
  const content = contentOf(ctx.content);
  const pkg = {
    kind: REPLAY_KIND,
    v: REPLAY_VERSION,
    id,
    savedAt: ctx.now || Date.now(),
    version: v || DEFAULT_VERSION,
    content,
    roomMode: ctx.roomMode === 'solo' || ctx.roomMode === 'coop' ? ctx.roomMode : (players.length > 1 ? 'coop' : 'solo'),
    difficulty: str(res.difficulty, 24),
    modeId: str(res.modeId, 64),
    stageId: str(res.stageId, 64) || battles[0]?.stageId || null,
    victory: !!res.victory,
    roundsPassed: int(res.roundsPassed, battles[battles.length - 1]?.round || 0),
    selfId: str(myId, 64),
    imported: false,
    players,
    battles,
  };
  pendingReplay = pkg;
  syncPendingStore();
  if (ctx.autoSave !== false) {
    const p = saveReplayRecord(pkg)
      .catch((err) => {
        console.warn('[replay] auto-save failed:', err);
        return null;
      })
      .finally(() => {
        if (pendingSavePromise === p) {
          pendingSavePromise = null;
          pendingSaveId = null;
        }
      });
    pendingSavePromise = p;
    pendingSaveId = pkg.id;
  }
  return pendingReplay;
}

/** Get the current settlement's in-memory replay package (if any). */
export function getPendingReplay() {
  return pendingReplay;
}

// ---- normalization & validation ---------------------------------------------------------------

function normalizeBattleEntry(raw, idx) {
  if (!isObj(raw) || !isObj(raw.spec)) return null;
  const spec = raw.spec;
  if (!Array.isArray(spec.players) || !str(spec.stageId, 64)) return null;
  const members = Array.isArray(raw.members)
    ? raw.members.filter((x) => typeof x === 'string' && x).slice(0, 8)
    : spec.players.map((p) => p?.playerId).filter((x) => typeof x === 'string' && x).slice(0, 8);
  const playerMeta = Array.isArray(raw.playerMeta)
    ? raw.playerMeta.filter(isObj).slice(0, 8).map((p) => ({
      playerId: str(p.playerId, 64) || '',
      name: str(p.name, 24) || str(p.playerId, 24) || '',
      seat: int(p.seat, 0),
      isBot: !!p.isBot,
      bandId: str(p.bandId, 64),
      side: p.side === 'R' ? 'R' : 'L',
    })).filter((p) => p.playerId)
    : spec.players.filter(isObj).map((p, i) => ({
      playerId: str(p.playerId, 64) || `p${i + 1}`,
      name: str(p.name, 24) || str(p.playerId, 24) || `P${i + 1}`,
      seat: int(p.seat, i),
      isBot: !!p.isBot,
      bandId: str(p.bandId, 64),
      side: p.side === 'R' || Number(p.colOffset) >= 8 ? 'R' : 'L',
    }));
  return {
    battleId: str(raw.battleId || spec.battleId, 96) || `b_${idx + 1}`,
    fieldId: str(raw.fieldId || spec.fieldId, 64),
    round: Number.isInteger(raw.round) ? raw.round : int(spec.round, idx + 1),
    kind: str(raw.kind || spec.kind, 24) || 'normal',
    stageId: str(raw.stageId || spec.stageId, 64),
    bossId: str(raw.bossId || spec.bossId, 64),
    own: raw.own !== false,
    members,
    playerMeta,
    capturedAt: int(raw.capturedAt, 0),
    spec,
  };
}

/** Validate and normalize an imported or loaded replay package. Throws on invalid data. */
export function normalizeReplayPackage(raw, { markImported = false } = {}) {
  if (!isObj(raw)) throw new Error('invalid-replay');
  if (raw.kind !== REPLAY_KIND) throw new Error('invalid-replay-kind');
  if (Number(raw.v) > REPLAY_VERSION) {
    const err = new Error('replay-newer-version');
    err.code = 'replay-newer-version';
    throw err;
  }
  const battlesRaw = Array.isArray(raw.battles) ? raw.battles.slice(0, MAX_BATTLES_PER_MATCH) : [];
  const battles = battlesRaw.map(normalizeBattleEntry).filter(Boolean);
  if (!battles.length) throw new Error('empty-replay');

  const id = str(raw.id, 96) || `imp.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 6)}`;
  const players = (Array.isArray(raw.players) ? raw.players : []).filter(isObj).slice(0, 8).map((p, i) => ({
    playerId: str(p.playerId, 64) || `p${i + 1}`,
    seat: int(p.seat, i),
    name: str(p.name, 24) || '',
    isBot: !!p.isBot,
    bandId: str(p.bandId, 64),
  }));
  const v = versionOf(raw.version) || DEFAULT_VERSION;
  return {
    kind: REPLAY_KIND,
    v: REPLAY_VERSION,
    id,
    savedAt: int(raw.savedAt, Date.now()),
    version: v,
    content: contentOf(raw.content),
    roomMode: raw.roomMode === 'solo' || raw.roomMode === 'coop' ? raw.roomMode : (players.length > 1 ? 'coop' : 'solo'),
    difficulty: str(raw.difficulty, 24),
    modeId: str(raw.modeId, 64),
    stageId: str(raw.stageId, 64) || battles[0].stageId,
    victory: !!raw.victory,
    roundsPassed: int(raw.roundsPassed, battles[battles.length - 1].round || 0),
    selfId: str(raw.selfId, 64),
    imported: markImported ? true : !!raw.imported,
    players,
    battles,
  };
}

/** Build a lightweight summary metadata object for list views (without specs). */
export function replayMetaOf(pkg) {
  return {
    id: pkg.id,
    savedAt: pkg.savedAt,
    version: pkg.version || DEFAULT_VERSION,
    content: pkg.content || null,
    roomMode: pkg.roomMode,
    difficulty: pkg.difficulty,
    modeId: pkg.modeId,
    stageId: pkg.stageId,
    victory: !!pkg.victory,
    roundsPassed: pkg.roundsPassed,
    selfId: pkg.selfId,
    imported: !!pkg.imported,
    battleCount: Array.isArray(pkg.battles) ? pkg.battles.length : 0,
    players: Array.isArray(pkg.players) ? pkg.players : [],
  };
}

/** Create a single-battle replay package (for sharing one specific round). */
export function sliceSingleBattleReplay(pkg, battleIndex) {
  const b = pkg?.battles?.[battleIndex];
  if (!b) return null;
  return {
    ...pkg,
    id: `${pkg.id}.r${b.round}`,
    roundsPassed: b.round,
    battles: [deepClone(b)],
  };
}

// ---- IndexedDB persistence (with in-memory fallback for Node tests) ---------------------------

/** @type {Map<string, any>} fallback when indexedDB is unavailable */
const memoryDb = new Map();
let dbPromise = null;

function hasIdb() {
  return typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB !== null;
}

function openDb() {
  if (!hasIdb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    try {
      const req = globalThis.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(req.error || new Error('idb-open-failed')); };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });
  return dbPromise;
}

function idbTx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('idb-tx-failed'));
  });
}

/** Refresh the reactive `replayIndexStore` from storage. */
export async function refreshReplayIndex() {
  try {
    const db = await openDb();
    let list;
    if (!db) {
      list = [...memoryDb.values()];
    } else {
      list = await idbTx(db, 'readonly', (s) => s.getAll());
    }
    const metas = (Array.isArray(list) ? list : [])
      .filter(isObj)
      .map(replayMetaOf)
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    replayIndexStore.set({ ready: true, ids: metas.map((m) => m.id), metas });
    syncPendingStore();
    return metas;
  } catch {
    replayIndexStore.set({ ready: true, ids: [], metas: [] });
    return [];
  }
}

/** Persist a replay package to IndexedDB (or memory fallback). */
export async function saveReplayRecord(pkg) {
  const clean = normalizeReplayPackage(pkg);
  const db = await openDb();
  if (!db) {
    memoryDb.set(clean.id, deepClone(clean));
  } else {
    await idbTx(db, 'readwrite', (s) => s.put(clean));
  }
  await refreshReplayIndex();
  return clean;
}

/** Wait for any in-flight automatic replay save to settle. */
export async function waitForReplayAutoSave() {
  if (!pendingSavePromise) return null;
  return await pendingSavePromise;
}

/** Save the current pending settlement replay (reuses in-flight auto-save if already saving). */
export async function savePendingReplay() {
  if (!pendingReplay) return null;
  if (pendingSavePromise && pendingSaveId === pendingReplay.id) {
    const saved = await pendingSavePromise;
    syncPendingStore();
    if (saved) return saved;
  }
  const saved = await saveReplayRecord(pendingReplay);
  syncPendingStore();
  return saved;
}

/** Load one full replay package by record id. */
export async function loadReplayRecord(id) {
  if (typeof id !== 'string' || !id) return null;
  const db = await openDb();
  const raw = !db ? memoryDb.get(id) : await idbTx(db, 'readonly', (s) => s.get(id));
  if (!raw) return null;
  return normalizeReplayPackage(raw);
}

/** Delete one saved replay package by record id. */
export async function deleteReplayRecord(id) {
  if (typeof id !== 'string' || !id) return;
  const db = await openDb();
  if (!db) {
    memoryDb.delete(id);
  } else {
    await idbTx(db, 'readwrite', (s) => s.delete(id));
  }
  await refreshReplayIndex();
}

/** Clear all saved replay packages. */
export async function clearAllReplays() {
  if (pendingSavePromise) await pendingSavePromise;
  const db = await openDb();
  if (!db) {
    memoryDb.clear();
  } else {
    await idbTx(db, 'readwrite', (s) => s.clear());
  }
  await refreshReplayIndex();
}

// ---- sharing: JSON export & compressed share code ---------------------------------------------

function bytesToBase64Url(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(strVal) {
  const pad = strVal.length % 4 === 0 ? '' : '='.repeat(4 - (strVal.length % 4));
  const bin = atob(strVal.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function gzipBytes(bytes) {
  if (typeof globalThis.CompressionStream !== 'function') return null;
  const cs = new globalThis.CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const res = new Response(cs.readable);
  return new Uint8Array(await res.arrayBuffer());
}

async function gunzipBytes(bytes) {
  if (typeof globalThis.DecompressionStream !== 'function') {
    throw new Error('decompression-unsupported');
  }
  const ds = new globalThis.DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const res = new Response(ds.readable);
  return new Uint8Array(await res.arrayBuffer());
}

/** Encode a replay package into a compact share code (`SPREP1:...` gzipped or `SPREP0:...` fallback). */
export async function encodeReplayShareCode(pkg) {
  const clean = normalizeReplayPackage(pkg);
  const json = JSON.stringify(clean);
  const rawBytes = new TextEncoder().encode(json);
  try {
    const gz = await gzipBytes(rawBytes);
    if (gz && gz.length < rawBytes.length) {
      return SHARE_PREFIX_GZIP + bytesToBase64Url(gz);
    }
  } catch { /* fall back to raw base64url */ }
  return SHARE_PREFIX_RAW + bytesToBase64Url(rawBytes);
}

/** Decode a share code (`SPREP1:...`, `SPREP0:...`) or raw JSON string into a normalized replay package. */
export async function decodeReplayShareCode(text, { markImported = true } = {}) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('empty-input');
  if (trimmed.length > MAX_REPLAY_BYTES) throw new Error('replay-too-large');

  let jsonText;
  if (trimmed.startsWith(SHARE_PREFIX_GZIP)) {
    const bytes = base64UrlToBytes(trimmed.slice(SHARE_PREFIX_GZIP.length));
    const plain = await gunzipBytes(bytes);
    if (plain.length > MAX_REPLAY_BYTES) throw new Error('replay-too-large');
    jsonText = new TextDecoder().decode(plain);
  } else if (trimmed.startsWith(SHARE_PREFIX_RAW)) {
    const bytes = base64UrlToBytes(trimmed.slice(SHARE_PREFIX_RAW.length));
    if (bytes.length > MAX_REPLAY_BYTES) throw new Error('replay-too-large');
    jsonText = new TextDecoder().decode(bytes);
  } else {
    jsonText = trimmed;
  }
  const parsed = JSON.parse(jsonText);
  return normalizeReplayPackage(parsed, { markImported });
}

/** Build a suggested filename for exporting a replay package. */
export function replayExportFilename(pkg, singleRound = null) {
  const d = new Date(pkg?.savedAt || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  const suffix = Number.isInteger(singleRound) ? `-R${singleRound}` : '';
  return `stronghold-replay-${stamp}${suffix}.spreplay.json`;
}
