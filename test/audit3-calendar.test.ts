// Round-3 audit of the Calendar and Contacts (core/ical.ts, core/vcard.ts, calendar-sources.ts, contacts.ts): faults
// found by trying to break them. A test without a todo fails while its fault (P0) is open; { todo: 'P1' } marks the
// lesser faults so the suite stays green. The app-level faults (settings wiped, two tabs, midnight) are in
// test/browser-audit3-calendar.mjs.
// Run: node --test test/audit3-calendar.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, eventsOn, eventsShownOn, importEvents, importSummary, parseIcs, type CalEvent } from '../src/core/ical.ts';
import { parseVcf } from '../src/core/vcard.ts';
import { dueReminders } from '../src/shell/reminders.ts';
import { readSettings, writeSettings, defaultSettings } from '../src/apps/calendar-sources.ts';
import { formChanges, formValues } from '../src/apps/contacts.ts';

const ics = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap(e => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');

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

function showings(events: CalEvent[], from: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const day = addDays(from, i);
    for (const e of eventsOn(events, day)) out.push(`${day} ${e.start}`);
  }
  return out;
}

// ---- P0 ----

test('CAL3-P0-1: reminders still show when the saved "reminded until" mark is dated ahead (a clock that ran fast once, or was put back)', () => {
  inZone('Europe/London', () => {
    const events = parseIcs(ics(['UID:r', 'DTSTART:20261102T090000', 'X-TOMLINOS-REMIND:0', 'SUMMARY:Dentist']));
    const now = new Date(2026, 10, 2, 9, 0, 30).getTime();
    assert.equal(dueReminders(events, now, 0).length, 1, 'shown with no mark');
    // The mark a year ahead: every reminder is silently skipped for that year.
    assert.equal(dueReminders(events, now, now + 365 * 86400000).length, 1, 'a reminder due now must not be skipped because the mark is in the future');
  });
});

test('CAL3-P0-2: a month with term-long yearly events (an event over several days that repeats) draws in under 2 seconds, not a frozen page', () => {
  inZone('Europe/London', () => {
    // 200 events of a few months each, repeating yearly: a school or club calendar, or a crafted file well under 4 MB.
    const many: string[][] = [];
    for (let i = 0; i < 200; i++) many.push([`UID:t${i}`, 'DTSTART;VALUE=DATE:20260105', 'DTEND;VALUE=DATE:20260410', 'RRULE:FREQ=YEARLY', `SUMMARY:Term ${i}`]);
    const events = parseIcs(ics(...many));
    const t0 = Date.now();
    // What drawing one month does: every one of its 42 days.
    for (let d = 0; d < 42; d++) eventsShownOn(events, addDays('2027-06-01', d));
    const ms = Date.now() - t0;
    assert.ok(ms < 2000, `one month took ${ms} ms to work out (each click on a day draws the month again)`);
  });
});

test('CAL3-P0-3: an Outlook event in a "Customized Time Zone" (its VTIMEZONE in the file) shows at its real time in another zone', () => {
  inZone('America/Los_Angeles', () => {
    // 09:00 in a zone of +11:00 in November (Sydney summer) is 14:00 the day before in Los Angeles.
    const text = ['BEGIN:VCALENDAR', 'VERSION:2.0',
      'BEGIN:VTIMEZONE', 'TZID:Customized Time Zone',
      'BEGIN:STANDARD', 'DTSTART:16010101T030000', 'TZOFFSETFROM:+1100', 'TZOFFSETTO:+1000', 'RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=4', 'END:STANDARD',
      'BEGIN:DAYLIGHT', 'DTSTART:16010101T020000', 'TZOFFSETFROM:+1000', 'TZOFFSETTO:+1100', 'RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=10', 'END:DAYLIGHT',
      'END:VTIMEZONE',
      'BEGIN:VEVENT', 'UID:o1', 'DTSTART;TZID="Customized Time Zone":20261103T090000', 'DTEND;TZID="Customized Time Zone":20261103T100000', 'SUMMARY:Call', 'END:VEVENT',
      'END:VCALENDAR', ''].join('\r\n');
    assert.deepEqual(showings(parseIcs(text), '2026-11-01', 5), ['2026-11-02 14:00']);
  });
});

// ---- P1 ----

test('CAL3-P1-1: common Google and Outlook rules show on every day they give (last weekday, last day of month, 1st and 15th, 4th Thursday)', { todo: 'P1' }, () => {
  inZone('Europe/London', () => {
    const lastWeekday = parseIcs(ics(['UID:a', 'DTSTART:20261130T090000', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', 'SUMMARY:Payroll']));
    assert.deepEqual(showings(lastWeekday, '2026-11-01', 70), ['2026-11-30 09:00', '2026-12-31 09:00']);
    const lastDay = parseIcs(ics(['UID:b', 'DTSTART;VALUE=DATE:20261130', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=-1', 'SUMMARY:Rent']));
    assert.deepEqual(showings(lastDay, '2026-11-01', 70), ['2026-11-30 ', '2026-12-31 ']);
    const twice = parseIcs(ics(['UID:c', 'DTSTART;VALUE=DATE:20261101', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15', 'SUMMARY:Bins']));
    assert.deepEqual(showings(twice, '2026-11-01', 31), ['2026-11-01 ', '2026-11-15 ', '2026-12-01 ']);
    const thanks = parseIcs(ics(['UID:d', 'DTSTART;VALUE=DATE:20261126', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', 'SUMMARY:Dinner']));
    assert.deepEqual(showings(thanks, '2026-11-01', 400), ['2026-11-26 ', '2027-11-25 ']);
  });
});

test('CAL3-P1-2: extra days given by RDATE (Apple and Outlook write them) show', { todo: 'P1' }, () => {
  inZone('Europe/London', () => {
    const events = parseIcs(ics(['UID:a', 'DTSTART:20261102T090000', 'RDATE:20261105T090000,20261120T090000', 'SUMMARY:Class']));
    assert.deepEqual(showings(events, '2026-11-01', 30), ['2026-11-02 09:00', '2026-11-05 09:00', '2026-11-20 09:00']);
  });
});

test('CAL3-P1-3: the import report says which repeats are shown only on their first day (a rule the Calendar cannot show, or extra RDATE days)', { todo: 'P1' }, () => {
  const done = importEvents([], ics(['UID:a', 'DTSTART:20261110T090000', 'RRULE:FREQ=MONTHLY;BYDAY=2TU', 'SUMMARY:Board'], ['UID:b', 'DTSTART:20261110T090000', 'RDATE:20261111T090000', 'SUMMARY:Class']));
  const lines = importSummary(done.report).join(' ');
  assert.match(lines, /first day|only once|cannot show|not shown/i, `the report was: ${lines}`);
});

test('CAL3-P1-4: a 51st subscribed calendar is not dropped silently the next time the settings are read', { todo: 'P1' }, () => {
  const s = defaultSettings();
  for (let i = 0; i < 51; i++) s.subscriptions.push({ id: `s${i}`, name: `Cal ${i}`, url: `https://cal${i}.invalid/c.ics`, colour: 'blue', shown: true, every: 6, fetched: 1, problem: '' });
  // Add by link has no limit; the reader keeps 50.
  assert.equal(readSettings(writeSettings(s)).subscriptions.length, 51);
});

test('CAL3-P1-5: two Contacts windows each adding a phone number to one person keep both numbers', { todo: 'P1' }, () => {
  const person = parseVcf('BEGIN:VCARD\r\nVERSION:3.0\r\nUID:p1\r\nFN:Sample Person\r\nTEL:0100\r\nEND:VCARD\r\n')[0];
  const opened = formValues(person);
  // Window A saved a second number first: the file now holds 0100 and 0200.
  const onDisk = { ...person, phones: ['0100', '0200'] };
  // Window B, opened before that, adds 0300 and saves: what Save does (contacts.ts: { ...now, ...changes }).
  const changes = formChanges(opened, { ...opened, phones: '0100\n0300' });
  assert.equal(typeof changes, 'object');
  const saved = { ...onDisk, ...(changes as object) } as typeof person;
  assert.deepEqual([...saved.phones].sort(), ['0100', '0200', '0300']);
});

test('CAL3-P1-6: a vCard 2.1 AGENT card inside a card keeps the outer person and the lines after it', { todo: 'P1' }, () => {
  const people = parseVcf(['BEGIN:VCARD', 'VERSION:2.1', 'FN:Outer Person', 'AGENT:', 'BEGIN:VCARD', 'FN:Assistant', 'END:VCARD', 'TEL:0100', 'END:VCARD', ''].join('\r\n'));
  assert.ok(people.some(p => p.name === 'Outer Person' && p.phones.includes('0100')), JSON.stringify(people.map(p => [p.name, p.phones])));
});
