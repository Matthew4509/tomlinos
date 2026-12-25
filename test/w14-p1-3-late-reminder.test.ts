// W14-P1-3 (Calendar walk): a reminder missed while the desktop was closed still shows while its event is ahead.
// Run: node --test test/w14-p1-3-late-reminder.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueReminders } from '../src/shell/reminders.ts';
import type { CalEvent } from '../src/core/ical.ts';

const ev = (o: Partial<CalEvent>): CalEvent => ({ uid: 'u1', title: 'T', date: '2027-05-10', start: '', end: '', notes: '', repeat: 'none', remind: -1, ...o });

test('W14-P1-3: a reminder whose time passed while the desktop was closed is still shown once when the event has not started yet', () => {
  const e = ev({ uid: 'r1', title: 'Interview', start: '15:00', end: '16:00', remind: 60 });
  const opened = new Date(2027, 4, 10, 14, 15).getTime(); // the reminder was due at 14:00
  assert.equal(dueReminders([e], opened, 0).length, 1);
  // Once shown (the mark moves to now), it is not shown again.
  assert.equal(dueReminders([e], opened + 30000, opened).length, 0);
  // An event that has already started still gets no late reminder after the 10 minutes: no flood of old ones.
  const started = new Date(2027, 4, 10, 15, 5).getTime();
  assert.equal(dueReminders([e], started, 0).length, 0);
});
