// W17-P2-5 (Panel walk): "IN N MIN" counts real minutes across a clock change, not minutes on the wall clock.
// Run: node --test test/w17-p2-5-strip-real-minutes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endsIn, minutesTo } from '../src/apps/panel/today.ts';
import type { CalEvent } from '../src/core/ical.ts';

const ev = (o: Partial<CalEvent>): CalEvent => ({ uid: 'u', title: 'T', date: '2027-03-28', start: '', end: '', notes: '', repeat: 'none', remind: -1, ...o });

function inZone(zone: string, fn: () => void): void {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

test('W17-P2-5: just before the spring clock change, an event 10 real minutes away is 10 minutes away', () => {
  inZone('Europe/London', () => {
    // London goes from 01:00 to 02:00 on 28 March 2027: 00:55 to 02:05 is ten minutes.
    const now = new Date(2027, 2, 28, 0, 55);
    assert.equal(minutesTo(ev({ start: '02:05', end: '02:30' }), '2027-03-28', now), 10);
    assert.equal(endsIn(ev({ start: '02:05', end: '02:30' }), '2027-03-28', now), 35);
    // On an ordinary day nothing changes, seconds included (they are not counted).
    const plain = new Date(2027, 2, 20, 9, 0, 40);
    assert.equal(minutesTo(ev({ date: '2027-03-20', start: '09:15' }), '2027-03-20', plain), 15);
    assert.equal(endsIn(ev({ date: '2027-03-20', start: '22:00', end: '01:00', endDate: '2027-03-21' }), '2027-03-20', plain), 16 * 60);
  });
});
