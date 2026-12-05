// 规程's 「准备就绪！」 between the waiting room and 1/3 确认本局信息, as the official recording BV1hmWL6fEmQ shows it
// (0:06.5): the doctors' tall seat cards (their 名片干员 portraits, name and avatar on a bar at the bottom) side by side in
// the middle, 准备就绪！ under them in mint and STRONGHOLD PROTOCOL. It covers the first READY_MS of the briefing, once per
// match start: a page opened later in INFO_CHECK (a reconnect, a reroll of the setup) does not show it again.
// [ASSUMED] the length (the recording holds it about 1.5 s before the briefing). Styles: css/screens/protocol-boot.css.
import { html } from './components.js';
import { PlayerAvatar } from './gameComponents.js';
import { RoomDynIllust } from './roomDynIllust.js';
import { cardOperators, cardContext, seatCardSelection, cardStore, CARD_KEY, CARD_SKIN_KEY } from './seatArt.js';
import { CARD_SKINS } from '../../../shared/cardSkins.js';
import { skinsStore, SKINS_KEY } from './skins.js';
import { settingsStore } from './settingsStore.js';
import { useEffect, useState } from '../../vendor/hooks.module.js';
import { data } from '../data.js';
import { t } from '../../../shared/i18n.js';

/** How long the cards stay over the briefing. */
export const READY_MS = 1600;

const shown = new Set();

/**
 * Whether the cards belong on this briefing: a match start not shown on this page yet, and — when the briefing runs on a
 * clock — its first seconds (`elapsedMs` since INFO_CHECK began: a reconnect late in the phase skips them). A co-op
 * briefing waits for every doctor (no deadline: `elapsedMs` NaN), so there only the once-per-page rule holds [ASSUMED: a
 * reload during that briefing shows the cards once more].
 * @param {string} key the match's key @param {number} elapsedMs
 */
export function readyCardsDue(key, elapsedMs) {
  if (!key || shown.has(key)) return false;
  return !Number.isFinite(elapsedMs) || (elapsedMs >= -500 && elapsedMs < 2500);
}

/**
 * The cards: each doctor's seat card operator (the room's pick, else the room screen's default; a bot from the same pool),
 * its portrait.
 * @param {{ players: any[], seats?: any[] | null, myId?: any, matchKey: string, elapsedMs: number }} props
 */
export function ReadyCards({ players, seats = null, myId = null, matchKey, elapsedMs }) {
  const [on, setOn] = useState(() => readyCardsDue(matchKey, elapsedMs));
  useEffect(() => {
    if (!on) return undefined;
    shown.add(matchKey);
    const id = setTimeout(() => setOn(false), READY_MS);
    return () => clearTimeout(id);
  }, [on]);
  if (!on) return null;
  const m = data.get('assets');
  const cardSkins = data.getRaw ? data.getRaw(CARD_SKINS) : null;
  const ctx = cardContext(cardOperators(data.list ? data.list('chess') : [], data.get('backups')));
  const { [CARD_KEY]: myCard = '', [CARD_SKIN_KEY]: myCardSkin = '' } = cardStore.get();
  const localSkins = skinsStore.get()[SKINS_KEY] || {};
  const otherSkins = settingsStore.get().otherSkins !== false;
  const list = Array.isArray(players) ? players : [];
  return html`<div class=${list.length > 4 ? 'rcards is-large' : 'rcards'} style=${`--n:${Math.max(1, list.length)}`} role="status" aria-label=${t('准备就绪！')} data-testid="ready-cards">
    <div class="rcards__row">
      ${list.map((p, i) => {
        const seat = (Array.isArray(seats) ? seats.find((s) => s && s.playerId === p.playerId) : null) || { playerId: p.playerId };
        const sel = seatCardSelection({ ...seat, isBot: false }, ctx, {
          myId, myCard, myCardSkin, cardSkins, assets: m, localSkins, players: list, otherSkins,
          lang: data.locale?.() || 'zh', localeName: (s) => data.localeName?.(s) || s,
        });
        const src = sel?.portraits?.[0] || null;
        const isFramed = typeof src === 'string' && src.includes('/card-skins/room/');
        const dynIllust = sel?.dynIllust || null;
        return html`<div key=${p.playerId} class="rcards__card" style=${`--i:${i}`}>
          ${src ? html`<img class=${`rcards__art${isFramed ? ' is-framed' : ''}`} src=${src} alt="" draggable="false" />` : html`<i class="rcards__art is-empty"></i>`}
          ${src && dynIllust ? html`<${RoomDynIllust} key=${dynIllust.skel} dynIllust=${dynIllust} />` : null}
          <span class="rcards__bar"><span class="rcards__face"><${PlayerAvatar} player=${p} self=${p.playerId === myId} /></span><b>${p.name || ''}</b></span>
        </div>`;
      })}
    </div>
    <h2 class="rcards__title">${t('准备就绪！')}</h2>
    <span class="rcards__sub">STRONGHOLD PROTOCOL</span>
  </div>`;
}
