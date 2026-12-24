// The server's one way to read and write its small JSON files (server/lib/jsonfile.php), and the files moved onto it:
// a missing file is "nothing yet", one that cannot be read just now is never read as empty, a damaged one is set aside
// or refused (never written over), and every write is whole or not at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PHP, hasPhp } from './php-bin.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

/** Runs $code with jsonfile.php (and $libs) loaded and $dir set; a thrown exception prints "<class>: <message>". */
function php(dir: string, code: string, libs: string[] = []): string {
  const req = ['jsonfile', ...libs].map(l => `require_once 'server/lib/${l}.php';`).join(' ');
  const r = spawnSync(PHP, ['-d', `error_log=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, '-r', `${req} $dir = getenv('DIR'); try { ${code} } catch (Throwable $e) { echo get_class($e), ': ', $e->getMessage(); }`],
    { cwd: root, env: { ...process.env, DIR: dir }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function folder(): string {
  return mkdtempSync(join(tmpdir(), 'tomlinos-jsonfile-'));
}

test('strict read: missing gives the default, damaged and unreadable throw their own kinds', { skip: noPhp }, () => {
  const d = folder();
  try {
    assert.equal(php(d, `var_export(json_read_strict("$dir/none.json", ['x' => 1]));`), "array (\n  'x' => 1,\n)");
    writeFileSync(join(d, 'cut.json'), '{"a": [1, 2');
    assert.equal(php(d, `json_read_strict("$dir/cut.json", []);`), 'JsonFileDamaged: a data file is damaged (cut.json)');
    writeFileSync(join(d, 'text.json'), '"just a string"');
    assert.match(php(d, `json_read_strict("$dir/text.json", []);`), /^JsonFileDamaged/);
    mkdirSync(join(d, 'held.json')); // there, but not readable as a file
    assert.equal(php(d, `json_read_strict("$dir/held.json", []);`), 'JsonFileUnreadable: a data file cannot be read just now (held.json)');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('mendable read sets a damaged file aside and keeps it; loose read only shows, changing nothing', { skip: noPhp }, () => {
  const d = folder();
  try {
    writeFileSync(join(d, 'list.json'), '{"a": [1, 2');
    assert.equal(php(d, `echo json_encode(json_read_loose("$dir/list.json", []));`), '[]');
    assert.deepEqual(readdirSync(d), ['list.json'], 'a loose read moved the file');
    assert.equal(php(d, `echo json_encode(json_read_mendable("$dir/list.json", []));`), '[]');
    const names = readdirSync(d);
    assert.equal(names.length, 1);
    assert.match(names[0], /^list\.damaged-\d+\.json$/);
    assert.equal(readFileSync(join(d, names[0]), 'utf8'), '{"a": [1, 2');
    // A further shape check: a list where an object was wanted is damaged too.
    writeFileSync(join(d, 'shape.json'), '[1, 2]');
    assert.equal(php(d, `echo json_encode(json_read_mendable("$dir/shape.json", ['models' => []], fn ($v) => isset($v['models'])));`), '{"models":[]}');
    assert.ok(readdirSync(d).some(n => /^shape\.damaged-\d+\.json$/.test(n)));
    mkdirSync(join(d, 'held.json'));
    assert.match(php(d, `json_read_mendable("$dir/held.json", []);`), /^JsonFileUnreadable/);
    assert.ok(readdirSync(d).includes('held.json'), 'an unreadable file was set aside');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('atomic write: the whole file or the old one, and no temporary copy left behind either way', { skip: noPhp }, () => {
  const d = folder();
  try {
    assert.equal(php(d, `json_write_atomic("$dir/a.json", ['name' => "caf\\xE9 \\xFF", 'path' => 'a/b']); echo 'ok';`), 'ok');
    assert.deepEqual(JSON.parse(readFileSync(join(d, 'a.json'), 'utf8')), { name: 'caf� �', path: 'a/b' });
    assert.equal(php(d, `file_write_atomic("$dir/a.json", 'second'); echo 'ok';`), 'ok');
    assert.equal(readFileSync(join(d, 'a.json'), 'utf8'), 'second');
    mkdirSync(join(d, 'dir.json')); // cannot be replaced by a file
    assert.match(php(d, `file_write_atomic("$dir/dir.json", 'x');`), /^RuntimeException: a data file could not be replaced \(dir\.json\)/);
    assert.deepEqual(readdirSync(d).filter(n => n.endsWith('.tmp')), [], 'a temporary copy was left');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('accounts files keep their own words and kinds on top of the shared reader', { skip: noPhp }, () => {
  const d = folder();
  try {
    writeFileSync(join(d, 'users.json'), '{"cut');
    assert.equal(php(d, `auth_read_json("$dir/users.json", []);`, ['auth']), 'RuntimeException: an accounts file is damaged (users.json)');
    mkdirSync(join(d, 'sessions.json'));
    assert.equal(php(d, `auth_read_json("$dir/sessions.json", []);`, ['auth']), 'AuthFileUnreadable: an accounts file cannot be read just now (sessions.json)');
    assert.equal(php(d, `auth_read_mendable("$dir/sessions.json", []);`, ['auth']), 'AuthFileUnreadable: an accounts file cannot be read just now (sessions.json)');
    assert.equal(php(d, `try { auth_read_json("$dir/sessions.json", []); } catch (JsonFileUnreadable $e) { echo 'caught as JsonFileUnreadable'; }`, ['auth']), 'caught as JsonFileUnreadable');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('models: a damaged list of saved models is refused before a change; a damaged "removed" list is set aside', { skip: noPhp }, () => {
  const d = folder();
  try {
    mkdirSync(join(d, 'models'));
    writeFileSync(join(d, 'models', 'models.json'), '{"models": [');
    assert.match(php(d, `models_index_change("$dir/models", fn ($i) => $i);`, ['models']), /^RuntimeException: The list of saved models \(models\.json\) is damaged, so it was not written over/);
    assert.equal(readFileSync(join(d, 'models', 'models.json'), 'utf8'), '{"models": [');
    assert.equal(php(d, `echo json_encode(models_index_read("$dir/models"));`, ['models']), '{"models":[]}', 'showing it gives an empty list');
    writeFileSync(join(d, 'models', 'removed.json'), '{"x":');
    assert.equal(php(d, `models_note_removed($dir, 'Llama'); echo json_encode(array_keys(json_decode(file_get_contents("$dir/models/removed.json"), true)));`, ['models']), '["Llama"]');
    assert.ok(readdirSync(join(d, 'models')).some(n => /^removed\.damaged-\d+\.json$/.test(n)), 'the damaged list was written over, not set aside');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('updates: an operation note that cannot be read just now stops the update, it never reads as "none running"', { skip: noPhp }, () => {
  const d = folder();
  try {
    mkdirSync(join(d, 'update'));
    assert.equal(php(d, `var_export(update_operation("$dir/update"));`, ['updater']), 'NULL');
    writeFileSync(join(d, 'update', 'operation.json'), '{"op": "inst');
    assert.equal(php(d, `var_export(update_operation("$dir/update"));`, ['updater']), 'NULL', 'a damaged note reads as none, as before');
    rmSync(join(d, 'update', 'operation.json'));
    mkdirSync(join(d, 'update', 'operation.json'));
    assert.match(php(d, `update_operation("$dir/update");`, ['updater']), /^RuntimeException: The update folder could not be read just now/);
    mkdirSync(join(d, 'update', 'release-seen.json'));
    assert.match(php(d, `update_release_seen($dir);`, ['updater']), /^RuntimeException: The update folder could not be read just now/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('the Reader\'s compressed book list is written whole, and sent plain when it cannot be written', { skip: noPhp }, () => {
  const d = folder();
  try {
    const list = JSON.stringify({ books: [{ id: 1, title: 'A book' }] });
    mkdirSync(join(d, 'books'));
    writeFileSync(join(d, 'books', 'gutenberg.json'), list);
    const index = `$_SERVER['HTTP_ACCEPT_ENCODING'] = 'gzip'; gutenberg_serve('index', "$dir/books", "$dir/cache");`;
    php(d, index, ['gutenberg']);
    assert.equal(gunzipSync(readFileSync(join(d, 'cache', 'gutenberg.json.gz'))).toString('utf8'), list);
    assert.deepEqual(readdirSync(join(d, 'cache')), ['gutenberg.json.gz'], 'only the finished copy is left');
    // A copy that cannot be put in place (here a folder in its way): the list goes out uncompressed, never a broken copy.
    const e = folder();
    mkdirSync(join(e, 'books'));
    writeFileSync(join(e, 'books', 'gutenberg.json'), list);
    mkdirSync(join(e, 'cache', 'gutenberg.json.gz'), { recursive: true });
    try {
      assert.equal(php(e, index, ['gutenberg']), list);
      assert.deepEqual(readdirSync(join(e, 'cache')).filter(n => n.endsWith('.tmp')), [], 'a temporary copy was left');
    } finally {
      rmSync(e, { recursive: true, force: true });
    }
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('one atomic-write function: no other writer builds its own temporary file name in server/lib or server/api', () => {
  // store.php's records are the one exception: they are written as temporary files first and moved into place later,
  // all together, by the store's journal (a commit of many records, not one file).
  const allowed: Record<string, number> = { 'lib/jsonfile.php': 1, 'lib/store.php': 1 };
  const found: Record<string, number> = {};
  for (const sub of ['lib', 'api']) {
    for (const name of readdirSync(join(root, 'server', sub)).filter(n => n.endsWith('.php'))) {
      const n = (readFileSync(join(root, 'server', sub, name), 'utf8').match(/random_bytes\(4\)\) \. '\.tmp'/g) ?? []).length;
      if (n) found[`${sub}/${name}`] = n;
    }
  }
  assert.deepEqual(found, allowed);
});
