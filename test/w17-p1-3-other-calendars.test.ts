// W17-P1-3: what the Panel's Today tile reads beside the person's own calendar is what Calendar shows: the subscribed
// calendars that are shown (from their last copies, in any text encoding Calendar reads) and the holidays switched on.
// Run: node --test test/w17-p1-3-other-calendars.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { defaultSettings, otherCalendars, SETTINGS_PATH, SUBSCRIPTIONS_FOLDER, writeSettings } from '../src/apps/calendar-sources.ts';

const ics = (uid: string, title: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20261226T150000\r\nSUMMARY:${title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const utf16 = (text: string) => new Uint8Array([0xff, 0xfe, ...[...text].flatMap(c => [c.charCodeAt(0), 0])]);

test('W17-P1-3: shown subscriptions (a UTF-16 copy too) and the public holidays switched on; hidden ones left out', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder(SUBSCRIPTIONS_FOLDER);
  await fs.writeFile(`${SUBSCRIPTIONS_FOLDER}/club.ics`, utf16(ics('c1', 'Club night')));
  await fs.writeText(`${SUBSCRIPTIONS_FOLDER}/off.ics`, ics('o1', 'Hidden one'));
  const s = defaultSettings();
  const sub = { name: 'x', url: 'https://example.org/c.ics', colour: 'blue', every: 6, fetched: 1, problem: '' };
  s.subscriptions.push({ ...sub, id: 'club', shown: true }, { ...sub, id: 'off', shown: false });
  s.holidays = { ...s.holidays, region: 'AU-NSW', publicOn: true };
  await fs.writeText(SETTINGS_PATH, writeSettings(s));
  const { events } = await otherCalendars(fs, 2026);
  const titles = events.map(e => e.title);
  assert.ok(titles.includes('Club night'), titles.slice(0, 5).join(', '));
  assert.ok(!titles.includes('Hidden one'));
  assert.ok(events.some(e => e.date === '2026-12-25' && /Christmas/.test(e.title)), 'Christmas Day is among the holidays');
});

test('W17-P1-3: with no calendar settings there is nothing beside the own calendar', async () => {
  const fs = new FileSystem(new MemoryStore());
  assert.deepEqual((await otherCalendars(fs, 2026)).events, []);
});
