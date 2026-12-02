// tools/versions/act3autochess-v3_1_1.mjs — build profile of 规程·序列Ⅰ（修订）: 「卫戍协议·规程」 (act3autochess),
// sequence Ⅰ revision (V3_1_1, CN 2.8.01 / v080, change 129750 of 2026-11-27).
// Inherits 规程·序列Ⅰ's layout, pools, economy, bans and rules; updates pins to Kengxxiao 9a712102 and section to V3_1_1.

const SPECIAL_HAMMERS = Object.freeze(['eff_acarm045', 'eff_acarm043', 'eff_acarm044', 'eff_acarm042', 'eff_acarm140']);
const roundEffects = (ids) => Object.freeze(ids.map((id) => (id == null ? null : 'aceffect_enemy_' + id)));

export default Object.freeze({
  id: 'act3autochess@V3_1_1',
  season: 'act3autochess',
  section: Object.freeze(['AUTOCHESS', 'act3autochess', 'V3_1_1']),
  layout: 'regulation',
  pins: Object.freeze({
    default: '9a71210244df6a1db918b9637a43418c4727a5fd', // Kengxxiao, 2026-12-02, CN data 2.8.01 (change 129750 of 2026-11-27)
  }),
  adapters: Object.freeze([]),
  research: 'docs/research/versions/act3autochess-v3_1/',
  tables: Object.freeze({
    stock: Object.freeze({
      chess: Object.freeze({}),
      items: Object.freeze({ 简易通讯机: 5, 蜂鸣器: 6, 动能单手弩: 6, 汲取者之喙: 6, 驱逐者警棍: 6, 寻呼模块: 7 }),
    }),
    shopDraft: 'act3autochess-v3_1',
    tacticDraft: 'act3autochess-v3_1',
    bountyDrafts: 'act3autochess-v3_1',
  }),
  pools: Object.freeze({
    pool_chess_glady: Object.freeze(['char_263_skadi', 'char_143_ghost', 'char_4137_udflow', 'char_218_cuttle']),
  }),
  equipmentPools: Object.freeze({
    pool_equip_kathe_0: { weighted: [['eff_acarm041', 90], ...SPECIAL_HAMMERS.map(e => [e, 2])], assumed: true },
    pool_equip_rockr: { weighted: [...SPECIAL_HAMMERS.map(e => [e, 18]), ['eff_acarm155', 10]], assumed: true },
    pool_equip_vict: { items: SPECIAL_HAMMERS, assumed: true },
    pool_equip_pasngr: { weighted: [['eff_acarm066', 45], ['eff_acarm050', 45], ['eff_acarm069', 10]], assumed: true },
    pool_equip_kjeragbond2: { items: ['eff_acarm062'] },
    pool_equip_greyy: { items: ['eff_acarm132', 'eff_acarm063', 'eff_acarm124'], assumed: true },
  }),
  recruitTierExempt: Object.freeze(['chess_char_5_22_a']),
  config: Object.freeze({
    enemyRoundEffects: Object.freeze({
      mode_multi_abyss: roundEffects(['8', '6', '1', '7', '2_2', '7', '7', '9', '16', '2_2', '8', '10', '15', '7', '2_2']),
      mode_multi_hard: roundEffects(['7', '7', null, '7', '2_2', '7', '7', null, '2_2', '2_2', '7', '2_3', '21', '21', '2']),
      mode_multi_normal: roundEffects(['4', '7', null, '7', '2', '2', '12', '14', '13', '2', '13', '13', '20', null, '2']),
      mode_multi_funny: roundEffects(['4', '2', null, null, null, '2', null, null, null, null, null, '3', null, null]),
    }),
    hiddenCore: Object.freeze({ single: 350, multi: 1200 }),
    bans: Object.freeze({
      FUNNY: { core: 0, addon: 2 }, FAST: { core: 0, addon: 2 },
      NORMAL: { core: 5, addon: 5 }, HARD: { core: 5, addon: 5 }, ABYSS: { core: 5, addon: 5 },
      TRAINING: { core: 0, addon: 0 },
    }),
    rules: Object.freeze({ equipHand: true, bondDraw: 'regulation' }),
    finalAssault: Object.freeze({ layerGainsEnabled: true }),
    economy: Object.freeze({ incomeBase: 3, incomeCap: 11, modeIncome: Object.freeze({ mode_single_funny: Object.freeze({ base: 5, cap: 11 }) }) }),
  }),
  expect: Object.freeze({ bonds: 26, bands: 61, visibleNonDiy: 142, triggerDeviations: 'present', maxMB: 7 }),
});
