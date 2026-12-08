// C4 simulation hosts (DESIGN §32.11). The clock belongs to runner.js. Only the vanilla host has a Battle on the page.
import { loadBrowserSim, checkOperatorTraitRuntime } from './simLoader.js';
import { unitStatsEntry } from '../../../shared/protocol.js';
import { inspectLiveUnit } from './unitInspect.js';

/** [ASSUMED] 2 s per RPC, including construction and forceEnd (both can execute plugin hooks). */
export const WORKER_TIMEOUT_MS = 2000;
/** [ASSUMED] Trusted engine/module/data cold load can take longer; plugin code runs in a separate 2 s install RPC. */
export const WORKER_LOAD_TIMEOUT_MS = 15000;
const failure = (code, message) => Object.assign(new Error(message), { code });

export class InPageSimHost {
  constructor({ loadSim = loadBrowserSim } = {}) { this.loadSim = loadSim; this.remote = false; this.battle = null; }
  async load(cs = null, content = null) {
    this.sim = await this.loadSim(content ? { ...content, cs } : undefined);
    return this;
  }
  start(spec, opts = {}) {
    this.spec = spec;
    this.battle = this.sim.spec.createBattleFromSpec(spec, this.sim.ds, { resourceNumbers: true, ...opts });
    this.meter = this.sim.spec.attachLpMeter(this.battle);
    return this;
  }
  step(n, { slice = 0, budgetMs = 0 } = {}) {
    const b = this.battle;
    const slices = [];
    const deadline = budgetMs > 0 && typeof performance !== 'undefined' ? performance.now() + budgetMs : 0;
    let ticks = 0;
    for (; ticks < n && !b.finished; ticks++) {
      b.step();
      if (slice && (ticks + 1) % slice === 0 && ticks + 1 < n) {
        const ev = b.drainEvents() || [];
        if (ev.length) slices.push({ gt: Number(b.time) || 0, ev });
      }
      if (deadline && ticks > 0 && ((ticks + 1) & 3) === 0 && performance.now() >= deadline) {
        ticks += 1;
        break;
      }
    }
    // Lazy reads keep the vanilla runner's snapshot/event timing unchanged.
    return { get snap() { return b.snapshot(); }, get ev() { return b.drainEvents() || []; }, state: b, ticks, slices };
  }
  // Battle-local snapshot includes non-settling boss/unite layers too.
  tempLayersSnapshot() {
    return this.battle?.tempLayersSnapshot() || {};
  }
  progress() { return this.sim.spec.battleProgress(this.battle); }
  uniteLeft() { return this.sim.spec.uniteLeft(this.battle); }
  compactResult(options) {
    const s = this.sim.spec;
    const r = s.compactResult(this.battle.result());
    return typeof s.fitResult === 'function' ? s.fitResult(r, options) : r;
  }
  unitStats(id) {
    const u = this.battle?.unitById?.(id);
    return u ? unitStatsEntry(u, u._s || null) : null;
  }
  unitInspect(id) {
    return this.battle ? inspectLiveUnit(this.battle, id, this.sim?.raw || null) : null;
  }
  ownerOps(pid) {
    return (this.battle?.allyUnits || []).filter(u => u?.kind === 'op' && u.ownerId === pid && typeof u.defId === 'string').map(u => ({
      kind: 'op', ownerId: pid, defId: u.defId,
      ...(u.items?.length ? { items: [...u.items] } : {}),
      ...(u.def?.standInFor ? { standInFor: u.def.standInFor } : {}),
      ...(u.def?.diyFor && u.def.loadout?.diy ? { diy: { ...u.def.loadout.diy } } : {}),
    }));
  }
  syncPool(hp, acked) {
    this.battle?.sharedBoss?.sync?.(hp, acked);
    return { tick: this.battle?.tickCount || 0 };
  }
  /** 联防: one helper gave its half up (server `b.surrender`); the local replica drops that side too. */
  surrenderPlayer(pid) { this.battle?.surrenderPlayer?.(pid); }
  forceEnd(reason) {
    const b = this.battle;
    b?.forceEnd(reason);
    return {
      tick: b?.tickCount || 0,
      get snap() { return b?.snapshot?.() || null; },
      get ev() { return b?.drainEvents?.() || []; },
    };
  }
  stop() { this.battle = null; }
}

/** Wire state only: no engine import or engine object, including in the dev introspection hooks. */
export class WorkerSimHost {
  constructor({ workerFactory = () => new Worker(new URL('./simWorker.js', import.meta.url), { type: 'module' }),
    timeoutMs = WORKER_TIMEOUT_MS, loadTimeoutMs = WORKER_LOAD_TIMEOUT_MS, onFailure = () => {}, contentFor = null } = {}) {
    this.contentFor = contentFor;
    this.remote = true;
    this.timeoutMs = timeoutMs;
    this.loadTimeoutMs = loadTimeoutMs;
    this.onFailure = onFailure;
    this.worker = workerFactory();
    this.pending = new Map();
    this.seq = 0;
    this.stopped = false;
    this.events = [];
    this.statsCache = new Map();
    this.statsPending = new Set();
    this.inspectCache = new Map();
    this.inspectPending = new Set();
    this._meta = null;
    this._ops = null;
    this.battle = {
      snapshot: () => this.packet?.snap,
      drainEvents: () => this.events.splice(0),
      fieldMeta: () => this._meta || this.packet?.meta || { units: [] },
      getPlayer: pid => this.packet?.players?.[pid],
    };
    this.worker.onmessage = ({ data }) => {
      const p = this.pending.get(data?.id);
      if (!p) return;
      this.pending.delete(data.id);
      clearTimeout(p.timer);
      if (data.error) { const err = failure(data.error.code || 'PLUGIN_WORKER_FAILED', data.error.message); p.reject(err); this.fail(err); }
      else p.resolve(data.value);
    };
    this.worker.onerror = () => this.fail(failure('PLUGIN_WORKER_FAILED', 'simulation worker failed'));
    this.worker.onmessageerror = () => this.fail(failure('PLUGIN_WORKER_FAILED', 'simulation worker message failed'));
  }
  rpc(method, args = [], timeoutMs = this.timeoutMs) {
    if (this.stopped) return Promise.reject(failure('PLUGIN_WORKER_STOPPED', 'simulation worker stopped'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(failure('PLUGIN_WORKER_TIMEOUT', `simulation worker ${method} exceeded ${timeoutMs} ms`)), timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.worker.postMessage({ id, method, args }); } catch (err) { this.fail(err); }
    });
  }
  fail(err) { if (this.stopped) return; this.stop(err); this.onFailure(err); }
  async load(cs, content = null) {
    content ||= await this.contentFor?.(cs);
    if (!content || content.cs !== cs || !content.data) throw failure('PLUGIN_WORKER_FAILED', 'no checked content set');
    this.cs = cs;
    const traitRuntimeVerified = await checkOperatorTraitRuntime(content.data);
    const ready = await this.rpc('load', [{ ...content, cs, traitRuntimeVerified }], this.loadTimeoutMs);
    if (ready.install) await this.rpc('install');
    return this;
  }
  accept(packet) {
    this.packet = packet;
    if (packet.meta) this._meta = packet.meta;
    if (packet.ops) this._ops = packet.ops;
    this.events.push(...packet.ev);
    // Keep cached `_meta.units` up to date with spawned units so synchronous `fieldMeta()` reads
    // (tab-return re-entry, switching back to an earlier battle) never miss units spawned after t = 0.
    if (this._meta && Array.isArray(this._meta.units)) {
      const mergeBatch = (list) => {
        if (!Array.isArray(list)) return;
        for (const ev of list) {
          if (!Array.isArray(ev) || ev[0] !== 'spawn' || !ev[1] || ev[1].id == null) continue;
          const info = ev[1];
          const idx = this._meta.units.findIndex((u) => u && u.id === info.id);
          if (idx >= 0) this._meta.units[idx] = info;
          else this._meta.units.push(info);
        }
      };
      for (const sl of Array.isArray(packet.slices) ? packet.slices : []) mergeBatch(sl?.ev);
      mergeBatch(packet.ev);
    }
    Object.assign(this.battle, packet.state);
    this.meter = packet.meter;
    return packet;
  }
  async refreshMeta() {
    if (this.stopped) return this._meta || { units: [] };
    const meta = await this.rpc('fieldMeta', []);
    if (meta && typeof meta === 'object') this._meta = meta;
    return this._meta || { units: [] };
  }
  async start(spec, opts = {}) {
    this.spec = spec;
    // A reused worker still has the previous battle's events and stat RPCs. Drop them after `start` returns so a
    // step that was already in flight cannot append onto the new battle, and ignore stat replies from the old one.
    this.statsGeneration = (this.statsGeneration || 0) + 1;
    this.statsPending.clear();
    this.inspectPending.clear();
    const packet = await this.rpc('start', [spec, { metrics: !!opts?.metrics }]);
    this.events.length = 0;
    this.statsCache.clear();
    this.inspectCache.clear();
    this.accept(packet);
    return this;
  }
  async step(n, opts) { return this.accept(await this.rpc('step', [n, opts])); }
  combatMetrics() { return this.packet?.combatMetrics || null; }
  stopCombatMetrics() { return this.rpc('stopMetrics', []).catch(() => {}); }
  tempLayersSnapshot() {
    if (this.stopped) return {};
    return Object.fromEntries(Object.entries(this.packet?.tempLayersSnapshot || {}).map(([pid, own]) => [pid, { ...own }]));
  }
  progress() { return this.packet.progress; }
  uniteLeft() { return this.packet.left; }
  compactResult() { return this.packet.result; }
  unitStats(id) {
    if (!this.stopped && !this.statsPending.has(id)) {
      this.statsPending.add(id);
      const generation = this.statsGeneration || 0;
      this.rpc('unitStats', [id]).then(v => {
        if (generation === (this.statsGeneration || 0)) this.statsCache.set(id, v);
      }, () => {}).finally(() => {
        if (generation === (this.statsGeneration || 0)) this.statsPending.delete(id);
      });
    }
    return this.statsCache.get(id) || null;
  }
  unitInspect(id) {
    if (!this.stopped && !this.inspectPending.has(id)) {
      this.inspectPending.add(id);
      const generation = this.statsGeneration || 0;
      this.rpc('unitInspect', [id]).then(v => {
        if (generation === (this.statsGeneration || 0)) this.inspectCache.set(id, v);
      }, () => {}).finally(() => {
        if (generation === (this.statsGeneration || 0)) this.inspectPending.delete(id);
      });
    }
    return this.inspectCache.get(id) || null;
  }
  ownerOps(pid) { return this._ops?.[pid] || this.packet?.ops?.[pid] || []; }
  syncPool(hp, acked) { return this.rpc('syncPool', [hp, acked]).catch(() => null); }
  async surrenderPlayer(pid) { this.accept(await this.rpc('surrender', [pid])); }
  async forceEnd(reason) {
    const pkt = this.accept(await this.rpc('forceEnd', [reason]));
    return { ...pkt, tick: pkt?.state?.tickCount ?? (this.battle?.tickCount || 0) };
  }
  stop(err = failure('PLUGIN_WORKER_STOPPED', 'simulation worker stopped')) {
    if (this.stopped) return;
    this.stopped = true;
    this.worker.terminate();
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }
}
