// ui/gameLogic/splitView.js — pure state and target-routing helpers for multiplayer split-screen battlefields.
// Re-exported from ../gameLogic.js.

import { PHASE } from '../../../../shared/constants.js';
import { isObj, sortedPlayers } from './shared.js';
import { isBossPhase, isCombatPhase, phaseMode } from './phases.js';
import { ownFieldId } from './watch.js';

let nextPaneSeq = 0;
const defaultPaneId = () => `pane-${++nextPaneSeq}`;

/** Valid player rows in `players`. */
function validPlayers(players) {
  return Array.isArray(players) ? players.filter((p) => isObj(p) && typeof p.playerId === 'string' && p.playerId) : [];
}

/** Maximum number of split-screen windows allowed (= total players in the match, at least 1). */
export function maxSplitWindows(players) {
  return Math.max(1, validPlayers(players).length);
}

/** True when split-screen can be used (co-op / multiplayer with more than 1 player). */
export function canUseSplitScreen(pub, { solo = false } = {}) {
  return !solo && validPlayers(pub?.players).length > 1;
}

/**
 * First player in seat order not currently assigned to any pane, preferring alive, connected-to-match players.
 * @param {Array<{ id: string, targetId: string|null }>} panes
 * @param {any[]} players
 * @returns {string|null}
 */
export function nextAvailableTarget(panes, players) {
  const used = new Set((Array.isArray(panes) ? panes : []).map((p) => p?.targetId).filter(Boolean));
  const list = sortedPlayers({ players: validPlayers(players) });
  const alive = list.find((p) => !used.has(p.playerId) && p.alive !== false && p.status !== 'left');
  if (alive) return alive.playerId;
  const any = list.find((p) => !used.has(p.playerId));
  return any ? any.playerId : null;
}

/**
 * Add a split-screen window (up to total player count). From single-screen mode (empty/1 pane), initializes Pane 0
 * to the current primary target (or `myId`) and Pane 1 to the next unassigned player.
 * @param {Array<{ id: string, targetId: string|null }>} panes
 * @param {any[]} players
 * @param {{ myId?: string|null, primaryTargetId?: string|null, nextId?: () => string }} [opts]
 */
export function addSplitPane(panes, players, { myId = null, primaryTargetId = null, nextId = defaultPaneId } = {}) {
  const list = sortedPlayers({ players: validPlayers(players) });
  const max = Math.max(1, list.length);
  if (max <= 1) return Array.isArray(panes) ? panes : [];
  const validIds = new Set(list.map((p) => p.playerId));
  const cur = Array.isArray(panes) ? panes.filter((p) => isObj(p) && typeof p.id === 'string') : [];
  if (cur.length >= max) return cur;
  if (cur.length === 0) {
    const first = (primaryTargetId && validIds.has(primaryTargetId) && primaryTargetId)
      || (myId && validIds.has(myId) && myId)
      || list.find((p) => p.alive !== false && p.status !== 'left')?.playerId
      || list[0]?.playerId
      || null;
    if (!first) return [];
    const base = [{ id: nextId(), targetId: first }];
    const second = nextAvailableTarget(base, list);
    return second ? [...base, { id: nextId(), targetId: second }] : base;
  }
  const targetId = nextAvailableTarget(cur, list);
  if (!targetId) return cur;
  return [...cur, { id: nextId(), targetId }];
}

/**
 * Remove a split-screen pane. Collapses back to single-screen (`panes: []`) when fewer than 2 panes remain,
 * returning the remaining pane's `targetId` so the caller can keep viewing it if desired.
 * @param {Array<{ id: string, targetId: string|null }>} panes
 * @param {string} paneId
 * @returns {{ panes: Array<{ id: string, targetId: string|null }>, remainingTargetId: string|null }}
 */
export function closeSplitPane(panes, paneId) {
  const cur = Array.isArray(panes) ? panes.filter((p) => isObj(p) && typeof p.id === 'string') : [];
  const next = cur.filter((p) => p.id !== paneId);
  if (next.length <= 1) {
    return { panes: [], remainingTargetId: next[0]?.targetId ?? null };
  }
  return { panes: next, remainingTargetId: null };
}

/**
 * Switch a pane's target player. All panes are mutually exclusive by target: if `newTargetId` is already displayed
 * in another pane, the two panes directly swap their targets.
 * @param {Array<{ id: string, targetId: string|null }>} panes
 * @param {string} paneId
 * @param {string} newTargetId
 */
export function switchSplitTarget(panes, paneId, newTargetId) {
  if (!Array.isArray(panes) || typeof newTargetId !== 'string' || !newTargetId) return panes;
  const idx = panes.findIndex((p) => p && p.id === paneId);
  if (idx < 0) return panes;
  const oldTargetId = panes[idx].targetId;
  if (oldTargetId === newTargetId) return panes;
  const conflictIdx = panes.findIndex((p, i) => i !== idx && p && p.targetId === newTargetId);
  const next = panes.map((p) => ({ ...p }));
  next[idx].targetId = newTargetId;
  if (conflictIdx >= 0) next[conflictIdx].targetId = oldTargetId;
  return next;
}

/**
 * Keep split-screen panes consistent with the current `players` roster (bounded by total players, unique targets).
 * @param {Array<{ id: string, targetId: string|null }>} panes
 * @param {any[]} players
 */
export function reconcileSplitPanes(panes, players) {
  if (!Array.isArray(panes) || panes.length < 2) return [];
  const list = sortedPlayers({ players: validPlayers(players) });
  const max = Math.max(1, list.length);
  if (max < 2) return [];
  const validIds = new Set(list.map((p) => p.playerId));
  const seen = new Set();
  const out = [];
  for (const p of panes) {
    if (!isObj(p) || typeof p.id !== 'string') continue;
    if (out.length >= max) break;
    const tid = typeof p.targetId === 'string' && validIds.has(p.targetId) && !seen.has(p.targetId) ? p.targetId : null;
    if (tid) seen.add(tid);
    out.push({ id: p.id, targetId: tid });
  }
  for (const p of out) {
    if (p.targetId) continue;
    const fill = nextAvailableTarget(out, list);
    if (fill) {
      p.targetId = fill;
      seen.add(fill);
    }
  }
  const clean = out.filter((p) => !!p.targetId);
  return clean.length >= 2 ? clean : [];
}

/**
 * Resolve what a split-screen pane targeting `targetId` should display in the current match state.
 * @param {any} pub
 * @param {string|null} targetId
 * @param {{ myId?: string, alive?: boolean, spectator?: boolean }} [opts]
 */
export function resolvePaneTarget(pub, targetId, { myId = '', alive = true, spectator = false } = {}) {
  const list = validPlayers(pub?.players);
  const player = targetId ? list.find((p) => p.playerId === targetId) || null : null;
  if (!player) return { kind: 'empty', player: null, fieldId: null, field: null, shared: false };
  if (player.alive === false || player.status === 'left') {
    return { kind: 'eliminated', player, fieldId: null, field: null, shared: false };
  }
  const phase = pub?.phase;
  const mode = phaseMode(phase);
  const combat = isCombatPhase(phase) || mode === 'settle';
  if (!combat) {
    if (targetId === myId && alive && !spectator) {
      return { kind: 'ownPrep', player, fieldId: ownFieldId(myId), field: null, shared: false };
    }
    return { kind: 'scoutPrep', player, fieldId: ownFieldId(targetId), field: null, shared: false };
  }
  const fields = Array.isArray(pub?.fields) ? pub.fields : [];
  const f = fields.find((x) => isObj(x) && Array.isArray(x.players) && x.players.includes(targetId)) || null;
  if (f) {
    const shared = f.kind === 'unite' || f.kind === 'boss' || f.kind === 'hidden';
    return { kind: 'combat', player, fieldId: f.fieldId, field: f, shared };
  }
  if (phase === PHASE.UNITE && fields[0]?.kind === 'unite') {
    return { kind: 'combat', player, fieldId: fields[0].fieldId, field: fields[0], shared: true, leaker: true };
  }
  return { kind: 'none', player, fieldId: null, field: null, shared: false };
}

/**
 * Resolve the shared boss/hidden group for `playerId` in Boss combat phases.
 * @param {any} pub
 * @param {string|null} playerId
 */
export function bossGroupForPlayer(pub, playerId) {
  if (!pub || typeof playerId !== 'string' || !playerId) return null;
  const fields = Array.isArray(pub.fields) ? pub.fields : [];
  const f = fields.find((x) => isObj(x) && (x.kind === 'boss' || x.kind === 'hidden') && Array.isArray(x.players) && x.players.includes(playerId));
  if (f) {
    return {
      key: typeof f.fieldId === 'string' && f.fieldId ? f.fieldId : `boss:${f.players.join(':')}`,
      fieldId: f.fieldId || null,
      members: f.players.filter((id) => typeof id === 'string' && id),
    };
  }
  const pairs = Array.isArray(pub.bossPairs) ? pub.bossPairs : [];
  const pair = pairs.find((g) => Array.isArray(g) && g.includes(playerId));
  if (pair) {
    const members = pair.filter((id) => typeof id === 'string' && id);
    return { key: `pair:${members.join(':')}`, fieldId: null, members };
  }
  return { key: `solo:${playerId}`, fieldId: null, members: [playerId] };
}

/** True when Boss-pair screen merging applies (Boss round prep, Boss combat, or Boss settle; never UNITE). */
export function isBossMergeActive(pub) {
  if (!pub) return false;
  if (pub.phase === PHASE.UNITE || pub.phase === PHASE.RESULT || pub.phase === PHASE.ENDLESS_VOTE) return false;
  if (isBossPhase(pub.phase)) return true;
  const r = pub.round;
  return Number.isInteger(r) && r > 0 && (r === pub.bossRound || r === pub.hiddenRound);
}

/**
 * Derive currently active split-screen panes from persisted `panes` and match phase:
 * - Suspends split mode cleanly during `PHASE.UNITE` without wiping `panes`.
 * - Merges paired teammates into one shared pane during Boss round prep & combat (`FINAL_ASSAULT` / `HIDDEN_CORE`).
 * @param {Array<{ id: string, targetId: string|null }>} panes
 * @param {any} pub
 * @param {{ myId?: string, alive?: boolean, spectator?: boolean }} [opts]
 */
export function effectiveSplitPanes(panes, pub, { myId = '', alive = true, spectator = false } = {}) {
  if (!Array.isArray(panes) || panes.length < 2) {
    return { panes: [], suspendedUnite: false, bossMerged: false };
  }
  if (pub?.phase === PHASE.UNITE) {
    return { panes: [], suspendedUnite: true, bossMerged: false };
  }
  if (!isBossMergeActive(pub)) {
    return {
      panes: panes.map((p) => ({
        ...p,
        partnerIds: p?.targetId ? [p.targetId] : [],
        groupKey: null,
      })),
      suspendedUnite: false,
      bossMerged: false,
    };
  }
  const seen = new Set();
  const merged = [];
  for (const p of panes) {
    if (!isObj(p) || typeof p.id !== 'string') continue;
    const grp = p.targetId ? bossGroupForPlayer(pub, p.targetId) : null;
    const key = grp?.key || (p.targetId ? `solo:${p.targetId}` : p.id);
    if (seen.has(key)) continue;
    seen.add(key);
    const partnerIds = grp?.members?.length ? grp.members : (p.targetId ? [p.targetId] : []);
    const targetId = myId && alive && !spectator && partnerIds.includes(myId) ? myId : p.targetId;
    merged.push({ ...p, targetId, partnerIds, groupKey: key });
  }
  return {
    panes: merged.length >= 2 ? merged : [],
    suspendedUnite: false,
    bossMerged: true,
  };
}

/** Add a split pane honoring Boss-phase group merging (each window owns a distinct boss group). */
export function addSplitPaneInContext(panes, pub, opts = {}) {
  const players = validPlayers(pub?.players);
  if (!isBossMergeActive(pub)) return addSplitPane(panes, players, opts);
  const { panes: merged } = effectiveSplitPanes(panes, pub, opts);
  const list = sortedPlayers({ players });
  const usedGroups = new Set((panes || []).map((p) => (p?.targetId ? bossGroupForPlayer(pub, p.targetId)?.key : null)).filter(Boolean));
  const cur = Array.isArray(panes) ? panes.filter((p) => isObj(p) && typeof p.id === 'string') : [];
  if (cur.length >= list.length) return cur;
  const pickNextGroupMember = (excludeKeys) => {
    const aliveCandidate = list.find((p) => {
      if (p.alive === false || p.status === 'left') return false;
      const k = bossGroupForPlayer(pub, p.playerId)?.key;
      return k && !excludeKeys.has(k);
    });
    if (aliveCandidate) return aliveCandidate.playerId;
    const anyCandidate = list.find((p) => {
      const k = bossGroupForPlayer(pub, p.playerId)?.key;
      return k && !excludeKeys.has(k);
    });
    return anyCandidate ? anyCandidate.playerId : null;
  };
  const nextId = opts.nextId || defaultPaneId;
  if (merged.length === 0 && cur.length === 0) {
    const first = (opts.primaryTargetId && list.some((p) => p.playerId === opts.primaryTargetId) && opts.primaryTargetId)
      || opts.myId || list[0]?.playerId || null;
    if (!first) return [];
    const k1 = bossGroupForPlayer(pub, first)?.key;
    const excl = new Set(k1 ? [k1] : []);
    const second = pickNextGroupMember(excl);
    return second ? [{ id: nextId(), targetId: first }, { id: nextId(), targetId: second }] : [];
  }
  const targetId = pickNextGroupMember(usedGroups);
  if (!targetId) return cur;
  return [...cur, { id: nextId(), targetId }];
}

/** Switch target pane honoring Boss-phase paired groups (swaps the two paired groups on conflict). */
export function switchSplitTargetInContext(panes, paneId, newTargetId, pub) {
  if (!isBossMergeActive(pub)) return switchSplitTarget(panes, paneId, newTargetId);
  if (!Array.isArray(panes) || typeof newTargetId !== 'string' || !newTargetId) return panes;
  const idx = panes.findIndex((p) => p && p.id === paneId);
  if (idx < 0) return panes;
  const oldTargetId = panes[idx].targetId;
  const oldGrp = oldTargetId ? bossGroupForPlayer(pub, oldTargetId) : null;
  const newGrp = bossGroupForPlayer(pub, newTargetId);
  if (!newGrp || oldGrp?.key === newGrp.key) {
    const next = panes.map((p) => ({ ...p }));
    next[idx].targetId = newTargetId;
    return next;
  }
  const conflictIdx = panes.findIndex((p, i) => i !== idx && p?.targetId && bossGroupForPlayer(pub, p.targetId)?.key === newGrp.key);
  if (conflictIdx < 0) {
    const next = panes.map((p) => ({ ...p }));
    next[idx].targetId = newTargetId;
    return next;
  }
  const next = panes.map((p) => ({ ...p }));
  const conflictTargetId = next[conflictIdx].targetId;
  next[idx].targetId = newTargetId;
  next[conflictIdx].targetId = oldTargetId;
  // Keep any hidden partner rows consistent with the swapped pair order so merged order never jumps.
  const oldPartners = (oldGrp?.members || []).filter((id) => id !== oldTargetId);
  const newPartners = (newGrp?.members || []).filter((id) => id !== conflictTargetId);
  let oi = 0;
  let ni = 0;
  for (let i = 0; i < next.length; i++) {
    if (i === idx || i === conflictIdx) continue;
    const gk = next[i].targetId ? bossGroupForPlayer(pub, next[i].targetId)?.key : null;
    if (gk === oldGrp?.key && newPartners[ni]) next[i].targetId = newPartners[ni++];
    else if (gk === newGrp.key && oldPartners[oi]) next[i].targetId = oldPartners[oi++];
  }
  return next;
}

/** Close a split pane honoring Boss-phase group merge (removes absorbed partner panes of that group too). */
export function closeSplitPaneInContext(panes, paneId, pub) {
  if (!isBossMergeActive(pub)) return closeSplitPane(panes, paneId);
  const cur = Array.isArray(panes) ? panes.filter((p) => isObj(p) && typeof p.id === 'string') : [];
  const target = cur.find((p) => p.id === paneId);
  if (!target) return closeSplitPane(cur, paneId);
  const gk = target.targetId ? bossGroupForPlayer(pub, target.targetId)?.key : null;
  const next = gk
    ? cur.filter((p) => p.id !== paneId && (p.targetId ? bossGroupForPlayer(pub, p.targetId)?.key : null) !== gk)
    : cur.filter((p) => p.id !== paneId);
  const { panes: merged } = effectiveSplitPanes(next, pub);
  if (merged.length < 2) {
    return { panes: [], remainingTargetId: next[0]?.targetId ?? null };
  }
  return { panes: next, remainingTargetId: null };
}

/**
 * Grid layout metadata for `count` split-screen windows (2..8).
 * @param {number} count
 */
export function splitGridMetrics(count) {
  const n = Math.max(1, Math.trunc(Number(count) || 1));
  if (n <= 1) return { count: 1, cols: 1, rows: 1, primarySpanRows: false };
  if (n === 2) return { count: 2, cols: 2, rows: 1, primarySpanRows: false };
  if (n === 3) return { count: 3, cols: 2, rows: 2, primarySpanRows: true };
  if (n === 4) return { count: 4, cols: 2, rows: 2, primarySpanRows: false };
  if (n <= 6) return { count: n, cols: 3, rows: 2, primarySpanRows: n === 5 };
  return { count: n, cols: 4, rows: 2, primarySpanRows: n === 7 };
}
