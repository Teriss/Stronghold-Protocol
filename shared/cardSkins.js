// shared/cardSkins.js — decoupled 名片形象 (profile/seat-card skin) catalog: every official Arknights skin
// (all named `@` outfits plus obtainable operators' default `#1`/`#2` appearances), independent of Stronghold Protocol
// gameplay data (chess.json / backups.json / card-roster.json) and independent of 干员调配 battle skins.
// Pure ESM, no Node APIs, no import from shared/protocol.js (excluded from jsconfig.json typecheck slice).

/** The data file's basename (data/card-skins.json, data.js / getData() key). */
export const CARD_SKINS = 'card-skins';
/** The catalog file format parseCardSkins reads. */
export const CARD_SKINS_FORMAT = 1;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSafeKey = (k) => typeof k === 'string' && k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
const isSafeCharId = (v) => typeof v === 'string' && v.length <= 64 && /^char_[0-9]+_[A-Za-z0-9_]+$/.test(v);
const isSafeSkinId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64 && /^[A-Za-z0-9_][A-Za-z0-9_@#+.\-]*$/.test(v) && isSafeKey(v);
const isSafeAssetUrl = (v) => typeof v === 'string' && v.startsWith('/assets/') && !/[?#\\\0]/.test(v)
  && !v.split('/').some((s) => s === '.' || s === '..');
const optStr = (v) => (typeof v === 'string' ? v : '');
const optUrl = (v) => (isSafeAssetUrl(v) ? v : null);

/**
 * Validate a Spine descriptor inside card-skins.json (matches public/js/assets.js validSpine).
 * @param {unknown} sp
 * @returns {Readonly<Record<string, any>> | null}
 */
function sanitizeSpine(sp) {
  if (!isObj(sp)) return null;
  const s = /** @type {any} */ (sp);
  if (!isSafeAssetUrl(s.skel) || !/\.(?:skel|json)$/.test(s.skel)) return null;
  if (!isSafeAssetUrl(s.atlas) || !isObj(s.anims)) return null;
  const out = { skel: s.skel, atlas: s.atlas, anims: Object.freeze({ ...s.anims }) };
  if (Array.isArray(s.textures)) {
    const tex = s.textures.filter((u) => isSafeAssetUrl(u));
    if (tex.length !== s.textures.length) return null;
    out.textures = Object.freeze(tex);
  }
  if (typeof s.pma === 'boolean') out.pma = s.pma;
  for (const k of ['animations', 'events', 'hits', 'bounds']) {
    if (isObj(s[k])) out[k] = Object.freeze({ ...s[k] });
  }
  return Object.freeze(out);
}

/**
 * Validate a dynamic illustration descriptor inside card-skins.json (`arts/dynchars/*.ab`).
 * @param {unknown} di
 * @returns {Readonly<{
 *   skel: string,
 *   atlas: string,
 *   textures: readonly string[],
 *   cameraSize: number,
 *   skelScale: number,
 *   localPos: readonly number[],
 *   localScale: readonly number[],
 *   adjust: Readonly<{ x: number, y: number, w: number, h: number }>,
 *   bg?: string,
 *   extraTracks?: readonly Readonly<{ track: number, anim: string }>[],
 * }> | null}
 */
function sanitizeDynIllust(di) {
  if (!isObj(di)) return null;
  const d = /** @type {any} */ (di);
  if (!isSafeAssetUrl(d.skel) || !/\.(?:skel|json)$/.test(d.skel)) return null;
  if (!isSafeAssetUrl(d.atlas)) return null;
  if (!Array.isArray(d.textures) || !d.textures.length) return null;
  const textures = d.textures.filter((u) => isSafeAssetUrl(u));
  if (textures.length !== d.textures.length) return null;
  const cameraSize = Number(d.cameraSize);
  const skelScale = Number(d.skelScale);
  if (!Number.isFinite(cameraSize) || cameraSize <= 0) return null;
  if (!Number.isFinite(skelScale) || skelScale <= 0) return null;
  if (!Array.isArray(d.localPos) || d.localPos.length !== 2) return null;
  const lx = Number(d.localPos[0]);
  const ly = Number(d.localPos[1]);
  if (!Number.isFinite(lx) || !Number.isFinite(ly)) return null;
  let lsx = 1;
  let lsy = 1;
  if (d.localScale !== undefined) {
    if (!Array.isArray(d.localScale) || d.localScale.length !== 2) return null;
    lsx = Number(d.localScale[0]);
    lsy = Number(d.localScale[1]);
    if (!Number.isFinite(lsx) || !Number.isFinite(lsy)) return null;
  }
  if (!isObj(d.adjust)) return null;
  const adj = /** @type {any} */ (d.adjust);
  const ax = Number(adj.x);
  const ay = Number(adj.y);
  const aw = Number(adj.w);
  const ah = Number(adj.h);
  if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(aw) || !Number.isFinite(ah) || aw <= 0 || ah <= 0) return null;
  /** @type {readonly Readonly<{ track: number, anim: string }>[] | undefined} */
  let extraTracks;
  if (Array.isArray(d.extraTracks) && d.extraTracks.length) {
    const valid = [];
    for (const item of d.extraTracks) {
      if (!isObj(item)) continue;
      const track = Number(/** @type {any} */ (item).track);
      const anim = typeof /** @type {any} */ (item).anim === 'string' ? /** @type {any} */ (item).anim.trim() : '';
      if (Number.isInteger(track) && track >= 1 && track <= 8 && anim && anim.length <= 64) {
        valid.push(Object.freeze({ track, anim }));
      }
    }
    if (valid.length) extraTracks = Object.freeze(valid);
  }
  const bg = isSafeAssetUrl(d.bg) ? d.bg : undefined;
  const out = {
    skel: d.skel,
    atlas: d.atlas,
    textures: Object.freeze(textures),
    cameraSize,
    skelScale,
    localPos: Object.freeze([lx, ly]),
    localScale: Object.freeze([lsx, lsy]),
    adjust: Object.freeze({ x: ax, y: ay, w: aw, h: ah }),
    ...(bg ? { bg } : {}),
    ...(extraTracks ? { extraTracks } : {}),
  };
  return Object.freeze(out);
}

/**
 * @typedef {Readonly<{
 *   skinId: string,
 *   charId: string,
 *   charName: string,
 *   appellation: string,
 *   rarity: number,
 *   name: string,
 *   group: string,
 *   isDefault: boolean,
 *   stage: 'E0' | 'E2' | null,
 *   avatar: string | null,
 *   portrait: string | null,
 *   roomPortrait: string | null,
 *   spine: Readonly<Record<string, any>> | null,
 *   dynIllust: Readonly<Record<string, any>> | null,
 * }>} CardSkinRow
 *
 * @typedef {{
 *   list: readonly CardSkinRow[],
 *   bySkin: Map<string, CardSkinRow>,
 *   byChar: Map<string, CardSkinRow[]>,
 *   charIds: Set<string>,
 *   skinIds: Set<string>,
 *   groups: readonly string[],
 * }} ParsedCardSkins
 */

/** @type {WeakMap<object, ParsedCardSkins | null>} */
const PARSED = new WeakMap();

/**
 * Parse and index a loaded data/card-skins.json object (cached per object reference).
 * Returns null if the object is missing, not an object, or has the wrong format.
 * @param {unknown} json
 * @returns {ParsedCardSkins | null}
 */
export function parseCardSkins(json) {
  if (!isObj(json)) return null;
  const cached = PARSED.get(json);
  if (cached !== undefined) return cached;

  let out = null;
  const j = /** @type {any} */ (json);
  if (j.format === CARD_SKINS_FORMAT && Array.isArray(j.skins)) {
    /** @type {CardSkinRow[]} */
    const list = [];
    /** @type {Map<string, CardSkinRow>} */
    const bySkin = new Map();
    /** @type {Map<string, CardSkinRow[]>} */
    const byChar = new Map();
    /** @type {Set<string>} */
    const charIds = new Set();
    /** @type {Set<string>} */
    const skinIds = new Set();
    /** @type {Set<string>} */
    const groupSet = new Set();

    for (const raw of j.skins) {
      if (!isObj(raw)) continue;
      if (!isSafeSkinId(raw.skinId) || !isSafeCharId(raw.charId)) continue;
      if (bySkin.has(raw.skinId)) continue;
      const avatar = optUrl(raw.avatar);
      const portrait = optUrl(raw.portrait);
      if (!avatar && !portrait) continue;

      const stage = raw.stage === 'E0' || raw.stage === 'E2' ? raw.stage : null;
      const isDefault = raw.isDefault === true;
      const group = optStr(raw.group);
      const rarity = Number.isInteger(raw.rarity) && raw.rarity >= 1 && raw.rarity <= 6 ? raw.rarity : 0;
      const row = Object.freeze({
        skinId: raw.skinId,
        charId: raw.charId,
        charName: optStr(raw.charName) || raw.charId,
        appellation: optStr(raw.appellation),
        rarity,
        name: optStr(raw.name) || raw.skinId,
        group,
        isDefault,
        stage,
        avatar,
        portrait,
        roomPortrait: optUrl(raw.roomPortrait),
        spine: sanitizeSpine(raw.spine),
        dynIllust: sanitizeDynIllust(raw.dynIllust),
      });

      list.push(row);
      bySkin.set(row.skinId, row);
      skinIds.add(row.skinId);
      charIds.add(row.charId);
      let charList = byChar.get(row.charId);
      if (!charList) byChar.set(row.charId, (charList = []));
      charList.push(row);
      if (!isDefault && group) groupSet.add(group);
    }

    const groups = Object.freeze([...groupSet].sort((a, b) => a.localeCompare(b, 'zh')));
    out = Object.freeze({
      list: Object.freeze(list),
      bySkin,
      byChar,
      charIds,
      skinIds,
      groups,
    });
  }
  PARSED.set(json, out);
  return out;
}

/**
 * Pick the preferred default skin row for an operator (E2 default first, else any default, else first row).
 * @param {ParsedCardSkins | null | undefined} parsed
 * @param {string} charId
 * @returns {CardSkinRow | null}
 */
export function defaultSkinForChar(parsed, charId) {
  if (!parsed || typeof charId !== 'string' || !charId) return null;
  const rows = parsed.byChar.get(charId);
  if (!rows || !rows.length) return null;
  return rows.find((r) => r.isDefault && r.stage === 'E2')
    || rows.find((r) => r.isDefault)
    || rows[0]
    || null;
}
