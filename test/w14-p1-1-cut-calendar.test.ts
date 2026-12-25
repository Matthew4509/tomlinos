// W14-P1-1 (Calendar walk): a Calendar.ics cut short in its last event no longer loses that event at the next save.
// Run: node --test test/w14-p1-1-cut-calendar.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { icsWhole, parseIcs, writeIcs, type CalEvent } from '../src/core/ical.ts';

const ev = (o: Partial<CalEvent>): CalEvent => ({ uid: 'new', title: 'New one', date: '2027-05-12', start: '', end: '', notes: '', repeat: 'none', remind: -1, ...o });

test('W14-P1-1: a file cut short part way through its last event keeps that event at the next save, closed so it shows from then on', () => {
  const cut = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART;VALUE=DATE:20270510\r\nSUMMARY:First\r\nEND:VEVENT\r\n'
    + 'BEGIN:VEVENT\r\nUID:b\r\nDTSTART;VALUE=DATE:20270511\r\nSUMMARY:Second\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGG';
  assert.deepEqual(parseIcs(cut).map(e => e.title), ['First']);
  const saved = writeIcs([...parseIcs(cut), ev({})], cut);
  assert.ok(icsWhole(saved), 'the saved file is whole');
  const back = parseIcs(saved);
  assert.deepEqual(back.map(e => e.title).sort(), ['First', 'New one', 'Second']);
  assert.match(saved, /UID:b\r\nDTSTART;VALUE=DATE:20270511\r\nSUMMARY:Second\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM\r\nEND:VEVENT/);
});
