import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadData } from '../../server/data.js';
import { setGameData } from '../../server/sim/content/support/index.js';
import { SharedPool } from '../../server/match/pool.js';
import { createRegistry } from '../../server/match/effectsMeta.js';
import { makeMatch } from '../match/harness.js';
import { beginCommandPrep, commandView } from '../../server/match/bandCommands.js';
import { expandRecords } from '../../shared/plugins/records.js';
import { validateData } from '../../shared/plugins/validate.js';
import { createPluginRegistry } from '../../server/plugins/registry.js';
import { createVisualSets } from '../../server/plugins/visualSet.js';
import { createContentSets } from '../../server/plugins/contentSets.js';
import { createRoomSets } from '../../server/plugins/roomSets.js';
import { BOND_LAYER_CAP } from '../../shared/constants.js';
import { allowedBands } from '../../public/js/screens/bandDraft.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const v3Data = loadData(fileURLToPath(new URL('../../data/versions/act3autochess-v3_1', import.meta.url)), { log: { warn() {} } });

const KURUMI_BAND_ID = 'band_x_band_kurumi_kurumi';
const KURUMI_LOCKED_ID = 'effect_x_band_kurumi_locked';
const KURUMI_ACTIVE_ID = 'effect_x_band_kurumi_active';

const KURUMI_RECORDS = [
  {
    file: 'effects',
    id: KURUMI_LOCKED_ID,
    base: 'aceffect_band_88',
    set: { effectType: 'BAND_SKILL', name: '老实叠层，很枯燥吧', buffs: [], params: {} },
  },
  {
    file: 'effects',
    id: KURUMI_ACTIVE_ID,
    base: 'aceffect_band_88',
    set: { effectType: 'BAND_SKILL', name: '老实叠层，很枯燥吧', buffs: [], params: {} },
  },
  {
    file: 'bands',
    id: KURUMI_BAND_ID,
    base: 'band_jenga',
    set: {
      sortId: 44,
      name: '福贺久留美',
      iconId: 'icon_kurumi',
      modeTypeList: null,
      totalHp: 20,
      inactiveModeIds: [],
      effectId: KURUMI_LOCKED_ID,
      effectName: '老实叠层，很枯燥吧',
      buffs: [],
      params: {},
      bandType: 'GENERAL',
      bondIds: [],
      skills: [
        {
          effectId: KURUMI_LOCKED_ID,
          type: 'NONE',
          cost: 0,
          availType: 'DEFAULT',
          availCount: 0,
          unlockType: 'band_skill_load_by_round',
          unlockParam: ['6'],
          minorUnlock: false,
          next: KURUMI_ACTIVE_ID,
          targetType: null,
          targetFilterType: null,
          targetTip: null,
          unusableAtSpecialRecruit: false,
          desc: '未解锁',
          descRaw: '未解锁',
          buffs: [],
        },
        {
          effectId: KURUMI_ACTIVE_ID,
          type: 'ACTIVE',
          cost: 1,
          availType: 'ROUND_RESET',
          availCount: 3,
          unlockType: 'band_skill_load',
          unlockParam: [],
          minorUnlock: false,
          next: null,
          targetType: 'COMMON_CHESS',
          targetFilterType: 'CHAR',
          targetTip: 'AUTO_CHESS_BANDSKILL_TIPS_OPEARTOR_BATTLE',
          unusableAtSpecialRecruit: false,
          desc: '老实叠层，很枯燥吧',
          descRaw: '老实叠层，很枯燥吧',
          buffs: [{ key: 'skill_act_bond_next_prep_mul_layer', countType: 'NONE', bb: { min_ratio: 0.5, max_ratio: 1.5 }, bbStr: {} }],
        },
      ],
    },
  },
];

const expanded = expandRecords(v3Data, KURUMI_RECORDS, { pluginId: 'band-kurumi' });
const composedData = expanded.data;

before(() => setGameData(composedData));
after(() => setGameData(null));

function makeKurumiMatch(t, seed = 2026) {
  const h = makeMatch({ data: composedData, mode: 'coop', humans: 2, bots: 0, fake: true, seed, registry: createRegistry() }).start();
  t.after(() => { assert.equal(h.m.errorCount, 0); h.m.dispose(); });
  h.m.disabledBonds = [];
  h.m.bannedChess = [];
  h.m.pool = new SharedPool(h.m.gd);
  h.toPrep(1);
  const ps = h.ps('p_0');
  ps.bandId = KURUMI_BAND_ID;
  ps.lp = h.m.gd.startLp(KURUMI_BAND_ID);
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

function findMultiBondChess(data) {
  return Object.values(data.chess).find((c) => !c.isGolden && !c.isDiy && (c.bonds || []).filter((id) => !data.bonds[id]?.noStack).length >= 2);
}

test('Kurumi band record passes schema/data validation and sorts at end of GENERAL section', () => {
  assert.deepEqual(expanded.problems, []);
  const dataProblems = validateData(composedData, { vanilla: v3Data });
  assert.deepEqual(dataProblems, []);

  const ordered = allowedBands(Object.values(composedData.bands), 'MULTI');
  const idx = ordered.findIndex((b) => b.bandId === KURUMI_BAND_ID);
  assert.ok(idx > 0);
  assert.equal(ordered[idx].bandType, 'GENERAL');
  assert.equal(ordered[idx - 1].bandType, 'GENERAL');
  assert.equal(ordered[idx + 1].bandType, 'BONDRELEVANT');
});

test('Kurumi starts at 20 LP, unlocks at round 6, costs 1, limits to 3/round, and multiplies active bond layers 50%~150% on next prep', (t) => {
  const { h, ps } = makeKurumiMatch(t, 42);
  assert.equal(ps.lp, 20);
  assert.equal(commandView(ps).type, 'NONE');
  assert.equal(commandView(ps).reason, 'locked');

  const multi = findMultiBondChess(composedData);
  assert.ok(multi, 'need an operator with >= 2 stackable bonds');
  const piece = ps.acquireChess(multi.chessId, { silent: true });
  const stackBonds = multi.bonds.filter((id) => !composedData.bonds[id]?.noStack);

  // Rounds 1..5 remain locked
  advancePrep(h.m, ps, 5);
  assert.equal(commandView(ps).reason, 'locked');

  // Round 6 unlocks
  advancePrep(h.m, ps, 6);
  const v6 = commandView(ps);
  assert.equal(v6.type, 'ACTIVE');
  assert.equal(v6.effectId, KURUMI_ACTIVE_ID);
  assert.equal(v6.currentCost, 1);
  assert.equal(v6.usesLeft, 3);
  // Operator has no active bonds yet -> not a valid target
  assert.equal(v6.targets.some((x) => x.uid === piece.uid), false);

  // Place enough distinct operators of the first stackable bond on the board so recompute() genuinely activates it
  const targetBond = stackBonds[0];
  const needCount = composedData.bonds[targetBond].thresholds[0];
  const others = Object.values(composedData.chess)
    .filter((c) => !c.isGolden && !c.isDiy && c.chessId !== multi.chessId && (c.bonds || []).includes(targetBond))
    .slice(0, Math.max(0, needCount - 1));
  const members = [multi, ...others];
  assert.ok(members.length >= needCount, `need ${needCount} distinct members for ${targetBond}`);
  const placed = [];
  for (let i = 0; i < members.length; i++) {
    const p = i === 0 ? piece : ps.acquireChess(members[i].chessId, { silent: true });
    // Ensure piece is on a legal deploy tile
    const deploy = [...ps.deployMap().keys()];
    const free = deploy.find((k) => {
      if (ps.board.has(k)) return false;
      const [r, c] = k.split(',').map(Number);
      return ps._legal(p, r, c);
    });
    assert.ok(free, `legal tile for ${p.id}`);
    const [r, c] = free.split(',').map(Number);
    const idx = ps.hand.indexOf(p);
    if (idx >= 0) ps.hand[idx] = null;
    ps.board.set(free, p);
    placed.push({ p, r, c });
  }
  ps.layers[targetBond] = 100;
  ps.recompute();
  assert.equal(ps.bonds[targetBond]?.active, true, `${targetBond} should be genuinely active on board`);
  assert.equal(commandView(ps).targets.some((x) => x.uid === piece.uid), true);

  const fundsBefore = ps.funds;
  assert.ok(ps.useCommand(KURUMI_ACTIVE_ID, { uid: piece.uid }).ok);
  assert.equal(ps.funds, fundsBefore - 1);
  assert.equal(commandView(ps).usesLeft, 2);
  // Layers must NOT change immediately in round 6
  assert.equal(ps.layers[targetBond], 100);

  // Use 2 more times -> 3 total, then 4th is exhausted
  assert.ok(ps.useCommand(KURUMI_ACTIVE_ID, { uid: piece.uid }).ok);
  assert.ok(ps.useCommand(KURUMI_ACTIVE_ID, { uid: piece.uid }).ok);
  assert.equal(ps.funds, fundsBefore - 3);
  assert.equal(commandView(ps).usesLeft, 0);
  assert.equal(commandView(ps).reason, 'exhausted');
  assert.ok(ps.useCommand(KURUMI_ACTIVE_ID, { uid: piece.uid }).error);

  // Enter Round 7 prep -> all 3 casts resolve sequentially in [50%, 150%]^3 = [12.5%, 337.5%]
  advancePrep(h.m, ps, 7);
  assert.ok(ps.layers[targetBond] >= 12 && ps.layers[targetBond] <= 338, `bond ${targetBond} layers ${ps.layers[targetBond]} within 3-cast bounds`);
  assert.equal(commandView(ps).usesLeft, 3);

  // Enter Round 8 prep -> Round 6 marks must NOT re-trigger
  const afterR7 = ps.layers[targetBond];
  advancePrep(h.m, ps, 8);
  assert.equal(ps.layers[targetBond], afterR7);
});

test('single cast spans both decreases (<100%) and increases (>100%) across seeds and respects BOND_LAYER_CAP', (t) => {
  const multi = findMultiBondChess(composedData);
  const bondId = multi.bonds.find((id) => !composedData.bonds[id]?.noStack);
  let sawDown = false;
  let sawUp = false;

  for (let seed = 1; seed <= 40; seed++) {
    const { h, ps } = makeKurumiMatch(t, seed);
    const piece = ps.acquireChess(multi.chessId, { silent: true });
    advancePrep(h.m, ps, 6);
    ps.bonds = { [bondId]: { active: true, count: 6, tier: 2, layers: 100 } };
    ps.layers[bondId] = 100;
    assert.ok(ps.useCommand(KURUMI_ACTIVE_ID, { uid: piece.uid }).ok);
    advancePrep(h.m, ps, 7);
    const val = ps.layers[bondId];
    assert.ok(val >= 50 && val <= 150, `seed ${seed}: single cast result ${val} must be in 50..150`);
    if (val < 100) sawDown = true;
    if (val > 100) sawUp = true;
  }
  assert.ok(sawDown, 'expected at least one roll below 100%');
  assert.ok(sawUp, 'expected at least one roll above 100%');

  // Cap check: 900 layers multiplied > 111% must clamp to BOND_LAYER_CAP (999)
  for (let seed = 1; seed <= 30; seed++) {
    const { h, ps } = makeKurumiMatch(t, seed);
    const piece = ps.acquireChess(multi.chessId, { silent: true });
    advancePrep(h.m, ps, 6);
    ps.bonds = { [bondId]: { active: true, count: 6, tier: 2, layers: 900 } };
    ps.layers[bondId] = 900;
    assert.ok(ps.useCommand(KURUMI_ACTIVE_ID, { uid: piece.uid }).ok);
    advancePrep(h.m, ps, 7);
    assert.ok(ps.layers[bondId] <= BOND_LAYER_CAP, `layers ${ps.layers[bondId]} must not exceed BOND_LAYER_CAP`);
  }
});

test('local plugins/band-kurumi loads and resolves in roomSets for act3autochess@V3_1 with custom band icon', () => {
  const manifestPath = `${ROOT}/plugins/band-kurumi/plugin.json`;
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
  const plugin = registry.plugin('band-kurumi');
  assert.ok(plugin, 'band-kurumi should be discovered');
  assert.equal(plugin.status, 'loaded');
  assert.equal(plugin.class, 'content');
  assert.ok(plugin.visual, 'band-kurumi should expose its visual overlay for art/kurumi.png');

  const visual = createVisualSets({ registry, log: { info() {}, warn() {}, error() {} } });
  const versions = {
    available: (id) => id === 'act3autochess@V3_1',
    data: () => v3Data,
    manifest: () => null,
    content: () => ({ cs: 'v3', manifest: null, bounds: null }),
  };
  const contents = createContentSets({ registry, vanillaData: v3Data, versions, log: { info() {}, warn() {}, error() {} } });
  const rooms = createRoomSets({ registry, visual, contents, policy: null });
  const res = rooms.resolve(['band-kurumi'], { scope: 'room', version: 'act3autochess@V3_1' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.set.cs, 'content set hash present');
  assert.ok(res.set.vs, 'visual set hash present');

  const loadedSet = contents.get(res.set.cs);
  assert.equal(loadedSet.data.bands[KURUMI_BAND_ID]?.name, '福贺久留美');
  assert.equal(loadedSet.data.bands[KURUMI_BAND_ID]?.totalHp, 20);
  const activeBuff = loadedSet.data.bands[KURUMI_BAND_ID]?.skills?.[1]?.buffs?.[0];
  assert.equal(activeBuff?.key, 'skill_act_bond_next_prep_mul_layer');
  assert.equal(activeBuff?.bb?.min_ratio, 0.5);
  assert.equal(activeBuff?.bb?.max_ratio, 1.5);
});
