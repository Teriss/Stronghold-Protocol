// PRTS 伤判效果: higher priority first, then the buff's actual acquisition order.
// Injury observers retain their ordered position even after a previous effect cancels the damage.
import { ignoresDamageCancellation } from './helpers.js';

const EMPTY_AFTER = Object.freeze([]);

export function injuryEffects(battle, target, amount, type, { dodgeMode = 'ignore', onDodge = null, onBlock = null, context = null } = {}) {
  const rawBuffs = target.buffs;
  const rawLen = rawBuffs.length;
  if (rawLen === 0) {
    return { amount, cancelled: false, outcome: amount > 0 ? null : 'zero', notifyZero: false, after: EMPTY_AFTER };
  }
  const takenKey = type === 'phys' ? 'physTakenMul' : type === 'arts' ? 'artsTakenMul' : type === 'elemental' ? 'elementalTakenMul' : 'trueTakenMul';
  let buffs = null;
  let hasReduction = false;
  for (let i = 0; i < rawLen; i++) {
    const b = rawBuffs[i];
    const dr = b.damageReduction?.[type] > 0;
    const m = b.mods;
    if (typeof b.injury === 'function' || typeof b.observeInjury === 'function' || dr || b.shieldHits > 0 || b.shield > 0
      || (m && (m.dodgePhys > 0 || m.dodgeArts > 0 || m.dmgTakenMul != null || m[takenKey] != null))) {
      if (buffs === null) buffs = [b];
      else buffs.push(b);
      if (dr) hasReduction = true;
    }
  }
  if (buffs === null) {
    return { amount, cancelled: false, outcome: amount > 0 ? null : 'zero', notifyZero: false, after: EMPTY_AFTER };
  }
  if (buffs.length > 1) {
    buffs.sort((a, b) => (b.injuryPriority ?? 0) - (a.injuryPriority ?? 0) || a.seq - b.seq);
  }
  let rest = amount;
  let after = null;
  let changed = false;
  let cancelled = false;
  let notifyZero = false;
  let outcome = amount > 0 ? null : 'zero';
  const blockUncancellable = ignoresDamageCancellation(context?.dmg, 'block');
  const invoke = (label, buff, fn) => battle._safe(() => {
    try { fn(); } catch (error) { battle._internalError(label, error); }
  }, label, buff.source ?? target);
  const succeeds = probability => probability === undefined || (Number.isFinite(probability) && probability > 0
    && battle.rng() < Math.min(1, probability));
  const block = probability => {
    if (cancelled || !(rest > 0) || !succeeds(probability)) return false;
    cancelled = !blockUncancellable;
    if (cancelled) { rest = 0; outcome = 'blocked'; }
    if (onBlock) onBlock(cancelled);
    return true;
  };
  const dodge = probability => {
    if (cancelled || !(rest > 0) || dodgeMode === 'ignore') return false;
    if (!succeeds(probability)) return false;
    const beforeDodge = rest;
    cancelled = dodgeMode !== 'uncancellable';
    if (cancelled) { rest = 0; outcome = 'dodged'; }
    if (onDodge) onDodge(cancelled, beforeDodge);
    return true;
  };
  // PRTS 伤害减免: same-named reductions take the highest value independently for each HP damage type; differently
  // named ones stack. The name is the buff's `reductionGroup`, else its key; only the strongest of a name subtracts.
  let reductions = null;
  if (hasReduction) {
    const strongest = new Map();
    for (let i = 0; i < buffs.length; i++) {
      const buff = buffs[i];
      const v = buff.damageReduction?.[type];
      if (!Number.isFinite(v) || !(v > 0)) continue;
      const name = buff.reductionGroup ?? buff.key;
      const held = strongest.get(name);
      if (!held || v > held.damageReduction[type]) strongest.set(name, buff);
    }
    if (strongest.size > 0) reductions = new Set(strongest.values());
  }
  for (let bi = 0; bi < buffs.length; bi++) {
    const buff = buffs[bi];
    // An earlier callback may have removed an effect from this instance's snapshot.
    if (!rawBuffs.includes(buff)) continue;
    if (rest > 0 && !cancelled) {
      let consumed = false;
      const m = buff.mods;
      if (m) {
        const gMul = type !== 'elemental' && Number.isFinite(m.dmgTakenMul) ? m.dmgTakenMul : 1;
        const tMul = Number.isFinite(m[takenKey]) ? m[takenKey] : 1;
        const multiplier = gMul * tMul;
        if (multiplier !== 1) {
          for (let i = 0; i < buff.stacks; i++) rest *= multiplier;
          if (!Number.isFinite(rest) || rest < 0) rest = 0;
        }
      }
      if (reductions !== null && reductions.has(buff)) rest = Math.max(0, rest - buff.damageReduction[type]);
      const absorbs = !buff.shieldType || (Array.isArray(buff.shieldType) ? buff.shieldType.includes(type) : buff.shieldType === type);
      const beforeShield = rest;
      if (rest > 0 && absorbs && buff.shieldHits > 0) {
        buff.shieldHits--;
        rest = 0;
        changed = consumed = true;
      } else if (rest > 0 && absorbs && buff.shield > 0) {
        const take = Math.min(buff.shield, rest);
        buff.shield -= take;
        rest -= take;
        if (buff.shield <= 1e-9) buff.shield = 0;
        changed = consumed = true;
      }
      if (consumed && !(rest > 0)) {
        // A full shield tries to cancel; a partial barrier merely reduces the amount. Only the former
        // is counteracted by the native block-cancellation mask, after consuming its count/pool.
        if (blockUncancellable) rest = beforeShield;
        else {
          cancelled = true;
          outcome = 'blocked';
          // Preserve legacy absorbed-zero bookkeeping independently of the cancellation state.
          notifyZero = true;
        }
        if (onBlock) onBlock(!blockUncancellable);
      }
      if (consumed && !buff.keepEmptyShield && !(buff.shield > 0) && !(buff.shieldHits > 0) && !buff.mods && !buff.flags && !buff.injury && !buff.observeInjury && !buff.damageReduction) {
        battle._removeBuffAt(target, target.buffs.indexOf(buff));
      }
      if (rest > 0 && typeof buff.injury === 'function') {
        const event = { ...context, battle, target, buff, amount: rest, type, dodge, block,
          defer: callback => { if (typeof callback === 'function') (after ??= []).push(callback); } };
        invoke('injury', buff, () => buff.injury(event));
        rest = cancelled ? 0 : Number.isFinite(event.amount) ? Math.max(0, event.amount) : 0;
      }
      const probability = type === 'phys' ? buff.mods?.dodgePhys : type === 'arts' ? buff.mods?.dodgeArts : 0;
      // one roll per stack until one succeeds: a success under a cancellation mask cancels nothing, and a second one
      // would only repeat onDodge (another MISS, another 'dodge' hook) for the same hit (DESIGN §35.47)
      if (rest > 0 && !cancelled && probability > 0) for (let i = 0; i < buff.stacks; i++) {
        if (dodge(probability)) break;
      }
      if (!(rest > 0) && outcome == null) outcome = 'zero';
    }
    if (typeof buff.observeInjury === 'function') {
      // A value snapshot: observer writes cannot revive or change this instance's damage.
      const event = { ...context, battle, target, buff, amount: rest, type, cancelled, outcome };
      invoke('injury.observe', buff, () => buff.observeInjury(event));
    }
  }
  if (changed) target.markDirty();
  return { amount: rest, cancelled, outcome, notifyZero, after: after ?? EMPTY_AFTER };
}

/** Complete deferred effect cleanup even when a later effect cancels the instance. */
export function settleEffects(battle, result, apply) {
  try { return result.cancelled && !result.notifyZero ? 0 : apply(result.amount); }
  finally {
    for (const callback of result.after) {
      try { callback(); } catch (error) { battle._internalError('injury.cleanup', error); }
    }
  }
}
