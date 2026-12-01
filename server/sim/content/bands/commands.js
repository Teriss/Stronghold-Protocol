// Battle marks of 规程 指令. Targets arrive in the server's PlayerBattleInput; no automatic column selection.
import {
  buffsOf, bodyInRangeTile, fxOn, isOp, onField, num,
  alliesAround, N4, directMods, passiveBuff, activeBondIds, unitBonds, playerOps,
} from '../support/index.js';
import { roundHalfEven } from '../../detmath.js';
import { addShieldLayer, reviveNow } from '../items/battle.js';

/** Blackboard enemy_id of skill_add_pos_effect_enemy (“模拟宝藏”). The payoff is gated on this id, not a band id. */
const CHEST_ENEMY = 'enemy_9038_achest';

const MARKS = {
  act3autochess_band12_buff(battle, ps, mark, p) {
    const unit = ps.units.find(u => u.uid === mark.uid && isOp(u));
    if (!unit) return;
    let left = p.max_respawn_cnt + (p.start_dead ? 1 : 0);
    battle.on('death', c => {
      if (c.unit === unit && left > 0 && reviveNow(battle, c, 'command')) left--;
    }, { priority: 12 });
    if (p.start_dead) battle.on('battleStart', () => { if (onField(unit)) battle.kill(unit); });
  },
  act1autochess_band17_buff(battle, ps, mark, p) {
    const unit = ps.units.find(u => u.uid === mark.uid && isOp(u));
    if (!unit) return;
    battle.on('attack', c => {
      if (c.attacker === unit && onField(unit) && battle.rng() < p.prob) {
        addShieldLayer(battle, unit, `command:shield:${mark.id}`, 1);
      }
    });
  },
  act3autochess_band19_buff(battle, ps, mark, p) {
    const [r, c] = battle.mapTile(ps, mark.row, mark.col);
    // buff_template_data act3autochess_band19_buff stores `triggered` on each enemy's own buff blackboard
    // (CURRENT) and fires ON_OWNER_ROOT_TILE_CHANGED with AutoChessCheckPosition on BUFF_OWNER: every enemy
    // whose root tile enters the marked tile is feared once per mark, rather than consuming the tile globally.
    // No source: the feared enemy flutters inside its own tile (fear.js), as official footage shows — BV1xGsS6yEcV
    // p1 0:20–0:27 (R1) and 1:06–1:21 (R4): each enemy stays on the marked tile for the 3 s, then walks on (round 84).
    const seen = new Set();
    battle.on('tick', () => {
      for (const enemy of battle.enemies) {
        if (!enemy.alive || enemy.hidden || seen.has(enemy.id)) continue;
        if (roundHalfEven(enemy.y) !== r || roundHalfEven(enemy.x) !== c) continue;
        seen.add(enemy.id);
        if (battle.applyStatus(enemy, 'fear', { duration: p.fear, source: null })) {
          fxOn(battle, 'fear', enemy, `command:${mark.id}`, mark.tag);
        }
      }
    });
  },
  act3autochess_band22_buff(battle, ps, mark) {
    const unit = ps.units.find(u => u.uid === mark.uid && isOp(u));
    const reserve = ps.units.find(u => u.commandReserveFor === mark.uid);
    if (!unit) return;
    let used = false;
    battle.on('damaged', c => {
      if (used || c.target !== unit || !(c.amount > 0)) return;
      used = true;
      if (unit.alive) battle.kill(unit);
      if (!reserve) return;
      // [ASSUMED] The summoned reserve replaces the knocked-down body's tile for the rest of this battle.
      // The owned board and bench stay intact; the ordinary knock-down hooks above still run.
      if (unit.alive) battle.retreat(unit, { permanent: true });
      unit.removed = true;
      unit.respawnAt = Infinity;
      reserve.deferDeploy = false;
      battle.redeploy(reserve, { free: true });
    }, { priority: -100 });
  },
  custom_band_theresis_blade(battle, ps, mark, p) {
    const unit = ps.units.find(u => u.uid === mark.uid && isOp(u));
    if (!unit) return;
    const baseAtk = num(p.atk, 0.4);
    const soloAtk = num(p.solo_atk, 0);
    const baseTrue = num(p.true_atk_scale, 0.35);
    const soloTrue = num(p.solo_true_atk_scale, 0);
    const drainPct = num(p.drain_pct, 0.03);
    const execPct = num(p.execute_hp_pct, 0.15);
    const killHealPct = num(p.solo_kill_heal_pct, 0);
    const killSp = num(p.solo_kill_sp, 0);
    const key = `command:theresis:${mark.id}`;
    const isIsolated = () => soloAtk > 0 && onField(unit)
      && alliesAround(battle, unit, N4).filter(a => isOp(a) && a.ownerId === ps.playerId).length === 0;
    const refreshAtk = () => {
      if (!onField(unit) || !unit.alive) return;
      const atk = isIsolated() ? soloAtk : baseAtk;
      battle.addBuff(unit, { key, mods: directMods({ atk }), refresh: 'replace', persist: true });
    };
    battle.on('battleStart', refreshAtk);
    battle.on('deploy', refreshAtk);
    battle.on('death', refreshAtk);
    if (drainPct > 0) {
      battle.every(1, () => {
        if (!onField(unit) || !unit.alive) return;
        const amt = unit.s.maxHp * drainPct;
        if (amt > 0) battle.dealHPLose({ source: unit, target: unit, amount: amt, type: 'true', tags: ['command:theresis:drain'] });
      });
    }
    battle.on('damaged', c => {
      const dmg = c.dmg;
      if (c.source !== unit || !c.target || c.target.side !== 'enemy' || !c.target.alive || !dmg) return;
      const tags = Array.isArray(dmg.tags) ? dmg.tags : [];
      if (tags.includes('command:theresis') || tags.includes('addition') || tags.includes('dot') || tags.includes('periodic')
        || dmg.type === 'element' || dmg.type === 'elemental') return;
      const isolated = isIsolated();
      const scale = isolated && soloTrue > 0 ? soloTrue : baseTrue;
      if (scale > 0 && unit.s.atk > 0) {
        battle.dealDamage({ source: unit, target: c.target, amount: unit.s.atk * scale, type: 'true', tags: ['addition', 'command:theresis'] });
      }
      if (execPct > 0 && c.target.alive && !c.target.isBoss && c.target.def?.rank !== 'BOSS'
        && c.target.hp > 0 && c.target.hp < c.target.s.maxHp * execPct) {
        battle.dealDamage({ source: unit, target: c.target, amount: c.target.hp + 99999, type: 'true', tags: ['addition', 'command:theresis', 'execute'] });
      }
    });
    if (killHealPct > 0 || killSp > 0) {
      battle.on('death', c => {
        if (c.unit?.side !== 'enemy' || c.killer !== unit || !onField(unit) || !unit.alive || !isIsolated()) return;
        if (killHealPct > 0) battle.heal({ source: unit, target: unit, amount: unit.s.maxHp * killHealPct });
        if (killSp > 0 && unit.skill && !unit.skill.noSkill && unit.skill.kind !== 'passive') unit.skill.gainSp(killSp, 'command');
      });
    }
  },
  custom_band_amiya_assimilate(battle, ps, mark, p) {
    const coreActive = new Set(activeBondIds(battle, ps.playerId).filter(id => battle.data.raw.bonds?.[id]?.isCore));
    if (!coreActive.size) return;
    const atk = num(p.atk, 0.15);
    const truePct = num(p.true_pct, 0.15);
    const beneficiaries = new Set();
    for (const u of playerOps(battle, ps.playerId)) {
      if (!unitBonds(u).some(id => coreActive.has(id))) continue;
      beneficiaries.add(u);
      if (atk > 0) passiveBuff(battle, u, `command:amiya:assimilate:${mark.id}`, directMods({ atk }));
    }
    if (!beneficiaries.size || !(truePct > 0)) return;
    battle.on('hit', c => {
      const s = c.source;
      const dmg = c.dmg;
      if (!s || !beneficiaries.has(s) || !c.target || c.target.side !== 'enemy' || !dmg || !(dmg.amount > 0)) return;
      if (dmg.type !== 'phys' && dmg.type !== 'arts') return;
      const tags = Array.isArray(dmg.tags) ? dmg.tags : [];
      if (tags.includes('command:amiya') || tags.includes('addition')) return;
      const split = dmg.amount * truePct;
      dmg.amount *= (1 - truePct);
      if (split > 0) {
        battle.dealDamage({ source: s, credit: c.credit, target: c.target, amount: split, type: 'true', tags: ['addition', 'command:amiya'] });
      }
    }, { priority: 4 });
  },
};

function installChest(battle, ps, mark) {
  const [r, c] = battle.mapTile(ps, mark.row, mark.col);
  // touched = an enemy overlapped the tile this battle (the mark must not return). spawned = the device stood.
  let touched = false, spawned = false, chest = null;
  battle.on('battleStart', () => {
    const rec = battle.data.raw.enemies?.[CHEST_ENEMY];
    // Ally device, not spawnEnemy: the touch scan walks battle.enemies and must not see the chest itself.
    // [ASSUMED] blockCnt stays 0. The enemy record's blockCnt is 1, but a device blocker holds an enemy at
    // radius 0.4472, and the written rule is 触碰, not 阻挡. Enemies walk onto the tile.
    const hp = rec?.stats?.maxHp > 0 ? rec.stats.maxHp : 100;
    chest = battle.spawnDevice(CHEST_ENEMY, r, c, { hp, atk: 0, blockCnt: 0, name: rec?.name });
    if (!chest) return;
    spawned = true;
    battle.addBuff(chest, { key: 'command:chest', flags: { untargetable: true, invulnerable: true, noMove: true }, persist: true });
  });
  battle.on('tick', () => {
    if (touched || !spawned) return;
    // [ASSUMED] Touch = bodyInRangeTile. A point enemy's 0.1 circle overlaps the chest tile; a huge enemy's
    // rectangle does. Flyers count — the text does not exclude them. An edge-only graze does not.
    // A kill on this tick (allies strike before the tick hook) still touched the tile. Dead enemies from
    // earlier ticks are already compacted out. [ASSUMED] one sample after movement: no enemy here moves
    // far enough in a 1/30 s tick to cross the overlap and leave it.
    if (!battle.enemies.some(e => !e.hidden && (e.alive || e.deathAt === battle.time) && bodyInRangeTile(e, r, c))) return;
    touched = true;
    if (chest?.alive) battle.retreat(chest, { permanent: true });
  });
  battle.on('battleEnd', ({ result }) => {
    const pp = result?.perPlayer?.[ps.playerId];
    if (!pp) return;
    const standing = spawned && !touched && !!chest?.alive;
    // [ASSUMED] A device that never spawned was not touched, so the mark stays for the next battle and pays nothing.
    (pp.commandChests ||= []).push({ id: mark.id, alive: standing || !spawned });
    if (!standing) return;
    const n = Math.trunc(Number(mark.coin));
    if (n > 0) battle.addCoins(ps.playerId, n);
  });
}

export function installCommandMarks(battle) {
  for (const ps of battle.players) for (const mark of ps.input.commandMarks || []) {
    if (mark.enemyId === CHEST_ENEMY) installChest(battle, ps, mark);
    for (const b of buffsOf(battle.data.raw.effects?.[mark.tag])) MARKS[b.bbKey]?.(battle, ps, mark, b.p);
  }
}
