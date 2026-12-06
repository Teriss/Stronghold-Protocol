// Battle replay viewer overlay: round switcher, 0.5x/1x/2x/4x speed, pause/play, timeline scrubbing,
// live unit stats & Buff inspector, one-click export to Test Scene (with multi-player perspective picker),
// and replay sharing (JSON download & compressed share code).

import { useCallback, useEffect, useMemo, useRef, useState } from '../../vendor/hooks.module.js';
import { html, Button, MicroLabel, Modal, Spinner } from '../ui/components.js';
import { BandIcon } from '../ui/gameComponents.js';
import { LiveUnitInspector } from '../ui/liveUnitInspector.js';
import { inspectLiveUnit, formatBuffTitle } from '../battle/unitInspect.js';
import { mountFieldView } from '../ui/fieldHost.js';
import { useCover } from '../ui/cover.js';
import { data, useData } from '../data.js';
import { createStore, useStore } from '../store.js';
import { audio } from '../audio.js';
import { loadBrowserSim, SIM_DATA_FILES } from '../battle/simLoader.js';
import { keepsState } from '../battle/runner.js';
import { DEFAULT_VERSION, versionById } from '../../../shared/versions.js';
import { DIFFICULTY_NAMES } from '../../../shared/constants.js';
import { toast, toastError } from '../ui/toasts.js';
import { copyText } from '../ui/clipboard.js';
import {
  loadReplayRecord, encodeReplayShareCode, sliceSingleBattleReplay, replayExportFilename,
} from '../battle/replayStore.js';
import {
  battlePerspectives, battleSpecToTestScene, saveTestSceneImportPayload,
} from '../battle/replayToTestScene.js';
import { t, N_ } from '../../../shared/i18n.js';

const cx = (...p) => p.flat().filter(Boolean).join(' ');

const REPLAY_SPEEDS = [0.5, 1, 2, 4];
const MAX_TICKS = 240 * 30;
const REPLAY_HUD = () => ({ top: 74, bottom: 92 });
const REPLAY_PADDING = () => ({ top: 82, bottom: 100, left: 24, right: 24 });

const replayStore = createStore({ open: false, pkg: null, loading: false, initialIndex: 0 });

export const useReplayOpen = () => useStore((s) => s.open, Object.is, replayStore);

/** Open the battle replay overlay with either a full replay package or a saved record id. */
export async function openReplay(pkgOrId, { initialIndex = 0 } = {}) {
  if (!pkgOrId) return;
  if (typeof pkgOrId === 'string') {
    replayStore.set({ open: true, pkg: null, loading: true, initialIndex });
    try {
      const pkg = await loadReplayRecord(pkgOrId);
      if (!pkg) {
        replayStore.set({ open: false, pkg: null, loading: false, initialIndex: 0 });
        toast(t('未找到该局作战记录'), 'warn');
        return;
      }
      replayStore.set({ open: true, pkg, loading: false, initialIndex: Math.max(0, Math.min(initialIndex, pkg.battles.length - 1)) });
    } catch (err) {
      replayStore.set({ open: false, pkg: null, loading: false, initialIndex: 0 });
      toastError(err);
    }
    return;
  }
  const idx = Math.max(0, Math.min(initialIndex, (pkgOrId.battles?.length || 1) - 1));
  replayStore.set({ open: true, pkg: pkgOrId, loading: false, initialIndex: idx });
}

export function closeReplay() {
  replayStore.set({ open: false, pkg: null, loading: false, initialIndex: 0 });
}

// ---- formatting helpers -----------------------------------------------------------------------

function fmtTime(ticks) {
  const sec = Math.max(0, (Number(ticks) || 0) / 30);
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ds = Math.floor((sec * 10) % 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${ds}`;
}

const KIND_LABELS = {
  normal: N_('常规作战'),
  unite: N_('联防'),
  boss: N_('最终攻势'),
  hidden: N_('隐秘核心'),
};

export { inspectLiveUnit, formatBuffTitle };

function downloadText(filename, text) {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch { /* ignore */ }
}

// ---- sub-components ---------------------------------------------------------------------------

function PerspectiveModal({ perspectives, onPick, onClose }) {
  return html`<${Modal} open=${true} onClose=${onClose} class="rp-modal" title=${t('选择导入测试台的玩家视角')}>
    <p class="rp-modal__desc">${t('本回合为多人同场作战，请选择要导入到测试台的玩家阵容视角：')}</p>
    <div class="rp-persp-list">
      ${perspectives.map((p) => html`<button key=${p.playerId} type="button" class="rp-persp" data-testid=${`replay-persp-${p.playerId}`} onClick=${() => onPick(p.playerId)}>
        <div class="rp-persp__head">
          <strong>${p.name}</strong>
          <span class="rp-tag">${p.side === 'R' ? t('右半场') : t('左半场')}</span>
        </div>
        <div class="rp-persp__meta">
          ${p.bandId ? html`<${BandIcon} bandId=${p.bandId} size="xs" />` : null}
          <span>${t('席位 {n}', { n: p.seat + 1 })} · ${t('{n} 名干员', { n: p.unitCount })}</span>
        </div>
      </button>`)}
    </div>
    <footer class="rp-modal__foot">
      <${Button} variant="ghost" onClick=${onClose}>${t('取消')}<//>
    </footer>
  <//>`;
}

function ShareModal({ pkg, battleIndex, onClose }) {
  const [busy, setBusy] = useState(false);
  const entry = pkg?.battles?.[battleIndex] || null;
  const doCopy = async (single) => {
    if (busy) return;
    setBusy(true);
    try {
      const target = single && entry ? sliceSingleBattleReplay(pkg, battleIndex) : pkg;
      const code = await encodeReplayShareCode(target);
      const ok = await copyText(code);
      toast(ok
        ? (single ? t('已复制第 {r} 回合分享码（{n} 字符）', { r: entry.round, n: code.length }) : t('已复制整局录像分享码（{n} 字符）', { n: code.length }))
        : t('复制失败，请尝试导出文件'), ok ? 'success' : 'warn');
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const doDownload = (single) => {
    const target = single && entry ? sliceSingleBattleReplay(pkg, battleIndex) : pkg;
    downloadText(replayExportFilename(target, single && entry ? entry.round : null), JSON.stringify(target));
    toast(single ? t('已导出第 {r} 回合作战录像文件', { r: entry.round }) : t('已导出整局作战录像文件'), 'success');
  };
  return html`<${Modal} open=${true} onClose=${onClose} class="rp-modal" title=${t('分享作战录像')}>
    <p class="rp-modal__desc">${t('可将当前回合或整局作战记录导出为文件或分享码；好友在「作战记录 → 导入录像」中即可直接回放。')}</p>
    <div class="rp-share-grid">
      ${entry ? html`<${Button} variant="primary" icon="copy" disabled=${busy} data-testid="replay-share-round-code" onClick=${() => doCopy(true)}>
        ${t('复制当前回合分享码（R{r}）', { r: entry.round })}<//>` : null}
      ${entry ? html`<${Button} variant="secondary" icon="link" disabled=${busy} data-testid="replay-share-round-file" onClick=${() => doDownload(true)}>
        ${t('导出当前回合文件（R{r}）', { r: entry.round })}<//>` : null}
      <${Button} variant="secondary" icon="copy" disabled=${busy} data-testid="replay-share-full-code" onClick=${() => doCopy(false)}>
        ${t('复制整局分享码（{n} 场）', { n: pkg.battles.length })}<//>
      <${Button} variant="secondary" icon="link" disabled=${busy} data-testid="replay-share-full-file" onClick=${() => doDownload(false)}>
        ${t('导出整局录像文件')}<//>
    </div>
    <footer class="rp-modal__foot">
      <${Button} variant="ghost" onClick=${onClose}>${t('关闭')}<//>
    </footer>
  <//>`;
}

// ---- main replay screen -----------------------------------------------------------------------

function ReplayScreen({ pkg, initialIndex }) {
  useData('assets', 'local');
  const rootRef = useRef(null);
  const hostRef = useRef(null);
  useCover(true, 'full', rootRef);

  const [battleIdx, setBattleIdx] = useState(initialIndex);
  const [content, setContent] = useState(null);
  const [loadErr, setLoadErr] = useState(false);
  const [view, setView] = useState(null);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [curTick, setCurTick] = useState(0);
  const [totalTicks, setTotalTicks] = useState(1);
  const [inspectedId, setInspectedId] = useState(null);
  const [inspectTick, setInspectTick] = useState(0);
  const [perspOpen, setPerspOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  const battleRef = useRef(null);
  const playingRef = useRef(playing);
  const speedRef = useRef(speed);
  const viewRef = useRef(view);
  playingRef.current = playing;
  speedRef.current = speed;
  viewRef.current = view;

  const entry = pkg?.battles?.[battleIdx] || pkg?.battles?.[0] || null;
  const versionId = pkg?.version || DEFAULT_VERSION;

  // Load version data & simulation engine for this replay package.
  useEffect(() => {
    let active = true;
    const prevContent = data.contentId();
    const files = [...SIM_DATA_FILES, 'config', 'bosses'];
    const verEntry = versionById(versionId) || versionById(DEFAULT_VERSION);
    setLoadErr(false);
    setContent(null);
    (async () => {
      let sim, config, bosses;
      if (!verEntry || verEntry.id === DEFAULT_VERSION || !verEntry.dir) {
        data.setContent(null);
        await Promise.all(files.map((f) => data.load(f)));
        sim = await loadBrowserSim({ reuse: (name) => data.getRaw(name), reuseOwner: () => data.contentId() });
        config = data.getRaw('config');
        bosses = data.getRaw('bosses');
      } else {
        const prefix = `/data/${verEntry.dir}`;
        const loaded = {};
        await Promise.all(files.map(async (name) => {
          const res = await fetch(`${prefix}${name}.json`, { cache: 'no-cache' });
          if (!res.ok) throw new Error(`replay data unavailable: ${name}`);
          loaded[name] = await res.json();
        }));
        data.setContent({ id: `replay:${verEntry.id}`, values: loaded });
        sim = await loadBrowserSim({ data: loaded });
        config = loaded.config;
        bosses = loaded.bosses;
      }
      if (active) setContent({ versionId: verEntry?.id || DEFAULT_VERSION, sim, config, bosses });
    })().catch(() => { if (active) setLoadErr(true); });
    return () => {
      active = false;
      if (data.contentId() !== prevContent && String(data.contentId() || '').startsWith('replay:')) {
        data.setContent(null);
      }
    };
  }, [versionId]);

  // Mount Pixi/fallback FieldView once.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const controller = new AbortController();
    let mounted = null;
    const onResize = () => mounted?.resize();
    window.addEventListener('resize', onResize);
    mountFieldView(host, { signal: controller.signal, hud: REPLAY_HUD, padding: REPLAY_PADDING, audio }).then((field) => {
      if (controller.signal.aborted) { field.destroy(); return; }
      mounted = field;
      setView(field);
    }).catch(() => {});
    return () => {
      controller.abort();
      window.removeEventListener('resize', onResize);
      try { mounted?.destroy(); } catch { /* ignore */ }
      setView(null);
    };
  }, []);

  // Click unit on battlefield to inspect live stats & Buffs.
  useEffect(() => {
    if (!view) return undefined;
    const off = view.on('pieceClick', (e) => {
      if (!e) return;
      const uid = e.unitId ?? e.unit?.id ?? null;
      if (uid != null) {
        audio.sfx('click', { volume: 0.4 });
        setInspectedId((prev) => (prev === uid ? null : uid));
        setInspectTick((n) => n + 1);
      }
    });
    return () => { try { off?.(); } catch { /* ignore */ } };
  }, [view]);

  // Helper: build a fresh Battle from entry.spec, step to `targetTick`, and push state into FieldView.
  const applyBattleAtTick = useCallback((targetTick, { rebuild = true } = {}) => {
    if (!content || !viewRef.current || !entry) return;
    const { sim } = content;
    const v = viewRef.current;
    const clamped = Math.max(0, Math.min(Math.trunc(targetTick), MAX_TICKS));
    let b = battleRef.current;
    if (rebuild || !b || clamped < (b.tickCount || 0)) {
      b = sim.spec.createBattleFromSpec(entry.spec, sim.ds, { quiet: true });
      b.start();
      battleRef.current = b;
      const stageRec = sim.raw.stages?.[entry.spec.stageId];
      if (stageRec) v.setStage(stageRec);
      const meta = b.fieldMeta();
      const fieldMeta = {
        t: 'm.field',
        ...meta,
        fieldId: entry.fieldId || entry.spec.fieldId || 'replay',
        kind: entry.kind || entry.spec.kind || 'normal',
        rect: meta.rect ?? entry.spec.rect,
        stageId: meta.stageId ?? entry.spec.stageId,
        live: true,
        local: true,
        speed: speedRef.current,
        players: entry.members.slice(),
        sides: Object.fromEntries((entry.spec.players || []).filter((p) => p && p.playerId).map((p) => [p.playerId, p.side === 'R' || Number(p.colOffset) >= 8 ? 'R' : 'L'])),
      };
      v.enterBattle(fieldMeta);
      const isBoss = fieldMeta.kind === 'boss' || fieldMeta.kind === 'hidden';
      const camKind = isBoss ? 'boss' : fieldMeta.kind === 'unite' ? 'unite' : 'normal';
      v.setCamera(camKind, { rect: fieldMeta.rect, instant: true });
      v.raw.setLocalFeed?.({ on: true, speed: speedRef.current });
    }
    const keptEvents = [];
    const steps = clamped - (b.tickCount || 0);
    for (let i = 0; i < steps && !b.finished; i++) {
      b.step();
      if (i % 15 === 14 || i === steps - 1 || b.finished) {
        const drained = b.drainEvents();
        for (const ev of drained) if (keepsState(ev)) keptEvents.push(ev);
      }
    }
    const snap = b.snapshot();
    if (keptEvents.length) v.pushEvents({ t: 'b.ev', fieldId: snap.fieldId, gt: snap.t, ev: keptEvents });
    v.pushSnapshot({ ...snap, t: 'b.snap', gt: snap.t });
    setCurTick(b.tickCount || 0);
    setInspectTick((n) => n + 1);
  }, [content, entry]);

  // Initialize selected battle: measure totalTicks silently, then mount at tick 15.
  useEffect(() => {
    if (!content || !view || !entry) return undefined;
    const { sim } = content;
    // Measure deterministic duration silently.
    let measured;
    try {
      const probe = sim.spec.createBattleFromSpec(entry.spec, sim.ds, { quiet: true });
      probe.start();
      while (!probe.finished && (probe.tickCount || 0) < MAX_TICKS) {
        probe.step();
        if ((probe.tickCount || 0) % 60 === 0) probe.drainEvents();
      }
      measured = Math.max(1, probe.tickCount || 1);
    } catch {
      measured = 30 * 60;
    }
    setTotalTicks(measured);
    setInspectedId(null);
    applyBattleAtTick(Math.min(15, measured), { rebuild: true });
    setPlaying(true);
    return undefined;
  }, [content, view, entry, applyBattleAtTick]);

  // Playback RAF loop.
  useEffect(() => {
    if (!content || !view || !entry) return undefined;
    let rafId = 0;
    let lastMs = performance.now();
    let remainder = 0;
    let lastUiMs = 0;
    const loop = (nowMs) => {
      rafId = requestAnimationFrame(loop);
      const dt = Math.min(0.1, Math.max(0, (nowMs - lastMs) / 1000));
      lastMs = nowMs;
      const b = battleRef.current;
      if (!playingRef.current || !b || b.finished) {
        remainder = 0;
        return;
      }
      const sp = speedRef.current;
      view.raw.setLocalFeed?.({ on: true, speed: sp });
      remainder += dt * sp * 30;
      const n = Math.min(24, Math.floor(remainder + 1e-9));
      if (n <= 0) return;
      remainder -= n;
      const evBatch = [];
      for (let i = 0; i < n && !b.finished; i++) {
        b.step();
        const ev = b.drainEvents();
        if (ev.length) evBatch.push(...ev);
      }
      const snap = b.snapshot();
      if (evBatch.length) {
        if (sp <= 2) audio.handleBattleEvents(evBatch);
        view.pushEvents({ t: 'b.ev', fieldId: snap.fieldId, gt: snap.t, ev: evBatch });
      }
      view.pushSnapshot({ ...snap, t: 'b.snap', gt: snap.t });
      if (b.finished) setPlaying(false);
      if (nowMs - lastUiMs >= 100 || b.finished) {
        lastUiMs = nowMs;
        setCurTick(b.tickCount || 0);
        setInspectTick((k) => k + 1);
      }
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [content, view, entry]);

  // Keyboard shortcuts: Space play/pause, Left/Right seek ±3s, [/] speed, Esc close.
  useEffect(() => {
    const onKey = (e) => {
      if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
      if (e.key === 'Escape') {
        if (perspOpen) { setPerspOpen(false); e.preventDefault(); return; }
        if (shareOpen) { setShareOpen(false); e.preventDefault(); return; }
        if (inspectedId != null) { setInspectedId(null); e.preventDefault(); return; }
        e.preventDefault();
        closeReplay();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => {
          const b = battleRef.current;
          if (!p && b?.finished) { applyBattleAtTick(0, { rebuild: true }); return true; }
          return !p;
        });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        applyBattleAtTick((battleRef.current?.tickCount || 0) - 90, { rebuild: true });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        applyBattleAtTick((battleRef.current?.tickCount || 0) + 90, { rebuild: false });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [perspOpen, shareOpen, inspectedId, applyBattleAtTick]);

  const perspectives = useMemo(
    () => (entry ? battlePerspectives(entry.spec, entry.playerMeta) : []),
    [entry],
  );

  const exportToTestScene = useCallback((targetPlayerId) => {
    if (!content || !entry) return;
    try {
      const converted = battleSpecToTestScene(content.sim.raw, entry.spec, targetPlayerId, {
        config: content.config,
        bosses: content.bosses,
        versionId: content.versionId,
      });
      const ok = saveTestSceneImportPayload({
        ...converted,
        sourceRound: entry.round,
        sourceKind: entry.kind,
      });
      if (!ok) {
        toast(t('无法写入本地缓存，请检查浏览器存储权限'), 'error');
        return;
      }
      setPerspOpen(false);
      const url = `/test-scene.html?import=1&version=${encodeURIComponent(converted.versionId)}`;
      const win = window.open(url, '_blank', 'noopener');
      if (!win) window.location.href = url;
      toast(t('已将第 {r} 回合场面送入测试台', { r: entry.round }), 'success');
    } catch (err) {
      toastError(err);
    }
  }, [content, entry]);

  const onSendTestScene = () => {
    if (!content || !entry) return;
    if (perspectives.length > 1) {
      setPerspOpen(true);
    } else {
      exportToTestScene(perspectives[0]?.playerId || null);
    }
  };

  const inspectedInfo = useMemo(
    () => (inspectedId != null ? inspectLiveUnit(battleRef.current, inspectedId, content?.sim?.raw) : null),
    [inspectedId, inspectTick, content],
  );

  // Group battles by round for Dropdown 1 (回合) and Dropdown 2 (玩家视角)
  const roundGroups = useMemo(() => {
    const byRound = new Map();
    const list = pkg?.battles || [];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const r = Number.isInteger(b?.round) ? b.round : 0;
      if (!byRound.has(r)) byRound.set(r, []);
      byRound.get(r).push({ index: i, battle: b });
    }
    return [...byRound.entries()].sort((a, b) => a[0] - b[0]).map(([round, items]) => {
      const hasBoss = items.some((x) => x.battle.kind === 'boss');
      const hasHidden = items.some((x) => x.battle.kind === 'hidden');
      const suffix = hasHidden ? ` · ${t('隐秘核心')}` : hasBoss ? ` · ${t('最终攻势')}` : '';
      return { round, label: `${t('第 {n} 回合', { n: round })}${suffix}`, items };
    });
  }, [pkg]);

  const currentRound = entry ? (Number.isInteger(entry.round) ? entry.round : 0) : (roundGroups[0]?.round ?? 0);
  const currentRoundItems = useMemo(
    () => roundGroups.find((g) => g.round === currentRound)?.items || [],
    [roundGroups, currentRound],
  );

  const perspectiveLabel = useCallback((b) => {
    const names = (Array.isArray(b.playerMeta) && b.playerMeta.length
      ? b.playerMeta.map((p) => p?.name || p?.playerId)
      : (Array.isArray(b.members) ? b.members.map((id) => pkg?.players?.find((p) => p.playerId === id)?.name || id) : []))
      .filter(Boolean);
    const who = names.length ? names.join(' / ') : (b.fieldId || b.battleId);
    if (b.kind === 'unite') return `${t('联防')} · ${who}`;
    if (b.kind === 'boss') return `${t('最终攻势')} · ${who}`;
    if (b.kind === 'hidden') return `${t('隐秘核心')} · ${who}`;
    return who;
  }, [pkg]);

  const onSelectRound = (nextRound) => {
    const group = roundGroups.find((g) => g.round === nextRound);
    if (!group || !group.items.length) return;
    // Try to preserve the currently selected player's perspective
    const curMembers = Array.isArray(entry?.members) ? entry.members : [];
    const primaryPid = curMembers.length === 1 ? curMembers[0] : (pkg?.selfId || curMembers[0] || null);
    const match = (primaryPid && group.items.find((x) => x.battle.kind === 'normal' && x.battle.members?.includes(primaryPid)))
      || (primaryPid && group.items.find((x) => x.battle.members?.includes(primaryPid)))
      || group.items.find((x) => x.battle.own)
      || group.items[0];
    setBattleIdx(match.index);
  };

  const diffLabel = pkg?.difficulty && DIFFICULTY_NAMES[pkg.difficulty] ? t(DIFFICULTY_NAMES[pkg.difficulty]) : '';

  return html`<div class="rp" ref=${rootRef} role="dialog" aria-modal="true" aria-label=${t('作战回放')} data-testid="replay-screen">
    <div class="rp__stage" ref=${hostRef}></div>

    ${!content && !loadErr ? html`<div class="rp__loading"><${Spinner} size="lg" /><p>${t('正在载入作战录像与模拟引擎…')}</p></div>` : null}
    ${loadErr ? html`<div class="rp__loading"><p class="is-warn">${t('该版本的数据加载失败，无法回放')}</p><${Button} variant="secondary" onClick=${closeReplay}>${t('返回')}<//></div>` : null}

    <header class="rp-top">
      <div class="rp-top__left">
        <${Button} variant="ghost" size="sm" icon="chevronLeft" data-testid="replay-close" onClick=${closeReplay}>${t('退出回放')}<//>
        <div class="rp-top__info">
          <${MicroLabel} tone="mint">COMBAT REPLAY${diffLabel ? ` // ${diffLabel}` : ''}<//>
          <strong>${entry ? `${t('第 {n} 回合', { n: entry.round })} · ${t(KIND_LABELS[entry.kind] || KIND_LABELS.normal)}` : t('作战回放')}</strong>
        </div>
      </div>

      <div class="rp-pickers">
        <label class="rp-select-wrap">
          <span>${t('回合')}</span>
          <select
            class="rp-select"
            data-testid="replay-round-select"
            aria-label=${t('选择回合')}
            value=${String(currentRound)}
            onChange=${(e) => onSelectRound(Number(e.currentTarget.value))}
          >
            ${roundGroups.map((g) => html`<option key=${g.round} value=${String(g.round)}>${g.label}</option>`)}
          </select>
        </label>

        <label class="rp-select-wrap">
          <span>${t('视角')}</span>
          <select
            class="rp-select"
            data-testid="replay-view-select"
            aria-label=${t('选择玩家视角')}
            value=${String(battleIdx)}
            onChange=${(e) => setBattleIdx(Number(e.currentTarget.value))}
          >
            ${currentRoundItems.map((it) => html`<option key=${it.battle.battleId} value=${String(it.index)}>${perspectiveLabel(it.battle)}</option>`)}
          </select>
        </label>
      </div>

      <div class="rp-top__right">
        <${Button} variant="secondary" size="sm" icon="sword" data-testid="replay-to-test-scene" disabled=${!content || !entry} onClick=${onSendTestScene}
          title=${t('将当前回合阵容、盟约与波次导入测试场景')}>${t('送进测试台')}<//>
        <${Button} variant="secondary" size="sm" icon="link" data-testid="replay-share-btn" onClick=${() => setShareOpen(true)}
          title=${t('导出录像文件或复制分享码')}>${t('分享录像')}<//>
      </div>
    </header>

    <${LiveUnitInspector} info=${inspectedInfo} raw=${content?.sim?.raw} onClose=${() => setInspectedId(null)} />

    <footer class="rp-controls" data-testid="replay-controls">
      <div class="rp-controls__btns">
        <${Button} variant="primary" size="sm" icon=${playing ? 'close' : 'play'} data-testid="replay-play-toggle"
          onClick=${() => setPlaying((p) => {
            const b = battleRef.current;
            if (!p && b?.finished) { applyBattleAtTick(0, { rebuild: true }); return true; }
            return !p;
          })}>${playing ? t('暂停') : t('播放')}<//>
        <${Button} variant="ghost" size="sm" data-testid="replay-back-3s" onClick=${() => applyBattleAtTick(curTick - 90, { rebuild: true })}>-3s<//>
        <${Button} variant="ghost" size="sm" data-testid="replay-fwd-3s" onClick=${() => applyBattleAtTick(curTick + 90, { rebuild: false })}>+3s<//>
      </div>

      <div class="rp-timeline">
        <span class="rp-timeline__t num" data-testid="replay-time-cur">${fmtTime(curTick)}</span>
        <input class="rp-timeline__range" type="range" min="0" max=${totalTicks} value=${Math.min(curTick, totalTicks)}
          aria-label=${t('时间轴跳转')} data-testid="replay-scrubber"
          onInput=${(e) => {
            const target = Number(e.currentTarget.value);
            setPlaying(false);
            applyBattleAtTick(target, { rebuild: target < (battleRef.current?.tickCount || 0) });
          }} />
        <span class="rp-timeline__t num" data-testid="replay-time-total">${fmtTime(totalTicks)}</span>
      </div>

      <div class="rp-speeds" role="group" aria-label=${t('倍速')}>
        ${REPLAY_SPEEDS.map((s) => html`<button key=${s} type="button" class=${cx('rp-speed', speed === s && 'is-on')}
            data-testid=${`replay-speed-${s}`} onClick=${() => setSpeed(s)}>${s}x</button>`)}
      </div>
    </footer>

    ${perspOpen ? html`<${PerspectiveModal} perspectives=${perspectives} onPick=${exportToTestScene} onClose=${() => setPerspOpen(false)} />` : null}
    ${shareOpen ? html`<${ShareModal} pkg=${pkg} battleIndex=${battleIdx} onClose=${() => setShareOpen(false)} />` : null}
  </div>`;
}

/** Global replay host mounted in main.js; renders nothing until opened. */
export function ReplayHost() {
  const { open, pkg, loading, initialIndex } = useStore((s) => s, Object.is, replayStore);
  if (!open) return null;
  if (loading || !pkg) {
    return html`<div class="rp" role="dialog" aria-modal="true" aria-label=${t('作战回放')}>
      <div class="rp__loading"><${Spinner} size="lg" /><p>${t('正在读取作战记录…')}</p></div>
    </div>`;
  }
  return html`<${ReplayScreen} pkg=${pkg} initialIndex=${initialIndex} />`;
}
