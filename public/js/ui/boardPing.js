// Tactical board ping overlay & pure helpers:
// Supports pinging bench operators, bench items/equipment, deployed board operators, tiles, and enemies
// for any player (including self) in both single-screen and split-screen modes.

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
 * Enemy pings omit the owner ("玩家标记了敌人名"); other pings use "玩家1标记了玩家2的(目标)".
 * @param {{ actorName: string, ownerName?: string|null, isSelfTarget?: boolean, targetName: string, kind?: string }} ping
 */
export function formatPingPlainText(ping) {
  const actor = ping?.actorName || t('博士');
  const target = ping?.targetName || t('目标');
  if (ping?.kind === 'enemy') {
    return t('{actor}标记了{target}', { actor, target });
  }
  const owner = ping?.isSelfTarget ? t('自己') : (ping?.ownerName || t('战场'));
  return t('{actor}标记了{owner}的{target}', { actor, owner, target });
}

/**
 * Render the 3-color structured ping sentence:
 * - For enemies: (玩家1)标记了(敌人名)
 * - For others:  (玩家1)标记了(玩家2/自己)的(目标)
 */
export function PingMessageText({ ping, fallbackText = '' }) {
  if (!ping || typeof ping !== 'object') {
    return html`${fallbackText}`;
  }
  const actor = ping.actorName || t('博士');
  const target = ping.targetName || t('目标');
  if (ping.kind === 'enemy') {
    return html`<span class="ping-msg" data-ping-kind="enemy">
      <b class="ping-msg__actor">${actor}</b>
      <span class="ping-msg__verb">${t('标记了')}</span>
      <b class="ping-msg__target">${target}</b>
    </span>`;
  }
  const owner = ping.isSelfTarget ? t('自己') : (ping.ownerName || t('战场'));
  return html`<span class="ping-msg" data-ping-kind=${ping.kind || 'tile'}>
    <b class="ping-msg__actor">${actor}</b>
    <span class="ping-msg__verb">${t('标记了')}</span>
    <b class="ping-msg__owner">${owner}</b>
    <span class="ping-msg__verb">${t('的')}</span>
    <b class="ping-msg__target">${target}</b>
  </span>`;
}

/**
 * Resolve the true owner playerId of a clicked unit or tile, especially on shared fields (联防 / 最终攻势 / 隐秘核心).
 * Never blindly defaults to self on a multi-player shared field when the target belongs to a teammate or neutral space.
 * @param {{ field?: any, unit?: any, unitId?: number|null, col?: number|null, fallbackOwnerId?: string|null }} opts
 * @returns {string}
 */
export function resolvePingOwner({ field = null, unit = null, unitId = null, col = null, fallbackOwnerId = null } = {}) {
  // 1. Direct ownerId on unit.
  if (typeof unit?.ownerId === 'string' && unit.ownerId) return unit.ownerId;
  // 2. Look up unitId inside field.units (which always carries ownerId even when b.snap omits it).
  if (unitId != null && Array.isArray(field?.units)) {
    const found = field.units.find((u) => u && (u.id === unitId || u.unitId === unitId));
    if (typeof found?.ownerId === 'string' && found.ownerId) return found.ownerId;
  }
  // 3. Shared battlefield (unite / boss / hidden): determine owner by half-side (L: col < 8, R: col >= 8).
  const isShared = field && (field.kind === 'unite' || field.kind === 'boss' || field.kind === 'hidden' || (Array.isArray(field.players) && field.players.length > 1));
  if (isShared) {
    if (field.sides && typeof field.sides === 'object' && Number.isFinite(col)) {
      const wantSide = col >= 8 ? 'R' : 'L';
      const entries = Object.entries(field.sides).filter(([, s]) => s === wantSide);
      if (entries.length === 1) return entries[0][0];
    }
    // In a multi-player shared field without a unique owner for this tile/unit, attribute to the field (''), not self.
    if (Array.isArray(field.players) && field.players.length > 1) return '';
    if (Array.isArray(field.players) && field.players.length === 1) return field.players[0] || '';
    return '';
  }
  return fallbackOwnerId || '';
}

/**
 * Decide whether a received `m.ping` should render on the currently viewed board/field (single or split pane).
 * @param {any} ping
 * @param {{ combat: boolean, viewedPlayerId?: string|null, fieldId?: string|null, fieldPlayers?: string[] }} ctx
 */
export function pingVisibleInView(ping, ctx) {
  if (!ping || !ctx) return false;
  if (ping.fieldId && ctx.fieldId) {
    return ping.fieldId === ctx.fieldId;
  }
  if (ping.fieldId && !ctx.fieldId) {
    // Explicit fieldId (e.g. scouted prep `n:p_A` or combat field) vs a view without fieldId (e.g. own prep).
    if (!ctx.combat && ctx.viewedPlayerId) {
      if (ping.fieldId === `n:${ctx.viewedPlayerId}`) return true;
      if (ping.ownerId) return ping.ownerId === ctx.viewedPlayerId;
    }
    return false;
  }
  if (ctx.combat) {
    if (ping.ownerId && Array.isArray(ctx.fieldPlayers) && ctx.fieldPlayers.length) {
      return ctx.fieldPlayers.includes(ping.ownerId);
    }
    if (ctx.fieldId) return false;
    return ping.area === 'battle' || ping.area === 'board';
  }
  // Prep phase without ping.fieldId: match the viewed player's board/bench.
  if (ping.area === 'battle') return false;
  if (ping.ownerId && ctx.viewedPlayerId) return ping.ownerId === ctx.viewedPlayerId;
  if (ctx.viewedPlayerId && ping.actorId) return ping.actorId === ctx.viewedPlayerId;
  return !ctx.viewedPlayerId;
}

function unitTileCoord(u) {
  if (!u) return null;
  // b.snap compact tuple: [id, x, y, hp, maxHp, ...] where x = col + 0.5, y = row + 0.5
  if (Array.isArray(u) && Number.isFinite(u[1]) && Number.isFinite(u[2])) {
    return { row: u[2] - 0.5, col: u[1] - 0.5 };
  }
  if (Number.isFinite(u.row) && Number.isFinite(u.col)) return { row: u.row, col: u.col };
  if (Number.isFinite(u.x) && Number.isFinite(u.y)) return { row: u.y - 0.5, col: u.x - 0.5 };
  return null;
}

/**
 * Project a ping target to viewport (or pane-local when `containerRect` is provided) coordinates using the FieldView.
 * @param {any} ping
 * @param {any} view FieldView handle
 * @param {{ snapUnits?: Map<any, any>|null, fieldUnits?: any[]|null, containerRect?: { left: number, top: number }|null }} [ctx]
 * @returns {{ x: number, y: number } | null}
 */
export function pingScreenPos(ping, view, ctx = {}) {
  if (!ping || !view) return null;
  let pt = null;
  // 1. Live combat unit by unitId -> use its live position in snapshot (tracks moving enemies too).
  if (ping.unitId != null && ctx.snapUnits instanceof Map && typeof view.tileScreen === 'function') {
    const coord = unitTileCoord(ctx.snapUnits.get(ping.unitId));
    if (coord) {
      const p = view.tileScreen(coord.row, coord.col);
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) pt = p;
    }
  }
  // 2. Prep piece (bench operator / bench item / deployed piece) by uid.
  if (!pt && Number.isInteger(ping.uid) && typeof view.pieceScreenRect === 'function') {
    const rect = view.pieceScreenRect(ping.uid);
    if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.top)) {
      pt = {
        x: rect.left + (Number.isFinite(rect.width) ? rect.width / 2 : 0),
        y: rect.top + (Number.isFinite(rect.height) ? rect.height / 2 : 0),
      };
    }
  }
  // 3. Scouted / split-pane field unit fallback by uid or unitId in fieldUnits.
  if (!pt && Array.isArray(ctx.fieldUnits) && typeof view.tileScreen === 'function') {
    const fu = ctx.fieldUnits.find((u) => u && (
      (ping.unitId != null && (u.id === ping.unitId || u.unitId === ping.unitId))
      || (Number.isInteger(ping.uid) && u.uid === ping.uid)
    ));
    const coord = unitTileCoord(fu);
    if (coord) {
      const p = view.tileScreen(coord.row, coord.col);
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) pt = p;
    }
  }
  // 4. Board/battle tile by (row, col).
  if (!pt && Number.isInteger(ping.row) && Number.isInteger(ping.col) && typeof view.tileScreen === 'function') {
    const p = view.tileScreen(ping.row, ping.col);
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) pt = p;
  }
  if (!pt) return null;
  if (ctx.containerRect) {
    return { x: pt.x - ctx.containerRect.left, y: pt.y - ctx.containerRect.top };
  }
  return pt;
}

/**
 * Overlay rendering animated tactical ping markers on top of a single or split-screen battlefield.
 */
export function BoardPingOverlay({ pings = [], view = null, viewCtx = null, scoped = false, containerRef = null }) {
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
  const containerRect = scoped && containerRef?.current ? containerRef.current.getBoundingClientRect() : null;

  return html`<div class=${scoped ? 'bping-layer bping-layer--scoped' : 'bping-layer'} aria-hidden="true" data-testid="board-ping-layer">
    ${active.map((p) => {
      const pt = pingScreenPos(p, view, { ...viewCtx, containerRect });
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
