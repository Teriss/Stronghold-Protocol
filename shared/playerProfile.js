// shared/playerProfile.js — decoupled Player Avatar (头像) and Namecard Skin (名牌) catalog.
// Pure ESM, no Node APIs, no import from shared/protocol.js.

/** The data file's basename (data/player-profile.json, data.js / getData() key). */
export const PLAYER_PROFILE = 'player-profile';
export const PLAYER_PROFILE_VERSION = 1;

export const DEFAULT_AVATAR_ID = 'avatar_def_01';
export const ASSISTANT_AVATAR_ID = 'avatar_ass_01';
export const DEFAULT_NAMECARD_ID = 'nc_rhodes_default';

const SAFE_AVATAR_RE = /^[A-Za-z0-9_][A-Za-z0-9_.\-]{0,63}$/;
const SAFE_NAMECARD_RE = /^[A-Za-z0-9_][A-Za-z0-9_#.\-]{0,63}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSafeKey = (k) => typeof k === 'string' && k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
const isSafeAssetUrl = (v) => typeof v === 'string' && v.startsWith('/assets/') && !/[?#\\\0]/.test(v)
  && !v.split('/').some((s) => s === '.' || s === '..');
const optStr = (v) => (typeof v === 'string' ? v : '');
const optUrl = (v) => (isSafeAssetUrl(v) ? v : null);
const optHex = (v, fb) => (typeof v === 'string' && HEX_COLOR_RE.test(v) ? v : fb);

/** Validate a player avatar id. @param {unknown} v @returns {v is string} */
export const isProfileAvatarId = (v) => typeof v === 'string' && isSafeKey(v) && SAFE_AVATAR_RE.test(v);

/** Validate a namecard skin or variant id (e.g. `nc_avemujica_1` or `nc_avemujica_1#2`). @param {unknown} v @returns {v is string} */
export const isNamecardId = (v) => typeof v === 'string' && isSafeKey(v) && SAFE_NAMECARD_RE.test(v);

/**
 * @typedef {Readonly<{
 *   id: string,
 *   name: string,
 *   sortId: number,
 * }>} ProfileCategory
 *
 * @typedef {Readonly<{
 *   id: string,
 *   type: string,
 *   name: string,
 *   desc: string,
 *   sortId: number,
 *   dynamic: boolean,
 *   assistant: boolean,
 *   art: string | null,
 * }>} ProfileAvatar
 *
 * @typedef {Readonly<{
 *   id: string,
 *   skinId: string,
 *   tmpl: number,
 *   name: string,
 *   groupType: string,
 *   themeName: string,
 *   desc: string,
 *   themeColor: string,
 *   textColor: string,
 *   short: string | null,
 *   long: string | null,
 * }>} NamecardVariant
 *
 * @typedef {Readonly<{
 *   id: string,
 *   name: string,
 *   groupType: string,
 *   themeName: string,
 *   desc: string,
 *   sortId: number,
 *   dynamic: boolean,
 *   themeColor: string,
 *   textColor: string,
 *   variants: readonly NamecardVariant[],
 * }>} NamecardSkin
 *
 * @typedef {{
 *   version: number,
 *   avatarTypes: readonly ProfileCategory[],
 *   avatars: readonly ProfileAvatar[],
 *   byAvatar: Map<string, ProfileAvatar>,
 *   namecardGroups: readonly ProfileCategory[],
 *   namecards: readonly NamecardSkin[],
 *   byNamecard: Map<string, NamecardSkin>,
 *   byNamecardVariant: Map<string, NamecardVariant>,
 * }} ParsedPlayerProfile
 */

/** @type {WeakMap<object, ParsedPlayerProfile | null>} */
const PARSED = new WeakMap();

/**
 * Parse and index a loaded data/player-profile.json object (cached per object reference).
 * Returns null if missing, not an object, or has neither avatars nor namecards.
 * @param {unknown} json
 * @returns {ParsedPlayerProfile | null}
 */
export function parsePlayerProfile(json) {
  if (!isObj(json)) return null;
  const cached = PARSED.get(json);
  if (cached !== undefined) return cached;

  let out = null;
  const j = /** @type {any} */ (json);
  if (j.version === PLAYER_PROFILE_VERSION && (Array.isArray(j.avatars) || Array.isArray(j.namecards))) {
    /** @type {ProfileCategory[]} */
    const avatarTypes = [];
    for (const raw of Array.isArray(j.avatarTypes) ? j.avatarTypes : []) {
      if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id) continue;
      avatarTypes.push(Object.freeze({
        id: raw.id,
        name: optStr(raw.name) || raw.id,
        sortId: Number.isFinite(raw.sortId) ? Number(raw.sortId) : 99,
      }));
    }

    /** @type {ProfileAvatar[]} */
    const avatars = [];
    /** @type {Map<string, ProfileAvatar>} */
    const byAvatar = new Map();
    for (const raw of Array.isArray(j.avatars) ? j.avatars : []) {
      if (!isObj(raw) || !isProfileAvatarId(raw.id) || byAvatar.has(raw.id)) continue;
      const art = optUrl(raw.art);
      const assistant = raw.assistant === true || raw.id === ASSISTANT_AVATAR_ID;
      if (!art && !assistant) continue;
      const row = Object.freeze({
        id: raw.id,
        type: optStr(raw.type) || (assistant ? 'ASSISTANT' : 'SPECIAL'),
        name: optStr(raw.name) || raw.id,
        desc: optStr(raw.desc),
        sortId: Number.isFinite(raw.sortId) ? Number(raw.sortId) : 9999,
        dynamic: raw.dynamic === true,
        assistant,
        art,
      });
      avatars.push(row);
      byAvatar.set(row.id, row);
    }

    /** @type {ProfileCategory[]} */
    const namecardGroups = [];
    for (const raw of Array.isArray(j.namecardGroups) ? j.namecardGroups : []) {
      if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id) continue;
      namecardGroups.push(Object.freeze({
        id: raw.id,
        name: optStr(raw.name) || raw.id,
        sortId: Number.isFinite(raw.sortId) ? Number(raw.sortId) : 99,
      }));
    }

    /** @type {NamecardSkin[]} */
    const namecards = [];
    /** @type {Map<string, NamecardSkin>} */
    const byNamecard = new Map();
    /** @type {Map<string, NamecardVariant>} */
    const byNamecardVariant = new Map();
    for (const raw of Array.isArray(j.namecards) ? j.namecards : []) {
      if (!isObj(raw) || !isNamecardId(raw.id) || byNamecard.has(raw.id)) continue;
      const themeColor = optHex(raw.themeColor, '#0098dc');
      const textColor = optHex(raw.textColor, '#ffffff');
      const groupType = optStr(raw.groupType) || 'BASE';
      const name = optStr(raw.name) || raw.id;
      const themeName = optStr(raw.themeName);
      const desc = optStr(raw.desc);
      /** @type {NamecardVariant[]} */
      const variants = [];
      for (const rv of Array.isArray(raw.variants) ? raw.variants : []) {
        if (!isObj(rv) || !isNamecardId(rv.id) || byNamecardVariant.has(rv.id)) continue;
        const short = optUrl(rv.short);
        const long = optUrl(rv.long);
        if (!short && !long) continue;
        const v = Object.freeze({
          id: rv.id,
          skinId: raw.id,
          tmpl: Number.isInteger(rv.tmpl) && rv.tmpl >= 0 ? rv.tmpl : variants.length,
          name,
          groupType,
          themeName,
          desc,
          themeColor,
          textColor,
          short,
          long,
        });
        variants.push(v);
        byNamecardVariant.set(v.id, v);
      }
      if (!variants.length) continue;
      const nc = Object.freeze({
        id: raw.id,
        name,
        groupType,
        themeName,
        desc,
        sortId: Number.isFinite(raw.sortId) ? Number(raw.sortId) : 999,
        dynamic: raw.dynamic === true || groupType === 'DYNAMIC',
        themeColor,
        textColor,
        variants: Object.freeze(variants),
      });
      namecards.push(nc);
      byNamecard.set(nc.id, nc);
    }

    if (avatars.length || namecards.length) {
      out = {
        version: PLAYER_PROFILE_VERSION,
        avatarTypes: Object.freeze(avatarTypes),
        avatars: Object.freeze(avatars),
        byAvatar,
        namecardGroups: Object.freeze(namecardGroups),
        namecards: Object.freeze(namecards),
        byNamecard,
        byNamecardVariant,
      };
    }
  }

  PARSED.set(json, out);
  return out;
}
