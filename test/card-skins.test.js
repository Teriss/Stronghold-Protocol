// test/card-skins.test.js — decoupled 名片形象 (card-skins) catalog, room.card { charId, skinId } protocol & lobby
// validation, presentation-manifest hashing, independent client store/sync, and save backup round-trip.
import { describe, test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CARD_SKINS, CARD_SKINS_FORMAT, parseCardSkins, defaultSkinForChar } from '../shared/cardSkins.js';
import { startServer } from '../server/index.js';
import { StubMatch } from '../server/match/StubMatch.js';
import { TestClient } from './helpers/wsClient.js';
import { ERR } from '../shared/constants.js';
import { DEFAULT_VERSION } from '../shared/versions.js';
import { PRESENTATION_DATA, computeVanillaContent } from '../server/plugins/identity.js';
import { DATA_SHIM_JS } from '../server/http/static.js';
import { createAssetIndex } from '../server/http/assetIndex.js';
import { createManifestViews } from '../server/http/assetViews.js';
import { createStaticHandler } from '../server/http/static.js';
import { createStore } from '../public/js/store.js';
import { CARD_KEY, CARD_SKIN_KEY, CARD_SYNC_KEY, setCard, cardStore, cardSkinEntries, cardSkinMatches, filterCardSkinEntries, seatCardSelection } from '../public/js/ui/seatArt.js';
import { installCardSync, SYNC_DEBOUNCE_MS } from '../public/js/ui/loadoutSync.js';
import { buildSaveBackup, parseSaveBackup, applySaveBackup } from '../public/js/ui/saveBackup.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const quietLog = () => ({ info() {}, warn() {}, debug() {}, error() {} });
const ok = async (c, msg) => { const r = await c.request(msg); assert.equal(r.t, 'ok', `${msg.t}: ${JSON.stringify(r)}`); return r; };
const err = async (c, msg, code) => { const r = await c.request(msg); assert.equal(r.t, 'error', JSON.stringify(r)); assert.equal(r.code, code, JSON.stringify(r)); return r; };
const seatOf = (state, id) => state.seats.find((s) => s && s.playerId === id);

// Non-Stronghold-Protocol operator & outfit fixture
const NON_SP_CHAR = 'char_998_nonsp';
const NON_SP_DEF = 'char_998_nonsp#2';
const NON_SP_OUTFIT = 'char_998_nonsp@winter#1';
const NON_SP_SPINE = {
  skel: '/assets/local/card-skins/spine/char_998_nonsp/default/front/model.skel',
  atlas: '/assets/local/card-skins/spine/char_998_nonsp/default/front/model.atlas',
  textures: ['/assets/local/card-skins/spine/char_998_nonsp/default/front/model.png'],
  pma: true,
  anims: { idle: 'Idle' },
};
const SAMPLE_CATALOG = {
  format: CARD_SKINS_FORMAT,
  skins: [
    {
      skinId: NON_SP_OUTFIT,
      charId: NON_SP_CHAR,
      charName: '测试非卫戍干员',
      appellation: 'NonSpOp',
      rarity: 6,
      name: '冬装测试',
      group: '寒境系列',
      isDefault: false,
      stage: null,
      avatar: '/assets/local/card-skins/avatar/nonsp_w.png',
      portrait: '/assets/local/card-skins/portrait/nonsp_w.png',
      roomPortrait: null,
      spine: NON_SP_SPINE,
    },
    {
      skinId: NON_SP_DEF,
      charId: NON_SP_CHAR,
      charName: '测试非卫戍干员',
      appellation: 'NonSpOp',
      rarity: 6,
      name: '测试非卫戍干员 · 精英二',
      group: '默认服装',
      isDefault: true,
      stage: 'E2',
      avatar: '/assets/local/card-skins/avatar/nonsp_2.png',
      portrait: '/assets/local/card-skins/portrait/nonsp_2.png',
      roomPortrait: null,
      spine: NON_SP_SPINE,
    },
  ],
};

test('shared/cardSkins: parseCardSkins validates, indexes, and drops unsafe rows', () => {
  assert.equal(parseCardSkins(null), null);
  assert.equal(parseCardSkins({ format: 99, skins: [] }), null);
  const bad = {
    format: CARD_SKINS_FORMAT,
    skins: [
      ...SAMPLE_CATALOG.skins,
      { skinId: '__proto__', charId: NON_SP_CHAR, avatar: '/assets/a.png' },
      { skinId: 'bad_url@1', charId: NON_SP_CHAR, avatar: '/assets/../secret.png' },
      { skinId: 'no_art@1', charId: NON_SP_CHAR, name: 'No Art' },
      { skinId: 'bad_char@1', charId: 'not_a_char', avatar: '/assets/a.png' },
    ],
  };
  const parsed = parseCardSkins(bad);
  assert.ok(parsed);
  assert.equal(parsed.list.length, 2);
  assert.ok(parsed.bySkin.has(NON_SP_OUTFIT));
  assert.ok(parsed.charIds.has(NON_SP_CHAR));
  assert.deepEqual(parsed.groups, ['寒境系列']);
  assert.equal(defaultSkinForChar(parsed, NON_SP_CHAR)?.skinId, NON_SP_DEF);
});

test('PRESENTATION_DATA excludes card-skins from vanilla cs hash', () => {
  assert.ok(PRESENTATION_DATA.includes(CARD_SKINS));
  const c = computeVanillaContent({
    simDir: path.join(ROOT, 'server/sim'),
    sharedDir: path.join(ROOT, 'shared'),
    dataDir: path.join(ROOT, 'data'),
    shim: DATA_SHIM_JS,
  });
  assert.equal(Object.hasOwn(c.data, CARD_SKINS), false);
  assert.equal(Object.hasOwn(c.index.data, CARD_SKINS), false);
});

test('card-skins.json served view hashes images and spines, and returns {} when missing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sp-card-skins-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, 'data');
  const publicDir = path.join(dir, 'public');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(publicDir, { recursive: true });
  const index = createAssetIndex({ publicDir, rescanGapMs: 0 });
  const views = createManifestViews({ dataDir, index });
  t.after(() => index.close());
  const serve = createStaticHandler({ dataDir, publicDir, pluginsDir: path.join(dir, 'plugins'), packsDir: path.join(dir, 'packs'), sharedDir: path.join(dir, 'shared'), assetIndex: index, views });
  const server = createServer((req, res) => serve(req, res, req.url, '').catch(() => { res.statusCode = 500; res.end(); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((r) => server.close(r)));
  const getJson = async (u) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${u}`);
    assert.equal(res.status, 200);
    return res.json();
  };

  assert.equal(parseCardSkins(await getJson('/data/card-skins.json')), null);

  const write = async (u) => {
    const p = path.join(publicDir, u);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, u);
  };
  for (const s of SAMPLE_CATALOG.skins) {
    await write(s.avatar);
    await write(s.portrait);
  }
  await write(NON_SP_SPINE.skel);
  await write(NON_SP_SPINE.atlas);
  await write(NON_SP_SPINE.textures[0]);
  await fs.writeFile(path.join(dataDir, 'card-skins.json'), JSON.stringify(SAMPLE_CATALOG));
  await index.refresh();

  const served = await getJson('/data/card-skins.json');
  assert.equal(served.format, CARD_SKINS_FORMAT);
  assert.match(served.skins[0].avatar, /^\/assets\/~[0-9a-f]{16}\/local\/card-skins\//);
  assert.match(served.skins[0].spine.skel, /^\/assets\/~[0-9a-f]{16}\/local\/card-skins\//);
  const skelPrefix = /^(\/assets\/~[0-9a-f]{16})\//.exec(served.skins[0].spine.skel)?.[1];
  assert.equal(/^(\/assets\/~[0-9a-f]{16})\//.exec(served.skins[0].spine.atlas)?.[1], skelPrefix);
});

describe('lobby room.card with decoupled cardSkins', () => {
  let srv;
  let tmpData;
  const clients = [];

  before(async () => {
    tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'sp-lobby-cardskin-'));
    const realData = path.join(ROOT, 'data');
    for (const f of ['config.json', 'chess.json', 'bonds.json', 'garrisons.json', 'items.json', 'bands.json',
      'effects.json', 'choices.json', 'enemies.json', 'factions.json', 'waves.json', 'stages.json', 'bosses.json',
      'tokens.json', 'assets.json', 'backups.json', 'card-roster.json']) {
      await fs.copyFile(path.join(realData, f), path.join(tmpData, f));
    }
    await fs.writeFile(path.join(tmpData, 'card-skins.json'), JSON.stringify(SAMPLE_CATALOG));
    srv = await startServer({ port: 0, host: '127.0.0.1', dataDir: tmpData, versions: { default: DEFAULT_VERSION }, log: quietLog(), MatchClass: StubMatch });
  });
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.terminate().catch(() => {})));
  });
  after(async () => {
    await srv?.close();
    if (tmpData) await fs.rm(tmpData, { recursive: true, force: true });
  });

  async function player(name) {
    const c = await TestClient.connect(`ws://127.0.0.1:${srv.port}/ws`);
    clients.push(c);
    const w = await c.hello(name);
    c.id = w.playerId;
    return c;
  }

  test('non-Stronghold-Protocol skinId is accepted, derived, broadcast as cardSkin, and cleared cleanly', async () => {
    const host = await player('Host');
    const guest = await player('Guest');
    await ok(host, { t: 'room.create', mode: 'coop', difficulty: 'FUNNY' });
    const st0 = await host.waitFor('room.state', (s) => s.hostId === host.id);
    await ok(guest, { t: 'room.join', code: st0.code });
    await guest.waitFor('room.state', (s) => !!seatOf(s, guest.id));

    // Pick by skinId alone (charId omitted as ''): server derives NON_SP_CHAR and broadcasts both card + cardSkin
    await ok(host, { t: 'room.card', charId: '', skinId: NON_SP_OUTFIT });
    const seen = await guest.waitFor('room.state', (s) => seatOf(s, host.id)?.cardSkin === NON_SP_OUTFIT);
    assert.equal(seatOf(seen, host.id).card, NON_SP_CHAR);

    // Mismatched charId + skinId is rejected
    await err(host, { t: 'room.card', charId: 'char_498_inside', skinId: NON_SP_OUTFIT }, ERR.BAD_MSG);
    // Unknown skinId for unknown charId is rejected
    await err(host, { t: 'room.card', charId: '', skinId: 'char_999_nobody@x#1' }, ERR.BAD_MSG);

    // Clear resets both card and cardSkin
    await ok(host, { t: 'room.card', charId: '', skinId: '' });
    const cleared = await guest.waitFor('room.state', (s) => !seatOf(s, host.id)?.card && !seatOf(s, host.id)?.cardSkin);
    assert.equal('cardSkin' in seatOf(cleared, host.id), false);
  });
});

test('seatArt: setCard(charId, skinId) and seatCardSelection are decoupled from skinsStore', () => {
  const prev = cardStore.get();
  try {
    setCard(NON_SP_CHAR, NON_SP_OUTFIT);
    assert.equal(cardStore.get()[CARD_KEY], NON_SP_CHAR);
    assert.equal(cardStore.get()[CARD_SKIN_KEY], NON_SP_OUTFIT);

    const ctx = { byChar: new Map(), pool: [{ charId: 'char_498_inside', name: '隐现', rarity: 5 }] };
    // Even if skinsStore / localSkins sets something else, cardSkin wins directly
    const selMe = seatCardSelection({ playerId: 'p1', isBot: false }, ctx, {
      myId: 'p1',
      myCard: NON_SP_CHAR,
      myCardSkin: NON_SP_OUTFIT,
      cardSkins: SAMPLE_CATALOG,
      localSkins: { [NON_SP_CHAR]: 'other#9' },
      otherSkins: true,
    });
    assert.equal(selMe?.charId, NON_SP_CHAR);
    assert.equal(selMe?.skinId, NON_SP_OUTFIT);
    assert.equal(selMe?.label, '测试非卫戍干员 · 冬装测试');
    assert.deepEqual(selMe?.portraits, ['/assets/local/card-skins/portrait/nonsp_w.png', '/assets/local/card-skins/portrait/nonsp_2.png']);
    assert.deepEqual(selMe?.spine, NON_SP_SPINE);

    // Teammate with otherSkins=false falls back to the operator's default art
    const selHidden = seatCardSelection({ playerId: 'p2', isBot: false, card: NON_SP_CHAR, cardSkin: NON_SP_OUTFIT }, ctx, {
      myId: 'p1',
      cardSkins: SAMPLE_CATALOG,
      otherSkins: false,
    });
    assert.equal(selHidden?.skinId, NON_SP_DEF);
    assert.equal(selHidden?.label, '测试非卫戍干员');
    assert.deepEqual(selHidden?.portraits, ['/assets/local/card-skins/portrait/nonsp_2.png']);

    const entries = cardSkinEntries(SAMPLE_CATALOG, null);
    assert.equal(entries.length, 2);
    assert.ok(cardSkinMatches(entries[0], '冬装'));
    assert.ok(cardSkinMatches(entries[0], '寒境'));
    assert.ok(cardSkinMatches(entries[0], 'nonspop'));
  } finally {
    setCard(prev[CARD_KEY], prev[CARD_SKIN_KEY]);
  }
});

test('seatArt: filterCardSkinEntries filters dynamic skins alongside other tabs and filters', () => {
  const dyn = {
    skel: '/assets/local/card-skins/dyn/sample.skel',
    atlas: '/assets/local/card-skins/dyn/sample.atlas',
    textures: ['/assets/local/card-skins/dyn/sample.png'],
    cameraSize: 5,
    skelScale: 1,
    localPos: [0, 0],
    localScale: [1, 1],
    adjust: { x: 0, y: 0, w: 1, h: 1 },
  };
  const entries = [
    { skinId: 'a@dyn#1', charId: 'char_001_a', charName: '甲', zh: '甲', appellation: 'Alpha', rarity: 6, name: '动态时装', group: '时代/I', isDefault: false, dynIllust: dyn },
    { skinId: 'a@static#1', charId: 'char_001_a', charName: '甲', zh: '甲', appellation: 'Alpha', rarity: 6, name: '静态时装', group: '时代/I', isDefault: false, dynIllust: null },
    { skinId: 'b#2', charId: 'char_002_b', charName: '乙', zh: '乙', appellation: 'Beta', rarity: 6, name: '乙 · 精英二', group: '默认服装', isDefault: true, dynIllust: dyn },
    { skinId: 'c#2', charId: 'char_003_c', charName: '丙', zh: '丙', appellation: 'Gamma', rarity: 5, name: '丙 · 精英二', group: '默认服装', isDefault: true, dynIllust: null },
  ];
  assert.deepEqual(filterCardSkinEntries(entries, { tab: 'all' }).map((e) => e.skinId), ['a@dyn#1', 'a@static#1', 'b#2', 'c#2']);
  assert.deepEqual(filterCardSkinEntries(entries, { tab: 'outfit' }).map((e) => e.skinId), ['a@dyn#1', 'a@static#1']);
  assert.deepEqual(filterCardSkinEntries(entries, { tab: 'default' }).map((e) => e.skinId), ['b#2', 'c#2']);
  assert.deepEqual(filterCardSkinEntries(entries, { tab: 'dynamic' }).map((e) => e.skinId), ['a@dyn#1', 'b#2']);
  assert.deepEqual(filterCardSkinEntries(entries, { tab: 'dynamic', group: '时代/I' }).map((e) => e.skinId), ['a@dyn#1']);
  assert.deepEqual(filterCardSkinEntries(entries, { tab: 'dynamic', needle: 'beta' }).map((e) => e.skinId), ['b#2']);
  assert.deepEqual(filterCardSkinEntries(entries, { tab: 'dynamic', star: 5 }).map((e) => e.skinId), []);
});

test('installCardSync syncs decoupled skinId without requiring chess/backups/roster', async (t) => {
  const ticks = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  let time = 0; let tid = 0; const pending = new Map();
  const timers = {
    setTimeout(fn, ms) { const id = ++tid; pending.set(id, { fn, at: time + ms }); return id; },
    clearTimeout(id) { pending.delete(id); },
    async advance(ms) { time += ms; for (const [id, task] of [...pending]) if (task.at <= time) { pending.delete(id); task.fn(); await ticks(); } await ticks(); },
  };
  const net = { status: 'online', sent: [], on() { return () => {}; }, async request(type, body) { net.sent.push({ t: type, ...body }); return { t: 'ok' }; } };
  const target = createStore({ [CARD_KEY]: '', [CARD_SKIN_KEY]: '', [CARD_SYNC_KEY]: 'idle' });
  const content = createStore({ cs: null, status: 'idle' });
  const sync = installCardSync({
    net, timers, target, content,
    getChessReady: async () => [],
    listChess: () => [],
    getBackupsReady: async () => ({}),
    listBackups: () => ({}),
    getRosterReady: async () => ({ format: 1, periods: [], operators: [] }),
    listRoster: () => ({ format: 1, periods: [], operators: [] }),
    watchRoster: () => () => {},
    getCardSkinsReady: async () => SAMPLE_CATALOG,
    listCardSkins: () => SAMPLE_CATALOG,
    watchCardSkins: () => () => {},
  });
  t.after(sync.dispose);

  target.set({ [CARD_KEY]: NON_SP_CHAR, [CARD_SKIN_KEY]: NON_SP_OUTFIT });
  await timers.advance(SYNC_DEBOUNCE_MS);
  assert.deepEqual(net.sent, [{ t: 'room.card', charId: NON_SP_CHAR, skinId: NON_SP_OUTFIT }]);
  assert.equal(target.get()[CARD_SYNC_KEY], 'synced');
});

test('saveBackup round-trips cardSkin alongside card', () => {
  const backup = buildSaveBackup({
    now: 1700000000000,
    loadPref: () => null,
    loadName: () => 'Doc',
    loadStats: () => ({ v: 1, records: [] }),
    loadoutState: { byChar: {}, ops: {} },
    skins: {},
    card: NON_SP_CHAR,
    cardSkin: NON_SP_OUTFIT,
    settings: {},
  });
  assert.equal(backup.data.card, NON_SP_CHAR);
  assert.equal(backup.data.cardSkin, NON_SP_OUTFIT);
  const parsed = parseSaveBackup(backup);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.parsed.card, NON_SP_CHAR);
  assert.equal(parsed.parsed.cardSkin, NON_SP_OUTFIT);
  let applied = null;
  applySaveBackup(parsed.parsed, {
    saveStats: () => true,
    applyLoadout: () => {},
    setSkins: () => {},
    setCard: (c, s) => { applied = [c, s]; },
    setSettings: () => {},
    savePref: () => {},
    saveName: () => {},
    applyAppName: () => {},
    applyLobbyVersion: () => {},
    switchLang: () => {},
  });
  assert.deepEqual(applied, [NON_SP_CHAR, NON_SP_OUTFIT]);
});
