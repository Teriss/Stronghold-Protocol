import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBattle, chessRec } from '../helpers/battleHarness.js';
import { getVersionData } from '../../server/data.js';
import { DataSource } from '../../server/sim/simdata.js';
import { setGameData } from '../../server/sim/content/support/index.js';
import { unitStatsEntry } from '../../shared/protocol.js';
import { summarizeGarrisonCaps, annotateGarrisonCapText, GarrisonBlock } from '../../public/js/ui/detailPanel.js';

const NO_LOG = { warn() {}, error() {}, info() {} };

function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const x of node) walk(x, out); return out; }
  out.push(node);
  if (typeof node.type === 'function' && node.type.name !== 'RichText' && node.type.name !== 'Img') {
    walk(node.type(node.props), out);
  }
  if (node.props && node.props.children != null) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') {
    if (typeof node.type === 'function') return textOf(node.type(node.props));
    if (node.props && node.props.children != null) return textOf(node.props.children);
  }
  return '';
}

test('unitStatsEntry exposes garrisonCaps: native + 华法琳 + 魔王 (盟约 default data)', () => {
  const rec = (id, garrisonIds, bonds = []) => ({ ...chessRec({ id, bonds }), garrisonIds });
  const h = makeBattle({
    defs: {
      chess: {
        target: rec('target', ['garrison_106_a'], ['yanShip']),   // deploy +4, cap 12
        warfarin: rec('warfarin', ['garrison_72_a'], []),         // grants garrison_95_a (+1, cap 7)
        civilight: rec('civilight', ['garrison_59_a'], []),       // front unit extra +1 per trigger
      },
    },
    units: [
      { chessId: 'target', row: 10, col: 5, dir: 'RIGHT' },
      { chessId: 'warfarin', row: 10, col: 4, dir: 'RIGHT' },
      { chessId: 'civilight', row: 9, col: 5, dir: 'UP' },        // UP = +row => (10, 5)
    ],
    bonds: { yanShip: { count: 3, active: true, tier: 1, layers: 0 } },
    autoFinish: false,
  });
  h.step(1);
  const u = h.b.allyUnits.find((x) => x.defId === 'target');
  const entry = unitStatsEntry(u, u.s);
  assert.ok(entry.garrisonCaps, 'garrisonCaps present on stacking unit');
  assert.equal(entry.garrisonCaps.extraCnt, 1);
  // native: cap 12, add 4 => ceil(12/4)*1 = 3 extra => total 15
  // granted 华法琳: cap 7, add 1 => ceil(7/1)*1 = 7 extra => total 14
  const sum = summarizeGarrisonCaps(entry.garrisonCaps);
  assert.deepEqual(sum, [{ base: 12, bonus: 17, total: 29, native: true }]);

  const raw = '<部署时>使自身已激活的盟约层数+4（每场作战至多12层）';
  assert.equal(annotateGarrisonCapText(raw, entry.garrisonCaps), '<部署时>使自身已激活的盟约层数+4（每场作战至多12<@ba.vup>+17</>层）');
});

test('unitStatsEntry exposes garrisonCaps: Mon3tr (+30%) + 薇薇安娜 (+7) + 阿米娅 (+1) + 华法琳 + commandLayerCapBonus (规程 act3)', () => {
  const D3 = getVersionData('act3autochess@V3_1', { log: NO_LOG });
  setGameData(D3);
  try {
    const rec = (id, garrisonIds, bonds = []) => ({ ...chessRec({ id, bonds }), garrisonIds });
    const ds = new DataSource({
      ...D3,
      chess: {
        ...D3.chess,
        stacker: rec('stacker', ['garrison_117_a'], ['raidShip']),                  // deploy +4, cap 16
        mon3tr: rec('mon3tr', ['garrison_153_a', 'garrison_157_a'], []),            // 周围八格 cap +30%
        viviana: rec('viviana', ['garrison_152_a', 'garrison_156_a'], ['raidShip']), // 同盟约 cap +7
        amiya: rec('amiya', ['garrison_114_a'], []),                                // 身前 extra_cnt +1
        warfarin: rec('warfarin', ['garrison_122_a'], []),                          // 身前 granted +1, cap 7
      },
    });
    const h = makeBattle({
      data: ds,
      units: [
        { chessId: 'stacker', row: 10, col: 5, dir: 'RIGHT', commandLayerCapBonus: 2 },
        { chessId: 'mon3tr', row: 9, col: 4, dir: 'RIGHT' },
        { chessId: 'viviana', row: 8, col: 3, dir: 'RIGHT' },
        { chessId: 'amiya', row: 10, col: 4, dir: 'RIGHT' },
        { chessId: 'warfarin', row: 9, col: 5, dir: 'UP' },                         // UP = +row => (10, 5)
      ],
      bonds: { raidShip: { count: 3, active: true, tier: 1, layers: 0 } },
      autoFinish: false,
    });
    h.step(1);
    const u = h.b.allyUnits.find((x) => x.defId === 'stacker');
    const entry = unitStatsEntry(u, u.s);
    assert.ok(entry.garrisonCaps, 'garrisonCaps present');
    assert.equal(entry.garrisonCaps.extraCnt, 1);

    const nat = entry.garrisonCaps.entries.find((e) => !e.granted);
    const gr = entry.garrisonCaps.entries.find((e) => e.granted);
    assert.ok(nat && gr, 'both native and granted entries tracked');
    // native: base 16 + cmd 2 = 18; Mon3tr *1.3 => floor(23.4)=23; Viviana +7 => 30; Amiya ceil(30/4)*1 = 8 => 38
    assert.equal(nat.baseCap, 16);
    assert.equal(nat.cap, 30);
    assert.equal(nat.extra, 8);
    assert.equal(nat.total, 38);
    // granted 华法琳: base 7 + cmd 2 = 9; Mon3tr *1.3 => floor(11.7)=11; Viviana +7 => 18; Amiya ceil(18/1)*1 = 18 => 36
    assert.equal(gr.baseCap, 7);
    assert.equal(gr.cap, 18);
    assert.equal(gr.extra, 18);
    assert.equal(gr.total, 36);

    const sum = summarizeGarrisonCaps(entry.garrisonCaps);
    assert.deepEqual(sum, [{ base: 16, bonus: 58, total: 74, native: true }]);
  } finally {
    setGameData(null);
  }
});

test('GarrisonBlock renders annotated 16+n text and final cap line', () => {
  const garrison = {
    garrisonId: 'garrison_117_a',
    desc: '<战斗中>部署时使已激活的【突袭】【不屈】层数+4（每回合至多叠加16层）',
    eventType: 'IN_BATTLE',
    eventTypeDesc: '持续叠加',
    eventTypeIcon: 'icon_bond',
  };
  const caps = { entries: [{ gid: 'garrison_117_a', baseCap: 16, cap: 20, extra: 5, total: 25, granted: false }], extraCnt: 1 };
  const tree = GarrisonBlock({ garrison, m: null, garrisonCaps: caps });
  const rich = walk(tree).find((n) => n.type?.name === 'RichText');
  assert.ok(rich.props.text.includes('至多叠加16<@ba.vup>+9</>层'), `annotated text: ${rich.props.text}`);
  const capNode = walk(tree).find((n) => n.props?.['data-testid'] === 'garrison-cap');
  assert.ok(capNode, 'renders final cap line');
  const txt = textOf(capNode);
  assert.ok(txt.includes('16+9') && txt.includes('25'), `cap line text: ${txt}`);
});

test('GarrisonBlock shows plain cap without +n when no bonus applies, and handles granted-only units', () => {
  const garrison = {
    garrisonId: 'garrison_117_a',
    desc: '<战斗中>部署时使已激活的【突袭】【不屈】层数+4（每回合至多叠加16层）',
    eventType: 'IN_BATTLE',
    eventTypeDesc: '持续叠加',
    eventTypeIcon: 'icon_bond',
  };
  const plainCaps = { entries: [{ gid: 'garrison_117_a', baseCap: 16, cap: 16, extra: 0, total: 16, granted: false }], extraCnt: 0 };
  const tree = GarrisonBlock({ garrison, m: null, garrisonCaps: plainCaps });
  const rich = walk(tree).find((n) => n.type?.name === 'RichText');
  assert.equal(rich.props.text, garrison.desc, 'no +0 annotation when bonus is 0');
  const capText = textOf(walk(tree).find((n) => n.props?.['data-testid'] === 'garrison-cap'));
  assert.ok(capText.includes('16') && !capText.includes('+'), `plain cap text: ${capText}`);

  const grantedOnly = { entries: [{ gid: 'garrison_143_a', baseCap: 7, cap: 9, extra: 0, total: 9, granted: true }], extraCnt: 0 };
  assert.deepEqual(summarizeGarrisonCaps(grantedOnly), [{ base: 7, bonus: 2, total: 9, native: false }]);
});
