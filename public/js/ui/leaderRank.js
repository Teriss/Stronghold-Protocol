// The leader-fight ranking (the right-edge list under 隐藏), every version (§37.149; 规程 only from §37.124). A pure
// function of m.public: spectators and a replay that restores public frames see the same rows. The percentage is this
// operator's damage over the pool's max HP: the official rows only grow within a fight (solo recording BV12ZWP6pE7m)
// and sum well under 100, a share of the damage dealt so far could shrink.
// The viewer’s 隐藏 choice is local (this browser), not part of the match.

import { useEffect, useState } from '../../vendor/hooks.module.js';
import { html, Icon } from './components.js';
import { UnitThumb } from './gameComponents.js';
import { diyRecordFor } from './gameLogic/diy.js';
import { cardStandIn, standInForText } from './gameLogic/standIn.js';
import { data } from '../data.js';
import { t } from '../../../shared/i18n.js';
import { loadPref, savePref } from '../store.js';

const PREF = 'leaderRankHidden';
const POS_PREF = 'leaderRankPos';

/**
 * Integer percent of the pool. 0 when the pool or the damage is not a positive finite number.
 * A positive hit that would round to 0% is shown as 1%. [ASSUMED] display rounding.
 * @param {number} dmg
 * @param {number} maxHp
 */
export function leaderSharePct(dmg, maxHp) {
  const max = Number(maxHp);
  const n = Number(dmg);
  if (!(max > 0) || !Number.isFinite(max) || !Number.isFinite(n) || !(n > 0)) return 0;
  const pct = Math.round((n / max) * 100);
  return pct > 0 ? pct : 1;
}

/** @returns {boolean} true when this viewer last hid the list. A missing or throwing store reads as shown. */
export function loadLeaderRankHidden() {
  return loadPref(PREF, false) === true;
}

/** @param {boolean} hidden */
export function saveLeaderRankHidden(hidden) {
  savePref(PREF, hidden === true);
}

/** @returns {{ left: number, top: number }|null} */
export function loadLeaderRankPos() {
  const v = loadPref(POS_PREF, null);
  return v && typeof v === 'object' && Number.isFinite(v.left) && Number.isFinite(v.top)
    ? { left: Math.round(v.left), top: Math.round(v.top) }
    : null;
}

/** @param {{ left: number, top: number }|null} pos */
export function saveLeaderRankPos(pos) {
  savePref(POS_PREF, pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)
    ? { left: Math.round(pos.left), top: Math.round(pos.top) }
    : null);
}

/** Clamp a dragged `{ left, top }` position (in px relative to `.gm__hud`) within the HUD box. */
export function clampLeaderRankPos(pos, panelSize, hudSize) {
  if (!pos || !Number.isFinite(pos.left) || !Number.isFinite(pos.top)) return null;
  const maxL = hudSize && panelSize ? Math.max(0, hudSize.width - panelSize.width) : Infinity;
  const maxT = hudSize && panelSize ? Math.max(0, hudSize.height - panelSize.height) : Infinity;
  return {
    left: Math.round(Math.min(maxL, Math.max(0, pos.left))),
    top: Math.round(Math.min(maxT, Math.max(0, pos.top))),
  };
}

/**
 * Manage dragged position of `.ldmg` (persisted locally; null = default automatic spot).
 * @param {boolean} active
 */
export function useLeaderRankPos(active) {
  const [pos, setPos] = useState(() => loadLeaderRankPos());
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!active || !pos) return undefined;
    const onResize = () => {
      const panel = document.querySelector('.ldmg');
      const hud = document.querySelector('.gm__hud');
      if (!panel || !hud) return;
      const pb = panel.getBoundingClientRect();
      const hb = hud.getBoundingClientRect();
      setPos((cur) => {
        if (!cur) return cur;
        const clamped = clampLeaderRankPos(cur, pb, hb);
        if (clamped && (clamped.left !== cur.left || clamped.top !== cur.top)) {
          saveLeaderRankPos(clamped);
          return clamped;
        }
        return cur;
      });
    };
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  }, [active, !!pos]);

  const onDragStart = (e) => {
    if (!e || e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('.ldmg__toggle')) return;
    const panel = e.currentTarget instanceof Element ? e.currentTarget : document.querySelector('.ldmg');
    const hud = document.querySelector('.gm__hud');
    if (!panel || !hud) return;
    const pb = panel.getBoundingClientRect();
    const hb = hud.getBoundingClientRect();
    const baseLeft = pb.left - hb.left;
    const baseTop = pb.top - hb.top;
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    let latest = null;
    e.preventDefault();
    setDragging(true);

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && dx * dx + dy * dy < 9) return;
      moved = true;
      latest = clampLeaderRankPos({ left: baseLeft + dx, top: baseTop + dy }, pb, hb);
      if (latest) setPos(latest);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      setDragging(false);
      if (moved && latest) saveLeaderRankPos(latest);
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  };

  return { pos, dragging, onDragStart };
}

/** @typedef {{ left: number, top: number, right: number, bottom: number }} Box */

/**
 * Where the list goes when its home (under the top bar's right end) would cover the right column — the countdown and,
 * once the level time runs out, the red 「生命值 −1/秒」 warning under it (ui/hud.js OvertimeWarning). Only a tall
 * countdown reaches that far: 可露希尔's TV put the list over the TV and over the warning (the owner, 2026-11-14
 * 「boss关扣生命值的提示会被伤害排行窗口遮挡」, §37.201). Then the list stays at the right edge, under the column, its right
 * edge clear of the DP box beside it. Moved left of the column (§37.201) it sat in the middle of the field under the
 * 规程 themes' wide top-bar column (the owner, 2026-11-14 「伤害排行窗口太靠中间了，有点遮挡场上」, §37.207); left of the
 * column, under the bond strip, stays the fallback when there is no room under it above `floor`.
 * Pure; boxes in viewport px, the result in px from the HUD's top / right edge, null = stay home.
 * @param {{ panel: Box|null, column: Box|null, hud: Box|null, bonds?: Box|null, dp?: Box|null, floor?: number|null, gap?: number }} o
 * @returns {{ top: number, right: number }|null}
 */
export function leaderRankSpot({ panel, column, hud, bonds = null, dp = null, floor = null, gap = 6 }) {
  if (!panel || !column || !hud) return null;
  const crosses = panel.left < column.right && panel.right > column.left && panel.top < column.bottom && panel.bottom > column.top;
  if (!crosses) return null;
  const height = panel.bottom - panel.top;
  const below = column.bottom + gap;
  if (below + height <= (floor ?? hud.bottom)) {
    let right = hud.right - panel.right;
    if (dp && dp.left < panel.right && dp.right > panel.left && dp.top < below + height && dp.bottom > below) right = Math.max(right, hud.right - dp.left + gap);
    return { top: Math.round(below - hud.top), right: Math.round(right) };
  }
  const top = Math.max(panel.top, bonds && bonds.bottom > 0 ? bonds.bottom + gap : panel.top) - hud.top;
  return { top: Math.round(top), right: Math.round(hud.right - column.left + gap) };
}

/**
 * The list's spot, measured while it shows and again whenever the right column changes size (the warning comes, a theme
 * swaps the countdown) or the window resizes. null = home (the CSS spot).
 * @param {boolean} active
 * @returns {{ top: number, right: number }|null}
 */
export function useLeaderRankSpot(active) {
  const [spot, setSpot] = useState(/** @type {{ top: number, right: number }|null} */ (null));
  useEffect(() => {
    if (!active) { setSpot(null); return undefined; }
    /** @param {Element|null} el @returns {Box|null} */
    const box = (el) => { const b = el?.getBoundingClientRect(); return b && b.width > 0 ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; };
    let frame = null;
    const measure = () => {
      frame = null;
      const panel = /** @type {HTMLElement|null} */ (document.querySelector('.ldmg'));
      // read the home spot: drop the override for the reading, then put it back
      const keep = panel ? [panel.style.top, panel.style.right] : null;
      if (panel) { panel.style.top = ''; panel.style.right = ''; }
      // the column with what sticks out of it (the warning may be wider than a narrow column)
      const col = document.querySelector('.gtop__right');
      const parts = col ? [col, ...col.children].map(box).filter(Boolean) : [];
      const column = parts.length ? parts.reduce((u, b) => ({ left: Math.min(u.left, b.left), top: Math.min(u.top, b.top),
        right: Math.max(u.right, b.right), bottom: Math.max(u.bottom, b.bottom) })) : null;
      const hud = box(document.querySelector('.gm__hud'));
      // room under the column down to the bottom bar's band (1.4rem: the camera switch and the corner buttons)
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const next = leaderRankSpot({ panel: box(panel), column, hud, bonds: box(document.querySelector('.gm__bonds')),
        dp: box(document.querySelector('.dpbox')), floor: hud ? hud.bottom - 1.4 * rem : null });
      if (panel && keep) { panel.style.top = keep[0]; panel.style.right = keep[1]; }
      setSpot((old) => (old?.top === next?.top && old?.right === next?.right ? old : next));
    };
    const later = () => { if (frame == null) frame = requestAnimationFrame(measure); };
    const column = document.querySelector('.gtop__right');
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(later) : null;
    if (column && ro) ro.observe(column);
    addEventListener('resize', later);
    later();
    return () => { ro?.disconnect(); removeEventListener('resize', later); if (frame != null) cancelAnimationFrame(frame); };
  }, [active]);
  return spot;
}

/**
 * Resolve the thumbnail record for a leader-ranking row: a 自选 slot draws its picked operator (from row.diy, or the
 * player's lineup entry when omitted) instead of the empty 「甄选干员」 slot, and a 补位 row draws its stand-in.
 */
function leaderRowThumb(row, players) {
  const chess = data.lookup('chess', row.chess);
  const player = Array.isArray(players) ? players.find((p) => p && p.playerId === row.pid) : null;
  const lineupEntry = !row.diy && !row.standInFor && Array.isArray(player?.lineup)
    ? player.lineup.find((u) => u && u.id === row.chess && (u.diy || u.standInFor))
    : null;
  const diy = row.diy || lineupEntry?.diy || null;
  const backups = data.get('backups');
  let rec = diy && chess ? diyRecordFor(chess, diy, { chess: data.get('chess'), backups }) : null;
  if (!rec && diy?.charId) {
    rec = {
      charId: diy.charId,
      isGolden: !!(chess?.isGolden || (typeof row.chess === 'string' && /_b$/.test(row.chess))),
      tier: row.tier ?? chess?.tier,
      assets: { avatar: diy.charId },
    };
  }
  const unitMeta = row.standInFor ? row : lineupEntry;
  const si = !rec && chess && unitMeta?.standInFor ? cardStandIn(chess, { unit: unitMeta, backups }) : null;
  const title = si ? t('{name}（{note}）', { name: si.name, note: standInForText(chess.name) }) : undefined;
  return { rec: rec || si, title };
}

/**
 * Sort raw `battle.leaderHits()` entries into Top-N `LeaderRank` rows and enrich `standInFor` / `diy`
 * from `specPlayers` (if provided) so stand-in and DIY avatars resolve properly in replay and test scenes.
 * @param {any[]|null|undefined} hits
 * @param {any[]|null|undefined} [specPlayers]
 * @param {number} [limit]
 */
export function rankLeaderHits(hits, specPlayers = null, limit = 3) {
  if (!Array.isArray(hits) || !hits.length) return [];
  const metaByKey = new Map();
  if (Array.isArray(specPlayers)) {
    for (const p of specPlayers) {
      if (!p || !p.playerId) continue;
      for (const list of [p.units, p.board, p.hand]) {
        if (!Array.isArray(list)) continue;
        for (const u of list) {
          if (u && u.uid != null) metaByKey.set(`${p.playerId}\0${u.uid}`, u);
        }
      }
    }
  }
  return hits
    .filter((r) => r && Number(r.dmg) > 0)
    .map((r) => {
      const m = metaByKey.get(`${r.pid}\0${r.uid}`);
      const skin = r.skin || m?.skin || null;
      return {
        pid: r.pid,
        uid: r.uid,
        chess: r.chess,
        tier: r.tier,
        dmg: Number(r.dmg) || 0,
        ...(r.standInFor || m?.standInFor ? { standInFor: r.standInFor || m.standInFor } : {}),
        ...(r.diy || m?.diy ? { diy: r.diy || m.diy } : {}),
        ...(typeof skin === 'string' && skin ? { skin } : {}),
      };
    })
    .sort((a, b) => (b.dmg - a.dmg) || (Number(a.uid) - Number(b.uid)))
    .slice(0, limit);
}

/**
 * Hook-free. `rows` is m.public.leaderTop, `players` is m.public.players, `maxHp` is bossHp.max; `spot` (useLeaderRankSpot)
 * moves the list off a tall right column. Hidden: only the show button remains.
 * @param {{ rows: any[]|null|undefined, players: any[]|null|undefined, maxHp: number, hidden: boolean, onToggle: () => void, spot?: { top: number, right: number }|null }} props
 */
export function LeaderRank({ rows, players, maxHp, hidden, onToggle, spot = null, pos = null, onDragStart = null, dragging = false }) {
  const list = Array.isArray(rows) ? rows.slice(0, 3) : [];
  const names = new Map();
  if (Array.isArray(players)) {
    for (const p of players) if (p && p.playerId) names.set(p.playerId, typeof p.name === 'string' && p.name ? p.name : p.playerId);
  }
  const cls = [
    'ldmg',
    !pos && spot ? 'is-moved' : '',
    dragging ? 'is-dragging' : '',
  ].filter(Boolean).join(' ');
  const style = pos
    ? `left:${pos.left}px;top:${pos.top}px;right:auto`
    : spot
      ? `top:${spot.top}px;right:${spot.right}px`
      : null;
  return html`<aside class=${cls} aria-label=${t('领袖伤害排行')}
      style=${style} onPointerDown=${onDragStart}>
    <button type="button" class="ldmg__toggle" onClick=${onToggle}>${hidden ? t('显示') : t('隐藏')}</button>
    ${hidden ? null : html`<ol class="ldmg__list">
      ${list.map((row) => {
        const { rec, title } = leaderRowThumb(row, players);
        return html`<li key=${`${row.pid}:${row.uid}`} class="ldmg__row">
          <${UnitThumb} kind="chess" id=${row.chess} tier=${row.tier} size="xs" ownerId=${row.pid} rec=${rec} skin=${row.skin || null} title=${title} />
          <span class="ldmg__name">${names.get(row.pid) || row.pid}</span>
          <span class="ldmg__share" title=${t('对领袖伤害占比')}><${Icon} name="sword" />${`${leaderSharePct(row.dmg, maxHp)}%`}</span>
        </li>`;
      })}
    </ol>`}
  </aside>`;
}
