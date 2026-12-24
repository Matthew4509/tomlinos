// The file store's journal and totals, damaged on disk (disk trouble, a sync client, a backup put back part-way):
// - a journal cut short, starting with a byte-order mark, a bare number, empty, or of the wrong shape never makes every
//   read and every save fail for good: it is set aside (kept), what the disk proves is finished, the totals are counted
//   again, and it is said in the server's log;
// - store-check reports it truthfully, and --repair mends it with no crash and exit 0;
// - a .usage or .count that is digits but far too big is counted again instead of blocking every save.
// Run by PHP directly on throw-away folders. Needs PHP (PHP_BIN, or php on the PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(code: string, env: Record<string, string> = {}): { out: string; err: string; status: number | null } {
  const r = spawnSync(PHP, ['-d', 'display_errors=1', '-d', 'log_errors=1', '-d', 'error_log=', '-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/store.php'; ${code}`],
    { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  return { out: (r.stdout ?? '').trim(), err: r.stderr ?? '', status: r.status };
}

const KEY = '0f1e2d3c-4b5a-4968-8776-655443322110';
const OTHER = '1a2b3c4d-5e6f-4a0b-9c1d-2e3f4a5b6c7d';

/** A store holding "/" = hello, made by the store's own commit. */
function freshStore(): string {
  const d = tempDir('tomlinos-journal-');
  const r = php(`store_commit(getenv('D'), [['op' => STORE_OP_PUT, 'key' => '/', 'expect' => '', 'data' => 'hello']]); echo 'ok';`, { D: d });
  assert.equal(r.out, 'ok', r.err);
  return d;
}

const asides = (d: string) => readdirSync(d).filter(n => n.startsWith('.journal.damaged-'));

const DAMAGE: [string, string | Buffer][] = [
  ['cut short (NOT4-P0-4)', '{"moves":[["a"'],
  ['cut short inside a pair (SHL4-P0-2)', '{"moves":[[null,"'],
  ['cut short after the key (CAD4-P0-3)', '{"moves":'],
  ['a bare number', '42'],
  ['empty', ''],
  ['an object with no moves', '{"usage":5}'],
  ['moves of the wrong shape', '{"moves":[1,2,"x"]}'],
  ['not text', Buffer.from([0xff, 0x00, 0xfe, 0x7b])],
];

for (const [what, damage] of DAMAGE) {
  test(`a journal that is ${what}: reads and saves work again at once, and the journal is kept aside`, { skip: noPhp }, () => {
    const d = freshStore();
    writeFileSync(join(d, '.journal'), damage);
    const read = php(`try { $r = store_reading(getenv('D'), static fn () => store_get(getenv('D'), '/')); echo 'READ:' . ($r[1] ?? 'null'); } catch (Throwable $e) { echo 'THROW:' . $e->getMessage(); }`, { D: d });
    assert.equal(read.out, 'READ:hello', read.out + read.err);
    assert.match(read.err, /store journal .* was damaged and was set aside as \.journal\.damaged-/, 'said in the server log');
    assert.ok(!existsSync(join(d, '.journal')));
    assert.equal(asides(d).length, 1, 'the damaged journal is kept');
    assert.deepEqual(readFileSync(join(d, asides(d)[0])), Buffer.from(damage), 'kept byte for byte');

    // A save after it, and the store's totals agree with the files.
    writeFileSync(join(d, '.journal'), damage);
    const save = php(`try { store_commit(getenv('D'), [['op' => STORE_OP_PUT, 'key' => '${KEY}', 'expect' => '', 'data' => 'two']], 1 << 30, 1000);
      $c = store_check(getenv('D')); echo json_encode(['two' => store_get(getenv('D'), '${KEY}')[1], 'usage' => $c['usage'], 'count' => $c['count']]); } catch (Throwable $e) { echo 'THROW:' . $e->getMessage(); }`, { D: d });
    const r = JSON.parse(save.out);
    assert.equal(r.two, 'two', save.out + save.err);
    assert.equal(r.usage[0], r.usage[1]);
    assert.deepEqual(r.count, [2, 2]);
    assert.equal(asides(d).length, 2, 'two set aside in the same second never overwrite each other');
  });
}

test('a journal with a byte-order mark is still read whole and finished, not set aside', { skip: noPhp }, () => {
  const d = freshStore();
  const path = join(d, 'objects', KEY.slice(0, 2), KEY).replace(/\\/g, '/');
  mkdirSync(join(d, 'objects', KEY.slice(0, 2)), { recursive: true });
  writeFileSync(path + '.0123abcd.tmp', 'f'.repeat(32) + 'bom');
  writeFileSync(join(d, '.journal'), '\ufeff' + JSON.stringify({ moves: [[path + '.0123abcd.tmp', path]], usage: 32768, count: 2 }));
  const r = php(`$r = store_reading(getenv('D'), static fn () => store_get(getenv('D'), '${KEY}')); echo $r[1] ?? 'null';`, { D: d });
  assert.equal(r.out, 'bom', r.err);
  assert.deepEqual(asides(d), []);
  assert.ok(!existsSync(join(d, '.journal')));
});

test('a cut-short journal: a move whose pair survives whole is finished; a delete is not made; other temporary files are left', { skip: noPhp }, () => {
  const d = freshStore();
  const dir = (k: string) => { mkdirSync(join(d, 'objects', k.slice(0, 2)), { recursive: true }); return join(d, 'objects', k.slice(0, 2), k).replace(/\\/g, '/'); };
  const moved = dir(KEY);
  const doomed = dir(OTHER);
  writeFileSync(doomed, 'e'.repeat(32) + 'keep me');
  writeFileSync(moved + '.aaaabbbb.tmp', 'a'.repeat(32) + 'new');
  const stranger = moved + '.ccccdddd.tmp'; // another save's temporary file, never named in this journal
  writeFileSync(stranger, 'c'.repeat(32) + 'other');
  const whole = JSON.stringify({ moves: [[moved + '.aaaabbbb.tmp', moved], [null, doomed], [moved + '.eeeeffff.tmp', moved]], usage: 1, count: 1 });
  writeFileSync(join(d, '.journal'), whole.slice(0, whole.indexOf('.eeeeffff')));
  const r = php(`$x = store_locked(getenv('D'), static fn () => 1, $rec); echo json_encode(['rec' => $rec, 'new' => store_get(getenv('D'), '${KEY}')[1], 'kept' => store_get(getenv('D'), '${OTHER}')[1], 'usage' => store_usage(getenv('D')), 'count' => store_count(getenv('D'))]);`, { D: d });
  const o = JSON.parse(r.out);
  assert.equal(o.new, 'new', 'the move it still names whole is finished');
  assert.equal(o.kept, 'keep me', 'a delete from a damaged journal is never made');
  assert.ok(existsSync(stranger), "another save's temporary file is left alone");
  assert.equal(o.rec.moved, 1);
  assert.equal(o.rec.kept, 1);
  assert.equal(o.rec.temps, 1);
  assert.equal(o.count, 3, 'the totals are counted again from the files');
  assert.equal(o.usage, 3 * 16384);
  assert.match(r.err, /1 move\(s\).*1 record\(s\) it was to delete were kept.*1 temporary file\(s\).*may be only partly in place/);
});

test('a journal that names a temporary file for another record, or outside the store, moves nothing', { skip: noPhp }, () => {
  const d = freshStore();
  mkdirSync(join(d, 'objects', KEY.slice(0, 2)), { recursive: true });
  const target = join(d, 'objects', KEY.slice(0, 2), KEY).replace(/\\/g, '/');
  const outside = join(d, 'elsewhere.0123abcd.tmp').replace(/\\/g, '/');
  writeFileSync(outside, 'x'.repeat(40));
  const wrong = join(d, 'objects', KEY.slice(0, 2), OTHER + '.0123abcd.tmp').replace(/\\/g, '/');
  writeFileSync(wrong, 'y'.repeat(40));
  writeFileSync(join(d, '.journal'), `{"moves":[[${JSON.stringify(outside)},${JSON.stringify(target)}],[${JSON.stringify(wrong)},${JSON.stringify(target)}],[`);
  const r = php(`store_locked(getenv('D'), static fn () => 1, $rec); echo json_encode($rec);`, { D: d });
  assert.equal(JSON.parse(r.out).moved, 0, r.err);
  assert.ok(!existsSync(target));
  assert.ok(existsSync(outside) && existsSync(wrong));
});

test('a .usage or .count that is digits but far too big is counted again, and never blocks every save (SHL4-P2-4)', { skip: noPhp }, () => {
  for (const junk of ['99999999999999999999999', '9999999999999999', '\ufeff123', '-5', '', '12abc']) {
    const d = freshStore();
    writeFileSync(join(d, '.usage'), junk);
    writeFileSync(join(d, '.count'), junk);
    const r = php(`try { store_commit(getenv('D'), [['op' => STORE_OP_PUT, 'key' => '${KEY}', 'expect' => '', 'data' => 'x']], 1 << 20, 10);
      echo json_encode([store_usage(getenv('D')), store_count(getenv('D'))]); } catch (Throwable $e) { echo 'THROW:' . get_class($e); }`, { D: d });
    assert.equal(r.out, JSON.stringify([2 * 16384, 2]), `junk ${JSON.stringify(junk)}: ${r.out}`);
  }
});

/** A data folder with one person whose store holds "/" (made by the server's own code), for store-check. */
function dataWithOne(): { data: string; store: string } {
  const data = tempDir('tomlinos-journal-check-');
  const r = php(`$id = auth_new_user_id();
    auth_save_users(getenv('D'), [$id => ['id' => $id, 'name' => 'probe', 'display' => 'Probe', 'hash' => 'x', 'admin' => true, 'created' => time(), 'totp' => null, 'recovery' => [], 'pin' => null]]);
    $s = auth_user_store(getenv('D'), $id); store_commit($s, [['op' => STORE_OP_PUT, 'key' => '/', 'expect' => '', 'data' => '{"v":1,"entries":[]}']]); echo $s;`, { D: data });
  assert.equal(r.status, 0, r.err);
  return { data, store: r.out };
}

function storeCheck(data: string, ...args: string[]) {
  const r = spawnSync(PHP, ['-d', 'display_errors=1', '-d', 'log_errors=1', '-d', 'error_log=', 'server/tools/store-check.php', ...args],
    { cwd: root, env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: data + '-models' }, encoding: 'utf8' });
  return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

for (const [what, damage] of DAMAGE.slice(0, 5)) {
  test(`store-check reports a journal that is ${what} truthfully, and --repair mends it (NOT4-P0-5)`, { skip: noPhp }, () => {
    const { data, store } = dataWithOne();
    writeFileSync(join(store, '.journal'), damage);
    const look = storeCheck(data);
    assert.equal(look.status, 1, look.out);
    assert.match(look.out, /record of a save cut off part-way is damaged, so that save may be only partly in place/);
    assert.doesNotMatch(look.out, /waiting to be finished/, 'never said to be a save the next read simply finishes');
    assert.ok(existsSync(join(store, '.journal')), 'report mode changes nothing');

    const fix = storeCheck(data, '--repair');
    assert.doesNotMatch(fix.out, /Fatal error|Uncaught|Stack trace/, fix.out);
    assert.equal(fix.status, 0, fix.out);
    assert.match(fix.out, /was set aside as \.journal\.damaged-.*0 move\(s\).*totals were counted again/);
    assert.ok(!existsSync(join(store, '.journal')));
    assert.equal(asides(store).length, 1);

    const after = storeCheck(data);
    assert.equal(after.status, 0, after.out);
    assert.match(after.out, /probe: all in order/);
  });
}

test('store-check names a total that is not a usable number, and --repair writes it again', { skip: noPhp }, () => {
  const { data, store } = dataWithOne();
  writeFileSync(join(store, '.usage'), '99999999999999999999999');
  const look = storeCheck(data);
  assert.equal(look.status, 1);
  assert.match(look.out, /space used on record is not a usable number/);
  const fix = storeCheck(data, '--repair');
  assert.equal(fix.status, 0, fix.out);
  assert.equal(readFileSync(join(store, '.usage'), 'utf8'), '16384');
});
