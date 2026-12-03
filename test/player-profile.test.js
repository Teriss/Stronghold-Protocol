// test/player-profile.test.js — official Player Avatar & Namecard Skin catalog, room.profile protocol & lobby
// validation, Match.publicView() propagation, client resolvers/sync, save backup, and 1:1 roomPortrait framing.
import { describe, test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  PLAYER_PROFILE,
  PLAYER_PROFILE_VERSION,
  DEFAULT_AVATAR_ID,
  ASSISTANT_AVATAR_ID,
  DEFAULT_NAMECARD_ID,
  parsePlayerProfile,
} from '../shared/playerProfile.js';
import { parseAnimatedImageDurationMs } from '../public/js/ui/emotes.js';
import { CARD_SKINS_FORMAT } from '../shared/cardSkins.js';
import { startServer } from '../server/index.js';
import { TestClient } from './helpers/wsClient.js';
import { ERR } from '../shared/constants.js';
import { DEFAULT_VERSION } from '../shared/versions.js';
import { PRESENTATION_DATA, computeVanillaContent } from '../server/plugins/identity.js';
import { DATA_SHIM_JS, createStaticHandler } from '../server/http/static.js';
import { createAssetIndex } from '../server/http/assetIndex.js';
import { createManifestViews } from '../server/http/assetViews.js';
import { createStore } from '../public/js/store.js';
import {
  AVATAR_KEY,
  NAMECARD_KEY,
  PROFILE_SYNC_KEY,
  profileStore,
  setProfileAvatar,
  setProfileNamecard,
  resolvePlayerAvatarUrl,
  resolvePlayerNamecard,
} from '../public/js/ui/playerProfile.js';
import { seatCardSelection } from '../public/js/ui/seatArt.js';
import { installProfileSync, SYNC_DEBOUNCE_MS } from '../public/js/ui/loadoutSync.js';
import { buildSaveBackup, parseSaveBackup, applySaveBackup } from '../public/js/ui/saveBackup.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const quietLog = () => ({ info() {}, warn() {}, debug() {}, error() {} });
const ok = async (c, msg) => { const r = await c.request(msg); assert.equal(r.t, 'ok', `${msg.t}: ${JSON.stringify(r)}`); return r; };
const err = async (c, msg, code) => { const r = await c.request(msg); assert.equal(r.t, 'error', JSON.stringify(r)); assert.equal(r.code, code, JSON.stringify(r)); return r; };
const seatOf = (state, id) => state.seats.find((s) => s && s.playerId === id);

const SAMPLE_PROFILE = {
  version: PLAYER_PROFILE_VERSION,
  source: 'test-fixture',
  avatarTypes: [
    { id: 'ASSISTANT', name: '名片形象', sortId: 1 },
    { id: 'SPECIAL', name: '特殊获取', sortId: 3 },
    { id: 'DEFAULT', name: '默认头像', sortId: 5 },
  ],
  avatars: [
    { id: ASSISTANT_AVATAR_ID, type: 'ASSISTANT', name: '助理干员', desc: '当前名片形象', sortId: 1, dynamic: false, assistant: true, art: null },
    { id: DEFAULT_AVATAR_ID, type: 'DEFAULT', name: '初始头像', desc: '默认头像', sortId: 1, dynamic: false, assistant: false, art: '/assets/local/profile/avatars/def_01.webp' },
    { id: 'avatar_special_47', type: 'SPECIAL', name: '“雷姆必拓的睦”', desc: '购买礼包获得', sortId: 48, dynamic: false, assistant: false, art: '/assets/local/profile/avatars/special_47.webp' },
  ],
  namecardGroups: [
    { id: 'SPECIAL', name: '高阶名片', sortId: 2 },
    { id: 'BASE', name: '基础名片', sortId: 3 },
  ],
  namecards: [
    {
      id: DEFAULT_NAMECARD_ID,
      name: '默认皮肤',
      groupType: 'BASE',
      themeName: '',
      desc: '默认',
      sortId: 1,
      themeColor: '#0098dc',
      textColor: '#323232',
      variants: [
        { id: DEFAULT_NAMECARD_ID, tmpl: 0, short: '/assets/local/profile/namecards/rhodes_s.webp', long: '/assets/local/profile/namecards/rhodes_l.webp' },
      ],
    },
    {
      id: 'nc_avemujica_1',
      name: '永恒的演出',
      groupType: 'SPECIAL',
      themeName: '永恒的演出',
      desc: '演出永不落幕。',
      sortId: 22,
      themeColor: '#c41c55',
      textColor: '#ffffff',
      variants: [
        { id: 'nc_avemujica_1', tmpl: 0, short: '/assets/local/profile/namecards/ave_v0_s.webp', long: '/assets/local/profile/namecards/ave_v0_l.webp' },
        { id: 'nc_avemujica_1#2', tmpl: 2, short: '/assets/local/profile/namecards/ave_v2_s.webp', long: '/assets/local/profile/namecards/ave_v2_l.webp' },
      ],
    },
  ],
};

const SAMPLE_CARD_SKINS = {
  format: CARD_SKINS_FORMAT,
  skins: [
    {
      skinId: 'char_4183_mortis#1',
      charId: 'char_4183_mortis',
      charName: '若叶睦',
      appellation: 'Mortis',
      rarity: 5,
      name: '若叶睦 · 初始',
      group: '默认服装',
      isDefault: true,
      stage: 'E0',
      avatar: '/assets/local/card-skins/avatar/mortis_1.png',
      portrait: '/assets/local/card-skins/portrait/mortis_1.png',
      roomPortrait: '/assets/local/card-skins/room/mortis_1.webp',
      spine: null,
    },
    {
      skinId: 'char_4183_mortis@ave#1',
      charId: 'char_4183_mortis',
      charName: '若叶睦',
      appellation: 'Mortis',
      rarity: 5,
      name: '提线的本我',
      group: 'Ave Mujica',
      isDefault: false,
      stage: null,
      avatar: '/assets/local/card-skins/avatar/mortis_ave.png',
      portrait: '/assets/local/card-skins/portrait/mortis_ave.png',
      roomPortrait: '/assets/local/card-skins/room/mortis_ave.webp',
      spine: null,
    },
  ],
};

test('shared/playerProfile: parsePlayerProfile indexes avatars, namecard skins, and variants', () => {
  assert.equal(parsePlayerProfile(null), null);
  assert.equal(parsePlayerProfile({ version: 99, avatars: [] }), null);
  const bad = {
    version: PLAYER_PROFILE_VERSION,
    avatarTypes: SAMPLE_PROFILE.avatarTypes,
    avatars: [
      ...SAMPLE_PROFILE.avatars,
      { id: '__proto__', type: 'SPECIAL', art: '/assets/x.webp' },
      { id: 'bad_url', type: 'SPECIAL', art: '/assets/../secret.webp' },
    ],
    namecardGroups: SAMPLE_PROFILE.namecardGroups,
    namecards: [
      ...SAMPLE_PROFILE.namecards,
      { id: 'bad_nc', variants: [{ id: 'bad_nc', tmpl: 0, short: 'https://evil.example/x.webp' }] },
    ],
  };
  const parsed = parsePlayerProfile(bad);
  assert.ok(parsed);
  assert.equal(parsed.avatars.length, 3);
  assert.equal(parsed.byAvatar.get(ASSISTANT_AVATAR_ID)?.assistant, true);
  assert.equal(parsed.namecards.length, 2);
  assert.equal(parsed.namecards[0].dynamic, false);
  assert.equal(parsed.byNamecardVariant.get('nc_avemujica_1')?.tmpl, 0);
  assert.equal(parsed.byNamecardVariant.get('nc_avemujica_1#2')?.short, '/assets/local/profile/namecards/ave_v2_s.webp');
  const dynNc = parsePlayerProfile({
    version: PLAYER_PROFILE_VERSION,
    avatars: SAMPLE_PROFILE.avatars,
    namecardGroups: [{ id: 'DYNAMIC', name: '动态名片', sortId: 1 }],
    namecards: [{
      id: 'nc_p3r_1',
      name: '月落镜水',
      groupType: 'DYNAMIC',
      themeColor: '#366ad3',
      textColor: '#d4d4d4',
      variants: [{ id: 'nc_p3r_1', tmpl: 0, short: '/assets/local/profile/namecards/nc_p3r_1_s.webp', long: '/assets/local/profile/namecards/nc_p3r_1_l.webp' }],
    }],
  });
  assert.equal(dynNc?.byNamecard.get('nc_p3r_1')?.dynamic, true);
});

test('extracted dynamic avatars and dynamic namecards are animated WebPs when present', async (t) => {
  const manifestPath = path.join(ROOT, 'data/player-profile.json');
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  } catch {
    t.skip('data/player-profile.json not present');
    return;
  }
  const parsed = parsePlayerProfile(raw);
  assert.ok(parsed);
  const dynAvatars = parsed.avatars.filter((a) => a.dynamic);
  const dynNamecards = parsed.namecards.filter((n) => n.dynamic);
  assert.ok(dynAvatars.length > 0, 'expected dynamic avatars in catalog');
  assert.ok(dynNamecards.length > 0, 'expected dynamic namecards in catalog');

  const firstAv = path.join(ROOT, 'public', dynAvatars[0].art.slice(1));
  try {
    await fs.access(firstAv);
  } catch {
    t.skip('extracted profile assets not present');
    return;
  }

  for (const a of dynAvatars) {
    const buf = await fs.readFile(path.join(ROOT, 'public', a.art.slice(1)));
    const ms = parseAnimatedImageDurationMs(buf);
    assert.ok(ms && ms > 0, `${a.id} (${a.art}) should be an animated WebP`);
  }
  for (const nc of dynNamecards) {
    for (const v of nc.variants) {
      for (const k of ['short', 'long']) {
        if (!v[k]) continue;
        const buf = await fs.readFile(path.join(ROOT, 'public', v[k].slice(1)));
        const ms = parseAnimatedImageDurationMs(buf);
        assert.ok(ms && ms > 0, `${v.id} ${k} (${v[k]}) should be an animated WebP`);
      }
    }
  }
});

test('PRESENTATION_DATA excludes player-profile from vanilla cs hash', () => {
  assert.ok(PRESENTATION_DATA.includes(PLAYER_PROFILE));
  const c = computeVanillaContent({
    simDir: path.join(ROOT, 'server/sim'),
    sharedDir: path.join(ROOT, 'shared'),
    dataDir: path.join(ROOT, 'data'),
    shim: DATA_SHIM_JS,
  });
  assert.equal(Object.hasOwn(c.data, PLAYER_PROFILE), false);
  assert.equal(Object.hasOwn(c.index.data, PLAYER_PROFILE), false);
});

test('player-profile.json served view hashes images and returns {} when missing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sp-player-profile-'));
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

  assert.equal(parsePlayerProfile(await getJson('/data/player-profile.json')), null);

  const write = async (u) => {
    const p = path.join(publicDir, u);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, u);
  };
  for (const a of SAMPLE_PROFILE.avatars) if (a.art) await write(a.art);
  for (const nc of SAMPLE_PROFILE.namecards) {
    for (const v of nc.variants) {
      if (v.short) await write(v.short);
      if (v.long) await write(v.long);
    }
  }
  await fs.writeFile(path.join(dataDir, 'player-profile.json'), JSON.stringify(SAMPLE_PROFILE));
  await index.refresh();

  const served = await getJson('/data/player-profile.json');
  assert.equal(served.version, PLAYER_PROFILE_VERSION);
  assert.match(served.avatars[1].art, /^\/assets\/~[0-9a-f]{16}\/local\/profile\/avatars\//);
  assert.match(served.namecards[1].variants[1].short, /^\/assets\/~[0-9a-f]{16}\/local\/profile\/namecards\//);
});

describe('lobby room.profile validation & Match propagation', () => {
  let srv;
  let tmpData;
  let host;
  let guest;
  const openClients = [];

  before(async () => {
    tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'sp-lobby-profile-'));
    const realData = path.join(ROOT, 'data');
    for (const f of ['config.json', 'chess.json', 'bonds.json', 'garrisons.json', 'items.json', 'bands.json',
      'effects.json', 'choices.json', 'enemies.json', 'factions.json', 'waves.json', 'stages.json', 'bosses.json',
      'tokens.json', 'assets.json', 'backups.json', 'card-roster.json']) {
      await fs.copyFile(path.join(realData, f), path.join(tmpData, f));
    }
    await fs.writeFile(path.join(tmpData, 'player-profile.json'), JSON.stringify(SAMPLE_PROFILE));
    await fs.writeFile(path.join(tmpData, 'card-skins.json'), JSON.stringify(SAMPLE_CARD_SKINS));
    srv = await startServer({ port: 0, host: '127.0.0.1', dataDir: tmpData, versions: { default: DEFAULT_VERSION }, log: quietLog() });
  });
  after(async () => {
    await srv?.close();
    if (tmpData) await fs.rm(tmpData, { recursive: true, force: true });
  });
  afterEach(async () => {
    while (openClients.length) {
      const c = openClients.pop();
      try { await c.terminate(); } catch { /* closed */ }
    }
  });

  const connect = async (name) => {
    const c = await TestClient.connect(`ws://127.0.0.1:${srv.port}/ws`);
    openClients.push(c);
    const w = await c.hello(name);
    c.id = w.playerId;
    return c;
  };

  test('room.profile stores avatar & namecard on seat, rejects unknown IDs, and forwards to Match.publicView()', async () => {
    host = await connect('HostDr');
    guest = await connect('GuestDr');
    await ok(host, { t: 'room.create', mode: 'coop', difficulty: 'NORMAL' });
    const st0 = await host.waitFor('room.state', (s) => s.hostId === host.id);
    const code = st0.code;
    await ok(guest, { t: 'room.join', code });
    await guest.waitFor('room.state', (s) => !!seatOf(s, guest.id));

    await err(host, { t: 'room.profile', avatarId: 'nonexistent_avatar' }, ERR.BAD_MSG);
    await err(host, { t: 'room.profile', namecardId: 'nc_unknown#9' }, ERR.BAD_MSG);

    await ok(host, { t: 'room.profile', avatarId: 'avatar_special_47', namecardId: 'nc_avemujica_1#2' });
    const seen = await guest.waitFor('room.state', (s) => seatOf(s, host.id)?.namecard === 'nc_avemujica_1#2');
    const hs = seatOf(seen, host.id);
    assert.equal(hs.avatar, 'avatar_special_47');
    assert.equal(hs.namecard, 'nc_avemujica_1#2');
    assert.equal(Object.hasOwn(seatOf(seen, guest.id), 'avatar'), false);
    assert.equal(Object.hasOwn(seatOf(seen, guest.id), 'namecard'), false);

    // Start real Match & verify publicView() includes avatar/namecard only for human who set them
    await ok(guest, { t: 'room.ready', ready: true });
    const pubWait = host.waitFor('m.public');
    await ok(host, { t: 'room.start' });
    const pub = await pubWait;
    const hp = pub.players.find((p) => p.playerId === host.id);
    const gp = pub.players.find((p) => p.playerId === guest.id);
    assert.equal(hp.avatar, 'avatar_special_47');
    assert.equal(hp.namecard, 'nc_avemujica_1#2');
    assert.equal(Object.hasOwn(gp, 'avatar'), false);
    assert.equal(Object.hasOwn(gp, 'namecard'), false);

    // Clearing restores omission on seat
    await ok(host, { t: 'room.profile', avatarId: '', namecardId: '' });
    const cleared = await guest.waitFor('room.state', (s) => !seatOf(s, host.id)?.avatar && !seatOf(s, host.id)?.namecard);
    assert.equal(Object.hasOwn(seatOf(cleared, host.id), 'avatar'), false);
    assert.equal(Object.hasOwn(seatOf(cleared, host.id), 'namecard'), false);
  });
});

test('playerProfile resolvers support explicit avatar, ASSISTANT mode, namecard variants, and bots', () => {
  const p = { playerId: 'p1', name: 'Dr.A', avatar: 'avatar_special_47', namecard: 'nc_avemujica_1#2', isBot: false };
  const bot = { playerId: 'ai_1', name: 'AI·凯尔希', isBot: true, avatar: 'avatar_special_47', namecard: 'nc_avemujica_1#2' };

  assert.equal(resolvePlayerAvatarUrl(bot, { profile: SAMPLE_PROFILE }), null);
  assert.equal(resolvePlayerNamecard(bot, { profile: SAMPLE_PROFILE }), null);

  assert.equal(
    resolvePlayerAvatarUrl(p, { profile: SAMPLE_PROFILE }),
    '/assets/local/profile/avatars/special_47.webp',
  );
  assert.equal(
    resolvePlayerAvatarUrl({ playerId: 'p2', isBot: false }, { profile: SAMPLE_PROFILE }),
    '/assets/local/profile/avatars/def_01.webp',
  );
  // ASSISTANT mode follows seat-card skin, respecting otherSkins=false for teammates
  assert.equal(
    resolvePlayerAvatarUrl(
      { playerId: 'p1', isBot: false, avatar: ASSISTANT_AVATAR_ID, card: 'char_4183_mortis', cardSkin: 'char_4183_mortis@ave#1' },
      { myId: 'p1', myAvatar: ASSISTANT_AVATAR_ID, myCard: 'char_4183_mortis', myCardSkin: 'char_4183_mortis@ave#1', profile: SAMPLE_PROFILE, cardSkins: SAMPLE_CARD_SKINS },
    ),
    '/assets/local/card-skins/avatar/mortis_ave.png',
  );
  assert.equal(
    resolvePlayerAvatarUrl(
      { playerId: 'p2', isBot: false, avatar: ASSISTANT_AVATAR_ID, card: 'char_4183_mortis', cardSkin: 'char_4183_mortis@ave#1' },
      { myId: 'p1', profile: SAMPLE_PROFILE, cardSkins: SAMPLE_CARD_SKINS, otherSkins: false },
    ),
    '/assets/local/card-skins/avatar/mortis_1.png',
  );

  assert.equal(
    resolvePlayerNamecard(p, { profile: SAMPLE_PROFILE })?.short,
    '/assets/local/profile/namecards/ave_v2_s.webp',
  );
  assert.equal(
    resolvePlayerNamecard({ playerId: 'p2', isBot: false }, { profile: SAMPLE_PROFILE })?.id,
    DEFAULT_NAMECARD_ID,
  );
});

test('seatCardSelection prefers 1:1 roomPortrait for legacy pickChar and auto-assigned operators', () => {
  const ctx = {
    byChar: new Map([['char_4183_mortis', { charId: 'char_4183_mortis', name: '若叶睦', rarity: 5, isGolden: true }]]),
    pool: [{ charId: 'char_4183_mortis', name: '若叶睦', rarity: 5, isGolden: true }],
    pending: false,
  };
  const assets = {
    chars: {
      char_4183_mortis: {
        portrait: '/assets/char/portrait/char_4183_mortis.png',
      },
    },
  };
  const sel = seatCardSelection({ playerId: 'p1', card: 'char_4183_mortis', isBot: false }, ctx, {
    cardSkins: SAMPLE_CARD_SKINS, assets,
  });
  assert.equal(sel?.portraits[0], '/assets/local/card-skins/room/mortis_1.webp');
  assert.equal(sel?.portraits[1], '/assets/char/portrait/char_4183_mortis.png');

  const autoSel = seatCardSelection({ playerId: 'p1', isBot: false }, ctx, {
    cardSkins: SAMPLE_CARD_SKINS, assets,
  });
  assert.equal(autoSel?.portraits[0], '/assets/local/card-skins/room/mortis_1.webp');
});

test('installProfileSync syncs avatarId & namecardId without blocking on absent profile data', async (t) => {
  const ticks = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  let time = 0; let tid = 0; const pending = new Map();
  const timers = {
    setTimeout(fn, ms) { const id = ++tid; pending.set(id, { fn, at: time + ms }); return id; },
    clearTimeout(id) { pending.delete(id); },
    async advance(ms) { time += ms; for (const [id, task] of [...pending]) if (task.at <= time) { pending.delete(id); task.fn(); await ticks(); } await ticks(); },
  };
  const net = { status: 'online', sent: [], on() { return () => {}; }, async request(type, body) { net.sent.push({ t: type, ...body }); return { t: 'ok' }; } };
  const target = createStore({ [AVATAR_KEY]: '', [NAMECARD_KEY]: '', [PROFILE_SYNC_KEY]: 'idle' });
  const content = createStore({ cs: null, status: 'idle' });
  const sync = installProfileSync({
    net, timers, target, content,
    getProfileReady: async () => SAMPLE_PROFILE,
    listProfile: () => SAMPLE_PROFILE,
    watchProfile: () => () => {},
  });
  t.after(sync.dispose);

  target.set({ [AVATAR_KEY]: 'avatar_special_47', [NAMECARD_KEY]: 'nc_avemujica_1#2' });
  await timers.advance(SYNC_DEBOUNCE_MS);
  assert.deepEqual(net.sent, [{ t: 'room.profile', avatarId: 'avatar_special_47', namecardId: 'nc_avemujica_1#2' }]);
  assert.equal(target.get()[PROFILE_SYNC_KEY], 'synced');
});

test('saveBackup round-trips avatarId and namecardId cleanly', () => {
  const backup = buildSaveBackup({
    loadPref: () => null,
    loadName: () => 'Doctor',
    loadStats: () => ({ v: 1, records: [] }),
    loadoutState: {},
    skins: {},
    card: '',
    cardSkin: 'char_4183_mortis@ave#1',
    avatarId: 'avatar_special_47',
    namecardId: 'nc_avemujica_1#2',
    settings: {},
  });
  assert.equal(backup.data.avatarId, 'avatar_special_47');
  assert.equal(backup.data.namecardId, 'nc_avemujica_1#2');
  const parsed = parseSaveBackup(backup);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.parsed.avatarId, 'avatar_special_47');
  assert.equal(parsed.parsed.namecardId, 'nc_avemujica_1#2');

  let applied = null;
  applySaveBackup(parsed.parsed, {
    saveStats: () => true,
    applyLoadout: () => {},
    setSkins: () => {},
    setCard: () => {},
    setProfile: (a, n) => { applied = { a, n }; },
    setSettings: () => {},
    savePref: () => {},
    saveName: () => {},
    applyAppName: () => {},
    applyLobbyVersion: () => {},
    switchLang: () => {},
  });
  assert.deepEqual(applied, { a: 'avatar_special_47', n: 'nc_avemujica_1#2' });

  // Reset global stores altered earlier in the suite
  setProfileAvatar('');
  setProfileNamecard('');
  assert.equal(profileStore.get()[AVATAR_KEY], '');
  assert.equal(profileStore.get()[NAMECARD_KEY], '');
});
