// Match battle replay capture (auto-saved by default when a match ends),
// IndexedDB persistence, and replay sharing (JSON file + compressed share code).

import { createStore } from '../store.js';
import { recordId, contentOf, versionOf } from '../ui/stats.js';
import { DEFAULT_VERSION } from '../../../shared/versions.js';
import { APP_VERSION } from '../../../shared/constants.js';

export const REPLAY_KIND = 'stronghold.replay';
export const REPLAY_VERSION = 1;
export const SHARE_PREFIX_GZIP = 'SPREP1:';
export const SHARE_PREFIX_RAW = 'SPREP0:';
export const MAX_REPLAY_BYTES = 16 * 1024 * 1024;
export const MAX_TOTAL_REPLAY_BYTES = 64 * 1024 * 1024;
export const MAX_SAVED_REPLAYS = 50;
export const MAX_BATTLES_PER_MATCH = 128;
export const MAX_INPUTS_PER_BATTLE = 20000;
export const MAX_UNITS_PER_PLAYER = 64;
export const MAX_SPAWNS_PER_BATTLE = 512;
export const MAX_ROUTES_PER_BATTLE = 256;

const DB_NAME = 'stronghold_replays_v1';
const STORE_NAME = 'replays';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 96) => (typeof v === 'string' && v.length ? v.slice(0, max) : null);
const int = (v, d = 0) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d);
const numOrNull = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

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
    spec: sanitizeSpec(spec) || spec,
    inputs: [],
    expected: null,
  });
}

/** Record an exact-tick `b.pool` update for an active captured battle. */
export function captureBattlePool(battleId, { tick, hp, acked } = {}) {
  const entry = typeof battleId === 'string' ? activeBattles.get(battleId) : null;
  if (!entry || entry.inputs.length >= MAX_INPUTS_PER_BATTLE) return;
  const nHp = Number(hp);
  if (!Number.isFinite(nHp)) return;
  const item = { tick: Math.max(0, int(tick, 0)), t: 'pool', hp: nHp };
  if (acked != null && Number.isFinite(Number(acked))) item.acked = Number(acked);
  entry.inputs.push(item);
}

/** Record an exact-tick `b.end` (`forced` / `timeout`) for an active captured battle. */
export function captureBattleEnd(battleId, { tick, reason } = {}) {
  const entry = typeof battleId === 'string' ? activeBattles.get(battleId) : null;
  if (!entry || entry.inputs.length >= MAX_INPUTS_PER_BATTLE) return;
  entry.inputs.push({
    tick: Math.max(0, int(tick, 0)),
    t: 'end',
    reason: reason === 'timeout' ? 'timeout' : 'forced',
  });
}

/** Record the expected battle outcome when a captured battle finishes. */
export function captureBattleFinish(battleId, outcome) {
  const entry = typeof battleId === 'string' ? activeBattles.get(battleId) : null;
  if (!entry) return;
  const clean = sanitizeExpected(outcome);
  if (clean) entry.expected = clean;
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
      const captured = activeBattles.get(b.battleId);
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
        spec: sanitizeSpec(b.spec) || deepClone(b.spec),
        inputs: Array.isArray(b.inputs) ? b.inputs.map(sanitizeInput).filter(Boolean) : (captured ? deepClone(captured.inputs) : []),
        expected: sanitizeExpected(b.expected) || (captured?.expected ? deepClone(captured.expected) : null),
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

  const v = versionOf(ctx.version) ?? versionOf(res.version) ?? versionOf(battles[0]?.spec?.version) ?? null;
  const content = contentOf(ctx.content);
  const cs = str(battles[0]?.spec?.cs, 96) || str(ctx.content?.cs, 96) || null;
  const pkg = {
    kind: REPLAY_KIND,
    v: REPLAY_VERSION,
    id,
    savedAt: ctx.now || Date.now(),
    appVersion: str(ctx.appVersion, 32) || APP_VERSION,
    version: v || DEFAULT_VERSION,
    cs,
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

function sanitizeInput(raw) {
  if (!isObj(raw)) return null;
  const tick = Math.max(0, int(raw.tick, -1));
  if (tick < 0) return null;
  if (raw.t === 'pool') {
    const hp = Number(raw.hp);
    if (!Number.isFinite(hp)) return null;
    const item = { tick, t: 'pool', hp };
    if (raw.acked != null && Number.isFinite(Number(raw.acked))) item.acked = Number(raw.acked);
    return item;
  }
  if (raw.t === 'end') {
    return { tick, t: 'end', reason: raw.reason === 'timeout' ? 'timeout' : 'forced' };
  }
  return null;
}

function sanitizeExpected(raw) {
  if (!isObj(raw)) return null;
  const leaked = raw.leaked != null ? int(raw.leaked, 0) : null;
  const killed = raw.killed != null ? int(raw.killed, 0) : null;
  const bossDamage = raw.bossDamage != null ? Math.round(Number(raw.bossDamage) || 0) : null;
  const duration = numOrNull(raw.duration);
  let bossByPlayer = null;
  if (isObj(raw.bossByPlayer)) {
    bossByPlayer = {};
    for (const [k, v] of Object.entries(raw.bossByPlayer)) {
      const pid = str(k, 48);
      if (pid) bossByPlayer[pid] = Math.round(Number(v) || 0);
    }
  }
  if (leaked == null && killed == null && bossDamage == null) return null;
  return { leaked, killed, bossDamage, ...(bossByPlayer ? { bossByPlayer } : {}), ...(duration != null ? { duration } : {}) };
}

/** Validate and strip sensitive / executable fields from a BattleSpec before storing or replaying. */
export function sanitizeSpec(raw) {
  if (!isObj(raw)) return null;
  if (typeof raw.stageId !== 'string' || !raw.stageId) return null;
  if (raw.seed !== undefined && !(typeof raw.seed === 'number' && Number.isFinite(raw.seed)) && !(typeof raw.seed === 'string' && raw.seed.length)) return null;
  if (!Array.isArray(raw.players) || !raw.players.length || raw.players.length > 8) return null;
  for (const p of raw.players) {
    if (!isObj(p)) return null;
    if (typeof p.playerId !== 'string' || !p.playerId.trim()) return null;
    if (p.units !== undefined) {
      if (!Array.isArray(p.units) || p.units.length > MAX_UNITS_PER_PLAYER) return null;
      for (const u of p.units) {
        if (!isObj(u)) return null;
        const uidStr = u.chessId || u.tokenId || u.id;
        if (typeof uidStr !== 'string' || !uidStr.trim()) return null;
        if (u.row !== undefined && !Number.isFinite(Number(u.row))) return null;
        if (u.col !== undefined && !Number.isFinite(Number(u.col))) return null;
        if (u.items !== undefined && !Array.isArray(u.items)) return null;
      }
    }
    if (p.bonds !== undefined && !isObj(p.bonds)) return null;
  }
  if (raw.spawns !== undefined) {
    if (!Array.isArray(raw.spawns) || raw.spawns.length > MAX_SPAWNS_PER_BATTLE) return null;
    for (const sp of raw.spawns) {
      if (!isObj(sp)) return null;
      if (typeof sp.enemyKey !== 'string' || !sp.enemyKey.trim()) return null;
      if (sp.time !== undefined && !Number.isFinite(Number(sp.time))) return null;
    }
  }
  if (raw.routes !== undefined) {
    if (!Array.isArray(raw.routes) || raw.routes.length > MAX_ROUTES_PER_BATTLE) return null;
    for (const rt of raw.routes) {
      if (!isObj(rt)) return null;
    }
  }
  if (raw.boss !== undefined && raw.boss !== null) {
    if (!isObj(raw.boss)) return null;
    if (raw.boss.poolMax !== undefined && !(Number.isFinite(Number(raw.boss.poolMax)) && Number(raw.boss.poolMax) > 0)) return null;
  }
  const cloned = deepClone(raw);
  for (const p of cloned.players) {
    if (isObj(p.contentInfo)) delete p.contentInfo.funds;
  }
  return cloned;
}

function normalizeBattleEntry(raw, idx, topPlayersById = null) {
  if (!isObj(raw) || !isObj(raw.spec)) return null;
  const spec = sanitizeSpec(raw.spec);
  if (!spec) return null;
  const members = Array.isArray(raw.members)
    ? raw.members.filter((x) => typeof x === 'string' && x).slice(0, 8)
    : spec.players.map((p) => p?.playerId).filter((x) => typeof x === 'string' && x).slice(0, 8);
  const rawMeta = Array.isArray(raw.playerMeta) && raw.playerMeta.length
    ? raw.playerMeta
    : (Array.isArray(raw.players) && raw.players.length ? raw.players : null);
  const playerMeta = rawMeta
    ? rawMeta.filter(isObj).slice(0, 8).map((p) => {
      const pid = str(p.playerId, 64) || '';
      const tp = pid && topPlayersById ? topPlayersById.get(pid) : null;
      return {
        playerId: pid,
        name: str(p.name, 24) || str(tp?.name, 24) || str(pid, 24) || '',
        seat: int(p.seat ?? tp?.seat, 0),
        isBot: !!(p.isBot ?? tp?.isBot),
        bandId: str(p.bandId ?? tp?.bandId, 64),
        side: p.side === 'R' ? 'R' : 'L',
      };
    }).filter((p) => p.playerId)
    : spec.players.filter(isObj).map((p, i) => {
      const pid = str(p.playerId, 64) || `p${i + 1}`;
      const tp = topPlayersById ? topPlayersById.get(pid) : null;
      return {
        playerId: pid,
        name: str(p.name, 24) || str(tp?.name, 24) || str(pid, 24) || `P${i + 1}`,
        seat: int(p.seat ?? tp?.seat, i),
        isBot: !!(p.isBot ?? tp?.isBot),
        bandId: str(p.bandId ?? tp?.bandId, 64),
        side: p.side === 'R' || Number(p.colOffset) >= 8 ? 'R' : 'L',
      };
    });
  let inputs = [];
  if (raw.inputs !== undefined) {
    if (!Array.isArray(raw.inputs) || raw.inputs.length > MAX_INPUTS_PER_BATTLE) return null;
    inputs = [];
    for (const rawInp of raw.inputs) {
      const inp = sanitizeInput(rawInp);
      if (!inp) return null;
      inputs.push(inp);
    }
    inputs.sort((a, b) => a.tick - b.tick);
  }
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
    inputs,
    expected: sanitizeExpected(raw.expected),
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
  if (!Array.isArray(raw.battles) || !raw.battles.length) throw new Error('empty-replay');
  if (raw.battles.length > MAX_BATTLES_PER_MATCH) {
    const err = new Error('replay-invalid');
    err.code = 'replay-invalid';
    throw err;
  }
  const players = (Array.isArray(raw.players) ? raw.players : []).filter(isObj).slice(0, 8).map((p, i) => ({
    playerId: str(p.playerId, 64) || `p${i + 1}`,
    seat: int(p.seat, i),
    name: str(p.name, 24) || '',
    isBot: !!p.isBot,
    bandId: str(p.bandId, 64),
  }));
  const topPlayersById = new Map(players.map((p) => [p.playerId, p]));
  const battles = [];
  for (let i = 0; i < raw.battles.length; i++) {
    const entry = normalizeBattleEntry(raw.battles[i], i, topPlayersById);
    if (!entry) {
      const err = new Error('invalid-replay-spec');
      err.code = 'replay-invalid';
      throw err;
    }
    battles.push(entry);
  }

  const id = str(raw.id, 96) || `imp.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 6)}`;
  const v = versionOf(battles[0]?.spec?.version) || versionOf(raw.version) || DEFAULT_VERSION;
  const cs = str(raw.cs, 96) || str(battles[0]?.spec?.cs, 96) || null;
  return {
    kind: REPLAY_KIND,
    v: REPLAY_VERSION,
    id,
    savedAt: int(raw.savedAt, Date.now()),
    appVersion: str(raw.appVersion, 32) || null,
    version: v,
    cs,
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

/** Check appVersion and content set compatibility before playback. */
export function checkReplayCompatibility(pkg, {
  currentAppVersion = APP_VERSION,
  availableCs = null,
  vanillaCs = null,
} = {}) {
  const recordedAppVersion = pkg?.appVersion || null;
  const appVersionMismatch = !!recordedAppVersion && !!currentAppVersion && recordedAppVersion !== currentAppVersion;
  const cs = pkg?.cs || null;
  let missingContentSet = null;
  if (cs && cs !== vanillaCs) {
    if (availableCs instanceof Set) {
      if (!availableCs.has(cs)) missingContentSet = cs;
    } else if (Array.isArray(availableCs)) {
      if (!availableCs.includes(cs)) missingContentSet = cs;
    }
  }
  return {
    recordedAppVersion,
    currentAppVersion,
    appVersionMismatch,
    cs,
    missingContentSet,
    hasWarnings: appVersionMismatch || !!missingContentSet,
  };
}

/** Extract comparable outcome metrics from a finished Battle instance. */
export function extractBattleOutcome(battle) {
  if (!battle) return { leaked: 0, killed: 0, bossDamage: 0 };
  const leaked = Number(battle.leakedCount ?? battle.leaked) || 0;
  const killed = Number(battle.killed) || 0;
  let bossDamage = 0;
  if (battle.sharedBoss && typeof battle.sharedBoss.cum === 'number') {
    bossDamage = Math.round(battle.sharedBoss.cum);
  } else if (battle.bossPool && typeof battle.bossPool.dealt === 'number') {
    bossDamage = Math.round(battle.bossPool.dealt);
  } else if (typeof battle.bossDamage === 'number') {
    bossDamage = Math.round(battle.bossDamage);
  }
  return { leaked, killed, bossDamage };
}

/** Compare expected original battle outcome against replayed outcome. */
export function compareReplayOutcome(expected, actual) {
  if (!isObj(expected)) return { ok: false, missingExpected: true, diffs: [] };
  if (!isObj(actual)) return { ok: false, missingActual: true, diffs: [] };
  const diffs = [];
  if (expected.leaked != null && int(expected.leaked, 0) !== int(actual.leaked, 0)) {
    diffs.push({ field: 'leaked', expected: int(expected.leaked, 0), actual: int(actual.leaked, 0) });
  }
  if (expected.killed != null && int(expected.killed, 0) !== int(actual.killed, 0)) {
    diffs.push({ field: 'killed', expected: int(expected.killed, 0), actual: int(actual.killed, 0) });
  }
  if (expected.bossDamage != null && Math.abs(Math.round(expected.bossDamage) - Math.round(actual.bossDamage || 0)) > 1) {
    diffs.push({ field: 'bossDamage', expected: Math.round(expected.bossDamage), actual: Math.round(actual.bossDamage || 0) });
  }
  return { ok: diffs.length === 0, diffs };
}

/**
 * Strip sensitive metadata and anonymize all player nicknames to seat labels (`P1`, `P2`, ...) by default.
 * Pass `{ keepPlayerNames: true }` to retain nicknames on export.
 */
export function anonymizeReplay(pkg, { keepPlayerNames = false, keepTeammateNames = false } = {}) {
  const clean = normalizeReplayPackage(pkg);
  const keepNames = !!(keepPlayerNames || keepTeammateNames);
  const seatLabel = new Map();
  const assignLabel = (pid, seatHint) => {
    if (!pid) return 'P1';
    if (seatLabel.has(pid)) return seatLabel.get(pid);
    const num = Number.isInteger(seatHint) && seatHint >= 0 ? seatHint + 1 : seatLabel.size + 1;
    const lbl = `P${num}`;
    seatLabel.set(pid, lbl);
    return lbl;
  };
  for (const p of clean.players) assignLabel(p.playerId, p.seat);
  for (const b of clean.battles) {
    for (const p of b.playerMeta || []) assignLabel(p.playerId, p.seat);
    for (const p of b.spec?.players || []) assignLabel(p?.playerId, p?.seat);
  }
  const redactName = (pid, current) => (keepNames ? current : assignLabel(pid));

  const out = deepClone(clean);
  delete out.token;
  delete out.roomCode;
  delete out.serverUrl;
  delete out.sessionToken;
  out.players = out.players.map((p) => ({ ...p, name: redactName(p.playerId, p.name) }));
  out.battles = out.battles.map((b) => {
    const nextSpec = sanitizeSpec(b.spec) || b.spec;
    if (Array.isArray(nextSpec?.players)) {
      nextSpec.players = nextSpec.players.map((sp) => (isObj(sp) ? { ...sp, name: redactName(sp.playerId, sp.name) } : sp));
    }
    return {
      ...b,
      playerMeta: (b.playerMeta || []).map((pm) => ({ ...pm, name: redactName(pm.playerId, pm.name) })),
      spec: nextSpec,
    };
  });
  return out;
}

/** Serialize a replay package for JSON file export (anonymized by default). */
export function serializeReplayFile(pkg, opts = {}) {
  const exported = anonymizeReplay(pkg, opts);
  const json = JSON.stringify(exported);
  if (json.length > MAX_REPLAY_BYTES) throw new Error('replay-too-large');
  return json;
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

function estimateBytes(obj) {
  try { return JSON.stringify(obj).length * 2; } catch { return 0; }
}

/** Persist a replay package to IndexedDB (or memory fallback), pruning oldest entries past quota. */
export async function saveReplayRecord(pkg, { maxBytes = MAX_TOTAL_REPLAY_BYTES, maxCount = MAX_SAVED_REPLAYS } = {}) {
  const clean = normalizeReplayPackage(pkg);
  const bytes = estimateBytes(clean);
  if (bytes > MAX_REPLAY_BYTES * 2) return null;
  try {
    const db = await openDb();
    if (!db) {
      memoryDb.set(clean.id, deepClone(clean));
      const all = [...memoryDb.values()].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
      let total = 0;
      for (let i = 0; i < all.length; i++) {
        const item = all[i];
        total += estimateBytes(item);
        if ((i >= maxCount || total > maxBytes) && item.id !== clean.id) {
          memoryDb.delete(item.id);
        }
      }
    } else {
      await idbTx(db, 'readwrite', (s) => s.put(clean));
      const list = await idbTx(db, 'readonly', (s) => s.getAll());
      const all = (Array.isArray(list) ? list : []).filter(isObj).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
      let total = 0;
      const toDelete = [];
      for (let i = 0; i < all.length; i++) {
        const item = all[i];
        total += estimateBytes(item);
        if ((i >= maxCount || total > maxBytes) && item.id !== clean.id) {
          toDelete.push(item.id);
        }
      }
      for (const id of toDelete) {
        await idbTx(db, 'readwrite', (s) => s.delete(id));
      }
    }
    await refreshReplayIndex();
    return clean;
  } catch {
    // Private browsing / quota blocked: degrade silently without throwing.
    return null;
  }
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

/** Encode a replay package into a compact share code (`SPREP1:...` gzipped or `SPREP0:...` fallback), anonymized by default. */
export async function encodeReplayShareCode(pkg, opts = {}) {
  const json = serializeReplayFile(pkg, opts);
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

/** Build a suggested filename for exporting a replay package (includes version, appVersion, and local timestamp). */
export function replayExportFilename(pkg, singleRound = null) {
  const clean = (s) => String(s || '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-|-$/g, '');
  const verPart = clean(pkg?.version || pkg?.appVersion);
  const appPart = pkg?.version && pkg?.appVersion ? `v${clean(pkg.appVersion)}` : '';
  const d = new Date(pkg?.savedAt || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  const suffix = Number.isInteger(singleRound) ? `R${singleRound}` : '';
  const name = ['stronghold-replay', verPart, appPart, stamp, suffix].filter(Boolean).join('-');
  return `${name}.spreplay.json`;
}
