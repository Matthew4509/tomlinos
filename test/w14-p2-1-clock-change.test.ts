// W14-P2-1 (Calendar walk): a time inside a clock change is read as RFC 5545 says. A time in the hour clocks going
// forward skip moves forward by the gap; a time that happens twice (clocks going back) is the first, earlier one.
// Sydney: 4 Oct 2026 02:00 AEST (+10) becomes 03:00 AEDT (+11); 4 Apr 2027 03:00 AEDT becomes 02:00 AEST.
// Run: node --test test/w14-p2-1-clock-change.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIcs } from '../src/core/ical.ts';

const pad = (n: number) => String(n).padStart(2, '0');
/** The date and time this computer shows for a moment, as the Calendar keeps them. */
const here = (utc: number) => {
  const t = new Date(utc);
  return { date: `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`, start: `${pad(t.getHours())}:${pad(t.getMinutes())}` };
};
const read = (stamp: string, tzid = 'Australia/Sydney', zone = '') => {
  const e = parseIcs(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${zone}BEGIN:VEVENT\r\nUID:g\r\nDTSTART;TZID=${tzid}:${stamp}\r\nSUMMARY:Clock change\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`)[0];
  return { date: e.date, start: e.start };
};

test('W14-P2-1: 02:30 on the Sydney spring-forward night (4 Oct 2026) is 03:30 AEDT (16:30 UTC the day before), not 01:30', () => {
  assert.deepEqual(read('20261004T023000'), here(Date.UTC(2026, 9, 3, 16, 30)));
  // Either side of the gap is unchanged.
  assert.deepEqual(read('20261004T013000'), here(Date.UTC(2026, 9, 3, 15, 30)));
  assert.deepEqual(read('20261004T033000'), here(Date.UTC(2026, 9, 3, 16, 30)));
});

test('W14-P2-1: 02:30 on the Sydney fall-back night (4 Apr 2027) is the first 02:30 (AEDT, 15:30 UTC the day before)', () => {
  assert.deepEqual(read('20270404T023000'), here(Date.UTC(2027, 3, 3, 15, 30)));
  assert.deepEqual(read('20270404T013000'), here(Date.UTC(2027, 3, 3, 14, 30)));
  assert.deepEqual(read('20270404T033000'), here(Date.UTC(2027, 3, 3, 17, 30)));
});

// The same rules when the zone is one only the file describes (a name no browser knows).
const SYDNEY = 'BEGIN:VTIMEZONE\r\nTZID:My Sydney\r\n'
  + 'BEGIN:STANDARD\r\nDTSTART:20080406T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU\r\nTZOFFSETFROM:+1100\r\nTZOFFSETTO:+1000\r\nEND:STANDARD\r\n'
  + 'BEGIN:DAYLIGHT\r\nDTSTART:20081005T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU\r\nTZOFFSETFROM:+1000\r\nTZOFFSETTO:+1100\r\nEND:DAYLIGHT\r\n'
  + 'END:VTIMEZONE\r\n';

test('W14-P2-1: a zone the file describes itself follows the same rules in the gap and in the repeated hour', () => {
  assert.deepEqual(read('20261004T023000', 'My Sydney', SYDNEY), here(Date.UTC(2026, 9, 3, 16, 30)));
  assert.deepEqual(read('20261004T013000', 'My Sydney', SYDNEY), here(Date.UTC(2026, 9, 3, 15, 30)));
  assert.deepEqual(read('20261004T033000', 'My Sydney', SYDNEY), here(Date.UTC(2026, 9, 3, 16, 30)));
  assert.deepEqual(read('20270404T023000', 'My Sydney', SYDNEY), here(Date.UTC(2027, 3, 3, 15, 30)));
  assert.deepEqual(read('20270404T033000', 'My Sydney', SYDNEY), here(Date.UTC(2027, 3, 3, 17, 30)));
  // Midsummer and midwinter keep their offsets.
  assert.deepEqual(read('20270115T090000', 'My Sydney', SYDNEY), here(Date.UTC(2027, 0, 14, 22, 0)));
  assert.deepEqual(read('20270715T090000', 'My Sydney', SYDNEY), here(Date.UTC(2027, 6, 14, 23, 0)));
});
