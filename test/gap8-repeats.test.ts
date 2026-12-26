// Gap 8: repeats as other calendars have them. One showing of a repeat can be changed or deleted on its own, or that
// one and the later ones, or all of them, kept the standard way (EXDATE, RECURRENCE-ID), so the file still says the
// same in another calendar program; and a repeat can be every N days, weeks, months or years, on chosen weekdays,
// ending never, on a date or after N times, all set in the Calendar's own form.
// Run: node --test test/gap8-repeats.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsOn, nextShowing, occursOn, parseIcs, writeIcs, type CalEvent } from '../src/core/ical.ts';
import { changeAll, changeLater, changeShowing, seriesOf, withoutEvent, withoutLater, withoutShowing } from '../src/apps/calendar/repeats.ts';
import { repeatLabel, repeatSkipHint } from '../src/apps/calendar-words.ts';

const ics = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap(e => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');
const made = (over: Partial<CalEvent>): CalEvent => ({ uid: 'w1', title: 'Weekly', date: '2026-11-02', start: '09:00', end: '10:00', notes: '', repeat: 'weekly', remind: -1, ...over });
/** Saved and read back, as the Calendar does with every change. */
const saved = (list: CalEvent[], before?: string) => {
  const text = writeIcs(list, before);
  return { text, list: parseIcs(text) };
};
const titlesOn = (list: CalEvent[], day: string) => eventsOn(list, day).map(e => `${e.title}${e.start ? ' ' + e.start : ''}`);
/** The lines of the file's events (not its time zones, which have DTSTART and RRULE lines of their own). */
const eventLines = (text: string) => text.split('\r\n').slice(text.split('\r\n').indexOf('BEGIN:VEVENT'));
const eventBlocks = (text: string) => text.split('BEGIN:VEVENT').slice(1).map(b => b.split('END:VEVENT')[0]);

test('deleting only one showing skips that day (EXDATE, in the start\'s own form) and keeps the others', () => {
  const first = saved([made({})]);
  const series = first.list[0];
  const after = saved(withoutShowing(first.list, series, '2026-11-16'), first.text);
  assert.deepEqual(titlesOn(after.list, '2026-11-16'), []);
  assert.deepEqual(titlesOn(after.list, '2026-11-09'), ['Weekly 09:00']);
  assert.deepEqual(titlesOn(after.list, '2026-11-23'), ['Weekly 09:00']);
  const exdate = eventLines(after.text).find(l => l.startsWith('EXDATE'))!;
  const dtstart = eventLines(after.text).find(l => l.startsWith('DTSTART'))!;
  assert.ok(exdate, 'an EXDATE is written');
  // The same zone (or UTC) as the start, at the start's time.
  assert.equal(exdate.slice(6, exdate.indexOf(':')), dtstart.slice(7, dtstart.indexOf(':')), 'the same parameters as DTSTART');
  assert.match(exdate, /20261116T|20261115T|20261116$/);
  // Saved again: still one EXDATE, still skipped.
  const again = saved(after.list, after.text);
  assert.equal(again.text.match(/EXDATE/g)?.length, 1);
  assert.deepEqual(titlesOn(again.list, '2026-11-16'), []);
});

test('an all-day repeat skips a day with a date EXDATE', () => {
  const first = saved([made({ start: '', end: '', title: 'Bins' })]);
  const after = saved(withoutShowing(first.list, first.list[0], '2026-11-09'), first.text);
  assert.ok(after.text.includes('EXDATE;VALUE=DATE:20261109'));
  assert.deepEqual(titlesOn(after.list, '2026-11-09'), []);
  assert.deepEqual(titlesOn(after.list, '2026-11-16'), ['Bins']);
});

test('a repeat written in another zone skips the showing named by its own wall time and zone', () => {
  const text = ics(['UID:syd', 'SUMMARY:Sydney sync', 'DTSTART;TZID=Australia/Sydney:20261102T090000', 'DTEND;TZID=Australia/Sydney:20261102T100000', 'RRULE:FREQ=WEEKLY', 'DTSTAMP:20261101T000000Z']);
  const list = parseIcs(text);
  const series = list[0];
  // The second showing, on whichever day it falls here.
  const second = nextShowing(series, '2026-11-03')!;
  const after = saved(withoutShowing(list, series, second), text);
  assert.ok(after.text.includes('EXDATE;TZID=Australia/Sydney:20261109T090000'), after.text);
  assert.equal(occursOn(after.list[0], second), false);
  assert.ok(nextShowing(after.list[0], addDay(second)), 'later showings still there');
});

test('a repeat written in UTC skips a showing named in UTC', () => {
  const text = ics(['UID:utc', 'SUMMARY:Call', 'DTSTART:20261102T140000Z', 'DTEND:20261102T150000Z', 'RRULE:FREQ=DAILY', 'DTSTAMP:20261101T000000Z']);
  const list = parseIcs(text);
  const second = nextShowing(list[0], addDay(list[0].date))!;
  const after = saved(withoutShowing(list, list[0], second), text);
  assert.ok(after.text.includes('EXDATE:20261103T140000Z'), after.text);
  assert.equal(occursOn(after.list[0], second), false);
});

test('changing only one showing writes it as the repeat\'s UID with a RECURRENCE-ID; the repeat skips that day', () => {
  const first = saved([made({ title: 'Stand-up' })]);
  const series = first.list[0];
  const changed = changeShowing(first.list, series, '2026-11-16', { ...series, title: 'Stand-up (moved)', date: '2026-11-17', start: '11:00', end: '11:30' });
  const after = saved(changed, first.text);
  const blocks = eventBlocks(after.text);
  assert.equal(blocks.length, 2);
  const one = blocks.find(b => b.includes('RECURRENCE-ID'))!;
  assert.ok(one.includes('UID:w1'), 'the repeat\'s own UID');
  assert.ok(!one.includes('RRULE'), 'one showing does not repeat');
  assert.ok(one.includes('DTSTAMP:'), 'it has its DTSTAMP');
  assert.deepEqual(titlesOn(after.list, '2026-11-16'), [], 'not on the day it was moved from');
  assert.deepEqual(titlesOn(after.list, '2026-11-17'), ['Stand-up (moved) 11:00']);
  assert.deepEqual(titlesOn(after.list, '2026-11-09'), ['Stand-up 09:00']);
  assert.deepEqual(titlesOn(after.list, '2026-11-23'), ['Stand-up 09:00']);
  // The changed showing belongs to its repeat, and changing it again keeps one copy.
  const one2 = after.list.find(e => e.title.includes('moved'))!;
  assert.equal(seriesOf(after.list, one2)?.uid, 'w1');
  // Deleting the changed showing keeps the day empty (as a deleted moved showing always has).
  const gone = saved(withoutEvent(after.list, one2), after.text);
  assert.deepEqual(titlesOn(gone.list, '2026-11-16'), []);
  assert.deepEqual(titlesOn(gone.list, '2026-11-17'), []);
  assert.deepEqual(titlesOn(gone.list, '2026-11-23'), ['Stand-up 09:00']);
  // Deleting the whole repeat takes its changed showings with it.
  const all = saved(withoutEvent(after.list, after.list.find(e => e.uid === 'w1')!), after.text);
  assert.equal(all.list.length, 0);
});

test('changing a showing a second time replaces the first change, not a second copy', () => {
  const first = saved([made({})]);
  const once = changeShowing(first.list, first.list[0], '2026-11-16', { ...first.list[0], title: 'Once', date: '2026-11-16' });
  const twice = changeShowing(once, once[0], '2026-11-16', { ...first.list[0], title: 'Twice', date: '2026-11-16' });
  assert.equal(twice.length, 2);
  assert.deepEqual(titlesOn(saved(twice, first.text).list, '2026-11-16'), ['Twice 09:00']);
});

test('changing this and later ends the repeat the day before and starts a new one with the change', () => {
  const first = saved([made({ title: 'Gym', count: 10 })]);
  const series = first.list[0];
  // A changed showing after the split goes; one before it stays.
  let list = changeShowing(first.list, series, '2026-11-09', { ...series, title: 'Gym early', date: '2026-11-09', start: '07:00', end: '08:00' });
  list = changeShowing(list, series, '2026-11-30', { ...series, title: 'Gym late', date: '2026-11-30', start: '19:00', end: '20:00' });
  const mid = saved(list, first.text);
  const s = mid.list.find(e => e.uid === 'w1')!;
  const later = changeLater(mid.list, s, '2026-11-23', { start: '18:00', end: '19:00', date: '2026-11-23', endDate: undefined }, { ...s, date: '2026-11-23', start: '18:00', end: '19:00' }, 'new-uid');
  const after = saved(later, mid.text);
  assert.deepEqual(titlesOn(after.list, '2026-11-02'), ['Gym 09:00']);
  assert.deepEqual(titlesOn(after.list, '2026-11-09'), ['Gym early 07:00'], 'a change before the split stays');
  assert.deepEqual(titlesOn(after.list, '2026-11-16'), ['Gym 09:00']);
  assert.deepEqual(titlesOn(after.list, '2026-11-23'), ['Gym 18:00']);
  assert.deepEqual(titlesOn(after.list, '2026-11-30'), ['Gym 18:00'], 'a change after the split goes with it');
  // 10 showings in all: 3 before the split, so 7 from it (23 Nov to 4 Jan).
  assert.deepEqual(titlesOn(after.list, '2027-01-04'), ['Gym 18:00']);
  assert.deepEqual(titlesOn(after.list, '2027-01-11'), []);
  const rules = eventLines(after.text).filter(l => l.startsWith('RRULE'));
  assert.equal(rules.length, 2);
  assert.ok(rules.some(r => /UNTIL=/.test(r)), 'the old repeat ends');
  assert.ok(rules.some(r => /COUNT=7/.test(r)), 'the new one has what is left of the count');
});

test('changing this and later keeps the days skipped from then on, and a rule of the file\'s own', () => {
  const text = ics(['UID:m2', 'SUMMARY:Club', 'DTSTART;VALUE=DATE:20260908', 'RRULE:FREQ=MONTHLY;BYDAY=2TU', 'EXDATE;VALUE=DATE:20261208', 'DTSTAMP:20260901T000000Z']);
  const list = parseIcs(text);
  const s = list[0];
  assert.deepEqual(titlesOn(list, '2026-10-13'), ['Club']);
  const later = changeLater(list, s, '2026-11-10', { title: 'Club night' }, { ...s, title: 'Club night', date: '2026-11-10' }, 'club-2');
  const after = saved(later, text);
  assert.deepEqual(titlesOn(after.list, '2026-10-13'), ['Club']);
  assert.deepEqual(titlesOn(after.list, '2026-11-10'), ['Club night']);
  assert.deepEqual(titlesOn(after.list, '2026-12-08'), [], 'still skipped');
  assert.deepEqual(titlesOn(after.list, '2027-01-12'), ['Club night'], 'still the second Tuesday');
  assert.ok(after.text.includes('BYDAY=2TU'));
});

test('deleting this and later ends the repeat the day before; from its first day, all of it goes', () => {
  const first = saved([made({ title: 'Lessons' })]);
  const s = first.list[0];
  const after = saved(withoutLater(first.list, s, '2026-11-23'), first.text);
  assert.deepEqual(titlesOn(after.list, '2026-11-16'), ['Lessons 09:00']);
  assert.deepEqual(titlesOn(after.list, '2026-11-23'), []);
  assert.deepEqual(titlesOn(after.list, '2026-12-28'), []);
  assert.equal(withoutLater(first.list, s, '2026-11-02').length, 0);
});

test('changing all from a later showing moves every showing by as much as that one moved', () => {
  const first = saved([made({ title: 'Choir' })]);
  const s = first.list[0];
  // Opened on 16 Nov (a Monday), moved to Tuesday 17 Nov at 18:00.
  const all = changeAll(first.list, s, '2026-11-16', { date: '2026-11-17', start: '18:00', end: '19:00', endDate: undefined }, { ...s, date: '2026-11-17', start: '18:00', end: '19:00' });
  const after = saved(all, first.text);
  assert.equal(after.list[0].date, '2026-11-03', 'the first showing moved a day too');
  assert.deepEqual(titlesOn(after.list, '2026-11-02'), []);
  assert.deepEqual(titlesOn(after.list, '2026-11-03'), ['Choir 18:00']);
  assert.deepEqual(titlesOn(after.list, '2026-11-24'), ['Choir 18:00']);
});

test('a skipped day is named again with the new time when the repeat\'s time changes, so other programs still skip it', () => {
  const first = saved([made({})]);
  const skipped = saved(withoutShowing(first.list, first.list[0], '2026-11-16'), first.text);
  const s = skipped.list[0];
  const later = saved(changeAll(skipped.list, s, '2026-11-02', { date: '2026-11-02', start: '14:00', end: '15:00', endDate: undefined }, { ...s, start: '14:00', end: '15:00' }), skipped.text);
  const exdates = eventLines(later.text).filter(l => l.startsWith('EXDATE'));
  assert.equal(exdates.length, 1);
  const dtstart = eventLines(later.text).find(l => l.startsWith('DTSTART'))!;
  // The skipped showing's time is the start's time (in whichever form the start is written).
  assert.equal(exdates[0].slice(exdates[0].length - 6), dtstart.slice(dtstart.length - 6), `${exdates[0]} against ${dtstart}`);
  assert.deepEqual(titlesOn(later.list, '2026-11-16'), []);
  assert.deepEqual(titlesOn(later.list, '2026-11-23'), ['Weekly 14:00']);
});

test('custom repeats: every 2 weeks on Monday and Thursday, 6 times', () => {
  const after = saved([made({ title: 'Swim', every: 2, weekdays: [1, 4], count: 6 })]);
  assert.ok(after.text.includes('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=6'), after.text);
  const e = after.list[0];
  assert.equal(e.every, 2);
  assert.deepEqual(e.weekdays, [1, 4]);
  const days = ['2026-11-02', '2026-11-05', '2026-11-09', '2026-11-12', '2026-11-16', '2026-11-19', '2026-11-30', '2026-12-03', '2026-12-14'];
  assert.deepEqual(days.map(d => occursOn(e, d)), [true, true, false, false, true, true, true, true, false]);
  assert.equal(repeatLabel(e).replace(/\s+/g, ' '), `Every 2 weeks on ${shortDay(1)}, ${shortDay(4)}, 6 times`);
});

test('custom repeats: every 3 days until a date; every 2 months; every 2 years', () => {
  const daily = saved([made({ uid: 'd3', repeat: 'daily', every: 3, until: '2026-11-11' })]);
  assert.ok(daily.text.includes('FREQ=DAILY;INTERVAL=3;UNTIL='));
  assert.deepEqual(['2026-11-02', '2026-11-04', '2026-11-05', '2026-11-08', '2026-11-11', '2026-11-14'].map(d => occursOn(daily.list[0], d)), [true, false, true, true, true, false]);
  const monthly = saved([made({ uid: 'm2', repeat: 'monthly', every: 2, date: '2026-01-15' })]);
  assert.deepEqual(['2026-02-15', '2026-03-15', '2026-05-15'].map(d => occursOn(monthly.list[0], d)), [false, true, true]);
  assert.equal(repeatLabel(monthly.list[0]), 'Every 2 months');
  const yearly = saved([made({ uid: 'y2', repeat: 'yearly', every: 2, date: '2026-03-01', start: '', end: '' })]);
  assert.deepEqual(['2027-03-01', '2028-03-01'].map(d => occursOn(yearly.list[0], d)), [false, true]);
  // A plain repeat says what it always said.
  assert.equal(repeatLabel({ repeat: 'daily', count: 3 }), 'Every day, for 3 days');
});

test('how often a repeat from another program repeats can be changed; the rest of its rule stays', () => {
  const text = ics(['UID:x1', 'SUMMARY:Review', 'DTSTART;VALUE=DATE:20260908', 'RRULE:FREQ=MONTHLY;BYDAY=2TU;WKST=SU', 'DTSTAMP:20260901T000000Z']);
  const list = parseIcs(text);
  const after = saved([{ ...list[0], every: 3 }], text);
  const rule = eventLines(after.text).find(l => l.startsWith('RRULE'))!;
  assert.match(rule, /BYDAY=2TU/);
  assert.match(rule, /WKST=SU/);
  assert.match(rule, /INTERVAL=3/);
  assert.deepEqual(['2026-10-13', '2026-12-08'].map(d => occursOn(after.list[0], d)), [false, true]);
  // Its weekdays, read from the file, can be changed too.
  const weekly = parseIcs(ics(['UID:x2', 'SUMMARY:Run', 'DTSTART;VALUE=DATE:20261102', 'RRULE:FREQ=WEEKLY;BYDAY=MO', 'DTSTAMP:20261101T000000Z']));
  assert.deepEqual(weekly[0].weekdays, [1]);
  const both = saved([{ ...weekly[0], weekdays: [1, 3] }]);
  assert.match(both.text, /RRULE:FREQ=WEEKLY;BYDAY=MO,WE/);
  assert.equal(occursOn(both.list[0], '2026-11-04'), true);
  // An unchanged rule is written back exactly as it was.
  assert.ok(saved(list, text).text.includes('RRULE:FREQ=MONTHLY;BYDAY=2TU;WKST=SU'));
});

test('the 29th, 30th and 31st hint is still given', () => {
  assert.equal(repeatSkipHint('monthly', '2027-01-31'), 'Months with no 31st are skipped.');
  assert.equal(repeatSkipHint('monthly', '2027-01-15'), '');
});

function addDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(y, m - 1, d + 1);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function shortDay(n: number): string {
  return new Date(2025, 0, 5 + n).toLocaleDateString(undefined, { weekday: 'short' });
}
