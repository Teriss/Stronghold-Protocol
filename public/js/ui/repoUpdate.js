// public/js/ui/repoUpdate.js — repository update watcher, home prompt, and room update button.
//
// Polls `/__update/status` (server/http/repoUpdate.js) for both Stronghold-Protocol (`app`) and
// Stronghold-Protocol-Assets (`assets`):
//   * On the home pages (Title / Lobby) when `hasUpdate` is true, automatically opens a clear prompt modal once per
//     detected update signature (and keeps a persistent update banner/pill to reopen it).
//   * Inside a waiting room (`RoomScreen`), renders a prominent amber tactical button right above the seats when
//     `hasUpdate` is true so players immediately notice and can inspect the update details.

import { useEffect } from '../../vendor/hooks.module.js';
import { html, Button, Icon, Modal } from './components.js';
import { createStore, useStore, selectRoute } from '../store.js';
import { copyText } from './clipboard.js';
import { toast } from './toasts.js';
import { t } from '../../../shared/i18n.js';

export const REPO_UPDATE_ENDPOINT = '/__update/status';
export const REPO_UPDATE_POLL_MS = 5 * 60_000;
export const DISMISS_STORAGE_KEY = 'sp.repoUpdate.dismissed';
const VISIBILITY_STALE_MS = 60_000;

export const repoUpdateStore = createStore({
  checked: false,
  loading: false,
  hasUpdate: false,
  repos: [],
  checkedAt: 0,
  modalOpen: false,
  autoPromptedSig: '',
});

/** Deterministic signature for the current set of outdated repos + remote commits, or ''. */
export function updateSignature(data) {
  if (!data || data.hasUpdate !== true || !Array.isArray(data.repos)) return '';
  const parts = data.repos
    .filter((r) => r && r.hasUpdate === true)
    .map((r) => `${r.key || r.name || 'repo'}:${r.remoteSha || r.remoteShort || 'new'}`)
    .sort();
  return parts.join('|');
}

/** Localized display labels (`主仓库` / `资源仓库`) for repos with available updates. */
export function updatedRepoLabels(repos) {
  if (!Array.isArray(repos)) return [];
  return repos
    .filter((r) => r && r.hasUpdate === true)
    .map((r) => (r.key === 'assets' ? t('资源仓库') : r.key === 'app' ? t('主仓库') : (r.name || t('仓库'))));
}

/** Copyable `git pull` command covering whichever repository currently has updates. */
export function buildUpdateCommand(repos) {
  const outdated = Array.isArray(repos) ? repos.filter((r) => r && r.hasUpdate === true) : [];
  const hasApp = outdated.some((r) => r.key === 'app');
  const hasAssets = outdated.some((r) => r.key === 'assets');
  if (hasApp && hasAssets) return 'git -C Stronghold-Protocol pull && git -C Stronghold-Protocol-Assets pull';
  if (hasAssets) return 'git -C ../Stronghold-Protocol-Assets pull';
  return 'git pull';
}

function readDismissedSig() {
  try {
    return globalThis.sessionStorage?.getItem(DISMISS_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function writeDismissedSig(sig) {
  try {
    if (sig) globalThis.sessionStorage?.setItem(DISMISS_STORAGE_KEY, sig);
    else globalThis.sessionStorage?.removeItem(DISMISS_STORAGE_KEY);
  } catch { /* private mode / node tests */ }
}

/** Fetch `/__update/status` (optionally bypassing the server TTL via `?refresh=1`) and update `repoUpdateStore`. */
export async function fetchRepoUpdate({ force = false, fetchFn } = {}) {
  const fn = fetchFn || globalThis.fetch;
  if (typeof fn !== 'function') return null;
  repoUpdateStore.set({ loading: true });
  try {
    const url = force ? `${REPO_UPDATE_ENDPOINT}?refresh=1` : REPO_UPDATE_ENDPOINT;
    const res = await fn(url, { cache: 'no-store' });
    if (!res || !res.ok) {
      repoUpdateStore.set({ loading: false });
      return null;
    }
    const body = await res.json();
    if (!body || typeof body !== 'object' || !Array.isArray(body.repos)) {
      repoUpdateStore.set({ loading: false });
      return null;
    }
    const hasUpdate = body.hasUpdate === true;
    repoUpdateStore.set({
      checked: true,
      loading: false,
      hasUpdate,
      repos: body.repos,
      checkedAt: Number(body.checkedAt) || Date.now(),
    });
    return body;
  } catch {
    repoUpdateStore.set({ loading: false });
    return null;
  }
}

/** Start periodic repository update checks (on boot, on interval, and when returning to a stale tab). */
export function startRepoUpdateWatch({ intervalMs = REPO_UPDATE_POLL_MS, fetchFn } = {}) {
  let timer = null;
  let stopped = false;
  const run = (force = false) => {
    if (stopped) return;
    void fetchRepoUpdate({ force, fetchFn });
  };
  run(false);
  if (Number.isFinite(intervalMs) && intervalMs > 0 && typeof globalThis.setInterval === 'function') {
    timer = globalThis.setInterval(() => run(false), intervalMs);
  }
  const onVisibility = () => {
    if (stopped || globalThis.document?.visibilityState !== 'visible') return;
    const last = repoUpdateStore.get().checkedAt || 0;
    if (Date.now() - last >= VISIBILITY_STALE_MS) run(false);
  };
  globalThis.document?.addEventListener?.('visibilitychange', onVisibility);
  return () => {
    stopped = true;
    if (timer != null && typeof globalThis.clearInterval === 'function') globalThis.clearInterval(timer);
    globalThis.document?.removeEventListener?.('visibilitychange', onVisibility);
  };
}

export function openRepoUpdateModal() {
  repoUpdateStore.set({ modalOpen: true });
}

export function closeRepoUpdateModal({ remember = true } = {}) {
  const st = repoUpdateStore.get();
  if (remember) {
    const sig = updateSignature(st);
    if (sig) writeDismissedSig(sig);
  }
  repoUpdateStore.set({ modalOpen: false });
}

function repoTitle(repo) {
  if (repo?.key === 'app') return t('主仓库');
  if (repo?.key === 'assets') return t('资源仓库');
  return repo?.name || t('仓库');
}

function statusMeta(repo) {
  switch (repo?.status) {
    case 'update_available':
      return { label: t('有新版本'), cls: 'is-update' };
    case 'up_to_date':
      return { label: t('已是最新'), cls: 'is-ok' };
    case 'ahead':
      return { label: t('本地领先'), cls: 'is-ok' };
    case 'not_found':
      return { label: t('未检测到'), cls: 'is-muted' };
    default:
      return { label: t('检查失败'), cls: 'is-muted' };
  }
}

export function RepoUpdateModal({ open, state, onClose }) {
  const repos = Array.isArray(state?.repos) ? state.repos : [];
  const hasUpdate = state?.hasUpdate === true;
  const cmd = buildUpdateCommand(repos);

  const recheck = async () => {
    const res = await fetchRepoUpdate({ force: true });
    if (!res) {
      toast(t('检查更新失败，请稍后重试'), 'warn');
      return;
    }
    if (!res.hasUpdate) toast(t('所有仓库均已是最新版本'), 'success');
    else toast(t('检测到新的仓库更新'), 'info');
  };

  const copyCmd = async () => {
    const ok = await copyText(cmd);
    if (ok) toast(t('已复制更新命令'), 'success');
    else toast(t('复制失败，请手动复制'), 'warn');
  };

  return html`<${Modal}
    open=${open}
    onClose=${onClose}
    title=${hasUpdate ? t('发现内容更新') : t('仓库版本状态')}
    micro="REPOSITORY UPDATE"
    tone="amber"
    class="repo-update-modal"
    width="min(7.4rem, 94vw)"
    actions=${html`
      <${Button} variant="secondary" icon="refresh" loading=${state?.loading} onClick=${recheck}>${t('重新检查')}<//>
      <${Button} variant="primary" onClick=${onClose}>${t('知道了')}<//>
    `}
  >
    <div class="repo-update">
      <p class="repo-update__lead">
        ${hasUpdate
          ? t('检测到以下关联仓库在远端有新的提交，建议拉取更新并重启服务后游玩：')
          : t('当前已检出的主仓库与资源仓库状态如下：')}
      </p>
      <div class="repo-update__list">
        ${repos.map((repo) => {
          const meta = statusMeta(repo);
          return html`<section key=${repo.key || repo.name} class=${`repo-update__card ${meta.cls}`}>
            <div class="repo-update__head">
              <div class="repo-update__title">
                <strong>${repoTitle(repo)}</strong>
                <span class="repo-update__name num">${repo.name}</span>
              </div>
              <span class=${`repo-update__badge ${meta.cls}`}>${meta.label}</span>
            </div>
            ${repo.found ? html`<div class="repo-update__meta">
              ${repo.branch ? html`<span class="num">${t('分支')} ${repo.branch}</span>` : null}
              ${repo.localShort && repo.remoteShort && repo.hasUpdate
                ? html`<span class="repo-update__diff num">${repo.localShort} → ${repo.remoteShort}</span>`
                : repo.localShort ? html`<span class="num">${t('当前')} ${repo.localShort}</span>` : null}
              ${repo.compareUrl
                ? html`<a class="repo-update__link" href=${repo.compareUrl} target="_blank" rel="noopener noreferrer">${t('查看更新内容')}</a>`
                : null}
            </div>` : html`<p class="repo-update__empty">${t('未在当前环境检测到该仓库目录')}</p>`}
            ${repo.localSubject ? html`<p class="repo-update__subject">${repo.localSubject}</p>` : null}
          </section>`;
        })}
      </div>
      ${hasUpdate ? html`<div class="repo-update__cmdbox">
        <div class="repo-update__cmdhead">
          <span>${t('更新命令')}</span>
          <${Button} size="sm" variant="secondary" icon="copy" onClick=${copyCmd}>${t('复制命令')}<//>
        </div>
        <pre class="repo-update__cmd num"><code>${cmd}</code></pre>
      </div>` : null}
    </div>
  <//>`;
}

/** Global host: auto-opens the update modal on the home pages when an unseen update arrives. */
export function RepoUpdateHost() {
  const route = useStore(selectRoute);
  const restoring = useStore((s) => !!s.ui.restoring);
  const state = useStore((s) => s, Object.is, repoUpdateStore);
  const onHome = route === 'title' || route === 'lobby';
  const sig = updateSignature(state);

  useEffect(() => {
    if (!onHome || restoring || !state.hasUpdate || !sig) return;
    if (readDismissedSig() === sig || state.autoPromptedSig === sig) return;
    repoUpdateStore.set({ modalOpen: true, autoPromptedSig: sig });
  }, [onHome, restoring, state.hasUpdate, sig, state.autoPromptedSig]);

  return html`<${RepoUpdateModal}
    open=${state.modalOpen && route !== 'game'}
    state=${state}
    onClose=${() => closeRepoUpdateModal({ remember: true })}
  />`;
}

/** Persistent home-page update notice (title banner or lobby topbar pill). */
export function HomeUpdateBanner({ variant = 'title' }) {
  const state = useStore((s) => s, Object.is, repoUpdateStore);
  if (!state.hasUpdate) return null;
  const labels = updatedRepoLabels(state.repos);

  if (variant === 'lobby') {
    return html`<button type="button" class="lobby-update-pill" data-testid="lobby-update-pill"
        onClick=${openRepoUpdateModal} title=${t('发现内容更新：点击查看详情')}>
      <span class="update-beacon" aria-hidden="true"></span>
      <${Icon} name="refresh" />
      <span class="lobby-update-pill__text">${t('有内容更新')}</span>
      ${labels.length ? html`<span class="lobby-update-pill__tags">${labels.join(' · ')}</span>` : null}
    </button>`;
  }

  return html`<button type="button" class="home-update-banner" data-testid="home-update-banner"
      onClick=${openRepoUpdateModal}>
    <span class="update-beacon" aria-hidden="true"></span>
    <${Icon} name="refresh" />
    <span class="home-update-banner__title">${t('发现内容更新')}</span>
    ${labels.length ? html`<span class="home-update-banner__tags">
      ${labels.map((label) => html`<span key=${label} class="home-update-banner__tag">${label}</span>`)}
    </span>` : null}
    <span class="home-update-banner__cta">${t('查看更新')}<${Icon} name="chevronRight" /></span>
  </button>`;
}

/** Prominent tactical update button shown above the seats inside a waiting room. */
export function RoomUpdateButton() {
  const state = useStore((s) => s, Object.is, repoUpdateStore);
  if (!state.hasUpdate) return null;
  const labels = updatedRepoLabels(state.repos);

  return html`<div class="room-update-wrap">
    <button type="button" class="room-update-btn" data-testid="room-update-btn" onClick=${openRepoUpdateModal}>
      <span class="room-update-btn__pulse" aria-hidden="true"></span>
      <${Icon} name="refresh" class="room-update-btn__icon" />
      <span class="room-update-btn__body">
        <strong>${t('检测到内容更新')}</strong>
        <span class="room-update-btn__tags">
          ${labels.map((label) => html`<span key=${label} class="room-update-btn__tag">${label}</span>`)}
        </span>
      </span>
      <span class="room-update-btn__cta">
        <span>${t('查看更新')}</span>
        <${Icon} name="chevrons" />
      </span>
    </button>
  </div>`;
}
