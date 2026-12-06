// Multi-player per-round battle analytics SVG chart with player avatar toggles and vertex hover tooltips.

import { useMemo, useState } from '../../vendor/hooks.module.js';
import { html, MicroLabel } from './components.js';
import { PlayerAvatar } from './gameComponents.js';
import { fmtNum } from './gameLogic.js';
import { t } from '../../../shared/i18n.js';

export const MAX_TIMELINE_POINTS = 32;

export const TIMELINE_METRICS = [
  { id: 'layers', label: '盟约层数', unit: '' },
  { id: 'leaks', label: '漏怪数量', unit: '' },
  { id: 'econ', label: '经济', unit: '' },
  { id: 'dmg', label: '伤害', unit: '' },
  { id: 'taken', label: '承伤', unit: '' },
  { id: 'heal', label: '治疗', unit: '' },
];

const PLAYER_COLORS = ['#5ef2be', '#60d5ff', '#fbbf24', '#f472b6'];

const nonNegInt = (v) => (Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);

/**
 * Normalize a server-recorded or stored multi-player timeline array strictly.
 * Entry shape: `{ round: number, players: { [playerId]: { layers, leaks, econ, dmg, taken, heal } } }`.
 */
export function normalizeTimeline(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const x of raw.slice(0, MAX_TIMELINE_POINTS)) {
    if (!x || typeof x !== 'object' || !Number.isInteger(x.round) || x.round < 1) continue;
    if (!x.players || typeof x.players !== 'object' || Array.isArray(x.players)) continue;
    const players = {};
    let count = 0;
    for (const [pid, m] of Object.entries(x.players)) {
      if (count >= 8 || !pid || !m || typeof m !== 'object') continue;
      players[pid] = {
        layers: nonNegInt(m.layers),
        leaks: nonNegInt(m.leaks),
        econ: nonNegInt(m.econ),
        dmg: nonNegInt(m.dmg),
        taken: nonNegInt(m.taken),
        heal: nonNegInt(m.heal),
      };
      count++;
    }
    if (count > 0) out.push({ round: x.round, players });
  }
  return out;
}

const fmtExact = (v) => Math.round(Number(v) || 0).toLocaleString('en-US');

function MultiPlayerTimelineChart({ timeline, players, myId }) {
  const [metric, setMetric] = useState('layers');
  const [hidden, setHidden] = useState(() => new Set());
  const [hover, setHover] = useState(null);

  const activeMetric = TIMELINE_METRICS.find((m) => m.id === metric) || TIMELINE_METRICS[0];

  const playerList = useMemo(() => {
    const byId = new Map();
    for (const p of players || []) {
      if (p?.playerId) byId.set(p.playerId, p);
    }
    // Include any playerId present in timeline even if missing from result.players
    for (const pt of timeline) {
      for (const pid of Object.keys(pt.players || {})) {
        if (!byId.has(pid)) byId.set(pid, { playerId: pid, name: pid });
      }
    }
    return [...byId.values()].map((p, idx) => ({
      ...p,
      color: PLAYER_COLORS[idx % PLAYER_COLORS.length],
    }));
  }, [players, timeline]);

  const togglePlayer = (pid) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
    setHover(null);
  };

  const W = 880;
  const H = 250;
  const pad = { top: 22, right: 24, bottom: 30, left: 54 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const { series, maxVal, xForIndex } = useMemo(() => {
    const n = timeline.length;
    const xAt = (i) => pad.left + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2);
    const visiblePlayers = playerList.filter((p) => !hidden.has(p.playerId));
    let peak = 0;
    for (const p of visiblePlayers) {
      for (const pt of timeline) {
        const entry = pt.players?.[p.playerId];
        if (!entry) continue;
        const v = Number(entry[metric]) || 0;
        if (v > peak) peak = v;
      }
    }
    const maxV = Math.max(1, peak);
    const lines = visiblePlayers.map((p) => {
      const pts = [];
      for (let i = 0; i < n; i++) {
        const entry = timeline[i].players?.[p.playerId];
        if (!entry) continue;
        const val = Number(entry[metric]) || 0;
        pts.push({
          idx: i,
          round: timeline[i].round,
          val,
          x: xAt(i),
          y: pad.top + plotH - (val / maxV) * plotH,
        });
      }
      const poly = pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
      return { player: p, pts, poly };
    });
    return { series: lines, maxVal: maxV, xForIndex: xAt };
  }, [timeline, playerList, hidden, metric]);

  const yTicks = [0, Math.round(maxVal / 2), maxVal];
  const hoverRoundEntry = hover != null ? timeline[hover.idx] : null;

  return html`<div class="rchart" data-testid="result-timeline-chart">
    <div class="rchart__head">
      <${MicroLabel} tone="mint">ROUND CURVE // ${t('全回合趋势')}</${MicroLabel}>
      <div class="rchart__tabs" role="tablist">
        ${TIMELINE_METRICS.map((m) => html`<button
          key=${m.id}
          type="button"
          role="tab"
          aria-selected=${metric === m.id}
          class=${metric === m.id ? 'is-on' : ''}
          onClick=${() => { setMetric(m.id); setHover(null); }}
        >${t(m.label)}</button>`)}
      </div>
    </div>

    <div class="rchart__stage" onMouseLeave=${() => setHover(null)}>
      <svg viewBox=${`0 0 ${W} ${H}`} class="rchart__svg" role="img" aria-label=${t(activeMetric.label)}>
        ${yTicks.map((v, i) => {
          const y = pad.top + plotH - (v / maxVal) * plotH;
          return html`<g key=${i}>
            <line x1=${pad.left} y1=${y} x2=${W - pad.right} y2=${y} stroke="rgba(255,255,255,0.08)" stroke-dasharray="3,4" />
            <text x=${pad.left - 8} y=${y + 4} text-anchor="end" font-size="11" fill="#8b9c96">${fmtNum(v)}</text>
          </g>`;
        })}

        ${hover ? html`<line
          x1=${hover.x} y1=${pad.top} x2=${hover.x} y2=${pad.top + plotH}
          stroke="rgba(255,255,255,0.22)" stroke-dasharray="3,3"
        />` : null}

        ${series.map(({ player, pts, poly }) => html`<g key=${player.playerId}>
          ${pts.length > 1 ? html`<polyline
            fill="none"
            stroke=${player.color}
            stroke-width="2.4"
            stroke-linejoin="round"
            stroke-linecap="round"
            points=${poly}
          />` : null}
          ${pts.map((pt) => {
            const isHot = hover && hover.playerId === player.playerId && hover.idx === pt.idx;
            return html`<g key=${`${player.playerId}-${pt.idx}`}>
              <circle
                cx=${pt.x}
                cy=${pt.y}
                r=${isHot ? 6 : 3.8}
                fill=${player.color}
                stroke="#0b1216"
                stroke-width=${isHot ? 2.2 : 1.4}
                class="rchart__dot"
              />
              <circle
                cx=${pt.x}
                cy=${pt.y}
                r="11"
                fill="transparent"
                class="rchart__hit"
                tabindex="0"
                onMouseEnter=${() => setHover({ playerId: player.playerId, idx: pt.idx, x: pt.x, y: pt.y, round: pt.round })}
                onFocus=${() => setHover({ playerId: player.playerId, idx: pt.idx, x: pt.x, y: pt.y, round: pt.round })}
                onBlur=${() => setHover(null)}
              />
            </g>`;
          })}
        </g>`)}

        ${timeline.map((pt, i) => {
          const showLabel = timeline.length <= 16 || i === 0 || i === timeline.length - 1 || i % 2 === 0;
          if (!showLabel) return null;
          return html`<text
            key=${`${pt.round}-${i}`}
            x=${xForIndex(i)}
            y=${H - 8}
            text-anchor="middle"
            font-size="11"
            fill="#8b9c96"
          >R${pt.round}</text>`;
        })}
      </svg>

      ${hover && hoverRoundEntry ? html`<div
        class=${`rchart__tooltip ${hover.x > W * 0.68 ? 'is-left' : ''}`}
        style=${`left:${(hover.x / W) * 100}%;top:${(hover.y / H) * 100}%`}
        data-testid="rchart-tooltip"
      >
        <div class="rchart__tt-head">
          <b>R${hover.round}</b>
          <span>${t(activeMetric.label)}</span>
        </div>
        ${series.map(({ player }) => {
          const entry = hoverRoundEntry.players?.[player.playerId];
          if (!entry) return null;
          const isFocus = player.playerId === hover.playerId;
          return html`<div key=${player.playerId} class=${`rchart__tt-row ${isFocus ? 'is-focus' : ''}`}>
            <i class="rchart__tt-dot" style=${`background:${player.color}`}></i>
            <span class="rchart__tt-name">${player.name}</span>
            <b class="rchart__tt-val num">${fmtExact(entry[metric])}</b>
          </div>`;
        })}
      </div>` : null}
    </div>

    ${playerList.length ? html`<div class="rchart__players" data-testid="rchart-player-toggles">
      ${playerList.map((p) => {
        const isOff = hidden.has(p.playerId);
        return html`<button
          key=${p.playerId}
          type="button"
          class=${`rchart__player ${isOff ? 'is-off' : ''}`}
          aria-pressed=${!isOff}
          style=${`--p-color:${p.color}`}
          onClick=${() => togglePlayer(p.playerId)}
          title=${isOff ? t('点击显示该玩家曲线') : t('点击隐藏该玩家曲线')}
        >
          <span class="rchart__swatch" style=${`background:${p.color}`}></span>
          <span class="rchart__avatar"><${PlayerAvatar} player=${p} self=${p.playerId === myId} /></span>
          <span class="rchart__pname">${p.name}</span>
        </button>`;
      })}
    </div>` : null}
  </div>`;
}

/**
 * Full-width analytics section embedded inside ResultView.
 */
export function MatchAnalyticsSection({ result, timeline = [], myId = null }) {
  const cleanTimeline = useMemo(() => normalizeTimeline(timeline), [timeline]);
  if (!cleanTimeline.length) return null;

  return html`<section class="result__analytics" data-testid="result-analytics">
    <h2 class="brief-h"><span>${t('战报数据分析')}</span><${MicroLabel}>BATTLE ANALYTICS</${MicroLabel}></h2>
    <div class="result__analytics-grid">
      <${MultiPlayerTimelineChart} timeline=${cleanTimeline} players=${result?.players || []} myId=${myId} />
    </div>
  </section>`;
}
