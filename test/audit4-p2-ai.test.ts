// Audit round 4, the AI unit, the lesser (P2) faults, on the server's own functions (no AI service is asked):
// AI4-P2-3 a request that ran over midnight on the month's last day had its set-aside taken out of last month's book
//   but no line in last month's day log, so a rebuild of that month counted it as one that died.
// AI4-P2-4 a model file newer than the save plan was taken as finished without its hash being checked, so a file
//   copied into the models folder during a save was used unchecked.
// AI4-P2-5 housekeeping judged the cost day logs by "now": one day with the clock two months fast deleted this month's
//   day logs, and a damaged book could then not be rebuilt.
// Needs PHP (PHP_BIN, or php on the PATH). Any model fetch is pointed at 127.0.0.1 (nothing listens there).
//   node --test test/audit4-p2-ai.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
const root = join(import.meta.dirname, '..');
const FLAGS = [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0', '-d', 'log_errors=0'];
// 3979: nothing listens there; a model fetch, if one were made, is refused on this computer.
const ENV = { ...process.env, DESKTOP_MODELS_TEST_URL: 'http://127.0.0.1:3979', DESKTOP_AI_TEST_URL: 'http://127.0.0.1:3979', DESKTOP_OR_TEST_URL: 'http://127.0.0.1:3979' };

/** Runs PHP code with the given server libraries loaded, $d a fresh data folder; returns what it printed, as JSON. */
function phpRun(libs: string[], code: string, env: Record<string, string> = {}): any {
  const d = tempDir('desktop-p2-ai-');
  const r = spawnSync(PHP, [...FLAGS, '-r', `${libs.map(l => `require 'server/lib/${l}.php';`).join(' ')} $d = $argv[1]; ${code}`, d],
    { cwd: root, env: { ...ENV, DESKTOP_DATA_DIR: d, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
}

// ---- AI4-P2-3 -------------------------------------------------------------------------------------------------------

test('AI4-P2-3: a set-aside booked in the next month is taken out of last month\'s day log too', { skip: noPhp }, () => {
  const r = phpRun(['http', 'auth', 'claude'], `
    $uid = 'a1b2c3d4e5f60718';
    $set = gmmktime(23, 59, 0, 11, 30, 2026);
    $end = gmmktime(0, 1, 0, 12, 1, 2026);
    $id = ai_reserve($d, $uid, 500, 40000, $set);
    $cost = ai_book($d, $uid, $id, ['model' => 'claude-haiku-4-5', 'in' => 10, 'out' => 10, 'cost' => 1200], $end);
    // Both books rebuilt from their day logs alone, a week later.
    $nov = ai_ledger_rebuild(ai_user_file($d, $uid, 'cost-2026-11'), $end + 7 * 86400);
    $dec = ai_ledger_rebuild(ai_user_file($d, $uid, 'cost-2026-12'), $end + 7 * 86400);
    echo json_encode(['id' => $id, 'cost' => $cost, 'nov' => $nov, 'dec' => $dec]);`);
  assert.ok(r.id, 'set aside');
  assert.equal(r.cost, 1200);
  assert.equal(Object.keys(r.nov.reserved).length, 0, `last month's rebuild still holds the set-aside: ${JSON.stringify(r.nov)}`);
  assert.equal(r.nov.spent, 0);
  assert.equal(r.dec.spent, 1200, 'booked in the month the request ended in');
  assert.equal(Object.keys(r.dec.reserved).length, 0);
});

// ---- AI4-P2-4 -------------------------------------------------------------------------------------------------------

test('AI4-P2-4: a model file newer than the plan is not taken as finished until it is checked against its pin', { skip: noPhp }, () => {
  const good = randomBytes(4096);
  const other = randomBytes(4096);
  const sha = createHash('sha256').update(good).digest('hex');
  const models = tempDir('desktop-p2-ai-models-');
  const id = 'Qwen3.5-0.8B-q4f32_1-MLC';
  const target = join(models, id, 'resolve', 'main', 'params_shard_0.bin');
  mkdirSync(join(target, '..'), { recursive: true });
  const plan = { id, rev: 'x', made: Math.floor(Date.now() / 1000) - 600, files: [{ kind: 'model', path: 'params_shard_0.bin', size: good.length, sha256: sha }] };
  const step = (p: unknown) => phpRun(['http', 'models'], `
    $plan = json_decode(getenv('PLAN'), true);
    $before = models_finished(getenv('M'), $plan['id'], $plan['files'][0], $plan);
    $step = getenv('STEP') === '1' ? models_save_step(getenv('M'), $plan['id'], $plan) : null;
    echo json_encode(['finished' => $before, 'step' => $step, 'plan' => $plan, 'after' => models_finished(getenv('M'), $plan['id'], $plan['files'][0], $plan)]);`,
  { PLAN: JSON.stringify(p), M: models, STEP: '0' });
  // Other bytes copied in during the save (written after the plan was made): never finished unchecked.
  writeFileSync(target, other);
  assert.equal(step(plan).finished, false, 'a file copied in during the save was taken as finished without a check');
  // The pinned bytes: checked once by the save, then passed by.
  writeFileSync(target, good);
  const r = phpRun(['http', 'models'], `
    $plan = json_decode(getenv('PLAN'), true);
    $step = models_save_step(getenv('M'), $plan['id'], $plan);
    echo json_encode(['step' => $step, 'plan' => $plan, 'after' => models_finished(getenv('M'), $plan['id'], $plan['files'][0], $plan)]);`,
  { PLAN: JSON.stringify(plan), M: models });
  assert.deepEqual(r.step, { done: true, changed: true }, 'the check is noted in the plan, so the plan is kept');
  assert.equal(r.after, true, 'checked: finished');
  // Swapped afterwards for other bytes of the same size (a newer time): not finished any more.
  writeFileSync(target, other);
  const later = new Date(Date.now() + 5000);
  utimesSync(target, later, later);
  assert.equal(step(r.plan).finished, false, 'a file changed after its check is still taken as finished');
});

// ---- AI4-P2-5 -------------------------------------------------------------------------------------------------------

test('AI4-P2-5: a day with the clock two months fast does not delete this month\'s cost day logs or books', { skip: noPhp }, () => {
  const dir = tempDir('desktop-p2-ai-costs-');
  const now = new Date();
  const month = (back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
  const names: string[] = [];
  for (const m of [month(0), month(1)]) for (const ext of ['json', 'log']) names.push(`a1b2c3d4e5f60718-cost-${m}.${ext}`);
  for (const n of names) writeFileSync(join(dir, n), '{}');
  const run = (ahead: number) => phpRun(['housekeeping'], `echo json_encode(housekeeping_prune_costs(getenv('C'), time() + ${ahead}));`, { C: dir });
  assert.equal(run(62 * 86400), 0, 'files deleted on a day the clock ran two months fast');
  assert.equal(run(400 * 86400), 0, 'files deleted on a day the clock ran thirteen months fast');
  for (const n of names) assert.ok(existsSync(join(dir, n)), `${n} was deleted`);
  // Files really that old (written long ago) still go, as before.
  const old = `a1b2c3d4e5f60718-cost-${month(3)}.log`;
  writeFileSync(join(dir, old), '{}');
  const then = new Date(Date.now() - 95 * 86400 * 1000);
  utimesSync(join(dir, old), then, then);
  assert.equal(run(0), 1);
  assert.deepEqual(readdirSync(dir).sort(), [...names].sort());
});

test('AI4-P2-5: an AI question asked on the fast-clock day before that day\'s housekeeping does not delete this month\'s or last month\'s day logs', { skip: noPhp }, () => {
  const data = tempDir('desktop-p2-ai-fastday-');
  const dir = join(data, 'accounts', 'ai');
  mkdirSync(join(data, 'logs'), { recursive: true });
  mkdirSync(dir, { recursive: true });
  const now = new Date();
  const month = (shift: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + shift, 1)).toISOString().slice(0, 7);
  const DAY = 86400;
  const fast = Math.floor(Date.now() / 1000) + 62 * DAY;
  const at = (n: string, t: number) => utimesSync(join(dir, n), t, t);
  // This month's and last month's books and day logs, written with the clock right.
  const real: string[] = [];
  for (const m of [month(0), month(-1)]) for (const ext of ['json', 'log']) real.push(`a1b2c3d4e5f60718-cost-${m}.${ext}`);
  for (const n of real) writeFileSync(join(dir, n), '{}');
  // Housekeeping last ran yesterday, with the clock right.
  writeFileSync(join(data, 'logs', '.pruned'), new Date(Date.now() - DAY * 1000).toISOString().slice(0, 10) + '\n');
  // The clock jumps two months ahead; the day's first request is a question, booked in that month's files, and the
  // day's housekeeping runs at the end of it.
  const ahead = [`a1b2c3d4e5f60718-cost-${month(2)}.json`, `a1b2c3d4e5f60718-cost-${month(2)}.log`];
  for (const n of ahead) {
    writeFileSync(join(dir, n), '{}');
    at(n, fast);
  }
  phpRun(['housekeeping'], `housekeeping_begin(getenv('D'), null, ${fast}); echo '1';`, { D: data });
  for (const n of [...real, ...ahead]) assert.ok(existsSync(join(dir, n)), `${n} was deleted by the fast-clock day's housekeeping`);
  // The same, asked of the cost clearing alone with the day of the last run.
  const last = fast - 63 * DAY;
  assert.equal(phpRun(['housekeeping'], `echo json_encode(housekeeping_prune_costs(getenv('C'), ${fast}, ${last}));`, { C: dir }), 0);
  // Had two months really passed with no request at all, the clearing only waits for the next day's run: then the
  // day logs of two months back and more go, and the books stay.
  const next = fast + DAY;
  assert.equal(phpRun(['housekeeping'], `echo json_encode(housekeeping_prune_costs(getenv('C'), ${next}, ${fast}));`, { C: dir }), 2);
  assert.deepEqual(readdirSync(dir).sort(), [...real.filter(n => n.endsWith('.json')), ...ahead].sort());
});
