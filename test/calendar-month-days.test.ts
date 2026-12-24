// The month grid works out every day's events in one pass (eventsShownByDay in core/ical.ts) instead of walking the
// whole calendar once per day: what it gives must be exactly what eventsShownOn gives for each day.
// Run: node --test test/calendar-month-days.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, eventsShownByDay, eventsShownOn, parseIcs } from '../src/core/ical.ts';

const ics = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap(e => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');

test('every day of a month grid has the same events, in the same order, as asked one day at a time', () => {
  const events = parseIcs(ics(
    ['UID:one', 'DTSTART;VALUE=DATE:20261105', 'SUMMARY:One day'],
    ['UID:long', 'DTSTART;VALUE=DATE:20261028', 'DTEND;VALUE=DATE:20261104', 'SUMMARY:Holiday from the month before'],
    ['UID:night', 'DTSTART:20261110T220000', 'DTEND:20261111T020000', 'SUMMARY:Overnight'],
    ['UID:midnight', 'DTSTART:20261112T200000', 'DTEND:20261113T000000', 'SUMMARY:Ends at midnight'],
    ['UID:weekly', 'DTSTART:20260907T090000', 'DTEND:20260907T100000', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TH', 'EXDATE:20261112T090000', 'SUMMARY:Sync'],
    ['UID:daily', 'DTSTART:20261120T070000', 'RRULE:FREQ=DAILY;COUNT=5', 'SUMMARY:Run'],
    ['UID:monthly', 'DTSTART;VALUE=DATE:20260115', 'DTEND;VALUE=DATE:20260117', 'RRULE:FREQ=MONTHLY', 'SUMMARY:Two days a month'],
    ['UID:extra', 'DTSTART;VALUE=DATE:20261001', 'RDATE;VALUE=DATE:20261118', 'SUMMARY:With an extra day'],
    ['UID:gone', 'DTSTART;VALUE=DATE:20261109', 'STATUS:CANCELLED', 'SUMMARY:Called off'],
    ['UID:later', 'DTSTART;VALUE=DATE:20270301', 'SUMMARY:Next year'],
    ['UID:same', 'DTSTART:20261116T090000', 'SUMMARY:Also at nine'],
  ));
  const days = Array.from({ length: 42 }, (_, i) => addDays('2026-10-26', i));
  const byDay = eventsShownByDay(events, days);
  let shown = 0;
  for (const day of days) {
    const want = eventsShownOn(events, day);
    assert.deepEqual(byDay.get(day), want, day);
    shown += want.length;
  }
  assert.ok(shown > 25, `enough showings to mean something (${shown})`);
});
