// Calendar subscriptions refresh together: every one due is fetched at once, and the results go into the settings in
// one write, so one calendar server that does not answer no longer holds up every calendar after it, and six calendars
// are no longer six settings writes and six redraws.
// Run: node --test test/review-calendar-refresh.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyRefreshes, cutFeedNote, defaultSettings, fetchLink, keepFetched, type Subscription } from '../src/apps/calendar-sources.ts';
import { AuthFailure } from '../src/net/fetchjson.ts';

const sub = (id: string, extra: Partial<Subscription> = {}): Subscription => ({ id, name: id, url: `https://example.com/${id}.ics`, colour: 'blue', shown: true, every: 24, fetched: 5, problem: 'old', ...extra });

test('the results of a refresh go into the settings together: fetched ones dated and cleared, failed ones keep their last date', () => {
  const s = defaultSettings();
  s.subscriptions = [sub('a'), sub('b'), sub('c')];
  applyRefreshes(s, [{ id: 'a', ok: true }, { id: 'b', ok: false, problem: 'No answer from example.com.' }, { id: 'gone', ok: true }], 1000);
  assert.deepEqual(s.subscriptions.map(x => [x.id, x.fetched, x.problem]), [['a', 1000, ''], ['b', 5, 'No answer from example.com.'], ['c', 5, 'old']]);
  // A failure with no words of its own gets the usual ones.
  applyRefreshes(s, [{ id: 'c', ok: false }], 2000);
  assert.equal(s.subscriptions[2].problem, 'It could not be fetched.');
});

test('the Calendar fetches every subscription due at once and writes the settings once', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'apps', 'calendar.ts'), 'utf8');
  const all = src.slice(src.indexOf('async function refreshAll'), src.indexOf('function colourSelect'));
  assert.match(all, /Promise\.all\(due\.map\(/, 'all due fetched at once');
  assert.doesNotMatch(all, /for \(const s of due\) await/, 'not one after another');
  assert.equal(all.match(/changeSettings\(/g)?.length ?? 0, 1, 'one settings write for all of them');
});

// The refresh rules, out of the window (calendar-sources.ts): a cut calendar never becomes text, and only a whole one
// that reads is written over the last copy.
const WHOLE = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a@x\r\nDTSTART;VALUE=DATE:20260101\r\nSUMMARY:New year\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
const URL = 'https://calendar.example.com/feed.ics';

test('a calendar fetched by its link is its text only when it came whole; otherwise the reason, and the last copy is said to stay', async () => {
  assert.deepEqual(await fetchLink(async () => ({ text: WHOLE }), URL, true), { text: WHOLE });
  const cut = await fetchLink(async () => ({ text: WHOLE.slice(0, 80) }), URL, true);
  assert.deepEqual(cut, { problem: cutFeedNote(URL, true) });
  assert.match(cutFeedNote(URL, true), /last copy is kept/);
  assert.deepEqual(await fetchLink(async () => { throw new AuthFailure(502, 'Cut off', { cut: true }); }, URL, false), { problem: cutFeedNote(URL, false) });
  assert.deepEqual(await fetchLink(async () => { throw new Error('No answer from calendar.example.com.'); }, URL, true), { problem: 'No answer from calendar.example.com.' });
  assert.deepEqual(await fetchLink(async () => ({ text: 42 }), URL, true), { problem: 'The server’s answer could not be read.' });
});

test('a refresh writes over the last copy only with a whole calendar that reads, and says why not otherwise', async () => {
  const written: string[] = [];
  const keep = async (text: string) => { written.push(text); };
  const ok = await keepFetched('a', { text: WHOLE }, keep);
  assert.deepEqual(ok.outcome, { id: 'a', ok: true });
  assert.equal(ok.events?.length, 1);
  assert.deepEqual(written, [WHOLE]);
  const failed = await keepFetched('a', { problem: 'No answer.' }, keep);
  assert.deepEqual(failed, { outcome: { id: 'a', ok: false, problem: 'No answer.' } });
  assert.equal(written.length, 1, 'nothing written over the last copy');
  const full = await keepFetched('a', { text: WHOLE }, async () => { throw new Error('The disk is full.'); });
  assert.deepEqual(full, { outcome: { id: 'a', ok: false, problem: 'The disk is full.' } });
});
