// Official Player Avatar (头像) and Namecard Skin (名牌) store & resolvers.

import { createStore, loadPref, savePref } from '../store.js';
import { ownerSkin } from './skins.js';
import { chessAvatarUrl } from './assetUrls.js';
import { CARD_SKINS, parseCardSkins, defaultSkinForChar } from '../../../shared/cardSkins.js';
import {
  PLAYER_PROFILE,
  DEFAULT_AVATAR_ID,
  ASSISTANT_AVATAR_ID,
  DEFAULT_NAMECARD_ID,
  parsePlayerProfile,
} from '../../../shared/playerProfile.js';

export const AVATAR_PREF = 'room.avatar';
export const NAMECARD_PREF = 'room.namecard';

export const AVATAR_KEY = 'avatar';
export const NAMECARD_KEY = 'namecard';
export const PROFILE_SYNC_KEY = 'profileSync';

/** @param {unknown} v @returns {string} */
export function parseStoredAvatar(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/** @param {unknown} v @returns {string} */
export function parseStoredNamecard(v) {
  return typeof v === 'string' ? v.trim() : '';
}

export const profileStore = createStore({
  [AVATAR_KEY]: parseStoredAvatar(loadPref(AVATAR_PREF, '')),
  [NAMECARD_KEY]: parseStoredNamecard(loadPref(NAMECARD_PREF, '')),
  [PROFILE_SYNC_KEY]: 'idle',
});

/**
 * Persist and select a player avatar ('' resets to default).
 * @param {string} avatarId
 */
export function setProfileAvatar(avatarId) {
  const next = parseStoredAvatar(avatarId);
  try { savePref(AVATAR_PREF, next); } catch { /* private mode */ }
  profileStore.set({ [AVATAR_KEY]: next });
}

/**
 * Persist and select a namecard skin/variant ('' resets to default).
 * @param {string} namecardId
 */
export function setProfileNamecard(namecardId) {
  const next = parseStoredNamecard(namecardId);
  try { savePref(NAMECARD_PREF, next); } catch { /* private mode */ }
  profileStore.set({ [NAMECARD_KEY]: next });
}

/**
 * Update both avatar and namecard together (used by backup restore).
 * @param {string} avatarId
 * @param {string} namecardId
 */
export function applyProfile(avatarId = '', namecardId = '') {
  const nextAvatar = parseStoredAvatar(avatarId);
  const nextNc = parseStoredNamecard(namecardId);
  try {
    savePref(AVATAR_PREF, nextAvatar);
    savePref(NAMECARD_PREF, nextNc);
  } catch { /* private mode */ }
  profileStore.set({ [AVATAR_KEY]: nextAvatar, [NAMECARD_KEY]: nextNc });
}

/**
 * Resolve the official square avatar URL for a human player (or null for bots / missing profile catalog).
 * Supports `avatar_ass_01` ("当前名片形象" — tracks the player's current seat-card operator/skin).
 * @param {any} player
 * @param {{
 *   myId?: any,
 *   myAvatar?: string,
 *   myCard?: string,
 *   myCardSkin?: string,
 *   roomSeats?: any[] | null,
 *   profile?: unknown,
 *   cardSkins?: unknown,
 *   assets?: any,
 *   localSkins?: Record<string, string>,
 *   otherSkins?: boolean,
 * }} [opts]
 * @returns {string | null}
 */
export function resolvePlayerAvatarUrl(player, {
  myId = null,
  myAvatar = '',
  myCard = '',
  myCardSkin = '',
  roomSeats = null,
  profile = null,
  cardSkins = null,
  assets = null,
  localSkins = {},
  otherSkins = true,
} = {}) {
  if (!player || player.isBot || player.playerId == null) return null;
  const parsed = parsePlayerProfile(profile);
  const isMe = player.playerId === myId;
  const seat = Array.isArray(roomSeats) ? roomSeats.find((s) => s && s.playerId === player.playerId) : null;
  const avatarId = parseStoredAvatar(isMe ? myAvatar : (player.avatar || seat?.avatar || ''));

  if (avatarId === ASSISTANT_AVATAR_ID) {
    const pickChar = (isMe ? myCard : (player.card || seat?.card || '')) || '';
    const pickSkin = (isMe ? myCardSkin : (player.cardSkin || seat?.cardSkin || '')) || '';
    const csParsed = parseCardSkins(cardSkins);
    if (pickSkin) {
      const rec = csParsed?.bySkin.get(pickSkin) || null;
      if (rec) {
        const def = defaultSkinForChar(csParsed, rec.charId);
        const hide = !isMe && !otherSkins && !rec.isDefault;
        const shown = hide && def ? def : rec;
        if (shown?.avatar) return shown.avatar;
      }
      if (pickChar && assets?.chars?.[pickChar]?.skins?.[pickSkin]) {
        const shownSkin = !isMe && !otherSkins ? null : pickSkin;
        const url = chessAvatarUrl(assets, { charId: pickChar }, { skin: shownSkin });
        if (url) return url;
      }
    }
    if (pickChar) {
      const def = defaultSkinForChar(csParsed, pickChar);
      if (def?.avatar) return def.avatar;
      const skin = isMe
        ? ownerSkin(pickChar, { localSkins })
        : ownerSkin(pickChar, { ownerId: player.playerId, myId, players: seat ? [seat] : [player], otherSkins });
      const url = chessAvatarUrl(assets, { charId: pickChar }, { skin });
      if (url) return url;
    }
  }

  if (!parsed) return null;
  if (avatarId && avatarId !== ASSISTANT_AVATAR_ID) {
    const rec = parsed.byAvatar.get(avatarId);
    if (rec?.art) return rec.art;
  }
  return parsed.byAvatar.get(DEFAULT_AVATAR_ID)?.art || parsed.avatars.find((a) => !!a.art)?.art || null;
}

/**
 * Resolve the official namecard variant for a human player (or null for bots / missing profile catalog).
 * @param {any} player
 * @param {{
 *   myId?: any,
 *   myNamecard?: string,
 *   roomSeats?: any[] | null,
 *   profile?: unknown,
 * }} [opts]
 * @returns {import('../../../shared/playerProfile.js').NamecardVariant | null}
 */
export function resolvePlayerNamecard(player, {
  myId = null,
  myNamecard = '',
  roomSeats = null,
  profile = null,
} = {}) {
  if (!player || player.isBot || player.playerId == null) return null;
  const parsed = parsePlayerProfile(profile);
  if (!parsed) return null;
  const isMe = player.playerId === myId;
  const seat = Array.isArray(roomSeats) ? roomSeats.find((s) => s && s.playerId === player.playerId) : null;
  const ncId = parseStoredNamecard(isMe ? myNamecard : (player.namecard || seat?.namecard || ''));
  if (ncId && parsed.byNamecardVariant.has(ncId)) {
    return parsed.byNamecardVariant.get(ncId) || null;
  }
  return parsed.byNamecardVariant.get(DEFAULT_NAMECARD_ID) || parsed.namecards[0]?.variants?.[0] || null;
}

export { PLAYER_PROFILE, DEFAULT_AVATAR_ID, ASSISTANT_AVATAR_ID, DEFAULT_NAMECARD_ID, CARD_SKINS };
