import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { trackCombat, combineCombat } from '../../public/js/battle/metrics.js';
import { summarizeByPlayer } from '../../public/js/ui/combatMetrics.js';
import {
  captureTimelineSample, buildMatchTimeline, resetMatchTimeline, normalizeTimeline,
} from '../../public/js/ui/matchReportCharts.js';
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

describe('match timeline capture and stats round-trip', () => {
  it('captures per-round gold, layers, lp, derives leaked loss, and round-trips through stats records', () => {
    resetMatchTimeline('m_test');
    captureTimelineSample({
      pub: { round: 1, players: [{ playerId: 'p1', lp: 10 }] },
      priv: { gold: 8, shop: { level: 1 }, bonds: { yanShip: { layers: 5 } } },
      myId: 'p1',
      matchKey: 'm_test',
    });
    captureTimelineSample({
      pub: { round: 2, players: [{ playerId: 'p1', lp: 8 }] },
      priv: { gold: 14, shop: { level: 2 }, bonds: { yanShip: { layers: 18 }, swift: { layers: 4 } } },
      myId: 'p1',
      matchKey: 'm_test',
    });
    const tl = buildMatchTimeline();
    assert.equal(tl.length, 2);
    assert.equal(tl[0].layers, 5);
    assert.equal(tl[0].leaked, 0);
    assert.equal(tl[1].layers, 22);
    assert.equal(tl[1].leaked, 2);
    assert.equal(tl[1].gold, 14);
    assert.equal(normalizeTimeline(tl).length, 2);

    const rec = buildRecord({
      victory: true, roundsPassed: 2, modeId: 'mode_single_normal', difficulty: 'NORMAL', seed: 42, durationMs: 10000,
      players: [{ playerId: 'p1', seat: 0, name: 'Dr.A', roundsPassed: 2, victory: true, lineup: [], bonds: [], stats: {} }],
    }, { myId: 'p1', timeline: tl });
    assert.equal(rec.timeline.length, 2);
    const restored = recordToResult(rec);
    assert.equal(restored.timeline.length, 2);
    assert.equal(restored.timeline[1].leaked, 2);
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
});
