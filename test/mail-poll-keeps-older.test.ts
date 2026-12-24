// Mail: the two-minute check (and Refresh) reads the newest page again, but keeps the older messages the person loaded
// with "Show older messages" below it; and the check does not run while the browser tab is hidden.
//   node --test test/mail-poll-keeps-older.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keepOlder, type Row } from '../src/apps/mail.ts';

const row = (uid: number, seen = true): Row => ({ uid, seen, flagged: false, size: 1, from: 'a', to: 'b', subject: `m${uid}`, date: null, attachment: false });
const uids = (rows: Row[]) => rows.map(r => r.uid);
/** Newest first, as the list shows them. */
const range = (hi: number, lo: number) => Array.from({ length: hi - lo + 1 }, (_, i) => row(hi - i));

test('older messages loaded by hand stay below the newest page read again', () => {
  // 50 newest (151-200) and 50 older (101-150) shown, more still below.
  const held = [...range(200, 151), ...range(150, 101)];
  // Two new messages came: the newest page is now 153-202.
  const got = range(202, 153);
  const next = keepOlder(held, true, got, true);
  assert.deepEqual(uids(next.rows), [...uids(range(202, 101))]);
  assert.equal(next.more, true, 'still more below the oldest shown');
  // The newest page's own copy of a row wins (it was read just now: seen, flags).
  const fresh = [row(202), row(201, false), ...range(200, 153)];
  assert.equal(keepOlder(held, true, fresh, true).rows[1].seen, false);
});

test('a message gone from the newest page is gone, and the oldest shown says whether there is more', () => {
  const held = [...range(200, 151), ...range(150, 101)];
  const got = range(200, 151).filter(r => r.uid !== 170);
  const next = keepOlder(held, false, got, true);
  assert.ok(!uids(next.rows).includes(170));
  assert.equal(next.rows.length, 99);
  assert.equal(next.more, false, 'everything down to the first message was loaded');
});

test('rows pushed off the newest page by new mail stay shown; a new page that cannot reach the rows held is shown alone', () => {
  assert.deepEqual(uids(keepOlder(range(200, 151), true, range(202, 153), true).rows), uids(range(202, 151)));
  // More than a page of new mail: messages between could be missing, so the older ones are not kept with a gap.
  const held = [...range(200, 151), ...range(150, 101)];
  const flood = range(300, 251);
  const next = keepOlder(held, true, flood, true);
  assert.deepEqual(uids(next.rows), uids(flood));
  assert.equal(next.more, true);
  // A folder that now fits on one page: that page is the whole folder.
  assert.deepEqual(uids(keepOlder(held, true, range(30, 1), false).rows), uids(range(30, 1)));
});

test('the two-minute check skips a hidden tab and keeps the rows; Refresh keeps them too', () => {
  const src = readFileSync('src/apps/mail.ts', 'utf8');
  const poll = src.slice(src.indexOf('// New mail is checked every two minutes'), src.indexOf('app.signal.addEventListener(\'abort\', () => clearInterval(timer)'));
  assert.match(poll, /document\.hidden/);
  const refresh = src.slice(src.indexOf('async function refresh()'), src.indexOf('// The second click of a double-click'));
  assert.match(refresh, /await loadList\('again'\);/);
});
