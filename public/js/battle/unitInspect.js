// Pure, worker-safe live unit inspection: extracts real-time stats, HP/SP/skill status, active flags,
// and Chinese-attributed Buff list (skills, talents, modules, bonds, and equipped items) from a sim Battle.

import { unitStatsEntry } from '../../../shared/protocol.js';
import { t, N_ } from '../../../shared/i18n.js';

export const STATUS_LABELS = {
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
  weightless: N_('失重'),
};

export const MOD_LABELS = {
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
  massFlat: [N_('重量'), 'flat'],
};

const BUFF_KEY_LABELS = {
  overheal: N_('过量治疗护盾'),
  erosionDown: N_('侵蚀减防'),
  necrosisBurst: N_('凋亡爆发'),
  burnBurst: N_('灼燃爆发'),
  nerveBurst: N_('神经爆发'),
  erosionBurst: N_('侵蚀爆发'),
  palsy: N_('麻痹'),
  cold: N_('寒冷'),
  freeze: N_('冻结'),
};

const BUFF_TOKEN_LABELS = {
  field: N_('领域'),
  aura: N_('光环'),
  fox: N_('狐火'),
  spRecovery: N_('技力回复'),
  sp: N_('技力'),
  atk: N_('攻击'),
  def: N_('防御'),
  res: N_('法抗'),
  hp: N_('生命'),
  aspd: N_('攻速'),
  dmg: N_('伤害'),
  heal: N_('治疗'),
  regen: N_('生命回复'),
  shield: N_('护盾'),
  block: N_('阻挡'),
  range: N_('攻击范围'),
  dodge: N_('闪避'),
  crit: N_('暴击'),
  stealth: N_('隐匿'),
  camou: N_('迷彩'),
  reveal: N_('反隐'),
  fragile: N_('脆弱'),
  slow: N_('减速'),
  stun: N_('晕眩'),
  freeze: N_('冻结'),
  cold: N_('寒冷'),
  silence: N_('沉默'),
  bind: N_('束缚'),
  weaken: N_('虚弱'),
  taunt: N_('嘲讽'),
  untargetable: N_('不可选中'),
  unblockable: N_('不可阻挡'),
  invulnerable: N_('无敌'),
  abnormal: N_('异常状态'),
  selfBound: N_('定身'),
  helmGuard: N_('护甲减伤'),
  shellGuard: N_('失衡免疫'),
  hover: N_('升空'),
  downed: N_('倒地'),
  anchor: N_('锚定'),
  sortie: N_('出击模式'),
  charge: N_('蓄力'),
  confession: N_('减伤'),
  dash: N_('冲锋'),
  chest: N_('宝箱'),
  dot: N_('持续伤害'),
  mark: N_('标记'),
  stack: N_('叠层'),
  passive: N_('天赋'),
  talent: N_('天赋'),
  skill: N_('技能'),
  buff: N_('增益'),
  debuff: N_('减益'),
  raid: N_('突袭'),
  skillful: N_('灵巧'),
  weightless: N_('失重'),
  parttime: N_('回血光环'),
  module: N_('模组'),
};

const ITEM_KEY_ALIASES = {
  hammer: N_('维式重锤'),
  shield_drone: N_('护盾无人机'),
  lend: N_('装备借调'),
};

const TALENT_HINT_INDEX = {
  t1: 0,
  talent1: 0,
  means: 0,
  field: 0,
  t2: 1,
  talent2: 1,
  street: 1,
  parttime: 1,
};

const SKILL_SUBKEYS = new Set(['weightless', 'fox', 'undeadable', 'skill', 's1', 's2', 's3']);
const TALENT_SUBKEYS = new Set(['means', 'street', 'field', 'parttime', 't1', 't2', 'talent1', 'talent2', 'passive', 'talent']);

const rawNameCache = new WeakMap();

function getRawNameIndex(raw) {
  if (!raw || typeof raw !== 'object') return { bonds: new Map(), ops: new Map(), items: new Map(), bands: new Map() };
  const cached = rawNameCache.get(raw);
  if (cached) return cached;
  const bonds = new Map();
  for (const [id, b] of Object.entries(raw.bonds || {})) {
    if (!b?.name) continue;
    const low = id.toLowerCase();
    bonds.set(low, b.name);
    const short = low.replace(/^(?:bond_|synergy_)/, '');
    if (short && !bonds.has(short)) bonds.set(short, b.name);
  }
  const ops = new Map();
  const addOpRec = (id, c) => {
    if (!c?.name) return;
    const rec = {
      name: c.name,
      skillName: c.skill?.name || null,
      talents: Array.isArray(c.talents) ? c.talents.map((x) => x?.name).filter(Boolean) : [],
      moduleName: c.module?.name || null,
    };
    if (id) ops.set(String(id).toLowerCase(), rec);
    if (c.charId) {
      const cid = String(c.charId).toLowerCase();
      ops.set(cid, rec);
      const parts = cid.split('_');
      const code = parts[parts.length - 1];
      if (code && !ops.has(code)) ops.set(code, rec);
    }
  };
  for (const [id, c] of Object.entries(raw.chess || {})) addOpRec(id, c);
  for (const [id, c] of Object.entries(raw.backups?.chess || {})) addOpRec(id, c);
  for (const [id, c] of Object.entries(raw.backups?.units || {})) addOpRec(id, c);
  const items = new Map();
  for (const [id, it] of Object.entries(raw.items || {})) {
    if (!it?.name) continue;
    const low = id.toLowerCase();
    items.set(low, it.name);
    const base = low.replace(/_[ab]$/, '');
    if (base && !items.has(base)) items.set(base, it.name);
  }
  const bands = new Map();
  for (const [id, bd] of Object.entries(raw.bands || {})) {
    if (bd?.name) bands.set(id.toLowerCase(), bd.name);
  }
  const idx = { bonds, ops, items, bands };
  rawNameCache.set(raw, idx);
  return idx;
}

function lookupItemName(rawId, idx) {
  if (!rawId) return null;
  const clean = String(rawId).split('#')[0].split(':')[0].toLowerCase();
  if (idx.items.has(clean)) return idx.items.get(clean);
  const base = clean.replace(/_[ab]$/, '');
  if (idx.items.has(base)) return idx.items.get(base);
  if (ITEM_KEY_ALIASES[clean]) return t(ITEM_KEY_ALIASES[clean]);
  return null;
}

function opMetaFromUnit(u) {
  if (!u || typeof u !== 'object' || !u.name) return null;
  return {
    id: u.id,
    name: u.name,
    skillName: u.skill?.name || u.def?.skill?.name || null,
    skillActive: !!u.skillActive,
    talents: Array.isArray(u.def?.talents) ? u.def.talents.map((x) => x?.name).filter(Boolean) : [],
    moduleName: u.def?.module?.name || null,
  };
}

function resolveOpMeta(code, buff, battle, idx) {
  const srcObj = (buff?.source && typeof buff.source === 'object' && buff.source.name)
    ? buff.source
    : (buff?.data?.src && typeof buff.data.src === 'object' && buff.data.src.name ? buff.data.src : null);
  const low = code ? String(code).split('#')[0].toLowerCase() : '';
  if (srcObj) {
    const uMeta = opMetaFromUnit(srcObj);
    const rMeta = low ? idx.ops.get(low) : null;
    if (uMeta && rMeta) {
      return {
        ...rMeta,
        ...uMeta,
        skillName: uMeta.skillName || rMeta.skillName,
        talents: uMeta.talents.length ? uMeta.talents : rMeta.talents,
        moduleName: uMeta.moduleName || rMeta.moduleName,
      };
    }
    return uMeta;
  }
  if (low && Array.isArray(battle?.units)) {
    const hit = battle.units.find((u) => {
      if (!u || u.side === 'enemy') return false;
      const cid = String(u.def?.charId || '').toLowerCase();
      const did = String(u.defId || '').toLowerCase();
      return did === low || cid === low || cid.endsWith(`_${low}`);
    });
    if (hit) return opMetaFromUnit(hit);
  }
  return low ? (idx.ops.get(low) || null) : null;
}

function pickTalentName(meta, subParts) {
  const list = meta?.talents || [];
  if (!list.length) return null;
  for (const s of subParts) {
    const low = String(s).split('#')[0].toLowerCase();
    if (Object.prototype.hasOwnProperty.call(TALENT_HINT_INDEX, low)) {
      const i = TALENT_HINT_INDEX[low];
      return list[i] || list[0];
    }
  }
  return list[0];
}

function translateToken(tok) {
  if (!tok) return null;
  const clean = String(tok).split('#')[0];
  if (!clean || /^\d+$/.test(clean)) return null;
  if (STATUS_LABELS[clean]) return t(STATUS_LABELS[clean]);
  if (BUFF_TOKEN_LABELS[clean]) return t(BUFF_TOKEN_LABELS[clean]);
  const low = clean.toLowerCase();
  if (BUFF_TOKEN_LABELS[low]) return t(BUFF_TOKEN_LABELS[low]);
  if (low.endsWith('dot')) return t('持续伤害');
  return null;
}

function fmtSigned(n, digits = 0) {
  const v = Number(n) || 0;
  const s = digits > 0 ? v.toFixed(digits) : String(Math.round(v));
  return v > 0 ? `+${s}` : s;
}

export function summarizeBuffEffects(buff) {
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

/**
 * Translate an internal simulator buff key into a human-readable Chinese title,
 * attributing operator skills, talents, modules, bonds, and equipped items.
 */
export function formatBuffTitle(buff, raw, fallbackIndex = 0, battle = null, targetUnit = null) {
  const statusKey = buff?.status || (STATUS_LABELS[buff?.key] ? buff.key : null);
  const key = typeof buff?.key === 'string' ? buff.key : '';
  const idx = getRawNameIndex(raw);
  const tags = Array.isArray(buff?.tags) ? buff.tags : [];

  const itemTag = tags.find((tg) => typeof tg === 'string' && tg.startsWith('item:') && tg.length > 5);
  const parts = key.split(':').filter(Boolean);
  const p0 = (parts[0] || '').split('#')[0].toLowerCase();
  const p1 = (parts[1] || '').split('#')[0].toLowerCase();

  if (p0 === 'item' || p0 === 'equip' || itemTag) {
    const rawItemId = (p0 === 'item' || p0 === 'equip') ? (parts[1] || '') : itemTag.slice(5);
    const iName = lookupItemName(rawItemId, idx) || rawItemId.split('#')[0];
    const srcMeta = resolveOpMeta(null, buff, battle, idx);
    const carrier = srcMeta && (!targetUnit || srcMeta.id !== targetUnit.id) ? `（${srcMeta.name}）` : '';
    const statusText = statusKey && STATUS_LABELS[statusKey] ? t(STATUS_LABELS[statusKey]) : null;
    if (statusText) return `${statusText} · ${t('装备')}「${iName}」${carrier}`;
    return `${t('装备')}「${iName}」${carrier}`;
  }

  if (key && BUFF_KEY_LABELS[key]) return t(BUFF_KEY_LABELS[key]);

  if (statusKey && STATUS_LABELS[statusKey] && (!key || key === statusKey)) {
    const base = t(STATUS_LABELS[statusKey]);
    const srcMeta = resolveOpMeta(null, buff, battle, idx);
    if (!srcMeta) return base;
    if (tags.includes('talent')) {
      const tn = pickTalentName(srcMeta, []);
      return tn ? `${base} · ${srcMeta.name} 天赋「${tn}」` : `${base} · ${srcMeta.name} ${t('天赋')}`;
    }
    if (tags.includes('skill') || srcMeta.skillActive) {
      return srcMeta.skillName ? `${base} · ${srcMeta.name} 技能「${srcMeta.skillName}」` : `${base} · ${srcMeta.name} ${t('技能')}`;
    }
    return `${base} · ${srcMeta.name}`;
  }

  if (!key) return `${t('增益效果')} #${fallbackIndex + 1}`;

  const subParts = parts.slice(2).map(translateToken).filter(Boolean);
  const restParts = parts.slice(1).map(translateToken).filter(Boolean);

  if (p0 === 'bond' && p1) {
    const bName = idx.bonds.get(p1) || [...idx.bonds.entries()].find(([k]) => k.includes(p1) || p1.includes(k))?.[1] || null;
    const base = bName ? `${bName}${t('盟约')}` : `${t('盟约')} · ${parts[1]}`;
    return subParts.length ? `${base} · ${subParts.join(' / ')}` : base;
  }
  if (p0 === 'band' && p1) {
    const bdName = idx.bands.get(p1) || parts[1];
    return `${t('策略')}「${bdName}」${subParts.length ? ` · ${subParts.join(' / ')}` : ''}`;
  }
  if (p0 === 'aura') return `${t('光环')}${restParts.length ? ` · ${restParts.join(' / ')}` : ''}`;
  if (p0 === 'trait') return `${t('特性')}${restParts.length ? ` · ${restParts.join(' / ')}` : ''}`;
  if (p0 === 'boss') return `${t('领袖')}${restParts.length ? ` · ${restParts.join(' / ')}` : ''}`;
  if (p0 === 'command') return `${t('指令')}${restParts.length ? ` · ${restParts.join(' / ')}` : ''}`;

  if (p0 === 'talent' || p0 === 'skill') {
    const opMeta = resolveOpMeta(p1, buff, battle, idx);
    const statusText = statusKey && STATUS_LABELS[statusKey] ? t(STATUS_LABELS[statusKey]) : null;
    if (opMeta) {
      if (p0 === 'talent') {
        const tn = pickTalentName(opMeta, parts.slice(2));
        const label = tn ? `${opMeta.name} · ${t('天赋')}「${tn}」` : `${opMeta.name} · ${t('天赋')}`;
        return statusText ? `${statusText} · ${label}` : label;
      }
      const label = opMeta.skillName ? `${opMeta.name} · ${t('技能')}「${opMeta.skillName}」` : `${opMeta.name} · ${t('技能')}`;
      return statusText ? `${statusText} · ${label}` : label;
    }
    return `${p0 === 'talent' ? t('天赋') : t('技能')}${restParts.length ? ` · ${restParts.join(' / ')}` : ''}`;
  }

  const opMeta = resolveOpMeta(p0, buff, battle, idx);
  if (opMeta) {
    const rawSubs = parts.slice(1).map((s) => String(s).split('#')[0].toLowerCase());
    if (rawSubs.some((s) => s === 'module' || s === 'mod')) {
      return opMeta.moduleName ? `${opMeta.name} · ${t('模组')}「${opMeta.moduleName}」` : `${opMeta.name} · ${t('模组')}`;
    }
    if (tags.includes('talent') || rawSubs.some((s) => TALENT_SUBKEYS.has(s))) {
      const tn = pickTalentName(opMeta, rawSubs);
      if (tn) return `${opMeta.name} · ${t('天赋')}「${tn}」`;
    }
    if (tags.includes('skill') || rawSubs.some((s) => SKILL_SUBKEYS.has(s))) {
      if (opMeta.skillName) {
        const extra = statusKey && STATUS_LABELS[statusKey] ? ` · ${t(STATUS_LABELS[statusKey])}` : '';
        return `${opMeta.name} · ${t('技能')}「${opMeta.skillName}」${extra}`;
      }
    }
    return restParts.length ? `${opMeta.name} · ${restParts.join(' / ')}` : `${opMeta.name} · ${t('效果')}`;
  }

  if (statusKey && STATUS_LABELS[statusKey]) return t(STATUS_LABELS[statusKey]);
  const allToks = parts.map(translateToken).filter(Boolean);
  if (allToks.length) return allToks.join(' · ');
  return key;
}

/**
 * Extract a plain, JSON-serializable live unit inspection snapshot (safe to pass across Web Worker RPC).
 */
export function inspectLiveUnit(battle, unitId, raw) {
  if (!battle || unitId == null) return null;
  const u = typeof battle.unitById === 'function'
    ? battle.unitById(unitId)
    : (Array.isArray(battle.units) ? battle.units.find((x) => x && x.id === unitId) || null : null);
  if (!u) return null;
  const stats = unitStatsEntry(u, u._s || null);
  const kind = u.side === 'enemy' ? 'enemy' : (u.isToken ? 'token' : 'op');
  const chessRec = kind === 'op' ? (u.def || raw?.chess?.[u.defId] || null) : null;
  const enemyRec = kind === 'enemy' ? (u.def || raw?.enemies?.[u.defId] || null) : null;
  const tokenRec = kind === 'token' ? (u.def || raw?.tokens?.[u.defId] || raw?.backups?.tokens?.[u.defId] || null) : null;
  const name = u.name || chessRec?.name || enemyRec?.name || tokenRec?.name || u.defId || String(u.id);
  const buffs = (Array.isArray(u.buffs) ? u.buffs : []).map((b, i) => {
    const statusKey = b.status || (STATUS_LABELS[b.key] ? b.key : null);
    const title = formatBuffTitle(b, raw, i, battle, u);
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
    charId: chessRec?.charId || null,
    ownerId: u.ownerId || null,
    skin: typeof u.skin === 'string' && u.skin ? u.skin : null,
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
  };
}
