// W23-P1-7: an update check answered 200 with an empty body, {} or null said "Up to date. The newest is undefined.",
// telling the owner all is well when nothing was read. W22-P2-5: a store answer with no list of apps said "Something
// unexpected went wrong inside the desktop", code-fault words. Now an answer of the wrong shape is "could not be read".
// W23-P2-5: a release with no date showed " · 30 MB" with a stray separator in front. The shelf's own steps are in
// test/browser-walk-round3.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readableCheck, readableStore, releaseLine } from '../src/apps/appmanager.ts';

test('W23-P1-7: an update check answer with nothing in it is not read as "up to date"', () => {
  for (const c of [undefined, null, {}, '', { current: '' }, { current: '0.3.0', latest: 'x' }]) assert.equal(readableCheck(c), null, JSON.stringify(c));
  const fine = { current: '0.3.0', owner: true, back: null, latest: null, newer: false, error: null };
  assert.equal(readableCheck(fine), fine);
});

test('W22-P2-5: a store answer with no list of apps is not taken as one', () => {
  for (const s of [undefined, null, {}, { here: [] }, { apps: [] }, { here: 'x', apps: [] }]) assert.equal(readableStore(s), null, JSON.stringify(s));
  const fine = { owner: false, here: [], apps: [], error: null };
  assert.equal(readableStore(fine), fine);
});

test('W23-P2-5: a release line leaves out what it does not have, with no stray separator', () => {
  assert.equal(releaseLine('', 30 * 1024 * 1024), '30 MB');
  assert.equal(releaseLine('2026-12-28', 0), '2026-12-28');
  assert.equal(releaseLine('2026-12-28', 30 * 1024 * 1024), '2026-12-28 · 30 MB');
});
