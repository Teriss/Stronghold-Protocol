// Convert a recorded battle's BattleSpec (for a chosen target player perspective) into a Test Scene state
// compatible with public/js/screens/testScene.js and public/js/battle/testSceneModel.js.

import { GEO } from '../../../shared/constants.js';
import { DEFAULT_VERSION, versionById } from '../../../shared/versions.js';
import { emptyScene, clampBondLayers, defaultStageOf, sceneStages, stageBosses } from './testSceneModel.js';
import { boardTileOf } from '../ui/gameLogic/camera.js';

export const TEST_SCENE_IMPORT_KEY = 'sp.testScene.import';

const DIRS = new Set(['UP', 'DOWN', 'LEFT', 'RIGHT']);

function normalizeDir(dir) {
  return DIRS.has(dir) ? dir : 'RIGHT';
}

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * List selectable player perspectives in a BattleSpec.
 * @param {any} spec BattleSpec
 * @param {any[]} [playerMeta] optional player display info from replay entry
 * @returns {Array<{ playerId: string, name: string, seat: number, side: 'L'|'R', unitCount: number, bandId: string|null }>}
 */
export function battlePerspectives(spec, playerMeta = []) {
  const players = Array.isArray(spec?.players) ? spec.players : [];
  const metaMap = new Map((Array.isArray(playerMeta) ? playerMeta : []).filter(isObj).map((m) => [m.playerId, m]));
  return players.filter(isObj).map((p, i) => {
    const pid = typeof p.playerId === 'string' && p.playerId ? p.playerId : `p${i + 1}`;
    const m = metaMap.get(pid);
    const units = Array.isArray(p.units) ? p.units.filter((u) => isObj(u) && u.kind !== 'token') : [];
    return {
      playerId: pid,
      name: m?.name || p.name || pid,
      seat: Number.isInteger(m?.seat) ? m.seat : (Number.isInteger(p.seat) ? p.seat : i),
      side: p.side === 'R' || Number(p.colOffset) >= 8 ? 'R' : 'L',
      unitCount: units.length,
      bandId: m?.bandId || p.bandId || null,
    };
  });
}

/**
 * Build a Test Scene state from a recorded BattleSpec and a selected player perspective.
 * @param {any} raw game data maps (`stages`, `chess`, `items`, `enemies`, `tokens`, `bonds`, `bands`, ...)
 * @param {any} spec BattleSpec
 * @param {string|null} [targetPlayerId] playerId to import (defaults to first player in spec)
 * @param {{ config?: any, bosses?: any, versionId?: string|null, playerMeta?: any[]|null }} [opts]
 * @returns {{ versionId: string, scene: any, playerId: string|null, skippedUnits: number, skippedEnemies: number }}
 */
export function battleSpecToTestScene(raw, spec, targetPlayerId = null, { config = null, bosses = null, versionId = null, playerMeta = null } = {}) {
  const resolvedVersion = (versionId && versionById(versionId)?.id)
    || (spec?.version && versionById(spec.version)?.id)
    || DEFAULT_VERSION;
  const stages = sceneStages(raw?.stages || {});
  const validStage = stages.some((s) => s.id === spec?.stageId)
    ? spec.stageId
    : defaultStageOf(stages);

  const players = Array.isArray(spec?.players) ? spec.players.filter(isObj) : [];
  const player = (targetPlayerId && players.find((p) => p.playerId === targetPlayerId))
    || players[0]
    || null;

  const isBoss = spec?.kind === 'boss' || spec?.kind === 'hidden';
  const side = player && (player.side === 'R' || Number(player.colOffset) >= 8) ? 'R' : 'L';
  const fieldMode = isBoss ? 'boss' : 'normal';

  let bossModeId = spec?.modeId || null;
  let bossId = isBoss ? (spec?.bossId || null) : null;
  if (isBoss && raw && (config || raw.config) && (bosses || raw.bosses)) {
    const info = stageBosses(raw, config || raw.config, bosses || raw.bosses, validStage, bossModeId, side);
    bossModeId = info.modeId;
    if (bossId && !info.bosses.some((b) => b.bossId === bossId)) {
      bossId = info.bosses[0]?.bossId || null;
    }
  }

  const metaList = Array.isArray(playerMeta) ? playerMeta.filter(isObj) : [];
  const metaMatch = player?.playerId ? metaList.find((m) => m.playerId === player.playerId) : null;
  const rawBandId = (typeof player?.bandId === 'string' && player.bandId)
    || (typeof metaMatch?.bandId === 'string' && metaMatch.bandId)
    || null;
  const bandId = rawBandId && (!raw?.bands || raw.bands[rawBandId]) ? rawBandId : null;

  const scene = emptyScene(validStage, fieldMode, {
    bossModeId,
    bossId,
    bossSide: side,
    bandId,
  });

  // Restore bond layers for the chosen player.
  if (player && isObj(player.bonds)) {
    for (const [bondId, st] of Object.entries(player.bonds)) {
      const layers = clampBondLayers(isObj(st) ? st.layers : st);
      if (layers > 0 && (!raw?.bonds || raw.bonds[bondId])) {
        scene.bondLayers[bondId] = layers;
      }
    }
  }

  let nextUid = 1;
  // Test Scene renderer (`render/app.js` setPrep) and model (`testSceneModel.js`) require integer UIDs.
  const allocUid = () => nextUid++;
  const uidMap = new Map();
  let skippedUnits = 0;

  const rawUnits = Array.isArray(player?.units) ? player.units.filter(isObj) : [];
  const chessUnits = rawUnits.filter((u) => u.kind !== 'token');
  const tokenUnits = rawUnits.filter((u) => u.kind === 'token');

  // Helper to clamp/normalize piece coordinates into valid test scene board coordinates.
  const normalizeBoardCoord = (row, col) => {
    const r = Number.isInteger(row) ? row : 0;
    const c = Number.isInteger(col) ? col : 0;
    // In BattleSpec, units already carry player-local board coordinates (0..5, 0..7)
    // and Battle.js applies colOffset / boss mirroring at runtime.
    return { row: r, col: c };
  };

  for (const u of chessUnits) {
    const chessId = u.chessId || u.id;
    if (typeof chessId !== 'string' || !chessId || (raw?.chess && !raw.chess[chessId])) {
      skippedUnits++;
      continue;
    }
    const rec = raw?.chess?.[chessId] || null;
    const uid = allocUid();
    if (u.uid != null) uidMap.set(u.uid, uid);
    const { row, col } = normalizeBoardCoord(u.row, u.col);
    const items = [];
    for (const itemId of Array.isArray(u.items) ? u.items : []) {
      const id = typeof itemId === 'string' ? itemId : itemId?.id;
      if (typeof id !== 'string' || !id) continue;
      if (raw?.items && !raw.items[id]) continue;
      items.push({ uid: allocUid(), id, kind: 'item' });
    }
    const piece = {
      uid,
      id: chessId,
      kind: 'chess',
      row,
      col,
      dir: normalizeDir(u.dir),
      golden: Boolean(rec?.isGolden || u.golden),
      items,
    };
    if (Number.isInteger(u.skillIndex)) piece.skillIndex = u.skillIndex;
    if (typeof u.moduleId === 'string' && u.moduleId) piece.moduleId = u.moduleId;
    if (Number.isInteger(u.potential)) piece.potential = u.potential;
    if (Number.isInteger(u.cultivate)) piece.cultivate = u.cultivate;
    if (isObj(u.diy) && typeof u.diy.charId === 'string') piece.diy = { ...u.diy };
    if (typeof u.skin === 'string' && u.skin) piece.skin = u.skin;
    scene.board.push(piece);
  }

  for (const u of tokenUnits) {
    const tokenId = u.tokenId || u.id;
    if (typeof tokenId !== 'string' || !tokenId) {
      skippedUnits++;
      continue;
    }
    const ownerUid = u.ownerUid != null ? (uidMap.get(u.ownerUid) ?? null) : null;
    if (!Number.isInteger(ownerUid)) {
      skippedUnits++;
      continue;
    }
    const { row, col } = normalizeBoardCoord(u.row, u.col);
    scene.board.push({
      uid: allocUid(),
      id: tokenId,
      kind: 'token',
      row,
      col,
      dir: normalizeDir(u.dir),
      ownerUid,
    });
  }

  // Restore enemies for normal / unite fields (boss fields generate waves from bossId).
  let skippedEnemies = 0;
  if (!isBoss) {
    const stage = raw?.stages?.[validStage] || null;
    const h = Number(stage?.height) || (GEO.NORMAL_RECT.r1 + 1);
    const w = Number(stage?.width) || (GEO.NORMAL_RECT.c1 + 1);
    const targetPid = player?.playerId || null;
    const allSpawns = Array.isArray(spec?.spawns) ? spec.spawns.filter(isObj) : [];
    const ownSpawns = targetPid
      ? allSpawns.filter((sp) => !sp.sourcePlayerId || sp.sourcePlayerId === targetPid)
      : allSpawns;
    const chosenSpawns = ownSpawns.length ? ownSpawns : allSpawns;
    const specRoutes = Array.isArray(spec?.routes) ? spec.routes : [];

    if (isObj(spec?.enemyOverrides) && Object.keys(spec.enemyOverrides).length) {
      scene.enemyOverrides = JSON.parse(JSON.stringify(spec.enemyOverrides));
    }
    if (Number.isFinite(spec?.flags?.enemyScale)) {
      scene.enemyScale = spec.flags.enemyScale;
    }

    for (const sp of chosenSpawns) {
      const enemyKey = sp.enemyKey || sp.id;
      if (typeof enemyKey !== 'string' || !enemyKey || (raw?.enemies && !raw.enemies[enemyKey])) {
        skippedEnemies++;
        continue;
      }
      const resolvedRoute = isObj(sp.route)
        ? JSON.parse(JSON.stringify(sp.route))
        : (Number.isInteger(sp.routeIndex) && isObj(specRoutes[sp.routeIndex])
          ? JSON.parse(JSON.stringify(specRoutes[sp.routeIndex]))
          : null);
      let pos = Array.isArray(sp.pos) && sp.pos.length >= 2 ? sp.pos.slice(0, 2) : null;
      if (!pos && Array.isArray(resolvedRoute?.start)) pos = resolvedRoute.start.slice(0, 2);
      if (!pos && Array.isArray(resolvedRoute?.waypoints) && Array.isArray(resolvedRoute.waypoints[0])) {
        pos = resolvedRoute.waypoints[0].slice(0, 2);
      }
      const rawR = Number.isInteger(pos?.[0]) ? pos[0] : 2;
      const rawC = Number.isInteger(pos?.[1]) ? pos[1] : Math.max(0, w - 1);
      const [br, bc] = boardTileOf('normal', rawR, rawC);
      const row = Math.max(0, Math.min(h - 1, br));
      const col = Math.max(0, Math.min(w - 1, bc));
      const rec = raw?.enemies?.[enemyKey] || null;
      const motion = resolvedRoute?.motion || rec?.motion || 'WALK';
      const entry = {
        uid: allocUid(),
        id: enemyKey,
        kind: 'enemy',
        row,
        col,
        motion,
        time: Number.isFinite(sp.time) && sp.time >= 0 ? sp.time : 0,
      };
      if (Number.isInteger(sp.count) && sp.count > 1) entry.count = sp.count;
      if (Number.isFinite(sp.interval) && sp.interval > 0) entry.interval = sp.interval;
      if (typeof sp.tag === 'string' && sp.tag) entry.tag = sp.tag;
      if (sp.countInTotal === false) entry.countInTotal = false;
      if (pos) entry.pos = pos;
      if (resolvedRoute) entry.route = resolvedRoute;
      scene.enemies.push(entry);
    }
  }

  scene.nextUid = nextUid;
  return {
    versionId: resolvedVersion,
    scene,
    playerId: player?.playerId || null,
    skippedUnits,
    skippedEnemies,
  };
}

/** Write a one-shot import payload for `/test-scene.html?import=1`. */
export function saveTestSceneImportPayload(payload) {
  try {
    globalThis.localStorage?.setItem(TEST_SCENE_IMPORT_KEY, JSON.stringify({
      v: 1,
      at: Date.now(),
      ...payload,
    }));
    return true;
  } catch {
    return false;
  }
}

/** Read and remove the pending Test Scene import payload (returns null if absent or expired). */
export function consumeTestSceneImportPayload() {
  try {
    const raw = globalThis.localStorage?.getItem(TEST_SCENE_IMPORT_KEY);
    if (!raw) return null;
    globalThis.localStorage?.removeItem(TEST_SCENE_IMPORT_KEY);
    const parsed = JSON.parse(raw);
    if (!isObj(parsed) || !isObj(parsed.scene)) return null;
    return parsed;
  } catch {
    return null;
  }
}
