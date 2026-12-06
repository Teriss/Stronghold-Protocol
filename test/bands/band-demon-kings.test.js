import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadData } from '../../server/data.js';
import { DataSource } from '../../server/sim/simdata.js';
import { setGameData } from '../../server/sim/content/support/index.js';
import { SharedPool } from '../../server/match/pool.js';
import { createRegistry } from '../../server/match/effectsMeta.js';
import { makeMatch } from '../match/harness.js';
import { makeBattle, enemyRec } from '../helpers/battleHarness.js';
import { beginCommandPrep, commandView, commandBattleInput } from '../../server/match/bandCommands.js';
import { expandRecords } from '../../shared/plugins/records.js';
import { validateData } from '../../shared/plugins/validate.js';
import { createPluginRegistry } from '../../server/plugins/registry.js';
import { createVisualSets } from '../../server/plugins/visualSet.js';
import { createContentSets } from '../../server/plugins/contentSets.js';
import { createRoomSets } from '../../server/plugins/roomSets.js';
import { allowedBands } from '../../public/js/screens/bandDraft.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const v3Data = loadData(fileURLToPath(new URL('../../data/versions/act3autochess-v3_1', import.meta.url)), { log: { warn() {} } });

const PLUGIN_ID = 'band-demon-kings';
const THERESIS_ID = 'band_x_band_demon_kings_theresis';
const THERESIA_ID = 'band_x_band_demon_kings_theresia';
const AMIYA_ID = 'band_x_band_demon_kings_amiya';

const RECORDS = [
  { file: 'effects', id: 'effect_x_band_demon_kings_theresis_1', base: 'aceffect_band_88', set: { effectType: 'BAND_SKILL', name: '万魂铸锋', buffs: [], params: {} } },
  { file: 'effects', id: 'effect_x_band_demon_kings_theresis_2', base: 'aceffect_band_88', set: { effectType: 'BAND_SKILL', name: '黑冠绝断', buffs: [], params: {} } },
  {
    file: 'effects',
    id: 'effect_x_band_demon_kings_theresis_tag_1',
    base: 'eff_band17',
    set: {
      effectType: 'BAND_SKILL',
      name: '万魂铸锋',
      buffs: [{ key: 'env_gbuff_new_with_verify', countType: 'NONE', bb: { drain_pct: 0.03, atk: 0.4, true_atk_scale: 0.35, execute_hp_pct: 0.15 }, bbStr: { key: 'custom_band_theresis_blade' } }],
      params: { drain_pct: 0.03, atk: 0.4, true_atk_scale: 0.35, execute_hp_pct: 0.15, key: 'custom_band_theresis_blade' },
    },
  },
  {
    file: 'effects',
    id: 'effect_x_band_demon_kings_theresis_tag_2',
    base: 'eff_band17',
    set: {
      effectType: 'BAND_SKILL',
      name: '黑冠绝断',
      buffs: [{
        key: 'env_gbuff_new_with_verify',
        countType: 'NONE',
        bb: { drain_pct: 0.03, atk: 0.4, true_atk_scale: 0.35, execute_hp_pct: 0.15, solo_atk: 0.75, solo_true_atk_scale: 0.55, solo_kill_heal_pct: 0.15, solo_kill_sp: 2 },
        bbStr: { key: 'custom_band_theresis_blade' },
      }],
      params: { drain_pct: 0.03, atk: 0.4, true_atk_scale: 0.35, execute_hp_pct: 0.15, solo_atk: 0.75, solo_true_atk_scale: 0.55, solo_kill_heal_pct: 0.15, solo_kill_sp: 2, key: 'custom_band_theresis_blade' },
    },
  },
  { file: 'effects', id: 'effect_x_band_demon_kings_theresia_1', base: 'aceffect_band_88', set: { effectType: 'BAND_SKILL', name: '巴别塔的回响', buffs: [], params: {} } },
  { file: 'effects', id: 'effect_x_band_demon_kings_amiya_locked', base: 'aceffect_band_88', set: { effectType: 'BAND_SKILL', name: '万物归源', buffs: [], params: {} } },
  { file: 'effects', id: 'effect_x_band_demon_kings_amiya_active', base: 'aceffect_band_88', set: { effectType: 'BAND_SKILL', name: '万物归源', buffs: [], params: {} } },
  {
    file: 'effects',
    id: 'effect_x_band_demon_kings_amiya_complete',
    base: 'eff_band17',
    set: {
      effectType: 'BAND_SKILL',
      name: '万物归源·内化宇宙',
      buffs: [{ key: 'env_gbuff_new_with_verify', countType: 'NONE', bb: { atk: 0.15, true_pct: 0.15 }, bbStr: { key: 'custom_band_amiya_assimilate' } }],
      params: { atk: 0.15, true_pct: 0.15, key: 'custom_band_amiya_assimilate' },
    },
  },
  {
    file: 'bands',
    id: THERESIS_ID,
    base: 'band_shield',
    set: {
      sortId: 44,
      name: '魔王·特蕾西斯',
      modeTypeList: null,
      totalHp: 24,
      inactiveModeIds: [],
      effectId: 'effect_x_band_demon_kings_theresis_1',
      effectName: '万魂铸锋',
      buffs: [],
      params: {},
      bandType: 'GENERAL',
      bondIds: [],
      skills: [
        {
          effectId: 'effect_x_band_demon_kings_theresis_1',
          type: 'ACTIVE',
          cost: 1,
          availType: 'ROUND_RESET',
          availCount: 1,
          unlockType: 'band_skill_load_by_round',
          unlockParam: ['7'],
          minorUnlock: false,
          next: 'effect_x_band_demon_kings_theresis_2',
          targetType: 'COMMON_CHESS',
          targetFilterType: 'CHAR',
          targetTip: 'AUTO_CHESS_BANDSKILL_TIPS_OPEARTOR_BATTLE',
          unusableAtSpecialRecruit: false,
          desc: '万魂铸锋',
          descRaw: '万魂铸锋',
          buffs: [{ key: 'skill_mark_char_inst_tag', countType: 'NONE', bb: {}, bbStr: { tag: 'effect_x_band_demon_kings_theresis_tag_1' } }],
        },
        {
          effectId: 'effect_x_band_demon_kings_theresis_2',
          type: 'ACTIVE',
          cost: 1,
          availType: 'ROUND_RESET',
          availCount: 1,
          unlockType: 'band_skill_load',
          unlockParam: [],
          minorUnlock: false,
          next: null,
          targetType: 'COMMON_CHESS',
          targetFilterType: 'CHAR',
          targetTip: 'AUTO_CHESS_BANDSKILL_TIPS_OPEARTOR_BATTLE',
          unusableAtSpecialRecruit: false,
          desc: '黑冠绝断',
          descRaw: '黑冠绝断',
          buffs: [{ key: 'skill_mark_char_inst_tag', countType: 'NONE', bb: {}, bbStr: { tag: 'effect_x_band_demon_kings_theresis_tag_2' } }],
        },
      ],
    },
  },
  {
    file: 'bands',
    id: THERESIA_ID,
    base: 'band_support',
    set: {
      sortId: 44,
      name: '魔王·特雷西亚',
      modeTypeList: null,
      totalHp: 25,
      inactiveModeIds: [],
      effectId: 'effect_x_band_demon_kings_theresia_1',
      effectName: '巴别塔的回响',
      buffs: [],
      params: {},
      bandType: 'GENERAL',
      bondIds: [],
      skills: [
        {
          effectId: 'effect_x_band_demon_kings_theresia_1',
          type: 'ACTIVE',
          cost: 0,
          availType: 'ROUND_RESET',
          availCount: 2,
          unlockType: 'band_skill_load',
          unlockParam: [],
          minorUnlock: false,
          next: null,
          targetType: 'NO_TARGET',
          targetFilterType: null,
          targetTip: null,
          unusableAtSpecialRecruit: true,
          desc: '巴别塔的回响',
          descRaw: '巴别塔的回响',
          buffs: [{ key: 'skill_recall_sold_char_offer', countType: 'NONE', bb: { sell_per_charge: 4 }, bbStr: {} }],
        },
      ],
    },
  },
  {
    file: 'bands',
    id: AMIYA_ID,
    base: 'band_jenga',
    set: {
      sortId: 44,
      name: '魔王·阿米娅',
      modeTypeList: null,
      totalHp: 21,
      inactiveModeIds: [],
      effectId: 'effect_x_band_demon_kings_amiya_locked',
      effectName: '万物归源',
      buffs: [],
      params: {},
      bandType: 'GENERAL',
      bondIds: [],
      skills: [
        {
          effectId: 'effect_x_band_demon_kings_amiya_locked',
          type: 'NONE',
          cost: 0,
          availType: 'DEFAULT',
          availCount: 0,
          unlockType: 'band_skill_load_by_round',
          unlockParam: ['5'],
          minorUnlock: false,
          next: 'effect_x_band_demon_kings_amiya_active',
          targetType: null,
          targetFilterType: null,
          targetTip: null,
          unusableAtSpecialRecruit: false,
          desc: '万物归源-未解锁',
          descRaw: '万物归源-未解锁',
          buffs: [],
        },
        {
          effectId: 'effect_x_band_demon_kings_amiya_active',
          type: 'ACTIVE',
          cost: 2,
          availType: 'ALL_LIMIT',
          availCount: 2,
          unlockType: 'band_skill_load',
          unlockParam: [],
          minorUnlock: false,
          next: null,
          targetType: 'COMMON_CHESS',
          targetFilterType: 'CHAR',
          targetTip: 'AUTO_CHESS_BANDSKILL_TIPS_OPEARTOR_BATTLE',
          unusableAtSpecialRecruit: false,
          desc: '万物归源',
          descRaw: '万物归源',
          buffs: [{ key: 'skill_assimilate_char_bond', countType: 'NONE', bb: { max_uses: 2, complete_atk: 0.15, complete_true_pct: 0.15 }, bbStr: { tag: 'effect_x_band_demon_kings_amiya_complete' } }],
        },
      ],
    },
  },
];

const expanded = expandRecords(v3Data, RECORDS, { pluginId: PLUGIN_ID });
const composedData = expanded.data;

before(() => setGameData(composedData));
after(() => setGameData(null));

function makeDemonMatch(t, bandId, seed = 2026) {
  const h = makeMatch({ data: composedData, mode: 'coop', humans: 2, bots: 0, fake: true, seed, registry: createRegistry() }).start();
  t.after(() => { assert.equal(h.m.errorCount, 0); h.m.dispose(); });
  h.m.disabledBonds = [];
  h.m.bannedChess = [];
  h.m.pool = new SharedPool(h.m.gd);
  h.toPrep(1);
  const ps = h.ps('p_0');
  ps.bandId = bandId;
  ps.lp = h.m.gd.startLp(bandId);
  ps.funds = 100;
  ps.offers = [];
  ps.commandDrafts = [];
  ps.recompute();
  beginCommandPrep(ps);
  return { h, ps };
}

function advancePrep(m, ps, round) {
  ps.endPrep();
  m.round = round;
  ps.ready = false;
  ps.funds = 100;
  ps.round = { refreshes: 0, buys: 0, sells: 0, spent: 0, gainedChess: 0, arts: 0 };
  beginCommandPrep(ps);
  m.dispatch(ps, 'onPrepStart', { round });
  ps.recompute();
}

test('Demon King records pass validation and sort cleanly inside GENERAL', () => {
  assert.deepEqual(expanded.problems, []);
  assert.deepEqual(validateData(composedData, { vanilla: v3Data }), []);

  const ordered = allowedBands(Object.values(composedData.bands), 'MULTI');
  for (const id of [THERESIS_ID, THERESIA_ID, AMIYA_ID]) {
    const idx = ordered.findIndex((b) => b.bandId === id);
    assert.ok(idx > 0);
    assert.equal(ordered[idx].bandType, 'GENERAL');
  }
  const firstBondRel = ordered.findIndex((b) => b.bandType === 'BONDRELEVANT');
  for (const id of [THERESIS_ID, THERESIA_ID, AMIYA_ID]) {
    assert.ok(ordered.findIndex((b) => b.bandId === id) < firstBondRel);
  }
});

test('魔王·特蕾西斯: upgrades at round 7; battle mark drains HP, adds ATK + true rider, executes non-boss <15%, and empowers when isolated', (t) => {
  const { h, ps } = makeDemonMatch(t, THERESIS_ID, 7);
  assert.equal(ps.lp, 24);
  assert.equal(commandView(ps).effectId, 'effect_x_band_demon_kings_theresis_1');
  assert.equal(commandView(ps).currentCost, 1);

  const opRec = Object.values(composedData.chess).find((c) => !c.isGolden && !c.isDiy && c.position === 'MELEE' && c.tier === 2);
  const piece = ps.acquireChess(opRec.chessId, { silent: true });
  assert.ok(ps.useCommand('effect_x_band_demon_kings_theresis_1', { uid: piece.uid }).ok);
  assert.equal(commandView(ps).usesLeft, 0);

  // Round 7 upgrades to 黑冠绝断
  advancePrep(h.m, ps, 7);
  assert.equal(commandView(ps).effectId, 'effect_x_band_demon_kings_theresis_2');
  assert.ok(ps.useCommand('effect_x_band_demon_kings_theresis_2', { uid: piece.uid }).ok);
  const bi = commandBattleInput(ps, [{ uid: piece.uid, kind: 'chess', chessId: piece.id, row: 10, col: 6, dir: 'R', items: [] }]);
  assert.equal(bi.commandMarks.length, 1);

  // Battle check 1: 1级 万魂铸锋 (+40% ATK, 3% HP drain, 35% true rider, execute <15% non-boss, no execute on boss)
  const runBlade = ({ tag, isolated, boss }) => {
    const enemyKey = boss ? 'test_boss' : 'test_mob';
    const bData = new DataSource({
      ...composedData,
      enemies: {
        ...composedData.enemies,
        [enemyKey]: enemyRec({
          key: enemyKey,
          rank: boss ? 'BOSS' : 'NORMAL',
          maxHp: 10000,
          def: 5000,
          res: 0,
          atk: 0,
          moveSpeed: 0.1,
        }),
      },
    });
    const units = [{ uid: 1, kind: 'chess', chessId: opRec.chessId, row: 10, col: 6, dir: 'R', items: [] }];
    if (!isolated) units.push({ uid: 2, kind: 'chess', chessId: opRec.chessId, row: 10, col: 5, dir: 'R', items: [] });
    const bh = makeBattle({
      data: bData,
      content: 'full',
      autoFinish: false,
      timeLimit: 10,
      players: [{
        playerId: 'p0',
        seat: 0,
        side: 'L',
        bonds: {},
        bandId: THERESIS_ID,
        commandEffectId: tag === 'effect_x_band_demon_kings_theresis_tag_2' ? 'effect_x_band_demon_kings_theresis_2' : 'effect_x_band_demon_kings_theresis_1',
        commandMarks: [{ id: 1, uid: 1, tag }],
        units,
      }],
      enemies: [{ key: enemyKey, time: 0.1, pos: [10, 6] }],
    });
    const b = bh.battle;
    const trueHits = [];
    const execHits = [];
    const drains = [];
    b.on('damaged', (c) => {
      if (c.dmg?.tags?.includes('command:theresis')) trueHits.push(c.amount);
      if (c.dmg?.tags?.includes('execute')) execHits.push(c.amount);
      if (c.dmg?.tags?.includes('command:theresis:drain')) drains.push(c.amount);
    });
    bh.run(0.3);
    const u = bh.unit(1);
    const e = b.enemies[0];
    const atkAtStart = u.s.atk;
    // Run 2.2s to confirm 1s HP drain ticks + true damage rider
    bh.run(2.2);
    // Drop enemy below 15% HP and let u hit it once to verify execute rule
    if (e && e.alive) {
      e.hp = Math.floor(e.s.maxHp * 0.12);
      b.forceAttack(u, e);
      bh.run(0.2);
    }
    return { u, e, atkAtStart, trueHits, execHits, drains, baseAtk: opRec.stats.atk };
  };

  const lv1 = runBlade({ tag: 'effect_x_band_demon_kings_theresis_tag_1', isolated: true, boss: false });
  assert.ok(lv1.atkAtStart > lv1.baseAtk * 1.38 && lv1.atkAtStart < lv1.baseAtk * 1.42, `lv1 ATK ${lv1.atkAtStart} ≈ 1.4x ${lv1.baseAtk}`);
  assert.ok(lv1.drains.length >= 1, 'HP drain ticks every 1s');
  assert.ok(lv1.trueHits.length >= 1, 'true damage rider procs on hit');
  assert.ok(lv1.execHits.length >= 1 && !lv1.e.alive, 'non-boss below 15% HP is executed');

  const lv1Boss = runBlade({ tag: 'effect_x_band_demon_kings_theresis_tag_1', isolated: true, boss: true });
  assert.equal(lv1Boss.execHits.length, 0, 'BOSS is never executed');

  const lv2Crowd = runBlade({ tag: 'effect_x_band_demon_kings_theresis_tag_2', isolated: false, boss: false });
  assert.ok(lv2Crowd.atkAtStart < lv2Crowd.baseAtk * 1.45, 'lv2 with adjacent ally stays at +40% ATK');

  const lv2Solo = runBlade({ tag: 'effect_x_band_demon_kings_theresis_tag_2', isolated: true, boss: false });
  assert.ok(lv2Solo.atkAtStart > lv2Solo.baseAtk * 1.72, `lv2 isolated ATK ${lv2Solo.atkAtStart} ≈ 1.75x ${lv2Solo.baseAtk}`);
});

test('魔王·特雷西亚: 4 sells per charge, persists progress & charges across rounds, 2 uses/round, recalls up to current shop slot cap without gear', (t) => {
  const { h, ps } = makeDemonMatch(t, THERESIA_ID, 19);
  assert.equal(ps.lp, 25);
  assert.equal(commandView(ps).usesLeft, 0);

  const tier1Ops = Object.values(composedData.chess).filter((c) => !c.isGolden && !c.isDiy && c.tier === 1).slice(0, 6);
  assert.ok(tier1Ops.length >= 5, 'need >= 5 distinct tier-1 operators');

  // Sell 3 in Round 1 -> progress 3/4, 0 charges
  for (let i = 0; i < 3; i++) {
    const p = ps.acquireChess(tier1Ops[i].chessId, { silent: true });
    assert.ok(ps.sell(p.uid).ok);
  }
  assert.equal(ps.counters['command:theresia:sold'], 3);
  assert.equal(ps.counters['command:theresia:charges'] || 0, 0);

  // Round 2: progress 3/4 persists! Selling 1 more -> 1 charge; selling 8 more -> 3 charges total
  advancePrep(h.m, ps, 2);
  assert.equal(ps.counters['command:theresia:sold'], 3);
  for (let i = 0; i < 9; i++) {
    const p = ps.acquireChess(tier1Ops[i % 5].chessId, { silent: true });
    assert.ok(ps.sell(p.uid).ok);
  }
  assert.equal(ps.counters['command:theresia:charges'], 3);
  assert.equal(commandView(ps).usesLeft, 2, 'capped at 2 uses per round even with 3 stored charges');

  // Shop level 1 -> shopSlots.chess = 3 -> recall offer has 3 slots, all chess, no items
  ps.shop.level = 1;
  assert.ok(ps.useCommand('effect_x_band_demon_kings_theresia_1', {}).ok);
  assert.equal(ps.offers.length, 1);
  assert.equal(ps.offers[0].slots.length, ps.gd.shopSlots(1).chess);
  assert.ok(ps.offers[0].slots.every((s) => s.kind === 'chess' && s.price === 0));
  ps.offers = [];

  // Upgrade shop to level 4 -> shopSlots.chess = 5 -> 2nd recall in same round offers 5 slots
  ps.shop.level = 4;
  assert.ok(ps.useCommand('effect_x_band_demon_kings_theresia_1', {}).ok);
  assert.equal(ps.offers.length, 1);
  assert.equal(ps.offers[0].slots.length, ps.gd.shopSlots(4).chess);
  ps.offers = [];

  // 3rd use in same round is blocked (2/round limit), 1 stored charge remains for Round 3
  assert.equal(commandView(ps).usesLeft, 0);
  assert.ok(ps.useCommand('effect_x_band_demon_kings_theresia_1', {}).error);
  assert.equal(ps.counters['command:theresia:charges'], 1);

  advancePrep(h.m, ps, 3);
  assert.equal(commandView(ps).usesLeft, 1);
  assert.ok(ps.useCommand('effect_x_band_demon_kings_theresia_1', {}).ok);
  assert.equal(ps.counters['command:theresia:charges'], 0);
});

test('魔王·阿米娅: unlocks at round 5, costs 2, max 2 uses; permanently adds +1 first bond count and activates +15% ATK & 15% true conversion at 2/2', (t) => {
  const { h, ps } = makeDemonMatch(t, AMIYA_ID, 31);
  assert.equal(ps.lp, 21);
  assert.equal(commandView(ps).reason, 'locked');

  advancePrep(h.m, ps, 4);
  assert.equal(commandView(ps).reason, 'locked');

  advancePrep(h.m, ps, 5);
  assert.equal(commandView(ps).effectId, 'effect_x_band_demon_kings_amiya_active');
  assert.equal(commandView(ps).currentCost, 2);
  assert.equal(commandView(ps).usesLeft, 2);

  // Pick a core-bond operator and equip an item on it to verify item returns on assimilation
  const coreOp = Object.values(composedData.chess).find((c) => !c.isGolden && !c.isDiy && composedData.bonds[c.bonds?.[0]]?.isCore);
  const coreBondId = coreOp.bonds[0];
  const p1 = ps.acquireChess(coreOp.chessId, { silent: true });
  const equipRec = Object.values(composedData.items).find((it) => it.itemType === 'EQUIP' && !it.isGolden && !/装备时销毁/.test(it.desc || ''));
  const it1 = ps.acquireItem(equipRec.id, { silent: true });
  assert.ok(ps.equip(it1.uid, p1.uid).ok);

  const fundsBefore = ps.funds;
  assert.ok(ps.useCommand('effect_x_band_demon_kings_amiya_active', { uid: p1.uid }).ok);
  assert.equal(ps.funds, fundsBefore - 2, 'pays 2 gold and does not refund sell price');
  assert.equal(ps.find(p1.uid), null, 'assimilated operator is destroyed');
  assert.ok(ps.find(it1.uid), 'equipped item is safely returned to hand/temp');
  assert.equal(ps.bondCountBonus[coreBondId], 1);
  assert.equal(ps.bonds[coreBondId].count, 1, 'permanent +1 bond count reflected in computeBonds');
  assert.equal(commandView(ps).usesLeft, 1);
  assert.equal(commandView(ps).reason, null);
  assert.ok(!ps.commandMarks.some((m) => m.tag === 'effect_x_band_demon_kings_amiya_complete'), 'complete mark does not activate after 1st use');

  // 2nd assimilation completes 2/2 and adds persistent battle mark
  const p2 = ps.acquireChess(coreOp.chessId, { silent: true });
  assert.ok(ps.useCommand('effect_x_band_demon_kings_amiya_active', { uid: p2.uid }).ok);
  assert.equal(ps.funds, fundsBefore - 4);
  assert.equal(ps.find(p2.uid), null);
  assert.equal(ps.bondCountBonus[coreBondId], 2);
  assert.equal(ps.bonds[coreBondId].count, 2);
  assert.equal(commandView(ps).usesLeft, 0);
  assert.equal(commandView(ps).reason, 'exhausted');
  assert.ok(ps.commandMarks.some((m) => m.tag === 'effect_x_band_demon_kings_amiya_complete' && m.persistent));

  // Round 10: still exhausted (2-use match cap) and persistent mark survives
  advancePrep(h.m, ps, 10);
  assert.equal(commandView(ps).usesLeft, 0);
  assert.equal(commandView(ps).reason, 'exhausted');
  const p3 = ps.acquireChess(coreOp.chessId, { silent: true });
  assert.ok(ps.useCommand('effect_x_band_demon_kings_amiya_active', { uid: p3.uid }).error);
  assert.ok(ps.commandMarks.some((m) => m.tag === 'effect_x_band_demon_kings_amiya_complete' && m.persistent));

  // Battle check: active core bond operator gets +15% ATK & 15% damage converted to true damage
  const bData = new DataSource({
    ...composedData,
    enemies: {
      ...composedData.enemies,
      armored: enemyRec({ key: 'armored', maxHp: 50000, def: 9000, res: 90, atk: 0, moveSpeed: 0.1 }),
    },
  });
  const bh = makeBattle({
    data: bData,
    content: 'full',
    autoFinish: false,
    timeLimit: 10,
    players: [{
      playerId: 'p0',
      seat: 0,
      side: 'L',
      bandId: AMIYA_ID,
      commandEffectId: 'effect_x_band_demon_kings_amiya_active',
      commandMarks: [{ id: 9, tag: 'effect_x_band_demon_kings_amiya_complete', persistent: true }],
      bonds: { [coreBondId]: { active: true, tier: 1, count: 3, layers: 0 } },
      units: [{ uid: 1, kind: 'chess', chessId: coreOp.chessId, row: 10, col: 6, dir: 'R', items: [] }],
    }],
    enemies: [{ key: 'armored', time: 0.1, pos: [10, 6] }],
  });
  const b = bh.battle;
  const convertedTrue = [];
  b.on('damaged', (c) => {
    if (c.dmg?.tags?.includes('command:amiya') && c.dmg.type === 'true') convertedTrue.push(c.amount);
  });
  bh.run(0.2);
  const u = bh.unit(1);
  assert.ok(u.s.atk >= coreOp.stats.atk * 1.14, `core-bond op ATK ${u.s.atk} gets +15% over ${coreOp.stats.atk}`);
  bh.run(2.5);
  assert.ok(convertedTrue.length >= 1, '15% damage converted to true damage against armored target');
});

test('local plugins/band-demon-kings loads and resolves in roomSets for act3autochess@V3_1 with all 3 portraits', () => {
  const manifestPath = `${ROOT}/plugins/${PLUGIN_ID}/plugin.json`;
  if (!fs.existsSync(manifestPath)) return;

  const registry = createPluginRegistry({
    publicDir: `${ROOT}/public`,
    dataDir: `${ROOT}/data`,
    packsDir: `${ROOT}/packs`,
    pluginsDir: `${ROOT}/plugins`,
  }, {
    app: '0.4.1',
    log: { info() {}, warn() {}, error() {} },
  });
  const plugin = registry.plugin(PLUGIN_ID);
  assert.ok(plugin);
  assert.equal(plugin.status, 'loaded');
  assert.ok(plugin.visual);

  const visual = createVisualSets({ registry, log: { info() {}, warn() {}, error() {} } });
  const versions = {
    available: (id) => id === 'act3autochess@V3_1',
    data: () => v3Data,
    manifest: () => null,
    content: () => ({ cs: 'v3', manifest: null, bounds: null }),
  };
  const contents = createContentSets({ registry, vanillaData: v3Data, versions, log: { info() {}, warn() {}, error() {} } });
  const rooms = createRoomSets({ registry, visual, contents, policy: null });
  const res = rooms.resolve([PLUGIN_ID], { scope: 'room', version: 'act3autochess@V3_1' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.set.cs);
  assert.ok(res.set.vs);

  const loaded = contents.get(res.set.cs).data.bands;
  assert.equal(loaded[THERESIS_ID]?.name, '魔王·特蕾西斯');
  assert.equal(loaded[THERESIA_ID]?.name, '魔王·特雷西亚');
  assert.equal(loaded[AMIYA_ID]?.name, '魔王·阿米娅');
  const amiyaActiveSkill = loaded[AMIYA_ID]?.skills?.find((s) => s.effectId === 'effect_x_band_demon_kings_amiya_active');
  assert.equal(amiyaActiveSkill?.availType, 'ALL_LIMIT');
  assert.equal(amiyaActiveSkill?.availCount, 2);
  assert.equal(amiyaActiveSkill?.buffs?.[0]?.bb?.max_uses, 2);
});
