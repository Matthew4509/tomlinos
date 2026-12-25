// W14-P1-2 (Calendar walk): a subscription whose last fetch is dated ahead of the clock is still refreshed.
// Run: node --test test/w14-p1-2-subscription-ahead.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchedLabel, isDue, type Subscription } from '../src/apps/calendar-sources.ts';

test('W14-P1-2: a subscription whose last fetch is dated a year ahead (a clock that once ran fast) is still refreshed on its schedule', () => {
  const now = Date.parse('2027-05-10T00:00:00Z');
  const s: Subscription = { id: 'a', name: 'Club', url: 'https://club.invalid/c.ics', colour: 'teal', shown: true, every: 6, fetched: now + 365 * 86400000, problem: '' };
  assert.equal(isDue(s, now), true);
  assert.notEqual(fetchedLabel(s, now), 'Updated just now');
  // A fetch made a moment ago is not due again, and still reads "just now".
  const fresh = { ...s, fetched: now - 1000 };
  assert.equal(isDue(fresh, now), false);
  assert.equal(fetchedLabel(fresh, now), 'Updated just now');
});
