import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadData } from '../server/data.js';
import { beginCommandPrep, commandView } from '../server/match/bandCommands.js';
import { makeMatch } from './match/harness.js';
import { createRegistry } from '../server/match/effectsMeta.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const QUIET = { warn() {}, error() {}, info() {} };
const data = loadData(join(ROOT, 'data/versions/act3autochess-v3_1_1'), { log: QUIET });

test('act3autochess@V3_1_1 built data carries V3_1_1 bands, bonds, chess, bosses, and stages', () => {
  assert.equal(data.config.version?.id, 'act3autochess@V3_1_1');
  assert.equal(data.config.season, 'act3autochess');

  // Bands
  assert.equal(data.bands.band_bonus.totalHp, 18);
  const kjeragBand = data.effects.aceffect_band_104?.buffs || [];
  assert.ok(kjeragBand.some((b) => b.key === 'preparation_start_gain_chess_from_round' && b.bbStr?.chess === 'chess_char_3_08_a'));
  assert.ok(kjeragBand.some((b) => b.key === 'auto_chess_effect_replace' && b.bbStr?.bondeffect_kjerag === 'bondeffect_kjerag_2'));
  const siracusaBand = data.effects.aceffect_band_65?.buffs || [];
  assert.ok(siracusaBand.some((b) => b.key === 'auto_chess_effect_replace' && b.bbStr?.bondeffect_siracusa === 'bondeffect_siracusa_2'));
  const iberiaSkill = data.bands.band_iberia?.skills?.find((s) => s.effectId === 'aceffect_band_84');
  assert.ok(iberiaSkill, 'band_iberia has aceffect_band_84');
  assert.equal(iberiaSkill.unlockType, 'band_skill_load');
  assert.equal(data.effects.aceffect_band_85, undefined);

  // Bonds
  assert.equal(data.bonds.kjeragShip.effectId, 'bondeffect_kjerag');
  assert.equal(data.bonds.siracusaShip.effectId, 'bondeffect_siracusa');
  const kazBb = data.effects.bondeffect_kazimierz_2.buffs[0].bb;
  assert.equal(kazBb.ex_atk_scale_base, 0.55);
  const yanBb = data.effects.bondeffect_yan_2.buffs[0].bb;
  assert.equal(yanBb.ex_atk_scale_base, 0.2);

  // Chess roster additions & removals
  const charIds = new Set(Object.values(data.chess).filter((c) => c.visible !== false).map((c) => c.charId));
  assert.ok(charIds.has('char_4169_caledo'), '镜匠 added');
  assert.ok(charIds.has('char_4078_bdhkgt'), '截云 added');
  assert.ok(charIds.has('char_308_swire'), '诗怀雅 added');
  assert.equal(charIds.has('char_4221_ju'), false, '矩 removed');
  assert.equal(charIds.has('char_455_nothin'), false, '乌有 removed');

  // Boss HP & stage weights
  assert.equal(data.bosses.boss_1.bloodByMode.mode_multi_abyss, 6501000);
  assert.equal(data.bosses.boss_10.bloodByMode.mode_multi_abyss, 14079000);
  assert.equal(data.stages.act3autochess_m09.weight, 10);
  assert.equal(data.stages.act3autochess_m12.weight, 10);
});

test('act3autochess@V3_1_1 sim: band_iberia is unlocked at R1 without 4 Iberia operators', (t) => {
  const h = makeMatch({ data, mode: 'coop', humans: 2, bots: 0, fake: true, seed: 137, registry: createRegistry() }).start();
  t.after(() => { assert.equal(h.m.errorCount, 0); h.m.dispose(); });
  h.toPrep(1);
  const ps = h.ps('p_0');
  h.m.round = 1;
  ps.bandId = 'band_iberia';
  ps.funds = 100;
  ps.recompute();
  beginCommandPrep(ps);
  const v = commandView(ps);
  assert.equal(v.effectId, 'aceffect_band_84');
  assert.equal(Boolean(v.locked), false);
});
