// A model a person adds from Hugging Face is pinned to the commit that was read when it was added, and fetched by it,
// so a later push to that repository (new weights, a new config) is not run unseen. Models added before keep working.
// Run: node --test test/p2b-1-hfpin.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanMyModels, describe, loadableFor, toMyModel } from '../src/apps/assistant/hfsearch.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const GEMMA = {
  model_type: 'gemma2', quantization: 'q4f32_1', context_window_size: 4096,
  model_config: { hidden_size: 2304, intermediate_size: 9216, num_hidden_layers: 26, num_attention_heads: 8, num_key_value_heads: 4, head_dim: 256, vocab_size: 256000 },
};
const answer = (body: unknown, commit?: string) =>
  Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body), headers: new Headers(commit ? { 'X-Repo-Commit': commit } : {}) });

test('the commit read when the model is described is kept, and the model is fetched by it', async () => {
  const found = await describe({ repo: 'fan/gemma-2-2b-it-kind-q4f32_1-MLC', downloads: 1, likes: 0, updated: '' }, url =>
    url.endsWith('mlc-chat-config.json') ? answer(GEMMA, SHA) : answer([]));
  assert.ok(found.lib, 'a known program runs it');
  assert.equal(found.revision, SHA);
  const mine = toMyModel(found, 5)!;
  assert.equal(mine.revision, SHA);
  const kept = cleanMyModels(JSON.parse(JSON.stringify([mine])));
  assert.equal(kept[0].revision, SHA, 'kept in the list file');
  assert.equal(loadableFor(kept[0]).from.model, `https://huggingface.co/fan/gemma-2-2b-it-kind-q4f32_1-MLC/resolve/${SHA}/`);
});

test('a revision that is not a commit id is dropped; a model added before pinning still loads as it did', async () => {
  const found = await describe({ repo: 'fan/gemma-2-2b-it-kind-q4f32_1-MLC', downloads: 1, likes: 0, updated: '' }, url =>
    url.endsWith('mlc-chat-config.json') ? answer(GEMMA) : answer([]));
  const mine = toMyModel(found, 5)!;
  assert.equal(mine.revision, undefined);
  assert.equal(cleanMyModels([{ ...mine, revision: '../main' }])[0].revision, undefined);
  assert.equal(loadableFor(mine).from.model, 'https://huggingface.co/fan/gemma-2-2b-it-kind-q4f32_1-MLC');
});
