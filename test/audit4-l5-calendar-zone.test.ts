// PIM4-P1-2: an event made here was written as floating time (no zone), so another device, or this one after its zone
// changed, showed the same clock time: a different moment. A time set here is now written in this computer's zone (by
// its world name, with a VTIMEZONE describing it) or in UTC; an all-day event stays a date; an older floating event
// still reads as that clock time wherever the person is.
// Run: node --test test/audit4-l5-calendar-zone.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsShownOn, parseIcs, writeIcs, type CalEvent } from '../src/core/ical.ts';

function inZone<T>(zone: string, fn: () => T): T {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

const ev = (over: Partial<CalEvent>): CalEvent => ({ uid: 'mine', title: 'Dentist', date: '2026-12-24', start: '10:00', end: '11:00', notes: '', repeat: 'none', remind: -1, ...over });
// An event's lines of one name (not the zone's own DTSTART and RRULE).
const line = (text: string, name: string) => text.split('BEGIN:VEVENT').slice(1).join('').split('\r\n').filter(l => l.startsWith(name));
// Two zones set for the run only: one with a clock change (the event is made there), one without.
const MADE = 'America/New_York';
const ELSEWHERE = 'Asia/Tokyo';

test('PIM4-P1-2: an event made here is written with its zone, and keeps its moment in another zone', () => {
  const out = inZone(MADE, () => writeIcs([ev({})]));
  assert.ok(/DTSTART;TZID=|DTSTART:\d{8}T\d{6}Z/.test(out), `written as: ${/DTSTART[^\r]*/.exec(out)?.[0]}`);
  assert.deepEqual(line(out, 'DTSTART'), [`DTSTART;TZID=${MADE}:20261224T100000`]);
  assert.deepEqual(line(out, 'DTEND'), [`DTEND;TZID=${MADE}:20261224T110000`]);
  // The zone is described in the file once, as the standard asks for every TZID.
  assert.equal(out.split('\r\n').filter(l => l === `TZID:${MADE}`).length, 1);
  // 10:00 in winter there is 15:00 UTC: midnight the next day in the other zone.
  const [there] = inZone(ELSEWHERE, () => parseIcs(out));
  assert.deepEqual([there.date, there.start, there.end, there.endDate], ['2026-12-25', '00:00', '01:00', undefined]);
  // Read back where it was made: the same clock time.
  const [home] = inZone(MADE, () => parseIcs(out));
  assert.deepEqual([home.date, home.start, home.end], ['2026-12-24', '10:00', '11:00']);
});

test('the zone written in the file describes the clock changes (read by a program that does not know its name)', () => {
  const out = inZone(MADE, () => writeIcs([ev({}), ev({ uid: 'summer', date: '2026-07-01', start: '09:30', end: '10:00' })]));
  assert.match(out, /BEGIN:DAYLIGHT\r\nTZOFFSETFROM:-0500\r\nTZOFFSETTO:-0400\r\nDTSTART:19700308T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\r\nEND:DAYLIGHT/);
  assert.match(out, /BEGIN:STANDARD\r\nTZOFFSETFROM:-0400\r\nTZOFFSETTO:-0500\r\nDTSTART:19701101T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\r\nEND:STANDARD/);
  // The same file with a zone name no browser knows: the times come from the file's own description of the zone.
  const unknown = out.split(MADE).join('Made Up Zone');
  const read = inZone(ELSEWHERE, () => parseIcs(unknown));
  assert.deepEqual(read.map(e => [e.date, e.start]), [['2026-12-25', '00:00'], ['2026-07-01', '22:30']]);
});

test('a zone without clock changes is described with one offset; in UTC the times are written with a Z', () => {
  const tokyo = inZone(ELSEWHERE, () => writeIcs([ev({})]));
  assert.match(tokyo, /BEGIN:STANDARD\r\nTZOFFSETFROM:\+0900\r\nTZOFFSETTO:\+0900\r\nDTSTART:19700101T000000\r\nEND:STANDARD/);
  assert.deepEqual(line(tokyo, 'DTSTART'), [`DTSTART;TZID=${ELSEWHERE}:20261224T100000`]);
  const utc = inZone('UTC', () => writeIcs([ev({})]));
  assert.deepEqual(line(utc, 'DTSTART'), ['DTSTART:20261224T100000Z']);
  assert.deepEqual(line(utc, 'DTEND'), ['DTEND:20261224T110000Z']);
  assert.ok(!utc.includes('VTIMEZONE'), 'no zone to describe');
});

test('an all-day event stays a date, and a file of only all-day events gets no time zone', () => {
  const out = inZone(MADE, () => writeIcs([ev({ start: '', end: '', endDate: '2026-12-26' })]));
  assert.deepEqual(line(out, 'DTSTART'), ['DTSTART;VALUE=DATE:20261224']);
  assert.deepEqual(line(out, 'DTEND'), ['DTEND;VALUE=DATE:20261227']);
  assert.ok(!out.includes('VTIMEZONE'));
  const [back] = inZone(ELSEWHERE, () => parseIcs(out));
  assert.deepEqual([back.date, back.start, back.endDate], ['2026-12-24', '', '2026-12-26']);
});

test('a weekly event made here keeps its clock time across a change of clocks where it was made, and its moment elsewhere', () => {
  const out = inZone(MADE, () => writeIcs([ev({ title: 'Choir', date: '2026-10-26', start: '09:00', end: '10:00', repeat: 'weekly', until: '2026-11-16' })]));
  // The last day is the end of that day there, in UTC.
  assert.deepEqual(line(out, 'RRULE'), ['RRULE:FREQ=WEEKLY;UNTIL=20261117T045959Z']);
  const at = (zone: string, day: string) => inZone(zone, () => eventsShownOn(parseIcs(out), day).map(e => e.start));
  // Clocks there go back on 1 November: 09:00 both sides of it there; 22:00 then 23:00 in the other zone.
  assert.deepEqual([at(MADE, '2026-10-26'), at(MADE, '2026-11-02')], [['09:00'], ['09:00']]);
  assert.deepEqual([at(ELSEWHERE, '2026-10-26'), at(ELSEWHERE, '2026-11-02'), at(ELSEWHERE, '2026-11-16'), at(ELSEWHERE, '2026-11-23')], [['22:00'], ['23:00'], ['23:00'], []]);
});

test('an older floating event still reads as that clock time wherever the person is; kept unchanged it is written back as it was', () => {
  const old = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:old', 'SUMMARY:Old', 'DTSTART:20261224T100000', 'DTEND:20261224T110000', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  for (const zone of [MADE, ELSEWHERE]) {
    const [e] = inZone(zone, () => parseIcs(old));
    assert.deepEqual([e.date, e.start, e.end], ['2026-12-24', '10:00', '11:00'], zone);
    const back = inZone(zone, () => writeIcs([{ ...e, title: 'Renamed' }], old));
    assert.deepEqual(line(back, 'DTSTART'), ['DTSTART:20261224T100000'], 'its time was not changed here: kept as the file wrote it');
    assert.ok(!back.includes('VTIMEZONE'));
  }
});

test('a floating repeat moved here is written in the zone, with its skipped days following it', () => {
  const old = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:d', 'SUMMARY:Daily', 'DTSTART:20261201T090000', 'RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20261203T090000', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const out = inZone(MADE, () => {
    const [e] = parseIcs(old);
    return writeIcs([{ ...e, start: '08:00' }], old);
  });
  assert.deepEqual(line(out, 'DTSTART'), [`DTSTART;TZID=${MADE}:20261201T080000`]);
  // The skipped showing is named at the new time, as the standard matches it by its start (gap 8).
  assert.deepEqual(line(out, 'EXDATE'), [`EXDATE;TZID=${MADE}:20261203T080000`]);
  const utc = inZone('UTC', () => {
    const [e] = parseIcs(old);
    return writeIcs([{ ...e, start: '08:00' }], old);
  });
  assert.deepEqual(line(utc, 'EXDATE'), ['EXDATE:20261203T080000Z']);
  // The skipped day is still skipped where it was made.
  const days = inZone(MADE, () => ['2026-12-02', '2026-12-03', '2026-12-04'].map(d => eventsShownOn(parseIcs(out), d).length));
  assert.deepEqual(days, [1, 0, 1]);
});

test('saving twice in the same zone writes the zone once, and an event from a file keeps its own zone lines', () => {
  const first = inZone(MADE, () => writeIcs([ev({})]));
  const second = inZone(MADE, () => writeIcs([...parseIcs(first), ev({ uid: 'two', date: '2026-12-28' })], first));
  assert.equal(second.split('\r\n').filter(l => l === 'BEGIN:VTIMEZONE').length, 1);
  const google = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:g', 'SUMMARY:G', 'DTSTART:20261224T150000Z', 'DTEND:20261224T160000Z', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const back = inZone(ELSEWHERE, () => writeIcs(parseIcs(google), google));
  assert.deepEqual(line(back, 'DTSTART'), ['DTSTART:20261224T150000Z']);
  assert.ok(!back.includes('VTIMEZONE'), 'nothing set here, so no zone is added');
});
