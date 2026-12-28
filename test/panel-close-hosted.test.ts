// Closing an app the Panel runs in a section (src/apps/panel/close-hosted.ts): Light Code registers a save but no close
// check, and its File > Close window must ask before unsaved tabs and their recovery copies go.
// Run: node --test test/panel-close-hosted.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayCloseHosted, type HostedAnswer, type HostedClose } from '../src/apps/panel/close-hosted.ts';

const entry = (over: Partial<HostedClose>): HostedClose => ({ title: 'Light Code', dirty: false, guard: null, save: null, prepare: null, ...over });
const asker = (answer: HostedAnswer) => {
  const asked: boolean[] = [];
  return { asked, ask: async (_t: string, canSave: boolean) => (asked.push(canSave), answer) };
};

test('CB75: unsaved work with a save but no close check is asked, with Save offered', async () => {
  const keep = asker('keep');
  assert.equal(await mayCloseHosted(entry({ dirty: true, save: async () => true }), keep.ask), false);
  assert.deepEqual(keep.asked, [true]);
  const discard = asker('discard');
  assert.equal(await mayCloseHosted(entry({ dirty: true, save: async () => true }), discard.ask), true);
});

test('CB75: Save runs the app\'s save; one that fails, or leaves work unsaved, keeps it open', async () => {
  const e = entry({ dirty: true });
  e.save = async () => ((e.dirty = false), true);
  assert.equal(await mayCloseHosted(e, asker('save').ask), true);
  assert.equal(await mayCloseHosted(entry({ dirty: true, save: async () => false }), asker('save').ask), false);
  assert.equal(await mayCloseHosted(entry({ dirty: true, save: async () => true }), asker('save').ask), false);
});

test('CB75: unsaved work with neither a save nor a check is asked Close without saving, without Save', async () => {
  const keep = asker('keep');
  assert.equal(await mayCloseHosted(entry({ dirty: true }), keep.ask), false);
  assert.deepEqual(keep.asked, [false]);
  assert.equal(await mayCloseHosted(entry({ dirty: true }), asker('discard').ask), true);
});

test('CB75: an app\'s own close check still decides, and nothing unsaved closes without a question', async () => {
  const none = asker('keep');
  assert.equal(await mayCloseHosted(entry({ guard: () => false }), none.ask), false);
  assert.equal(await mayCloseHosted(entry({ guard: () => true }), none.ask), true);
  assert.equal(await mayCloseHosted(entry({}), none.ask), true);
  assert.deepEqual(none.asked, []);
  let prepared = 0;
  await mayCloseHosted(entry({ prepare: () => void prepared++ }), none.ask);
  assert.equal(prepared, 1);
});
