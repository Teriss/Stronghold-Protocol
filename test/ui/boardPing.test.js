import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { validateC2S, S2C } from '../../shared/protocol.js';
import {
  formatTileTargetName, formatPingPlainText, resolvePingOwner, pingVisibleInView, pingScreenPos,
} from '../../public/js/ui/boardPing.js';
import { scheduleDanmaku, DANMAKU_LANES } from '../../public/js/ui/chatDanmaku.js';
import { Lobby } from '../../server/lobby.js';
import { ERR } from '../../shared/constants.js';

describe('board ping protocol validation', () => {
  it('accepts all 5 ping target kinds and registers m.ping in S2C', () => {
    assert.ok(S2C.includes('m.ping'));
    for (const [kind, area] of [
      ['bench_op', 'hand'],
      ['bench_item', 'temp'],
      ['board_op', 'board'],
      ['tile', 'board'],
      ['enemy', 'battle'],
    ]) {
      const res = validateC2S({ t: 'g.ping', kind, area, ownerId: 'p1', targetName: '银灰', row: 2, col: 3 });
      assert.equal(res, null, `${kind}/${area} should be valid`);
    }
    assert.ok(validateC2S({ t: 'g.ping', kind: 'invalid', area: 'board', targetName: 'x' }) !== null);
    assert.ok(validateC2S({ t: 'g.ping', kind: 'tile', area: 'board', targetName: '' }) !== null);
  });
});

describe('boardPing pure helpers', () => {
  it('formats tile names, plain text, and handles self vs teammate owner', () => {
    assert.equal(formatTileTargetName(2, 3), '(3,4)地块');
    assert.equal(formatTileTargetName(2, 3, '阻隔工事'), '阻隔工事(3,4)');

    assert.equal(
      formatPingPlainText({ actorName: '博士A', ownerName: '博士B', isSelfTarget: false, targetName: '银灰' }),
      '博士A标记了博士B的银灰',
    );
    assert.equal(
      formatPingPlainText({ actorName: '博士A', ownerName: null, isSelfTarget: true, targetName: '源石锭' }),
      '博士A标记了自己的源石锭',
    );
    assert.equal(
      formatPingPlainText({ actorName: '博士A', ownerName: '博士B', isSelfTarget: false, kind: 'enemy', targetName: '整合运动士兵' }),
      '博士A标记了整合运动士兵',
    );
  });

  it('resolves true owner on shared unite/boss fields instead of falling back to self', () => {
    const uniteField = {
      kind: 'unite',
      players: ['p1', 'p2'],
      sides: { p1: 'L', p2: 'R' },
      units: [{ id: 99, ownerId: 'p2', row: 2, col: 10 }],
    };
    // Unit lookup via field.units finds teammate p2 even when fallback is p1
    assert.equal(resolvePingOwner({ field: uniteField, unitId: 99, col: 10, fallbackOwnerId: 'p1' }), 'p2');
    // Right half tile belongs to p2, left half tile belongs to p1
    assert.equal(resolvePingOwner({ field: uniteField, col: 11, fallbackOwnerId: 'p1' }), 'p2');
    assert.equal(resolvePingOwner({ field: uniteField, col: 3, fallbackOwnerId: 'p2' }), 'p1');
    // Shared field without sides returns '' (neutral field), never blindly self
    assert.equal(resolvePingOwner({ field: { kind: 'unite', players: ['p1', 'p2'] }, col: 5, fallbackOwnerId: 'p1' }), '');
  });

  it('checks view visibility and projects screen position by unitId, uid, fieldUnits, or tile (with scoped offset)', () => {
    assert.equal(pingVisibleInView({ ownerId: 'p2', area: 'board' }, { combat: false, viewedPlayerId: 'p2' }), true);
    assert.equal(pingVisibleInView({ ownerId: 'p2', area: 'board' }, { combat: false, viewedPlayerId: 'p1' }), false);
    assert.equal(pingVisibleInView({ fieldId: 'f1', area: 'battle' }, { combat: true, fieldId: 'f1' }), true);
    assert.equal(pingVisibleInView({ fieldId: 'f2', area: 'battle' }, { combat: true, fieldId: 'f1' }), false);

    // Cross-scene isolation in prep & split-screen:
    // Prep enemy ping on player A (`fieldId: 'n:pA'`, no ownerId) renders on A (scouted or own prep), never on B or own prep of p1.
    assert.equal(pingVisibleInView({ kind: 'enemy', ownerId: '', fieldId: 'n:pA', area: 'pen' }, { combat: false, fieldId: 'n:pA', viewedPlayerId: 'pA' }), true);
    assert.equal(pingVisibleInView({ kind: 'enemy', ownerId: '', fieldId: 'n:pA', area: 'pen' }, { combat: false, fieldId: null, viewedPlayerId: 'pA' }), true);
    assert.equal(pingVisibleInView({ kind: 'enemy', ownerId: '', fieldId: 'n:pA', area: 'pen' }, { combat: false, fieldId: 'n:pB', viewedPlayerId: 'pB' }), false);
    assert.equal(pingVisibleInView({ kind: 'enemy', ownerId: '', fieldId: 'n:pA', area: 'pen' }, { combat: false, fieldId: null, viewedPlayerId: 'p1' }), false);
    // Prep ping with different explicit fieldIds never cross-renders even if ownerId is missing.
    assert.equal(pingVisibleInView({ kind: 'tile', ownerId: '', fieldId: 'n:pA', area: 'board' }, { combat: false, fieldId: 'n:pB', viewedPlayerId: 'pB' }), false);
    // Combat enemy ping without fieldId/ownerId does not leak onto another explicit combat field.
    assert.equal(pingVisibleInView({ kind: 'enemy', ownerId: '', area: 'battle' }, { combat: true, fieldId: 'fB', fieldPlayers: ['pB'] }), false);

    const view = {
      pieceScreenRect: (uid) => (uid === 42 ? { left: 100, top: 200, width: 40, height: 60 } : null),
      tileScreen: (r, c) => ({ x: c * 50, y: r * 50 }),
    };
    const snapUnits = new Map([[7, [7, 4.5, 2.5, 1000, 1000]]]);
    const fieldUnits = [{ id: 88, uid: 99, x: 5.5, y: 3.5 }];
    assert.deepEqual(pingScreenPos({ unitId: 7 }, view, { snapUnits }), { x: 200, y: 100 });
    assert.deepEqual(pingScreenPos({ uid: 42 }, view), { x: 120, y: 230 });
    assert.deepEqual(pingScreenPos({ uid: 99 }, view, { fieldUnits, containerRect: { left: 50, top: 20 } }), { x: 200, y: 130 });
    assert.deepEqual(pingScreenPos({ row: 1, col: 3 }, view), { x: 150, y: 50 });
  });

  it('preserves structured ping payload through scheduleDanmaku', () => {
    const lanes = Array(DANMAKU_LANES).fill(0);
    const ping = { actorName: 'A', ownerName: 'B', isSelfTarget: false, targetName: '能天使', kind: 'board_op' };
    const item = scheduleDanmaku(
      lanes,
      { seq: 1, playerId: 'p1', name: 'A', text: 'A标记了B的能天使', ping },
      { now: 1000 },
    );
    assert.deepEqual(item.ping, ping);
  });
});

describe('Lobby.sendPing server broadcast', () => {
  it('broadcasts m.ping without sending m.chat and enforces rate limiting', () => {
    let clock = 10_000;
    const lobby = new Lobby({ now: () => clock });
    const sentA = [];
    const sentB = [];
    const sessA = { playerId: 'p1', name: '博士甲', connected: true, ws: { readyState: 1, send: (s) => sentA.push(JSON.parse(s)) } };
    const sessB = { playerId: 'p2', name: '博士乙', connected: true, ws: { readyState: 1, send: (s) => sentB.push(JSON.parse(s)) } };
    const room = {
      code: 'ABCD',
      matchCtx: {
        live: true,
        ended: false,
        chat: { id: 'm1', seq: 0, messages: [], last: new Map() },
      },
      seatOf: (id) => (id === 'p1' ? { playerId: 'p1', name: '博士甲', isBot: false, left: false }
        : id === 'p2' ? { playerId: 'p2', name: '博士乙', isBot: false, left: false } : null),
      spectatorOf: () => null,
    };
    lobby.memberSessions = () => [sessA, sessB];

    // Ping teammate's operator -> broadcasts m.ping only, no m.chat
    const r1 = lobby.sendPing(room, sessA, { t: 'g.ping', kind: 'board_op', ownerId: 'p2', targetName: '银灰', area: 'board', row: 2, col: 3, uid: 11 });
    assert.equal(r1.ok, true);
    assert.equal(sentB.length, 1);
    assert.equal(sentB[0].t, 'm.ping');
    assert.equal(sentB[0].ping.isSelfTarget, false);
    assert.equal(sentB[0].ping.ownerName, '博士乙');
    assert.equal(room.matchCtx.chat.messages.length, 0);

    // Rate limited within 600ms
    const rRate = lobby.sendPing(room, sessA, { t: 'g.ping', kind: 'tile', ownerId: 'p1', targetName: '(1,1)地块', area: 'board', row: 0, col: 0 });
    assert.equal(rRate.error, ERR.RATE);

    // Ping own bench item after cooldown -> m.ping with isSelfTarget = true, still no m.chat
    clock += 700;
    const r2 = lobby.sendPing(room, sessA, { t: 'g.ping', kind: 'bench_item', ownerId: 'p1', targetName: '支援无人机', area: 'hand', uid: 22 });
    assert.equal(r2.ok, true);
    const lastPingA = sentA[sentA.length - 1];
    assert.equal(lastPingA.t, 'm.ping');
    assert.equal(lastPingA.ping.isSelfTarget, true);
    assert.equal(room.matchCtx.chat.messages.length, 0);

    // Ping enemy -> m.ping only, no m.chat
    clock += 700;
    const r3 = lobby.sendPing(room, sessA, { t: 'g.ping', kind: 'enemy', ownerId: '', targetName: '源石虫', area: 'battle', row: 2, col: 6 });
    assert.equal(r3.ok, true);
    const lastPingB = sentB[sentB.length - 1];
    assert.equal(lastPingB.t, 'm.ping');
    assert.equal(lastPingB.ping.kind, 'enemy');
    assert.equal(room.matchCtx.chat.messages.length, 0);
  });
});
