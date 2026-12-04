// test/repo-update.test.js — unit and integration tests for server/http/repoUpdate.js and public/js/ui/repoUpdate.js.

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  REPO_UPDATE_PATH,
  findGitRoot,
  resolveAssetsRepoDir,
  remoteToWebUrl,
  buildCompareUrl,
  checkSingleRepo,
  createRepoUpdateChecker,
} from '../server/http/repoUpdate.js';
import { startServer } from '../server/index.js';
import {
  repoUpdateStore,
  updateSignature,
  updatedRepoLabels,
  buildUpdateCommand,
  fetchRepoUpdate,
} from '../public/js/ui/repoUpdate.js';

const LOCAL_SHA = '1111111111111111111111111111111111111111';
const REMOTE_SHA = '2222222222222222222222222222222222222222';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockExec({
  head = LOCAL_SHA,
  upstream = 'origin/master',
  symbolic = 'master',
  url = 'https://github.com/Teriss/Stronghold-Protocol.git',
  log = 'feat: latest commit\n2026-12-04T12:00:00+08:00',
  lsRemote = `${REMOTE_SHA}\trefs/heads/master\n`,
  lsRemoteOk = true,
  isAncestor = false,
} = {}) {
  const calls = [];
  const execGit = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return head ? { ok: true, code: 0, stdout: `${head}\n`, stderr: '' } : { ok: false, code: 128, stdout: '', stderr: 'bad head' };
    }
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
      return upstream ? { ok: true, code: 0, stdout: `${upstream}\n`, stderr: '' } : { ok: false, code: 128, stdout: '', stderr: 'no upstream' };
    }
    if (args[0] === 'symbolic-ref') {
      return { ok: true, code: 0, stdout: `${symbolic}\n`, stderr: '' };
    }
    if (args[0] === 'remote' && args[1] === 'get-url') {
      return url ? { ok: true, code: 0, stdout: `${url}\n`, stderr: '' } : { ok: false, code: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'log') {
      return { ok: true, code: 0, stdout: `${log}\n`, stderr: '' };
    }
    if (args[0] === 'ls-remote') {
      return lsRemoteOk ? { ok: true, code: 0, stdout: lsRemote, stderr: '' } : { ok: false, code: 128, stdout: '', stderr: 'network error' };
    }
    if (args[0] === 'merge-base') {
      return isAncestor ? { ok: true, code: 0, stdout: '', stderr: '' } : { ok: false, code: 1, stdout: '', stderr: '' };
    }
    return { ok: false, code: 1, stdout: '', stderr: 'unexpected' };
  };
  return { execGit, calls };
}

describe('repoUpdate helpers', () => {
  test('remoteToWebUrl and buildCompareUrl parse SSH and HTTPS remotes safely', () => {
    assert.equal(remoteToWebUrl('https://github.com/Teriss/Stronghold-Protocol.git'), 'https://github.com/Teriss/Stronghold-Protocol');
    assert.equal(remoteToWebUrl('git@github.com:Teriss/Stronghold-Protocol-Assets.git'), 'https://github.com/Teriss/Stronghold-Protocol-Assets');
    assert.equal(remoteToWebUrl('ssh://git@github.com/Teriss/Stronghold-Protocol.git'), 'https://github.com/Teriss/Stronghold-Protocol');
    assert.equal(remoteToWebUrl('https://user:secret@github.com/Teriss/Stronghold-Protocol.git'), 'https://github.com/Teriss/Stronghold-Protocol');
    assert.equal(remoteToWebUrl('not a url'), null);

    assert.equal(
      buildCompareUrl('https://github.com/Teriss/Stronghold-Protocol', '1111111', '2222222'),
      'https://github.com/Teriss/Stronghold-Protocol/compare/1111111...2222222',
    );
    assert.equal(buildCompareUrl('https://github.com/Teriss/Stronghold-Protocol', '1111111', '1111111'), null);
    assert.equal(buildCompareUrl('https://gitlab.example.com/a/b', '1111111', '2222222'), null);
  });

  test('findGitRoot and resolveAssetsRepoDir locate sibling Stronghold-Protocol-Assets repo', () => {
    const tmp = makeTempDir('sp-repo-detect-');
    try {
      const appDir = path.join(tmp, 'Stronghold-Protocol');
      const assetsDir = path.join(tmp, 'Stronghold-Protocol-Assets');
      fs.mkdirSync(path.join(appDir, '.git'), { recursive: true });
      fs.mkdirSync(path.join(appDir, 'public'), { recursive: true });
      fs.mkdirSync(path.join(assetsDir, '.git'), { recursive: true });
      fs.mkdirSync(path.join(assetsDir, 'public', 'assets'), { recursive: true });

      assert.equal(findGitRoot(path.join(appDir, 'public')), appDir);
      assert.equal(resolveAssetsRepoDir(appDir), assetsDir);
      assert.equal(resolveAssetsRepoDir(appDir, assetsDir), assetsDir);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('checkSingleRepo', () => {
  test('reports not_found when directory or .git is missing', async () => {
    const missing = await checkSingleRepo({ key: 'assets', name: 'Stronghold-Protocol-Assets', dir: null });
    assert.deepEqual(missing, { key: 'assets', name: 'Stronghold-Protocol-Assets', found: false, status: 'not_found', hasUpdate: false });
  });

  test('reports up_to_date, update_available, ahead, and error accurately without leaking dir paths', async () => {
    const tmp = makeTempDir('sp-repo-check-');
    try {
      fs.mkdirSync(path.join(tmp, '.git'), { recursive: true });

      const upToDate = await checkSingleRepo({
        key: 'app',
        name: 'Stronghold-Protocol',
        dir: tmp,
        execGit: makeMockExec({ head: LOCAL_SHA, lsRemote: `${LOCAL_SHA}\trefs/heads/master\n` }).execGit,
      });
      assert.equal(upToDate.status, 'up_to_date');
      assert.equal(upToDate.hasUpdate, false);
      assert.equal('dir' in upToDate, false);

      const outdated = await checkSingleRepo({
        key: 'app',
        name: 'Stronghold-Protocol',
        dir: tmp,
        execGit: makeMockExec({ head: LOCAL_SHA, lsRemote: `${REMOTE_SHA}\trefs/heads/master\n`, isAncestor: false }).execGit,
      });
      assert.equal(outdated.status, 'update_available');
      assert.equal(outdated.hasUpdate, true);
      assert.equal(outdated.localShort, '1111111');
      assert.equal(outdated.remoteShort, '2222222');
      assert.equal(outdated.compareUrl, 'https://github.com/Teriss/Stronghold-Protocol/compare/1111111...2222222');

      const ahead = await checkSingleRepo({
        key: 'app',
        name: 'Stronghold-Protocol',
        dir: tmp,
        execGit: makeMockExec({ head: LOCAL_SHA, lsRemote: `${REMOTE_SHA}\trefs/heads/master\n`, isAncestor: true }).execGit,
      });
      assert.equal(ahead.status, 'ahead');
      assert.equal(ahead.hasUpdate, false);

      const failed = await checkSingleRepo({
        key: 'assets',
        name: 'Stronghold-Protocol-Assets',
        dir: tmp,
        execGit: makeMockExec({ head: LOCAL_SHA, lsRemoteOk: false }).execGit,
      });
      assert.equal(failed.status, 'error');
      assert.equal(failed.hasUpdate, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('createRepoUpdateChecker & HTTP endpoint', () => {
  test('is lazy on construction, caches by TTL, deduplicates concurrent calls, and obeys force cooldown', async () => {
    const tmp = makeTempDir('sp-checker-');
    try {
      const appDir = path.join(tmp, 'Stronghold-Protocol');
      const assetsDir = path.join(tmp, 'Stronghold-Protocol-Assets');
      fs.mkdirSync(path.join(appDir, '.git'), { recursive: true });
      fs.mkdirSync(path.join(assetsDir, '.git'), { recursive: true });

      let clock = 1_000_000;
      let calls = 0;
      const checker = createRepoUpdateChecker({
        root: appDir,
        assetsRepoDir: assetsDir,
        cacheTtlMs: 300_000,
        minRefreshMs: 10_000,
        now: () => clock,
        checkRepo: async (target) => {
          calls++;
          return { key: target.key, name: target.name, found: true, status: target.key === 'assets' ? 'update_available' : 'up_to_date', hasUpdate: target.key === 'assets' };
        },
      });
      assert.equal(calls, 0, 'must not spawn checks on construction');

      const [r1, r2] = await Promise.all([checker.check(), checker.check()]);
      assert.equal(calls, 2, 'app + assets checked once for concurrent callers');
      assert.equal(r1.hasUpdate, true);
      assert.equal(r2.checkedAt, r1.checkedAt);

      clock += 5_000;
      await checker.check({ force: true });
      assert.equal(calls, 2, 'cooldown blocks immediate force refresh');

      clock += 10_000;
      await checker.check({ force: true });
      assert.equal(calls, 4, 'force refresh runs after cooldown');

      clock += 300_001;
      await checker.check();
      assert.equal(calls, 6, 'TTL expiry triggers refresh');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('serves GET /__update/status with Cache-Control: no-store and rejects POST with 405', async () => {
    const srv = await startServer({
      port: 0,
      quiet: true,
      repoUpdate: {
        checkRepo: async (target) => ({
          key: target.key,
          name: target.name,
          found: true,
          status: 'update_available',
          hasUpdate: true,
          branch: 'master',
          localShort: '1111111',
          remoteShort: '2222222',
        }),
      },
    });
    try {
      const res = await fetch(`${srv.url}${REPO_UPDATE_PATH}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.hasUpdate, true);
      assert.deepEqual(body.repos.map((r) => r.key), ['app', 'assets']);

      const bad = await fetch(`${srv.url}${REPO_UPDATE_PATH}`, { method: 'POST' });
      assert.equal(bad.status, 405);
    } finally {
      await srv.close();
    }
  });
});

describe('frontend repoUpdate helpers', () => {
  afterEach(() => {
    repoUpdateStore.reset();
  });

  test('updateSignature, updatedRepoLabels, buildUpdateCommand, and fetchRepoUpdate work together', async () => {
    const payload = {
      ok: true,
      checkedAt: 123456,
      hasUpdate: true,
      repos: [
        { key: 'app', name: 'Stronghold-Protocol', found: true, status: 'update_available', hasUpdate: true, remoteSha: REMOTE_SHA, remoteShort: '2222222' },
        { key: 'assets', name: 'Stronghold-Protocol-Assets', found: true, status: 'update_available', hasUpdate: true, remoteSha: LOCAL_SHA, remoteShort: '1111111' },
      ],
    };
    assert.equal(updateSignature(payload), `app:${REMOTE_SHA}|assets:${LOCAL_SHA}`);
    assert.deepEqual(updatedRepoLabels(payload.repos), ['主仓库', '资源仓库']);
    assert.equal(buildUpdateCommand(payload.repos), 'git -C Stronghold-Protocol pull && git -C Stronghold-Protocol-Assets pull');
    assert.equal(buildUpdateCommand([payload.repos[0]]), 'git pull');
    assert.equal(buildUpdateCommand([payload.repos[1]]), 'git -C ../Stronghold-Protocol-Assets pull');

    const seenUrls = [];
    const body = await fetchRepoUpdate({
      force: true,
      fetchFn: async (url) => {
        seenUrls.push(url);
        return { ok: true, json: async () => payload };
      },
    });
    assert.deepEqual(seenUrls, [`${REPO_UPDATE_PATH}?refresh=1`]);
    assert.equal(body.hasUpdate, true);
    assert.equal(repoUpdateStore.get().checked, true);
    assert.equal(repoUpdateStore.get().hasUpdate, true);
    assert.equal(repoUpdateStore.get().loading, false);
  });
});
