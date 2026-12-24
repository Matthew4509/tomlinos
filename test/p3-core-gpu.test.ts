// The graphics chip is asked about once per page (T-assistant-7): src/core/gpu.ts keeps its name and features, not
// the adapter, for the AI engine's device check, its chunk size and Find AI models' choice of builds.
// Also T-assistant-8: AI settings use orderModels, and the money format sits with the shared key tiles.
// Run: node --test test/p3-core-gpu.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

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
