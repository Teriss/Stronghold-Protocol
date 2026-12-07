import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { trackCombat, combineCombat } from '../../public/js/battle/metrics.js';
import { summarizeByPlayer } from '../../public/js/ui/combatMetrics.js';
import { normalizeTimeline, TIMELINE_METRICS } from '../../public/js/ui/matchReportCharts.js';
import { recordRoundTimeline, sumUnitTaken } from '../../server/match/match/common.js';
import { buildRecord, recordToResult } from '../../public/js/ui/stats.js';
import { computePoolOdds } from '../../public/js/ui/poolTracker.js';

describe('combat metrics: non-DPS dimensions (damageTaken, blocks, kills, controlSec)', () => {
  it('tracks tanking, blocking, kills, and control duration without side effects', () => {
    const handlers = new Map();
    const ally = {
      id: 1, uid: 101, ownerId: 'p1', side: 'ally', kind: 'op', defId: 'chess_tank', name: 'Hoshiguma',
      stats: { dmg: 0, taken: 0 },
    };
    const enemy = { id: 2, side: 'enemy', kind: 'enemy' };
    const battle = {
      time: 10,
      players: [{ playerId: 'p1' }],
      allyUnits: [ally],
      on(ev, fn) {
        if (!handlers.has(ev)) handlers.set(ev, new Set());
        handlers.get(ev).add(fn);
        return { ev, fn };
      },
      off(tok) {
        handlers.get(tok.ev)?.delete(tok.fn);
      },
      emit(ev, payload) {
        for (const fn of handlers.get(ev) || []) fn(payload);
      },
      heal(_src, _tgt, amt) { return amt; },
    };

    const read = trackCombat(battle);
    ally.stats.dmg = 1200;
    battle.emit('damaged', { source: ally, target: enemy, type: 'phys' });
    ally.stats.taken = 3500;
    battle.emit('damaged', { source: enemy, target: ally, type: 'phys' });
    battle.emit('blocked', { blocker: ally, enemy });
    battle.emit('blocked', { blocker: ally, enemy });
    battle.emit('statusApplied', { source: ally, target: enemy, status: 'stun', duration: 2.5 });
    battle.emit('statusApplied', { source: ally, target: enemy, status: 'slow', duration: 3.0 });
    battle.emit('statusApplied', { source: ally, target: enemy, status: 'fragile', duration: 5.0 }); // non-control
    battle.emit('kill', { killer: ally, victim: enemy });

    const snap = read();
    const combined = combineCombat([snap], 'p1');
    assert.equal(combined.damage, 1200);
    assert.equal(combined.damageTaken, 3500);
    assert.equal(combined.blocks, 2);
    assert.equal(combined.kills, 1);
    assert.equal(combined.controlSec, 5.5);

    const summary = summarizeByPlayer(combined.rows, [{ playerId: 'p1', name: 'Dr.A', seat: 0 }]);
    assert.equal(summary.length, 1);
    assert.equal(summary[0].damageTaken, 3500);
    assert.equal(summary[0].blocks, 2);
    assert.equal(summary[0].kills, 1);
    assert.equal(summary[0].controlSec, 5.5);

    read.stop();
    ally.stats.taken = 5000;
    battle.emit('damaged', { source: enemy, target: ally, type: 'phys' });
    assert.equal(read().rows[0].damageTaken, 3500);
  });
});

describe('multi-player round timeline recording and stats round-trip', () => {
  it('records all 6 metrics for all players across rounds and round-trips through stats records', () => {
    const match = {};
    assert.equal(TIMELINE_METRICS.map((m) => m.id).join(','), 'layers,leaks,econ,dmg,taken,heal');
    assert.equal(sumUnitTaken({ unitStats: [{ taken: 1200 }, { taken: 800 }] }), 2000);

    recordRoundTimeline(match, 1, {
      p1: { layers: 5, leaks: 1, econ: 8, dmg: 12000, taken: 2000, heal: 500 },
      p2: { layers: 3, leaks: 0, econ: 6, dmg: 9500, taken: 1800, heal: 1200 },
    });
    recordRoundTimeline(match, 2, {
      p1: { layers: 18, leaks: 0, econ: 15, dmg: 35000, taken: 4500, heal: 1100 },
      p2: { layers: 12, leaks: 2, econ: 11, dmg: 28000, taken: 5200, heal: 2400 },
    });

    const tl = normalizeTimeline(match.roundTimeline);
    assert.equal(tl.length, 2);
    assert.equal(tl[0].round, 1);
    assert.equal(tl[0].players.p1.leaks, 1);
    assert.equal(tl[0].players.p1.econ, 8);
    assert.equal(tl[1].players.p2.leaks, 2);
    assert.equal(tl[1].players.p2.taken, 5200);
    assert.equal(tl[1].players.p2.heal, 2400);

    const rec = buildRecord({
      victory: true, roundsPassed: 2, modeId: 'mode_single_normal', difficulty: 'NORMAL', seed: 42, durationMs: 10000,
      players: [
        { playerId: 'p1', seat: 0, name: 'Dr.A', roundsPassed: 2, victory: true, lineup: [], bonds: [], stats: {} },
        { playerId: 'p2', seat: 1, name: 'Dr.B', roundsPassed: 2, victory: true, lineup: [], bonds: [], stats: {} },
      ],
      timeline: tl,
    }, { myId: 'p1', timeline: tl });
    assert.equal(rec.timeline.length, 2);
    const restored = recordToResult(rec);
    assert.equal(restored.timeline.length, 2);
    assert.equal(restored.timeline[1].players.p1.layers, 18);
    assert.equal(restored.timeline[1].players.p2.leaks, 2);
    assert.equal(restored.timeline[1].players.p2.heal, 2400);
  });
});

describe('poolTracker: copy-weighted shop odds and remaining copies', () => {
  it('calculates remaining copies accounting for bans, elites (3 copies), coop doubling, and tier probabilities', () => {
    const chessMap = {
      c1_a: { name: 'Fang', tier: 1, bonds: ['b1'], baseId: 'c1_a' },
      c1_b: { name: 'Fang', tier: 1, isGolden: true, baseId: 'c1_a' },
      c2_a: { name: 'Kroos', tier: 2, bonds: ['b1'], baseId: 'c2_a' },
      c3_a: { name: 'BannedOp', tier: 1, bonds: ['b2'], baseId: 'c3_a' },
      c6_a: { name: 'SilverAsh', tier: 6, bonds: ['b3'], baseId: 'c6_a' },
    };
    const config = { economy: { poolCopies: { 1: 10, 2: 8, 6: 4 } } };
    const model = computePoolOdds({
      chessMap,
      config,
      banned: ['c3_a'],
      shopLevel: 2,
      shopSlots: 5,
      isCoop: true,
      priv: {
        board: [{ id: 'c1_b', golden: true, kind: 'chess' }], // 3 copies
        hand: [{ id: 'c2_a', golden: false, kind: 'chess' }], // 1 copy
        temp: [],
      },
      peekOps: {
        p2: [{ id: 'c1_a', golden: false }], // 1 copy
      },
    });

    // Coop doubles cap: c1_a cap=20, used=4 -> left=16; c2_a cap=16, used=1 -> left=15; c6_a locked at lv2
    const c1 = model.rows.find((r) => r.id === 'c1_a');
    const c2 = model.rows.find((r) => r.id === 'c2_a');
    const c6 = model.rows.find((r) => r.id === 'c6_a');
    assert.equal(model.rows.some((r) => r.id === 'c3_a'), false);
    assert.equal(c1.cap, 20);
    assert.equal(c1.left, 16);
    assert.equal(c2.cap, 16);
    assert.equal(c2.left, 15);
    assert.equal(c6.eligible, false);
    assert.equal(c6.rollProb, 0);

    const probSum = model.tiers.reduce((s, x) => s + x.prob, 0);
    assert.ok(Math.abs(probSum - 1) < 1e-9);
    assert.ok(c1.rollProb > 0.9);
  });

  it('uses authoritative server pool and poolCaps directly when provided', () => {
    const chessMap = {
      c1_a: { name: 'Fang', tier: 1, bonds: ['b1'], baseId: 'c1_a' },
      c2_a: { name: 'Kroos', tier: 2, bonds: ['b1'], baseId: 'c2_a' },
      c3_a: { name: 'BannedOp', tier: 1, bonds: ['b2'], baseId: 'c3_a' },
    };
    const model = computePoolOdds({
      chessMap,
      shopLevel: 2,
      shopSlots: 5,
      isCoop: true,
      priv: { board: [], hand: [], temp: [] },
      peekOps: null,
      pool: { c1_a: 15, c2_a: 20 },
      poolCaps: { c1_a: 24, c2_a: 28 },
    });

    assert.equal(model.rows.some((r) => r.id === 'c3_a'), false);
    const c1 = model.rows.find((r) => r.id === 'c1_a');
    const c2 = model.rows.find((r) => r.id === 'c2_a');
    assert.equal(c1.cap, 24);
    assert.equal(c1.left, 15);
    assert.equal(c1.used, 9);
    assert.equal(c2.cap, 28);
    assert.equal(c2.left, 20);
    assert.equal(c2.used, 8);
    assert.equal(model.totalEligibleLeft, 35);
  });

  it('includes active 自选 stock (diyPool/diyPoolCaps) in tier totals and roll odds once unlocked', () => {
    const chessMap = {
      c4_a: { name: 'Choubai', tier: 4, bonds: ['b1'], baseId: 'c4_a' },
      c5_a: { name: 'Blaze', tier: 5, bonds: ['b1'], baseId: 'c5_a' },
      diy5_a: { name: '甄选干员', tier: 5, shopLevel: 5, isDiy: true, bonds: [], baseId: 'diy5_a' },
      diy6_a: { name: '甄选干员', tier: 6, shopLevel: 6, isDiy: true, bonds: [], baseId: 'diy6_a' },
    };
    const model = computePoolOdds({
      chessMap,
      shopLevel: 5,
      shopSlots: 5,
      isCoop: true,
      priv: { board: [], hand: [], temp: [] },
      pool: { c4_a: 20, c5_a: 10 },
      poolCaps: { c4_a: 32, c5_a: 16 },
      diyPool: { diy5_a: 10, diy6_a: 10 },
      diyPoolCaps: { diy5_a: 16, diy6_a: 10 },
    });

    // At Lv.5: c4_a (20) + c5_a (10) + diy5_a (10) = 40; diy6_a is still locked
    assert.equal(model.totalEligibleLeft, 40);
    assert.equal(model.hasDiy, true);
    const t5 = model.tiers.find((x) => x.tier === 5);
    assert.equal(t5.left, 20);
    assert.ok(Math.abs(t5.prob - 0.5) < 1e-9);
    const d5 = model.rows.find((r) => r.id === 'diy5_a');
    const d6 = model.rows.find((r) => r.id === 'diy6_a');
    assert.equal(d5.diy, true);
    assert.equal(d5.eligible, true);
    assert.equal(d5.left, 10);
    assert.equal(d5.cap, 16);
    assert.ok(Math.abs(d5.singleProb - 10 / 40) < 1e-9);
    assert.ok(Math.abs(d5.rollProb - (1 - Math.pow(1 - 10 / 40, 5))) < 1e-9);
    assert.equal(d6.diy, true);
    assert.equal(d6.eligible, false);
    assert.equal(d6.rollProb, 0);
  });
});
