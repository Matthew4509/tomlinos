// Find AI models' recommendations (assistant/suggest.ts) and its "Made to use tools" filter (assistant/hfsearch.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommendedGroup, RUNNER_PICKS, runnerSearch, SUGGESTED } from '../src/apps/assistant/suggest.ts';
import { passes, usesTools, type Found } from '../src/apps/assistant/hfsearch.ts';

test('a computer is shown the group with Qwen 3.5 4B (its default); a phone or no WebGPU the small ones', () => {
  const big = SUGGESTED[recommendedGroup({ phone: false, webgpu: true })];
  assert.ok(big.models.some(m => m.base === 'Qwen3.5-4B'));
  assert.equal(recommendedGroup({ phone: true, webgpu: true }), 0);
  assert.equal(recommendedGroup({ phone: false, webgpu: false }), 0);
  assert.equal(recommendedGroup(null), 0);
});

test('the three Local runner picks are the mixture-of-experts models tested, each with a search for its files', () => {
  assert.deepEqual(RUNNER_PICKS.map(p => p.name), ['Qwen4 35B-A3B', 'Qwen3.6 35B-A3B', 'LFM2.5 24B-A2B']);
  for (const p of RUNNER_PICKS) {
    assert.ok(p.active <= 3 && p.total >= 20, p.name);
    const url = new URL(runnerSearch(p));
    assert.equal(url.origin, 'https://huggingface.co');
    assert.match(url.searchParams.get('search') ?? '', /^[\w.-]+ GGUF$/);
  }
  assert.equal(new URL(runnerSearch(RUNNER_PICKS[0])).searchParams.get('search'), 'Qwen4-35B-A3B GGUF');
});

test('"Made to use tools" keeps the families trained for tool calls and drops the rest', () => {
  for (const yes of ['mlc-ai/Qwen3.5-4B-q4f32_1-MLC', 'mlc-ai/Qwen2.5-7B-Instruct-q4f16_1-MLC', 'mlc-ai/Llama-3.2-3B-Instruct-q4f16_1-MLC', 'mlc-ai/Hermes-3-Llama-3.1-8B-q4f16_1-MLC', 'mlc-ai/Phi-4-mini-instruct-q4f16_1-MLC']) assert.ok(usesTools(yes), yes);
  for (const no of ['mlc-ai/gemma-2-2b-it-q4f32_1-MLC', 'mlc-ai/SmolLM2-360M-Instruct-q4f16_1-MLC', 'mlc-ai/TinyLlama-1.1B-Chat-v1.0-q4f16_1-MLC']) assert.equal(usesTools(no), false, no);
  const m = { repo: 'mlc-ai/gemma-2-2b-it-q4f32_1-MLC', bytes: 1e9, quant: 'q4f32_1' } as Found;
  assert.equal(passes(m, { size: 'any', kind: 'any', tools: 'yes' }), false);
  assert.equal(passes(m, { size: 'any', kind: 'any' }), true);
});
