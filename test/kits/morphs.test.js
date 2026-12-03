// 莫菲丝 (char_4152_morphs) on 第三期下半 data, fielded as a 自选 pick.
// File-level setGameData: node:test runs the tests in one file concurrently. Run this file in its own
// `node --test` process, apart from test/versions-keying.test.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadData, resetData } from '../../server/data.js';
import { DataSource } from '../../server/sim/simdata.js';
import { setGameData } from '../../server/sim/content/support/index.js';
import { makeBattle, enemyRec, checkInvariants } from '../helpers/battleHarness.js';
import { GHOST } from '../../server/sim/content/kits/ops/op-morphs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const QUIET = Object.freeze({ warn() {}, error() {}, info() {} });
const V31 = loadData(path.join(ROOT, 'data/versions/act3autochess-v3_1_1'), { log: QUIET });
const CHAR = 'char_4152_morphs';
const MOD = 'uniequip_002_morphs';
const SLOT = { 5: 'chess_char_5_diy1_a', 6: 'chess_char_6_diy1_a' };

before(() => setGameData(V31));
after(() => { setGameData(null); resetData(); });

function approx(actual, expected, eps = 1, msg = '') {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < eps,
    `${msg} expected ${expected} got ${actual} (eps ${eps})`);
}

function field({ tier = 6, elite = true, mod = null, skill = 0, row = 10, col = 3, seed = 1 } = {}) {
  const h = makeBattle({
    seed, autoFinish: false, timeLimit: 80,
    data: new DataSource(V31),
    flags: { dpPerSec: 0, dpMax: 99, startOpCooldown: 30 },
    hooks: ['damaged', 'death', 'attack'], captureNoisy: true,
    units: [{ uid: 1, diy: { slot: SLOT[tier], charId: CHAR, skillIndex: skill, uniEquipId: mod }, elite, row, col }],
  });
  h.step();
  return { h, u: h.unit(1) };
}

function foe(h, row, col, o = {}) {
  return h.spawn('enemy_reg_b2', {
    pos: [row, col],
    def: enemyRec({
      hp: o.hp ?? 80000, def: 0, res: o.res ?? 0, atk: o.atk ?? 100, speed: 0, mass: 0,
    }),
  });
}

function killAt(h, row, col) {
  const e = foe(h, row, col);
  h.b.kill(e, null);
  return e;
}

const ghosts = (u) => (u.mem.morphs?.ghosts ?? []).filter((g) => g.alive);
function quiet(h) {
  checkInvariants(h.b);
  assert.equal(h.b.errors.length, 0, JSON.stringify(h.b.errors[0]));
}

function otherChess() {
  const id = Object.keys(V31.chess).find((k) => {
    const c = V31.chess[k];
    return c && !c.isDiy && c.chessType === 'NORMAL' && k.endsWith('_a') && c.charId && c.charId !== CHAR;
  });
  if (!id) throw new Error('no chess to deploy onto 卡尔顿');
  return id;
}

test('莫菲丝 is fielded from a 自选 pick: kit, stats, bonds, three skills, 卡尔顿 stats', () => {
  const { h, u } = field({ skill: 0, mod: MOD });
  assert.equal(u.def.charId, CHAR);
  assert.equal(!!u.kit.generic, false);
  assert.equal(u.skill.id, 'skchr_morphs_1');
  assert.equal(u.skill.kind, 'charges');
  assert.equal(u.skill.maxCharges, 2);
  assert.deepEqual([u.base.maxHp, u.base.atk, u.base.def, u.base.res], [1586 + 180, 666 + 60, 130, 20]);
  assert.equal(u.profile.dmgType, 'arts');
  assert.equal(u.profile.attack, 'ranged');
  assert.equal(u.profile.canHitFly, true);
  assert.equal(u.profile.hitSleep, false);
  assert.deepEqual(u.def.bonds, ['victoriaShip']);
  assert.equal(u.def.profession, 'CASTER');
  const form = V31.backups.units[CHAR].forms['2/60/7/3'];
  assert.deepEqual(Object.keys(u.kit.skills).sort(), form.skills.map((s) => s.skillId).sort());
  killAt(h, 10, 5);
  h.run(0.12);
  const g = ghosts(u)[0];
  assert.ok(g);
  assert.equal(g.defId, GHOST);
  assert.deepEqual([g.base.maxHp, g.base.atk, g.base.def, g.base.res, g.s.blockCnt], [1697, 141, 207, 0, 1]);
  assert.equal(g.profile.dmgType, 'arts');
  assert.equal(g.profile.attack, 'melee');
  assert.equal(g.profile.hitSleep, true);
  assert.equal(g.s.flags.noHeal, true);
  quiet(h);
});

test('击倒召唤卡尔顿直到上限，再堆一层阻挡；范围外不召唤；她离场召唤物退场', () => {
  const { h, u } = field({ skill: 1 });
  const tiles = [[10, 5], [10, 4], [9, 4], [11, 4]];
  for (const [r, c] of tiles) {
    killAt(h, r, c);
    h.run(0.2);
  }
  assert.equal(ghosts(u).length, 4);
  const first = ghosts(u).slice().sort((a, b) => a.deploySeq - b.deploySeq)[0];
  assert.equal(first.s.blockCnt, 1);
  killAt(h, 10, 6);
  h.run(0.2);
  assert.equal(ghosts(u).length, 4);
  assert.equal(first.mem.morphsStacks, 1);
  assert.equal(first.s.blockCnt, 2);
  const before = ghosts(u).length;
  killAt(h, 10, 8);
  h.run(0.2);
  assert.equal(ghosts(u).length, before);
  h.b.kill(u, null);
  assert.equal(ghosts(u).length, 0);
  quiet(h);
});

test('S1 打到范围内的敌人和卡尔顿，击倒层数加上下一次', () => {
  const { h, u } = field({ skill: 0 });
  killAt(h, 10, 5);
  h.run(0.12);
  const g = ghosts(u)[0];
  assert.ok(g);
  const tank = foe(h, 10, 4, { res: 0 });
  // The enemy index is rebuilt at the start of the ally phase. A foe spawned after the last tick is not in it yet.
  h.b._buildEnemyIndex();
  const atk = u.s.atk;
  u.skill.gainSp(9999, 'test');
  assert.equal(u.skill.charges, 2);
  const hp0 = tank.hp;
  assert.equal(u.skill.activate('test'), true);
  approx(hp0 - tank.hp, atk * 5, 1, 'S1 base');
  assert.equal(g.alive, false);
  assert.equal(u.mem.morphs.s1, 1);
  assert.equal(u.skill.charges, 1);
  const hp1 = tank.hp;
  assert.equal(u.skill.activate('test'), true);
  approx(hp1 - tank.hp, atk * 5.75, 1, 'S1 next cast');
  assert.equal(u.mem.morphs.s1, 0);
  assert.equal(u.skill.charges, 0);
  quiet(h);
});

test('S2 沉睡变为噩梦，优先打噩梦，醒来溅射，进入时多一个卡尔顿', () => {
  const { h, u } = field({ skill: 1 });
  const bb = V31.backups.units[CHAR].forms['2/60/7/3'].skills.find((s) => s.skillId === 'skchr_morphs_2').bb;
  assert.equal(bb['attack@sleep_prob'], 0.2);
  assert.equal(bb['attack@sleep'], 3.5);
  killAt(h, 9, 3);
  h.run(0.12);
  const g = ghosts(u)[0];
  assert.ok(g);
  u.skill.gainSp(9999, 'test');
  assert.equal(u.skill.activate('test'), true);
  approx(u.s.atk, u.base.atk * (1 + bb.atk), 1, 'S2 atk');
  approx(u.s.aspd, u.base.aspd + bb.attack_speed, 1, 'S2 aspd');
  const orig = h.b.rng.chance;
  h.b.rng.chance = (p) => (p >= 0.2 ? true : orig(p));
  const sleeper = foe(h, 10, 6, { res: 0 });
  const near = foe(h, 10, 4, { res: 0 });
  const neighbor = foe(h, 10, 7, { res: 0 });
  h.b.dealDamage(g, sleeper, { amount: 40, type: 'arts' });
  assert.ok(sleeper.findBuff('sleep'));
  assert.ok(sleeper.buffs.some((b) => String(b.key).startsWith('morphs:nightmare')));
  h.b._buildEnemyIndex();
  u.atkCd = 99;
  const nAtk = h.hooks.attack.length;
  assert.equal(h.b.forceAttack(u), true);
  const volley = h.hooks.attack.slice(nAtk).find((c) => c.attacker === u);
  assert.equal(volley.targets[0], sleeper);
  assert.ok(volley.targets.includes(near));
  assert.equal(volley.targets.includes(neighbor), false);
  const n0 = h.hooks.damaged.length;
  h.run(0.4);
  const hers = h.hooks.damaged.slice(n0).filter((c) => c.source === u && c.target && c.target.side === 'enemy');
  assert.ok(hers.some((c) => c.target === near));
  assert.equal(hers.some((c) => c.target === neighbor), false);
  h.b.applyStatus(u, 'stun', { duration: 30, source: u });
  h.run(0.12);
  assert.ok(ghosts(u).some((x) => x.tileR === 10 && x.tileC === 6));
  h.b.rng.chance = () => false;
  const mark = h.hooks.damaged.length;
  h.run(4);
  const wake = h.hooks.damaged.slice(mark).filter((c) => c.target === neighbor && c.dmg?.tags?.includes('morphs:wake'));
  assert.ok(wake.length >= 1);
  approx(wake[0].amount, u.s.atk * bb['attack@wake_atk_scale'], 1, 'wake splash');
  quiet(h);
});

test('S3 开场召唤不超过提高后的上限，溅射，伤害转移，模组倍率与穿透，部署击倒卡尔顿', () => {
  const { h, u } = field({ skill: 2, mod: MOD });
  assert.equal(u.profile.hitSleep, false);
  u.skill.gainSp(9999, 'test');
  assert.equal(u.skill.activate('test'), true);
  assert.equal(u.profile.hitSleep, true);
  assert.equal(ghosts(u).length, 4);
  assert.equal(u.skill.active, true);
  const list = ghosts(u);
  const low = list[0];
  const high = list[1];
  low.hp = 1000;
  high.hp = high.s.maxHp;
  const foeSrc = foe(h, 9, 5, { atk: 1000, res: 0 });
  const hp0 = u.hp;
  h.b.dealDamage(foeSrc, u, { amount: 1000, type: 'arts' });
  approx(hp0 - u.hp, 80, 1, 'she keeps 10%');
  approx(1000 - low.hp, 720, 1, 'lowest 卡尔顿 takes 90%');
  assert.equal(high.hp, high.s.maxHp);
  const main = foe(h, 10, 6, { res: 0 });
  const neighbor = foe(h, 10, 7, { res: 0 });
  u.atkCd = 99;
  const n0 = h.hooks.damaged.length;
  assert.equal(h.b.forceAttack(u, [main]), true);
  h.run(0.4);
  const splash = h.hooks.damaged.slice(n0).filter((c) => c.target === neighbor && c.dmg?.tags?.includes('morphs:s3splash'));
  assert.ok(splash.length >= 1);
  approx(splash[0].amount, u.s.atk * 1.05, 1, 'S3 splash');
  quiet(h);

  const modBattle = field({ skill: 2, mod: MOD, row: 10, col: 3, seed: 2 });
  const mu = modBattle.u;
  assert.equal(mu.base.atk, 726);
  killAt(modBattle.h, 10, 4);
  modBattle.h.run(0.12);
  const summoned = ghosts(mu)[0];
  assert.ok(summoned);
  assert.deepEqual([summoned.tileR, summoned.tileC], [10, 4]);
  const victim = foe(modBattle.h, 10, 6, { res: 10, hp: 200000 });
  modBattle.h.b.dealDamage(summoned, victim, { amount: 10, type: 'arts' });
  assert.equal(victim.mem.morphsPen[mu.id], 1);
  victim.blockedBy = summoned;
  const before = victim.hp;
  modBattle.h.b.dealDamage(mu, victim, { amount: mu.s.atk, type: 'arts' });
  const penRes = Math.max(0, 10 - 1.2);
  const expected = mu.s.atk * 1.15 * (1 - penRes / 100);
  approx(before - victim.hp, expected, 1, 'trait ×1.15 and one pen stack');
  const beside = foe(modBattle.h, 11, 4, { res: 0, hp: 200000 });
  modBattle.h.b.kill(summoned, null);
  modBattle.h.run(0.25);
  const crashHits = modBattle.h.hooks.damaged.filter((c) => c.target === beside && c.dmg?.tags?.includes('morphs:crash'));
  assert.ok(crashHits.length >= 1);
  approx(crashHits[0].amount, mu.s.atk * 0.19, 1, 'module crash');
  quiet(modBattle.h);

  const dep = field({ skill: 2, seed: 3 });
  killAt(dep.h, 10, 5);
  dep.h.run(0.12);
  const standing = ghosts(dep.u)[0];
  assert.ok(standing);
  const cid = otherChess();
  assert.equal(dep.h.b.spawnOperator('p1', cid, standing.tileR, standing.tileC), null);
  assert.equal(standing.alive, true);
  dep.u.skill.gainSp(9999, 'test');
  assert.equal(dep.u.skill.activate('test'), true);
  const op = dep.h.b.spawnOperator('p1', cid, standing.tileR, standing.tileC);
  assert.ok(op);
  assert.equal(standing.alive, false);
  assert.equal(op.tileR, 10);
  assert.equal(op.tileC, 5);
  assert.equal(dep.h.b.unitAt(10, 5), op);
  quiet(dep.h);

  const held = field({ skill: 0, seed: 4 });
  killAt(held.h, 10, 5);
  held.h.run(0.12);
  const kept = ghosts(held.u)[0];
  assert.equal(held.h.b.spawnOperator('p1', cid, kept.tileR, kept.tileC), null);
  assert.equal(kept.alive, true);
  quiet(held.h);
});

test('卡尔顿堆叠上限 1 并在全部满堆时触发治疗回退 (无视禁疗)', () => {
  const { h, u } = field({ skill: 0, seed: 10 });
  for (let i = 0; i < 4; i++) killAt(h, 10, 4);
  h.run(0.6);
  assert.equal(ghosts(u).length, 4);
  const g0 = ghosts(u)[0];
  g0.hp = 100;
  killAt(h, 10, 4);
  h.run(0.2);
  assert.equal(ghosts(u).length, 4);
  assert.equal(g0.mem.morphsStacks, 1);
  assert.equal(g0.s.blockCnt, 2);
  assert.equal(g0.hp, g0.s.maxHp);

  for (let i = 0; i < 3; i++) killAt(h, 10, 4);
  h.run(0.5);
  for (const g of ghosts(u)) {
    assert.equal(g.mem.morphsStacks, 1);
    assert.equal(g.s.blockCnt, 2);
  }
  g0.hp = 200;
  killAt(h, 10, 4);
  h.run(0.2);
  assert.equal(g0.mem.morphsStacks, 1);
  assert.equal(g0.s.blockCnt, 2);
  assert.equal(g0.hp, g0.s.maxHp);
  quiet(h);
});

test('满堆卡尔顿连击可命中沉睡敌人并叠加 T2 法穿', () => {
  const { h, u } = field({ skill: 0, mod: MOD, seed: 11 });
  for (let i = 0; i < 5; i++) killAt(h, 10, 5);
  h.run(0.7);
  const g = ghosts(u).find((x) => (x.mem.morphsStacks ?? 0) === 1);
  assert.ok(g);
  const sleeper = foe(h, g.tileR, g.tileC, { res: 0 });
  h.b.applyStatus(sleeper, 'sleep', { duration: 10, source: u });
  h.b._buildEnemyIndex();
  const mark = h.hooks.damaged.length;
  g.atkCd = 99;
  assert.equal(h.b.forceAttack(g), true);
  h.run(0.4);
  const combo = h.hooks.damaged.slice(mark).filter((c) => c.target === sleeper && c.dmg?.tags?.includes('morphs:combo'));
  assert.equal(combo.length, 1);
  approx(combo[0].amount, g.s.atk, 1, 'stacked ghost combo');
  assert.ok((sleeper.mem.morphsPen?.[u.id] ?? 0) >= 2);
  quiet(h);
});

test('满堆卡尔顿致命抵挡保命一次并退堆满血，直接击杀按 1+层数触发击倒', () => {
  const { h, u } = field({ skill: 0, seed: 12 });
  for (let i = 0; i < 5; i++) killAt(h, 10, 5);
  h.run(0.7);
  const g = ghosts(u).find((x) => (x.mem.morphsStacks ?? 0) === 1);
  assert.ok(g);
  const e = foe(h, 10, 6, { atk: 100 });
  h.b.dealDamage(e, g, { amount: g.s.maxHp * 2, type: 'true' });
  assert.equal(g.alive, true);
  assert.equal(g.hp, g.s.maxHp);
  assert.equal(g.mem.morphsStacks, 0);
  assert.equal(g.s.blockCnt, 1);
  assert.equal(u.mem.morphs.s1, 1);

  h.run(0.2);
  killAt(h, 10, 4);
  h.run(0.2);
  const stacked = ghosts(u).find((x) => (x.mem.morphsStacks ?? 0) === 1);
  assert.ok(stacked);
  u.mem.morphs.s1 = 0;
  h.b.kill(stacked, u);
  assert.equal(stacked.alive, false);
  assert.equal(u.mem.morphs.s1, 2);
  quiet(h);
});

test('S2 惊醒溅射半径为 1.0 且技能结束后仍按缓存攻击结算', () => {
  const { h, u } = field({ skill: 1, seed: 13 });
  const bb = V31.backups.units[CHAR].forms['2/60/7/3'].skills.find((s) => s.skillId === 'skchr_morphs_2').bb;
  u.skill.gainSp(9999, 'test');
  assert.equal(u.skill.activate('test'), true);
  const s2Atk = u.s.atk;
  const sleeper = foe(h, 10, 6, { res: 0 });
  const inRad = foe(h, 10, 7, { res: 0 });
  const outRad = foe(h, 9, 7, { res: 0 });
  h.b.applyStatus(sleeper, 'sleep', { duration: 3.5, source: u });
  u.skill.end();
  assert.equal(u.skill.active, false);
  assert.equal(u.profile.hitSleep, false);
  assert.ok(u.s.atk < s2Atk);
  h.b.rng.chance = () => false;
  h.b.applyStatus(u, 'stun', { duration: 10, source: u });
  const mark = h.hooks.damaged.length;
  h.run(4);
  const wakeIn = h.hooks.damaged.slice(mark).filter((c) => c.target === inRad && c.dmg?.tags?.includes('morphs:wake'));
  const wakeOut = h.hooks.damaged.slice(mark).filter((c) => c.target === outRad && c.dmg?.tags?.includes('morphs:wake'));
  assert.equal(wakeIn.length, 1);
  approx(wakeIn[0].amount, s2Atk * bb['attack@wake_atk_scale'], 1, 'post-S2 wake cached atk');
  assert.equal(wakeOut.length, 0);
  quiet(h);
});

test('S3 结束恢复不可命中沉睡，莫菲丝离场清除敌人身上的 T2 法穿层数', () => {
  const { h, u } = field({ skill: 2, mod: MOD, seed: 14 });
  u.skill.gainSp(9999, 'test');
  assert.equal(u.skill.activate('test'), true);
  assert.equal(u.profile.hitSleep, true);
  u.skill.end();
  assert.equal(u.profile.hitSleep, false);

  const g = ghosts(u)[0];
  assert.ok(g);
  const target = foe(h, g.tileR, g.tileC, { res: 0 });
  h.b.dealDamage(g, target, { amount: 40, type: 'arts' });
  assert.ok((target.mem.morphsPen?.[u.id] ?? 0) > 0);

  h.b.kill(u, null);
  assert.equal(target.mem.morphsPen?.[u.id], undefined);
  assert.equal(ghosts(u).length, 0);
  quiet(h);
});
