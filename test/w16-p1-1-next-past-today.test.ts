// W16-P1-1 (My Projects walk): a row's "Next:" no longer offers an entry whose time has already gone today.
// Run: node --test test/w16-p1-1-next-past-today.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockTime, nextFor } from '../src/apps/projects/data.ts';
import type { CalEvent } from '../src/core/ical.ts';

const ev = (over: Partial<CalEvent>): CalEvent => ({ uid: 'e1', title: 'Add to calendar', date: '2026-12-28', start: '00:30', end: '', notes: '', repeat: 'none', remind: -1, project: 'p1', ...over });

test('W16-P1-1: a daily entry at 00:30, looked at at 03:10, is next tomorrow, not "Today 00:30"', () => {
  assert.equal(nextFor([ev({ repeat: 'daily' })], 'p1', '2026-12-28', '03:10')?.next, '2026-12-29');
});

test('W16-P1-1b: a one-off entry at 00:30 today, looked at at 03:10, is not Next any more; a later one today still is', () => {
  assert.equal(nextFor([ev({})], 'p1', '2026-12-28', '03:10'), null);
  const later = ev({ uid: 'e2', start: '15:00' });
  assert.equal(nextFor([ev({}), later], 'p1', '2026-12-28', '03:10')?.event.uid, 'e2');
  // Under way (started, not ended) is still Next today; an all-day entry is today all day.
  assert.equal(nextFor([ev({ start: '02:00', end: '04:00' })], 'p1', '2026-12-28', '03:10')?.next, '2026-12-28');
  assert.equal(nextFor([ev({ start: '' })], 'p1', '2026-12-28', '23:59')?.next, '2026-12-28');
  // An entry that runs past midnight into tomorrow is not over today.
  assert.equal(nextFor([ev({ start: '22:00', end: '01:00', endDate: '2026-12-29' })], 'p1', '2026-12-28', '23:30')?.next, '2026-12-28');
  // Without a time, by the day alone as before.
  assert.equal(nextFor([ev({})], 'p1', '2026-12-28')?.next, '2026-12-28');
  assert.equal(clockTime(new Date(2026, 11, 28, 3, 7)), '03:07');
});
