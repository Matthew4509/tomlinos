// W19-P1-2 (Settings walk): a damaged settings file, or one that could not be read when the page opened, is reported in
// its own words, not as "Something unexpected went wrong inside the desktop".
// Run: node --test test/w19-p1-2-settings-damaged-words.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { Session, SESSION_PATH } from '../src/shell/session.ts';
import { describeError } from '../src/shell/dialogs.ts';

// The session's save timer is the page's (window.setTimeout).
(globalThis as { window?: unknown }).window ??= globalThis;

const quiet = console.error;

test('W19-P1-2: a settings file cut in half says it was damaged and where it is kept', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText(SESSION_PATH, '{"theme": "dark", "wallp', { hidden: true });
  const session = new Session(fs);
  const said: string[] = [];
  session.onSaveError = error => said.push(describeError(error));
  await session.load();
  session.data.theme = 'glass';
  console.error = () => {};
  try {
    await session.flush();
  } finally {
    console.error = quiet;
  }
  assert.equal(said.length, 1, said.join(' | '));
  assert.match(said[0], /damaged.*kept as \/System\/session\.damaged-/);
});

test('W19-P1-2b: settings that could not be read when the page opened say so when a change is made', async () => {
  const fs = new FileSystem(new MemoryStore());
  const read = fs.readText.bind(fs);
  fs.readText = () => Promise.reject(new Error('The desktop’s server answered with an error (503).'));
  const session = new Session(fs);
  const said: string[] = [];
  session.onSaveError = error => said.push(describeError(error));
  await session.load();
  fs.readText = read;
  session.data.theme = 'glass';
  console.error = () => {};
  try {
    await session.flush();
  } finally {
    console.error = quiet;
  }
  assert.equal(said.length, 1);
  assert.match(said[0], /could not be read when this page opened .*so changes made here are not kept/);
});
