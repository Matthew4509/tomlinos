// Housekeeping (server/lib/housekeeping.php) when the server's clock jumps: the daily clearing must not take a clock
// that stays wrong as right on the next day's run, so a clock that stays two months fast does not delete this month's
// AI cost day logs (all that can rebuild a damaged book) on its second day (AI4-P2-5); and the error logs are judged
// by the clock that dated them, not by "now", so a jump neither clears last week's logs nor keeps logs dated ahead.
// Needs PHP (PHP_BIN, or php on the PATH); runs it on the command line, no server.
//   node --test test/server-l-housekeeping.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';
const DAY = 86400;
// Friday 18 December 2026, mid-afternoon (UTC): the right time. The fast clock is 62 days ahead (18 February 2027).
const NOW = Date.UTC(2026, 11, 18, 15, 30) / 1000;
const FAST = NOW + 62 * DAY;
const ymd = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const midnight = (t: number) => Math.floor(t / DAY) * DAY;

function php(code: string, env: Record<string, string> = {}): string {
  const r = spawnSync(PHP, ['-d', `error_log=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, '-r', `require 'server/lib/housekeeping.php'; ${code}`],
    { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout.trim();
}

/** A data folder whose clearing last ran on $lastRun (by the clock of then), with these AI cost files written at these times. */
function dataFolder(lastRun: number, files: Record<string, number>): { data: string; ai: string } {
  const data = tempDir('tomlinos-l-hk-');
  const ai = join(data, 'accounts', 'ai');
  mkdirSync(ai, { recursive: true });
  mkdirSync(join(data, 'logs'), { recursive: true });
  writeFileSync(join(data, 'logs', '.pruned'), ymd(lastRun) + '\n');
  for (const [name, at] of Object.entries(files)) book(ai, name, at);
  return { data, ai };
}

function book(ai: string, name: string, at: number): void {
  writeFileSync(join(ai, name), '{}');
  utimesSync(join(ai, name), at, at);
}

const begin = (data: string, now: number) => php(`housekeeping_begin(getenv('D'), null, ${now});`, { D: data });
const cost = (m: string, ext: string) => `a1b2c3d4e5f60718-cost-${m}.${ext}`;

test('AI4-P2-5: a clock that stays two months fast for a second daily run does not delete this month\'s or last month\'s day logs', { skip: noPhp }, () => {
  const real = [cost('2026-12', 'log'), cost('2026-12', 'json'), cost('2026-11', 'log'), cost('2026-11', 'json')];
  const { data, ai } = dataFolder(NOW - DAY, { ...Object.fromEntries(real.map(n => [n, NOW - 3600])), [cost('2026-10', 'log')]: NOW - 50 * DAY });
  // Day 1: the clock jumps two months ahead; the day's first request is a question, booked in that month's files.
  book(ai, cost('2027-02', 'log'), FAST);
  book(ai, cost('2027-02', 'json'), FAST);
  begin(data, FAST);
  // Day 2: still two months fast, another question first.
  book(ai, cost('2027-02', 'log'), FAST + DAY);
  begin(data, FAST + DAY);
  for (const n of [...real, cost('2027-02', 'log'), cost('2027-02', 'json')]) assert.ok(existsSync(join(ai, n)), `${n} was deleted`);
  // What was really past its time by the day held to still went: October's day log, two months before December.
  assert.ok(!existsSync(join(ai, cost('2026-10', 'log'))), "October's day log was kept");
  // The day held to is the day of the last right run, moved on by the clock's ordinary step since: one day.
  assert.equal(readFileSync(join(data, 'logs', '.pruned'), 'utf8'), `${ymd(FAST + DAY)}\nheld ${ymd(NOW - DAY)} ${ymd(NOW)}\n`);

  // The clock is set right again (20 December): the files the fast clock wrote now go by the day it had reached.
  begin(data, NOW + 2 * DAY);
  assert.equal(readFileSync(join(data, 'logs', '.pruned'), 'utf8'), `${ymd(NOW + 2 * DAY)}\nheld ${ymd(FAST + DAY)} ${ymd(FAST + DAY)}\n`);
  for (const n of [...real, cost('2027-02', 'log'), cost('2027-02', 'json')]) assert.ok(existsSync(join(ai, n)), `${n} was deleted when the clock came back`);
});

test('AI4-P2-5: the day held to, step by step', { skip: noPhp }, () => {
  const d = midnight(NOW);
  const run = (today: number, lastRun: number | null, held: [number, number] | null) =>
    JSON.parse(php(`echo json_encode(housekeeping_clock_day(${today}, ${lastRun ?? 'null'}, ${held ? `[${held[0]}, ${held[1]}]` : 'null'}));`));
  // No clearing before, or an ordinary step (up to a week, either way): the clock's own day.
  assert.deepEqual(run(d, null, null), [d, null]);
  assert.deepEqual(run(d, d - DAY, null), [d, null]);
  assert.deepEqual(run(d, d - 7 * DAY, null), [d, null]);
  assert.deepEqual(run(d, d + 3 * DAY, null), [d, null]);
  // A jump of more than a week, ahead or back: the day of the last run is held to.
  assert.deepEqual(run(d + 62 * DAY, d - DAY, null), [d - DAY, [d - DAY, d - DAY]]);
  assert.deepEqual(run(d - 62 * DAY, d, null), [d, [d, d]]);
  // While held, ordinary steps move the day on, and a second jump moves it nothing.
  assert.deepEqual(run(d + 63 * DAY, d + 62 * DAY, [d - DAY, d]), [d + DAY, [d - DAY, d + DAY]]);
  assert.deepEqual(run(d + 200 * DAY, d + 62 * DAY, [d - DAY, d]), [d, [d - DAY, d]]);
  // The clock comes back near the day held to: the day the other clock had reached is held to instead.
  assert.deepEqual(run(d + 2 * DAY, d + 63 * DAY, [d - DAY, d + DAY]), [d + 63 * DAY, [d + 63 * DAY, d + 63 * DAY]]);
  // After 13 months of ordinary steps (31 days a month) the clock is believed again.
  const from = d - 403 * DAY;
  assert.deepEqual(run(d + 62 * DAY, d + 61 * DAY, [from, d - DAY]), [d + 62 * DAY, null]);
  assert.deepEqual(run(d + 62 * DAY, d + 61 * DAY, [from, d - 2 * DAY]), [d - DAY, [from, d - DAY]]);
});

test('AI4-P2-5: a .pruned marker the clearing cannot read is a first run, and the same day runs once', { skip: noPhp }, () => {
  const { data, ai } = dataFolder(NOW, { [cost('2026-12', 'log')]: NOW - 3600, [cost('2026-09', 'log')]: NOW - 90 * DAY });
  writeFileSync(join(data, 'logs', '.pruned'), `${ymd(NOW - DAY)}\nheld nonsense\n`);
  begin(data, NOW);
  assert.ok(!existsSync(join(ai, cost('2026-09', 'log'))));
  assert.equal(readFileSync(join(data, 'logs', '.pruned'), 'utf8'), `${ymd(NOW)}\n`);
  // A held line for today: today's clearing has run, nothing is looked at.
  writeFileSync(join(data, 'logs', '.pruned'), `${ymd(NOW)}\nheld ${ymd(NOW - 70 * DAY)} ${ymd(NOW - 70 * DAY)}\n`);
  book(ai, cost('2026-08', 'log'), NOW - 120 * DAY);
  begin(data, NOW + 3600);
  assert.ok(existsSync(join(ai, cost('2026-08', 'log'))));
});

test('error logs: a clock that jumps two months ahead does not clear last week\'s logs, nor one set right again keep the logs it dated ahead', { skip: noPhp }, () => {
  const { data } = dataFolder(NOW - DAY, {});
  const logs = join(data, 'logs');
  const log = (t: number) => `php-errors-${ymd(t)}.log`;
  const write = (t: number) => writeFileSync(join(logs, log(t)), 'x');
  for (let t = NOW - 17 * DAY; t < NOW; t += DAY) write(t); // 1 to 17 December, the clock right
  const has = (t: number) => existsSync(join(logs, log(t)));
  // Day 1 with the clock two months fast, an error logged on that day.
  write(FAST);
  begin(data, FAST);
  for (let t = NOW - 7 * DAY; t < NOW; t += DAY) assert.ok(has(t), `${log(t)} (last week's) was cleared on the fast clock's day`);
  assert.ok(has(FAST) && !has(NOW - 17 * DAY));
  // Twenty more fast days, to 10 March 2027, an error on each: those logs are cleared by the fast clock's own days.
  for (let i = 1; i <= 20; i++) {
    write(FAST + i * DAY);
    begin(data, FAST + i * DAY);
  }
  assert.ok(!has(FAST + DAY), 'a log of the fast days was kept past its time by that clock');
  // December's logs age meanwhile by the day held to (6 January by now): 17 December's, the newest of its week, stays.
  assert.ok(has(NOW - DAY) && !has(NOW - 3 * DAY));
  // The clock is set right on 7 January (twenty days after the jump) and runs a week on: the logs dated ahead age with
  // the day the fast clock had reached, so 4 March's goes and 10 March's, the newest of its week, stays.
  for (let i = 20; i <= 27; i++) {
    write(NOW + i * DAY);
    begin(data, NOW + i * DAY);
  }
  assert.ok(!has(FAST + 14 * DAY), `${log(FAST + 14 * DAY)}, dated ahead, was kept as if it were new`);
  assert.ok(has(FAST + 20 * DAY));
  for (let i = 21; i <= 27; i++) assert.ok(has(NOW + i * DAY), `${log(NOW + i * DAY)} was cleared`);
});
