// Shop pool odds & remaining-copies tracker (pure calculation + floating helper panel).
// Reads authoritative shared pool counts from m.public (pool / poolCaps) when available,
// falling back to local public/private/peek estimation otherwise.

import { useMemo, useState } from '../../vendor/hooks.module.js';
import { html, Icon } from './components.js';
import { UnitThumb } from './gameComponents.js';
import { diyPicks, ownDiyRecord } from './gameLogic/diy.js';
import { data } from '../data.js';
import { useStore } from '../store.js';
import { t } from '../../../shared/i18n.js';

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
const DEFAULT_POOL_COPIES = Object.freeze({ 1: 12, 2: 12, 3: 10, 4: 8, 5: 6, 6: 4 });

function baseChessIdOf(id, chessMap) {
  if (typeof id !== 'string' || !id) return null;
  const rec = chessMap?.[id];
  if (rec?.baseId) return rec.baseId;
  return id.endsWith('_b') ? `${id.slice(0, -2)}_a` : id;
}

/**
 * Compute per-tier shop roll odds and per-operator remaining copies in the shared pool + this player's active 自选 stock.
 * When `pool` (server m.public.pool) and `diyPool` (server m.private.diyPool) are provided, uses authoritative server
 * remaining counts directly.
 * @param {{ chessMap: Record<string, any>, backups?: any, config?: any, banned?: string[], shopLevel?: number, shopSlots?: number, isCoop?: boolean, priv?: any, peekOps?: Record<string, any[]>, pool?: Record<string, number> | null, poolCaps?: Record<string, number> | null, diyPool?: Record<string, number> | null, diyPoolCaps?: Record<string, number> | null }} params
 */
export function computePoolOdds({
  chessMap = {},
  backups = null,
  config = null,
  banned = [],
  shopLevel = 1,
  shopSlots = 5,
  isCoop = false,
  priv = null,
  peekOps = null,
  pool = null,
  poolCaps = null,
  diyPool = null,
  diyPoolCaps = null,
} = {}) {
  const hasServerPool = !!(pool && typeof pool === 'object' && !Array.isArray(pool));
  const hasServerDiyPool = !!(diyPool && typeof diyPool === 'object' && !Array.isArray(diyPool));
  const banSet = new Set(Array.isArray(banned) ? banned : []);
  const copiesTable = config?.economy?.poolCopies || DEFAULT_POOL_COPIES;
  const mult = isCoop ? 2 : 1;
  const level = Math.max(1, Math.min(6, Math.trunc(Number(shopLevel) || 1)));
  const slots = Math.max(1, Math.min(8, Math.trunc(Number(shopSlots) || 5)));

  // Fallback estimation when server pool snapshot is unavailable.
  const taken = new Map();
  const ownTaken = new Map();
  if (!hasServerPool || !hasServerDiyPool) {
    const addTaken = (map, id, golden) => {
      const baseId = baseChessIdOf(id, chessMap);
      if (!baseId) return;
      const cost = golden ? 3 : 1;
      map.set(baseId, (map.get(baseId) || 0) + cost);
    };
    const scanOwn = (list) => {
      for (const p of Array.isArray(list) ? list : []) {
        if (!p || p.kind === 'item' || p.kind === 'token') continue;
        const golden = Boolean(p.golden || chessMap?.[p.id]?.isGolden);
        if (!hasServerPool) addTaken(taken, p.id, golden);
        if (!hasServerDiyPool) addTaken(ownTaken, p.id, golden);
      }
    };
    scanOwn(priv?.board);
    scanOwn(priv?.hand);
    scanOwn(priv?.temp);
    if (!hasServerPool && peekOps && typeof peekOps === 'object') {
      for (const ops of Object.values(peekOps)) {
        for (const u of Array.isArray(ops) ? ops : []) {
          if (!u || typeof u.id !== 'string') continue;
          addTaken(taken, u.id, Boolean(u.golden || chessMap?.[u.id]?.isGolden));
        }
      }
    }
  }

  const tierTotals = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  const operators = [];
  for (const [id, rec] of Object.entries(chessMap || {})) {
    if (!rec || rec.isGolden || rec.hidden || rec.isDiy) continue;
    if (hasServerPool) {
      if (!Object.hasOwn(pool, id)) continue;
    } else if (banSet.has(id)) {
      continue;
    }
    const tier = Math.max(1, Math.min(6, Math.trunc(Number(rec.tier) || 1)));
    const baseCap = Number(copiesTable[tier] ?? copiesTable[String(tier)] ?? DEFAULT_POOL_COPIES[tier] ?? 0);
    const fallbackCap = Math.max(0, Math.round(baseCap * mult));
    const rawCap = hasServerPool && poolCaps && Object.hasOwn(poolCaps, id) ? Number(poolCaps[id]) : fallbackCap;
    const cap = Math.max(0, Math.round(Number.isFinite(rawCap) ? rawCap : fallbackCap));
    if (cap <= 0) continue;
    const left = hasServerPool
      ? Math.max(0, Math.trunc(Number(pool[id]) || 0))
      : Math.max(0, cap - (taken.get(id) || 0));
    const used = Math.max(0, cap - left);
    if (tier <= level) tierTotals[tier] += left;
    operators.push({
      id,
      name: rec.name || id,
      tier,
      bonds: Array.isArray(rec.bonds) ? rec.bonds : [],
      cap,
      used,
      left,
      eligible: tier <= level,
      diy: false,
      rec: null,
    });
  }

  // Player's own active 自选 stock (drawn alongside the shared pool once shop level >= slot.shopLevel).
  const diyData = backups ? { chess: chessMap, backups } : null;
  const picks = diyPicks(priv);
  const diyBanned = new Set(Array.isArray(priv?.diyBanned) ? priv.diyBanned : []);
  const hasBringLimits = !!(config?.diyBringLimits && typeof config.diyBringLimits === 'object');
  const diyBring = Array.isArray(priv?.diyBring) ? new Set(priv.diyBring) : null;
  const diySlotIds = hasServerDiyPool
    ? Object.keys(diyPool)
    : Object.keys(picks).filter((slotId) => {
      if (diyBanned.has(slotId)) return false;
      if (hasBringLimits) return !!(diyBring && diyBring.has(slotId));
      return true;
    });
  for (const slotId of diySlotIds) {
    const slotRec = chessMap?.[slotId];
    if (!slotRec || slotRec.isGolden) continue;
    const composed = diyData ? ownDiyRecord(slotRec, priv, diyData) : null;
    const rec = composed || slotRec;
    const tier = Math.max(1, Math.min(6, Math.trunc(Number(rec.tier ?? slotRec.tier) || 5)));
    const shopGate = Math.max(1, Math.min(6, Math.trunc(Number(slotRec.shopLevel ?? tier) || tier)));
    const baseCap = Number(copiesTable[tier] ?? copiesTable[String(tier)] ?? DEFAULT_POOL_COPIES[tier] ?? 0);
    const fallbackCap = Math.max(0, Math.round(baseCap * mult));
    const rawCap = hasServerDiyPool && diyPoolCaps && Object.hasOwn(diyPoolCaps, slotId) ? Number(diyPoolCaps[slotId]) : fallbackCap;
    const cap = Math.max(0, Math.round(Number.isFinite(rawCap) ? rawCap : fallbackCap));
    if (cap <= 0) continue;
    const left = hasServerDiyPool
      ? Math.max(0, Math.trunc(Number(diyPool[slotId]) || 0))
      : Math.max(0, cap - (ownTaken.get(slotId) || 0));
    const used = Math.max(0, cap - left);
    const eligible = level >= shopGate;
    if (eligible) tierTotals[tier] += left;
    operators.push({
      id: slotId,
      name: rec.name || slotId,
      tier,
      bonds: Array.isArray(rec.bonds) ? rec.bonds : [],
      cap,
      used,
      left,
      eligible,
      diy: true,
      rec: composed || null,
    });
  }

  const totalEligibleLeft = Object.values(tierTotals).reduce((a, b) => a + b, 0);
  const tiers = [1, 2, 3, 4, 5, 6].map((tier) => {
    const left = tier <= level ? tierTotals[tier] : 0;
    const prob = totalEligibleLeft > 0 && tier <= level ? left / totalEligibleLeft : 0;
    return { tier, unlocked: tier <= level, left, prob };
  });

  const rows = operators.map((op) => {
    const singleProb = op.eligible && totalEligibleLeft > 0 ? op.left / totalEligibleLeft : 0;
    const rollProb = singleProb > 0 ? 1 - Math.pow(1 - singleProb, slots) : 0;
    return { ...op, singleProb, rollProb };
  }).sort((a, b) => b.tier - a.tier || b.left - a.left || a.name.localeCompare(b.name, 'zh-CN'));

  return { level, slots, totalEligibleLeft, tiers, rows, hasDiy: diySlotIds.length > 0 };
}

/** Number of chess slots rolled per shop refresh (excluding item slots). */
function chessShopSlotsOf(priv, config, shopLevel) {
  const layoutChess = Number(priv?.shop?.layout?.chess);
  if (Number.isInteger(layoutChess) && layoutChess > 0) return layoutChess;
  if (Array.isArray(priv?.shop?.slots) && priv.shop.slots.length) {
    const n = priv.shop.slots.filter((s) => s && s.kind !== 'item').length;
    if (n > 0) return n;
  }
  const cfgChess = Number(config?.shopSlots?.[shopLevel]?.chess ?? config?.shopSlots?.[String(shopLevel)]?.chess);
  if (Number.isInteger(cfgChess) && cfgChess > 0) return cfgChess;
  return 5;
}

/** Floating modeless helper panel showing shop tier odds and estimated pool remaining copies. */
export function PoolTrackerPanel({ pub, priv, onClose }) {
  const peekOps = useStore((s) => s.match?.peek);
  const [tierFilter, setTierFilter] = useState(0);
  const [query, setQuery] = useState('');

  const chessMap = data.get('chess') || {};
  const backups = data.get('backups') || null;
  const bondsMap = data.get('bonds') || {};
  const config = data.get('config');

  const isCoop = Array.isArray(pub?.players) && pub.players.length > 1;
  const shopLevel = priv?.shop?.level ?? 1;
  const shopSlots = chessShopSlotsOf(priv, config, shopLevel);
  const serverPool = pub?.pool || null;
  const serverPoolCaps = pub?.poolCaps || null;
  const serverDiyPool = priv?.diyPool || null;
  const serverDiyPoolCaps = priv?.diyPoolCaps || null;

  const model = useMemo(() => computePoolOdds({
    chessMap,
    backups,
    config,
    banned: pub?.bannedChess || pub?.banned || [],
    shopLevel,
    shopSlots,
    isCoop,
    priv,
    peekOps,
    pool: serverPool,
    poolCaps: serverPoolCaps,
    diyPool: serverDiyPool,
    diyPoolCaps: serverDiyPoolCaps,
  }), [chessMap, backups, config, pub?.bannedChess, pub?.banned, shopLevel, shopSlots, isCoop, priv, peekOps, serverPool, serverPoolCaps, serverDiyPool, serverDiyPoolCaps]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => model.rows.filter((r) => {
    if (tierFilter > 0 && r.tier !== tierFilter) return false;
    if (!q) return true;
    if (r.name.toLowerCase().includes(q) || r.id.toLowerCase().includes(q)) return true;
    return r.bonds.some((bid) => (bondsMap[bid]?.name || bid).toLowerCase().includes(q));
  }), [model.rows, tierFilter, q, bondsMap]);

  return html`<section class="pool-tracker brackets" role="dialog" aria-label=${t('卡池余量与概率')} data-testid="pool-tracker-panel"
      onKeyDown=${(e) => { if (e.key === 'Escape') onClose(); e.stopPropagation(); }}>
    <header class="pool-tracker__head">
      <div>
        <span class="pool-tracker__micro">POOL ANALYTICS // LV.${model.level}</span>
        <h3>${t('卡池余量与刷新概率')}</h3>
      </div>
      <button type="button" class="pool-tracker__close" aria-label=${t('关闭')} onClick=${onClose}><${Icon} name="close" /></button>
    </header>

    <div class="pool-tracker__odds" aria-label=${t('各阶刷新概率')}>
      ${model.tiers.map((ti) => html`<button key=${ti.tier} type="button"
          class=${`pool-tier ${tierFilter === ti.tier ? 'is-on' : ''} ${!ti.unlocked ? 'is-locked' : ''}`}
          onClick=${() => setTierFilter((cur) => (cur === ti.tier ? 0 : ti.tier))}>
        <span class="pool-tier__tag">${ROMAN[ti.tier]}</span>
        <b class="num">${ti.unlocked ? `${(ti.prob * 100).toFixed(1)}%` : '—'}</b>
        <small class="num">${ti.unlocked ? `${ti.left}${t('张')}` : t('未解锁')}</small>
      </button>`)}
    </div>

    <div class="pool-tracker__search">
      <input type="search" value=${query} placeholder=${t('搜索干员或盟约…')} aria-label=${t('搜索干员或盟约')}
        onInput=${(e) => setQuery(e.currentTarget.value)} />
      ${tierFilter > 0 ? html`<button type="button" class="pool-tracker__reset" onClick=${() => setTierFilter(0)}>${t('全部等阶')}</button>` : null}
    </div>

    <ul class="pool-tracker__list">
      ${filtered.slice(0, 60).map((op) => html`<li key=${op.id} class=${`pool-row ${!op.eligible ? 'is-locked' : ''} ${op.left === 0 ? 'is-empty' : ''}`}>
        <${UnitThumb} kind="chess" id=${op.id} tier=${op.tier} size="xs" rec=${op.rec || null} />
        <div class="pool-row__info">
          <strong>${op.name}${op.diy ? html`<span class="pool-row__diy">${t('自选')}</span>` : null}</strong>
          <small>${op.bonds.map((bid) => bondsMap[bid]?.name || bid).join(' · ')}</small>
        </div>
        <div class="pool-row__nums">
          <b class="num">${op.left}<small>/${op.cap}</small></b>
          <span class="num" title=${t('单次刷新 {slots} 个干员栏位至少出现 1 张的概率', { slots: model.slots })}>${op.eligible ? `${(op.rollProb * 100).toFixed(1)}%` : t('未解锁')}</span>
        </div>
      </li>`)}
      ${filtered.length === 0 ? html`<li class="pool-tracker__empty">${t('没有匹配的干员')}</li>` : null}
    </ul>
    <p class="pool-tracker__note">${serverPool
      ? t('实时同步服务端共享卡池余量与己方自选余量；按当前 Lv.{lv} 实际 {slots} 个干员栏位加权计算。', { lv: model.level, slots: model.slots })
      : t('已扣除己方与已侦察队友持有张数（精锐计 3 张），含己方自选干员；按当前 Lv.{lv} 实际 {slots} 个干员栏位加权估算。', { lv: model.level, slots: model.slots })}</p>
  </section>`;
}
