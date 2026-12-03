// Unified local save backup & restore (一键导出 / 导入存档).
//
// Stronghold Protocol has no server accounts or database: all cross-match player data lives in this browser's
// localStorage (isolated by browser and origin). This module bundles those stores into one versioned JSON file
// (`kind: 'stronghold.save'`, `v: 1`) for moving between browsers, devices or host URLs:
//   * callsign (`sp.name`)
//   * local match statistics (`sp.pref.stats`, merged by record id on import so existing matches are never lost)
//   * operator loadout + 潜能 / 练度 (`sp.pref.loadout`), ownership (`sp.pref.ownership`), all official versions'
//     自选编队 (`sp.pref.diy` / `sp.pref.diy.<slug>`), skins (`sp.pref.skins`), and 名片干员 (`sp.pref.room.card`)
//   * settings (`sp.pref.settings`), UI language (`sp.pref.lang`), and lightweight lobby / UI preferences
// Large binary caches (imported asset packs, UI theme packs, custom lobby media) and ephemeral reconnect tokens are
// intentionally excluded.

import { APP_VERSION } from '../../../shared/constants.js';
import { normalizeLang } from '../../../shared/i18n.js';
import { canonicalLang } from '../../../shared/i18nPacks.js';
import { VERSIONS } from '../../../shared/versions.js';
import { loadPref, savePref, store } from '../store.js';
import { identity, net } from '../net.js';
import { loadStats, saveStats, exportStats, importStats, emptyStats } from './stats.js';
import { LOADOUT_PREF, parseStored, parseStoredByChar, parseStoredOps } from './loadoutModel.js';
import { OWNERSHIP_PREF, cleanIds, parseStoredOwnership, parseStoredOwnershipChars } from './ownershipModel.js';
import { diyPrefKey, parseStoredDiy, cleanPicks } from './diyModel.js';
import { SKINS_PREF, SKINS_KEY, skinsStore, parseStoredSkins, setSkins } from './skins.js';
import { CARD_PREF, CARD_KEY, CARD_SKIN_PREF, CARD_SKIN_KEY, cardStore, parseStoredCard, parseStoredCardSkin, setCard } from './seatArt.js';
import { AVATAR_PREF, AVATAR_KEY, NAMECARD_PREF, NAMECARD_KEY, profileStore, parseStoredAvatar, parseStoredNamecard, applyProfile } from './playerProfile.js';
import { loadoutStore, applySavedLoadoutBundle } from './loadoutSync.js';
import { settingsStore } from './settingsStore.js';
import { sanitizeSettings } from './gameLogic.js';
import { sanitizeName } from './playerName.js';
import { switchLang } from './lang.js';

/** `kind` of a unified save backup envelope. */
export const SAVE_BACKUP_KIND = 'stronghold.save';
/** Current save backup format version. */
export const SAVE_BACKUP_VERSION = 1;
/** Maximum accepted backup file size in bytes (comfortably holds up to 8 MB of stats + all preferences). */
export const SAVE_BACKUP_MAX_BYTES = 10 * 1024 * 1024;

/** Every official version's `sp.pref.` key for 自选编队. */
export const ALL_DIY_KEYS = Object.freeze([...new Set(VERSIONS.map((v) => diyPrefKey(v.id)))]);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isShortStr = (max) => (v) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isOptShortStr = (max) => (v) => v === null || isShortStr(max)(v);
const isBool = (v) => typeof v === 'boolean';
const cleanLang = (v) => (typeof v === 'string' ? (normalizeLang(v) || canonicalLang(v) || null) : null);

/** Whitelisted lightweight `sp.pref.<key>` preferences included in a save backup. */
const PREF_VALIDATORS = Object.freeze({
  'lobby.version': isOptShortStr(40),
  'lobby.difficulty': isShortStr(32),
  'lobby.simKind': (v) => v === 'solo' || v === 'coop',
  'lobby.soloUnlimited': isBool,
  'lobby.ladderMode': isOptShortStr(64),
  'loadout.view': (v) => v === null || v === 'card' || v === 'list',
  'loadout.group': (v) => v === 'tier' || v === 'bond',
  'loadout.indexFolded': isBool,
  'protocolDb.view': (v) => v === 'wiki' || v === 'log',
  'protocolDb.tab': isShortStr(32),
  'room.aiLast': isBool,
});

const PREF_KEYS = Object.freeze(Object.keys(PREF_VALIDATORS));

/**
 * Validate and extract whitelisted preferences from a raw map.
 * @param {any} raw
 * @returns {Record<string, any>}
 */
function sanitizePrefsMap(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const key of PREF_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const val = raw[key];
    if (PREF_VALIDATORS[key](val)) out[key] = val;
  }
  return out;
}

/**
 * Default filename for a downloaded save backup (`stronghold-save-YYYYMMDD-HHMM.json`).
 * @param {Date} [now]
 */
export function exportSaveFilename(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `stronghold-save-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
}

/**
 * Build the portable JSON payload of this browser's save data. Pure when injected with readers (Node-testable).
 * @param {{
 *   now?: number,
 *   loadPref?: (key: string, fallback: any) => any,
 *   loadName?: () => string,
 *   loadStats?: () => { v: number, records: any[], newer?: boolean },
 *   loadoutState?: { byChar?: Record<string, any> | null, entries?: Record<string, any>, ops?: Record<string, any>, notOwnedChars?: string[] | null, notOwned?: string[] } | null,
 *   skins?: Record<string, string> | null,
 *   card?: string | null,
 *   settings?: any,
 * }} [deps]
 */
export function buildSaveBackup(deps = {}) {
  const now = Number.isFinite(deps.now) ? deps.now : Date.now();
  const readPref = deps.loadPref || loadPref;
  const readName = deps.loadName || (() => store.get().me.name || identity.loadName() || '');
  const readStats = deps.loadStats || loadStats;

  const name = sanitizeName(readName()) || '';
  const stats = exportStats(readStats());

  const loState = deps.loadoutState !== undefined ? deps.loadoutState : loadoutStore.get();
  const rawLoadout = readPref(LOADOUT_PREF, null);
  const byChar = loState?.byChar
    ? parseStored({ entries: loState.byChar })
    : rawLoadout?.v === 2 ? parseStoredByChar(rawLoadout) : null;
  const v1Entries = byChar ? null : parseStored(loState?.entries ? { entries: loState.entries } : rawLoadout);
  const ops = parseStoredOps({ ops: loState?.ops || rawLoadout?.ops });
  const loadout = byChar
    ? { byChar, ops }
    : { entries: v1Entries || {}, ops };

  const rawOwn = readPref(OWNERSHIP_PREF, null);
  const notOwnedChars = Array.isArray(loState?.notOwnedChars)
    ? cleanIds(loState.notOwnedChars)
    : rawOwn?.v === 2 ? parseStoredOwnershipChars(rawOwn) : null;
  const v1NotOwned = notOwnedChars ? null : cleanIds(Array.isArray(loState?.notOwned) ? loState.notOwned : parseStoredOwnership(rawOwn));
  const ownership = notOwnedChars
    ? { notOwnedChars }
    : { notOwned: v1NotOwned || [] };

  const diy = {};
  for (const key of ALL_DIY_KEYS) {
    const picks = parseStoredDiy(readPref(key, null));
    if (Object.keys(picks).length) diy[key] = picks;
  }

  const rawSkins = deps.skins !== undefined ? deps.skins : (skinsStore.get()[SKINS_KEY] ?? readPref(SKINS_PREF, null));
  const skins = parseStoredSkins(rawSkins);

  const rawCard = deps.card !== undefined ? deps.card : (cardStore.get()[CARD_KEY] ?? readPref(CARD_PREF, ''));
  const card = parseStoredCard(rawCard);

  const rawCardSkin = deps.cardSkin !== undefined ? deps.cardSkin : (cardStore.get()[CARD_SKIN_KEY] ?? readPref(CARD_SKIN_PREF, ''));
  const cardSkin = parseStoredCardSkin(rawCardSkin);

  const rawAvatarId = deps.avatarId !== undefined ? deps.avatarId : (profileStore.get()[AVATAR_KEY] ?? readPref(AVATAR_PREF, ''));
  const avatarId = parseStoredAvatar(rawAvatarId);

  const rawNamecardId = deps.namecardId !== undefined ? deps.namecardId : (profileStore.get()[NAMECARD_KEY] ?? readPref(NAMECARD_PREF, ''));
  const namecardId = parseStoredNamecard(rawNamecardId);

  const rawSettings = deps.settings !== undefined ? deps.settings : settingsStore.get();
  const settings = sanitizeSettings(rawSettings);

  const rawLang = readPref('lang', null);
  const lang = cleanLang(rawLang);

  const prefs = {};
  for (const key of PREF_KEYS) {
    const val = readPref(key, undefined);
    if (val !== undefined && PREF_VALIDATORS[key](val)) prefs[key] = val;
  }

  return {
    app: 'stronghold-protocol',
    appVersion: APP_VERSION,
    kind: SAVE_BACKUP_KIND,
    v: SAVE_BACKUP_VERSION,
    exportedAt: new Date(now).toISOString(),
    data: {
      name,
      stats,
      loadout,
      ownership,
      diy,
      skins,
      card,
      ...(cardSkin ? { cardSkin } : {}),
      ...(avatarId ? { avatarId } : {}),
      ...(namecardId ? { namecardId } : {}),
      settings,
      lang,
      prefs,
    },
  };
}

/**
 * Validate and prepare an imported save backup WITHOUT mutating any local store.
 * @param {any} raw parsed JSON object
 * @param {{ v: number, records: any[], newer?: boolean }} [currentStats]
 * @returns {{ ok: true, parsed: any, summary: {
 *   name: string, statsTotal: number, statsAdded: number, statsSkipped: number, statsDropped: number,
 *   loadoutCount: number, opsCount: number, notOwnedCount: number, diyCount: number, skinsCount: number,
 *   hasCard: boolean, hasSettings: boolean, lang: string | null,
 * } } | { ok: false, code: 'save-bad-file' | 'save-newer-version' }}
 */
export function parseSaveBackup(raw, currentStats = emptyStats()) {
  if (!isObj(raw) || raw.kind !== SAVE_BACKUP_KIND) return { ok: false, code: 'save-bad-file' };
  if (!Number.isInteger(raw.v) || raw.v < 1) return { ok: false, code: 'save-bad-file' };
  if (raw.v > SAVE_BACKUP_VERSION) return { ok: false, code: 'save-newer-version' };
  if (!isObj(raw.data)) return { ok: false, code: 'save-bad-file' };

  const d = raw.data;

  // Stats: merge by record id so importing never wipes existing records on this browser.
  let statsResult = null;
  if (d.stats != null) {
    try {
      const imported = importStats(d.stats, currentStats);
      statsResult = {
        merged: imported.stats,
        added: imported.added,
        skipped: imported.skipped,
        dropped: imported.dropped,
        total: imported.added + imported.skipped,
        name: imported.name || '',
      };
    } catch (err) {
      if (err && err.code === 'stats-newer-version') return { ok: false, code: 'save-newer-version' };
      return { ok: false, code: 'save-bad-file' };
    }
  }

  // Name: explicit callsign wins, falling back to the newest stats record's callsign.
  const name = sanitizeName(d.name) || (statsResult ? statsResult.name : '') || '';

  // Loadout (v2 byChar + ops, or v1 entries + ops).
  let loadout = null;
  if (isObj(d.loadout)) {
    const ops = parseStoredOps({ ops: d.loadout.ops });
    if (isObj(d.loadout.byChar)) {
      loadout = { byChar: parseStored({ entries: d.loadout.byChar }), ops };
    } else if (isObj(d.loadout.entries)) {
      loadout = { entries: parseStored({ entries: d.loadout.entries }), ops };
    } else if (isObj(d.loadout.ops)) {
      loadout = { byChar: {}, ops };
    }
  }

  // Ownership (v2 notOwnedChars, or v1 notOwned).
  let ownership = null;
  if (isObj(d.ownership)) {
    if (Array.isArray(d.ownership.notOwnedChars)) {
      ownership = { notOwnedChars: cleanIds(d.ownership.notOwnedChars) };
    } else if (Array.isArray(d.ownership.notOwned)) {
      ownership = { notOwned: cleanIds(d.ownership.notOwned) };
    }
  }

  // Multi-version 自选编队: keep only official version keys.
  let diy = null;
  let diyCount = 0;
  if (isObj(d.diy)) {
    diy = {};
    for (const key of ALL_DIY_KEYS) {
      const picks = cleanPicks(d.diy[key]);
      if (Object.keys(picks).length) {
        diy[key] = picks;
        diyCount += Object.keys(picks).length;
      }
    }
  }

  const skins = isObj(d.skins) ? parseStoredSkins(d.skins) : null;
  const card = typeof d.card === 'string' ? parseStoredCard(d.card) : null;
  const cardSkin = typeof d.cardSkin === 'string' ? parseStoredCardSkin(d.cardSkin) : '';
  const avatarId = typeof d.avatarId === 'string' ? parseStoredAvatar(d.avatarId) : '';
  const namecardId = typeof d.namecardId === 'string' ? parseStoredNamecard(d.namecardId) : '';
  const settings = isObj(d.settings) ? sanitizeSettings(d.settings) : null;
  const lang = cleanLang(d.lang);
  const prefs = isObj(d.prefs) ? sanitizePrefsMap(d.prefs) : null;

  const hasAnySection = !!(name || statsResult || loadout || ownership || diy || skins || card !== null || cardSkin !== '' || avatarId !== '' || namecardId !== '' || settings || lang || (prefs && Object.keys(prefs).length));
  if (!hasAnySection) return { ok: false, code: 'save-bad-file' };

  const loadoutCount = loadout ? Object.keys(loadout.byChar || loadout.entries || {}).length : 0;
  const opsCount = loadout ? Object.keys(loadout.ops || {}).length : 0;
  const notOwnedCount = ownership ? (ownership.notOwnedChars || ownership.notOwned || []).length : 0;
  const skinsCount = skins ? Object.keys(skins).length : 0;

  return {
    ok: true,
    parsed: { name, stats: statsResult, loadout, ownership, diy, skins, card, cardSkin, avatarId, namecardId, settings, lang, prefs },
    summary: {
      name,
      statsTotal: statsResult ? statsResult.total : 0,
      statsAdded: statsResult ? statsResult.added : 0,
      statsSkipped: statsResult ? statsResult.skipped : 0,
      statsDropped: statsResult ? statsResult.dropped : 0,
      loadoutCount,
      opsCount,
      notOwnedCount,
      diyCount,
      skinsCount,
      hasCard: !!(card || cardSkin || avatarId || namecardId),
      hasSettings: !!settings,
      lang,
    },
  };
}

/**
 * Apply a validated save backup produced by `parseSaveBackup`. Updates localStorage and live stores immediately,
 * triggering server syncs for loadout / ownership / diy / skins / card when connected.
 * @param {any} parsed `parseSaveBackup(...).parsed`
 * @param {{
 *   saveStats?: typeof saveStats,
 *   applyLoadout?: typeof applySavedLoadoutBundle,
 *   setSkins?: typeof setSkins,
 *   setCard?: typeof setCard,
 *   setSettings?: (s: any) => void,
 *   savePref?: typeof savePref,
 *   saveName?: (name: string) => void,
 *   applyAppName?: (name: string) => void,
 *   applyLobbyVersion?: (v: string | null) => void,
 *   switchLang?: (lang: string) => any,
 * }} [deps]
 * @returns {{ statsSaved: boolean }}
 */
export function applySaveBackup(parsed, deps = {}) {
  const writeStats = deps.saveStats || saveStats;
  const applyLoadout = deps.applyLoadout || applySavedLoadoutBundle;
  const applySkins = deps.setSkins || setSkins;
  const applyCard = deps.setCard || setCard;
  const applyProf = deps.setProfile || applyProfile;
  const applySettings = deps.setSettings || ((s) => settingsStore.set(sanitizeSettings(s)));
  const writePref = deps.savePref || savePref;
  const writeName = deps.saveName || ((n) => identity.saveName(n));
  const applyAppName = deps.applyAppName || ((n) => {
    store.patch('me', { name: n });
    if (store.get().session?.entered) net.setName(n);
  });
  const applyLobbyVersion = deps.applyLobbyVersion || ((v) => { store.set({ lobbyVersion: v }); });
  const applyLang = deps.switchLang || switchLang;

  let statsSaved = true;
  if (parsed.stats && parsed.stats.added > 0) {
    statsSaved = writeStats(parsed.stats.merged);
  }

  if (parsed.loadout || parsed.ownership || parsed.diy) {
    applyLoadout({
      loadout: parsed.loadout,
      ownership: parsed.ownership,
      diy: parsed.diy,
    });
  }

  if (parsed.skins) applySkins(parsed.skins);
  if (parsed.card !== null || parsed.cardSkin) applyCard(parsed.card ?? '', parsed.cardSkin || '');
  if (parsed.avatarId || parsed.namecardId) applyProf(parsed.avatarId || '', parsed.namecardId || '');
  if (parsed.settings) applySettings(parsed.settings);

  if (parsed.prefs) {
    for (const [key, val] of Object.entries(parsed.prefs)) {
      writePref(key, val);
    }
    if (Object.hasOwn(parsed.prefs, 'lobby.version')) {
      applyLobbyVersion(parsed.prefs['lobby.version']);
    }
  }

  if (parsed.name) {
    writeName(parsed.name);
    applyAppName(parsed.name);
  }

  if (parsed.lang) void applyLang(parsed.lang);

  return { statsSaved };
}

/** Trigger a browser file download of UTF-8 JSON text. */
export function downloadSaveFile(filename, text) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Read a picked File as UTF-8 text. @param {File} file @returns {Promise<string>} */
export function readSaveFile(file) {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(fr.error || new Error('read failed'));
    fr.readAsText(file, 'utf-8');
  });
}
