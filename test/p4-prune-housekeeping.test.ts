// What the server writes for itself must not pile up for ever (server/lib/housekeeping.php): its dated error logs keep
// the last 7 days and one a week for 4 weeks before; AI cost day logs keep this month and last; cost books keep 13
// months; damaged-file copies keep the newest 3 of each name. Pruning runs once a day, and never touches anything else.
// Needs PHP (PHP_BIN, or php on the PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';
// Friday 18 December 2026, mid-afternoon (UTC).
const NOW = Date.UTC(2026, 11, 18, 15, 30) / 1000;

function php(code: string, env: Record<string, string>): string {
  const r = spawnSync(PHP, ['-d', `error_log=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, '-r', `require 'server/lib/housekeeping.php'; $now = (int) getenv('NOW'); ${code}`],
    { cwd: root, env: { ...process.env, NOW: String(NOW), ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout.trim();
}

const day = (offset: number) => new Date((NOW + offset * 86400) * 1000).toISOString().slice(0, 10);

test('error logs: the newest 7 days, plus the newest file of each of the 4 weeks before them', { skip: noPhp }, () => {
  const dir = tempDir('tomlinos-p4-logs-');
  for (let i = 0; i < 60; i++) writeFileSync(join(dir, `php-errors-${day(-i)}.log`), 'x');
  const others = ['php-errors-2026-12-18.log.bak', 'error_log', 'notes.txt', 'php-errors-2020-13-40.log', 'php-errors-2026-1-1.log', '.pruned'];
  for (const n of others) writeFileSync(join(dir, n), 'keep');
  php(`housekeeping_prune_logs(getenv('D'), $now);`, { D: dir });
  const left = readdirSync(dir).filter(n => !others.includes(n)).sort();
  assert.deepEqual(left, [
    // ISO weeks 47, 48, 49 and 50 of 2026: the newest file in each that is older than the 7 days.
    'php-errors-2026-11-22.log', 'php-errors-2026-11-29.log', 'php-errors-2026-12-06.log', 'php-errors-2026-12-11.log',
    'php-errors-2026-12-12.log', 'php-errors-2026-12-13.log', 'php-errors-2026-12-14.log', 'php-errors-2026-12-15.log',
    'php-errors-2026-12-16.log', 'php-errors-2026-12-17.log', 'php-errors-2026-12-18.log',
  ]);
  for (const n of others) assert.ok(existsSync(join(dir, n)), `${n} was touched`);
});

test('error logs: a quiet spell keeps what is in range and nothing older', { skip: noPhp }, () => {
  const dir = tempDir('tomlinos-p4-logs-');
  for (const d of ['2026-12-01', '2026-12-02', '2026-11-03', '2026-10-01', '2026-12-18']) writeFileSync(join(dir, `php-errors-${d}.log`), 'x');
  php(`housekeeping_prune_logs(getenv('D'), $now);`, { D: dir });
  assert.deepEqual(readdirSync(dir).sort(), ['php-errors-2026-12-02.log', 'php-errors-2026-12-18.log']);
});

test('the error log goes to a dated file in data/logs, made private; no folder leaves PHP as it was', { skip: noPhp }, () => {
  const data = tempDir('tomlinos-p4-data-');
  const out = php(`echo housekeeping_error_log(getenv('D'), $now), "\\n", ini_get('error_log');`, { D: data }).split('\n');
  const want = join(data, 'logs', 'php-errors-2026-12-18.log').replace(/\\/g, '/');
  assert.equal(out[0].replace(/\\/g, '/'), want);
  assert.equal(out[1].replace(/\\/g, '/'), want);
  assert.ok(existsSync(join(data, 'logs')));
  // A data folder that is a file: no logs folder can be made; nothing throws and PHP's setting is kept.
  const file = join(tempDir('tomlinos-p4-data-'), 'not-a-folder');
  writeFileSync(file, 'x');
  assert.equal(php(`var_export(housekeeping_error_log(getenv('D'), $now)); echo ' ', ini_get('error_log');`, { D: file }), `NULL ${process.platform === 'win32' ? 'NUL' : '/dev/null'}`);
});

test('cost files: day logs keep this month and last, books keep 13 months, by the month in the name', { skip: noPhp }, () => {
  const dir = tempDir('tomlinos-p4-ai-');
  const months = ['2027-01', '2026-12', '2026-11', '2026-10', '2025-12', '2025-11', '2024-06'];
  for (const m of months) {
    for (const who of ['a1b2c3d4e5f60718', 'a1b2c3d4e5f60718-or']) {
      writeFileSync(join(dir, `${who}-cost-${m}.json`), '{}');
      writeFileSync(join(dir, `${who}-cost-${m}.log`), '');
    }
  }
  const others = ['a1b2c3d4e5f60718-settings.json', 'a1b2c3d4e5f60718-key.json', 'a1b2c3d4e5f60718-cost-2020-01.json.tmp',
    'a1b2c3d4e5f60718-cost-2020-13.json', 'cost-2020-01.log', 'a1b2c3d4e5f60718-cost-2020-01.damaged-5.json'];
  for (const n of others) writeFileSync(join(dir, n), 'keep');
  php(`housekeeping_prune_costs(getenv('D'), $now);`, { D: dir });
  const left = new Set(readdirSync(dir));
  for (const who of ['a1b2c3d4e5f60718', 'a1b2c3d4e5f60718-or']) {
    for (const m of ['2027-01', '2026-12', '2026-11']) assert.ok(left.has(`${who}-cost-${m}.log`), `${who} ${m} log`);
    for (const m of ['2026-10', '2025-12', '2025-11', '2024-06']) assert.ok(!left.has(`${who}-cost-${m}.log`), `${who} ${m} log stayed`);
    for (const m of ['2027-01', '2026-12', '2026-11', '2026-10', '2025-12']) assert.ok(left.has(`${who}-cost-${m}.json`), `${who} ${m} book`);
    for (const m of ['2025-11', '2024-06']) assert.ok(!left.has(`${who}-cost-${m}.json`), `${who} ${m} book stayed`);
  }
  for (const n of others) assert.ok(left.has(n), `${n} was touched`);
});

test('damaged copies: the newest 3 of each name are kept, by the time in the name', { skip: noPhp }, () => {
  const dir = tempDir('tomlinos-p4-damaged-');
  for (const t of [5, 40, 300, 1000, 20]) writeFileSync(join(dir, `rates.damaged-${t}.json`), 'x');
  for (const t of [7, 8]) writeFileSync(join(dir, `captcha.damaged-${t}.json`), 'x');
  const others = ['rates.json', 'rates.damaged-.json', 'rates.damaged-9.json.tmp', 'rates.damaged-x1.json', 'notes.txt'];
  for (const n of others) writeFileSync(join(dir, n), 'keep');
  php(`housekeeping_prune_damaged(getenv('D'));`, { D: dir });
  assert.deepEqual(readdirSync(dir).filter(n => !others.includes(n)).sort(),
    ['captcha.damaged-7.json', 'captcha.damaged-8.json', 'rates.damaged-1000.json', 'rates.damaged-300.json', 'rates.damaged-40.json']);
  for (const n of others) assert.ok(existsSync(join(dir, n)), `${n} was touched`);
});

test("a whole run: once a day, the server's own folders only, never a person's files; old cPanel error_log files go", { skip: noPhp }, () => {
  const data = tempDir('tomlinos-p4-run-');
  const web = tempDir('tomlinos-p4-web-');
  const make = (path: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, 'x'); };
  const old = day(-60);
  const user = join(data, 'users', 'a1b2c3d4e5f60718');
  for (const t of [1, 2, 3, 4]) {
    make(join(data, 'accounts', `rates.damaged-${t}.json`));
    make(join(data, 'accounts', 'history', `unknown-names.damaged-${t}.json`));
    make(join(data, 'accounts', 'mail', `a-sent-ids.damaged-${t}.json`));
    make(join(data, 'tomlin', `pairings.damaged-${t}.json`));
    make(join(data, 'models', `removed.damaged-${t}.json`));
    make(join(data, `appstore.damaged-${t}.json`));
    make(join(user, `files.damaged-${t}.json`)); // a person's own: never touched
  }
  make(join(data, 'accounts', 'ai', 'a1b2c3d4e5f60718-cost-2020-01.log'));
  make(join(data, 'logs', `php-errors-${old}.log`));
  make(join(user, `php-errors-${old}.log`));
  make(join(user, 'x-cost-2020-01.log'));
  make(join(web, 'api', 'error_log'));
  make(join(web, 'error_log'));
  make(join(web, 'api', 'error_log.keep'));

  const run = () => php(`housekeeping_begin(getenv('D'), getenv('W'), $now); echo ini_get('error_log');`, { D: data, W: web });
  assert.equal(run().replace(/\\/g, '/'), join(data, 'logs', 'php-errors-2026-12-18.log').replace(/\\/g, '/'));
  assert.equal(readFileSync(join(data, 'logs', '.pruned'), 'utf8').trim(), '2026-12-18');
  const count = (dir: string) => readdirSync(dir).filter(n => /\.damaged-\d+\.json$/.test(n)).length;
  for (const dir of ['accounts', 'accounts/history', 'accounts/mail', 'tomlin', 'models', '.']) assert.equal(count(join(data, dir)), 3, dir);
  assert.equal(count(user), 4, "a person's own folder was touched");
  assert.ok(existsSync(join(user, `php-errors-${old}.log`)) && existsSync(join(user, 'x-cost-2020-01.log')));
  assert.ok(!existsSync(join(data, 'accounts', 'ai', 'a1b2c3d4e5f60718-cost-2020-01.log')));
  assert.ok(!existsSync(join(data, 'logs', `php-errors-${old}.log`)));
  assert.ok(!existsSync(join(web, 'api', 'error_log')) && !existsSync(join(web, 'error_log')));
  assert.ok(existsSync(join(web, 'api', 'error_log.keep')));

  // The same day again: nothing is looked at (a new old file stays until tomorrow).
  make(join(data, 'accounts', 'rates.damaged-9.json'));
  run();
  assert.equal(count(join(data, 'accounts')), 4);
  // Tomorrow it goes.
  const r = spawnSync(PHP, ['-d', 'error_log=NUL', '-r', `require 'server/lib/housekeeping.php'; housekeeping_begin(getenv('D'), null, ${NOW + 86400});`], { cwd: root, env: { ...process.env, D: data }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(count(join(data, 'accounts')), 3);
  assert.equal(readFileSync(join(data, 'logs', '.pruned'), 'utf8').trim(), '2026-12-19');
});

test('the web root is known only from a door in an api/ folder outside the server code', { skip: noPhp }, () => {
  const out = php(`
    $api = 'C:/srv/tomlinos/api';
    echo json_encode([
      housekeeping_web_root('C:/srv/public_html/api/auth.php', $api),
      housekeeping_web_root('C:/srv/tomlinos/api/auth.php', $api),
      housekeeping_web_root('C:/srv/public_html/other/auth.php', $api),
      housekeeping_web_root('', $api),
    ], JSON_UNESCAPED_SLASHES);`, {});
  assert.deepEqual(JSON.parse(out), ['C:/srv/public_html', null, null, null]);
});

test('every API door starts it (api_headers), and PHP\'s own development server and the command line are left alone', { skip: noPhp }, () => {
  const http = readFileSync(join(root, 'server', 'lib', 'http.php'), 'utf8');
  assert.match(http, /require_once __DIR__ \. '\/housekeeping\.php';/);
  assert.match(http, /function api_headers\(\): void\s*\{[^}]*housekeeping_request\(api_config\(\)\);/);
  for (const name of readdirSync(join(root, 'server', 'api')).filter(n => n.endsWith('.php'))) {
    assert.match(readFileSync(join(root, 'server', 'api', name), 'utf8'), /^api_headers\(\);$/m, name);
  }
  const data = tempDir('tomlinos-p4-cli-');
  php(`housekeeping_request(['data_dir' => getenv('D')]);`, { D: data });
  assert.deepEqual(readdirSync(data), []);
});
