// CA81: changing all showings of a repeat to another day moves the days it skips and its changed showings with it, so
// a deleted showing does not come back and a changed one does not show twice (src/apps/calendar/repeats.ts changeAll).
// Run: node --test test/ca81-change-all-moves.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsOn, parseIcs, writeIcs, type CalEvent } from '../src/core/ical.ts';
import { changeAll, changeShowing, withoutShowing } from '../src/apps/calendar/repeats.ts';

const made = (over: Partial<CalEvent>): CalEvent => ({ uid: 'w1', title: 'Weekly', date: '2026-11-02', start: '09:00', end: '10:00', notes: '', repeat: 'weekly', remind: -1, ...over });
const saved = (list: CalEvent[], before?: string) => {
  const text = writeIcs(list, before);
  return { text, list: parseIcs(text) };
};
const titlesOn = (list: CalEvent[], day: string) => eventsOn(list, day).map(e => e.title);
const ics = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap(e => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');

test('CA81: a weekly repeat moved a day keeps its deleted showing deleted and its changed showing once', () => {
  const first = saved([made({})]);
  let s = first.list[0];
  // 16 Nov deleted, 23 Nov changed (its title), both on Mondays.
  const skipped = saved(withoutShowing(first.list, s, '2026-11-16'), first.text);
  s = skipped.list[0];
  const changed = saved(changeShowing(skipped.list, s, '2026-11-23', { ...s, date: '2026-11-23', title: 'Weekly (room 2)' }), skipped.text);
  assert.deepEqual(titlesOn(changed.list, '2026-11-23'), ['Weekly (room 2)']);
  s = changed.list.find(x => x.title === 'Weekly')!;
  // Every showing moved from Monday to Tuesday.
  const moved = changeAll(changed.list, s, '2026-11-02', { date: '2026-11-03' }, { ...s, date: '2026-11-03' });
  for (const list of [moved, saved(moved, changed.text).list]) {
    assert.deepEqual(titlesOn(list, '2026-11-03'), ['Weekly']);
    assert.deepEqual(titlesOn(list, '2026-11-16'), []);
    assert.deepEqual(titlesOn(list, '2026-11-17'), [], 'the deleted showing stays deleted on its new day');
    assert.deepEqual(titlesOn(list, '2026-11-23'), [], 'nothing left on the old day');
    assert.deepEqual(titlesOn(list, '2026-11-24'), ['Weekly (room 2)'], 'the changed showing once, on the new day');
    assert.deepEqual(titlesOn(list, '2026-12-01'), ['Weekly']);
  }
  const text = saved(moved, changed.text).text;
  assert.ok(/EXDATE[^\r\n]*20261117/.test(text), text);
  assert.ok(/RECURRENCE-ID[^\r\n]*20261124/.test(text), text);
  assert.ok(!/20261116|20261123/.test(text), text);
});

test('CA81: a repeat read from a file moves its EXDATE and its RECURRENCE-ID showing too', () => {
  const text = ics(
    ['UID:club', 'SUMMARY:Club', 'DTSTART:20261102T190000', 'DTEND:20261102T200000', 'RRULE:FREQ=WEEKLY', 'EXDATE:20261109T190000', 'DTSTAMP:20261101T000000Z'],
    ['UID:club', 'SUMMARY:Club (late)', 'RECURRENCE-ID:20261116T190000', 'DTSTART:20261116T200000', 'DTEND:20261116T210000', 'DTSTAMP:20261101T000000Z'],
  );
  const list = parseIcs(text);
  assert.deepEqual(titlesOn(list, '2026-11-09'), []);
  assert.deepEqual(titlesOn(list, '2026-11-16'), ['Club (late)']);
  const s = list.find(x => x.title === 'Club')!;
  const after = saved(changeAll(list, s, '2026-11-02', { date: '2026-11-04' }, { ...s, date: '2026-11-04' }), text);
  assert.deepEqual(titlesOn(after.list, '2026-11-04'), ['Club']);
  assert.deepEqual(titlesOn(after.list, '2026-11-11'), [], 'the skipped showing moved two days');
  assert.deepEqual(titlesOn(after.list, '2026-11-16'), []);
  assert.deepEqual(titlesOn(after.list, '2026-11-18'), ['Club (late)']);
  assert.deepEqual(titlesOn(after.list, '2026-11-25'), ['Club']);
});

test('CA81: a change of all that keeps the day leaves the skipped days where they are', () => {
  const first = saved([made({})]);
  const skipped = saved(withoutShowing(first.list, first.list[0], '2026-11-16'), first.text);
  const s = skipped.list[0];
  const after = saved(changeAll(skipped.list, s, '2026-11-02', { title: 'Renamed' }, { ...s, title: 'Renamed' }), skipped.text);
  assert.deepEqual(titlesOn(after.list, '2026-11-16'), []);
  assert.deepEqual(titlesOn(after.list, '2026-11-23'), ['Renamed']);
});
