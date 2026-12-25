// W14-P2-3 (Calendar walk): a long UID from another calendar is kept whole.
// Run: node --test test/w14-p2-3-long-uid.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIcs, writeIcs } from '../src/core/ical.ts';

test('W14-P2-3: an imported UID longer than 200 letters is kept whole at the next save, so the event still matches its source', () => {
  const uid = 'x'.repeat(250) + '@example.com';
  const text = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;VALUE=DATE:20270510\r\nSUMMARY:U\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  assert.ok(writeIcs(parseIcs(text), text).replace(/\r\n /g, '').includes(`UID:${uid}\r\n`));
});
