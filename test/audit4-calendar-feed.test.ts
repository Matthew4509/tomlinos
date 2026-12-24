// PIM4-P0-2: a calendar feed that comes back cut off part way must never replace the last good copy. The page checks
// the text is whole (icsWhole), and the server refuses a cut feed in words with {cut: true}; a whole but empty feed is
// still taken (a calendar may really be empty).
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { icsWhole, parseIcs } from '../src/core/ical.ts';
import { cutFeedNote } from '../src/apps/calendar-sources.ts';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';

const ics = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const EVENT = ['BEGIN:VEVENT', 'UID:e1', 'DTSTART:20261201T090000Z', 'SUMMARY:Hello', 'END:VEVENT'];
const CUT = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:e1\r\nDTST';

test('PIM4-P0-2: a feed cut off part way is told apart from a calendar that is really empty', () => {
  assert.equal(icsWhole(CUT), false, 'cut mid-event');
  assert.equal(icsWhole(ics()), true, 'whole and empty');
  assert.deepEqual(parseIcs(ics()), [], 'a whole empty calendar reads as no events, without a crash');
  assert.equal(icsWhole(ics(...EVENT)), true);
});

test('icsWhole: what counts as whole', () => {
  // Trailing blank lines and spaces, lower case, a folded line, LF only: still whole.
  assert.equal(icsWhole(ics(...EVENT) + '\r\n\r\n   \r\n'), true);
  assert.equal(icsWhole(ics(...EVENT).toLowerCase()), true);
  assert.equal(icsWhole(ics('BEGIN:VEVENT', 'UID:e1', 'DTSTART:20261201T090000Z', 'SUMMARY:A long', ' title', 'END:VEVENT')), true);
  assert.equal(icsWhole(ics(...EVENT).replace(/\r\n/g, '\n')), true);
  assert.equal(icsWhole(ics('BEGIN:VTIMEZONE', 'TZID:X', 'BEGIN:STANDARD', 'TZOFFSETTO:+0000', 'END:STANDARD', 'END:VTIMEZONE', ...EVENT)), true);
  // Cut after a whole event, cut inside END:VCALENDAR, an event without its END, ENDs in the wrong order, nothing at all.
  assert.equal(icsWhole(['BEGIN:VCALENDAR', 'VERSION:2.0', ...EVENT, ''].join('\r\n')), false);
  assert.equal(icsWhole(['BEGIN:VCALENDAR', 'VERSION:2.0', ...EVENT, 'END:VCAL'].join('\r\n')), false);
  assert.equal(icsWhole(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:e1', 'END:VCALENDAR'].join('\r\n')), false);
  assert.equal(icsWhole(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'BEGIN:VALARM', 'END:VEVENT', 'END:VALARM', 'END:VCALENDAR'].join('\r\n')), false);
  assert.equal(icsWhole(''), false);
  assert.equal(icsWhole('VERSION:2.0\r\nEND:VCALENDAR\r\n'), false);
  // A property line after the calendar ended is not a whole calendar file.
  assert.equal(icsWhole(ics(...EVENT) + 'X-MORE:1\r\n'), false);
});

test('the note says the last copy is kept on a refresh, and that nothing was added when adding', () => {
  assert.equal(cutFeedNote('https://calendar.example.com/a/b.ics', true), 'The calendar at calendar.example.com could not be read whole just now, so the last copy is kept.');
  assert.equal(cutFeedNote('webcal://cal.example.org/x.ics', false), 'The calendar at cal.example.org could not be read whole just now, so it was not added. Try again in a while.');
  assert.match(cutFeedNote('not a link', true), /^The calendar at that link could not be read whole just now/);
});

// ---- the server ------------------------------------------------------------------------------------------------------
const noPhp = !hasPhp && 'no PHP';
// 3720 and 3721: not used by any other test.
const PORT = 3720;
const SITE = 3721;
const BASE = `http://127.0.0.1:${PORT}`;
const STAND_IN = `http://127.0.0.1:${SITE}`;
const data = mkdtempSync(join(tmpdir(), 'desktop-calendar-feed-'));
let php: ChildProcess;
let site: Server;
let cookie = '';

const FEEDS: Record<string, string> = {
  '/ok.ics': ics(...EVENT),
  '/empty.ics': ics(),
  '/trailing.ics': ics(...EVENT) + '\r\n\r\n  \r\n',
  '/cut.ics': CUT,
  '/cut-after-event.ics': ['BEGIN:VCALENDAR', 'VERSION:2.0', ...EVENT, ''].join('\r\n'),
  '/no-event-end.ics': ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:e1', 'DTSTART:20261201T090000Z', 'END:VCALENDAR', ''].join('\r\n'),
};

async function fetchCal(url: string): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/calendar.php?op=fetch`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ url }),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  await portFree(SITE);
  site = createServer((req, res) => {
    const body = FEEDS[req.url ?? ''];
    if (body === undefined) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'text/calendar' }).end(body);
  });
  await new Promise<void>(r => site.listen(SITE, '127.0.0.1', r));
  php = spawn(PHP, [...extFlags('openssl', 'curl', 'mbstring'), '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_TEST_CAPTCHA: '1', DESKTOP_ICAL_ALLOW_HOSTS: `127.0.0.1:${SITE}`, DESKTOP_ICAL_TIMEOUT: '3' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${BASE}/storage.json`);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  const res = await fetch(`${BASE}/api/auth.php?op=setup`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'robin', password: randomUUID() }) });
  assert.equal(res.status, 200);
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
});

after(() => {
  php?.kill();
  site?.close();
  rmSync(data, { recursive: true, force: true });
});

test('PIM4-P0-2: the server refuses a feed cut off part way, in words, and marks it cut', { skip: noPhp }, async () => {
  for (const path of ['/cut.ics', '/cut-after-event.ics', '/no-event-end.ics']) {
    const r = await fetchCal(STAND_IN + path);
    assert.equal(r.status, 422, `${path}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json?.text, undefined, path);
    assert.equal(r.json?.cut, true, path);
    assert.equal(r.json?.error, 'The calendar at 127.0.0.1 could not be read whole just now (it came cut off part way). Try again later.', path);
  }
});

test('the server still passes on a whole calendar, an empty one, and one with blank lines after its end', { skip: noPhp }, async () => {
  for (const path of ['/ok.ics', '/empty.ics', '/trailing.ics']) {
    const r = await fetchCal(STAND_IN + path);
    assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.text, FEEDS[path], path);
    assert.equal(r.json.cut, undefined, path);
  }
  // Other refusals carry no cut mark.
  const gone = await fetchCal(`${STAND_IN}/missing.ics`);
  assert.equal(gone.status, 422);
  assert.equal(gone.json.cut, undefined);
});
