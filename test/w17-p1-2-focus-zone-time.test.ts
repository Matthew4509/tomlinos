// W17-P1-2: the Panel's Focus tile and My Projects' "Next:" line give a repeating entry written in another time zone
// the time of that day's showing here, as the Today tile and Calendar do, not the time of its first showing.
// Run: node --test test/w17-p1-2-focus-zone-time.test.ts
process.env.TZ = 'Europe/London'; // this process only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { eventsShownOn, parseIcs } from '../src/core/ical.ts';
import { nextFor, startOn } from '../src/apps/projects/data.ts';

const ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//walk//EN', 'BEGIN:VEVENT', 'UID:ny@walk', 'SUMMARY:NY weekly',
  'DTSTART;TZID=America/New_York:20270105T090000', 'DTEND;TZID=America/New_York:20270105T093000', 'RRULE:FREQ=WEEKLY',
  'X-TOMLINOS-PROJECT:p1', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');

test('W17-P1-2: the next showing of a New York weekly entry is given at its London time that day', () => {
  const events = parseIcs(ICS);
  const day = '2027-03-16'; // New York on summer time since 14 Mar; London not until 28 Mar
  assert.equal(eventsShownOn(events, day)[0]?.start, '13:00', 'set-up: the day list gives 13:00 in London');
  const n = nextFor(events, 'p1', day)!;
  assert.equal(n.next, day);
  assert.equal(startOn(n.event, n.next), '13:00');
  assert.equal(startOn(n.event, '2027-01-12'), '14:00', 'before New York changed its clocks');
});

test('W17-P1-2: the Focus tile and My Projects print that time', () => {
  for (const file of ['src/apps/panel.ts', 'src/apps/projects.ts']) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /n\.event\.start \|\| 'all day'/, `${file} prints the first showing's time`);
    assert.match(src, /startOn\(n\.event, n\.next\) \|\| 'all day'/, file);
  }
});
