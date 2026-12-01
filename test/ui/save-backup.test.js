// Unit tests (Node) for unified one-click save backup & restore (public/js/ui/saveBackup.js).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAVE_BACKUP_KIND, SAVE_BACKUP_VERSION, ALL_DIY_KEYS,
  buildSaveBackup, parseSaveBackup, applySaveBackup, exportSaveFilename,
} from '../../public/js/ui/saveBackup.js';
import { buildRecord, emptyStats, STATS_VERSION, onStatsChange, saveStats } from '../../public/js/ui/stats.js';
import { diyPrefKey } from '../../public/js/ui/diyModel.js';
import { DEFAULT_VERSION } from '../../shared/versions.js';

function sampleRecord(seed = 1001, name = '博士A') {
  return buildRecord({
    t: 'm.result',
    victory: true,
    roundsPassed: 12,
    hiddenReached: false,
    hiddenCleared: false,
    reason: 'victory',
    teamLp: 20,
    modeId: 'mode_single_normal',
    difficulty: 'NORMAL',
    stageId: 'stage_normal',
    bossId: 'enemy_boss',
    hiddenBossId: null,
    seed,
    durationMs: 600000,
    players: [{
      playerId: 'p_self',
      seat: 0,
      name,
      isBot: false,
      left: false,
      alive: true,
      victory: true,
      roundsPassed: 12,
      eliminatedRound: null,
      lp: 20,
      bandId: 'band_amiya',
      title: null,
      trophies: 10,
      reward: 30,
      lineup: [],
      bonds: [],
      stats: { dmgDealt: 1000, kills: 15 },
    }],
  }, { myId: 'p_self', now: 1700000000000 + seed });
}

describe('saveBackup (public/js/ui/saveBackup.js)', () => {
  test('buildSaveBackup collects all cross-browser save data and excludes unrelated prefs', () => {
    const rec = sampleRecord(101, '阿米娅');
    const regDiyKey = diyPrefKey('act3autochess@V3_1');
    const prefMap = {
      lang: 'en',
      'lobby.version': 'act3autochess@V3_1',
      'lobby.difficulty': 'HARD',
      'lobby.simKind': 'solo',
      'lobby.soloUnlimited': true,
      'loadout.view': 'card',
      'loadout.group': 'bond',
      'loadout.indexFolded': true,
      'room.aiLast': true,
      'recentRooms': ['ABCD'], // ephemeral — must NOT be exported
      'remoteHosts': ['192.168.1.2:3000'], // device-specific — must NOT be exported
      [diyPrefKey(DEFAULT_VERSION)]: { v: 1, picks: { chess_diy_5_1: { charId: 'char_102_texas', skillIndex: 2, uniEquipId: 'uniequip_002_texas' } } },
      [regDiyKey]: { v: 1, picks: { chess_diy_6_1: { charId: 'char_4082_qiubai', skillIndex: 2 } } },
    };

    const backup = buildSaveBackup({
      now: Date.UTC(2026, 11, 1, 15, 30),
      loadName: () => '  阿米娅  ',
      loadStats: () => ({ v: STATS_VERSION, records: [rec] }),
      loadPref: (k, fb) => (Object.hasOwn(prefMap, k) ? prefMap[k] : fb),
      loadoutState: {
        byChar: { char_102_texas: { skill: 1, module: 'uniequip_002_texas' } },
        ops: { char_102_texas: { potential: 3, cultivate: 1 } },
        notOwnedChars: ['char_112_siege'],
      },
      skins: { char_102_texas: 'skin_winter' },
      card: 'char_102_texas',
      settings: { bgm: 0.4, sfx: 0.8, voiceLang: 'jp', textSize: 'md' },
    });

    assert.equal(backup.kind, SAVE_BACKUP_KIND);
    assert.equal(backup.v, SAVE_BACKUP_VERSION);
    assert.equal(backup.data.name, '阿米娅');
    assert.equal(backup.data.stats.records.length, 1);
    assert.deepEqual(backup.data.loadout, {
      byChar: { char_102_texas: { skill: 1, module: 'uniequip_002_texas' } },
      ops: { char_102_texas: { potential: 3, cultivate: 1 } },
    });
    assert.deepEqual(backup.data.ownership, { notOwnedChars: ['char_112_siege'] });
    assert.equal(Object.keys(backup.data.diy).length, 2);
    assert.deepEqual(backup.data.skins, { char_102_texas: 'skin_winter' });
    assert.equal(backup.data.card, 'char_102_texas');
    assert.equal(backup.data.settings.bgm, 0.4);
    assert.equal(backup.data.settings.voiceLang, 'jp');
    assert.equal(backup.data.lang, 'en');
    assert.equal(backup.data.prefs['lobby.version'], 'act3autochess@V3_1');
    assert.equal(backup.data.prefs['lobby.soloUnlimited'], true);
    assert.equal(Object.hasOwn(backup.data.prefs, 'recentRooms'), false);
    assert.equal(Object.hasOwn(backup.data.prefs, 'remoteHosts'), false);
  });

  test('parseSaveBackup merges stats by record id, sanitizes inputs, and strips unsafe keys', () => {
    const existing = sampleRecord(201, '旧代号');
    const incomingNew = sampleRecord(202, '新代号');
    const backup = buildSaveBackup({
      loadName: () => '新代号',
      loadStats: () => ({ v: STATS_VERSION, records: [incomingNew, existing] }),
      loadPref: (k, fb) => (k === 'diy' ? { v: 1, picks: { slot_1: { charId: 'char_102_texas', skillIndex: 1 } } } : fb),
      loadoutState: {
        byChar: { char_102_texas: { skill: 2 } },
        ops: { char_102_texas: { potential: 2 } },
        notOwnedChars: ['char_290_vigna'],
      },
      skins: { char_102_texas: 'skin_1' },
      card: 'char_102_texas',
      settings: { muted: true, quality: 'low' },
    });

    // Inject unknown/unsafe keys to ensure strict filtering.
    const tampered = JSON.parse(JSON.stringify(backup));
    tampered.data.diy['diy.unknown_version'] = { slot_x: { charId: 'char_999' } };
    tampered.data.prefs['__proto__'] = { polluted: true };
    tampered.data.prefs['unknown.pref'] = 'bad';
    tampered.data.prefs['lobby.simKind'] = 'invalid';

    const res = parseSaveBackup(tampered, { v: STATS_VERSION, records: [existing] });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.summary.name, '新代号');
    assert.equal(res.summary.statsTotal, 2);
    assert.equal(res.summary.statsAdded, 1);
    assert.equal(res.summary.statsSkipped, 1);
    assert.equal(res.summary.loadoutCount, 1);
    assert.equal(res.summary.opsCount, 1);
    assert.equal(res.summary.notOwnedCount, 1);
    assert.equal(res.summary.diyCount, 1);
    assert.equal(res.summary.skinsCount, 1);
    assert.equal(res.summary.hasCard, true);
    assert.equal(res.summary.hasSettings, true);
    assert.equal(res.parsed.stats.merged.records.length, 2);
    assert.equal(Object.hasOwn(res.parsed.diy, 'diy.unknown_version'), false);
    assert.equal(Object.hasOwn(res.parsed.prefs, 'unknown.pref'), false);
    assert.equal(Object.hasOwn(res.parsed.prefs, 'lobby.simKind'), false);
    assert.equal(({}).polluted, undefined);
  });

  test('parseSaveBackup rejects wrong kinds, malformed payloads, and newer client versions', () => {
    assert.deepEqual(parseSaveBackup(null), { ok: false, code: 'save-bad-file' });
    assert.deepEqual(parseSaveBackup({ kind: 'local-stats', v: 3, records: [] }), { ok: false, code: 'save-bad-file' });
    assert.deepEqual(parseSaveBackup({ kind: 'stronghold.loadout', v: 2, byChar: {} }), { ok: false, code: 'save-bad-file' });
    assert.deepEqual(parseSaveBackup({ kind: SAVE_BACKUP_KIND, v: SAVE_BACKUP_VERSION + 1, data: {} }), { ok: false, code: 'save-newer-version' });
    assert.deepEqual(parseSaveBackup({ kind: SAVE_BACKUP_KIND, v: 1, data: {} }), { ok: false, code: 'save-bad-file' });

    // Newer stats format embedded inside a v1 save envelope must also return save-newer-version.
    const withNewerStats = {
      kind: SAVE_BACKUP_KIND,
      v: 1,
      data: {
        name: '博士',
        stats: { kind: 'local-stats', v: STATS_VERSION + 1, records: [] },
      },
    };
    assert.deepEqual(parseSaveBackup(withNewerStats, emptyStats()), { ok: false, code: 'save-newer-version' });
  });

  test('applySaveBackup writes every section via injected handlers and reports statsSaved', () => {
    const rec = sampleRecord(301, '凯尔希');
    const backup = buildSaveBackup({
      loadName: () => '凯尔希',
      loadStats: () => ({ v: STATS_VERSION, records: [rec] }),
      loadPref: (k, fb) => (k === 'lang' ? 'ja' : k === 'lobby.version' ? 'act2autochess' : fb),
      loadoutState: {
        byChar: { char_003_kalts: { skill: 2 } },
        ops: {},
        notOwnedChars: [],
      },
      skins: { char_003_kalts: 'skin_kalts' },
      card: 'char_003_kalts',
      settings: { bgm: 0.25 },
    });

    const parsed = parseSaveBackup(JSON.parse(JSON.stringify(backup)), emptyStats());
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const calls = {
      stats: null,
      loadout: null,
      skins: null,
      card: null,
      settings: null,
      prefs: {},
      savedName: null,
      appName: null,
      lobbyVersion: undefined,
      lang: null,
    };

    const { statsSaved } = applySaveBackup(parsed.parsed, {
      saveStats: (s) => { calls.stats = s; return true; },
      applyLoadout: (b) => { calls.loadout = b; },
      setSkins: (s) => { calls.skins = s; },
      setCard: (c) => { calls.card = c; },
      setSettings: (s) => { calls.settings = s; },
      savePref: (k, v) => { calls.prefs[k] = v; },
      saveName: (n) => { calls.savedName = n; },
      applyAppName: (n) => { calls.appName = n; },
      applyLobbyVersion: (v) => { calls.lobbyVersion = v; },
      switchLang: (l) => { calls.lang = l; },
    });

    assert.equal(statsSaved, true);
    assert.equal(calls.stats.records.length, 1);
    assert.deepEqual(calls.loadout.loadout, { byChar: { char_003_kalts: { skill: 2 } }, ops: {} });
    assert.deepEqual(calls.loadout.ownership, { notOwnedChars: [] });
    assert.deepEqual(calls.skins, { char_003_kalts: 'skin_kalts' });
    assert.equal(calls.card, 'char_003_kalts');
    assert.equal(calls.settings.bgm, 0.25);
    assert.equal(calls.savedName, '凯尔希');
    assert.equal(calls.appName, '凯尔希');
    assert.equal(calls.lobbyVersion, 'act2autochess');
    assert.equal(calls.lang, 'ja');
  });

  test('exportSaveFilename formats local timestamp cleanly and ALL_DIY_KEYS covers default + versions', () => {
    const fn = exportSaveFilename(new Date(2026, 0, 5, 8, 7));
    assert.equal(fn, 'stronghold-save-20260105-0807.json');
    assert.ok(ALL_DIY_KEYS.includes('diy'));
    assert.ok(ALL_DIY_KEYS.length >= 2);
  });

  test('onStatsChange fires when saveStats succeeds', () => {
    const store = new Map();
    const prev = globalThis.localStorage;
    globalThis.localStorage = /** @type {any} */ ({
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    });
    let fired = 0;
    const off = onStatsChange(() => { fired++; });
    try {
      const ok = saveStats({ v: STATS_VERSION, records: [sampleRecord(401, '博士')] });
      assert.equal(ok, true);
      assert.equal(fired, 1);
    } finally {
      off();
      globalThis.localStorage = prev;
    }
  });
});
