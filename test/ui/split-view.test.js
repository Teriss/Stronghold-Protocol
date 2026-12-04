import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHASE } from '../../shared/constants.js';
import { canvasShopScale } from '../../public/js/ui/shop/host.js';
import {
  maxSplitWindows, canUseSplitScreen, addSplitPane, closeSplitPane,
  switchSplitTarget, reconcileSplitPanes, resolvePaneTarget, splitGridMetrics,
  isBossMergeActive, effectiveSplitPanes, addSplitPaneInContext,
  switchSplitTargetInContext, closeSplitPaneInContext,
} from '../../public/js/ui/gameLogic.js';
import { sidesOf, cameraLayers, layerCamera } from '../../public/js/battle/observe.js';
import { presetCamera } from '../../public/js/render/projection.js';

const mkPlayers = (n, { dead = [] } = {}) => Array.from({ length: n }, (_, i) => ({
  playerId: `p_${i}`,
  name: `Doctor ${i}`,
  seat: i,
  lp: 20,
  alive: !dead.includes(`p_${i}`),
  status: dead.includes(`p_${i}`) ? 'dead' : 'acting',
}));

test('maxSplitWindows and canUseSplitScreen enforce multiplayer > 1 and total player cap', () => {
  assert.equal(maxSplitWindows([]), 1);
  assert.equal(maxSplitWindows(mkPlayers(1)), 1);
  assert.equal(maxSplitWindows(mkPlayers(4)), 4);
  assert.equal(maxSplitWindows(mkPlayers(8)), 8);

  assert.equal(canUseSplitScreen({ players: mkPlayers(1) }), false);
  assert.equal(canUseSplitScreen({ players: mkPlayers(4) }, { solo: true }), false);
  assert.equal(canUseSplitScreen({ players: mkPlayers(4) }, { solo: false }), true);
});

test('addSplitPane initializes 2 windows and caps additions at total player count', () => {
  const players = mkPlayers(4);
  let seq = 0;
  const nextId = () => `pane-${seq++}`;

  // Single -> 2 windows: pane-0 = myId, pane-1 = first other player
  let panes = addSplitPane([], players, { myId: 'p_0', nextId });
  assert.deepEqual(panes.map((p) => p.targetId), ['p_0', 'p_1']);

  // Add 3rd and 4th windows
  panes = addSplitPane(panes, players, { myId: 'p_0', nextId });
  assert.deepEqual(panes.map((p) => p.targetId), ['p_0', 'p_1', 'p_2']);
  panes = addSplitPane(panes, players, { myId: 'p_0', nextId });
  assert.deepEqual(panes.map((p) => p.targetId), ['p_0', 'p_1', 'p_2', 'p_3']);

  // Attempting to add past total players (4) is a no-op
  const capped = addSplitPane(panes, players, { myId: 'p_0', nextId });
  assert.equal(capped.length, 4);
  assert.deepEqual(capped, panes);
});

test('addSplitPane prefers alive unassigned players first', () => {
  const players = mkPlayers(4, { dead: ['p_1'] });
  let seq = 0;
  const panes = addSplitPane([], players, { myId: 'p_0', nextId: () => `p-${seq++}` });
  assert.deepEqual(panes.map((p) => p.targetId), ['p_0', 'p_2']);
});

test('switchSplitTarget enforces mutual exclusion and swaps targets directly on conflict', () => {
  const panes = [
    { id: 'w0', targetId: 'p_0' },
    { id: 'w1', targetId: 'p_1' },
    { id: 'w2', targetId: 'p_2' },
  ];

  // Conflict: w1 switches to p_2 (currently in w2) -> w1 gets p_2, w2 gets p_1
  const swapped = switchSplitTarget(panes, 'w1', 'p_2');
  assert.deepEqual(swapped, [
    { id: 'w0', targetId: 'p_0' },
    { id: 'w1', targetId: 'p_2' },
    { id: 'w2', targetId: 'p_1' },
  ]);

  // Conflict with window 0: w2 switches to p_0 -> w2 gets p_0, w0 gets p_1
  const swappedWithZero = switchSplitTarget(swapped, 'w2', 'p_0');
  assert.deepEqual(swappedWithZero, [
    { id: 'w0', targetId: 'p_1' },
    { id: 'w1', targetId: 'p_2' },
    { id: 'w2', targetId: 'p_0' },
  ]);

  // Non-conflict: w1 switches to p_3 (unassigned) -> only w1 changes
  const direct = switchSplitTarget(swappedWithZero, 'w1', 'p_3');
  assert.deepEqual(direct, [
    { id: 'w0', targetId: 'p_1' },
    { id: 'w1', targetId: 'p_3' },
    { id: 'w2', targetId: 'p_0' },
  ]);

  // Same target: no-op (returns same reference)
  assert.equal(switchSplitTarget(direct, 'w1', 'p_3'), direct);
});

test('closeSplitPane collapses back to single mode when 1 pane remains and preserves survivor target', () => {
  const panes = [
    { id: 'w0', targetId: 'p_0' },
    { id: 'w1', targetId: 'p_1' },
    { id: 'w2', targetId: 'p_2' },
  ];
  const afterClose = closeSplitPane(panes, 'w1');
  assert.equal(afterClose.panes.length, 2);
  assert.equal(afterClose.remainingTargetId, null);

  const collapsed = closeSplitPane(afterClose.panes, 'w0');
  assert.deepEqual(collapsed.panes, []);
  assert.equal(collapsed.remainingTargetId, 'p_2');
});

test('reconcileSplitPanes deduplicates targets and bounds by player count', () => {
  const players = mkPlayers(3);
  const broken = [
    { id: 'w0', targetId: 'p_0' },
    { id: 'w1', targetId: 'p_0' }, // duplicate
    { id: 'w2', targetId: 'p_99' }, // invalid
    { id: 'w3', targetId: 'p_2' }, // exceeds 3 players
  ];
  const fixed = reconcileSplitPanes(broken, players);
  assert.equal(fixed.length, 3);
  const targets = fixed.map((p) => p.targetId);
  assert.equal(new Set(targets).size, 3);
  assert.ok(targets.every((t) => ['p_0', 'p_1', 'p_2'].includes(t)));
});

test('resolvePaneTarget resolves prep, combat, shared boss/unite, and eliminated targets', () => {
  const players = mkPlayers(4, { dead: ['p_3'] });
  const prepPub = { phase: PHASE.PREP, players, fields: [] };

  assert.equal(resolvePaneTarget(prepPub, 'p_0', { myId: 'p_0', alive: true, spectator: false }).kind, 'ownPrep');
  assert.equal(resolvePaneTarget(prepPub, 'p_0', { myId: 'p_0', alive: true, spectator: true }).kind, 'scoutPrep');
  const scout = resolvePaneTarget(prepPub, 'p_1', { myId: 'p_0', alive: true, spectator: false });
  assert.equal(scout.kind, 'scoutPrep');
  assert.equal(scout.fieldId, 'n:p_1');
  assert.equal(resolvePaneTarget(prepPub, 'p_3', { myId: 'p_0' }).kind, 'eliminated');

  const combatPub = {
    phase: PHASE.FINAL_ASSAULT,
    players,
    fields: [
      { fieldId: 'b:0', kind: 'boss', players: ['p_0', 'p_1'] },
      { fieldId: 'b:1', kind: 'boss', players: ['p_2'] },
    ],
  };
  const b0 = resolvePaneTarget(combatPub, 'p_1', { myId: 'p_0' });
  assert.equal(b0.kind, 'combat');
  assert.equal(b0.fieldId, 'b:0');
  assert.equal(b0.shared, true);

  const unitePub = {
    phase: PHASE.UNITE,
    players,
    fields: [{ fieldId: 'u', kind: 'unite', players: ['p_1', 'p_2'] }],
  };
  const leaker = resolvePaneTarget(unitePub, 'p_0', { myId: 'p_0' });
  assert.equal(leaker.kind, 'combat');
  assert.equal(leaker.fieldId, 'u');
  assert.equal(leaker.leaker, true);
});

test('splitGridMetrics computes layouts up to 8 windows', () => {
  assert.deepEqual(splitGridMetrics(2), { count: 2, cols: 2, rows: 1, primarySpanRows: false });
  assert.deepEqual(splitGridMetrics(3), { count: 3, cols: 2, rows: 2, primarySpanRows: true });
  assert.deepEqual(splitGridMetrics(4), { count: 4, cols: 2, rows: 2, primarySpanRows: false });
  assert.deepEqual(splitGridMetrics(6), { count: 6, cols: 3, rows: 2, primarySpanRows: false });
  assert.deepEqual(splitGridMetrics(8), { count: 8, cols: 4, rows: 2, primarySpanRows: false });
});

test('canvasShopScale fits inside a narrow split pane without overflowing', () => {
  const fullScale = canvasShopScale({
    rem: 100, unit: 1, width: 1920, height: 372, left: 620, top: 60,
    available: 1650, viewportHeight: 1080, partial: false,
  });
  const narrowPaneScale = canvasShopScale({
    rem: 100, unit: 0.3, width: 576, height: 112, left: 186, top: 18,
    available: 360, viewportHeight: 540, partial: false, inPane: true,
  });
  const unpaneMin = 0.6 * (100 / (100 * 0.3));
  assert.ok(fullScale > 1.2);
  assert.ok(narrowPaneScale < unpaneMin, 'split-pane scale can go below global 0.6*base floor to fit pane width');
  assert.ok(narrowPaneScale * (576 - 186) <= 360.01);
});

test('boss round prep and combat merge split panes in pairs (max players/2)', () => {
  const players = mkPlayers(8);
  const bossPairs = [['p_1', 'p_0'], ['p_2', 'p_3'], ['p_4', 'p_5'], ['p_6', 'p_7']];
  const allPanes = players.map((p, i) => ({ id: `pane-${i}`, targetId: p.playerId }));

  const normalPrep = { phase: PHASE.PREP, round: 6, bossRound: 14, hiddenRound: 15, players };
  assert.equal(isBossMergeActive(normalPrep), false);
  assert.equal(effectiveSplitPanes(allPanes, normalPrep, { myId: 'p_0' }).panes.length, 8);

  const bossPrep = { phase: PHASE.PREP, round: 14, bossRound: 14, hiddenRound: 15, players, bossPairs };
  assert.equal(isBossMergeActive(bossPrep), true);
  const mergedPrep = effectiveSplitPanes(allPanes, bossPrep, { myId: 'p_0', alive: true, spectator: false });
  assert.equal(mergedPrep.bossMerged, true);
  assert.equal(mergedPrep.panes.length, 4);
  assert.equal(mergedPrep.panes[0].targetId, 'p_0');
  assert.deepEqual(mergedPrep.panes[0].partnerIds, ['p_1', 'p_0']);

  // Cannot add beyond bossPairs.length (4) during boss prep
  const afterAdd = addSplitPaneInContext(mergedPrep.panes, bossPrep, { myId: 'p_0' });
  assert.equal(afterAdd.length, 4);

  // Switching target swaps the two paired groups cleanly
  const swapped = switchSplitTargetInContext(mergedPrep.panes, 'pane-0', 'p_3', bossPrep);
  assert.equal(swapped[0].targetId, 'p_3');
  assert.equal(swapped[1].targetId, 'p_0');

  // Closing one merged pane removes its absorbed partner pane too
  const closed = closeSplitPaneInContext(allPanes, 'pane-2', bossPrep);
  assert.equal(effectiveSplitPanes(closed.panes, bossPrep, { myId: 'p_0' }).panes.length, 3);

  // UNITE still suspends split view even if round were bossRound
  assert.equal(isBossMergeActive({ ...bossPrep, phase: PHASE.UNITE }), false);
});

test('boss prep scouting field exposes L / ALL / R layers and full-field camera preset', () => {
  const players = mkPlayers(4);
  const pub = { phase: PHASE.PREP, round: 14, bossRound: 14, hiddenRound: 15, players };
  const scoutBossPrep = {
    fieldId: 'n:p_2',
    kind: 'boss',
    prep: true,
    side: 'L',
    rect: { r0: 0, r1: 5, c0: 0, c1: 20 },
    mate: { playerId: 'p_3', side: 'R' },
  };
  assert.deepEqual(sidesOf(scoutBossPrep), { p_2: 'L', p_3: 'R' });
  const layers = cameraLayers(scoutBossPrep, pub, 'p_0');
  assert.deepEqual(layers.map((l) => l.key), ['L', 'ALL', 'R']);
  assert.deepEqual(layerCamera(scoutBossPrep, 'L', 'L'), { rect: scoutBossPrep.rect, side: 'L', shop: false });
  assert.deepEqual(layerCamera(scoutBossPrep, 'ALL', 'L'), { rect: scoutBossPrep.rect, side: 'L', full: true, shop: false });

  const vp = { width: 1280, height: 720 };
  const halfCam = presetCamera('bossPrep', vp, { side: 'L', shop: false });
  const fullCam = presetCamera('bossPrep', vp, { side: 'L', full: true, shop: false });
  assert.notEqual(fullCam.tx, halfCam.tx);
});
