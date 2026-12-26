// W14-P2-7 (Calendar walk): "Every month" on the 29th, 30th or 31st says that months without that day are skipped
// (the repeat itself stays as the calendar standard has it). The form's wiring is checked in browser-audit-calendar.mjs.
// Run: node --test test/w14-p2-7-month-end-hint.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatSkipHint } from '../src/apps/calendar-words.ts';
import { eventsOn, type CalEvent } from '../src/core/ical.ts';

test('W14-P2-7: monthly on the 29th, 30th and 31st gives a hint; on the 15th, or another repeat, none', () => {
  assert.equal(repeatSkipHint('monthly', '2027-01-31'), 'Months with no 31st are skipped.');
  assert.equal(repeatSkipHint('monthly', '2027-01-30'), 'Months with no 30th are skipped.');
  assert.equal(repeatSkipHint('monthly', '2027-01-29'), 'Months with no 29th are skipped.');
  assert.equal(repeatSkipHint('monthly', '2027-01-15'), '');
  assert.equal(repeatSkipHint('monthly', '2027-01-28'), '');
  assert.equal(repeatSkipHint('weekly', '2027-01-31'), '');
  assert.equal(repeatSkipHint('none', '2027-01-31'), '');
  assert.equal(repeatSkipHint('monthly', ''), '');
});

test('W14-P2-7: yearly on 29 February says years without it are skipped', () => {
  assert.equal(repeatSkipHint('yearly', '2028-02-29'), 'Years with no 29 February are skipped.');
  assert.equal(repeatSkipHint('yearly', '2028-03-29'), '');
});

test('W14-P2-7: the hint says what the repeat does: the rule is unchanged (no February showing for the 31st)', () => {
  const e: CalEvent = { uid: 'm', title: 'Rent', date: '2027-01-31', start: '', end: '', notes: '', repeat: 'monthly', remind: -1 };
  assert.equal(eventsOn([e], '2027-02-28').length, 0);
  assert.equal(eventsOn([e], '2027-03-31').length, 1);
  assert.equal(eventsOn([e], '2027-04-30').length, 0);
});
