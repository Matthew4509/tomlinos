// Calendar keeps what its file holds: long notes are kept whole through later saves, and a Calendar.ics that holds
// something else (a web page, plain notes) is never saved over by the next event.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIcs, writeIcs, type CalEvent } from '../src/core/ical.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { recordFile } from '../src/shell/recordfile.ts';

const event = (over: Partial<CalEvent> = {}): CalEvent => ({ ...parseIcs('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART;VALUE=DATE:20270510\r\nSUMMARY:Meeting\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')[0], ...over });

test('notes longer than 20,000 letters are kept whole through a later save of another event', () => {
  const notes = 'Minutes of the meeting. '.repeat(1200);
  const first = writeIcs([event({ notes })]);
  const second = writeIcs([...parseIcs(first), event({ uid: 'u2', title: 'Other' })], first);
  assert.equal(parseIcs(second).find(e => e.uid === 'u1')!.notes.length, notes.length);
});

test('a Calendar.ics holding a web page is not saved over by a new event, and is left as it was', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  const page = '<!DOCTYPE html><html><body><p>My plans, not a calendar.</p></body></html>\n';
  await fs.writeText('/Documents/Calendar.ics', page);
  const file = recordFile(fs, '/Documents/Calendar.ics', parseIcs, writeIcs);
  await assert.rejects(file.change(list => [...list, event()]), /not saved over/);
  assert.equal(new TextDecoder().decode(await fs.readFile('/Documents/Calendar.ics')), page);
});

test('an empty calendar (only its opening and closing lines) still takes a new event', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  await fs.writeText('/Documents/Calendar.ics', 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//EN\r\nEND:VCALENDAR\r\n');
  const file = recordFile(fs, '/Documents/Calendar.ics', parseIcs, writeIcs);
  const after = await file.change(list => [...list, event()]);
  assert.equal(after.length, 1);
});
