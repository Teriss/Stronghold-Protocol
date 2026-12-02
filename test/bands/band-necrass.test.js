import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadData } from '../../server/data.js';
import { setGameData } from '../../server/sim/content/support/index.js';
import { createRegistry } from '../../server/match/effectsMeta.js';
import { makeMatch } from '../match/harness.js';
import { beginCommandPrep, commandView } from '../../server/match/bandCommands.js';
import { expandRecords } from '../../shared/plugins/records.js';
import { validateData } from '../../shared/plugins/validate.js';
import { createPluginRegistry } from '../../server/plugins/registry.js';
import { createVisualSets } from '../../server/plugins/visualSet.js';
import { createContentSets } from '../../server/plugins/contentSets.js';
import { createRoomSets } from '../../server/plugins/roomSets.js';
import { allowedBands } from '../../public/js/screens/bandDraft.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const v3Data = loadData(fileURLToPath(new URL('../../data/versions/act3autochess-v3_1', import.meta.url)), { log: { warn() {} } });

const PLUGIN_ID = 'band-necrass';
const NECRASS_ID = 'band_x_band_necrass_necrass';
const EFFECT_ID = 'effect_x_band_necrass_rekindle';

const RECORDS = [
  {
    file: 'effects',
    id: EFFECT_ID,
    base: 'aceffect_band_88',
    set: { effectType: 'BAND_SKILL', name: '复燃', buffs: [], params: {} },
  },
  {
    file: 'bands',
    id: NECRASS_ID,
    base: 'band_bonus',
    set: {
      sortId: 44,
      name: '死芒',
      modeTypeList: null,
      totalHp: 28,
      inactiveModeIds: [],
      effectId: EFFECT_ID,
      effectName: '复燃',
      buffs: [{ key: 'band_reward_prefer_banned_char', bb: {}, bbStr: {} }],
      params: {},
      bandType: 'GENERAL',
      bondIds: [],
      skills: [{
        effectId: EFFECT_ID,
        type: 'PASSIVE',
        cost: 0,
        availType: 'DEFAULT',
        availCount: 0,
        unlockType: 'band_skill_load',
        unlockParam: [],
        minorUnlock: false,
        next: null,
        targetType: null,
        targetFilterType: null,
        targetTip: null,
        unusableAtSpecialRecruit: false,
        desc: '复燃',
        descRaw: '复燃',
        buffs: [{ key: 'band_reward_prefer_banned_char', countType: 'NONE', bb: {}, bbStr: {} }],
      }],
    },
  },
];

const expanded = expandRecords(v3Data, RECORDS, { pluginId: PLUGIN_ID });
const composedData = expanded.data;

before(() => setGameData(composedData));
after(() => setGameData(null));

test('死芒 record passes validation and sorts cleanly inside GENERAL', () => {
  assert.deepEqual(expanded.problems, []);
  assert.deepEqual(validateData(composedData, { vanilla: v3Data }), []);
  const ordered = allowedBands(Object.values(composedData.bands), 'MULTI');
  const idx = ordered.findIndex((b) => b.bandId === NECRASS_ID);
  const firstBondRel = ordered.findIndex((b) => b.bandType === 'BONDRELEVANT');
  assert.ok(idx > 0 && idx < firstBondRel);
  assert.equal(ordered[idx].bandType, 'GENERAL');
});

test('死芒【复燃】 starts at 28 LP, prioritizes banned operators in promotion rewards, allows claiming & merging/selling them, and falls back to normal pool when tier runs out', (t) => {
  const h = makeMatch({ data: composedData, mode: 'coop', difficulty: 'HARD', humans: 2, bots: 0, fake: true, seed: 2026, registry: createRegistry() }).start();
  t.after(() => { assert.equal(h.m.errorCount, 0); h.m.dispose(); });
  h.toPrep(1);

  assert.ok(h.m.bannedChess.length >= 10, 'HARD coop regulation match should have banned operators');
  const bannedSet = new Set(h.m.bannedChess);

  const ps = h.ps('p_0');
  ps.bandId = NECRASS_ID;
  ps.lp = h.m.gd.startLp(NECRASS_ID);
  ps.offers = [];
  ps.recompute();
  beginCommandPrep(ps);

  assert.equal(ps.lp, 28);
  assert.equal(commandView(ps).type, 'PASSIVE');
  assert.equal(commandView(ps).reason, 'passive');

  // Find a tier with >= 3 banned operators and set shop level so reward tier hits it
  const targetTier = [2, 3, 4, 5, 6].find((tier) => h.m.bannedChess.filter((id) => h.m.gd.tierOf(id) === tier).length >= 3);
  assert.ok(targetTier, 'expected a tier with >= 3 banned operators');
  ps.shop.level = Math.max(1, targetTier - 1);

  // Merge 3 copies of an unbanned tier-1 operator to trigger a real promotion reward
  const unbanned = Object.values(composedData.chess).find((c) => !c.isGolden && !c.isDiy && c.tier === 1 && !bannedSet.has(c.chessId) && h.m.pool.has(c.chessId));
  assert.ok(unbanned);
  ps.acquireChess(unbanned.chessId, { silent: true });
  ps.acquireChess(unbanned.chessId, { silent: true });
  ps.acquireChess(unbanned.chessId, { silent: true });

  assert.equal(ps.offers.length, 1);
  const offer = ps.offers[0];
  assert.equal(offer.allowBanned, true);
  assert.equal(offer.slots.length, 3);
  assert.equal(new Set(offer.slots.map((s) => s.id)).size, 3, 'all 3 offered banned operators are distinct');
  for (const s of offer.slots) {
    assert.ok(bannedSet.has(s.id), `expected banned operator, got ${s.id}`);
    assert.equal(h.m.gd.tierOf(s.id), targetTier);
  }

  // Pick the first banned operator -> must succeed despite chessExcluded() being true!
  const chosenId = offer.slots[0].id;
  assert.equal(h.m.chessExcluded(h.m.gd.chess(chosenId)), true);
  assert.ok(ps.pickReward(0).ok);
  const gained = [...ps.hand, ...ps.temp].find((p) => p && p.id === chosenId);
  assert.ok(gained, 'banned operator claimed into hand');
  assert.equal(gained.poolCopies, 0, 'banned operator holds 0 shared pool copies');
  assert.ok(ps.sell(gained.uid).ok, 'banned operator sells cleanly');

  // Partial fallback: if only 1 banned operator exists at tier, fill remaining 2 slots from normal pool at same tier
  const origBanned = h.m.bannedChess;
  const oneBanned = origBanned.find((id) => h.m.gd.tierOf(id) === targetTier);
  h.m.bannedChess = [oneBanned];
  ps.offers = [];
  ps.pushRewardOffer('merge');
  assert.equal(ps.offers.length, 1);
  const mixed = ps.offers[0].slots.map((s) => s.id);
  assert.equal(mixed.length, 3);
  assert.equal(mixed.filter((id) => id === oneBanned).length, 1);
  assert.equal(mixed.filter((id) => id !== oneBanned && h.m.pool.has(id)).length, 2);
  h.m.bannedChess = origBanned;

  // Control: teammate without 死芒 never receives banned operators in promotion rewards
  const mate = h.ps('p_1');
  mate.bandId = 'band_amiya';
  mate.shop.level = ps.shop.level;
  mate.offers = [];
  mate.recompute();
  beginCommandPrep(mate);
  mate.pushRewardOffer('merge');
  assert.equal(mate.offers.length, 1);
  for (const s of mate.offers[0].slots) {
    assert.equal(bannedSet.has(s.id), false, `non-Necrass player must not roll banned ${s.id}`);
  }
});

test('local plugins/band-necrass loads and resolves in roomSets for act3autochess@V3_1 with custom portrait', () => {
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

  const rec = contents.get(res.set.cs).data.bands[NECRASS_ID];
  assert.equal(rec?.name, '死芒');
  assert.equal(rec?.totalHp, 28);
  assert.equal(rec?.effectName, '复燃');
});
