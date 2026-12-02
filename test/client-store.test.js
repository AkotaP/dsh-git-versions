/**
 * The client store when two reads for one row overlap: the answer for the branch the person has
 * already left behind must not overwrite the newer selection. No DOM, no network: fetch is stubbed
 * and the built browser bundle is evaluated with the platform module loader captured.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function loadBundle() {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  let captured;
  const window = { __ModuleLoader__: { load: payload => { captured = payload; } } };
  new Function('window', source)(window);
  const React = {
    createElement: (...args) => ({ args }),
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useRef: value => ({ current: value }),
    useCallback: fn => fn,
    useMemo: fn => fn(),
  };
  const require = name => (name === 'react' ? React : { createPortal: node => node });
  return captured.factory(require);
}

const reply = (status, payload) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
  text: async () => JSON.stringify(payload),
});

test('同一条版本行连点两条分支时，旧响应不会盖住新选择', async () => {
  const bundle = loadBundle();
  const store = bundle.__internals.store;
  const loadVersions = bundle.__internals.loadVersions;
  store.rows.clear();
  store.overview = undefined;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://127.0.0.1');
    if (url.pathname.endsWith('/handshake')) return reply(200, { token: 'test-token' });
    if (url.searchParams.get('stale') === '1') return reply(404, { error: 'nothing cached' });
    const branch = url.searchParams.get('branch') ?? 'auto';
    // Branch a answers slowly; branch b answers fast, as a slow remote would let the second click win.
    const delay = branch === 'a' ? 80 : 10;
    await new Promise(resolve => setTimeout(resolve, delay));
    return reply(200, { name: 'pkg', view: 'all', limit: 10, branches: [branch], versions: [], marker: branch });
  };
  try {
    const slow = loadVersions('pkg', { branch: 'a' });
    await new Promise(resolve => setTimeout(resolve, 5));
    const fast = loadVersions('pkg', { branch: 'b' });
    await Promise.all([slow, fast]);
    const row = store.rows.get('pkg');
    assert.equal(row.branch, 'b', '最后点击的分支才是当前选择');
    assert.equal(row.phase, 'done');
    assert.equal(row.list.marker, 'b', '旧的慢响应不能覆盖新的列表');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
