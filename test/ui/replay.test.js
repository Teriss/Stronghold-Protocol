import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  captureBattleStart, captureBattlePool, captureBattleEnd, captureBattleFinish,
  finalizeMatchReplay, getPendingReplay, clearPendingReplay,
  resetActiveReplayCapture, savePendingReplay, waitForReplayAutoSave, loadReplayRecord, deleteReplayRecord,
  clearAllReplays, refreshReplayIndex, replayIndexStore, pendingReplayStore,
  encodeReplayShareCode, decodeReplayShareCode, sliceSingleBattleReplay,
  anonymizeReplay, checkReplayCompatibility, compareReplayOutcome, replayExportFilename,
  sanitizeSpec, normalizeReplayPackage, MAX_UNITS_PER_PLAYER, MAX_SPAWNS_PER_BATTLE, MAX_ROUTES_PER_BATTLE,
} from '../../public/js/battle/replayStore.js';
import { createReplayContentHandler } from '../../server/http/replayContent.js';
import {
  battlePerspectives, battleSpecToTestScene,
} from '../../public/js/battle/replayToTestScene.js';
import { inspectLiveUnit, formatBuffTitle } from '../../public/js/screens/replay.js';
import { checkBossHitBroadcasts } from '../../public/js/ui/ticker.js';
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

describe('replayStore: auto-save on finalize, opt-out, and sharing', () => {
  beforeEach(async () => {
    resetActiveReplayCapture(null);
    clearPendingReplay();
    await clearAllReplays();
  });

  it('captures battles and auto-saves by default when finalizeMatchReplay() is called', async () => {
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

    // Persists automatically without calling savePendingReplay().
    const saved = await waitForReplayAutoSave();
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

  it('supports opting out of auto-save via autoSave: false and manual savePendingReplay()', async () => {
    const spec1 = makeSpec({ round: 1 });
    captureBattleStart({ battleId: spec1.battleId, fieldId: spec1.fieldId, kind: 'normal', spec: spec1 }, { myId: 'p1', matchKey: 'm1b' });

    const res = {
      seed: 1001,
      durationMs: 30000,
      modeId: 'mode_single_normal',
      difficulty: 'NORMAL',
      roundsPassed: 1,
      victory: true,
      players: [{ playerId: 'p1', seat: 0, name: 'DoctorA', isBot: false, bandId: 'band_01' }],
    };
    const pending = finalizeMatchReplay(res, { myId: 'p1', roomMode: 'solo', autoSave: false });
    assert.ok(pending);
    assert.equal(pendingReplayStore.get().saved, false);

    await refreshReplayIndex();
    assert.equal(replayIndexStore.get().ids.length, 0);
    assert.equal(await loadReplayRecord(pending.id), null);

    const saved = await savePendingReplay();
    assert.ok(saved);
    assert.equal(pendingReplayStore.get().saved, true);
    assert.ok(replayIndexStore.get().ids.includes(saved.id));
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
        { time: 3.5, count: 4, interval: 2, enemyKey: enemyIds[0], pos: [2, 6], sourcePlayerId: 'p1', route: { motion: 'WALK', start: [2, 6], end: [2, 0] } },
        { time: 8.0, enemyKey: enemyIds[1], pos: [1, 6], sourcePlayerId: 'p2', route: { motion: 'WALK', start: [1, 6], end: [1, 0] } },
      ],
    });

    const persp = battlePerspectives(spec);
    assert.equal(persp.length, 2);
    assert.equal(persp[0].playerId, 'p1');
    assert.equal(persp[1].playerId, 'p2');
    assert.equal(persp[1].side, 'R');

    const res1 = battleSpecToTestScene(raw, spec, 'p1', { config: raw.config, bosses: raw.bosses });
    assert.ok(Number.isInteger(res1.scene.board[0].uid));
    assert.ok(Number.isInteger(res1.scene.board[0].items[0].uid));
    assert.ok(Number.isInteger(res1.scene.enemies[0].uid));
    assert.equal(res1.scene.enemies[0].time, 3.5);
    assert.equal(res1.scene.enemies[0].count, 4);
    assert.equal(res1.scene.enemies[0].interval, 2);

    const res2 = battleSpecToTestScene(raw, spec, 'p2', { config: raw.config, bosses: raw.bosses });
    assert.equal(res2.playerId, 'p2');
    assert.equal(res2.scene.board.length, 1);
    assert.ok(Number.isInteger(res2.scene.board[0].uid));
    assert.equal(res2.scene.board[0].id, chessIds[1]);
    assert.equal(res2.scene.board[0].dir, 'LEFT');
    assert.equal(res2.scene.bondLayers[bondIds[1]], 88);
    assert.equal(res2.scene.enemies.length, 1);
    assert.equal(res2.scene.enemies[0].id, enemyIds[1]);
    assert.equal(res2.scene.enemies[0].time, 8.0);
    // Unknown band IDs (`b1`, `b2`) are ignored cleanly.
    assert.equal(res1.scene.bandId, null);
    assert.equal(res2.scene.bandId, null);
  });

  it('transfers the selected player strategy (bandId) from BattleSpec or playerMeta into Test Scene', () => {
    const raw = getData();
    const chessIds = Object.keys(raw.chess).filter((id) => !raw.chess[id]?.isDiy);
    const stageIds = Object.keys(raw.stages).filter((id) => raw.stages[id]?.active);
    const bandIds = Object.keys(raw.bands);
    assert.ok(bandIds.length >= 2);

    const spec = makeSpec({
      round: 10,
      kind: 'normal',
      stageId: stageIds[0],
      players: [
        {
          playerId: 'p1', name: 'Alpha', seat: 0, side: 'L', bandId: bandIds[0],
          bonds: {},
          units: [{ uid: 'u1', kind: 'chess', chessId: chessIds[0], row: 2, col: 3, dir: 'RIGHT', items: [] }],
        },
        {
          playerId: 'p2', name: 'Beta', seat: 1, side: 'R', colOffset: 8,
          bonds: {},
          units: [{ uid: 'u2', kind: 'chess', chessId: chessIds[0], row: 2, col: 3, dir: 'RIGHT', items: [] }],
        },
      ],
    });

    const r1 = battleSpecToTestScene(raw, spec, 'p1', { config: raw.config, bosses: raw.bosses });
    assert.equal(r1.scene.bandId, bandIds[0]);

    const r2 = battleSpecToTestScene(raw, spec, 'p2', {
      config: raw.config,
      bosses: raw.bosses,
      playerMeta: [{ playerId: 'p2', bandId: bandIds[1] }],
    });
    assert.equal(r2.scene.bandId, bandIds[1]);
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

  it('translates internal buff keys into readable Chinese titles with skill, talent, and item attribution', () => {
    const raw = {
      bonds: { siracusa: { name: '叙拉古' } },
      chess: {
        c_aglina: {
          name: '安洁莉娜',
          charId: 'char_291_aglina',
          skill: { name: '秘杖·反重力模式' },
          talents: [{ name: '加速力场' }, { name: '兼职工作' }],
        },
        c_lisa: {
          name: '铃兰',
          charId: 'char_358_lisa',
          skill: { name: '狐火渺然' },
          talents: [{ name: '技力光环·辅助' }, { name: '画地为牢' }],
        },
        c_demetr: {
          name: '贝洛内',
          charId: 'char_4037_demetr',
          skill: { name: '家族惩戒' },
          talents: [{ name: '家族手段' }, { name: '街头直觉' }],
        },
      },
      items: {
        chess_item_1_01_e_a: { name: '维式重锤' },
        chess_item_4_04_e_a: { name: '隐秘斗篷' },
      },
    };
    const demetrUnit = { id: 10, name: '贝洛内', def: raw.chess.c_demetr };
    const lisaUnit = { id: 11, name: '铃兰', skillActive: true, skill: { name: '狐火渺然' }, def: raw.chess.c_lisa };
    const bossUnit = { id: 99, name: '假想敌：铳' };

    assert.equal(formatBuffTitle({ key: 'bond:siracusa' }, raw), '叙拉古盟约');
    assert.equal(formatBuffTitle({ key: 'bond:siracusa:stealth', status: 'stealth' }, raw), '叙拉古盟约 · 隐匿');
    assert.equal(formatBuffTitle({ key: 'aura:spRecovery' }, raw), '光环 · 技力回复');
    assert.equal(formatBuffTitle({ key: 'aglina:field' }, raw), '安洁莉娜 · 天赋「加速力场」');
    assert.equal(formatBuffTitle({ key: 'aglina:weightless', status: 'weightless' }, raw), '安洁莉娜 · 技能「秘杖·反重力模式」 · 失重');
    assert.equal(formatBuffTitle({ key: 'lisa:fox:12' }, raw), '铃兰 · 技能「狐火渺然」');
    assert.equal(formatBuffTitle({ key: 'talent:demetr:means', source: demetrUnit, tags: ['talent'] }, raw), '贝洛内 · 天赋「家族手段」');
    assert.equal(formatBuffTitle({ key: 'fragile', status: 'fragile', source: lisaUnit }, raw), '脆弱 · 铃兰 技能「狐火渺然」');
    assert.equal(formatBuffTitle({ key: 'item:chess_item_4_04_e#0:camou', source: demetrUnit }, raw, 0, null, demetrUnit), '装备「隐秘斗篷」');
    assert.equal(formatBuffTitle({ key: 'stun', status: 'stun', source: demetrUnit, tags: ['item:chess_item_1_01_e#0'] }, raw, 0, null, bossUnit), '晕眩 · 装备「维式重锤」（贝洛内）');
  });

  it('prefers server-recorded replayBattles in finalizeMatchReplay (survives reload)', () => {
    resetActiveReplayCapture(null);
    const pkg = finalizeMatchReplay({
      victory: true,
      roundsPassed: 14,
      modeId: 'mode_multi_hard',
      difficulty: 'HARD',
      seed: 99,
      durationMs: 60000,
      players: [
        { playerId: 'p1', seat: 0, name: 'Teriss' },
        { playerId: 'p2', seat: 1, name: 'AI·华法琳', isBot: true },
      ],
      replayBattles: [
        { battleId: 'b.1.1', fieldId: 'f1', round: 1, kind: 'normal', members: ['p1'], playerMeta: [{ playerId: 'p1', name: 'Teriss', seat: 0 }], spec: makeSpec({ round: 1 }) },
        { battleId: 'b.1.2', fieldId: 'f2', round: 1, kind: 'normal', members: ['p2'], playerMeta: [{ playerId: 'p2', name: 'AI·华法琳', seat: 1 }], spec: makeSpec({ round: 1 }) },
        { battleId: 'b.14.1', fieldId: 'boss', round: 14, kind: 'boss', members: ['p1', 'p2'], playerMeta: [{ playerId: 'p1', name: 'Teriss', seat: 0 }, { playerId: 'p2', name: 'AI·华法琳', seat: 1 }], spec: makeSpec({ round: 14, kind: 'boss' }) },
      ],
    }, { myId: 'p1', roomMode: 'coop' });
    assert.ok(pkg);
    assert.equal(pkg.battles.length, 3);
    assert.equal(pkg.battles[0].round, 1);
    assert.equal(pkg.battles[2].round, 14);
  });

  it('captures b.pool / b.end / expected, anonymizes all players by default, and checks compat/outcome', async () => {
    resetActiveReplayCapture('m_pool');
    const spec = makeSpec({
      round: 14,
      kind: 'boss',
      players: [
        { playerId: 'p1', name: 'Alice', seat: 0, side: 'L', colOffset: 0, board: [], hand: [], bonds: {} },
        { playerId: 'p2', name: 'Bob', seat: 1, side: 'R', colOffset: 8, board: [], hand: [], bonds: {} },
      ],
    });
    spec.cs = 'cs_custom_123';
    spec.scripts = 'evil()';
    spec.token = 'secret_tok';
    captureBattleStart({ battleId: 'b_boss', fieldId: 'f_boss', kind: 'boss', spec }, {
      myId: 'p1',
      matchKey: 'm_pool',
      pub: { round: 14, players: [{ playerId: 'p1', seat: 0, name: 'Alice' }, { playerId: 'p2', seat: 1, name: 'Bob' }] },
    });
    captureBattlePool('b_boss', { tick: 60, hp: 50000, acked: 12000 });
    captureBattleEnd('b_boss', { tick: 180, reason: 'timeout' });
    captureBattleFinish('b_boss', { leaked: 1, killed: 10, bossDamage: 25000, duration: 6 });

    const pkg = finalizeMatchReplay({
      victory: true,
      roundsPassed: 14,
      difficulty: 'NORMAL',
      players: [
        { playerId: 'p1', seat: 0, name: 'Alice' },
        { playerId: 'p2', seat: 1, name: 'Bob' },
      ],
    }, { myId: 'p1', autoSave: false, appVersion: '0.4.1' });

    assert.equal(pkg.appVersion, '0.4.1');
    assert.equal(pkg.cs, 'cs_custom_123');
    assert.equal(pkg.battles[0].inputs.length, 2);
    assert.equal(pkg.battles[0].inputs[0].t, 'pool');
    assert.equal(pkg.battles[0].inputs[1].t, 'end');
    assert.equal(pkg.battles[0].expected.bossDamage, 25000);
    assert.equal(pkg.battles[0].spec.players[0].contentInfo?.funds, undefined);

    const anon = anonymizeReplay(pkg);
    assert.equal(anon.players[0].name, 'P1');
    assert.equal(anon.players[1].name, 'P2');
    assert.equal(anon.battles[0].playerMeta[0].name, 'P1');
    assert.equal(anon.battles[0].spec.players[1].name, 'P2');

    const kept = anonymizeReplay(pkg, { keepPlayerNames: true });
    assert.equal(kept.players[0].name, 'Alice');
    assert.equal(kept.players[1].name, 'Bob');

    const compat = checkReplayCompatibility(pkg, { currentAppVersion: '0.4.2', availableCs: ['vanilla'], vanillaCs: 'vanilla' });
    assert.equal(compat.appVersionMismatch, true);
    assert.equal(compat.missingContentSet, 'cs_custom_123');

    assert.equal(compareReplayOutcome(pkg.battles[0].expected, { leaked: 1, killed: 10, bossDamage: 25000 }).ok, true);
    assert.equal(compareReplayOutcome(pkg.battles[0].expected, { leaked: 2, killed: 10, bossDamage: 25000 }).ok, false);

    const fname = replayExportFilename(pkg, 14);
    assert.match(fname, /v0\.4\.1/);
    assert.match(fname, /-R14\.spreplay\.json$/);
  });

  it('emits BOSS_HIT broadcasts at 20%/50%/80% thresholds and suppresses already-passed thresholds on silent seek', () => {
    const broadcasts = [
      { id: 'comment_boss_hit_1', type: 'BOSS_HIT', priority: 30, text: '{0}博士对敌方领袖造成的伤害超过20%!', textRaw: '<@ba.vup>{0}博士</>对敌方领袖造成的伤害超过20%!', params: ['0.2'] },
      { id: 'comment_boss_hit_2', type: 'BOSS_HIT', priority: 30, text: '{0}博士对敌方领袖造成的伤害超过50%!', textRaw: '<@ba.vup>{0}博士</>对敌方领袖造成的伤害超过50%!', params: ['0.5'] },
      { id: 'comment_boss_hit_3', type: 'BOSS_HIT', priority: 30, text: '{0}博士对敌方领袖造成的伤害超过80%!', textRaw: '<@ba.vup>{0}博士</>对敌方领袖造成的伤害超过80%!', params: ['0.8'] },
    ];
    const players = [{ playerId: 'p1', name: 'Teriss' }, { playerId: 'p2', name: 'P2' }];
    const hitSteps = new Map();
    let seq = 0;

    // Below 20% -> nothing
    let lines = checkBossHitBroadcasts({ byPlayer: { p1: 19000 }, maxHp: 100000, hitSteps, players, broadcasts, round: 14, nextId: () => ++seq });
    assert.equal(lines.length, 0);

    // Crosses 20% -> emits 20%
    lines = checkBossHitBroadcasts({ byPlayer: { p1: 21000 }, maxHp: 100000, hitSteps, players, broadcasts, round: 14, nextId: () => ++seq });
    assert.equal(lines.length, 1);
    assert.equal(lines[0].type, 'BOSS_HIT');
    assert.equal(lines[0].playerId, 'p1');
    assert.match(lines[0].text, /Teriss博士.*20%/);

    // Same tier -> no duplicate
    lines = checkBossHitBroadcasts({ byPlayer: { p1: 35000 }, maxHp: 100000, hitSteps, players, broadcasts, round: 14, nextId: () => ++seq });
    assert.equal(lines.length, 0);

    // Silent seek to 55% for p2 -> pre-seeds step 2 without emitting
    lines = checkBossHitBroadcasts({ byPlayer: { p2: 55000 }, maxHp: 100000, hitSteps, players, broadcasts, round: 14, nextId: () => ++seq, silent: true });
    assert.equal(lines.length, 0);
    assert.equal(hitSteps.get('p2'), 2);

    // Crossing 80% for p2 -> emits 80%
    lines = checkBossHitBroadcasts({ byPlayer: { p2: 81000 }, maxHp: 100000, hitSteps, players, broadcasts, round: 14, nextId: () => ++seq });
    assert.equal(lines.length, 1);
    assert.match(lines[0].text, /P2博士.*80%/);
  });
});

describe('replayStore hardening and on-demand replay content-set endpoint', () => {
  it('strips contentInfo.funds, rejects bad inputs/oversized arrays, and flags missing expected', () => {
    const spec = makeSpec({ round: 1 });
    spec.players[0].contentInfo = { round: 1, funds: 77, shopLevel: 3 };
    const clean = sanitizeSpec(spec);
    assert.ok(clean);
    assert.equal(Object.hasOwn(clean.players[0].contentInfo, 'funds'), false);
    assert.equal(clean.players[0].contentInfo.shopLevel, 3);

    assert.equal(sanitizeSpec({ ...spec, players: [{ playerId: 'p1', units: Array.from({ length: MAX_UNITS_PER_PLAYER + 1 }, (_, i) => ({ chessId: `c_${i}` })) }] }), null);
    assert.equal(sanitizeSpec({ ...spec, spawns: Array.from({ length: MAX_SPAWNS_PER_BATTLE + 1 }, (_, i) => ({ enemyKey: `e_${i}`, time: 0 })) }), null);
    assert.equal(sanitizeSpec({ ...spec, routes: Array.from({ length: MAX_ROUTES_PER_BATTLE + 1 }, () => ({ motion: 'WALK' })) }), null);

    assert.throws(() => normalizeReplayPackage({
      kind: 'stronghold.replay',
      v: 1,
      battles: [{ battleId: 'b1', spec, inputs: [{ tick: 1, t: 'unknown' }] }],
    }));

    assert.deepEqual(compareReplayOutcome(null, { leaked: 0, killed: 1, bossDamage: 0 }), {
      ok: false,
      missingExpected: true,
      diffs: [],
    });
  });

  it('serves cached cs, synthesizes installed plugins on demand, and reports missing/mismatched plugins', async () => {
    const { EventEmitter } = await import('node:events');
    const cachedCs = 'a'.repeat(64);
    const builtCs = 'b'.repeat(64);
    const fakeRegistry = {
      plugin(id) {
        if (id === 'band-alpha') return { status: 'loaded', manifest: { version: '1.0.0' }, content: { hash: 'h1' } };
        if (id === 'band-beta') return { status: 'loaded', manifest: { version: '2.0.0' }, content: { hash: 'h2' } };
        return null;
      },
    };
    const fakeContents = {
      file(cs16, rel) {
        return cs16 === cachedCs.slice(0, 16) && rel === 'index.json' ? { body: Buffer.from('{}') } : null;
      },
      resolve(ids) {
        return {
          ok: true,
          set: {
            cs: builtCs,
            plugins: ids.map((id) => ({ id, version: fakeRegistry.plugin(id).manifest.version })),
          },
        };
      },
    };
    const handler = createReplayContentHandler({ registry: fakeRegistry, contents: fakeContents });

    async function post(body) {
      const req = Object.assign(new EventEmitter(), { method: 'POST', url: '/api/replay/content-set', headers: {} });
      let status = 0;
      let rawBody = '';
      const res = {
        headers: {},
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
        writeHead(s) { status = s; },
        end(chunk) { if (chunk) rawBody += String(chunk); },
      };
      const done = handler.handle(req, res);
      req.emit('data', Buffer.from(JSON.stringify(body)));
      req.emit('end');
      await done;
      return { status, body: JSON.parse(rawBody) };
    }

    // 1. Cached cs hit
    const r1 = await post({ expectedCs: cachedCs, plugins: ['band-missing@1.0.0'] });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.ok, true);
    assert.equal(r1.body.cached, true);
    assert.equal(r1.body.cs, cachedCs);

    // 2. Missing plugin reported
    const r2 = await post({ plugins: ['band-alpha@1.0.0', 'band-missing@1.0.0'] });
    assert.equal(r2.body.ok, false);
    assert.equal(r2.body.reason, 'missing-plugins');
    assert.deepEqual(r2.body.missing, ['band-missing@1.0.0']);

    // 3. On-demand synthesis with version mismatch warning
    const r3 = await post({ version: 'act3autochess@V3_1_1', plugins: ['band-alpha@1.0.0', 'band-beta@1.0.0'], expectedCs: builtCs });
    assert.equal(r3.body.ok, true);
    assert.equal(r3.body.cs, builtCs);
    assert.equal(r3.body.matched, true);
    assert.equal(r3.body.mismatched.length, 1);
    assert.equal(r3.body.mismatched[0].id, 'band-beta');
  });
});
