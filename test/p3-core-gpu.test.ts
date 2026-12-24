// The graphics chip is asked about once per page (T-assistant-7): src/core/gpu.ts keeps its name and features, not
// the adapter, for the AI engine's device check, its chunk size and Find AI models' choice of builds.
// Also T-assistant-8: AI settings use orderModels, and the money format sits with the shared key tiles; and
// T-aimodels-2: Find AI models keeps what it read about each repository.
// Run: node --test test/p3-core-gpu.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the chip is asked once; its name and half precision come from that one answer', async () => {
  let asked = 0;
  Object.defineProperty(globalThis.navigator, 'gpu', {
    configurable: true,
    value: { async requestAdapter() { asked++; return { features: new Set(['shader-f16']), info: { vendor: 'acme', architecture: 'gen9', description: '' } }; } },
  });
  try {
    const { gpuFacts, hasHalfPrecision } = await import('../src/core/gpu.ts');
    const [a, b, half] = await Promise.all([gpuFacts(), gpuFacts(), hasHalfPrecision()]);
    assert.equal(asked, 1);
    assert.equal(a, b);
    assert.equal(a?.chip, 'acme gen9');
    assert.equal(half, true);
  } finally {
    delete (globalThis.navigator as unknown as Record<string, unknown>).gpu;
  }
});

test('T-assistant-8: AI settings list models in Chat\'s order (orderModels), hidden ones kept; money lives with the key tiles', async () => {
  const { readFileSync } = await import('node:fs');
  const { orderModels } = await import('../src/apps/assistant/prefs.ts');
  const models = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const prefs = { favourites: ['c'], hidden: ['b'] } as unknown as Parameters<typeof orderModels>[1];
  assert.deepEqual(orderModels(models, { ...prefs, hidden: [] }).map(m => m.id), ['c', 'a', 'b'], 'the hidden one stays, so it can be shown again');
  const settings = readFileSync('src/apps/assistant/aisettings.ts', 'utf8');
  assert.match(settings, /orderModels\(models, \{ \.\.\.prefs, hidden: \[\] \}\)/);
  assert.equal(settings.match(/from '\.\/engine\.ts'/g)?.length, 1, 'engine.ts is imported once');
  assert.doesNotMatch(readFileSync('src/apps/assistant/keytile.ts', 'utf8'), /from '\.\/claude\.ts'/, 'the shared tile does not reach into one service');
});

test('T-aimodels-2: a repository read once is not asked again; one that could not be read is asked again after a while', async () => {
  const { describeCache } = await import('../src/apps/aimodels.ts');
  let clock = 0;
  const asked: string[] = [];
  const cache = describeCache(async item => {
    asked.push(item.repo);
    return { ...item, name: item.repo, uploader: 'x', bytes: 1, quant: '', type: '', context: null, lib: null, unreadable: item.repo === 'off/line' };
  }, () => clock);
  const item = (repo: string, downloads = 1) => ({ repo, downloads, likes: 0, updated: '' });
  await cache(item('a/one'));
  const again = await cache(item('a/one', 99));
  assert.equal(again.downloads, 99, 'the counts come from the newest listing');
  await cache(item('off/line'));
  await cache(item('off/line'));
  assert.deepEqual(asked, ['a/one', 'off/line']);
  clock = 31_000;
  await cache(item('off/line'));
  await cache(item('a/one'));
  assert.deepEqual(asked, ['a/one', 'off/line', 'off/line'], 'only the unreadable one is asked again');
  assert.match(readFileSync('src/apps/aimodels.ts', 'utf8'), /const MOST_PER_PRESS = 48;/);
});

test('T-aimodels-2 with T-aimodels-4: a read stopped by a newer search is not kept, so the next search reads it again', async () => {
  const { describeCache } = await import('../src/apps/aimodels.ts');
  const asked: string[] = [];
  let stop = true;
  const cache = describeCache(async item => {
    asked.push(item.repo);
    const found = { ...item, name: item.repo, uploader: 'x', bytes: 1, quant: '', type: '', context: null, lib: null, unreadable: stop };
    return stop ? { ...found, stopped: true } : found;
  }, () => 0);
  const item = { repo: 'a/one', downloads: 1, likes: 0, updated: '' };
  await cache(item);
  stop = false;
  const next = await cache(item);
  assert.equal(next.unreadable, false, 'read again, whole');
  await cache(item);
  assert.deepEqual(asked, ['a/one', 'a/one'], 'the whole read is then kept');
});
