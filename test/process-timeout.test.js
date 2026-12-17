/**
 * Regression tests for the two ways a version check could hang forever: a git child that is killed
 * but leaves a helper holding its inherited pipes, and a repository lock held by a task that never
 * settles.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../src/git.js';
import { GitError, RepositoryCache } from '../src/repository.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('超时后孙进程仍持有管道，runProcess 也必须结束并清掉整棵进程树', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitv-timeout-'));
  const pidFile = join(dir, 'grandchild.pid');
  const script = join(dir, 'parent.cjs');
  writeFileSync(script, [
    "const { spawn } = require('node:child_process');",
    "const fs = require('node:fs');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });",
    'fs.writeFileSync(process.argv[2], String(child.pid));',
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  try {
    let hangTimer;
    const result = await Promise.race([
      runProcess(process.execPath, [script, pidFile], { timeoutMs: 800, killGraceMs: 300, env: process.env }),
      new Promise(resolve => { hangTimer = setTimeout(() => resolve({ hung: true }), 5000); }),
    ]);
    clearTimeout(hangTimer);
    assert.equal(result.hung, undefined, '超时后 Promise 必须结束，而不是一直等 close');
    assert.equal(result.timedOut, true);
    assert.ok(existsSync(pidFile), '测试子进程应已写出孙进程 pid');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    let alive = true;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { process.kill(pid, 0); } catch { alive = false; break; }
      await wait(50);
    }
    assert.equal(alive, false, '继承管道的孙进程也必须被杀掉');
  } finally {
    if (existsSync(pidFile)) {
      try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* already gone */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('仓库任务超时后释放锁，后面的调用可以继续', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitv-lock-'));
  try {
    const repository = new RepositoryCache({ dir, timeoutMs: 8000 });
    assert.equal(await repository.exclusive('repo', async () => 'ok', { waitMs: 200, taskMs: 200 }), 'ok');
    const stuck = repository.exclusive('repo', () => new Promise(() => {}), { waitMs: 100, taskMs: 80 });
    await assert.rejects(stuck, error => error instanceof GitError && error.kind === 'timeout');
    const next = await repository.exclusive('repo', async () => 'next', { waitMs: 100, taskMs: 100 });
    assert.equal(next, 'next');
    assert.equal(repository.locks.has('repo'), false, '结束后不应留下锁记录');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('排队超过等待时限会失败，持锁者释放后新的调用仍能拿到锁', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitv-wait-'));
  try {
    const repository = new RepositoryCache({ dir, timeoutMs: 8000 });
    let release;
    const holder = repository.exclusive('repo', () => new Promise(resolve => { release = () => resolve('held'); }), { waitMs: 100, taskMs: 1000 });
    await wait(20);
    await assert.rejects(
      repository.exclusive('repo', async () => 'second', { waitMs: 60, taskMs: 200 }),
      error => error instanceof GitError && error.kind === 'timeout',
    );
    release();
    assert.equal(await holder, 'held');
    assert.equal(await repository.exclusive('repo', async () => 'after', { waitMs: 100, taskMs: 100 }), 'after');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
