/**
 * The settings form writes a volatile field into the running plugin instead of remounting it,
 * so the cache and the resolver must read their limits through the live view on every use.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RepositoryCache } from '../src/repository.js';
import { VersionResolver } from '../src/versions.js';

/** A live view over mutable state, the shape index.js hands the cache and the resolver. */
function liveView(initial) {
  const state = { ...initial };
  const view = {};
  for (const field of Object.keys(initial)) {
    Object.defineProperty(view, field, { enumerable: true, get: () => state[field] });
  }
  return { view, state };
}

test('RepositoryCache 每次调用都重新读取上限与超时', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gitv-live-'));
  try {
    const { view, state } = liveView({ cacheBytes: 2048 * 1024 * 1024, timeoutMs: 12000 });
    const cache = new RepositoryCache({ dir, config: view });
    assert.equal(cache.maxBytes, 2048 * 1024 * 1024);
    assert.equal(cache.timeoutMs, 12000);
    state.cacheBytes = 128 * 1024 * 1024;
    state.timeoutMs = 3000;
    cache.applyConfig();
    assert.equal(cache.maxBytes, 128 * 1024 * 1024);
    assert.equal(cache.timeoutMs, 3000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('VersionResolver 每次 list 前重新读取配置', async () => {
  const { view, state } = liveView({ indexTtlMs: 1000, maxVersions: 7, concurrency: 3, timeoutMs: 9000, verifyManifests: false, includePrerelease: true });
  const resolver = new VersionResolver({ repository: {}, runtimeVersion: '0.2.3-alpha.2', config: view });
  assert.equal(resolver.maxVersions, 7);
  assert.equal(resolver.concurrency, 3);
  assert.equal(resolver.verifyManifests, false);
  assert.equal(resolver.includePrerelease, true);
  state.maxVersions = 12;
  state.includePrerelease = false;
  resolver.applyConfig();
  assert.equal(resolver.maxVersions, 12);
  assert.equal(resolver.includePrerelease, false);
});
