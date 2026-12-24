// The graphics chip is asked about once per page (T-assistant-7): src/core/gpu.ts keeps its name and features, not
// the adapter, for the AI engine's device check, its chunk size and Find AI models' choice of builds.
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
