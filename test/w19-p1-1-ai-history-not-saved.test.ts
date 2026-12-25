// W19-P1-1 (Settings walk): "Clear my AI chats after" no longer says "Saved." when the save was refused, and deletes
// nothing by the new rule then.
// Run: node --test test/w19-p1-1-ai-history-not-saved.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { Session } from '../src/shell/session.ts';
import { saveAiHistory } from '../src/apps/settings.ts';

// The session's save timer is the page's (window.setTimeout).
(globalThis as { window?: unknown }).window ??= globalThis;

test('W19-P1-1: a refused save says it was not saved, and no chats are deleted by the rule; the next save that works says Saved', async () => {
  const fs = new FileSystem(new MemoryStore());
  const session = new Session(fs);
  await session.load();
  const errors: unknown[] = [];
  session.onSaveError = error => errors.push(error);
  const ensure = fs.ensureFolder.bind(fs);
  fs.ensureFolder = () => Promise.reject(new Error('The desktop’s server answered with an error (500).'));
  let cleared = 0;
  const words = await saveAiHistory(session, 30, async () => (cleared++, 0));
  assert.equal(errors.length, 1, 'the error box is shown');
  assert.doesNotMatch(words, /^Saved/);
  assert.match(words, /not saved/i);
  assert.equal(cleared, 0, 'nothing deleted by a rule that was not kept');
  fs.ensureFolder = ensure;
  const again = await saveAiHistory(session, 30, async () => (cleared++, 2));
  assert.match(again, /^Saved\. 2 old AI chats were deleted\./);
  assert.equal(cleared, 1);
});
