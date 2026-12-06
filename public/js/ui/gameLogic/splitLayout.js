// ui/gameLogic/splitLayout.js — pure customizable layout presets, track resizing, handle geometry,
// per-pane HUD scale calculation, and localStorage preference sanitization for split-screen mode.
// Re-exported from ../gameLogic.js.

import { clamp, isObj } from './shared.js';

export const SPLIT_LAYOUT_VERSION = 1;
export const SPLIT_LAYOUT_PREF_KEY = 'splitLayout';

const WEIGHT_EPS = 1e-3;

function evenWeights(n) {
  const len = Math.max(1, Math.trunc(Number(n) || 1));
  return Array.from({ length: len }, () => 1 / len);
}

/** Minimum fractional size allowed for a single track when resizing. */
export function minTrackFrac(trackCount) {
  const n = Math.max(1, Math.trunc(Number(trackCount) || 1));
  if (n <= 1) return 1;
  if (n === 2) return 0.2;
  if (n === 3) return 0.16;
  return Math.min(0.14, 0.7 / n);
}

/**
 * Normalize a weight array of length `len` so all entries are >= `minTrackFrac(len)` and sum to 1.
 * Falls back to `fallback` (or equal weights) when invalid.
 * @param {any} raw
 * @param {number} len
 * @param {number[]} [fallback]
 * @returns {number[]}
 */
export function normalizeTrackWeights(raw, len, fallback = null) {
  const n = Math.max(1, Math.trunc(Number(len) || 1));
  if (n === 1) return [1];
  const base = Array.isArray(fallback) && fallback.length === n ? fallback : evenWeights(n);
  if (!Array.isArray(raw) || raw.length !== n) return [...base];
  const nums = raw.map((v) => Number(v));
  if (nums.some((v) => !Number.isFinite(v) || v <= 0)) return [...base];
  const total = nums.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return [...base];
  const minF = minTrackFrac(n);
  let w = nums.map((v) => v / total);
  // Iteratively clamp tracks below minF and redistribute slack from larger tracks.
  for (let pass = 0; pass < n + 1; pass++) {
    let deficit = 0;
    let slack = 0;
    for (let i = 0; i < n; i++) {
      if (w[i] < minF) deficit += minF - w[i];
      else slack += w[i] - minF;
    }
    if (deficit <= 1e-9) break;
    if (slack <= 1e-9) return evenWeights(n);
    for (let i = 0; i < n; i++) {
      if (w[i] < minF) w[i] = minF;
      else w[i] -= ((w[i] - minF) / slack) * deficit;
    }
  }
  const sum = w.reduce((a, b) => a + b, 0);
  return sum > 0 ? w.map((v) => v / sum) : [...base];
}

function mkPreset({ id, label, cols, rows, slots, defaultColWeights = null, defaultRowWeights = null }) {
  const normSlots = slots.map(([c0, c1, r0, r1]) => Object.freeze({ c0, c1, r0, r1 }));
  return Object.freeze({
    id,
    label,
    cols,
    rows,
    defaultColWeights: Object.freeze(normalizeTrackWeights(defaultColWeights, cols)),
    defaultRowWeights: Object.freeze(normalizeTrackWeights(defaultRowWeights, rows)),
    slots: Object.freeze(normSlots),
  });
}

/**
 * Built-in split-screen layout presets keyed by active pane count (2..8).
 * Index 0 for each count matches the historical default layout of `splitGridMetrics(count)`.
 */
export const SPLIT_LAYOUT_PRESETS = Object.freeze({
  2: Object.freeze([
    mkPreset({ id: 'cols', label: '左右并排', cols: 2, rows: 1, slots: [[0, 1, 0, 1], [1, 2, 0, 1]] }),
    mkPreset({ id: 'rows', label: '上下堆叠', cols: 1, rows: 2, slots: [[0, 1, 0, 1], [0, 1, 1, 2]] }),
  ]),
  3: Object.freeze([
    mkPreset({ id: 'main-left', label: '左主右二', cols: 2, rows: 2, slots: [[0, 1, 0, 2], [1, 2, 0, 1], [1, 2, 1, 2]] }),
    mkPreset({ id: 'main-right', label: '左二右主', cols: 2, rows: 2, slots: [[1, 2, 0, 2], [0, 1, 0, 1], [0, 1, 1, 2]] }),
    mkPreset({ id: 'main-top', label: '上主下二', cols: 2, rows: 2, slots: [[0, 2, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2]] }),
    mkPreset({ id: 'cols', label: '三列并排', cols: 3, rows: 1, slots: [[0, 1, 0, 1], [1, 2, 0, 1], [2, 3, 0, 1]] }),
  ]),
  4: Object.freeze([
    mkPreset({ id: 'grid', label: '田字格', cols: 2, rows: 2, slots: [[0, 1, 0, 1], [1, 2, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2]] }),
    mkPreset({ id: 'main-left', label: '左主右三', cols: 2, rows: 3, defaultColWeights: [0.6, 0.4], slots: [[0, 1, 0, 3], [1, 2, 0, 1], [1, 2, 1, 2], [1, 2, 2, 3]] }),
    mkPreset({ id: 'main-top', label: '上主下三', cols: 3, rows: 2, defaultRowWeights: [0.6, 0.4], slots: [[0, 3, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2], [2, 3, 1, 2]] }),
  ]),
  5: Object.freeze([
    mkPreset({ id: 'main-left', label: '左主右四', cols: 3, rows: 2, slots: [[0, 1, 0, 2], [1, 2, 0, 1], [2, 3, 0, 1], [1, 2, 1, 2], [2, 3, 1, 2]] }),
    mkPreset({ id: 'main-right', label: '左四右主', cols: 3, rows: 2, slots: [[2, 3, 0, 2], [0, 1, 0, 1], [1, 2, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2]] }),
    mkPreset({ id: 'main-top', label: '上主下四', cols: 4, rows: 2, defaultRowWeights: [0.58, 0.42], slots: [[0, 4, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2], [2, 3, 1, 2], [3, 4, 1, 2]] }),
  ]),
  6: Object.freeze([
    mkPreset({ id: 'grid', label: '3×2 网格', cols: 3, rows: 2, slots: [[0, 1, 0, 1], [1, 2, 0, 1], [2, 3, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2], [2, 3, 1, 2]] }),
    mkPreset({ id: 'grid-2x3', label: '2×3 网格', cols: 2, rows: 3, slots: [[0, 1, 0, 1], [1, 2, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2], [0, 1, 2, 3], [1, 2, 2, 3]] }),
    mkPreset({ id: 'top-2-bot-4', label: '上二下四', cols: 4, rows: 2, defaultRowWeights: [0.56, 0.44], slots: [[0, 2, 0, 1], [2, 4, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2], [2, 3, 1, 2], [3, 4, 1, 2]] }),
  ]),
  7: Object.freeze([
    mkPreset({ id: 'main-left', label: '左主右六', cols: 4, rows: 2, slots: [[0, 1, 0, 2], [1, 2, 0, 1], [2, 3, 0, 1], [3, 4, 0, 1], [1, 2, 1, 2], [2, 3, 1, 2], [3, 4, 1, 2]] }),
    mkPreset({ id: 'main-right', label: '左六右主', cols: 4, rows: 2, slots: [[3, 4, 0, 2], [0, 1, 0, 1], [1, 2, 0, 1], [2, 3, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2], [2, 3, 1, 2]] }),
  ]),
  8: Object.freeze([
    mkPreset({ id: 'grid', label: '4×2 网格', cols: 4, rows: 2, slots: [[0, 1, 0, 1], [1, 2, 0, 1], [2, 3, 0, 1], [3, 4, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2], [2, 3, 1, 2], [3, 4, 1, 2]] }),
    mkPreset({ id: 'grid-2x4', label: '2×4 网格', cols: 2, rows: 4, slots: [[0, 1, 0, 1], [1, 2, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2], [0, 1, 2, 3], [1, 2, 2, 3], [0, 1, 3, 4], [1, 2, 3, 4]] }),
  ]),
});

/** Return the list of presets for `count` panes (clamped to 2..8). */
export function splitLayoutPresets(count) {
  const n = clamp(Math.trunc(Number(count) || 2), 2, 8);
  return SPLIT_LAYOUT_PRESETS[n] || SPLIT_LAYOUT_PRESETS[2];
}

/** Return the default saved entry `{ preset, colWeights, rowWeights }` for `count` panes. */
export function defaultSplitLayout(count) {
  const p = splitLayoutPresets(count)[0];
  return {
    preset: p.id,
    colWeights: [...p.defaultColWeights],
    rowWeights: [...p.defaultRowWeights],
  };
}

function findPreset(count, presetId) {
  const list = splitLayoutPresets(count);
  return list.find((p) => p.id === presetId) || list[0];
}

function weightsEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > WEIGHT_EPS) return false;
  }
  return true;
}

/**
 * Sanitize persisted split-layout preferences from `localStorage`.
 * @param {any} raw
 * @returns {{ v: number, byCount: Record<string, { preset: string, colWeights: number[], rowWeights: number[] }> }}
 */
export function sanitizeSplitLayoutPrefs(raw) {
  const byCount = {};
  const src = isObj(raw) && isObj(raw.byCount) ? raw.byCount : null;
  if (src) {
    for (let n = 2; n <= 8; n++) {
      const entry = src[String(n)];
      if (!isObj(entry)) continue;
      const preset = findPreset(n, entry.preset);
      const colWeights = normalizeTrackWeights(entry.colWeights, preset.cols, [...preset.defaultColWeights]);
      const rowWeights = normalizeTrackWeights(entry.rowWeights, preset.rows, [...preset.defaultRowWeights]);
      byCount[String(n)] = { preset: preset.id, colWeights, rowWeights };
    }
  }
  return { v: SPLIT_LAYOUT_VERSION, byCount };
}

/**
 * Compute dynamic `--split-pane-k` HUD scale from a pane's normalized width & height share in the split grid.
 * @param {number} wFrac (0..1]
 * @param {number} hFrac (0..1]
 */
export function computePaneScale(wFrac, hFrac) {
  const w = clamp(Number(wFrac) || 0.25, 0.1, 1);
  const h = clamp(Number(hFrac) || 0.25, 0.1, 1);
  const byArea = 0.18 + 0.78 * Math.sqrt(w * h);
  const byMinEdge = 0.32 + 1.15 * Math.min(w, h);
  return Math.round(clamp(Math.min(byArea, byMinEdge), 0.42, 0.84) * 1000) / 1000;
}

function prefixSums(weights) {
  const out = [0];
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i];
    out.push(acc);
  }
  out[out.length - 1] = 1;
  return out;
}

/**
 * Compute visible draggable divider segments between adjacent grid tracks without crossing spanning panes.
 * Coordinates are normalized in `[0, 1]`.
 * @param {readonly { c0: number, c1: number, r0: number, r1: number }[]} slots
 * @param {number[]} colWeights
 * @param {number[]} rowWeights
 */
export function computeSplitHandles(slots, colWeights, rowWeights) {
  const cols = colWeights.length;
  const rows = rowWeights.length;
  const cx = prefixSums(colWeights);
  const ry = prefixSums(rowWeights);
  const handles = [];

  // Vertical column dividers at column boundary c ∈ [1..cols-1]
  for (let c = 1; c < cols; c++) {
    let segStart = -1;
    let segIdx = 0;
    for (let r = 0; r <= rows; r++) {
      const blocked = r === rows || slots.some((s) => s.c0 < c && s.c1 > c && s.r0 <= r && s.r1 > r);
      if (!blocked && segStart < 0) {
        segStart = r;
      } else if (blocked && segStart >= 0) {
        handles.push({
          id: `col-${c}-${segIdx++}`,
          axis: 'col',
          index: c,
          pos: cx[c],
          start: ry[segStart],
          end: ry[r],
        });
        segStart = -1;
      }
    }
  }

  // Horizontal row dividers at row boundary r ∈ [1..rows-1]
  for (let r = 1; r < rows; r++) {
    let segStart = -1;
    let segIdx = 0;
    for (let c = 0; c <= cols; c++) {
      const blocked = c === cols || slots.some((s) => s.r0 < r && s.r1 > r && s.c0 <= c && s.c1 > c);
      if (!blocked && segStart < 0) {
        segStart = c;
      } else if (blocked && segStart >= 0) {
        handles.push({
          id: `row-${r}-${segIdx++}`,
          axis: 'row',
          index: r,
          pos: ry[r],
          start: cx[segStart],
          end: cx[c],
        });
        segStart = -1;
      }
    }
  }

  return handles;
}

/**
 * Resize the pair of adjacent tracks `(index - 1, index)` by `deltaFrac`, keeping their combined share fixed
 * and respecting `minTrackFrac(weights.length)`.
 * @param {number[]} weights
 * @param {number} index Boundary index `1..weights.length - 1`
 * @param {number} deltaFrac Change applied to track `index - 1` (subtracted from track `index`)
 * @returns {number[]}
 */
export function resizeSplitTrack(weights, index, deltaFrac) {
  if (!Array.isArray(weights) || weights.length < 2) return Array.isArray(weights) ? [...weights] : [1];
  const n = weights.length;
  const idx = Math.trunc(Number(index));
  if (idx < 1 || idx >= n) return normalizeTrackWeights(weights, n);
  const base = normalizeTrackWeights(weights, n);
  const delta = Number(deltaFrac);
  if (!Number.isFinite(delta) || delta === 0) return base;

  const minF = minTrackFrac(n);
  const pairSum = base[idx - 1] + base[idx];
  const lo = Math.min(minF, pairSum / 2);
  const hi = Math.max(lo, pairSum - lo);
  const nextPrev = clamp(base[idx - 1] + delta, lo, hi);
  const nextCurr = pairSum - nextPrev;

  const out = [...base];
  out[idx - 1] = nextPrev;
  out[idx] = nextCurr;
  return out;
}

function formatFr(weights) {
  return weights.map((w) => `minmax(0, ${(w * 100).toFixed(3)}fr)`).join(' ');
}

/**
 * Resolve the complete layout descriptor for `count` active split panes given persisted `prefs`.
 * @param {number} count
 * @param {{ v?: number, byCount?: Record<string, any> }|null} [prefs]
 */
export function resolveSplitLayout(count, prefs = null) {
  const n = clamp(Math.trunc(Number(count) || 2), 2, 8);
  const presets = splitLayoutPresets(n);
  const defPreset = presets[0];
  const saved = isObj(prefs?.byCount?.[String(n)]) ? prefs.byCount[String(n)] : null;
  const preset = saved ? findPreset(n, saved.preset) : defPreset;
  const colWeights = saved
    ? normalizeTrackWeights(saved.colWeights, preset.cols, [...preset.defaultColWeights])
    : [...preset.defaultColWeights];
  const rowWeights = saved
    ? normalizeTrackWeights(saved.rowWeights, preset.rows, [...preset.defaultRowWeights])
    : [...preset.defaultRowWeights];

  const cx = prefixSums(colWeights);
  const ry = prefixSums(rowWeights);
  const slots = preset.slots.map((s) => {
    const wFrac = Math.max(0.05, cx[s.c1] - cx[s.c0]);
    const hFrac = Math.max(0.05, ry[s.r1] - ry[s.r0]);
    return {
      c0: s.c0,
      c1: s.c1,
      r0: s.r0,
      r1: s.r1,
      gridArea: `${s.r0 + 1} / ${s.c0 + 1} / ${s.r1 + 1} / ${s.c1 + 1}`,
      wFrac,
      hFrac,
      scale: computePaneScale(wFrac, hFrac),
    };
  });

  const isDefault = preset.id === defPreset.id
    && weightsEqual(colWeights, [...defPreset.defaultColWeights])
    && weightsEqual(rowWeights, [...defPreset.defaultRowWeights]);

  return {
    count: n,
    presetId: preset.id,
    presetLabel: preset.label,
    isDefault,
    cols: preset.cols,
    rows: preset.rows,
    colWeights,
    rowWeights,
    gridTemplateColumns: formatFr(colWeights),
    gridTemplateRows: formatFr(rowWeights),
    slots,
    handles: computeSplitHandles(preset.slots, colWeights, rowWeights),
  };
}

/**
 * Immutably update `prefs` for a given pane `count` (switch preset or update weights).
 */
export function updateSplitLayoutPref(prefs, count, patch) {
  const clean = sanitizeSplitLayoutPrefs(prefs);
  const n = clamp(Math.trunc(Number(count) || 2), 2, 8);
  const key = String(n);
  const cur = clean.byCount[key] || defaultSplitLayout(n);
  const nextPreset = patch && typeof patch.preset === 'string'
    ? findPreset(n, patch.preset)
    : findPreset(n, cur.preset);
  const switching = nextPreset.id !== cur.preset;
  const colWeights = patch?.colWeights
    ? normalizeTrackWeights(patch.colWeights, nextPreset.cols, [...nextPreset.defaultColWeights])
    : (switching ? [...nextPreset.defaultColWeights] : normalizeTrackWeights(cur.colWeights, nextPreset.cols, [...nextPreset.defaultColWeights]));
  const rowWeights = patch?.rowWeights
    ? normalizeTrackWeights(patch.rowWeights, nextPreset.rows, [...nextPreset.defaultRowWeights])
    : (switching ? [...nextPreset.defaultRowWeights] : normalizeTrackWeights(cur.rowWeights, nextPreset.rows, [...nextPreset.defaultRowWeights]));
  return {
    v: SPLIT_LAYOUT_VERSION,
    byCount: {
      ...clean.byCount,
      [key]: { preset: nextPreset.id, colWeights, rowWeights },
    },
  };
}

/** Immutably reset `prefs` for a given pane `count` back to default. */
export function resetSplitLayoutPref(prefs, count) {
  const clean = sanitizeSplitLayoutPrefs(prefs);
  const n = clamp(Math.trunc(Number(count) || 2), 2, 8);
  const nextByCount = { ...clean.byCount };
  delete nextByCount[String(n)];
  return { v: SPLIT_LAYOUT_VERSION, byCount: nextByCount };
}
