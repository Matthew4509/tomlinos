// Calendar subscriptions refresh together: every one due is fetched at once, and the results go into the settings in
// one write, so one calendar server that does not answer no longer holds up every calendar after it, and six calendars
// are no longer six settings writes and six redraws.
// Run: node --test test/review-calendar-refresh.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyRefreshes, defaultSettings, type Subscription } from '../src/apps/calendar-sources.ts';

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
