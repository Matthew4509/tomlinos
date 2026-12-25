// Calendar and My Projects: a deleted moved showing stays deleted after save and reopen, a long COUNT is kept, a
// yearly 29 February booking far ahead is still found, and My Projects can open the Calendar on the booked day.
// Run: node --test test/p2b-2-calendar.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsOn, nextShowing, parseIcs, repeatsAfter, writeIcs } from '../src/core/ical.ts';
import { dayArg, dayOfArg } from '../src/apps/calendar-words.ts';
import { withoutEvent } from '../src/apps/calendar.ts';
import { projectEntries } from '../src/apps/projects/data.ts';

const ics = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap(e => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');

test('deleting a moved showing keeps the series off its original day after save and reopen', () => {
  const text = ics(
    ['UID:s1', 'SUMMARY:Series', 'DTSTART:20261005T090000', 'RRULE:FREQ=WEEKLY'],
    ['UID:s1', 'RECURRENCE-ID:20261012T090000', 'SUMMARY:Moved', 'DTSTART:20261013T090000'],
  );
  const list = parseIcs(text);
  assert.deepEqual(eventsOn(list, '2026-10-12').map(e => e.title), []);
  const moved = list.find(e => e.title === 'Moved')!;
  const kept = withoutEvent(list, moved);
  assert.deepEqual(kept.map(e => e.title), ['Series']);
  const reopened = parseIcs(writeIcs(kept, text));
  assert.deepEqual(eventsOn(reopened, '2026-10-12').map(e => e.title), [], 'the series must not come back on 12 October');
  assert.deepEqual(eventsOn(reopened, '2026-10-13').map(e => e.title), []);
  assert.deepEqual(eventsOn(reopened, '2026-10-19').map(e => e.title), ['Series']);
  // Saved again, the skip is written once.
  const again = writeIcs(reopened, writeIcs(kept, text));
  assert.equal(again.match(/EXDATE/g)?.length, 1);
});

test('deleting a moved showing of a zoned or all-day series skips the right day', () => {
  const text = ics(
    ['UID:a1', 'SUMMARY:Day off', 'DTSTART;VALUE=DATE:20261005', 'RRULE:FREQ=WEEKLY'],
    ['UID:a1', 'RECURRENCE-ID;VALUE=DATE:20261012', 'SUMMARY:Moved day', 'DTSTART;VALUE=DATE:20261014'],
  );
  const list = parseIcs(text);
  const reopened = parseIcs(writeIcs(withoutEvent(list, list.find(e => e.title === 'Moved day')!), text));
  assert.deepEqual(eventsOn(reopened, '2026-10-12').map(e => e.title), []);
  assert.deepEqual(eventsOn(reopened, '2026-10-19').map(e => e.title), ['Day off']);
});

test('a repeat COUNT of five digits is kept, not read as endless', () => {
  const list = parseIcs(ics(['UID:u5', 'SUMMARY:D', 'DTSTART:20200101T090000', 'RRULE:FREQ=DAILY;COUNT=10000']));
  assert.equal(list[0].count, 10000);
  assert.equal(eventsOn(list, '2047-05-18').length, 1, 'the 10,000th showing');
  assert.equal(eventsOn(list, '2047-05-19').length, 0, 'none after it');
});

test('a yearly 29 February booking more than 400 days away is still found', () => {
  const list = parseIcs(ics(['UID:u10', 'SUMMARY:Leap', 'DTSTART:20240229T090000', 'RRULE:FREQ=YEARLY', 'X-TOMLINOS-PROJECT:p1']));
  assert.equal(nextShowing(list[0], '2025-03-01'), '2028-02-29');
  assert.equal(repeatsAfter(list[0], '2025-03-01'), true);
  assert.deepEqual(projectEntries(list, 'p1', '2025-03-01').coming.map(c => c.next), ['2028-02-29']);
});

test('My Projects can open the Calendar on a day; a file path is not a day', () => {
  assert.equal(dayOfArg(dayArg('2026-11-20')), '2026-11-20');
  assert.equal(dayOfArg('/Documents/Calendar.ics'), null);
  assert.equal(dayOfArg(undefined), null);
  assert.equal(dayOfArg(dayArg('2026-02-30')), null);
});
