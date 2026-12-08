// Shared real-time unit stats & Buff inspector panel (used in both Battle Replay and live combat).

import { useEffect, useRef, useState } from '../../vendor/hooks.module.js';
import { html, Icon } from './components.js';
import { DetailPanel } from './detailPanel.js';
import { Img, OperatorImage, TokenAvatar } from './gameComponents.js';
import { data } from '../data.js';
import { enemyIconUrl, itemIconUrl } from './assetUrls.js';
import { t } from '../../../shared/i18n.js';

const cx = (...p) => p.flat().filter(Boolean).join(' ');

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

/**
 * Real-time unit inspector panel with HP/SP meters, live stat diffs, items, active status flags, and attributed Buffs.
 * @param {{ info: any, raw?: any, chess?: any, ownerId?: string|null, skin?: string|null, onClose: () => void, side?: 'left'|'right', onSwitchMode?: (() => void)|null, switchLabel?: string, className?: string }} props
 */
export function LiveUnitInspector({ info, raw = null, chess = null, ownerId = null, skin = null, onClose, side = 'right', onSwitchMode = null, switchLabel = null, className = '' }) {
  if (!info) return null;
  const m = data.get('assets');
  const chessMap = raw?.chess || data.get('chess') || {};
  const itemMap = raw?.items || data.get('items') || {};
  const chessRec = info.kind === 'op' ? (chess || chessMap[info.defId] || (info.charId ? { charId: info.charId, isGolden: info.golden } : null)) : null;
  const resolvedOwnerId = ownerId ?? info.ownerId ?? undefined;
  const resolvedSkin = skin ?? info.skin ?? null;
  const st = info.stats || {};
  const hpPct = st.maxHp > 0 ? Math.max(0, Math.min(100, (st.hp / st.maxHp) * 100)) : 0;
  const spPct = info.spCost > 0 && info.sp != null ? Math.max(0, Math.min(100, (info.sp / info.spCost) * 100)) : 0;

  return html`<aside
    class=${cx('rp-inspector', side === 'left' && 'rp-inspector--left', className)}
    data-testid="replay-inspector"
    aria-label=${t('单位实时属性')}
  >
    <header class="rp-inspector__head">
      <div class="rp-inspector__ava">
        ${info.kind === 'op'
          ? html`<${OperatorImage} m=${m} chess=${chessRec} ownerId=${resolvedOwnerId} skin=${resolvedSkin} fallback=${html`<${Icon} name="user" />`} />`
          : info.kind === 'token'
            ? html`<${TokenAvatar} m=${m} tokenId=${info.defId} ownerId=${resolvedOwnerId ?? null} skin=${resolvedSkin} fallback=${html`<${Icon} name="user" />`} />`
            : html`<${Img} src=${enemyIconUrl(m, info.defId)} fallback=${html`<${Icon} name="skull" />`} />`}
      </div>
      <div class="rp-inspector__title">
        <strong>${info.name}${info.golden ? html`<em class="rp-tag is-gold">${t('精锐')}</em>` : null}</strong>
        <span class="rp-inspector__sub">
          ${info.kind === 'enemy' ? t('敌方单位') : info.kind === 'token' ? t('召唤物') : t('我方干员')}
          ${info.downed ? html` · <b class="is-bad">${t('再部署 {s}s', { s: info.redeployLeft.toFixed(1) })}</b>` : !info.alive ? html` · <b class="is-bad">${t('已退场')}</b>` : null}
        </span>
      </div>
      ${onSwitchMode ? html`<button type="button" class="rp-inspector__switch" data-testid="inspector-switch-classic" onClick=${onSwitchMode} title=${t('切换至经典详情面板')}>
        ${switchLabel || t('经典详情')}
      </button>` : null}
      <button type="button" class="rp-inspector__close" onClick=${onClose} aria-label=${t('关闭')}><${Icon} name="close" /></button>
    </header>

    <div class="rp-meter">
      <div class="rp-meter__row"><span>HP</span><b class="num">${Math.round(st.hp || 0)} / ${Math.round(st.maxHp || 0)}</b></div>
      <div class="rp-meter__track"><i class="rp-meter__fill is-hp" style=${`width:${hpPct}%`}></i></div>
    </div>

    ${info.spCost > 0 && info.sp != null ? html`<div class="rp-meter">
      <div class="rp-meter__row">
        <span>${info.skillName ? `${t('技能')} · ${info.skillName}` : 'SP'}</span>
        <b class="num">${info.skillActive ? t('持续中 {s}s', { s: info.skillLeft.toFixed(1) }) : `${Math.floor(info.sp)} / ${info.spCost}`}</b>
      </div>
      <div class="rp-meter__track"><i class=${cx('rp-meter__fill', info.skillActive ? 'is-skill' : 'is-sp')} style=${`width:${info.skillActive ? 100 : spPct}%`}></i></div>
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
          const item = itemMap[id];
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

/**
 * Unified unit detail host shared by live matches (`game.js`) and Test Scene (`testScene.js`).
 * - When `getInspect` is null (prep/editing or non-unit targets), always renders classic `<DetailPanel>`.
 * - When `getInspect` is provided (combat unit), defaults to classic `<DetailPanel>` and provides a
 *   1-click toggle to `<LiveUnitInspector>` (with 4 Hz polling while in live mode) and back.
 */
export function UnitDetailHost({ detail, getInspect = null, raw = null, side = 'left', onClose, ...detailProps }) {
  const [mode, setMode] = useState('classic');
  const [liveInfo, setLiveInfo] = useState(null);
  const getInspectRef = useRef(getInspect);
  getInspectRef.current = getInspect;
  const hasLive = Boolean(detail && typeof getInspect === 'function');
  const inspectKey = hasLive ? `${detail.type}:${detail.unitId ?? detail.piece?.uid ?? ''}` : '';

  useEffect(() => {
    if (!hasLive) setMode('classic');
  }, [hasLive]);

  useEffect(() => {
    if (!hasLive || mode !== 'live') {
      setLiveInfo(null);
      return;
    }
    let cancelled = false;
    const sample = () => {
      if (cancelled) return;
      try {
        setLiveInfo(getInspectRef.current?.() || null);
      } catch {
        setLiveInfo(null);
      }
    };
    sample();
    const quick = setTimeout(sample, 45);
    const timer = setInterval(sample, 250);
    return () => {
      cancelled = true;
      clearTimeout(quick);
      clearInterval(timer);
    };
  }, [hasLive, inspectKey, mode]);

  if (!detail) return null;
  if (hasLive && mode === 'live' && liveInfo) {
    return html`<${LiveUnitInspector}
      info=${liveInfo}
      raw=${raw}
      chess=${detail?.chess || null}
      ownerId=${detail?.ownerId ?? null}
      skin=${detail?.skin ?? null}
      side=${side}
      className="rp-inspector--game"
      onClose=${onClose}
      onSwitchMode=${() => setMode('classic')}
    />`;
  }
  return html`<${DetailPanel}
    detail=${detail}
    side=${side}
    onClose=${onClose}
    onSwitchLive=${hasLive ? () => setMode('live') : null}
    ...${detailProps}
  />`;
}

