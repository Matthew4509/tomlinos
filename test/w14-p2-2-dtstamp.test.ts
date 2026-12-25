// W14-P2-2 (Calendar walk): events written here carry a DTSTAMP.
// Run: node --test test/w14-p2-2-dtstamp.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIcs, writeIcs, type CalEvent } from '../src/core/ical.ts';

const ev = (o: Partial<CalEvent>): CalEvent => ({ uid: 'u1', title: 'T', date: '2027-05-10', start: '', end: '', notes: '', repeat: 'none', remind: -1, ...o });

test('W14-P2-2: an event made here carries a DTSTAMP (RFC 5545: required once in every VEVENT), and keeps it through later saves', () => {
  const first = writeIcs([ev({ start: '10:00', end: '11:00' })]);
  const stamps = first.match(/^DTSTAMP:\d{8}T\d{6}Z$/gm) ?? [];
  assert.equal(stamps.length, 1);
  const again = writeIcs(parseIcs(first), first);
  assert.equal(again, first);
  // A file from elsewhere with no DTSTAMP is written back as it was (byte for byte, when nothing changed).
  const other = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//TomlinOS//Calendar//EN\r\nBEGIN:VEVENT\r\nUID:o\r\nSUMMARY:O\r\nDTSTART;VALUE=DATE:20270510\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  assert.equal(writeIcs(parseIcs(other), other), other);
});
