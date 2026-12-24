// The calendar-day helpers in one place (T-core-6): src/core/dates.ts, used by the iCalendar code and the holidays.
// Moving a day is worked out in UTC; it gives the same day the old local-time stepping gave, in zones with clock
// changes too (a clock change moves the hour, never the date). Run: node --test test/p3-core-dates.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, dayKey, daysBetween, daysIn, weekdayOf } from '../src/core/dates.ts';
import { addDays as icalAddDays } from '../src/core/ical.ts';

/** The old ical.ts way: local midnight, read back in local time. */
function localAddDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

test('moving a day agrees with the old local-time way in zones with clock changes, over ten years', () => {
  const before = process.env.TZ;
  try {
    for (const zone of ['Australia/Sydney', 'Europe/London', 'America/Sao_Paulo', 'UTC']) {
      process.env.TZ = zone;
      for (let day = '2020-01-01'; day < '2030-01-01'; day = addDays(day, 1)) {
        for (const n of [-1, 1, 7, -30]) assert.equal(addDays(day, n), localAddDays(day, n), `${zone} ${day} ${n}`);
      }
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('the day helpers: month ends, leap years and weekdays', () => {
  assert.equal(icalAddDays, addDays, 'ical.ts offers the same addDays');
  assert.equal(dayKey(2024, 2, 30), '2024-03-01');
  assert.equal(dayKey(2024, 3, 0), '2024-02-29');
  assert.equal(addDays('2023-12-31', 1), '2024-01-01');
  assert.equal(daysBetween('2024-02-28', '2024-03-01'), 2);
  assert.equal(daysIn(2023, 2), 28);
  assert.equal(daysIn(2024, 2), 29);
  assert.equal(weekdayOf('2024-12-25'), 3);
});
