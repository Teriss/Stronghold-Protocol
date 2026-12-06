import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  captureBattleStart, finalizeMatchReplay, getPendingReplay, clearPendingReplay,
  resetActiveReplayCapture, savePendingReplay, loadReplayRecord, deleteReplayRecord,
  clearAllReplays, refreshReplayIndex, replayIndexStore, pendingReplayStore,
  encodeReplayShareCode, decodeReplayShareCode, sliceSingleBattleReplay,
} from '../../public/js/battle/replayStore.js';
import {
  battlePerspectives, battleSpecToTestScene,
} from '../../public/js/battle/replayToTestScene.js';
import { inspectLiveUnit } from '../../public/js/screens/replay.js';
import { getData } from '../../server/data.js';

function makeSpec({ round = 1, kind = 'normal', players = null, spawns = null, stageId = 'act1autochess_m01', bossId = null } = {}) {
  return {
    v: 1,
    battleId: `b_${round}_${kind}`,
    fieldId: `f_${round}`,
    kind,
    seed: 12345 + round,
    modeId: 'mode_single_normal',
    round,
    stageId,
    bossId,
    rect: kind === 'boss' ? { r0: 0, r1: 5, c0: 0, c1: 15 } : { r0: 0, r1: 5, c0: 0, c1: 7 },
    players: players || [
      {
        playerId: 'p1',
        name: 'DoctorA',
        seat: 0,
        side: 'L',
        bandId: 'band_01',
        bonds: { yanShip: { layers: 35, active: true } },
        units: [
          { uid: 'u1', kind: 'chess', chessId: 'chess_char_1_01_a', row: 2, col: 3, dir: 'RIGHT', items: [] },
        ],
      },
    ],
    spawns: spawns || [
      { time: 1, enemyKey: 'enemy_1000_gopro', pos: [2, 7], sourcePlayerId: 'p1', route: { motion: 'WALK', start: [2, 7], end: [2, 0] } },
    ],
    routes: [],
    flags: {},
  };
}

describe('replayStore: capture without auto-save, manual save, and sharing', () => {
  beforeEach(async () => {
    resetActiveReplayCapture(null);
    clearPendingReplay();
    await clearAllReplays();
  });

  it('captures battles in memory and does NOT auto-save until savePendingReplay() is called', async () => {
    const spec1 = makeSpec({ round: 1 });
    const spec2 = makeSpec({ round: 2 });
    captureBattleStart({ battleId: spec1.battleId, fieldId: spec1.fieldId, kind: 'normal', spec: spec1 }, { myId: 'p1', matchKey: 'm1' });
    captureBattleStart({ battleId: spec2.battleId, fieldId: spec2.fieldId, kind: 'normal', spec: spec2 }, { myId: 'p1', matchKey: 'm1' });

    const res = {
      seed: 999,
      durationMs: 60000,
      modeId: 'mode_single_normal',
      difficulty: 'NORMAL',
      roundsPassed: 2,
      victory: true,
      players: [{ playerId: 'p1', seat: 0, name: 'DoctorA', isBot: false, bandId: 'band_01' }],
    };
    const pending = finalizeMatchReplay(res, { myId: 'p1', roomMode: 'solo' });
    assert.ok(pending);
    assert.equal(pending.battles.length, 2);
    assert.equal(pendingReplayStore.get().battleCount, 2);
    assert.equal(pendingReplayStore.get().saved, false);

    // Must NOT be persisted automatically.
    await refreshReplayIndex();
    assert.equal(replayIndexStore.get().ids.length, 0);
    assert.equal(await loadReplayRecord(pending.id), null);

    // Manual save persists it and updates reactive stores.
    const saved = await savePendingReplay();
    assert.ok(saved);
    assert.equal(pendingReplayStore.get().saved, true);
    assert.ok(replayIndexStore.get().ids.includes(saved.id));

    const loaded = await loadReplayRecord(saved.id);
    assert.ok(loaded);
    assert.equal(loaded.battles.length, 2);
    assert.equal(loaded.battles[0].round, 1);
    assert.equal(loaded.battles[1].round, 2);

    await deleteReplayRecord(saved.id);
    assert.equal(await loadReplayRecord(saved.id), null);
    assert.equal(getPendingReplay()?.id, saved.id);
  });

  it('encodes and decodes full and single-round share codes round-trip', async () => {
    const spec1 = makeSpec({ round: 1 });
    const spec2 = makeSpec({ round: 14, kind: 'boss', bossId: 'boss_1' });
    captureBattleStart({ battleId: spec1.battleId, kind: 'normal', spec: spec1 }, { myId: 'p1', matchKey: 'm2' });
    captureBattleStart({ battleId: spec2.battleId, kind: 'boss', spec: spec2 }, { myId: 'p1', matchKey: 'm2' });
    const pkg = finalizeMatchReplay({
      seed: 777, durationMs: 120000, modeId: 'mode_single_normal', difficulty: 'HARD', roundsPassed: 14, victory: true,
      players: [{ playerId: 'p1', seat: 0, name: 'DoctorA', isBot: false }],
    }, { myId: 'p1', roomMode: 'solo' });

    const code = await encodeReplayShareCode(pkg);
    assert.ok(code.startsWith('SPREP1:') || code.startsWith('SPREP0:'));
    const decoded = await decodeReplayShareCode(code);
    assert.equal(decoded.battles.length, 2);
    assert.equal(decoded.imported, true);
    assert.equal(decoded.battles[1].kind, 'boss');

    const single = sliceSingleBattleReplay(pkg, 1);
    assert.equal(single.battles.length, 1);
    assert.equal(single.battles[0].round, 14);
    const singleCode = await encodeReplayShareCode(single);
    const singleDecoded = await decodeReplayShareCode(singleCode);
    assert.equal(singleDecoded.battles.length, 1);
    assert.equal(singleDecoded.battles[0].round, 14);
  });
});

describe('replayToTestScene: multi-player perspective selection and conversion', () => {
  it('lists multiple perspectives and converts chosen player into a valid Test Scene', () => {
    const raw = getData();
    const chessIds = Object.keys(raw.chess).filter((id) => !raw.chess[id]?.isDiy);
    const itemIds = Object.keys(raw.items).filter((id) => raw.items[id]?.itemType === 'EQUIP');
    const enemyIds = Object.keys(raw.enemies);
    const bondIds = Object.keys(raw.bonds);
    const stageIds = Object.keys(raw.stages).filter((id) => raw.stages[id]?.active);

    const spec = makeSpec({
      round: 14,
      kind: 'normal',
      stageId: stageIds[0],
      players: [
        {
          playerId: 'p1', name: 'Alpha', seat: 0, side: 'L', bandId: 'b1',
          bonds: { [bondIds[0]]: { layers: 42 } },
          units: [{ uid: 'u1', kind: 'chess', chessId: chessIds[0], row: 2, col: 3, dir: 'RIGHT', items: [itemIds[0]] }],
        },
        {
          playerId: 'p2', name: 'Beta', seat: 1, side: 'R', colOffset: 8, bandId: 'b2',
          bonds: { [bondIds[1]]: { layers: 88 } },
          units: [{ uid: 'u2', kind: 'chess', chessId: chessIds[1], row: 1, col: 4, dir: 'LEFT', items: [] }],
        },
      ],
      spawns: [
        { time: 0, enemyKey: enemyIds[0], pos: [2, 6], sourcePlayerId: 'p1', route: { motion: 'WALK', start: [2, 6], end: [2, 0] } },
        { time: 0, enemyKey: enemyIds[1], pos: [1, 6], sourcePlayerId: 'p2', route: { motion: 'WALK', start: [1, 6], end: [1, 0] } },
      ],
    });

    const persp = battlePerspectives(spec);
    assert.equal(persp.length, 2);
    assert.equal(persp[0].playerId, 'p1');
    assert.equal(persp[1].playerId, 'p2');
    assert.equal(persp[1].side, 'R');

    const res2 = battleSpecToTestScene(raw, spec, 'p2', { config: raw.config, bosses: raw.bosses });
    assert.equal(res2.playerId, 'p2');
    assert.equal(res2.scene.board.length, 1);
    assert.equal(res2.scene.board[0].id, chessIds[1]);
    assert.equal(res2.scene.board[0].dir, 'LEFT');
    assert.equal(res2.scene.bondLayers[bondIds[1]], 88);
    assert.equal(res2.scene.enemies.length, 1);
    assert.equal(res2.scene.enemies[0].id, enemyIds[1]);
  });
});

describe('inspectLiveUnit: live stats and Buff extraction', () => {
  it('extracts live stats, active flags, and formatted Buff list', () => {
    const mockBattle = {
      units: [
        {
          id: 7,
          side: 'ally',
          isToken: false,
          defId: 'chess_test',
          name: 'TestOp',
          alive: true,
          downed: false,
          row: 2,
          col: 3,
          dir: 'RIGHT',
          hp: 1500,
          sp: 12,
          skill: { name: 'Overload', spCost: 20 },
          skillActive: false,
          items: ['item_a'],
          base: { maxHp: 2000, atk: 500, def: 200, res: 10, baseAttackTime: 1.0, blockCnt: 2, moveSpeed: 0 },
          _s: { maxHp: 2400, atk: 650, def: 200, res: 15, attackInterval: 0.8, blockCnt: 3, moveSpeed: 0, flags: { stealth: true } },
          buffs: [
            { key: 'skill_atk', stacks: 2, timeLeft: 8.5, mods: { atkPct: 0.15, aspd: 20 } },
            { key: 'shield_fx', stacks: 1, timeLeft: Infinity, shield: 500 },
            { key: 'cold', status: 'cold', stacks: 1, timeLeft: 4.0, flags: { cold: true }, mods: { aspd: -30 } },
          ],
        },
      ],
    };
    const info = inspectLiveUnit(mockBattle, 7, {});
    assert.ok(info);
    assert.equal(info.name, 'TestOp');
    assert.equal(info.stats.atk, 650);
    assert.equal(info.stats.base.atk, 500);
    assert.equal(info.buffs.length, 3);
    assert.equal(info.buffs[0].stacks, 2);
    assert.equal(info.buffs[1].timeLeft, null);
    assert.equal(info.activeFlags.length, 1);
    assert.equal(info.activeFlags[0].key, 'stealth');
  });
});
