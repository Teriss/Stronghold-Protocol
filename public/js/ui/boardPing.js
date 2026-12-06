// Tactical board ping overlay & pure helpers:
// Supports pinging bench operators, bench items/equipment, deployed board operators, tiles, and enemies
// for any player (including self). Renders animated radar-pulse markers over the FieldView.

import { useEffect, useState } from '../../vendor/hooks.module.js';
import { html } from './components.js';
import { t } from '../../../shared/i18n.js';

export const PING_DURATION_MS = 3600;

/**
 * Format a tile ping target label (1-based coordinates, with optional terrain/device name).
 * @param {number} row
 * @param {number} col
 * @param {string|null} [extraName]
 */
export function formatTileTargetName(row, col, extraName = null) {
  const coord = `(${row + 1},${col + 1})`;
  return extraName ? `${extraName}${coord}` : t('{coord}地块', { coord });
}

/**
 * Format a plain-text fallback for a tactical ping message.
 * @param {{ actorName: string, ownerName?: string|null, isSelfTarget?: boolean, targetName: string }} ping
 */
export function formatPingPlainText(ping) {
  const actor = ping?.actorName || t('博士');
  const owner = ping?.isSelfTarget ? t('自己') : (ping?.ownerName || t('战场'));
  const target = ping?.targetName || t('目标');
  return t('{actor}标记了{owner}的{target}', { actor, owner, target });
}

/**
 * Render the 3-color structured ping sentence: (玩家1)标记了(玩家2)的(目标).
 * When actor pings their own target, 玩家2 displays 自己.
 * Each of the 3 variables has a distinct CSS color class.
 */
export function PingMessageText({ ping, fallbackText = '' }) {
  if (!ping || typeof ping !== 'object') {
    return html`${fallbackText}`;
  }
  const actor = ping.actorName || t('博士');
  const owner = ping.isSelfTarget ? t('自己') : (ping.ownerName || t('战场'));
  const target = ping.targetName || t('目标');
  return html`<span class="ping-msg" data-ping-kind=${ping.kind || 'tile'}>
    <b class="ping-msg__actor">${actor}</b>
    <span class="ping-msg__verb">${t('标记了')}</span>
    <b class="ping-msg__owner">${owner}</b>
    <span class="ping-msg__verb">${t('的')}</span>
    <b class="ping-msg__target">${target}</b>
  </span>`;
}

/**
 * Decide whether a received `m.ping` should render on the currently viewed board/field.
 * @param {any} ping
 * @param {{ combat: boolean, viewedPlayerId?: string|null, fieldId?: string|null, fieldPlayers?: string[] }} ctx
 */
export function pingVisibleInView(ping, ctx) {
  if (!ping || !ctx) return false;
  if (ctx.combat) {
    if (ping.fieldId && ctx.fieldId) return ping.fieldId === ctx.fieldId;
    if (ping.ownerId && Array.isArray(ctx.fieldPlayers) && ctx.fieldPlayers.length) {
      return ctx.fieldPlayers.includes(ping.ownerId);
    }
    return ping.area === 'battle' || ping.area === 'board';
  }
  // Prep phase: match the viewed player's board/bench.
  if (ping.area === 'battle') return false;
  if (ping.ownerId && ctx.viewedPlayerId) return ping.ownerId === ctx.viewedPlayerId;
  return true;
}

/**
 * Project a ping target to viewport (client) coordinates using the mounted FieldView.
 * @param {any} ping
 * @param {any} view FieldView handle
 * @param {{ snapUnits?: Map<any, any>|null }} [ctx]
 * @returns {{ x: number, y: number } | null}
 */
export function pingScreenPos(ping, view, ctx = {}) {
  if (!ping || !view) return null;
  // 1. Live combat unit by unitId -> use its current position in snapshot.
  if (ping.unitId != null && ctx.snapUnits instanceof Map) {
    const u = ctx.snapUnits.get(ping.unitId);
    if (u && Number.isFinite(u.row) && Number.isFinite(u.col) && typeof view.tileScreen === 'function') {
      const pt = view.tileScreen(u.row, u.col);
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) return pt;
    }
  }
  // 2. Prep piece (bench operator / bench item / deployed piece) by uid.
  if (Number.isInteger(ping.uid) && typeof view.pieceScreenRect === 'function') {
    const rect = view.pieceScreenRect(ping.uid);
    if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.top)) {
      return {
        x: rect.left + (Number.isFinite(rect.width) ? rect.width / 2 : 0),
        y: rect.top + (Number.isFinite(rect.height) ? rect.height / 2 : 0),
      };
    }
  }
  // 3. Board/battle tile by (row, col).
  if (Number.isInteger(ping.row) && Number.isInteger(ping.col) && typeof view.tileScreen === 'function') {
    const pt = view.tileScreen(ping.row, ping.col);
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) return pt;
  }
  return null;
}

/**
 * Overlay rendering animated tactical ping markers on top of the battlefield.
 */
export function BoardPingOverlay({ pings = [], view = null, viewCtx = null }) {
  const [now, setNow] = useState(() => Date.now());
  const active = (Array.isArray(pings) ? pings : []).filter((p) => (
    p && Number.isFinite(p.receivedAt) && (now - p.receivedAt) < PING_DURATION_MS && pingVisibleInView(p, viewCtx)
  ));

  useEffect(() => {
    if (!active.length) return undefined;
    const id = setInterval(() => setNow(Date.now()), 120);
    return () => clearInterval(id);
  }, [active.length]);

  if (!active.length || !view) return null;

  return html`<div class="bping-layer" aria-hidden="true" data-testid="board-ping-layer">
    ${active.map((p) => {
      const pt = pingScreenPos(p, view, viewCtx);
      if (!pt) return null;
      const age = Math.max(0, now - p.receivedAt);
      const kindCls = p.kind === 'enemy' ? 'is-enemy' : (p.kind === 'bench_item' ? 'is-item' : 'is-ally');
      return html`<div key=${`${p.seq}:${p.receivedAt}`} class=${`bping ${kindCls}`}
          style=${`left:${Math.round(pt.x)}px;top:${Math.round(pt.y)}px;--bp-age:${age}ms`}
          data-testid="board-ping-marker">
        <span class="bping__ring bping__ring--1"></span>
        <span class="bping__ring bping__ring--2"></span>
        <span class="bping__beam"></span>
        <span class="bping__reticle"><i></i><i></i><i></i><i></i></span>
        <span class="bping__label">
          <b class="ping-msg__actor">${p.actorName}</b>
          <span class="bping__sep">›</span>
          <b class="ping-msg__target">${p.targetName}</b>
        </span>
      </div>`;
    })}
  </div>`;
}
