// Battle replay viewer overlay: round switcher, 0.5x/1x/2x/4x speed, pause/play, timeline scrubbing,
// live unit stats & Buff inspector, one-click export to Test Scene (with multi-player perspective picker),
// and replay sharing (JSON download & compressed share code).

import { useCallback, useEffect, useMemo, useRef, useState } from '../../vendor/hooks.module.js';
import { html, Button, Icon, MicroLabel, Modal, Spinner } from '../ui/components.js';
import { Img, BandIcon, UnitThumb } from '../ui/gameComponents.js';
import { mountFieldView } from '../ui/fieldHost.js';
import { useCover } from '../ui/cover.js';
import { data, useData } from '../data.js';
import { createStore, useStore } from '../store.js';
import { audio } from '../audio.js';
import { loadBrowserSim, SIM_DATA_FILES } from '../battle/simLoader.js';
import { keepsState } from '../battle/runner.js';
import { unitStatsEntry } from '../../../shared/protocol.js';
import { DEFAULT_VERSION, versionById } from '../../../shared/versions.js';
import { DIFFICULTY_NAMES } from '../../../shared/constants.js';
import { chessAvatarUrl, enemyIconUrl, tokenAvatarUrl, itemIconUrl } from '../ui/assetUrls.js';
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

const STATUS_LABELS = {
  stun: N_('晕眩'),
  freeze: N_('冻结'),
  cold: N_('寒冷'),
  sleep: N_('沉睡'),
  slow: N_('减速'),
  sluggish: N_('停顿'),
  bind: N_('束缚'),
  fragile: N_('脆弱'),
  artsFragile: N_('法术脆弱'),
  physFragile: N_('物理脆弱'),
  elemFragile: N_('元素脆弱'),
  silence: N_('沉默'),
  fear: N_('恐惧'),
  tremble: N_('战栗'),
  disarm: N_('缴械'),
  stealth: N_('隐匿'),
  camou: N_('迷彩'),
  reveal: N_('反隐'),
  invulnerable: N_('无敌'),
  levitate: N_('浮空'),
  groundbind: N_('缚地'),
  palsy: N_('麻痹'),
  taunt: N_('嘲讽'),
  weaken: N_('虚弱'),
  aspdDown: N_('攻速降低'),
  defDown: N_('防御降低'),
  resDown: N_('法抗降低'),
  resist: N_('抵抗'),
  noHeal: N_('不可治疗'),
  healFree: N_('禁疗'),
  unblockable: N_('不可阻挡'),
  untargetable: N_('不可选中'),
  exile: N_('放逐'),
  liftoff: N_('起飞'),
  selfBound: N_('自缚'),
};

const MOD_LABELS = {
  atkFlat: [N_('攻击'), 'flat'],
  atkPct: [N_('攻击'), 'pct'],
  atkFinal: [N_('最终攻击'), 'flat'],
  atkMul: [N_('攻击倍率'), 'mul'],
  defFlat: [N_('防御'), 'flat'],
  defPct: [N_('防御'), 'pct'],
  defMul: [N_('防御倍率'), 'mul'],
  hpFlat: [N_('生命'), 'flat'],
  hpPct: [N_('生命'), 'pct'],
  hpMul: [N_('生命倍率'), 'mul'],
  resFlat: [N_('法抗'), 'flat'],
  resMul: [N_('法抗倍率'), 'mul'],
  aspd: [N_('攻速'), 'flat'],
  batPct: [N_('攻击间隔'), 'pct'],
  blockCnt: [N_('阻挡'), 'flat'],
  rangeExtend: [N_('攻击范围'), 'flat'],
  defIgnoreFlat: [N_('无视防御'), 'flat'],
  defIgnorePct: [N_('无视防御'), 'pct'],
  resIgnoreFlat: [N_('无视法抗'), 'flat'],
  resIgnorePct: [N_('无视法抗'), 'pct'],
  dodgePhys: [N_('物理闪避'), 'pct'],
  dodgeArts: [N_('法术闪避'), 'pct'],
  spRecoveryFlat: [N_('技力回复'), 'flat'],
  spRecoveryMul: [N_('技力回复倍率'), 'mul'],
  hpRegen: [N_('每秒回血'), 'flat'],
  hpRegenRatio: [N_('每秒回血'), 'pct'],
  moveFlat: [N_('移速'), 'flat'],
  moveMul: [N_('移速倍率'), 'mul'],
  dmgDealtMul: [N_('造成伤害'), 'mul'],
  dmgTakenMul: [N_('受到伤害'), 'mul'],
  physTakenMul: [N_('受物理伤害'), 'mul'],
  artsTakenMul: [N_('受法术伤害'), 'mul'],
  trueTakenMul: [N_('受真实伤害'), 'mul'],
  elemTakenMul: [N_('受元素损伤'), 'mul'],
  elementalTakenMul: [N_('受元素伤害'), 'mul'],
  healingDealtMul: [N_('治疗量'), 'mul'],
  healingTakenMul: [N_('受治疗量'), 'mul'],
  physDealtMul: [N_('物理伤害'), 'mul'],
  artsDealtMul: [N_('法术伤害'), 'mul'],
  taunt: [N_('嘲讽等级'), 'flat'],
  maxTargets: [N_('目标数'), 'flat'],
};

function fmtSigned(n, digits = 0) {
  const v = Number(n) || 0;
  const s = digits > 0 ? v.toFixed(digits) : String(Math.round(v));
  return v > 0 ? `+${s}` : s;
}

function summarizeBuffEffects(buff) {
  const parts = [];
  const stacks = Math.max(1, Number(buff.stacks) || 1);
  if (buff.shield > 0) parts.push(`${t('护盾')} ${Math.round(buff.shield)}`);
  if (buff.shieldHits > 0) parts.push(`${t('抵挡次数')} ${buff.shieldHits}`);
  if (buff.mods && typeof buff.mods === 'object') {
    for (const [k, raw] of Object.entries(buff.mods)) {
      const val = Number(raw);
      if (!Number.isFinite(val)) continue;
      const spec = MOD_LABELS[k];
      if (!spec) continue;
      const [label, kind] = spec;
      if (kind === 'flat') {
        const eff = val * stacks;
        if (Math.abs(eff) > 1e-6) parts.push(`${t(label)} ${fmtSigned(eff, Math.abs(eff) < 10 && !Number.isInteger(eff) ? 1 : 0)}`);
      } else if (kind === 'pct') {
        const eff = val * stacks * 100;
        if (Math.abs(eff) > 0.05) parts.push(`${t(label)} ${fmtSigned(eff)}%`);
      } else if (kind === 'mul') {
        const eff = Math.pow(val, stacks);
        if (Math.abs(eff - 1) > 0.005) parts.push(`${t(label)} ×${eff.toFixed(2)}`);
      }
    }
  }
  if (buff.flags && typeof buff.flags === 'object') {
    for (const [k, on] of Object.entries(buff.flags)) {
      if (on && STATUS_LABELS[k]) parts.push(t(STATUS_LABELS[k]));
    }
  }
  return parts;
}

/** Extract live stats, SP/skill status, active flags, and Buff list from a sim Unit instance. */
export function inspectLiveUnit(battle, unitId, raw) {
  if (!battle || unitId == null) return null;
  const units = Array.isArray(battle.units) ? battle.units : [];
  const u = units.find((x) => x && x.id === unitId) || null;
  if (!u) return null;
  const stats = unitStatsEntry(u, u._s || null);
  const kind = u.side === 'enemy' ? 'enemy' : (u.isToken ? 'token' : 'op');
  const chessRec = kind === 'op' ? (u.def || raw?.chess?.[u.defId] || null) : null;
  const enemyRec = kind === 'enemy' ? (u.def || raw?.enemies?.[u.defId] || null) : null;
  const tokenRec = kind === 'token' ? (u.def || raw?.tokens?.[u.defId] || raw?.backups?.tokens?.[u.defId] || null) : null;
  const name = u.name || chessRec?.name || enemyRec?.name || tokenRec?.name || u.defId || String(u.id);
  const buffs = (Array.isArray(u.buffs) ? u.buffs : []).map((b, i) => {
    const statusKey = b.status || (STATUS_LABELS[b.key] ? b.key : null);
    const title = statusKey && STATUS_LABELS[statusKey] ? t(STATUS_LABELS[statusKey]) : (b.key || `Buff #${i + 1}`);
    const effects = summarizeBuffEffects(b);
    const timeLeft = b.timeLeft === Infinity || !Number.isFinite(b.timeLeft) ? null : Math.max(0, Number(b.timeLeft));
    return {
      key: `${b.key || 'b'}:${i}`,
      title,
      rawKey: b.key || '',
      stacks: Math.max(1, Number(b.stacks) || 1),
      timeLeft,
      effects,
      isStatus: !!statusKey,
    };
  });
  const activeFlags = [];
  if (u._s?.flags) {
    for (const [k, on] of Object.entries(u._s.flags)) {
      if (on && STATUS_LABELS[k]) activeFlags.push({ key: k, label: t(STATUS_LABELS[k]) });
    }
  }
  const items = Array.isArray(u.items) ? u.items.map((it) => (typeof it === 'string' ? it : it?.id)).filter(Boolean) : [];
  const skill = u.skill || null;
  return {
    id: u.id,
    kind,
    defId: u.defId || '',
    ownerId: u.ownerId || null,
    name,
    alive: !!u.alive,
    downed: !!u.downed,
    redeployLeft: Number.isFinite(u.redeployLeft) ? Math.max(0, u.redeployLeft) : 0,
    row: u.row,
    col: u.col,
    dir: u.dir,
    golden: !!(u.golden || chessRec?.isGolden),
    tier: chessRec?.tier || null,
    stats,
    sp: Number.isFinite(u.sp) ? u.sp : null,
    spCost: Number.isFinite(skill?.spCost) ? skill.spCost : (Number.isFinite(u.spCost) ? u.spCost : null),
    skillName: skill?.name || u.def?.skill?.name || null,
    skillActive: !!u.skillActive,
    skillLeft: Number.isFinite(u.skillLeft) ? Math.max(0, u.skillLeft) : 0,
    items,
    buffs,
    activeFlags,
    chessRec,
    enemyRec,
    tokenRec,
  };
}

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

function StatDiff({ label, val, base, lowerBetter = false, suffix = '' }) {
  if (!Number.isFinite(val)) return null;
  const diff = Number.isFinite(base) ? val - base : 0;
  const good = lowerBetter ? diff < -0.005 : diff > 0.005;
  const bad = lowerBetter ? diff > 0.005 : diff < -0.005;
  const fmt = (n) => (Math.abs(n) < 10 && !Number.isInteger(n) ? n.toFixed(2) : Math.round(n).toLocaleString('zh-CN'));
  return html`<div class="rp-stat">
    <span class="rp-stat__k">${label}</span>
    <b class=${cx('rp-stat__v num', good && 'is-good', bad && 'is-bad')}>
      ${fmt(val)}${suffix}
      ${Math.abs(diff) > 0.005 ? html`<small class="rp-stat__d">(${diff > 0 ? '+' : ''}${fmt(diff)})</small>` : null}
    </b>
  </div>`;
}

function UnitInspector({ info, raw, onClose }) {
  if (!info) return null;
  const m = data.get('assets');
  const avatar = info.kind === 'op'
    ? chessAvatarUrl(m, info.chessRec)
    : info.kind === 'enemy'
      ? enemyIconUrl(m, info.defId)
      : tokenAvatarUrl(m, info.defId);
  const st = info.stats || {};
  const hpPct = st.maxHp > 0 ? Math.max(0, Math.min(100, (st.hp / st.maxHp) * 100)) : 0;
  const spPct = info.spCost > 0 && info.sp != null ? Math.max(0, Math.min(100, (info.sp / info.spCost) * 100)) : 0;
  return html`<aside class="rp-inspector" data-testid="replay-inspector" aria-label=${t('单位实时属性')}>
    <header class="rp-inspector__head">
      <div class="rp-inspector__ava">
        <${Img} src=${avatar} fallback=${html`<${Icon} name=${info.kind === 'enemy' ? 'skull' : 'user'} />`} />
      </div>
      <div class="rp-inspector__title">
        <strong>${info.name}${info.golden ? html`<em class="rp-tag is-gold">${t('精锐')}</em>` : null}</strong>
        <span class="rp-inspector__sub">
          ${info.kind === 'enemy' ? t('敌方单位') : info.kind === 'token' ? t('召唤物') : t('我方干员')}
          ${info.downed ? html` · <b class="is-bad">${t('再部署 {s}s', { s: info.redeployLeft.toFixed(1) })}</b>` : !info.alive ? html` · <b class="is-bad">${t('已退场')}</b>` : null}
        </span>
      </div>
      <button type="button" class="rp-inspector__close" onClick=${onClose} aria-label=${t('关闭')}><${Icon} name="close" /></button>
    </header>

    <div class="rp-bar">
      <div class="rp-bar__row"><span>HP</span><b class="num">${Math.round(st.hp || 0)} / ${Math.round(st.maxHp || 0)}</b></div>
      <div class="rp-bar__track"><i class="rp-bar__fill is-hp" style=${`width:${hpPct}%`}></i></div>
    </div>

    ${info.spCost > 0 && info.sp != null ? html`<div class="rp-bar">
      <div class="rp-bar__row">
        <span>${info.skillName ? `${t('技能')} · ${info.skillName}` : 'SP'}</span>
        <b class="num">${info.skillActive ? t('持续中 {s}s', { s: info.skillLeft.toFixed(1) }) : `${Math.floor(info.sp)} / ${info.spCost}`}</b>
      </div>
      <div class="rp-bar__track"><i class=${cx('rp-bar__fill', info.skillActive ? 'is-skill' : 'is-sp')} style=${`width:${info.skillActive ? 100 : spPct}%`}></i></div>
    </div>` : null}

    <div class="rp-stats-grid">
      <${StatDiff} label=${t('最大生命')} val=${st.maxHp} base=${st.base?.maxHp} />
      <${StatDiff} label=${t('攻击')} val=${st.atk} base=${st.base?.atk} />
      <${StatDiff} label=${t('防御')} val=${st.def} base=${st.base?.def} />
      <${StatDiff} label=${t('法抗')} val=${st.res} base=${st.base?.res} />
      <${StatDiff} label=${t('攻击间隔')} val=${st.interval} base=${st.base?.interval} lowerBetter=${true} suffix="s" />
      <${StatDiff} label=${t('阻挡')} val=${st.block} base=${st.base?.block} />
      ${info.kind === 'enemy' ? html`<${StatDiff} label=${t('移速')} val=${st.move} base=${st.base?.move} />` : null}
    </div>

    ${info.items.length ? html`<div class="rp-section">
      <h4>${t('已装备')}</h4>
      <div class="rp-items">
        ${info.items.map((id, i) => {
          const item = raw?.items?.[id];
          return html`<span key=${`${id}:${i}`} class="rp-item-chip" title=${item?.name || id}>
            <${Img} src=${itemIconUrl(m, item)} class="rp-item-chip__ico" fallback=${html`<${Icon} name="shield" />`} />
            <span>${item?.name || id}</span>
          </span>`;
        })}
      </div>
    </div>` : null}

    ${info.activeFlags.length ? html`<div class="rp-section">
      <h4>${t('当前状态')}</h4>
      <div class="rp-flags">
        ${info.activeFlags.map((f) => html`<span key=${f.key} class="rp-flag">${f.label}</span>`)}
      </div>
    </div>` : null}

    <div class="rp-section rp-section--buffs">
      <h4>${t('生效 Buff（{n}）', { n: info.buffs.length })}</h4>
      ${info.buffs.length ? html`<ul class="rp-buffs">
        ${info.buffs.map((b) => html`<li key=${b.key} class=${cx('rp-buff', b.isStatus && 'is-status')}>
          <div class="rp-buff__top">
            <strong title=${b.rawKey}>${b.title}${b.stacks > 1 ? html` <em>×${b.stacks}</em>` : null}</strong>
            <span class="rp-buff__time num">${b.timeLeft == null ? t('常驻') : `${b.timeLeft.toFixed(1)}s`}</span>
          </div>
          ${b.effects.length ? html`<p class="rp-buff__fx">${b.effects.join(' · ')}</p>` : null}
        </li>`)}
      </ul>` : html`<p class="rp-empty">${t('当前无生效 Buff')}</p>`}
    </div>
  </aside>`;
}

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

  const liveUnits = useMemo(() => {
    const b = battleRef.current;
    if (!b || !Array.isArray(b.units)) return [];
    return b.units.filter((u) => u && u.side !== 'enemy' && !u.isToken);
  }, [inspectTick, entry]);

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

      <div class="rp-rounds" role="tablist" aria-label=${t('选择回合')}>
        ${(pkg?.battles || []).map((b, i) => html`<button key=${b.battleId} type="button" role="tab"
            aria-selected=${i === battleIdx ? 'true' : 'false'}
            class=${cx('rp-round', i === battleIdx && 'is-on', b.kind !== 'normal' && `is-${b.kind}`)}
            data-testid=${`replay-round-${i}`}
            title=${`${t('第 {n} 回合', { n: b.round })} · ${t(KIND_LABELS[b.kind] || KIND_LABELS.normal)}`}
            onClick=${() => setBattleIdx(i)}>
          <span>R${b.round}</span>
          ${b.kind === 'unite' ? html`<small>${t('联防')}</small>` : b.kind === 'boss' ? html`<small>BOSS</small>` : b.kind === 'hidden' ? html`<small>${t('隐秘')}</small>` : null}
        </button>`)}
      </div>

      <div class="rp-top__right">
        <${Button} variant="secondary" size="sm" icon="sword" data-testid="replay-to-test-scene" disabled=${!content || !entry} onClick=${onSendTestScene}
          title=${t('将当前回合阵容、盟约与波次导入测试场景')}>${t('送进测试台')}<//>
        <${Button} variant="secondary" size="sm" icon="link" data-testid="replay-share-btn" onClick=${() => setShareOpen(true)}
          title=${t('导出录像文件或复制分享码')}>${t('分享录像')}<//>
      </div>
    </header>

    ${liveUnits.length ? html`<div class="rp-unitbar" aria-label=${t('场上干员快速查看')}>
      ${liveUnits.map((u) => html`<button key=${u.id} type="button" class=${cx('rp-uchip', inspectedId === u.id && 'is-on', !u.alive && 'is-down')}
          data-testid=${`replay-unit-${u.id}`}
          title=${u.name || u.defId}
          onClick=${() => { setInspectedId((prev) => (prev === u.id ? null : u.id)); setInspectTick((n) => n + 1); }}>
        <${UnitThumb} kind="chess" id=${u.defId} golden=${!!u.golden} size="xs" />
        <span>${u.name || u.defId}</span>
      </button>`)}
    </div>` : null}

    <${UnitInspector} info=${inspectedInfo} raw=${content?.sim?.raw} onClose=${() => setInspectedId(null)} />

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
