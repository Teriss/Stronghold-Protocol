// test/render/makoto-yato2-vfx.test.js — end-to-end render/VFX/skin checks for 结城理 (char_4217_makoto) and
// 麒麟R夜刀 (char_1029_yato2): persona form→mode loops (including non-attacking Stand_S3_2), skin VFX replacement for
// char_4217_makoto@p3r#1 (「见证荣光」), Yato2 S1/S2/S3 modes, S2 single-clip dance + staggered cast FX, and S3
// Start_3 → hidden s3Dash tracked lightning wheel → single Skill_3_End + single yato2_skill_03_end_start.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFakePixi, fakeViewCtx } from './fakepixi.js';
import { presetCamera } from '../../public/js/render/projection.js';
import { spineEntry, hasBackSpine } from '../../public/js/assets.js';
import { FxWiring } from '../../public/js/render/vfx/wiring.js';
import { skillPlan, bindingKeys } from '../../public/js/render/vfx/skills.js';
import { formModes } from '../../public/js/render/vfx/talents.js';
import { setIndexVersion } from '../../public/js/render/vfx/mounts.js';
import { UF } from '../../shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const loadJson = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));

const assets = loadJson('data/assets.json');
const backups = loadJson('data/backups.json');
const localFxPath = path.join(ROOT, 'data/local-fx.json');
const localSkinsPath = path.join(ROOT, 'data/local-skins.json');
const localFx = existsSync(localFxPath) ? JSON.parse(readFileSync(localFxPath, 'utf8')) : null;
const fxIdxPath = localFx?.groups?.fx?.index?.path ? path.join(ROOT, 'public', localFx.groups.fx.index.path) : null;
const fxIdx = fxIdxPath && existsSync(fxIdxPath) ? JSON.parse(readFileSync(fxIdxPath, 'utf8')) : null;
const localSkins = existsSync(localSkinsPath) ? JSON.parse(readFileSync(localSkinsPath, 'utf8')) : null;

const MAKOTO = 'char_4217_makoto';
const MAKOTO_SKIN = 'char_4217_makoto@p3r#1';
const YATO2 = 'char_1029_yato2';

let fake, UnitView, FORMS;
before(async () => {
  fake = installFakePixi();
  ({ UnitView, FORMS } = await import('../../public/js/render/units.js'));
});
after(() => fake.restore());

const tick = () => new Promise((r) => setImmediate(r));
const cam = () => presetCamera('normal', { width: 1280, height: 720 });
function store() {
  return {
    picture: () => null,
    image: async () => null,
    hasBack: (id) => hasBackSpine(assets, id),
    spineEntry: (id, o) => spineEntry(assets, id, o),
    spine: { acquire: async (entry) => ({ animations: Object.keys(entry.animations || {}).map((name) => ({ name })) }), release() {} },
  };
}

async function makeUnitView(id, info = {}) {
  const ctx = fakeViewCtx(fake.P, { assets: store(), cam });
  const v = new UnitView(ctx, { id: 1, side: 'ally', kind: 'op', defId: id, spine: id, tier: 6, x: 5, y: 10, maxHp: 3000, dir: 'RIGHT', skillIndex: 0, ...info });
  await tick(); await tick();
  assert.ok(v.actor, `${id}: Spine model built`);
  return v;
}

function makeWiring(idx) {
  setIndexVersion(idx.version || 3);
  const calls = [];
  const installed = new Set(Object.keys(idx.prefabs || {}));
  const lib = {
    index: async () => idx,
    defs: new Map(),
    has: (k) => installed.has(String(k || '').toLowerCase()),
    def: () => null,
    async preload() { return 0; },
  };
  const views = new Map();
  const ofx = {
    lib, active: true, tier: 2, time: 0, timers: [],
    spawn(key, place, opts) {
      const h = { key, alive: true, anchor: place.pos.slice(), time: 0, stop() { this.alive = false; }, linkLines() {} };
      calls.push({ key, place, opts, h });
      return h;
    },
    warm() {},
  };
  const lookup = (info) => {
    const u = backups.units[info?.spine || info?.defId];
    return u ? u.forms['2/60/7/3'] : null;
  };
  const w = new FxWiring(ofx, {
    view: (id) => views.get(id) || null,
    record: lookup,
  });
  return { w, ofx, calls, views };
}

test('Yato2 UnitView S3: Start_3 → hidden (alpha 0) during s3Dash → single Skill_3_End on leave (no duplicate when skill ends)', async () => {
  const v = await makeUnitView(YATO2, { skillIndex: 2 });
  assert.equal(assets.chars[YATO2].spine.front.anims.skills['2'].end, null, 'S3 clip transitions owned by FORMS');
  v.setForm('s3Begin', { id: 1, form: 's3Begin' });
  assert.equal(v.actor.current, 'Start_3');
  v.update(1 / 60, cam(), 0.1);
  assert.ok(v.root.alpha > 0, 'visible during Start_3');

  v.setForm('s3Dash', { id: 1, form: 's3Dash' });
  v.update(1 / 60, cam(), 1.05);
  assert.equal(v.root.alpha, 0, 'hidden while dashing as spinning lightning wheel');

  v.setForm(null, { id: 1, form: null });
  assert.equal(v.actor.current, 'Skill_3_End', 'plays Skill_3_End on landing');
  v.update(1 / 60, cam(), 1.5);
  assert.ok(v.root.alpha > 0, 'visible again during Skill_3_End');

  // Mid-battle redeploy: die() → S3.onStart emits yato2DashForm('s3Begin') while still dead → deploy event calls onDeploy()
  v.die();
  v.setForm('s3Begin', { id: 1, form: 's3Begin' });
  v.onDeploy();
  assert.equal(v.actor.current, 'Start_3', 'mid-battle redeploy plays Start_3 instead of Default');

  // Initial battle-start spawn: UnitInfo already carries form='s3Begin', deploy arrives before Spine finishes loading
  const ctx2 = fakeViewCtx(fake.P, { assets: store(), cam });
  const v2 = new UnitView(ctx2, { id: 2, side: 'ally', kind: 'op', defId: YATO2, spine: YATO2, tier: 6, x: 5, y: 10, maxHp: 3000, dir: 'RIGHT', skillIndex: 2, form: 's3Begin' });
  v2.onDeploy();
  await tick(); await tick();
  assert.ok(v2.actor, 'initial spawn Spine built');
  assert.equal(v2.actor.current, 'Start_3', 'initial battle-start deploy plays Start_3 instead of Default');
  // Once Start_3 finishes (1.0 s) before s3Dash arrives, it stays on Start_3's vanished end frame (never flashes Default)
  for (let i = 0; i < 65; i++) v2.update(1 / 60, cam(), (i + 1) / 60);
  assert.equal(v2.actor.current, 'Start_3', 'holds Start_3 final frame after 1.0 s instead of falling back to Default');
  assert.equal(v2.root.alpha, 0, 'stays vanished until s3Dash arrives');
});

test('Makoto local skin char_4217_makoto@p3r#1 (「见证荣光」): manifest + Spine clips cover FORMS', { skip: !localSkins?.chars?.[MAKOTO]?.skins?.[MAKOTO_SKIN] }, () => {
  const skin = localSkins.chars[MAKOTO].skins[MAKOTO_SKIN];
  assert.equal(skin.name, '见证荣光');
  assert.ok(skin.avatar && skin.portrait && skin.illust, 'art URLs present');
  assert.ok(skin.spine?.front?.animations && skin.spine?.back?.animations, 'front + back Spine present');
  for (const [form, f] of Object.entries(FORMS[MAKOTO])) {
    for (const clip of [f.change, f.end, f.leave, f.roles.idle, f.roles.die, f.roles.attack?.loop].filter(Boolean)) {
      assert.ok(clip in skin.spine.front.animations, `${MAKOTO_SKIN} front missing ${form}:${clip}`);
    }
  }
});

test('Makoto official VFX: persona form→mode loops (including Stand_S3_2), skill bindings, and @p3r#1 skin VFX replacement', { skip: !fxIdx?.units?.[MAKOTO] }, async () => {
  assert.deepEqual(formModes(fxIdx, MAKOTO), {
    orpheus: 'Stand_S1', thanatos: 'Stand_S2', thanatosR: 'Stand_S3_1', orpheusR: 'Stand_S3_2',
  });
  assert.ok(fxIdx.skinFx?.[MAKOTO_SKIN]?.replace, 'skinFx replacement table installed');
  const repCount = Object.keys(fxIdx.skinFx[MAKOTO_SKIN].replace).length;
  assert.equal(repCount, 43, '43 official _replaceEffectPairs');

  for (const skin of [null, MAKOTO_SKIN]) {
    const { w, calls, views } = makeWiring(fxIdx);
    await w.ready();
    const want = (k) => (skin ? fxIdx.skinFx[MAKOTO_SKIN].replace[k] || k : k);
    const enemy = { id: 2, info: { id: 2, spine: 'enemy_1007_slime', kind: 'enemy' }, isEnemy: true, x: 6, y: 10, z: 0, alive: true };
    const ally = { id: 3, info: { id: 3, spine: YATO2, kind: 'op' }, isEnemy: false, x: 5, y: 9, z: 0, alive: true };
    views.set(2, enemy);
    views.set(3, ally);

    // S3: <塔纳托斯·改> → <俄耳甫斯·改> (non-attacking mode Stand_S3_2) + weakness hit + delayed heal + All-Out Attack
    const v3 = { id: 1, info: { id: 1, spine: MAKOTO, kind: 'op', skillIndex: 2, skin }, isEnemy: false, x: 5, y: 10, z: 0, dir: 'RIGHT', alive: true, form: 'thanatosR', flags: 0 };
    views.set(1, v3);
    w.skills.of(v3);
    assert.equal(w.mode(fxIdx.units[MAKOTO], v3, undefined, { forAttack: false })?.name, 'Stand_S3_1');
    w.talents.sync([v3]);
    assert.ok(calls.some((c) => c.key === want('makoto_skill_03_p1_buff_01_l')), `${skin || 'base'}: Stand_S3_1 buff`);
    assert.ok(calls.some((c) => c.key === want('makoto_skill_03_p1_range_01')), `${skin || 'base'}: Stand_S3_1 range`);

    // Switch to non-attacking <俄耳甫斯·改> on the next frame
    v3.form = 'orpheusR';
    w.skills.frame++;
    assert.equal(w.mode(fxIdx.units[MAKOTO], v3, undefined, { forAttack: false })?.name, 'Stand_S3_2');
    w.talents.sync([v3]);
    assert.ok(calls.some((c) => c.key === want('makoto_skill_03_p2_buff_01')), `${skin || 'base'}: Stand_S3_2 buff`);
    assert.ok(calls.some((c) => c.key === want('makoto_skill_03_p2_range_01')), `${skin || 'base'}: Stand_S3_2 range`);

    // Also verify Stand_S1 and Stand_S2 persona loops
    v3.form = 'orpheus';
    w.skills.frame++;
    w.talents.sync([v3]);
    assert.ok(calls.some((c) => c.key === want('makoto_skill_01_buff_01')), `${skin || 'base'}: Stand_S1 buff`);
    v3.form = 'thanatos';
    w.skills.frame++;
    w.talents.sync([v3]);
    assert.ok(calls.some((c) => c.key === want('makoto_skill_02_buff_01')), `${skin || 'base'}: Stand_S2 buff`);
    assert.ok(calls.some((c) => c.key === want('makoto_skill_02_range_01')), `${skin || 'base'}: Stand_S2 range`);

    // Bindings: weakness hit (phys & arts), delayed heal, switch flash, All-Out Attack start & finish
    assert.equal(w.skills.simFx('makotoChange', 5, 10, { id: 1 }), true);
    assert.equal(w.skills.simFx('makotoWeakHit', 6, 10, { id: 2, src: 1, skill: 'makoto:weakPhys' }), true);
    assert.equal(w.skills.simFx('makotoWeakHit', 6, 10, { id: 2, src: 1, skill: 'makoto:weakArts' }), true);
    assert.equal(w.skills.simFx('makotoS3Heal', 5, 9, { id: 3, src: 1 }), true);
    assert.equal(w.skills.simFx('makotoAllOutStart', 5, 10, { id: 1 }), true);
    assert.equal(w.skills.simFx('aoe', 5, 10, { id: 1, skill: 'makoto:allOut' }), true);

    for (const k of [
      'makoto_change_01', 'makoto_skill_03_p1_weak_01', 'makoto_skill_03_p1_hit_02',
      'makoto_skill_03_p1_hit_01', 'makoto_skill_03_p2_heal_01',
      'makoto_talent_chance_01', 'makoto_talent_start_01', 'makoto_talent_finish_01',
    ]) {
      assert.ok(calls.some((c) => c.key === want(k)), `${skin || 'base'}: spawned ${want(k)}`);
    }
  }
});

test('Yato2 official VFX: S1/S2/S3 modes, S2 staggered 11 cast FX once, S3 tracked wheel + single end FX', { skip: !fxIdx?.units?.[YATO2] }, async () => {
  const form = backups.units[YATO2].forms['2/60/7/3'];
  for (let i = 0; i < 3; i++) {
    const sid = `skchr_yato2_${i + 1}`;
    const p = skillPlan(fxIdx, YATO2, sid, { rec: form.skills[i] });
    assert.equal(p.mode, i + 1, `${sid} mode`);
    assert.equal(p.modeName, `S${i + 1}`, `${sid} modeName`);
    for (const k of bindingKeys(fxIdx, sid)) assert.ok(k in fxIdx.prefabs, `${sid} binding prefab ${k} installed`);
  }

  // S2: yato2Born spawns birth + all 11 staggered cast FX once; yato2S2Hit spawns hit_01/02/03
  {
    const { w, calls, views } = makeWiring(fxIdx);
    await w.ready();
    const v = { id: 1, info: { id: 1, spine: YATO2, kind: 'op', skillIndex: 1 }, isEnemy: false, x: 5, y: 10, z: 0, dir: 'RIGHT', alive: true, flags: UF.SKILL };
    const e = { id: 2, info: { id: 2, spine: 'enemy_1007_slime', kind: 'enemy' }, isEnemy: true, x: 6, y: 10, z: 0, alive: true };
    views.set(1, v); views.set(2, e);
    w.skills.of(v);
    w.skills.skill(v, true);
    w.skills.sync([v]);
    assert.equal(w.skills.simFx('yato2Born', 5, 10, { id: 1, skill: 'yato2:born2' }), true);
    assert.equal(calls.filter((c) => c.key === 'yato2_birth_02_start').length, 1);
    for (let i = 1; i <= 10; i++) {
      const k = `yato2_skill_02_start_${String(i).padStart(2, '0')}`;
      assert.equal(calls.filter((c) => c.key === k).length, 1, `S2 cast ${k} spawned once`);
    }
    assert.equal(calls.filter((c) => c.key === 'yato2_skill_02_start_02_01').length, 1);
    assert.equal(w.skills.simFx('yato2S2Hit', 6, 10, { id: 2, src: 1, skill: 'yato2:s2Hit0' }), true);
    assert.equal(w.skills.simFx('yato2S2Hit', 6, 10, { id: 2, src: 1, skill: 'yato2:s2Hit1' }), true);
    assert.equal(w.skills.simFx('yato2S2Hit', 6, 10, { id: 2, src: 1, skill: 'yato2:s2Hit2' }), true);
    assert.ok(calls.some((c) => c.key === 'yato2_skill_02_hit_01'));
    assert.ok(calls.some((c) => c.key === 'yato2_skill_02_hit_02'));
    assert.ok(calls.some((c) => c.key === 'yato2_skill_02_hit_03'));
  }

  // S3: start → tracked spinning wheel → slash → stop track + stop burst → landing FX once (not duplicated at skill end)
  {
    const { w, calls, views } = makeWiring(fxIdx);
    await w.ready();
    const v = { id: 1, info: { id: 1, spine: YATO2, kind: 'op', skillIndex: 2 }, isEnemy: false, x: 5, y: 10, z: 0, dir: 'RIGHT', alive: true, flags: UF.SKILL };
    const e = { id: 2, info: { id: 2, spine: 'enemy_1007_slime', kind: 'enemy' }, isEnemy: true, x: 7, y: 10, z: 0, alive: true };
    views.set(1, v); views.set(2, e);
    w.skills.of(v);
    w.skills.skill(v, true);
    w.skills.sync([v]);
    assert.ok(calls.some((c) => c.key === 'yato2_skill_03_start'));
    assert.ok(calls.some((c) => c.key === 'yato2_birth_03_start'));
    assert.equal(w.skills.simFx('yato2Dash', 5, 10, { id: 1, dash: 1, dr: 0, dc: 1, age: 0 }), true);
    assert.equal(w.skills.simFx('yato2Dash', 5.27, 10, { id: 1, dash: 1, dr: 0, dc: 1, age: 0.033 }), true);
    const wheel = calls.filter((c) => c.key === 'yato2_skill_03_start_02');
    assert.equal(wheel.length, 1, 'one tracked spinning lightning wheel across dash samples');
    assert.equal(wheel[0].h.alive, true);
    assert.equal(w.skills.simFx('slash', 7, 10, { id: 2, src: 1, skill: 'yato2:dash' }), true);
    assert.ok(calls.some((c) => c.key === 'yato2_skill_03_hit_01'));
    assert.equal(w.skills.simFx('yato2DashEnd', 7, 10, { id: 1, dash: 1 }), true);
    assert.equal(wheel[0].h.alive, false, 'tracked wheel stopped on yato2DashEnd');
    assert.ok(calls.some((c) => c.key === 'yato2_skill_03_start_02_end'), 'stop burst spawned');
    assert.equal(w.skills.simFx('yato2S3End', 5, 10, { id: 1 }), true);
    assert.equal(calls.filter((c) => c.key === 'yato2_skill_03_end_start').length, 1, 'landing FX played at Skill_3_End start');
    v.flags = 0;
    w.skills.skill(v, false);
    assert.equal(calls.filter((c) => c.key === 'yato2_skill_03_end_start').length, 1, 'NOT duplicated when skill ends 0.667 s later');
  }
});
