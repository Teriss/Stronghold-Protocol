// ui/splitField.js — split-screen battlefield panes, top-center owner header, target switcher (with swap on conflict),
// and per-pane field feed synchronization (prep scouting + local/server combat).

import { useEffect, useMemo, useRef, useState } from '../../vendor/hooks.module.js';
import { html, Icon, Spinner } from './components.js';
import { GIcon, PlayerAvatar } from './gameComponents.js';
import { DpCounter } from './hud.js';
import { BondStrip } from './bondStrip.js';
import { EffectsList } from './effectsList.js';
import { playerBonds } from './watchBonds.js';
import { useFieldView } from './fieldHost.js';
import { cameraLayers, layerCamera, loneHalf, sidesOf } from '../battle/observe.js';
import {
  sortedPlayers, resolvePaneTarget, isCombatPhase, isBossMergeActive, phaseMode, snapHud, noteDeviceUnits, deviceUnitsForEntry,
  resizeSplitTrack,
} from './gameLogic.js';
import { keepEarly } from '../screens/game/early.js';
import { PHASE } from '../../../shared/constants.js';
import { t } from '../../../shared/i18n.js';
import { useStore } from '../store.js';
import { BoardPingOverlay } from './boardPing.js';

const cx = (...p) => p.flat().filter(Boolean).join(' ');

function sameDps(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => a[k] === b[k]);
}

function samePaneHud(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.killed === b.killed
    && a.resolved === b.resolved
    && a.total === b.total
    && (a.dp ?? null) === (b.dp ?? null)
    && sameDps(a.dps, b.dps)
    && (a.boss?.hp ?? null) === (b.boss?.hp ?? null)
    && (a.boss?.max ?? null) === (b.boss?.max ?? null);
}

/** Per-pane DP (COST) display rendered inside the split pane's own HUD during combat / settle. */
export function SplitDpCounters({ pane, pub, myId, hud }) {
  const phase = pub?.phase;
  if (!hud || !(isCombatPhase(phase) || phaseMode(phase) === 'settle')) return null;
  const partners = Array.isArray(pane?.partnerIds) && pane.partnerIds.length
    ? pane.partnerIds
    : (pane?.targetId ? [pane.targetId] : []);
  const players = sortedPlayers(pub);
  const dps = hud.dps && typeof hud.dps === 'object' ? hud.dps : null;
  if (partners.length > 1 && dps) {
    const entries = partners
      .map((pid) => ({ pid, player: players.find((p) => p.playerId === pid) || null, dp: dps[pid] }))
      .filter((e) => Number.isFinite(e.dp));
    if (entries.length) {
      return html`<div class="split-pane__dp is-pair">
        ${entries.map((e) => html`<div key=${e.pid} class="split-pane__dp-slot">
          <span class=${cx('split-pane__dp-seat', 'num', e.pid === myId && 'is-self')}>P${e.player ? (e.player.seat ?? 0) + 1 : '-'}</span>
          <${DpCounter} dp=${e.dp} />
        </div>`)}
      </div>`;
    }
  }
  const singleDp = dps && pane?.targetId && Number.isFinite(dps[pane.targetId]) ? dps[pane.targetId] : hud.dp;
  if (!Number.isFinite(singleDp)) return null;
  return html`<div class="split-pane__dp">
    <${DpCounter} dp=${singleDp} />
  </div>`;
}

/**
 * Measure the host element against visible pane top bars so a split-screen pane clears its own owner bar + bond strip
 * without reserving global gutters or zooming the camera when the shop expands.
 * @param {HTMLElement|null} host
 */
export function splitPanePadding(host, kind, size) {
  const w = size?.width || host?.clientWidth || 640;
  const h = size?.height || host?.clientHeight || 360;
  let rem = 100;
  try { rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 100; } catch { /* ignore */ }
  let headH = Math.min(Math.max(40, rem * 0.6), h * 0.2);
  const bottom = Math.min(12, h * 0.04);
  if (host) {
    try {
      const hr = host.getBoundingClientRect();
      const pane = host.closest('.split-pane') || host.parentElement;
      const chrome = pane?.querySelector?.('.split-pane__chrome');
      const cr = chrome?.getBoundingClientRect?.();
      if (cr && cr.height > 0 && cr.bottom > hr.top) {
        headH = Math.min(h * 0.34, Math.max(headH, cr.bottom - hr.top + 6));
      }
    } catch { /* ignore */ }
  }
  const side = Math.min(14, w * 0.03);
  return { top: headH, bottom, left: side, right: side };
}

export function splitPaneHud(host, kind, size, opts, { interactivePrep = false } = {}) {
  if (kind !== 'prep' && kind !== 'bossPrep') return null;
  if (!interactivePrep) return null;
  const pad = splitPanePadding(host, kind, size);
  if (opts?.shop === false) return { top: pad.top, bottom: pad.bottom };
  return { top: pad.top, bottom: pad.bottom };
}

/**
 * Interactive divider handles rendered over `.gm__split-grid` to drag-resize columns/rows
 * and double-click to reset an axis back to the preset default weights.
 */
export function SplitGridResizers({ layout, gridRef, onResize, onResetAxis, onResizingChange = null }) {
  const [draggingId, setDraggingId] = useState(null);
  const handles = layout?.handles;
  if (!Array.isArray(handles) || !handles.length) return null;

  const onHandleDown = (h, e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const gridEl = gridRef?.current;
    if (!gridEl) return;
    const rect = gridEl.getBoundingClientRect();
    const span = h.axis === 'col' ? rect.width : rect.height;
    if (!(span > 0)) return;
    e.preventDefault();
    e.stopPropagation();

    const startPos = h.axis === 'col' ? e.clientX : e.clientY;
    const baseWeights = h.axis === 'col' ? [...layout.colWeights] : [...layout.rowWeights];
    let latestWeights = baseWeights;
    let moved = false;

    setDraggingId(h.id);
    onResizingChange?.(h.axis);
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }

    const onMove = (ev) => {
      const curPos = h.axis === 'col' ? ev.clientX : ev.clientY;
      const deltaFrac = (curPos - startPos) / span;
      if (Math.abs(curPos - startPos) >= 1) moved = true;
      latestWeights = resizeSplitTrack(baseWeights, h.index, deltaFrac);
      onResize?.(h.axis, latestWeights, { commit: false });
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      setDraggingId(null);
      onResizingChange?.(null);
      if (moved) onResize?.(h.axis, latestWeights, { commit: true });
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
  };

  return html`<div class="split-resizers" aria-hidden="true">
    ${handles.map((h) => {
      const style = h.axis === 'col'
        ? `left:${(h.pos * 100).toFixed(4)}%;top:${(h.start * 100).toFixed(4)}%;height:${((h.end - h.start) * 100).toFixed(4)}%`
        : `top:${(h.pos * 100).toFixed(4)}%;left:${(h.start * 100).toFixed(4)}%;width:${((h.end - h.start) * 100).toFixed(4)}%`;
      return html`<div key=${h.id}
        class=${cx('split-resizer', h.axis === 'col' ? 'is-col' : 'is-row', draggingId === h.id && 'is-dragging')}
        style=${style}
        title=${t('拖动调整窗口比例（双击恢复默认）')}
        data-testid=${`split-resizer-${h.axis}-${h.index}`}
        onPointerDown=${(e) => onHandleDown(h, e)}
        onDblClick=${(e) => { e.preventDefault(); e.stopPropagation(); onResetAxis?.(h.axis); }}>
        <span class="split-resizer__line"></span>
      </div>`;
    })}
  </div>`;
}

/**
 * Compact per-pane header: owner switcher (with direct swap on conflict), close button,
 * drag-to-swap pane position, and this pane owner's active bond strip.
 */
export function SplitWindowHeader({
  pane, paneIndex, panes, pub, priv = null, myId,
  liveLayers = null, tempLayers = null, layersDisabled = false, openBondId = null,
  onOpenBond = null, onBondsToggle = null, onSwitchTarget, onClose,
  onDragStateChange = null, onSwapPanes = null,
}) {
  const [open, setOpen] = useState(false);
  const [bondsCollapsed, setBondsCollapsed] = useState(false);
  const [bondOwnerId, setBondOwnerId] = useState(pane.targetId || null);
  const wrapRef = useRef(null);
  const suppressClickRef = useRef(false);
  const players = sortedPlayers(pub);
  const partnerIds = Array.isArray(pane.partnerIds) && pane.partnerIds.length
    ? pane.partnerIds
    : (pane.targetId ? [pane.targetId] : []);
  const partners = partnerIds.map((id) => players.find((p) => p.playerId === id)).filter(Boolean);
  const isPair = partners.length > 1;
  const owner = partners.find((p) => p.playerId === pane.targetId) || partners[0] || null;
  const activeBondOwner = (bondOwnerId && partners.find((p) => p.playerId === bondOwnerId)) || owner;
  const isSelf = partners.some((p) => p.playerId === myId);
  const dead = partners.length > 0 && partners.every((p) => p.alive === false || p.status === 'left');

  const onHeadPointerDown = (e) => {
    if (!onSwapPanes || open) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('.split-pane__close, .split-pane__menu, .split-pane__pair-chip, .split-pane__switchbtn')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    let hoverPaneId = null;

    const findPaneAt = (x, y) => {
      try {
        const els = document.elementsFromPoint(x, y);
        for (const el of els) {
          const p = el instanceof Element ? el.closest('.split-pane[data-pane-id]') : null;
          if (p) return p.getAttribute('data-pane-id') || null;
        }
      } catch { /* ignore */ }
      return null;
    };

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging) {
        if (Math.hypot(dx, dy) < 6) return;
        dragging = true;
        suppressClickRef.current = true;
        setOpen(false);
      }
      const hit = findPaneAt(ev.clientX, ev.clientY);
      const nextTarget = hit && hit !== pane.id ? hit : null;
      if (nextTarget !== hoverPaneId || dragging) {
        hoverPaneId = nextTarget;
        onDragStateChange?.({ sourceId: pane.id, targetId: hoverPaneId });
      }
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      if (dragging) {
        onDragStateChange?.(null);
        if (hoverPaneId && hoverPaneId !== pane.id) {
          onSwapPanes(pane.id, hoverPaneId);
        }
        setTimeout(() => { suppressClickRef.current = false; }, 0);
      }
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
  };

  useEffect(() => {
    if (!partners.length) return;
    if (!bondOwnerId || !partners.some((p) => p.playerId === bondOwnerId)) {
      setBondOwnerId(owner?.playerId || partners[0].playerId);
    }
  }, [pane.id, pane.targetId, partnerIds.join('|')]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (wrapRef.current && e.target instanceof Node && wrapRef.current.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const ownerIndexMap = useMemo(() => {
    const mp = new Map();
    panes.forEach((p, i) => {
      const ids = Array.isArray(p?.partnerIds) && p.partnerIds.length ? p.partnerIds : (p?.targetId ? [p.targetId] : []);
      for (const id of ids) if (id) mp.set(id, i);
    });
    return mp;
  }, [panes]);

  const statusTag = owner && !isPair
    ? (owner.playerId === myId ? t('你') : owner.isBot ? 'AI' : null)
    : null;
  const phase = pub?.phase;
  const hiddenRound = phase === PHASE.HIDDEN_CORE || (Number.isFinite(pub?.lastRound) && pub.round > pub.lastRound);
  const roundText = hiddenRound ? '??' : pub?.round > 0 ? String(pub.round) : '--';
  const paneBonds = activeBondOwner
    ? playerBonds({ pub, priv, myId, ownerId: activeBondOwner.playerId, live: liveLayers, temporary: tempLayers })
    : [];

  return html`<div class=${cx('split-pane__chrome', open && 'has-menu')} ref=${wrapRef}>
    <div class="split-pane__head-row">
      <div class=${cx('split-pane__head', isPair && 'is-pair', isSelf && 'is-self', dead && 'is-dead', onSwapPanes && 'is-draggable')}
          data-testid=${`split-head-${paneIndex}`}
          onPointerDown=${onHeadPointerDown}>
      ${isPair ? html`
        <div class="split-pane__pair">
          ${partners.map((p, idx) => {
            const pSelf = p.playerId === myId;
            const pDead = p.alive === false || p.status === 'left';
            const focused = activeBondOwner?.playerId === p.playerId;
            const pTag = pSelf ? t('你') : p.isBot ? 'AI' : null;
            return html`${idx > 0 ? html`<span class="split-pane__pair-sep" aria-hidden="true">/</span>` : null}<button type="button"
              class=${cx('split-pane__pair-chip', focused && 'is-bond-focus', pDead && 'is-dead')}
              title=${t('查看 {name} 的盟约', { name: p.name || t('博士') })}
              onClick=${() => setBondOwnerId(p.playerId)}>
              <span class="split-pane__avatar"><${PlayerAvatar} player=${p} self=${pSelf} /></span>
              <span class="split-pane__seat num">P${(p.seat ?? 0) + 1}</span>
              <span class="split-pane__name">${p.name || t('未选择目标')}</span>
              ${pTag ? html`<span class=${cx('split-pane__tag', pSelf ? 'is-self' : 'is-ai')}>${pTag}</span>` : null}
            </button>`;
          })}
        </div>
        <button type="button" class="split-pane__switchbtn" aria-expanded=${open ? 'true' : 'false'} aria-haspopup="listbox"
          title=${t('点击切换窗口目标')} onClick=${() => setOpen((v) => !v)} data-testid=${`split-switch-${paneIndex}`}>
          <${Icon} name="chevronRight" class=${cx('split-pane__chev', open && 'is-open')} />
        </button>
      ` : html`
        <button type="button" class="split-pane__owner" aria-expanded=${open ? 'true' : 'false'} aria-haspopup="listbox"
          title=${onSwapPanes ? t('点击切换目标 · 拖动互换位置') : t('点击切换窗口目标')}
          onClick=${() => { if (suppressClickRef.current) { suppressClickRef.current = false; return; } setOpen((v) => !v); }}
          data-testid=${`split-switch-${paneIndex}`}>
          ${owner ? html`<span class="split-pane__avatar"><${PlayerAvatar} player=${owner} self=${isSelf} /></span>` : null}
          <span class="split-pane__seat num">P${owner ? (owner.seat ?? 0) + 1 : '-'}</span>
          <span class="split-pane__name">${owner?.name || t('未选择目标')}</span>
          ${statusTag ? html`<span class=${cx('split-pane__tag', isSelf ? 'is-self' : 'is-ai')}>${statusTag}</span>` : null}
          <${Icon} name="chevronRight" class=${cx('split-pane__chev', open && 'is-open')} />
        </button>
      `}
      <button type="button" class="split-pane__close" aria-label=${t('关闭该分屏窗口')} title=${t('关闭该分屏窗口')}
        data-testid=${`split-close-${paneIndex}`} onClick=${() => { setOpen(false); onClose(pane.id); }}>
        <${Icon} name="close" />
      </button>
      ${open ? html`<div class="split-pane__menu" role="listbox" aria-label=${t('选择窗口目标')} data-testid=${`split-menu-${paneIndex}`}>
        ${players.map((p) => {
          const cur = partnerIds.includes(p.playerId);
          const otherIdx = ownerIndexMap.get(p.playerId);
          const swapWith = !cur && otherIdx != null ? otherIdx : -1;
          const pDead = p.alive === false || p.status === 'left';
          const pSelf = p.playerId === myId;
          return html`<button key=${p.playerId} type="button" role="option" aria-selected=${cur ? 'true' : 'false'}
            class=${cx('split-pane__opt', cur && 'is-current', swapWith >= 0 && 'is-swap', pDead && 'is-dead')}
            data-testid=${`split-opt-${paneIndex}-${p.playerId}`}
            onClick=${() => { setOpen(false); onSwitchTarget(pane.id, p.playerId); }}>
            <span class="split-pane__opt-seat num">P${(p.seat ?? 0) + 1}</span>
            <span class="split-pane__opt-name">${p.name || t('博士')}</span>
            ${pSelf ? html`<span class="split-pane__tag is-self">${t('你')}</span>` : null}
            ${p.isBot ? html`<span class="split-pane__tag is-ai">AI</span>` : null}
            <span class="split-pane__opt-lp num">${pDead ? t('已淘汰') : `♥ ${p.lp ?? '--'}`}</span>
            ${cur ? html`<span class="split-pane__opt-badge is-cur"><${Icon} name="check" /></span>`
              : swapWith >= 0 ? html`<span class="split-pane__opt-badge is-swap">${t('互换 · 窗口{n}', { n: swapWith + 1 })}</span>` : null}
          </button>`;
        })}
      </div>` : null}
      </div>
      <div class="split-pane__round" data-testid=${`split-round-${paneIndex}`} aria-label=${t('第 {round} 回合', { round: roundText })}>
        <span class="split-pane__round-label">${t('回合')}</span>
        <b class="split-pane__round-num num">${roundText}</b>
      </div>
    </div>
    ${activeBondOwner ? html`<div class=${cx('split-pane__bonds', bondsCollapsed && 'is-collapsed')} data-testid=${`split-bonds-${paneIndex}`}>
      <button type="button" class="split-pane__bonds-btn" aria-expanded=${!bondsCollapsed}
        aria-label=${bondsCollapsed ? t('展开盟约') : t('收起盟约')} title=${bondsCollapsed ? t('展开盟约') : t('收起盟约')}
        onKeyDown=${(e) => { if (e.key === ' ') e.stopPropagation(); }}
        onClick=${() => {
          setBondsCollapsed((v) => !v);
          requestAnimationFrame(() => onBondsToggle?.());
        }}>
        <${Icon} name=${bondsCollapsed ? 'chevronRight' : 'chevronLeft'} />
      </button>
      <div class="split-pane__bond-list" hidden=${bondsCollapsed}>
        <${BondStrip} bonds=${paneBonds} layersDisabled=${layersDisabled} openId=${openBondId} owner=${isPair ? activeBondOwner.name : null}
          onOpen=${(bondId) => onOpenBond?.(bondId, activeBondOwner.playerId)} />
      </div>
    </div>` : null}
  </div>`;
}

/**
 * Drive a non-own/read-only FieldView (used by secondary split panes, and by Pane 0 when swapped away from `myId`)
 * from cached/streamed `m.field`, `b.snap`, and `b.ev` messages matching `targetFieldId`.
 */
export function useSplitPaneFeed({
  view, enabled, paneId = null, targetId, targetFieldId, pub, myId, baseStage, bus, battleRunner,
  audioEnabled = false, onInspectPiece = null, onInspectTile = null,
}) {
  const [layer, setLayer] = useState('ALL');
  const [fieldMeta, setFieldMeta] = useState(null);
  const [paneHud, setPaneHud] = useState(null);
  const enteredFieldRef = useRef(null);
  const enteredViewRef = useRef(null);
  const snapUnitsRef = useRef(new Map());
  const deviceUnitsRef = useRef(new Map());
  const stageRef = useRef(baseStage);
  stageRef.current = baseStage;

  const liveRef = useRef({});
  liveRef.current = {
    view, enabled, paneId, targetId, targetFieldId, pub, myId, baseStage, audioEnabled,
    fieldMeta, onInspectPiece, onInspectTile,
  };

  // Keep stage updated when view or stage changes.
  useEffect(() => {
    if (!enabled || !view || !baseStage) return;
    view.setStage(baseStage);
  }, [enabled, view, baseStage]);

  // Bind inspection clicks on units / devices / terrain tiles inside this split pane.
  useEffect(() => {
    if (!enabled || !view) return undefined;
    const offs = [
      view.on('pieceClick', (e) => {
        const L = liveRef.current;
        if (!e || !L.enabled) return;
        L.onInspectPiece?.(e, { field: L.fieldMeta, fieldId: L.targetFieldId, targetId: L.targetId, paneId: L.paneId, snap: snapUnitsRef.current });
      }),
      view.on('tileClick', (t) => {
        const L = liveRef.current;
        if (!t || !Number.isInteger(t.row) || !Number.isInteger(t.col) || !L.enabled) return;
        L.onInspectTile?.(t, { stage: L.baseStage, field: L.fieldMeta, fieldId: L.targetFieldId, targetId: L.targetId, devices: deviceUnitsRef.current, snap: snapUnitsRef.current, paneId: L.paneId });
      }),
    ];
    return () => { for (const off of offs) { try { off?.(); } catch { /* ignore */ } } };
  }, [enabled, view]);

  // Enter field meta and stream live snapshots / events for `targetFieldId`.
  useEffect(() => {
    if (!enabled || !view || !targetFieldId) {
      enteredFieldRef.current = null;
      setFieldMeta(null);
      setPaneHud(null);
      return undefined;
    }
    const enterField = (f) => {
      if (!f || f.fieldId !== targetFieldId) return;
      if (enteredViewRef.current === view && enteredFieldRef.current === f) return;
      const sameFid = enteredViewRef.current === view && enteredFieldRef.current?.fieldId === f.fieldId;
      const prevDevices = deviceUnitsRef.current;
      enteredViewRef.current = view;
      enteredFieldRef.current = f;
      setFieldMeta(f);
      snapUnitsRef.current = new Map();
      const early = bus.takeEvents(f.fieldId);
      const noted = noteDeviceUnits(new Map(), { units: f.units, events: early });
      deviceUnitsRef.current = deviceUnitsForEntry(prevDevices, noted, sameFid);
      const units = Array.isArray(f.units) ? [...f.units] : [];
      const ids = new Set(units.map((u) => u?.id));
      for (const [id, info] of deviceUnitsRef.current) if (!ids.has(id)) units.push(info);
      view.enterBattle({ ...f, units });
      const kind = f.prep
        ? (f.kind === 'boss' || f.kind === 'hidden' ? 'bossPrep' : 'prep')
        : (f.kind === 'hidden' ? 'boss' : f.kind || 'normal');
      const sides = sidesOf(f);
      const members = Array.isArray(f.players) ? f.players : [];
      const helperHalf = f.prep ? null : loneHalf(f);
      let initLayer = helperHalf || 'ALL';
      if (!f.prep && f.kind === 'unite' && targetId && sides[targetId]) {
        initLayer = sides[targetId];
      }
      setLayer(initLayer);
      view.raw?.setLocalFeed?.({ on: !!f.local, speed: f.speed });
      const side = f.prep && (f.side === 'L' || f.side === 'R') ? f.side
        : (targetId && sides[targetId]) || sides[myId] || (members.length > 1 && members.indexOf(myId) === 1 ? 'R' : 'L');
      const lone = kind === 'boss' && members.length === 1;
      const isBossPrep = f.prep && (f.kind === 'boss' || f.kind === 'hidden');
      const camOpts = isBossPrep
        ? layerCamera(f, initLayer, side)
        : helperHalf
          ? layerCamera(f, helperHalf, side)
          : (initLayer === 'L' || initLayer === 'R')
            ? layerCamera(f, initLayer, side)
            : lone
              ? { rect: f.rect, side, half: true }
              : { rect: f.rect, side, ...(f.prep ? { shop: false } : {}) };
      view.setCamera(kind, camOpts);
      if (early && early.length) view.pushEvents(early);
      const snap = bus.getSnap(f.fieldId);
      if (snap) {
        view.pushSnapshot(snap);
        const nextHud = snapHud(snap);
        setPaneHud((prev) => (samePaneHud(prev, nextHud) ? prev : nextHud));
        if (Array.isArray(snap.units)) snapUnitsRef.current = new Map(snap.units.filter(Array.isArray).map((u) => [u[0], u]));
      } else {
        setPaneHud(null);
        if ((f.prep || !isCombatPhase(liveRef.current.pub?.phase)) && Array.isArray(f.units)) {
          view.pushSnapshot({
            fieldId: f.fieldId, gt: 0,
            units: f.units.filter((u) => u && u.id != null).map((u) => [u.id, Number(u.x) || 0, Number(u.y) || 0, u.maxHp || 1, u.maxHp || 1, 0, 0, 0, 0]),
          });
        }
      }
    };

    const cached = bus.getField(targetFieldId);
    if (cached) enterField(cached);
    else if (battleRunner) battleRunner.reshow(targetFieldId);

    const off = bus.subscribe(targetFieldId, {
      onField: enterField,
      onSnap: (snap) => {
        if (!enteredFieldRef.current || enteredFieldRef.current.fieldId !== targetFieldId) return;
        view.pushSnapshot(snap);
        const nextHud = snapHud(snap);
        setPaneHud((prev) => (samePaneHud(prev, nextHud) ? prev : nextHud));
        if (Array.isArray(snap.units)) snapUnitsRef.current = new Map(snap.units.filter(Array.isArray).map((u) => [u[0], u]));
      },
      onEv: (msg) => {
        if (!enteredFieldRef.current || enteredFieldRef.current.fieldId !== targetFieldId) return;
        view.pushEvents(msg);
        noteDeviceUnits(deviceUnitsRef.current, { events: msg.ev });
      },
    });
    return off;
  }, [enabled, view, targetFieldId, targetId, bus, battleRunner]);

  // Apply finished tail when battle completes.
  const fieldDone = !!(fieldMeta && !fieldMeta.prep && (
    fieldMeta.live === false
    || (fieldMeta.local && battleRunner?.isFieldDone?.(fieldMeta.fieldId))
    || pub?.fields?.find((f) => f && f.fieldId === fieldMeta.fieldId)?.live === false
  ));
  useEffect(() => {
    if (enabled && view && fieldDone) view.finishBattle?.();
  }, [enabled, view, fieldDone]);

  // Shared two-half camera layer switching inside this pane (Boss prep & shared combat).
  const layers = useMemo(() => {
    if (!enabled || !fieldMeta) return [];
    if (fieldMeta.prep) {
      return (fieldMeta.kind === 'boss' || fieldMeta.kind === 'hidden') && isBossMergeActive(pub)
        ? cameraLayers(fieldMeta, pub, myId)
        : [];
    }
    if (!fieldMeta.local || !isCombatPhase(pub?.phase)) return [];
    return cameraLayers(fieldMeta, pub, myId);
  }, [enabled, fieldMeta, pub, myId]);

  const changeLayer = (nextLayer) => {
    setLayer(nextLayer);
    if (!view || !fieldMeta) return;
    if (!fieldMeta.prep && !fieldMeta.local) return;
    const kind = fieldMeta.prep
      ? (fieldMeta.kind === 'boss' || fieldMeta.kind === 'hidden' ? 'bossPrep' : 'prep')
      : (fieldMeta.kind === 'hidden' ? 'boss' : fieldMeta.kind);
    const side = (targetId && sidesOf(fieldMeta)[targetId]) || sidesOf(fieldMeta)[myId] || fieldMeta.side || 'L';
    view.setCamera(kind, layerCamera(fieldMeta, nextLayer, side));
  };

  return { fieldMeta, hud: paneHud, layers, layer, onLayer: changeLayer, snapUnitsRef, deviceUnitsRef };
}

/**
 * Shared client-side message cache/bus for split-screen panes (aggregates `net` and `battleRunner` frames by `fieldId`).
 */
export function createFieldFeedBus() {
  const fields = new Map();
  const snaps = new Map();
  const evBuf = new Map();
  const subs = new Map(); // fieldId -> Set<{ onField, onSnap, onEv }>

  const subSet = (fid) => subs.get(fid);
  return {
    pushField(f) {
      if (!f || typeof f.fieldId !== 'string') return;
      fields.set(f.fieldId, f);
      evBuf.set(f.fieldId, []);
      snaps.delete(f.fieldId);
      const set = subSet(f.fieldId);
      if (set) for (const s of [...set]) { try { s.onField?.(f); } catch { /* ignore */ } }
    },
    pushSnap(snap) {
      if (!snap || typeof snap !== 'object' || typeof snap.fieldId !== 'string') return;
      snaps.set(snap.fieldId, snap);
      const set = subSet(snap.fieldId);
      if (set && set.size) {
        for (const s of [...set]) { try { s.onSnap?.(snap); } catch { /* ignore */ } }
      }
    },
    pushEv(msg) {
      if (!msg || !Array.isArray(msg.ev) || typeof msg.fieldId !== 'string') return;
      const set = subSet(msg.fieldId);
      if (set && set.size) {
        for (const s of [...set]) { try { s.onEv?.(msg); } catch { /* ignore */ } }
        return;
      }
      const buf = evBuf.get(msg.fieldId) || [];
      for (const e of msg.ev) if (keepEarly(e)) buf.push(e);
      if (buf.length > 1200) buf.splice(0, buf.length - 1200);
      evBuf.set(msg.fieldId, buf);
    },
    getField: (fid) => fields.get(fid) || null,
    getSnap: (fid) => snaps.get(fid) || null,
    takeEvents: (fid) => {
      const list = evBuf.get(fid) || [];
      evBuf.delete(fid);
      return list;
    },
    clear() {
      fields.clear();
      snaps.clear();
      evBuf.clear();
    },
    subscribe(fid, handlers) {
      if (!subs.has(fid)) subs.set(fid, new Set());
      subs.get(fid).add(handlers);
      return () => {
        const set = subs.get(fid);
        if (set) { set.delete(handlers); if (!set.size) subs.delete(fid); }
      };
    },
  };
}

/**
 * Secondary split-screen pane (paneIndex > 0). Renders its own FieldView, top-center owner header,
 * optional empty/eliminated placeholder, and shared-field camera layer switcher.
 */
export function SplitFieldPane({
  pane, paneIndex, panes, pub, priv = null, myId, alive, spectator,
  liveLayers = null, tempLayers = null, tempLayersFieldId = null, layersDisabled = false,
  openBondId = null, onOpenBond = null, shopSlot = null, commandSlot = null, topRightSlot = null, ownHud = null, hasOwnShop = false,
  ownPrepLayers = null, ownPrepLayer = null, onOwnPrepLayer = null,
  ownField = null, ownSnapUnits = null,
  slotStyle = null, isDragSource = false, isDragOver = false, onDragStateChange = null, onSwapPanes = null,
  baseStage, bus, battleRunner,
  onSwitchTarget, onClose, onViewReady, onInspectPiece, onInspectTile,
}) {
  const hostRef = useRef(null);
  const resolved = resolvePaneTarget(pub, pane.targetId, { myId, alive, spectator });
  const isOwnInteractive = resolved.kind === 'ownPrep' || (resolved.kind === 'combat' && pane.targetId === myId && alive && !spectator);
  const feedActive = !isOwnInteractive && !!resolved.fieldId;

  const { view, kind: viewKind } = useFieldView(hostRef, {
    primary: false,
    padding: (k, sz) => splitPanePadding(hostRef.current, k, sz),
    hud: (k, sz, o) => splitPaneHud(hostRef.current, k, sz, o, { interactivePrep: resolved.kind === 'ownPrep' }),
  });

  useEffect(() => {
    onViewReady?.(pane.id, view);
    return () => onViewReady?.(pane.id, null);
  }, [pane.id, view]);

  const feed = useSplitPaneFeed({
    view,
    enabled: feedActive,
    paneId: pane.id,
    targetId: pane.targetId,
    targetFieldId: resolved.fieldId,
    pub,
    myId,
    baseStage,
    bus,
    battleRunner,
    audioEnabled: false,
    onInspectPiece,
    onInspectTile,
  });

  const activeLayers = isOwnInteractive && Array.isArray(ownPrepLayers) ? ownPrepLayers : feed.layers;
  const showLayers = activeLayers.length > 0;
  const curLayerKey = (isOwnInteractive && Array.isArray(ownPrepLayers) ? ownPrepLayer : feed.layer) || 'ALL';
  const curLayerIdx = Math.max(0, activeLayers.findIndex((l) => l.key === curLayerKey));
  const curLayer = activeLayers[curLayerIdx] || null;
  const stepLayer = (d) => {
    if (!activeLayers.length) return;
    const n = Math.min(activeLayers.length - 1, Math.max(0, curLayerIdx + d));
    if (n !== curLayerIdx) (isOwnInteractive && onOwnPrepLayer ? onOwnPrepLayer : feed.onLayer)?.(activeLayers[n].key);
  };
  const owner = sortedPlayers(pub).find((p) => p.playerId === pane.targetId) || null;
  const paneEffects = pane.targetId === myId ? priv?.effects : (feed.fieldMeta?.effects ?? owner?.effects ?? null);
  const paneTemp = tempLayers && tempLayersFieldId && resolved.fieldId === tempLayersFieldId ? tempLayers : null;
  const pings = useStore((s) => s.pings);
  const combatNow = isCombatPhase(pub?.phase);
  const activePingField = isOwnInteractive ? ownField : feed.fieldMeta;
  const pingViewCtx = {
    combat: combatNow,
    viewedPlayerId: pane.targetId || null,
    fieldId: resolved.fieldId || activePingField?.fieldId || null,
    fieldPlayers: Array.isArray(activePingField?.players) && activePingField.players.length
      ? activePingField.players
      : (Array.isArray(pane.partnerIds) && pane.partnerIds.length ? pane.partnerIds : (pane.targetId ? [pane.targetId] : [])),
    fieldUnits: activePingField?.units || null,
    snapUnits: isOwnInteractive ? (ownSnapUnits || null) : (feed.snapUnitsRef?.current || null),
  };

  return html`<div class=${cx('split-pane', `split-pane--${paneIndex}`, isOwnInteractive && 'is-own', hasOwnShop && 'has-own-shop', !!topRightSlot && 'has-own-topright', resolved.kind === 'eliminated' && 'is-eliminated', isDragSource && 'is-drag-source', isDragOver && 'is-drag-over')}
      style=${slotStyle || null}
      data-testid=${`split-pane-${paneIndex}`} data-pane-id=${pane.id} data-target-id=${pane.targetId || ''}>
    <div class="split-pane__field" ref=${hostRef} onContextMenu=${(e) => e.preventDefault()}></div>
    <${BoardPingOverlay} pings=${pings} view=${view} viewCtx=${pingViewCtx} scoped=${true} containerRef=${hostRef} />
    ${viewKind === 'loading' ? html`<div class="split-pane__loading"><${Spinner} label="LOADING FIELD" /></div>` : null}
    <${SplitWindowHeader} pane=${pane} paneIndex=${paneIndex} panes=${panes} pub=${pub} priv=${priv} myId=${myId}
      liveLayers=${liveLayers} tempLayers=${paneTemp}
      layersDisabled=${layersDisabled} openBondId=${openBondId} onOpenBond=${onOpenBond}
      onBondsToggle=${() => view?.resize?.()} onSwitchTarget=${onSwitchTarget} onClose=${onClose}
      onDragStateChange=${onDragStateChange} onSwapPanes=${onSwapPanes} />
    ${isDragOver ? html`<div class="split-pane__swap-hint" aria-hidden="true">${t('松开互换位置')}</div>` : null}
    ${topRightSlot || null}
    ${paneEffects?.length ? html`<div class="split-pane__effects" data-testid=${`split-effects-${paneIndex}`}>
      <${EffectsList} effects=${paneEffects} command=${pane.targetId === myId ? commandSlot : null} />
    </div>` : null}
    <${SplitDpCounters} pane=${pane} pub=${pub} myId=${myId} hud=${isOwnInteractive ? ownHud : feed.hud} />
    ${shopSlot || null}
    ${resolved.kind === 'eliminated' ? html`<div class="split-pane__empty" role="status">
      <${Icon} name="close" /><span>${t('{name} 已被淘汰', { name: resolved.player?.name || t('博士') })}</span>
    </div>` : resolved.kind === 'none' ? html`<div class="split-pane__empty" role="status">
      <${GIcon} name="eye" /><span>${t('该目标当前没有战场')}</span>
    </div>` : null}
    ${resolved.leaker ? html`<div class="split-pane__note">${t('联防支援中')}</div>` : null}
    ${showLayers ? html`<div class="split-pane__layers">
      <button type="button" class="vswitch__arrow" disabled=${curLayerIdx <= 0} aria-label=${t('左侧战场')} onClick=${() => stepLayer(-1)}><${Icon} name="chevronLeft" /></button>
      <span class="vswitch__label">${curLayer?.label || t('全景')}</span>
      <button type="button" class="vswitch__arrow" disabled=${curLayerIdx >= feed.layers.length - 1} aria-label=${t('右侧战场')} onClick=${() => stepLayer(1)}><${Icon} name="chevronRight" /></button>
    </div>` : null}
  </div>`;
}
