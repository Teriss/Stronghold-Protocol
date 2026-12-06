// Browser-only, read-only combat accounting. No event history or network payloads.
export const DAMAGE_TYPES = Object.freeze(['phys', 'arts', 'true', 'elemental']);
export const CONTROL_STATUSES = Object.freeze(new Set([
  'stun', 'freeze', 'cold', 'sleep', 'slow', 'sluggish', 'bind',
  'silence', 'fear', 'tremble', 'disarm', 'levitate', 'groundbind', 'palsy',
]));
const positive = (n) => Number.isFinite(n) && n > 0 ? n : 0;

function operatorOf(source) {
  const seen = new Set();
  while (source && source.kind === 'token' && source.ownerUnit && !seen.has(source)) { // loop-cap: distinct units in the ownerUnit chain
    seen.add(source);
    source = source.ownerUnit;
  }
  return source?.side === 'ally' && source.ownerId != null && (source.kind === 'op' || source.kind === 'token') ? source : null;
}

/** Attach before the first tick, including silent catch-up. The simulation's own counters define effective HP loss. */
export function trackCombat(battle) {
  const rows = new Map();
  const damageMarks = new WeakMap();
  const takenMarks = new WeakMap();
  for (const u of battle.allyUnits || []) {
    damageMarks.set(u, positive(u.stats?.dmg));
    takenMarks.set(u, positive(u.stats?.taken));
  }
  function rowOf(source) {
    const u = operatorOf(source);
    if (!u) return null;
    const key = JSON.stringify([u.ownerId, u.uid != null ? `uid:${u.uid}` : `unit:${u.id}:${u.defId}`]);
    if (!rows.has(key)) rows.set(key, {
      key, ownerId: u.ownerId, uid: u.uid, defId: u.defId, name: u.name, kind: u.kind,
      // B6: retain the effective body just like snapshot.unitInfo; defId alone is the original chess / DIY slot.
      picture: { charId: u.def?.charId, isGolden: !!u.def?.golden, assets: { avatar: u.def?.avatar ?? u.def?.charId } },
      damage: 0, healing: 0, damageTaken: 0, blocks: 0, kills: 0, controlSec: 0,
      types: Object.fromEntries(DAMAGE_TYPES.map((t) => [t, 0])),
    });
    return rows.get(key);
  }
  for (const u of battle.allyUnits || []) rowOf(u);
  // Runs before gameplay damaged handlers can cause nested damage. This also sees loseHp and silent DoT.
  // Element gauge fill changes stats.elem, never stats.dmg, so it cannot inflate HP damage.
  const onDamaged = ({ source, credit, target, type }) => {
    const src = credit || source;
    if (src && src.side === 'ally') {
      const total = positive(src.stats?.dmg);
      const delta = positive(total - (damageMarks.get(src) || 0));
      damageMarks.set(src, total);
      const row = rowOf(src);
      if (row && delta) {
        row.damage += delta;
        row.types[DAMAGE_TYPES.includes(type) ? type : 'true'] += delta;
      }
    }
    if (target && target.side === 'ally') {
      const totalTaken = positive(target.stats?.taken);
      const deltaTaken = positive(totalTaken - (takenMarks.get(target) || 0));
      takenMarks.set(target, totalTaken);
      const tRow = rowOf(target);
      if (tRow && deltaTaken) tRow.damageTaken += deltaTaken;
    }
  };
  const onKill = ({ killer, victim }) => {
    if (!victim || victim.side !== 'enemy') return;
    const row = rowOf(killer);
    if (row) row.kills += 1;
  };
  const onBlocked = ({ blocker, enemy }) => {
    if (!enemy || enemy.side !== 'enemy') return;
    const row = rowOf(blocker);
    if (row) row.blocks += 1;
  };
  const onStatus = ({ source, target, status, duration }) => {
    if (!target || target.side !== 'enemy' || !CONTROL_STATUSES.has(status)) return;
    const row = rowOf(source);
    if (!row) return;
    const dur = Number.isFinite(duration) && duration > 0 ? Math.min(duration, 60) : (duration === Infinity ? 1 : 0);
    if (dur > 0) row.controlSec += dur;
  };
  const damagedHook = battle.on('damaged', onDamaged, { priority: Number.MAX_VALUE });
  const killHook = battle.on('kill', onKill, { priority: Number.MAX_VALUE });
  const blockedHook = battle.on('blocked', onBlocked, { priority: Number.MAX_VALUE });
  const statusHook = battle.on('statusApplied', onStatus, { priority: Number.MAX_VALUE });
  // The heal hook is before mitigation/overheal. The return value is the actual restored HP, including silent regen.
  const heal = battle.heal;
  function wrappedHeal(source, target, amount, opts) {
    const actual = heal.call(this, source, target, amount, opts);
    if (target?.side === 'ally' && positive(actual)) {
      const row = rowOf(source);
      if (row) row.healing += actual;
    }
    return actual;
  }
  battle.heal = wrappedHeal;
  let stopped = false;
  const read = () => ({
    seconds: positive(battle.time),
    owners: (battle.players || []).map((p) => p.playerId),
    rows: [...rows.values()].map((r) => ({ ...r, types: { ...r.types } })),
  });
  // The settings switch turns the meter off mid-battle. Later damage is not counted; rows already taken stay readable.
  read.stop = () => {
    if (stopped) return;
    stopped = true;
    if (typeof battle.off === 'function') {
      battle.off(damagedHook);
      battle.off(killHook);
      battle.off(blockedHook);
      battle.off(statusHook);
    }
    if (battle.heal !== wrappedHeal) return;
    const proto = Object.getPrototypeOf(battle);
    if (proto && proto.heal === heal) delete battle.heal;
    else battle.heal = heal;
  };
  return read;
}

/** Replace each battle's snapshot by ID: switching fields / replaying an evicted replica never adds it twice. */
export function combineCombat(records, ownerId = null) {
  const rows = new Map();
  const elapsed = new Map();
  for (const record of records) {
    const owners = new Set((record.owners || []).filter((id) => ownerId == null || id === ownerId));
    for (const r of record.rows) {
      if (ownerId != null && r.ownerId !== ownerId) continue;
      owners.add(r.ownerId);
      // Keep per-piece records in the collector, but display same-name units together for each player.
      // Distinct definitions (including promoted copies) with the same display name share one row.
      const key = JSON.stringify([r.ownerId, r.kind, r.name || r.defId]);
      let row = rows.get(key);
      if (!row) {
        row = {
          ...r, key, damage: 0, healing: 0, damageTaken: 0, blocks: 0, kills: 0, controlSec: 0,
          types: Object.fromEntries(DAMAGE_TYPES.map((t) => [t, 0])),
        };
        rows.set(key, row);
      }
      // Use the latest encountered definition for the combined row's portrait.
      Object.assign(row, { defId: r.defId, name: r.name, kind: r.kind, picture: r.picture });
      row.damage += r.damage || 0;
      row.healing += r.healing || 0;
      row.damageTaken += r.damageTaken || 0;
      row.blocks += r.blocks || 0;
      row.kills += r.kills || 0;
      row.controlSec += r.controlSec || 0;
      for (const t of DAMAGE_TYPES) row.types[t] += r.types[t] || 0;
    }
    for (const owner of owners) elapsed.set(owner, (elapsed.get(owner) || 0) + positive(record.seconds));
  }
  const list = [...rows.values()].map((r) => {
    const seconds = elapsed.get(r.ownerId) || 0;
    return { ...r, seconds, dps: seconds > 0 ? r.damage / seconds : 0, hps: seconds > 0 ? r.healing / seconds : 0 };
  }).sort((a, b) => b.damage - a.damage || b.healing - a.healing || a.key.localeCompare(b.key));
  return {
    rows: list,
    damage: list.reduce((n, r) => n + r.damage, 0),
    healing: list.reduce((n, r) => n + r.healing, 0),
    damageTaken: list.reduce((n, r) => n + (r.damageTaken || 0), 0),
    blocks: list.reduce((n, r) => n + (r.blocks || 0), 0),
    kills: list.reduce((n, r) => n + (r.kills || 0), 0),
    controlSec: list.reduce((n, r) => n + (r.controlSec || 0), 0),
  };
}

const ARTS_PROFESSIONS = new Set(['CASTER', 'SUPPORTER', 'MEDIC']);

/** Convert a server `m.combatStats` broadcast into a `combineCombat`-compatible record. */
export function serverCombatRecord(msg, lookupUnit = null) {
  if (!msg || typeof msg !== 'object' || !msg.players || typeof msg.players !== 'object') return null;
  const owners = Object.keys(msg.players);
  const rows = [];
  for (const ownerId of owners) {
    const list = Array.isArray(msg.players[ownerId]) ? msg.players[ownerId] : [];
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (!u || typeof u !== 'object') continue;
      const dmg = positive(u.dmg);
      const heal = positive(u.heal);
      if (!dmg && !heal) continue;
      const kind = u.kind === 'token' ? 'token' : 'op';
      const rec = typeof lookupUnit === 'function' ? lookupUnit(kind, u.defId) : null;
      const name = u.name || rec?.name || u.defId || '';
      const picture = rec?.charId
        ? { charId: rec.charId, isGolden: !!rec.isGolden, assets: { avatar: rec.avatar ?? rec.charId } }
        : null;
      const types = Object.fromEntries(DAMAGE_TYPES.map((t) => [t, 0]));
      const primary = ARTS_PROFESSIONS.has(rec?.profession) ? 'arts' : 'phys';
      types[primary] = dmg;
      rows.push({
        key: JSON.stringify([ownerId, u.uid != null ? `uid:${u.uid}` : `unit:${i}:${u.defId || name}`]),
        ownerId,
        uid: u.uid ?? null,
        defId: u.defId || null,
        name,
        kind,
        picture,
        damage: dmg,
        healing: heal,
        types,
      });
    }
  }
  return {
    seconds: positive(msg.seconds),
    round: Number.isInteger(msg.round) && msg.round > 0 ? msg.round : 0,
    kind: typeof msg.kind === 'string' ? msg.kind : 'normal',
    source: 'server',
    live: msg.live === true,
    owners,
    rows,
  };
}
