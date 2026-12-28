// CA1: Mailbox settings and back to mail draws Mail again in the same window; the view drawn before must stop (its
// Delete key, two-minute timer, tab-shown check, lock and file listeners), or its Delete moves a message no longer
// shown to Deleted without a question (src/apps/mail.ts mailView, setup, run).
// Run: node --test test/ca1-mail-one-view.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mailView } from '../src/apps/mail.ts';

test('CA1: each new view ends the one before, and all end with the window', () => {
  const win = new AbortController();
  const app = { signal: win.signal };
  const first = mailView(app);
  assert.equal(first.aborted, false);
  const second = mailView(app);
  assert.equal(first.aborted, true, 'the first view ends when the second starts');
  assert.equal(second.aborted, false);
  const other = mailView({ signal: new AbortController().signal });
  win.abort();
  assert.equal(second.aborted, true, 'the window closing ends its view');
  assert.equal(other.aborted, false, 'another Mail window keeps its own');
  assert.equal(mailView(app).aborted, true, 'a view started after the window closed is already over');
});

test('CA1: setup and run start a view first, and nothing in them listens on the window\'s own signal', () => {
  const src = readFileSync(new URL('../src/apps/mail.ts', import.meta.url), 'utf8');
  for (const name of ['function setup(', 'async function run(']) {
    const at = src.indexOf(name);
    assert.ok(at > 0, name);
    const firstLine = src.slice(src.indexOf('\n', at) + 1, src.indexOf('\n', src.indexOf('\n', at) + 1));
    assert.match(firstLine, /const signal = mailView\(app\);/, `${name} starts with its view`);
  }
  const body = src.slice(src.indexOf('function setup('), src.indexOf('export function mailRowEl('));
  assert.ok(!body.includes('app.signal'), 'setup and run use the view signal only');
  for (const needle of ['shell.lockChanged.on(l => (locked = l), signal)', "document.addEventListener('visibilitychange'", 'clearInterval(timer)', "on(app.root, 'keydown'"]) {
    assert.ok(body.includes(needle), needle);
  }
});
