// Local-first remote host connection UI ("连接房主"):
// Shown ONLY when this page is served by the user's own local Node server on loopback (GET /__remote/status answers
// { available: true }). Non-local visitors connecting to a host get 404 and never see this UI.

import { useEffect, useState } from '../../vendor/hooks.module.js';
import { html, Button, Icon, Modal, TextField } from './components.js';
import { createStore, useStore, loadPref, savePref } from '../store.js';
import { toast } from './toasts.js';
import { t, N_ } from '../../../shared/i18n.js';

const RECENT_PREF = 'remoteHosts';
const RECENT_MAX = 5;
const POLL_MS = 2000;

const ERROR_TEXT = Object.freeze({
  INVALID_TARGET: N_('请输入有效的房主地址，例如 192.168.1.5:3000'),
  SELF_TARGET: N_('不能连接到当前本地服务器自身'),
  HOST_TIMEOUT: N_('连接房主超时，请检查虚拟局域网或防火墙设置'),
  HOST_UNREACHABLE: N_('无法连接到该房主地址，请确认房主已启动游戏且网络互通'),
  NOT_SP_HOST: N_('目标地址不是卫戍协议服务器'),
  HOST_HTTP: N_('房主服务器返回异常响应'),
  FORBIDDEN: N_('仅限本机访问该操作'),
});

const remoteStore = createStore({
  checked: false,
  available: false,
  active: false,
  target: null,
  targetHost: null,
  hostInfo: null,
  local: null,
  compatible: null,
  stats: null,
});

let probePromise = null;

/** Format byte count cleanly (B / KB / MB / GB). */
export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${Math.max(0, Math.round(n))} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Read recent remote host targets from localStorage. */
export function loadRecentHosts() {
  const raw = loadPref(RECENT_PREF, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((x) => typeof x === 'string' && x.trim()).slice(0, RECENT_MAX);
}

function rememberHost(host) {
  const v = String(host || '').trim();
  if (!v) return;
  const next = [v, ...loadRecentHosts().filter((x) => x !== v)].slice(0, RECENT_MAX);
  savePref(RECENT_PREF, next);
}

/** Fetch `/__remote/status` and update the module store. Never throws. */
export async function refreshRemoteStatus() {
  try {
    const res = await fetch('/__remote/status', { cache: 'no-store' });
    if (!res || !res.ok) {
      remoteStore.set({ checked: true, available: false, active: false });
      return null;
    }
    const data = await res.json();
    if (!data || data.available !== true) {
      remoteStore.set({ checked: true, available: false, active: false });
      return null;
    }
    remoteStore.set({
      checked: true,
      available: true,
      active: !!data.active,
      target: data.target || null,
      targetHost: data.targetHost || null,
      hostInfo: data.hostInfo || null,
      local: data.local || null,
      compatible: data.compatible || null,
      stats: data.stats || null,
    });
    return data;
  } catch {
    remoteStore.set({ checked: true, available: false, active: false });
    return null;
  }
}

function ensureProbed() {
  if (!probePromise) probePromise = refreshRemoteStatus();
  return probePromise;
}

function useRemoteHostState() {
  const state = useStore((s) => s, Object.is, remoteStore);
  useEffect(() => { void ensureProbed(); }, []);
  return state;
}

function errorMessageOf(code) {
  return ERROR_TEXT[code] ? t(ERROR_TEXT[code]) : t('连接房主失败，请重试');
}

export function RemoteHostModal({ open, onClose }) {
  const st = useRemoteHostState();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recent, setRecent] = useState(() => loadRecentHosts());

  useEffect(() => {
    if (!open) return undefined;
    setError('');
    setRecent(loadRecentHosts());
    if (st.targetHost && !input) setInput(st.targetHost);
    void refreshRemoteStatus();
    const id = setInterval(() => { void refreshRemoteStatus(); }, POLL_MS);
    return () => clearInterval(id);
  }, [open]);

  const doConnect = async (raw = input) => {
    const target = String(raw || '').trim();
    if (!target) { setError(t('请输入有效的房主地址，例如 192.168.1.5:3000')); return; }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/__remote/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SP-Remote': '1' },
        body: JSON.stringify({ target }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        setError(errorMessageOf(body?.code));
        return;
      }
      rememberHost(body.targetHost || body.target || target);
      toast(t('已连接到房主 {host}，正在切换…', { host: body.targetHost || body.target }), 'success');
      const nextUrl = body.roomCode ? `/?room=${encodeURIComponent(body.roomCode)}` : '/';
      location.href = nextUrl;
    } catch {
      setError(t('连接房主失败，请重试'));
    } finally {
      setBusy(false);
    }
  };

  const doDisconnect = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/__remote/disconnect', {
        method: 'POST',
        headers: { 'X-SP-Remote': '1' },
      });
      if (!res.ok) {
        setError(t('断开连接失败，请重试'));
        return;
      }
      toast(t('已返回本地服务器'), 'info');
      location.href = '/';
    } catch {
      setError(t('断开连接失败，请重试'));
    } finally {
      setBusy(false);
    }
  };

  const hits = st.stats?.localHits || 0;
  const saved = st.stats?.localBytes || 0;
  const remoteHits = st.stats?.remoteHits || 0;
  const remoteBytes = st.stats?.remoteBytes || 0;
  const contentSame = st.compatible?.content === true;
  const uiSame = st.compatible?.protocol !== false && st.compatible?.app !== false;

  return html`<${Modal} open=${open} onClose=${onClose} title=${t('本地联机 · 连接房主')} class="remote-host-modal"
    actions=${html`
      ${st.active ? html`<${Button} variant="secondary" disabled=${busy} onClick=${doDisconnect}>${t('断开并返回本地')}<//>` : null}
      <${Button} onClick=${onClose}>${t('关闭')}<//>
    `}>
    <div class="remote-host">
      <p class="remote-host__desc">${t('通过本机服务连接房主：你本地已有的素材、音频、模型和数据将直接从本机读取，仅向房主下载缺失或有差异的资源。')}</p>

      ${st.active ? html`<div class="remote-host__status is-active">
        <div class="remote-host__status-head">
          <span class="status-dot is-on"></span>
          <strong>${t('当前已连接房主：{host}', { host: st.targetHost || st.target })}</strong>
          ${st.hostInfo?.app ? html`<span class="remote-host__ver">v${st.hostInfo.app}</span>` : null}
        </div>
        <div class="remote-host__stats">
          <span>${t('本地命中：{count} 次（节省 {size}）', { count: hits, size: formatBytes(saved) })}</span>
          <span>${t('房主回源：{count} 次（下载 {size}）', { count: remoteHits, size: formatBytes(remoteBytes) })}</span>
        </div>
        <div class="remote-host__compat">
          ${contentSame && uiSame
            ? html`<span class="remote-host__tag is-ok">${t('核心数据与版本一致 · 全部支持本地复用')}</span>`
            : html`<span class="remote-host__tag is-warn">${t('版本或数据与房主存在差异 · 已自动从房主同步战斗代码，相同素材仍优先读本地')}</span>`}
        </div>
      </div>` : html`<div class="remote-host__status">
        <div class="remote-host__status-head">
          <span class="status-dot is-on"></span>
          <span>${t('当前运行在本地服务器')}</span>
        </div>
      </div>`}

      <div class="remote-host__form">
        <${TextField} label=${t('房主地址或邀请链接')} micro="HOST ADDRESS" icon="link"
          value=${input} placeholder=${t('例如 192.168.1.5:3000 或粘贴邀请链接')}
          onInput=${(v) => { setInput(v); if (error) setError(''); }}
          onEnter=${() => { if (!busy) void doConnect(); }} />
        <${Button} variant="primary" block=${true} disabled=${busy || !input.trim()} onClick=${() => void doConnect()}>
          ${busy ? t('正在连接房主…') : st.active ? t('切换到该房主') : t('连接房主')}
        <//>
        ${error ? html`<p class="remote-host__err" role="alert">${error}</p>` : null}
      </div>

      ${recent.length ? html`<div class="remote-host__recent">
        <span class="remote-host__recent-label">${t('最近连接')}</span>
        <div class="remote-host__recent-list">
          ${recent.map((addr) => html`<button type="button" key=${addr} class="remote-host__chip" disabled=${busy}
            onClick=${() => { setInput(addr); setError(''); }}>${addr}</button>`)}
        </div>
      </div>` : null}
    </div>
  <//>`;
}

/** Title-screen entry button beside ResourceManagerButton. Hidden for non-local clients. */
export function RemoteHostTitleButton() {
  const st = useRemoteHostState();
  const [open, setOpen] = useState(false);
  if (!st.available) return null;
  const label = st.active
    ? t('已连房主：{host}', { host: st.targetHost || st.target })
    : t('连接房主');
  return html`
    <${Button} variant=${st.active ? 'primary' : 'secondary'} size="sm" icon="link"
      class=${`remote-host-btn${st.active ? ' is-active' : ''}`}
      data-testid="remote-host-open"
      onClick=${() => setOpen(true)}>${label}<//>
    <${RemoteHostModal} open=${open} onClose=${() => setOpen(false)} />
  `;
}

/** Lobby top-bar compact button/pill. Hidden for non-local clients. */
export function RemoteHostLobbyChip() {
  const st = useRemoteHostState();
  const [open, setOpen] = useState(false);
  if (!st.available) return null;
  const title = st.active
    ? t('已连接房主 {host} · 本地命中 {count} 次（节省 {size}）', {
      host: st.targetHost || st.target,
      count: st.stats?.localHits || 0,
      size: formatBytes(st.stats?.localBytes || 0),
    })
    : t('本地联机 · 连接房主');
  return html`
    <button type="button"
      class=${`remote-host-pill tapx${st.active ? ' is-active' : ''}`}
      data-testid="remote-host-chip"
      title=${title}
      onClick=${() => setOpen(true)}>
      <${Icon} name="link" />
      <span>${st.active ? t('房主：{host}', { host: st.targetHost || st.target }) : t('连接房主')}</span>
    </button>
    <${RemoteHostModal} open=${open} onClose=${() => setOpen(false)} />
  `;
}
