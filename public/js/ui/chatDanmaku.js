// Live co-op match chat danmaku (弹幕): each incoming message glides across the upper HUD on one line as
// sender avatar + unrestricted message text, distributed across non-overlapping horizontal lanes.

import { useEffect, useRef, useState } from '../../vendor/hooks.module.js';
import { html } from './components.js';
import { PlayerAvatar } from './gameComponents.js';
import { ensureEmoteCss } from './emotes.js';
import { PingMessageText } from './boardPing.js';
import { t } from '../../../shared/i18n.js';

const cx = (...p) => p.flat().filter(Boolean).join(' ');

export const DANMAKU_LANES = 4;
export const DANMAKU_SPEED_REM = 2.6;
export const DANMAKU_GAP_REM = 0.9;
export const DANMAKU_MAX_HOLD_MS = 12000;
const DANMAKU_MIN_MS = 4500;
const DANMAKU_MAX_MS = 22000;

function measureTextPx(text, fontSizePx) {
  let textPx = 0;
  for (const ch of String(text || '')) {
    const code = ch.codePointAt(0) || 0;
    // Wide CJK, fullwidth forms, and astral symbols (emoji) take ~1em; narrow ASCII takes ~0.58em.
    const wide = code > 0xffff || (code >= 0x1100 && (
      code <= 0x11ff || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7af)
      || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe6f) || (code >= 0xff01 && code <= 0xff60)
    ));
    textPx += fontSizePx * (wide ? 1.05 : 0.6);
  }
  return textPx;
}

/**
 * Estimate the rendered pill width (px) of a single-line danmaku item (avatar + optional spectator badge + padding + text).
 * Used only to pace lanes without layout reflow; the DOM element itself has no width cap.
 * @param {string} text
 * @param {number} [remPx]
 * @param {number} [fontSizePx]
 * @param {boolean} [spectator]
 * @returns {number}
 */
export function estimateDanmakuWidthPx(text, remPx = 100, fontSizePx = Math.max(13, 0.17 * remPx), spectator = false) {
  const safeRem = Number.isFinite(remPx) && remPx > 0 ? remPx : 100;
  const safeFont = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 17;
  const textPx = measureTextPx(text, safeFont);
  const badgePx = spectator ? measureTextPx(t('观众'), Math.max(11, safeFont * 0.78)) + 0.24 * safeRem : 0;
  const chromePx = Math.max(22, 0.32 * safeRem) + 0.34 * safeRem;
  return Math.ceil(chromePx + badgePx + textPx * 1.08);
}

/**
 * Assign a lane and travel window for a live chat message so items on the same lane travel at the same speed
 * and leave a horizontal gap before the next item enters.
 * @param {number[]} lanesFreeAt mutable per-lane timestamps (ms) when the lane's tail clears the right edge + gap
 * @param {{ seq: number, playerId?: string, name?: string, text: string, spectator?: boolean, receivedAt?: number }} message
 * @param {{ now: number, stageWidth?: number, remPx?: number, fontSizePx?: number, speedRem?: number, gapRem?: number, maxHoldMs?: number }} opts
 */
export function scheduleDanmaku(lanesFreeAt, message, opts) {
  const now = Number(opts?.now) || Date.now();
  const remPx = Number.isFinite(opts?.remPx) && opts.remPx > 0 ? opts.remPx : 100;
  const stageWidth = Number.isFinite(opts?.stageWidth) && opts.stageWidth > 0 ? opts.stageWidth : 1920;
  const fontSizePx = Number.isFinite(opts?.fontSizePx) && opts.fontSizePx > 0 ? opts.fontSizePx : Math.max(13, 0.17 * remPx);
  const speedRem = Number.isFinite(opts?.speedRem) && opts.speedRem > 0 ? opts.speedRem : DANMAKU_SPEED_REM;
  const gapRem = Number.isFinite(opts?.gapRem) && opts.gapRem >= 0 ? opts.gapRem : DANMAKU_GAP_REM;
  const maxHoldMs = Number.isFinite(opts?.maxHoldMs) && opts.maxHoldMs >= 0 ? opts.maxHoldMs : DANMAKU_MAX_HOLD_MS;

  const speedPx = Math.max(80, speedRem * remPx);
  const widthPx = estimateDanmakuWidthPx(message.text, remPx, fontSizePx, !!message.spectator);
  const durationMs = Math.max(DANMAKU_MIN_MS, Math.min(DANMAKU_MAX_MS, Math.round(((stageWidth + widthPx) / speedPx) * 1000)));
  const clearMs = Math.round(((widthPx + gapRem * remPx) / speedPx) * 1000);
  const baseAt = Number.isFinite(message.receivedAt) ? message.receivedAt : now;

  // Pick the lane whose previous message cleared earliest so sequential messages (even spaced past
  // the 1 s chat cooldown) spread naturally across all lanes instead of piling onto lane 0.
  let lane = 0;
  for (let i = 1; i < lanesFreeAt.length; i++) {
    if (lanesFreeAt[i] < lanesFreeAt[lane]) lane = i;
  }
  const startAt = lanesFreeAt[lane] <= baseAt
    ? baseAt
    : Math.min(baseAt + maxHoldMs, lanesFreeAt[lane]);
  lanesFreeAt[lane] = startAt + clearMs;
  const expiresAt = startAt + durationMs;

  return {
    seq: message.seq,
    playerId: message.playerId,
    name: message.name,
    text: message.text,
    ...(message.ping ? { ping: message.ping } : {}),
    ...(message.spectator ? { spectator: true } : {}),
    lane,
    startAt,
    durationMs,
    expiresAt,
  };
}

/**
 * Filter scheduled danmaku entries that have not yet finished crossing the screen at `now`.
 * @param {Iterable<any>} scheduled
 * @param {number} now
 */
export function activeDanmakuItems(scheduled, now) {
  const out = [];
  for (const item of scheduled) {
    if (!item || item.done || now >= item.expiresAt) continue;
    out.push({ ...item, age: now - item.startAt });
  }
  return out;
}

function effectiveTextRootPx(docEl, remPx) {
  const step = docEl?.dataset?.text;
  if (step === 'md') return Math.max(remPx, 64);
  if (step === 'lg') return Math.max(remPx * 1.15, 76);
  if (step === 'xl') return Math.max(remPx * 1.3, 88);
  return remPx;
}

function readViewportMetrics(stageEl) {
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  const remPx = docEl ? parseFloat(getComputedStyle(docEl).fontSize) || 100 : 100;
  const stageWidth = stageEl?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1920) || 1920;
  const textRootPx = effectiveTextRootPx(docEl, remPx);
  const fontSizePx = Math.max(13, 0.17 * textRootPx);
  return { remPx, stageWidth, fontSizePx };
}

/**
 * Single scrolling danmaku item. `age` is frozen on mount so subsequent parent re-renders never
 * mutate `animation-delay` (changing `animation-delay` on a running CSS animation shifts its timeline).
 */
function DanmakuItem({ item, player, isSelf, onDone }) {
  const [age] = useState(() => Math.round(Date.now() - item.startAt));
  const isSpectator = !!item.spectator;
  const style = `--dm-lane:${item.lane};--dm-dur:${item.durationMs}ms;--dm-age:${age}ms`;
  return html`<div class=${cx('cdanmaku__item', isSelf && 'is-self', isSpectator && 'is-spectator', item.ping && 'is-ping')} style=${style}
    onAnimationEnd=${(e) => {
      if (e.target === e.currentTarget) onDone(item.seq);
    }}>
    <${PlayerAvatar} player=${player} self=${isSelf} size="sm" class="cdanmaku__avatar" />
    ${isSpectator ? html`<span class="cdanmaku__badge">${t('观众')}</span>` : null}
    <span class="cdanmaku__text" dir="auto">${item.ping ? html`<${PingMessageText} ping=${item.ping} fallbackText=${item.text} />` : item.text}</span>
  </div>`;
}

/**
 * Danmaku overlay for live co-op match chat messages (`avatar + single-line message`).
 * @param {{ chatId?: string|null, messages?: any[], players?: any[], myId?: string|null }} props
 */
export function ChatDanmaku({ chatId = null, messages = [], players = [], myId = null }) {
  useEffect(() => { ensureEmoteCss(); }, []);
  const stageRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const [stageWidth, setStageWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1920) || 1920);
  const [, setTick] = useState(0);
  const stateRef = useRef({
    chatId: null,
    lanesFreeAt: Array(DANMAKU_LANES).fill(0),
    bySeq: new Map(),
  });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const sync = () => {
      if (el.clientWidth > 0) setStageWidth(el.clientWidth);
    };
    sync();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const state = stateRef.current;
  if (state.chatId !== chatId) {
    state.chatId = chatId;
    state.lanesFreeAt = Array(DANMAKU_LANES).fill(0);
    state.bySeq = new Map();
  }

  const now = Date.now();
  const metrics = readViewportMetrics(stageRef.current);
  const currentSeqs = new Set();
  if (Array.isArray(messages)) {
    for (const m of messages) {
      if (!m || !Number.isSafeInteger(m.seq) || typeof m.text !== 'string' || !Number.isFinite(m.receivedAt)) continue;
      currentSeqs.add(m.seq);
      if (state.bySeq.has(m.seq)) continue;
      const entry = scheduleDanmaku(state.lanesFreeAt, m, { now, ...metrics });
      if (now >= entry.expiresAt) entry.done = true;
      state.bySeq.set(m.seq, entry);
    }
  }

  for (const [seq, entry] of state.bySeq) {
    if (now >= entry.expiresAt) entry.done = true;
    if (entry.done && !currentSeqs.has(seq)) state.bySeq.delete(seq);
  }
  const active = activeDanmakuItems(state.bySeq.values(), now);

  useEffect(() => {
    if (!active.length) return undefined;
    let earliest = Infinity;
    for (const item of active) {
      if (item.expiresAt < earliest) earliest = item.expiresAt;
    }
    const waitMs = Math.max(16, earliest - Date.now() + 20);
    const timer = setTimeout(() => setTick((n) => n + 1), waitMs);
    return () => clearTimeout(timer);
  }, [active.length, active.map((item) => item.seq).join(',')]);

  const playersById = new Map();
  if (Array.isArray(players)) {
    for (const p of players) {
      if (p && p.playerId) playersById.set(p.playerId, p);
    }
  }

  const markDone = (seq) => {
    const entry = state.bySeq.get(seq);
    if (!entry || entry.done) return;
    entry.done = true;
    setTick((n) => n + 1);
  };

  return html`<div class="cdanmaku" ref=${stageRef} style=${`--dm-w:${Math.round(stageWidth)}px`} aria-live="polite" aria-label=${t('聊天消息')}>
    ${active.map((item) => {
      const sender = item.spectator ? null : playersById.get(item.playerId);
      const isSelf = !!myId && item.playerId === myId;
      const avatarPlayer = sender
        ? { ...sender, alive: true, status: 'acting' }
        : { playerId: item.playerId, name: item.name, seat: 0 };
      return html`<${DanmakuItem} key=${`${chatId || ''}:${item.seq}`} item=${item} player=${avatarPlayer} isSelf=${isSelf} onDone=${markDone} />`;
    })}
  </div>`;
}
