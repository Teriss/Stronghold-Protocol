// Disabled bonds (mode.inactiveBondIds) only exclude ineligible operators from the pool/shop/DIY — they do NOT
// disable bond counting, activation, or battle effects for surviving multi-bond operators or equipment pairings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadData } from '../../server/data.js';
import { GameData } from '../../server/match/gamedata.js';
import { computeBonds, bondList, bondSnapshot, offBondCounts } from '../../server/match/bondsMeta.js';
import { setGameData } from '../../server/sim/content/support/index.js';
import { DATA, makeMatch, give, legalTileFor } from './harness.js';
import { makeBattle } from '../helpers/battleHarness.js';
import { tileKey } from '../../server/match/board.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const QUIET = Object.freeze({ warn() {}, error() {}, info() {}, log() {} });

const funny = new GameData(DATA, 'mode_single_funny');
const open = new GameData(DATA, 'mode_multi_normal');
let uid = 1;
const piece = (id) => ({ uid: uid++, kind: 'chess', id, items: [] });
const state = ({ board = [], hand = [], layers = {}, bondCountBonus, temp = [] } = {}) => {
  const b = new Map();
  board.forEach((p, i) => b.set(`${9 + (i % 4)},${2 + Math.floor(i / 4)}`, p));
  const h = new Array(10).fill(null);
  hand.forEach((p, i) => { h[9 - i] = p; });
  return { board: b, hand: h, layers, bondCountBonus, temp };
};
const members = (bond, n) => Object.values(DATA.chess)
  .filter((c) => c.visible && !c.isGolden && c.bonds.includes(bond))
  .slice(0, n)
  .map((c) => c.chessId);

const INVESTOR = members('investShip', 3);
const RAIDER = members('raidShip', 2);
const SOLO = members('soloShip', 2);
const YAN = members('yanShip', 1);

test('标准模拟: mode-inactive bonds compute, activate, and enter bondSnapshot normally; offBondCounts is null and bondList has no off entries', () => {
  assert.equal(INVESTOR.length, 3);
  assert.equal(RAIDER.length, 2);
  assert.equal(SOLO.length, 2);
  const ps = state({
    board: [piece(RAIDER[0]), piece(RAIDER[1]), piece(SOLO[0]), piece(YAN[0])],
    hand: [piece(INVESTOR[0]), piece(INVESTOR[1]), piece(INVESTOR[2])],
    layers: { investShip: 12, raidShip: 4, lateranoShip: 9 },
  });
  const bonds = computeBonds(funny, ps);
  assert.equal(bonds.investShip.count, 3);
  assert.equal(bonds.investShip.active, true, '投资人 activates from hand members');
  assert.equal(bonds.raidShip.count, 2);
  assert.equal(bonds.raidShip.active, true, '突袭 activates on board');
  assert.equal(bonds.soloShip.count, 1);
  assert.equal(bonds.soloShip.active, true, '独行 activates at 1 member');
  assert.equal(bonds.lateranoShip.count, 0);
  assert.equal(bonds.lateranoShip.active, false);
  assert.equal(bonds.lateranoShip.layers, 9);

  const snap = bondSnapshot(bonds);
  assert.equal(snap.investShip.active, true);
  assert.equal(snap.raidShip.active, true);
  assert.equal(snap.soloShip.active, true);
  assert.ok(bonds.yanShip, 'an enabled bond is unchanged');

  assert.equal(offBondCounts(funny, ps), null);
  const list = bondList(funny, bonds, { full: true, off: offBondCounts(funny, ps) });
  assert.equal(list.some((x) => x.off), false, 'no off:true entries emitted');
  const invest = list.find((x) => x.bondId === 'investShip');
  const raid = list.find((x) => x.bondId === 'raidShip');
  assert.deepEqual(
    { count: invest.count, active: invest.active, tier: invest.tier, layers: invest.layers, off: invest.off, countsHand: invest.countsHand },
    { count: 3, active: true, tier: 1, layers: 12, off: undefined, countsHand: true },
  );
  assert.equal(raid.active, true);
  assert.equal(raid.tier, 1);
  assert.equal(raid.countsHand, false);
});

test('a BOARD_AND_DECK mode-inactive bond counts the hand, not the temporary slots, and not twice', () => {
  const [a, b] = INVESTOR;
  const handOnly = computeBonds(funny, state({ hand: [piece(a), piece(b)] }));
  assert.equal(handOnly.investShip.count, 2);
  const raidHand = computeBonds(funny, state({ hand: [piece(RAIDER[0])] }));
  assert.equal(raidHand.raidShip.count, 0, '突袭 does not count a hand member');
  const both = computeBonds(funny, state({ board: [piece(a)], hand: [piece(a), piece(DATA.chess[a].goldenId)] }));
  assert.equal(both.investShip.count, 1, 'normal and elite of one operator, board and hand, count once');
  const tempOnly = state({ temp: [piece(a)] });
  assert.equal(computeBonds(funny, tempOnly).investShip.count, 0, 'the 5 temporary slots never count');
});

test('a mode with an empty inactive set returns null for offBondCounts and keeps all bonds in computeBonds', () => {
  assert.equal(open.modeInactiveBonds.size, 0);
  const ps = state({ board: [piece(RAIDER[0])], hand: [piece(INVESTOR[0])] });
  assert.equal(offBondCounts(open, ps), null);
  const bonds = computeBonds(open, ps);
  assert.equal(bonds.investShip.count, 1);
  assert.equal(bonds.raidShip.count, 1);
  assert.equal(bondList(open, bonds).some((x) => x.off), false);
});

test('act3autochess-v3_1_1: 独行 disabled with 叙拉古 active keeps 拉普兰德 in pool and applies +60% ATK/HP and +15 SP in battle', (t) => {
  const v311 = loadData(path.join(ROOT, 'data/versions/act3autochess-v3_1_1'), { log: QUIET });
  const lapId = 'chess_char_1_18_a';
  assert.equal(v311.chess[lapId].name, '拉普兰德');
  assert.deepEqual(v311.chess[lapId].bonds, ['siracusaShip', 'soloShip']);

  for (const modeId of ['mode_single_funny', 'mode_single_1']) {
    const h = makeMatch({ mode: 'solo', modeId, humans: 1, seed: 3, data: v311 }).start();
    const band = h.m.gd.bandIds().find((id) => h.m.gd.bandAllowed(id));
    h.toPrep(1, { band });
    const m = h.m;
    const ps = h.ps('p_0');
    assert.ok(m.gd.modeInactiveBonds.has('soloShip'), `${modeId}: soloShip is in modeInactiveBonds`);
    assert.ok(!m.gd.modeInactiveBonds.has('siracusaShip'), `${modeId}: siracusaShip is active`);
    assert.ok(m.pool.has(lapId) && !m.bannedChess.includes(lapId), `${modeId}: 拉普兰德 stays in pool`);

    ps.board.clear();
    const used = new Set();
    const t1 = legalTileFor(m, ps, lapId, used);
    used.add(tileKey(t1[0], t1[1]));
    give(m, ps, lapId, 'board', t1);
    ps.recompute();

    assert.equal(ps.bonds.soloShip.count, 1);
    assert.equal(ps.bonds.soloShip.active, true);
    assert.equal(ps.bonds.soloShip.tier, 1);
    const snap = bondSnapshot(ps.bonds);
    assert.equal(snap.soloShip.active, true);

    if (modeId === 'mode_single_funny') {
      setGameData(v311);
      t.after(() => setGameData(null));
      const baseChess = v311.chess[lapId];
      const baseAtk = baseChess.stats.atk;
      const baseMaxHp = baseChess.stats.maxHp;
      const baseInitSp = baseChess.skill?.initSp ?? 0;

      const withSolo = makeBattle({
        seed: 1,
        data: v311,
        players: [{ playerId: 'p1', seat: 0, side: 'L', colOffset: 0, bonds: snap, units: [{ uid: 1, kind: 'chess', chessId: lapId, row: 10, col: 4 }] }],
      });
      withSolo.step();
      const u = withSolo.unit(lapId);
      assert.ok(Math.abs(u.s.atk - baseAtk * 1.6) <= 0.1, `expected ATK ${baseAtk * 1.6}, got ${u.s.atk}`);
      assert.ok(Math.abs(u.s.maxHp - baseMaxHp * 1.6) <= 0.1, `expected maxHp ${baseMaxHp * 1.6}, got ${u.s.maxHp}`);
      assert.ok(u.skill.sp >= baseInitSp + 15 - 0.01, `expected SP >= ${baseInitSp + 15}, got ${u.skill.sp}`);
    }

    // Deploying a 2nd distinct 独行 operator in the pool deactivates 独行 (count: 2 > maxCount 1)
    const secondSolo = Object.values(v311.chess)
      .find((c) => c.visible && !c.isGolden && c.chessId !== lapId && c.bonds.includes('soloShip') && m.pool.has(c.chessId))?.chessId;
    assert.ok(secondSolo, 'at least one other 独行 member survives in pool');
    const t2 = legalTileFor(m, ps, secondSolo, used);
    give(m, ps, secondSolo, 'board', t2);
    ps.recompute();
    assert.equal(ps.bonds.soloShip.count, 2);
    assert.equal(ps.bonds.soloShip.active, false);
    assert.equal(ps.bonds.soloShip.tier, 0);

    m.dispose();
  }
});
