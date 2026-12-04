import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BroadcastChannel } from 'node:worker_threads';
import { startServer } from '../server/index.js';
import { DEFAULT_SPECTATOR_GRACE_MS, Lobby } from '../server/lobby.js';
import { SessionRegistry } from '../server/net.js';
import { StubMatch } from '../server/match/StubMatch.js';
import { getData } from '../server/data.js';
import { ERR } from '../shared/constants.js';
import { TestClient } from './helpers/wsClient.js';
import { createIdentity } from '../public/js/net.js';
import { spectateSwitchReason } from '../public/js/screens/room.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const ok = (r) => assert.deepEqual(r, { ok: true });

function makeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

class RecordingMatch extends StubMatch {
  constructor(opts) {
    super(opts);
    this.removedSpectators = [];
  }
  removeSpectator(playerId) {
    this.removedSpectators.push(playerId);
    super.removeSpectator?.(playerId);
  }
}

test('spectatorGraceMs defaults to min(DEFAULT_SPECTATOR_GRACE_MS, lobbyGraceMs)', () => {
  const reg = new SessionRegistry();
  const prod = new Lobby({ registry: reg, getData, MatchClass: StubMatch, log: quiet });
  assert.equal(prod.spectatorGraceMs(), DEFAULT_SPECTATOR_GRACE_MS);

  const shortLobby = new Lobby({ registry: reg, getData, MatchClass: StubMatch, log: quiet, options: { lobbyGraceMs: 400 } });
  assert.equal(shortLobby.spectatorGraceMs(), 400);

  const explicit = new Lobby({ registry: reg, getData, MatchClass: StubMatch, log: quiet, options: { lobbyGraceMs: 400, spectatorGraceMs: 1200 } });
  assert.equal(explicit.spectatorGraceMs(), 1200);
});

test('in-match spectator disconnect frees the slot after spectatorGraceMs and removes it from the match', async () => {
  const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true, spectatorGraceMs: 150, lobbyGraceMs: 60_000, MatchClass: RecordingMatch });
  const url = `ws://127.0.0.1:${srv.port}/ws`;
  const clients = [];
  const connect = async (name) => {
    const c = await TestClient.connect(url);
    clients.push(c);
    const w = await c.hello(name);
    c.id = w.playerId;
    c.token = w.token;
    return c;
  };
  try {
    const host = await connect('Host');
    await host.request({ t: 'room.create', mode: 'coop', difficulty: 'FUNNY' });
    const created = await host.waitFor('room.state');
    const spec = await connect('Spec');
    assert.equal((await spec.request({ t: 'room.spectate', code: created.code })).t, 'ok');
    await host.waitFor('room.state', (s) => s.spectators.length === 1);
    await host.request({ t: 'room.start' });
    await host.waitFor('room.state', (s) => s.inMatch);

    await spec.terminate();
    await host.waitFor('room.state', (s) => s.spectators.find((x) => x.playerId === spec.id)?.connected === false);
    const freed = await host.waitFor('room.state', (s) => s.inMatch && s.spectators.length === 0, 2000);
    assert.deepEqual(freed.spectators, []);

    const room = srv.lobby.getRoom(created.code);
    assert.ok(room.match.removedSpectators.includes(spec.id));

    const late = await TestClient.connect(url);
    clients.push(late);
    await late.hello('Spec', spec.token);
    assert.equal((await late.waitFor('room.closed')).reason, 'timeout');
  } finally {
    await Promise.all(clients.map((c) => c.terminate().catch(() => {})));
    await srv.close();
  }
});

test('lobby spectator disconnect still expires even if the match starts before spectatorGraceMs elapses', async () => {
  const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true, spectatorGraceMs: 250, lobbyGraceMs: 60_000, MatchClass: RecordingMatch });
  const url = `ws://127.0.0.1:${srv.port}/ws`;
  const clients = [];
  const connect = async (name) => {
    const c = await TestClient.connect(url);
    clients.push(c);
    const w = await c.hello(name);
    c.id = w.playerId;
    c.token = w.token;
    return c;
  };
  try {
    const host = await connect('Host');
    await host.request({ t: 'room.create', mode: 'coop', difficulty: 'FUNNY' });
    const created = await host.waitFor('room.state');
    const spec = await connect('Spec');
    await spec.request({ t: 'room.spectate', code: created.code });
    await host.waitFor('room.state', (s) => s.spectators.length === 1);

    await spec.terminate();
    await host.waitFor('room.state', (s) => s.spectators.find((x) => x.playerId === spec.id)?.connected === false);
    await host.request({ t: 'room.start' });
    await host.waitFor('room.state', (s) => s.inMatch);
    await host.waitFor('room.state', (s) => s.inMatch && s.spectators.length === 0, 2000);
  } finally {
    await Promise.all(clients.map((c) => c.terminate().catch(() => {})));
    await srv.close();
  }
});

test('full spectator strip evicts a disconnected spectator immediately for room.spectate, becomeSpectator, and room.list', (t) => {
  const registry = new SessionRegistry();
  const lobby = new Lobby({ registry, getData, MatchClass: StubMatch, log: quiet, options: { maxSpectators: 2 } });
  t.after(() => lobby.shutdown());

  const frames = new Map();
  const mk = (name) => {
    const s = registry.create(name);
    s.connected = true;
    const f = [];
    frames.set(s.playerId, f);
    s.ws = { readyState: 1, bufferedAmount: 0, send(b) { f.push(JSON.parse(b)); } };
    return s;
  };
  const host = mk('Host');
  const guest = mk('Guest');
  const s1 = mk('Spec1');
  const s2 = mk('Spec2');
  const s3 = mk('Spec3');
  const browser = mk('Browser');

  ok(lobby.create(host, { mode: 'coop', difficulty: 'FUNNY' }));
  const room = lobby.roomOf(host);
  ok(lobby.join(guest, { code: room.code }));
  ok(lobby.spectate(s1, { code: room.code }));
  ok(lobby.spectate(s2, { code: room.code }));

  // Still refused when both spectators are online
  assert.equal(lobby.spectate(s3, { code: room.code }).error, ERR.ROOM_FULL);

  // s1 drops: room.list counts only connected spectators, and s3 immediately evicts s1
  s1.connected = false;
  lobby.onDisconnect(s1);
  ok(lobby.listRooms(browser));
  const list = frames.get(browser.playerId).find((f) => f.t === 'room.list');
  assert.equal(list.rooms[0].spectators, 1);
  assert.equal(list.rooms[0].maxSpectators, 2);

  ok(lobby.spectate(s3, { code: room.code }));
  assert.deepEqual(room.spectators.map((x) => x.playerId), [s2.playerId, s3.playerId]);
  assert.equal(s1.roomCode, null);
  assert.equal(s1.notice, 'timeout');

  // Same for becomeSpectator when s2 drops
  s2.connected = false;
  lobby.onDisconnect(s2);
  ok(lobby.spectate(guest, { code: room.code }));
  assert.deepEqual(room.spectators.map((x) => x.playerId), [s3.playerId, guest.playerId]);
  assert.equal(s2.roomCode, null);
  assert.equal(s2.notice, 'timeout');
});

test('spectateSwitchReason ignores disconnected spectators', () => {
  const seat = (id, connected) => ({ playerId: id, isBot: false, connected, ready: false });
  const room = { mode: 'coop', inMatch: false, hostId: 'h', maxSpectators: 2 };
  const facts = {
    humans: [seat('h', true), seat('g', true)],
    spectators: [{ playerId: 's1', connected: true }, { playerId: 's2', connected: false }],
  };
  assert.equal(spectateSwitchReason(room, facts, 'h'), '');
});

test('identity.setSpectating allows same-tab reload but prevents auto-resume across browser close', async (t) => {
  const local = makeStorage();
  const channelName = `sp.spec.identity.${process.pid}.${Date.now()}`;
  const channels = [];
  const mkTab = (tabId, session = makeStorage()) => {
    const ch = new BroadcastChannel(channelName);
    channels.push(ch);
    return {
      ch,
      session,
      id: createIdentity({ local, session, channel: ch, tabId, queryMs: 10 }),
    };
  };
  t.after(() => channels.forEach((c) => c.close()));

  const tab1 = mkTab('tab1');
  await tab1.id.init();
  tab1.id.saveToken('tok_spec_1');
  assert.deepEqual(JSON.parse(local.getItem('sp.tokens')), ['tok_spec_1']);

  tab1.id.setSpectating(true);
  assert.deepEqual(JSON.parse(local.getItem('sp.tokens')), []);
  assert.equal(tab1.session.getItem('sp.token'), 'tok_spec_1');

  // Same-tab reload closes the old page's channel, keeps sessionStorage, and resumes
  tab1.ch.close();
  const reloaded = mkTab('tab1-reload', tab1.session);
  const reloadTok = await reloaded.id.init();
  assert.equal(reloadTok, 'tok_spec_1');
  reloaded.ch.close();

  // Closing the browser clears sessionStorage: new window does NOT auto-resume the spectator token
  const newWindow = mkTab('tab2-fresh', makeStorage());
  const freshTok = await newWindow.id.init();
  assert.equal(freshTok, null);

  // Switching back to a seated player (or leaving spectate) restores localStorage persistence
  reloaded.id.saveToken('tok_spec_1');
  reloaded.id.setSpectating(false);
  assert.deepEqual(JSON.parse(local.getItem('sp.tokens')), ['tok_spec_1']);
});
