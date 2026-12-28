// The pinned agent (assistant/prefs.ts): one agent, kept in the person's own files, so it is the same on every computer
// they sign in from. A computer that cannot run it chooses another for that visit (agentpane.ts) without touching it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPrefs, NO_PREFS, withHidden, withPinned } from '../src/apps/assistant/prefs.ts';

test('a pin may name a model on the device, the Local runner, Claude or OpenRouter, and nothing else', () => {
  for (const ok of ['device:Qwen3.5-4B-q4f32_1-MLC', 'localrunner', 'claude', 'openrouter']) assert.equal(cleanPrefs({ pinned: ok }).pinned, ok);
  for (const bad of ['', 'device:', 'device:../x', 'gpt', 42, null, 'localrunner ']) assert.equal('pinned' in cleanPrefs({ pinned: bad }), false);
});

test('pinning and unpinning; a pinned model is shown again, and hiding it takes the pin off', () => {
  const start = { ...NO_PREFS, favourites: [], hidden: ['Qwen3.5-4B-q4f32_1-MLC'] };
  const pinned = withPinned(start, 'device:Qwen3.5-4B-q4f32_1-MLC');
  assert.equal(pinned.pinned, 'device:Qwen3.5-4B-q4f32_1-MLC');
  assert.deepEqual(pinned.hidden, []);
  assert.equal('pinned' in withPinned(pinned, null), false);
  assert.equal('pinned' in withHidden(pinned, 'Qwen3.5-4B-q4f32_1-MLC', true), false);
  assert.equal(withHidden(withPinned(start, 'localrunner'), 'Qwen3.5-4B-q4f32_1-MLC', true).pinned, 'localrunner');
});

test('a pin survives a read and write of the choices (nothing about the computer is kept with it)', () => {
  const kept = JSON.parse(JSON.stringify(withPinned({ ...NO_PREFS, favourites: [], hidden: [] }, 'localrunner')));
  assert.deepEqual(cleanPrefs(kept), { favourites: [], hidden: [], idleDisconnect: false, pinned: 'localrunner' });
});
