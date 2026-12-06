// Per-round match timeline capture, SVG analytical charts (bond layers / gold / LP / team share),
// and one-click HTML5 Canvas PNG long-report export.

import { useMemo, useState } from '../../vendor/hooks.module.js';
import { html, MicroLabel } from './components.js';
import { fmtNum } from './gameLogic.js';
import { DIFFICULTY_NAMES } from '../../../shared/constants.js';
import { t } from '../../../shared/i18n.js';

export const MAX_TIMELINE_POINTS = 32;

// ---- in-memory per-match timeline recorder ----------------------------------------------------

let timelineMatchKey = null;
/** @type {Map<number, { round: number, gold: number, layers: number, lp: number, level: number }>} */
const roundSamples = new Map();

export function resetMatchTimeline(matchKey = null) {
  timelineMatchKey = matchKey;
  roundSamples.clear();
}

/**
 * Sample the current round's economy, total bond layers, shop level, and remaining LP.
 * Safe to call repeatedly on `m.public` and `m.private` updates.
 */
export function captureTimelineSample({ pub, priv, myId, matchKey = null }) {
  if (!pub || !Number.isInteger(pub.round) || pub.round < 1 || pub.round > MAX_TIMELINE_POINTS) return;
  if (matchKey && timelineMatchKey && matchKey !== timelineMatchKey) roundSamples.clear();
  if (matchKey) timelineMatchKey = matchKey;

  const round = pub.round;
  const prev = roundSamples.get(round) || { round, gold: 0, layers: 0, lp: 0, level: 1 };
  const me = Array.isArray(pub.players) ? pub.players.find((p) => p && p.playerId === myId) : null;

  let lp = prev.lp;
  if (Number.isFinite(pub.teamLp) && pub.lpShared) lp = Math.max(0, Math.round(pub.teamLp));
  else if (Number.isFinite(me?.lp)) lp = Math.max(0, Math.round(me.lp));

  let gold = prev.gold;
  if (Number.isFinite(priv?.gold)) gold = Math.max(0, Math.round(priv.gold));

  let level = prev.level;
  if (Number.isFinite(priv?.shop?.level)) level = Math.max(1, Math.round(priv.shop.level));

  let layers = prev.layers;
  const bondsSrc = priv?.bonds || me?.bonds;
  if (Array.isArray(bondsSrc)) {
    layers = bondsSrc.reduce((sum, b) => sum + (Number.isFinite(b?.layers) ? Math.max(0, Math.round(b.layers)) : 0), 0);
  } else if (bondsSrc && typeof bondsSrc === 'object') {
    layers = Object.values(bondsSrc).reduce((sum, b) => sum + (Number.isFinite(b?.layers) ? Math.max(0, Math.round(b.layers)) : 0), 0);
  }

  roundSamples.set(round, { round, gold, layers, lp, level });
}

/** Export sorted per-round timeline array with derived per-round LP loss (`leaked`). */
export function buildMatchTimeline() {
  const sorted = [...roundSamples.values()].sort((a, b) => a.round - b.round).slice(0, MAX_TIMELINE_POINTS);
  return sorted.map((pt, i) => {
    const prevLp = i > 0 ? sorted[i - 1].lp : pt.lp;
    return {
      ...pt,
      leaked: Math.max(0, prevLp - pt.lp),
    };
  });
}

/** Normalize a stored or imported timeline array strictly. */
export function normalizeTimeline(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const x of raw.slice(0, MAX_TIMELINE_POINTS)) {
    if (!x || typeof x !== 'object' || !Number.isInteger(x.round) || x.round < 1) continue;
    out.push({
      round: x.round,
      gold: Number.isFinite(x.gold) ? Math.max(0, Math.round(x.gold)) : 0,
      layers: Number.isFinite(x.layers) ? Math.max(0, Math.round(x.layers)) : 0,
      lp: Number.isFinite(x.lp) ? Math.max(0, Math.round(x.lp)) : 0,
      level: Number.isFinite(x.level) ? Math.max(1, Math.min(6, Math.round(x.level))) : 1,
      leaked: Number.isFinite(x.leaked) ? Math.max(0, Math.round(x.leaked)) : 0,
    });
  }
  return out.sort((a, b) => a.round - b.round);
}

// ---- SVG chart component ----------------------------------------------------------------------

const SERIES = [
  { id: 'layers', label: '盟约层数', color: '#5ef2be' },
  { id: 'gold', label: '资金余额', color: '#fbbf24' },
  { id: 'lp', label: '剩余生命', color: '#60d5ff' },
];

function TimelineChart({ timeline }) {
  const [metric, setMetric] = useState('layers');
  const active = SERIES.find((s) => s.id === metric) || SERIES[0];
  const W = 560;
  const H = 190;
  const pad = { top: 20, right: 20, bottom: 28, left: 44 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const { points, maxVal, poly, area } = useMemo(() => {
    const vals = timeline.map((d) => Number(d[metric]) || 0);
    const maxV = Math.max(1, ...vals);
    const n = timeline.length;
    const pts = timeline.map((d, i) => {
      const x = pad.left + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2);
      const y = pad.top + plotH - ((Number(d[metric]) || 0) / maxV) * plotH;
      return { x, y, val: Number(d[metric]) || 0, round: d.round, leaked: d.leaked || 0 };
    });
    const lineStr = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaStr = pts.length
      ? `${pts[0].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} ${lineStr} ${pts[pts.length - 1].x.toFixed(1)},${(pad.top + plotH).toFixed(1)}`
      : '';
    return { points: pts, maxVal: maxV, poly: lineStr, area: areaStr };
  }, [timeline, metric]);

  const yTicks = [0, Math.round(maxVal / 2), maxVal];
  return html`<div class="rchart" data-testid="result-timeline-chart">
    <div class="rchart__head">
      <${MicroLabel} tone="mint">ROUND CURVE // ${t(active.label)}</${MicroLabel}>
      <div class="rchart__tabs" role="group" aria-label=${t('曲线维度')}>
        ${SERIES.map((s) => html`<button key=${s.id} type="button" class=${metric === s.id ? 'is-on' : ''}
          style=${metric === s.id ? `border-color:${s.color};color:${s.color}` : undefined}
          onClick=${() => setMetric(s.id)}>${t(s.label)}</button>`)}
      </div>
    </div>
    <svg class="rchart__svg" viewBox=${`0 0 ${W} ${H}`} role="img" aria-label=${t('整局曲线图')}>
      ${yTicks.map((v, idx) => {
        const y = pad.top + plotH - (v / maxVal) * plotH;
        return html`<g key=${idx}>
          <line x1=${pad.left} y1=${y} x2=${W - pad.right} y2=${y} stroke="rgba(255,255,255,0.1)" stroke-dasharray="3 3" />
          <text x=${pad.left - 8} y=${y + 4} text-anchor="end" fill="#8ea39d" font-size="11">${v}</text>
        </g>`;
      })}
      ${area ? html`<polygon points=${area} fill=${active.color} fill-opacity="0.14" />` : null}
      ${poly ? html`<polyline points=${poly} fill="none" stroke=${active.color} stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />` : null}
      ${points.map((p) => html`<g key=${p.round}>
        <circle cx=${p.x} cy=${p.y} r=${p.leaked > 0 && metric === 'lp' ? 5 : 3.5}
          fill=${p.leaked > 0 && metric === 'lp' ? '#ff6e5a' : active.color} stroke="#0a1215" stroke-width="1.5">
          <title>${`R${p.round}: ${p.val}${p.leaked > 0 ? ` (${t('扣血')} -${p.leaked})` : ''}`}</title>
        </circle>
        <text x=${p.x} y=${H - 8} text-anchor="middle" fill="#9eb3ad" font-size="10">R${p.round}</text>
      </g>`)}
    </svg>
  </div>`;
}

function TeamShareChart({ players }) {
  const totalDmg = players.reduce((s, p) => s + Math.max(0, Number(p.stats?.dmgDealt) || 0), 0);
  const totalBoss = players.reduce((s, p) => s + Math.max(0, Number(p.stats?.bossDamage) || 0), 0);
  if (totalDmg <= 0 && totalBoss <= 0) return null;
  const COLORS = ['#5ef2be', '#60d5ff', '#fbbf24', '#c084fc'];
  return html`<div class="rchart rchart--share" data-testid="result-share-chart">
    <div class="rchart__head"><${MicroLabel} tone="gold">TEAM CONTRIBUTION // ${t('输出占比')}</${MicroLabel}></div>
    <div class="rshare">
      ${players.map((p, i) => {
        const dmg = Math.max(0, Number(p.stats?.dmgDealt) || 0);
        const boss = Math.max(0, Number(p.stats?.bossDamage) || 0);
        const dmgPct = totalDmg > 0 ? (dmg / totalDmg) * 100 : 0;
        const bossPct = totalBoss > 0 ? (boss / totalBoss) * 100 : 0;
        const color = COLORS[i % COLORS.length];
        return html`<div key=${p.playerId} class="rshare__row">
          <div class="rshare__meta">
            <b style=${`color:${color}`}>${p.name}</b>
            <span class="num">${t('总伤害')} ${fmtNum(dmg)} (${dmgPct.toFixed(1)}%)${totalBoss > 0 ? ` · ${t('领袖')} ${fmtNum(boss)} (${bossPct.toFixed(1)}%)` : ''}</span>
          </div>
          <div class="rshare__track"><i style=${`width:${Math.max(2, dmgPct)}%;background:${color}`}></i></div>
        </div>`;
      })}
    </div>
  </div>`;
}

/** Combined analytics section rendered inside ResultView. */
export function MatchAnalyticsSection({ result, timeline = [] }) {
  const cleanTimeline = useMemo(() => normalizeTimeline(timeline), [timeline]);
  const hasTimeline = cleanTimeline.length >= 2;
  const hasTeamShare = Array.isArray(result?.players) && result.players.length > 0 && result.players.some((p) => (p.stats?.dmgDealt || 0) > 0);
  if (!hasTimeline && !hasTeamShare) return null;
  return html`<section class="result__analytics" data-testid="result-analytics">
    <h2 class="brief-h"><span>${t('战报数据分析')}</span><${MicroLabel}>BATTLE ANALYTICS</${MicroLabel}></h2>
    <div class="result__analytics-grid">
      ${hasTimeline ? html`<${TimelineChart} timeline=${cleanTimeline} />` : null}
      ${hasTeamShare ? html`<${TeamShareChart} players=${result.players} />` : null}
    </div>
  </section>`;
}

// ---- Canvas PNG long-report exporter ----------------------------------------------------------

/**
 * Render a stylized tactical match report PNG onto an offscreen canvas and download it.
 * @param {any} r normalized result (from normalizeResult)
 * @param {{ gd?: any, timeline?: any[], version?: string|null }} [opts]
 */
export function exportResultReportPng(r, { gd = null, timeline = [], version = null } = {}) {
  if (typeof document === 'undefined') return false;
  const cleanTimeline = normalizeTimeline(timeline);
  const players = Array.isArray(r?.players) ? r.players : [];
  const W = 960;
  const headerH = 170;
  const cardH = 128;
  const chartH = cleanTimeline.length >= 2 ? 230 : 0;
  const footerH = 54;
  const H = headerH + players.length * (cardH + 14) + (chartH ? chartH + 24 : 0) + footerH + 24;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.scale(dpr, dpr);

  // Background
  ctx.fillStyle = '#090f12';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(94, 242, 190, 0.06)';
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 32) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y < H; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

  // Header band
  const accent = r.victory ? '#2fcfa4' : '#ff5f52';
  ctx.fillStyle = r.victory ? 'rgba(47, 207, 164, 0.14)' : 'rgba(255, 95, 82, 0.14)';
  ctx.fillRect(0, 0, W, headerH);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 8, headerH);

  ctx.fillStyle = '#8fa8a0';
  ctx.font = '600 14px "Noto Sans SC", sans-serif';
  ctx.fillText('STRONGHOLD PROTOCOL // 卫戍协议作战战报', 36, 42);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 44px "Noto Sans SC", sans-serif';
  ctx.fillText(r.victory ? t('模拟完成') : t('模拟失败'), 36, 98);

  const diffName = r.difficulty && DIFFICULTY_NAMES[r.difficulty] ? t(DIFFICULTY_NAMES[r.difficulty]) : (r.difficulty || '');
  const mins = r.durationMs ? Math.round(r.durationMs / 60000) : null;
  const metaLine = [
    diffName,
    `${t('通过回合')} ${r.roundsPassed}${r.lastRound ? `/${r.lastRound}` : ''}`,
    mins ? `${t('耗时')} ${mins} min` : '',
    version || '',
  ].filter(Boolean).join('  ·  ');
  ctx.fillStyle = '#cfe0da';
  ctx.font = '500 18px "Noto Sans SC", sans-serif';
  ctx.fillText(metaLine, 36, 138);

  // Player cards
  let y = headerH + 20;
  for (const p of players) {
    ctx.fillStyle = 'rgba(18, 28, 32, 0.94)';
    ctx.fillRect(32, y, W - 64, cardH);
    ctx.strokeStyle = 'rgba(94, 242, 190, 0.25)';
    ctx.strokeRect(32, y, W - 64, cardH);

    const bandName = p.bandId ? (gd?.band?.(p.bandId)?.name || p.bandId) : '—';
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 22px "Noto Sans SC", sans-serif';
    ctx.fillText(`${p.name}${p.isBot ? ' [AI]' : ''}`, 52, y + 36);

    ctx.fillStyle = '#5ef2be';
    ctx.font = '600 15px "Noto Sans SC", sans-serif';
    ctx.fillText(`${t('策略')}: ${bandName}`, 52, y + 62);

    const lineupText = (p.lineup || []).slice(0, 8).map((u) => {
      const rec = gd?.chess?.(u.id);
      return `${rec?.name || u.id}${u.golden ? '★' : ''}`;
    }).join(' / ') || '—';
    ctx.fillStyle = '#b9ccc6';
    ctx.font = '400 14px "Noto Sans SC", sans-serif';
    ctx.fillText(`${t('阵容')}: ${lineupText.slice(0, 62)}`, 52, y + 88);

    const statsText = [
      `${t('伤害')} ${fmtNum(p.stats?.dmgDealt || 0)}`,
      `${t('击倒')} ${fmtNum(p.stats?.kills || 0)}`,
      p.stats?.bossDamage ? `${t('领袖')} ${fmtNum(p.stats.bossDamage)}` : '',
      `${t('层数')} ${fmtNum(p.stats?.activatedLayers || 0)}`,
      Number.isFinite(p.lp) ? `LP ${p.lp}` : '',
    ].filter(Boolean).join('   |   ');
    ctx.fillStyle = '#fbbf24';
    ctx.font = '600 14px "Noto Sans SC", sans-serif';
    ctx.fillText(statsText, 52, y + 112);

    y += cardH + 14;
  }

  // Timeline chart on canvas
  if (cleanTimeline.length >= 2) {
    y += 8;
    ctx.fillStyle = 'rgba(14, 22, 26, 0.94)';
    ctx.fillRect(32, y, W - 64, chartH);
    ctx.strokeStyle = 'rgba(94, 242, 190, 0.25)';
    ctx.strokeRect(32, y, W - 64, chartH);

    ctx.fillStyle = '#5ef2be';
    ctx.font = '700 15px "Noto Sans SC", sans-serif';
    ctx.fillText(t('整局盟约层数曲线'), 52, y + 28);

    const cx0 = 68;
    const cy0 = y + 48;
    const cw = W - 136;
    const ch = chartH - 82;
    const maxL = Math.max(1, ...cleanTimeline.map((d) => d.layers));
    ctx.strokeStyle = '#5ef2be';
    ctx.lineWidth = 3;
    ctx.beginPath();
    cleanTimeline.forEach((d, i) => {
      const px = cx0 + (i / (cleanTimeline.length - 1)) * cw;
      const py = cy0 + ch - (d.layers / maxL) * ch;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    ctx.fillStyle = '#9eb3ad';
    ctx.font = '12px sans-serif';
    cleanTimeline.forEach((d, i) => {
      const px = cx0 + (i / (cleanTimeline.length - 1)) * cw;
      const py = cy0 + ch - (d.layers / maxL) * ch;
      ctx.fillStyle = d.leaked > 0 ? '#ff6e5a' : '#5ef2be';
      ctx.beginPath();
      ctx.arc(px, py, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#9eb3ad';
      ctx.fillText(`R${d.round}`, px - 10, cy0 + ch + 18);
    });
  }

  // Footer
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  ctx.fillStyle = '#6f857e';
  ctx.font = '400 13px "Noto Sans SC", sans-serif';
  ctx.fillText(`Generated by Stronghold Protocol · ${stamp}`, 36, H - 20);

  // Trigger download
  const dataUrl = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `stronghold-report-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}
