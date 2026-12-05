// Pure arithmetic: callers supply stat snapshots. No hooks, RNG, shields or HP mutation.
import { MIN_DAMAGE_RATIO } from '../constants.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * PRTS damage formula: subtract fixed penetration before percentage penetration.
 * DEF_PENETRATE_FIXED / MAGIC_RESIST_PENETRATE_FIXED correspond to the ignore-flat fields.
 * Pure mitigation formula (exported for tests). `target` = the target's stats; `ign.elementalRes` = its 元素抗性
 * (epDamageResistance) for 'elemental' damage.
 */
export function mitigate(amount, type, target, ign = {}) {
  if (type === 'phys') {
    const D = target.def ?? 0;
    const eff = Math.max(0, D - (ign.defIgnoreFlat ?? 0)) * (1 - clamp01(ign.defIgnorePct ?? 0));
    return Math.max(amount - eff, MIN_DAMAGE_RATIO * amount);
  }
  if (type === 'arts') {
    const R = target.res ?? 0;
    const eff = Math.max(0, R - (ign.resIgnoreFlat ?? 0)) * (1 - clamp01(ign.resIgnorePct ?? 0));
    return Math.max(amount * (1 - Math.min(100, eff) / 100), MIN_DAMAGE_RATIO * amount);
  }
  if (type === 'elemental') {
    const D = Math.max(0, Math.min(100, Number.isFinite(ign.elementalRes) ? ign.elementalRes : 0));
    return Math.max(amount * (1 - D / 100), MIN_DAMAGE_RATIO * amount);
  }
  return amount;
}

/** Post-attack-scale target addition, before resistance. Shared by actual calculation and weakness theory. */
export function attackInput(amount, type, targetStats) {
  return amount + (type === 'arts' && Number.isFinite(targetStats.artsAttackAddition) ? targetStats.artsAttackAddition : 0);
}

/**
 * Expected damage for the red-number test. Same mitigation as the hit, without DEF/RES penetration and without
 * the multipliers applied after mitigation (source dmgDealtMul / phys/artsDealtMul, target dmgTakenMul and the
 * type-taken multipliers, shields, hpDamage rewrites, hit-count replacement).
 * [ASSUMED] `dmg.amount` is already the attack's stated ATK × 攻击倍率 — callers bake `atkScaleMul` in, and this
 * does not divide it back out. `dmg.mul` stays on both sides (the instance's own scale, including a skill-hit
 * fraction). Cached-ATK expected damage (raw ATK only), forced red, blue numbers and yellow BLOCK have no
 * DamageInfo flag here and are not applied.
 */
const ZERO_IGN = Object.freeze({ defIgnorePct: 0, defIgnoreFlat: 0, resIgnorePct: 0, resIgnoreFlat: 0, elementalRes: 0 });
const SCRATCH_IGN = { defIgnorePct: 0, defIgnoreFlat: 0, resIgnorePct: 0, resIgnoreFlat: 0, elementalRes: 0 };

export function officialExpectedAmount(dmg, type, ts, target) {
  let ign = ZERO_IGN;
  if (type === 'elemental') {
    SCRATCH_IGN.defIgnorePct = 0; SCRATCH_IGN.defIgnoreFlat = 0;
    SCRATCH_IGN.resIgnorePct = 0; SCRATCH_IGN.resIgnoreFlat = 0;
    SCRATCH_IGN.elementalRes = target.def?.epDamageResistance ?? 0;
    ign = SCRATCH_IGN;
  }
  const base = mitigate(dmg.amount, type, ts, ign);
  const mul = Number.isFinite(dmg.mul) ? dmg.mul : 1;
  const exp = base * mul;
  return Number.isFinite(exp) && exp > 0 ? exp : 0;
}

/** Formula and source multipliers only; target injury effects execute individually in effects.js. */
export function calculateBaseDamage(dmg, type, ts, ss, target) {
  let final;
  if (dmg.calculation === 'resolved') {
    final = dmg.amount;
  } else {
    SCRATCH_IGN.defIgnorePct = dmg.defIgnorePct + (ss ? ss.defIgnorePct : 0);
    SCRATCH_IGN.defIgnoreFlat = dmg.defIgnoreFlat + (ss ? ss.defIgnoreFlat : 0);
    SCRATCH_IGN.resIgnorePct = dmg.resIgnorePct + (ss ? ss.resIgnorePct : 0);
    SCRATCH_IGN.resIgnoreFlat = dmg.resIgnoreFlat + (ss ? ss.resIgnoreFlat : 0);
    SCRATCH_IGN.elementalRes = type === 'elemental' ? (target.def?.epDamageResistance ?? 0) : 0;
    final = mitigate(dmg.amount, type, ts, SCRATCH_IGN);
  }
  let mul = dmg.mul;
  if (ss && dmg.calculation !== 'resolved') mul *= ss.dmgDealtMul * (type === 'phys' ? ss.physDealtMul : type === 'arts' ? ss.artsDealtMul : 1);
  final *= mul;
  return final > 0 && Number.isFinite(final) ? final : 0;
}

/** Display / boss-limit estimate before barrier consumption. */
export function estimateTargetDamage(base, type, ts) {
  const mul = (type === 'elemental' ? 1 : ts.dmgTakenMul)
    * (type === 'phys' ? ts.physTakenMul : type === 'arts' ? ts.artsTakenMul : type === 'elemental' ? ts.elementalTakenMul : ts.trueTakenMul);
  const final = base * mul;
  return final > 0 && Number.isFinite(final) ? final : 0;
}
