import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHASE, MAX_SEATS } from '../../shared/constants.js';
import { validateC2S } from '../../shared/protocol.js';
import { createBattleRunner } from '../../public/js/battle/runner.js';
import * as specMod from '../../server/sim/spec.js';
import { DataSource } from '../../server/sim/simdata.js';
import { DATA, makeMatch, give, legalTileFor, chessOfTier } from './harness.js';

const DS = new DataSource(DATA, null);

const MELEE = (c) => c.position === 'MELEE' && c.profession === 'TANK';

test('protocol validates g.watchSplit fields array up to MAX_SEATS', () => {
  assert.equal(validateC2S({ t: 'g.watchSplit', fields: ['n:p_1', 'n:p_2'] }), null);
  assert.equal(validateC2S({ t: 'g.watchSplit', fields: [] }), null);
  assert.notEqual(validateC2S({ t: 'g.watchSplit', fields: 'n:p_1' }), null);
  assert.notEqual(validateC2S({ t: 'g.watchSplit', fields: Array(MAX_SEATS + 1).fill('n:p_1') }), null);
});

test('server prep multi-watch pushes updates for multiple split targets independently of primary watch', () => {
  const S = 's_spec';
  const h = makeMatch({ mode: 'coop', humans: 3, seed: 9101, fake: true, spectators: [S] }).start();
  h.toPrep(1);
  const m = h.m;
  assert.equal(m.phase, PHASE.PREP);

  for (const pid of ['p_1', 'p_2']) {
    const ps = h.ps(pid);
    m.handle(pid, { t: 'g.ready', ready: false });
    for (const p of [...ps.board.values(), ...ps.hand.filter(Boolean), ...ps.temp.filter(Boolean)]) {
      if (p.kind === 'chess') ps.returnCopies(p);
    }
    ps.board.clear();
    ps.hand.fill(null);
    ps.temp.fill(null);
    ps.recompute();
  }

  const p1 = h.ps('p_1');
  const p2 = h.ps('p_2');
  const id1 = chessOfTier(1, MELEE).find((x) => m.pool.has(x));
  const piece1 = give(m, p1, id1);
  const id2 = chessOfTier(1, MELEE).find((x) => m.pool.has(x));
  const piece2 = give(m, p2, id2);

  // p_0 and spectator subscribe to both p_1 and p_2 via g.watchSplit
  assert.deepEqual(m.handle('p_0', { t: 'g.watchSplit', fields: ['n:p_1', 'n:p_2'] }), { ok: true });
  assert.deepEqual(m.handle(S, { t: 'g.watchSplit', fields: ['n:p_1', 'n:p_2'] }), { ok: true });

  const f0 = h.allTo('p_0', 'm.field').map((x) => x.fieldId);
  assert.ok(f0.includes('n:p_1') && f0.includes('n:p_2'), 'p_0 receives both prep fields');
  const fs = h.allTo(S, 'm.field').map((x) => x.fieldId);
  assert.ok(fs.includes('n:p_1') && fs.includes('n:p_2'), 'spectator receives both prep fields');

  // Move on p_1 and p_2: p_0 receives updates for both
  const beforeP0 = h.allTo('p_0', 'm.field').length;
  const [r1, c1] = legalTileFor(m, p1, id1);
  assert.deepEqual(m.handle('p_1', { t: 'g.move', uid: piece1.uid, to: { area: 'board', row: r1, col: c1 }, dir: 'UP' }), { ok: true });
  const [r2, c2] = legalTileFor(m, p2, id2);
  assert.deepEqual(m.handle('p_2', { t: 'g.move', uid: piece2.uid, to: { area: 'board', row: r2, col: c2 }, dir: 'DOWN' }), { ok: true });

  const afterFields = h.allTo('p_0', 'm.field').slice(beforeP0);
  assert.ok(afterFields.some((f) => f.fieldId === 'n:p_1' && f.units.some((u) => u.uid === piece1.uid && u.dir === 'UP')));
  assert.ok(afterFields.some((f) => f.fieldId === 'n:p_2' && f.units.some((u) => u.uid === piece2.uid && u.dir === 'DOWN')));
  assert.equal(h.allTo(S, 'm.private').length, 0, 'spectator never receives m.private');

  // Clearing split watchers stops pushing updates
  assert.deepEqual(m.handle('p_0', { t: 'g.watchSplit', fields: [] }), { ok: true });
  assert.equal(m.watchersOf('n:p_1').includes('p_0'), false);
  assert.equal(m.watchersOf('n:p_2').includes('p_0'), false);
  m.dispose();
});

test('client-combat multi-watch + battleRunner runs own battle and split battles concurrently', async () => {
  const h = makeMatch({ mode: 'coop', humans: 3, seed: 9102, clientCombat: true, clients: false }).start();
  h.toPrep(1);
  const m = h.m;

  // Give each player at least one operator so battleRunner has units to simulate
  for (const pid of ['p_0', 'p_1', 'p_2']) {
    const ps = h.ps(pid);
    const id = chessOfTier(1, MELEE).find((x) => m.pool.has(x));
    const piece = give(m, ps, id);
    const [r, c] = legalTileFor(m, ps, id);
    m.handle(pid, { t: 'g.move', uid: piece.uid, to: { area: 'board', row: r, col: c }, dir: 'RIGHT' });
  }
  h.drive(() => m.phase === PHASE.COMBAT);
  assert.equal(m.phase, PHASE.COMBAT);

  const ownStart = h.lastTo('p_0', 'b.start');
  assert.equal(ownStart.fieldId, 'n:p_0');
  assert.equal(ownStart.authoritative, true);

  assert.deepEqual(m.handle('p_0', { t: 'g.watchSplit', fields: ['n:p_1', 'n:p_2'] }), { ok: true });
  const starts = h.allTo('p_0', 'b.start');
  const s1 = starts.find((x) => x.fieldId === 'n:p_1');
  const s2 = starts.find((x) => x.fieldId === 'n:p_2');
  assert.ok(s1 && s1.split === true && s1.authoritative === false && s1.watch === true);
  assert.ok(s2 && s2.split === true && s2.authoritative === false && s2.watch === true);
  assert.ok(m.watchersOf('n:p_1').includes('p_0'));
  assert.ok(m.watchersOf('n:p_2').includes('p_0'));

  // Wire up battleRunner with fake clock and verify concurrent execution + snaps per fieldId
  let nowMs = 0;
  const snaps = new Map();
  const fieldsEmitted = new Map();
  const patchedFields = [];
  const runner = createBattleRunner({
    net: { on: () => () => {}, send: () => {}, request: async () => ({ ok: true }) },
    store: {
      get: () => ({ match: { public: { players: [{ playerId: 'p_0' }, { playerId: 'p_1' }, { playerId: 'p_2' }] } } }),
      patch: (_slice, data) => { if (data?.field) patchedFields.push(data.field.fieldId); },
    },
    now: () => nowMs,
    raf: () => 1,
    caf: () => {},
    loadSim: async () => ({ spec: specMod, ds: DS }),
    doc: { hidden: false, addEventListener: () => {} },
  });
  runner.on('field', (f) => fieldsEmitted.set(f.fieldId, f));
  runner.on('snap', (s) => snaps.set(s.fieldId, (snaps.get(s.fieldId) || 0) + 1));

  runner.setExtraFields(['n:p_1', 'n:p_2']);
  await runner.onStart(ownStart);
  await runner.onStart(s1);
  await runner.onStart(s2);

  assert.equal(runner.state().fieldId, 'n:p_0', 'primary field stays on own battle');
  assert.deepEqual(patchedFields, ['n:p_0'], 'split b.start must not overwrite store.match.field');
  assert.ok(fieldsEmitted.has('n:p_0') && fieldsEmitted.has('n:p_1') && fieldsEmitted.has('n:p_2'));

  // Step frames forward and confirm all 3 fields advance and emit snapshots
  snaps.clear();
  nowMs += 100;
  runner._frame();
  nowMs += 100;
  runner._frame();
  assert.ok(snaps.get('n:p_0') >= 1, 'own field emits snaps');
  assert.ok(snaps.get('n:p_1') >= 1, 'split field 1 emits snaps');
  assert.ok(snaps.get('n:p_2') >= 1, 'split field 2 emits snaps');

  // unitStats works by fieldId for split fields too
  const f1Meta = fieldsEmitted.get('n:p_1');
  const u1 = f1Meta.units.find((u) => u && u.id != null);
  if (u1) {
    assert.ok(runner.unitStats(u1.id, 'n:p_1'), 'live unitStats accessible for split field');
  }

  runner.dispose();
  // Next phase clears splitWatchers
  m.toPrep?.(2);
  m.dispose();
});

test('phase transitions clear splitWatchers', () => {
  const h = makeMatch({ mode: 'coop', humans: 2, seed: 9103, fake: true, clientCombat: false }).start();
  h.toPrep(1);
  const m = h.m;
  assert.deepEqual(m.handle('p_0', { t: 'g.watchSplit', fields: ['n:p_1'] }), { ok: true });
  assert.ok(m.watchersOf('n:p_1').includes('p_0'));

  h.drive(() => m.phase === PHASE.COMBAT);
  assert.equal(m.phase, PHASE.COMBAT);
  assert.equal(m.splitWatchers.size, 0, 'splitWatchers cleared on phase transition');
  m.dispose();
});
