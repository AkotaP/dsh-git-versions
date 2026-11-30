/**
 * The browser half ships both language columns for every string; a missing or Chinese-only
 * English column would show through only in an English UI, which no offline render catches
 * unless this test asserts it. The metadata files the plugin page reads are checked too.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Load the built bundle with the smallest React surface the module body touches. */
async function loadClient() {
  const React = {
    Fragment: 'Fragment',
    createElement: () => null,
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useEffect() {}, useLayoutEffect() {}, useMemo: factory => factory(), useCallback: fn => fn,
    useRef: value => ({ current: value }),
  };
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  };
  let loaded;
  globalThis.window = { __ModuleLoader__: { load({ factory }) { loaded = factory(name => (name === 'react' ? React : { createPortal: node => node })); } } };
  globalThis.document = { createElement: () => ({ dataset: {} }), head: { appendChild() {} }, querySelector: () => null, querySelectorAll: () => [] };
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US' }, configurable: true });
  try {
    await import(pathToFileURL(join(root, 'client.js')).href + '?locale-test=' + String(Date.now()));
    return loaded;
  } finally {
    if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
    if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    if (previous.navigator === undefined) delete Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    else Object.defineProperty(globalThis, 'navigator', previous.navigator);
  }
}

const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

test('每个文案键都有中英两列，且英文列没有中文', async () => {
  const client = await loadClient();
  const dict = client.__internals.DICT;
  const keys = Object.keys(dict);
  assert.ok(keys.length >= 130, 'dictionary looks truncated: ' + String(keys.length));
  // A unit spelling such as MiB is deliberately the same in both columns.
  const identicalIsFine = new Set(['unit.mib']);
  const bad = keys.filter(key => {
    const pair = dict[key];
    return !Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || pair[0].trim() === ''
      || typeof pair[1] !== 'string' || pair[1].trim() === '' || CJK.test(pair[1])
      || (pair[0] === pair[1] && !identicalIsFine.has(key));
  });
  assert.deepEqual(bad, [], 'keys with a missing, identical or Chinese English column');
});

test('英文与中文渲染出不同的可见文案', async () => {
  const client = await loadClient();
  const { DICT } = client.__internals;
  const fill = (template, params) => params === undefined ? template
    : Object.entries(params).reduce((out, [name, value]) => out.split('{' + name + '}').join(String(value)), template);
  const column = index => (key, params) => fill(DICT[key] === undefined ? key : DICT[key][index], params);
  const en = column(1);
  const zh = column(0);
  assert.equal(en('tabLabel'), 'Git plugin versions');
  assert.equal(zh('tabLabel'), 'Git 插件版本');
  assert.match(en('head.count', { count: 2, when: 'x' }), /Git-sourced plugins/);
  assert.match(zh('head.count', { count: 2, when: 'x' }), /Git 来源插件/);
  assert.equal(en('channel.branch'), 'branch');
  assert.equal(zh('channel.branch'), '分支');
  assert.equal(CJK.test(en('detailTitle')), false);
  assert.equal(CJK.test(zh('detailTitle')), true);
});

test('插件页展示元信息中英齐全，详情文档存在', () => {
  for (const locale of ['zh', 'en']) {
    const file = join(root, 'locale', locale + '.json');
    assert.ok(existsSync(file), 'missing ' + locale + ' locale file');
    const meta = JSON.parse(readFileSync(file, 'utf8')).meta;
    assert.equal(typeof meta.title, 'string');
    assert.equal(typeof meta.description, 'string');
    assert.ok(meta.title.trim() !== '' && meta.description.trim() !== '');
    assert.ok(existsSync(join(root, meta.detail)), 'missing detail document ' + meta.detail);
  }
  const zh = JSON.parse(readFileSync(join(root, 'locale', 'zh.json'), 'utf8')).meta;
  const en = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).meta;
  assert.equal(zh.title, 'Git 插件版本');
  assert.equal(en.title, 'Git plugin versions');
  assert.notEqual(zh.description, en.description);
});

test('文档中英互链，且安装段给出仓库地址', () => {
  const pairs = [['README.md', 'README.en.md', 'README.en.md'], ['docs/DETAIL.md', 'docs/DETAIL.en.md', 'DETAIL.en.md']];
  for (const [file, other, link] of pairs) {
    const text = readFileSync(join(root, file), 'utf8');
    assert.ok(text.includes('(' + link + ')'), file + ' does not link to ' + other);
    assert.ok(text.includes('github.com/AkotaP/dsh-git-versions'), file + ' does not name the repository');
  }
});
