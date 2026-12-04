// server/http/repoUpdate.js — read-only repository update checker for Stronghold-Protocol and Stronghold-Protocol-Assets.
// (i18n-ignore-file: HTTP JSON endpoint and server logs only; UI strings live in public/js/ui/repoUpdate.js)

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sendError, sendJson } from './common.js';
import { noopLog } from './config.js';

export const REPO_UPDATE_PATH = '/__update/status';
export const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
export const DEFAULT_MIN_REFRESH_MS = 10_000;
export const DEFAULT_GIT_TIMEOUT_MS = 10_000;

const HEX40 = /^[0-9a-f]{40}$/i;

/** Walk upward from `startDir` until a `.git` entry exists; return resolved dir or null. */
export function findGitRoot(startDir) {
  if (!startDir || typeof startDir !== 'string') return null;
  let cur = path.resolve(startDir);
  for (;;) {
    try {
      if (fs.existsSync(path.join(cur, '.git'))) return cur;
    } catch {
      return null;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * Resolve the git root of the Stronghold-Protocol-Assets repository.
 * Order: explicitDir / SP_ASSETS_REPO_DIR -> realpath(appRoot/public/assets) -> sibling ../Stronghold-Protocol-Assets.
 */
export function resolveAssetsRepoDir(appRoot, explicitDir = null) {
  const appGit = findGitRoot(appRoot) || (appRoot ? path.resolve(appRoot) : null);
  const envDir = explicitDir || process.env.SP_ASSETS_REPO_DIR || null;
  if (envDir) {
    return findGitRoot(path.resolve(envDir));
  }
  if (!appRoot) return null;

  const publicAssets = path.join(appRoot, 'public', 'assets');
  try {
    const real = fs.realpathSync(publicAssets);
    const hit = findGitRoot(real);
    if (hit && hit !== appGit) return hit;
  } catch { /* absent or unresolvable */ }

  const sibling = path.resolve(appRoot, '..', 'Stronghold-Protocol-Assets');
  const sibHit = findGitRoot(sibling);
  if (sibHit && sibHit !== appGit) return sibHit;

  return null;
}

/** Convert an ssh/https git remote URL to a safe web URL (without trailing .git), or null. */
export function remoteToWebUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  const scp = /^git@([^:]+):(.+?)(?:\.git)?$/i.exec(s);
  if (scp) return `https://${scp[1]}/${scp[2]}`;
  const ssh = /^ssh:\/\/(?:[^@]+@)?([^/]+)\/(.+?)(?:\.git)?$/i.exec(s);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      u.username = '';
      u.password = '';
      return u.href.replace(/\.git\/?$/i, '').replace(/\/+$/, '');
    } catch {
      return null;
    }
  }
  return null;
}

/** Build a GitHub compare URL when `webUrl` is GitHub and the short SHAs differ. */
export function buildCompareUrl(webUrl, localShort, remoteShort) {
  if (!webUrl || !localShort || !remoteShort || localShort === remoteShort) return null;
  try {
    const u = new URL(webUrl);
    if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'github.com') return null;
    const clean = webUrl.replace(/\/+$/, '');
    return `${clean}/compare/${encodeURIComponent(localShort)}...${encodeURIComponent(remoteShort)}`;
  } catch {
    return null;
  }
}

/** Run `git` non-interactively with timeout; never throws. */
export function defaultExecGit(args, { cwd, timeoutMs = DEFAULT_GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      },
      (err, stdout = '', stderr = '') => {
        if (!err) {
          resolve({ ok: true, code: 0, stdout: String(stdout), stderr: String(stderr) });
          return;
        }
        const code = Number.isInteger(err.code) ? err.code : 1;
        resolve({ ok: false, code, stdout: String(stdout), stderr: String(stderr || err.message || '') });
      },
    );
  });
}

/** Check one local git repository against its remote tracking branch without mutating git state. */
export async function checkSingleRepo({ key, name, dir, execGit = defaultExecGit }) {
  if (!dir) {
    return { key, name, found: false, status: 'not_found', hasUpdate: false };
  }
  let hasGit = false;
  try {
    hasGit = fs.existsSync(path.join(dir, '.git'));
  } catch {
    hasGit = false;
  }
  if (!hasGit) {
    return { key, name, found: false, status: 'not_found', hasUpdate: false };
  }

  const headRes = await execGit(['rev-parse', 'HEAD'], { cwd: dir });
  const localSha = headRes.ok ? headRes.stdout.trim() : '';
  if (!HEX40.test(localSha)) {
    return { key, name, found: true, status: 'error', hasUpdate: false };
  }
  const localShort = localSha.slice(0, 7);

  let remote = 'origin';
  let branch = '';
  const upRes = await execGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { cwd: dir });
  const upstream = upRes.ok ? upRes.stdout.trim() : '';
  const slash = upstream.indexOf('/');
  if (slash > 0 && slash < upstream.length - 1) {
    remote = upstream.slice(0, slash);
    branch = upstream.slice(slash + 1);
  } else {
    const symRes = await execGit(['symbolic-ref', '--short', 'HEAD'], { cwd: dir });
    branch = (symRes.ok ? symRes.stdout.trim() : '') || 'master';
  }

  const [urlRes, logRes, lsRes] = await Promise.all([
    execGit(['remote', 'get-url', remote], { cwd: dir }),
    execGit(['log', '-1', '--format=%s%n%cI', 'HEAD'], { cwd: dir }),
    execGit(['ls-remote', '--heads', remote, `refs/heads/${branch}`], { cwd: dir }),
  ]);

  const webUrl = urlRes.ok ? remoteToWebUrl(urlRes.stdout) : null;
  const logLines = logRes.ok ? logRes.stdout.trim().split(/\r?\n/) : [];
  const localSubject = logLines[0] ? logLines[0].trim() : '';
  const localDate = logLines[1] ? logLines[1].trim() : '';

  const lsFirstLine = lsRes.ok ? lsRes.stdout.trim().split(/\r?\n/).find(Boolean) : '';
  const remoteSha = lsFirstLine ? lsFirstLine.trim().split(/\s+/)[0] : '';
  if (!lsRes.ok || !HEX40.test(remoteSha)) {
    return {
      key, name, found: true, status: 'error', hasUpdate: false,
      branch, remote, localSha, remoteSha: null, localShort, remoteShort: null,
      localSubject, localDate, webUrl, compareUrl: null,
    };
  }

  const remoteShort = remoteSha.slice(0, 7);
  let status;
  let hasUpdate = false;
  if (remoteSha.toLowerCase() === localSha.toLowerCase()) {
    status = 'up_to_date';
  } else {
    const ancRes = await execGit(['merge-base', '--is-ancestor', remoteSha, 'HEAD'], { cwd: dir });
    if (ancRes.ok) {
      status = 'ahead';
    } else {
      status = 'update_available';
      hasUpdate = true;
    }
  }

  return {
    key, name, found: true, status, hasUpdate,
    branch, remote,
    localSha, remoteSha, localShort, remoteShort,
    localSubject, localDate, webUrl,
    compareUrl: hasUpdate ? buildCompareUrl(webUrl, localShort, remoteShort) : null,
  };
}

/** Does query ask to bypass the cache (`refresh`, `refresh=1`, `refresh=true`)? */
const wantsRefresh = (query) => /(?:^|&)refresh(?:=(?:1|true|yes))?(?:&|$)/i.test(query || '');

/**
 * Create the lazy, cached repository update checker + HTTP route handler (`GET /__update/status`).
 * Never spawns git on construction.
 */
export function createRepoUpdateChecker({
  root,
  assetsRepoDir = null,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  minRefreshMs = DEFAULT_MIN_REFRESH_MS,
  execGit = defaultExecGit,
  checkRepo = null,
  now = () => Date.now(),
  log = noopLog,
} = {}) {
  const appRoot = root ? path.resolve(root) : null;
  let cache = null;
  let inFlight = null;

  const runCheck = async () => {
    const appDir = findGitRoot(appRoot);
    const assetsDir = resolveAssetsRepoDir(appRoot, assetsRepoDir);
    const targets = [
      { key: 'app', name: 'Stronghold-Protocol', dir: appDir },
      { key: 'assets', name: 'Stronghold-Protocol-Assets', dir: assetsDir },
    ];
    const checkOne = checkRepo || ((t) => checkSingleRepo({ ...t, execGit }));
    const repos = await Promise.all(targets.map(async (target) => {
      try {
        return await checkOne(target);
      } catch (err) {
        log.warn?.(`[repo-update] check failed for ${target.key}:`, err?.message || err);
        return { key: target.key, name: target.name, found: !!target.dir, status: 'error', hasUpdate: false };
      }
    }));
    const checkedAt = now();
    const hasUpdate = repos.some((r) => r?.hasUpdate === true);
    const result = { ok: true, checkedAt, hasUpdate, repos };
    cache = result;
    return result;
  };

  async function check({ force = false } = {}) {
    const tNow = now();
    if (cache) {
      const age = tNow - cache.checkedAt;
      if (!force && age < cacheTtlMs) return cache;
      if (force && age < minRefreshMs) return cache;
    }
    if (inFlight) return inFlight;
    inFlight = runCheck().finally(() => { inFlight = null; });
    return inFlight;
  }

  function handles(rawPath) {
    return rawPath === REPO_UPDATE_PATH;
  }

  async function handle(req, res, _rawPath, query) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendError(req, res, 405, '不支持的请求方法 · Method not allowed');
      return;
    }
    const report = await check({ force: wantsRefresh(query) });
    res.setHeader('Cache-Control', 'no-store');
    sendJson(req, res, 200, report);
  }

  return { check, handles, handle };
}
