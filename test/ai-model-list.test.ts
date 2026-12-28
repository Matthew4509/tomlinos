// The built-in model list and the owner's Save (src/apps/assistant/models.ts): only a server with no models.php falls
// back to the models folder's own list; any other failure is said, not passed off as an older server. A save the
// server never gets further with is given up in words, not asked for ever.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuthFailure } from '../src/net/fetchjson.ts';
import { listModels, SAVE_STALL_ROUNDS, SAVE_STALLED, saveModel } from '../src/apps/assistant/models.ts';
import { BUILT_IN_MODELS } from '../src/apps/assistant/engine.ts';

type Api = Parameters<typeof listModels>[0] & object;
const failing = (error: unknown) => ({ call: async () => { throw error; } }) as unknown as Api;

test('the model list falls back to the models folder only when the server has no models.php (404)', async t => {
  const id = BUILT_IN_MODELS[0].id;
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = (async () => new Response(JSON.stringify({ models: [{ id, bytes: 5, vram: 1 }] }))) as typeof fetch;

  const old = await listModels(failing(new AuthFailure(404, 'not found', {})));
  assert.equal(old.problem, undefined);
  assert.deepEqual(old.models.map(m => [m.id, m.saved]), [[id, true]], 'an older server: the folder\'s list');

  for (const [status, words] of [[0, 'The server could not be reached.'], [423, 'The screen is locked.'], [500, 'The server answered with an error (500).']] as const) {
    const r = await listModels(failing(new AuthFailure(status, words, {})));
    assert.equal(r.problem, words, `status ${status} is said`);
    assert.deepEqual(r.models, [], 'and no model is passed off as saved here');
    assert.equal(r.owner, false);
  }
  const stopped = new DOMException('Stopped', 'AbortError');
  await assert.rejects(listModels(failing(stopped)), (e: Error) => e.name === 'AbortError');
});

test('the owner\'s Save gives up in words when the server holds no more, many times in a row; progress resets the count', async () => {
  let calls = 0;
  const stuck = { call: async () => (calls++, { saved: false, have: 10, total: 100 }) } as unknown as Api;
  await assert.rejects(saveModel(stuck, 'x', () => undefined, () => false), (e: Error) => e.message === SAVE_STALLED);
  assert.equal(calls, SAVE_STALL_ROUNDS + 1, 'the first answer sets where it is; then that many with nothing added');

  // Rounds that add nothing (the server checking a file it already held) between ones that do: it carries on.
  let n = 0;
  const slow = { call: async () => { n++; return n >= 3 * SAVE_STALL_ROUNDS ? { saved: true, have: 100, total: 100 } : { saved: false, have: Math.floor(n / (SAVE_STALL_ROUNDS - 1)), total: 100 }; } } as unknown as Api;
  assert.equal(await saveModel(slow, 'x', () => undefined, () => false), true);

  // An answer with no "have" at all never counts as getting further.
  let bare = 0;
  const none = { call: async () => (bare++, { saved: false }) } as unknown as Api;
  await assert.rejects(saveModel(none, 'x', () => undefined, () => false), (e: Error) => e.message === SAVE_STALLED);
  assert.equal(bare, SAVE_STALL_ROUNDS);
});
