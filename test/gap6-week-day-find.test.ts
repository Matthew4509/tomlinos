// Gap 6: the Calendar's week and day views, and Find events. Where each event goes in a day's column (all day across
// the top; the rest from its start to its end, side by side where they overlap), which week a day is in, and what
// Find events finds (name, place and notes, in every month, a repeat on its next showing).
// Run: node --test test/gap6-week-day-find.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsShownByDay, parseIcs, writeIcs, type CalEvent } from '../src/core/ical.ts';
import { blocksOn, hourLabel, weekOf } from '../src/apps/calendar/time.ts';
import { eventSays, findEvents } from '../src/apps/calendar/find.ts';
import { withoutShowing } from '../src/apps/calendar/repeats.ts';

const ev = (over: Partial<CalEvent>): CalEvent => ({ uid: crypto.randomUUID(), title: 'x', date: '2026-11-26', start: '', end: '', notes: '', repeat: 'none', remind: -1, ...over });
const laid = (events: CalEvent[], day: string) => blocksOn(eventsShownByDay(events, [day]).get(day) ?? [], day);

test('a week is Monday to Sunday, whichever day of it is chosen', () => {
  assert.deepEqual(weekOf('2026-11-26'), ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
  assert.deepEqual(weekOf('2026-11-29')[0], '2026-11-23', 'a Sunday is the end of its week');
  assert.deepEqual(weekOf('2026-11-23')[0], '2026-11-23');
  assert.deepEqual(weekOf('2026-12-31'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'], 'across the new year');
  assert.equal(hourLabel(7), '07:00');
});

test('all-day events and those of a whole day or more go across the top; the rest in the column from start to end', () => {
  const day = '2026-11-26';
  const { allDay, timed } = laid([
    ev({ title: 'Holiday' }),
    ev({ title: 'Conference', start: '09:00', end: '17:00', date: '2026-11-25', endDate: '2026-11-27' }),
    ev({ title: 'Meeting', start: '09:30', end: '11:00' }),
    ev({ title: 'Call', start: '14:00' }),
  ], day);
  assert.deepEqual(allDay.map(e => e.title).sort(), ['Conference', 'Holiday']);
  assert.deepEqual(timed.map(b => [b.event.title, b.from, b.to]), [['Meeting', 570, 660], ['Call', 840, 900]], 'no end time: an hour');
});

test('an event past midnight shows to midnight on its first day and from midnight on the next', () => {
  const shift = ev({ title: 'Night shift', start: '22:00', end: '06:00', endDate: '2026-11-27' });
  assert.deepEqual(laid([shift], '2026-11-26').timed.map(b => [b.from, b.to]), [[1320, 1440]]);
  assert.deepEqual(laid([shift], '2026-11-27').timed.map(b => [b.from, b.to]), [[0, 360]]);
  // A repeat past midnight: each showing the same.
  const weekly = ev({ title: 'Late', start: '23:00', end: '01:00', endDate: '2026-11-27', repeat: 'weekly' });
  assert.deepEqual(laid([weekly], '2026-12-04').timed.map(b => [b.from, b.to]), [[0, 60]]);
  assert.deepEqual(laid([weekly], '2026-12-03').timed.map(b => [b.from, b.to]), [[1380, 1440]]);
});

test('overlapping events share the width; one after them has it all again', () => {
  const { timed } = laid([
    ev({ title: 'A', start: '09:00', end: '10:00' }),
    ev({ title: 'B', start: '09:30', end: '10:30' }),
    ev({ title: 'C', start: '10:00', end: '11:00' }),
    ev({ title: 'D', start: '12:00', end: '13:00' }),
  ], '2026-11-26');
  const at = Object.fromEntries(timed.map(b => [b.event.title, [b.col, b.cols]]));
  assert.deepEqual(at, { A: [0, 2], B: [1, 2], C: [0, 2], D: [0, 1] });
});

test('a skipped showing is not drawn in the week', () => {
  const text = writeIcs([ev({ uid: 'r', title: 'Daily', start: '08:00', end: '08:30', date: '2026-11-23', repeat: 'daily' })]);
  const list = parseIcs(text);
  const after = parseIcs(writeIcs(withoutShowing(list, list[0], '2026-11-25'), text));
  const byDay = eventsShownByDay(after, weekOf('2026-11-25'));
  assert.deepEqual(weekOf('2026-11-25').map(d => byDay.get(d)!.length), [1, 1, 0, 1, 1, 1, 1]);
});

test('Find events finds by name, place and notes, any case, every word', () => {
  assert.equal(eventSays({ title: 'Dentist', where: 'High Street', notes: 'Bring the card' }, ['dentist']), true);
  assert.equal(eventSays({ title: 'Dentist', where: 'High Street', notes: 'Bring the card' }, ['high', 'card']), true);
  assert.equal(eventSays({ title: 'Dentist', where: 'High Street', notes: '' }, ['dentist', 'low']), false);
  const list = [
    ev({ title: 'Dentist', date: '2027-03-02' }),
    ev({ title: 'Dentist', date: '2026-01-10' }),
    ev({ title: 'Tea', where: 'The dentist’s café', date: '2026-12-01' }),
    ev({ title: 'Lunch', notes: 'after the DENTIST', date: '2025-06-01' }),
    ev({ title: 'Gym', date: '2026-12-02' }),
  ];
  const { found, more } = findEvents(list, 'dentist', '2026-11-26');
  assert.equal(more, 0);
  // Still to come first, soonest first; then the earlier ones, latest first.
  assert.deepEqual(found.map(f => [f.event.title, f.day, f.upcoming]), [
    ['Tea', '2026-12-01', true], ['Dentist', '2027-03-02', true], ['Dentist', '2026-01-10', false], ['Lunch', '2025-06-01', false],
  ]);
  assert.deepEqual(findEvents(list, '   ', '2026-11-26').found, []);
});

test('Find events lists a repeat once, on its next showing; a cancelled one or a skipped day is not found', () => {
  const list = [
    ev({ title: 'Choir practice', date: '2026-01-05', start: '19:00', repeat: 'weekly' }),
    ev({ title: 'Choir concert', date: '2026-12-10', cancelled: true }),
  ];
  const { found } = findEvents(list, 'choir', '2026-11-26');
  assert.deepEqual(found.map(f => [f.event.title, f.day]), [['Choir practice', '2026-11-30']]);
  // A repeat that ended: on its first day, among the earlier ones.
  const ended = findEvents([ev({ title: 'Course', date: '2026-01-05', repeat: 'weekly', count: 3 })], 'course', '2026-11-26').found;
  assert.deepEqual(ended.map(f => [f.day, f.upcoming]), [['2026-01-05', false]]);
  // At most so many, with how many more.
  const many = Array.from({ length: 120 }, (_, i) => ev({ title: `Visit ${i}`, date: '2027-01-01' }));
  const capped = findEvents(many, 'visit', '2026-11-26', 100);
  assert.equal(capped.found.length, 100);
  assert.equal(capped.more, 20);
});
