// The Recycle Bin's automatic clearing goes by the server's clock, not this device's: a device clock a year fast made
// every item look a year old, and signing in cleared the whole bin for good.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clearingNow, purgeCutoff } from '../src/shell/trash.ts';

test('the clearing time is the server\'s Date header, whatever this device\'s clock says', () => {
  const server = 'Fri, 25 Dec 2026 10:00:00 GMT';
  const now = clearingNow(server)!;
  assert.equal(now.toISOString(), '2026-12-25T10:00:00.000Z');
  // With 30 days kept, the cutoff is 30 days before the server's time, not a year ahead of it.
  assert.equal(purgeCutoff('days', 30, now), Date.parse(server) - 30 * 86400000);
});

test('no Date header, or one that cannot be read, gives no clearing time (the clearing waits)', () => {
  assert.equal(clearingNow(null), null);
  assert.equal(clearingNow(''), null);
  assert.equal(clearingNow('not a date'), null);
});

test('the sign-in tidy-up reads the server\'s time before clearing, and waits when it cannot', () => {
  const src = readFileSync(new URL('../src/shell/shell.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async applyBinPolicy('), src.indexOf('async applyBinPolicy(') + 1200);
  assert.match(body, /clearingNow\(await serverDate\(\)\)/);
  assert.match(body, /if \(!now && !ask\) return true;/);
  assert.match(body, /purgeCutoff\(clear, days, now \?\? new Date\(\)\)/);
});
