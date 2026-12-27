// The models list (GET models.php?op=list) works out the program's checksum once for a model saved before the index
// kept it, and writes it into models.json. That write must take models.lock as every other change to the index does:
// without it, a model finishing its save at the same moment (models_index_add, under the lock) loses its line, or the
// checksum is lost. Against the real PHP server on a throw-away data folder. Needs PHP (PHP_BIN or "php" on the PATH).
// Run: node --test test/models-list-lock.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
let BASE = '';
const data = tempDir('desktop-models-list-lock-');
const models = join(data, 'models-dir');
const PASS = 'copper-meadow-82';
const ID = 'Qwen3.5-0.8B-q4f32_1-MLC';
const OTHER = 'Llama-3.2-1B-Instruct-q4f16_1-MLC';
const LIB = 'Qwen3.5-0.8B-q4f32_1_cs1k-webgpu.wasm';
const program = Buffer.from('\0asm-stand-in-program');
// The list gives a model saved before the index kept its checksum the PINNED checksum (never one worked out from the
// file on disk), and writes it only when the file matches. So this test pins the stand-in program, in a pins file of
// its own (read only with a stand-in address set; nothing is fetched from it here).
const pins = join(data, 'model-pins.json');
let php: ChildProcess;
let cookie = '';

async function call(path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  if (noPhp) return;
  const real = JSON.parse(readFileSync('server/lib/model-pins.json', 'utf8'));
  real.libs[LIB] = { ...real.libs[LIB], sha256: createHash('sha256').update(program).digest('hex'), size: program.length };
  writeFileSync(pins, JSON.stringify(real));
  ({ proc: php, base: BASE } = await startPhp({ args: [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0'], env: { DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: models, DESKTOP_TEST_CAPTCHA: '1', DESKTOP_MODELS_TEST_URL: 'http://127.0.0.1:19', DESKTOP_MODELS_TEST_PINS: pins } }));
  assert.equal((await call('auth.php?op=setup', { name: 'robin', password: PASS })).status, 200);
});

after(() => {
  php?.kill();
});

test('the list\'s checksum backfill waits for models.lock, so a model saved meanwhile keeps its line', { skip: noPhp }, async () => {
  mkdirSync(join(models, 'libs'), { recursive: true });
  writeFileSync(join(models, 'libs', LIB), program);
  // A model saved before the index kept the program's checksum.
  writeFileSync(join(models, 'models.json'), JSON.stringify({ models: [{ id: ID, lib: LIB, bytes: 1 }] }));
  // As models_index_add does for another model finishing its save: take the lock, read, (work), write, let go.
  const dir = models.replace(/\\/g, '/');
  const saver = spawn(PHP, ['-r', `$f = fopen('${dir}/models.lock', 'c'); flock($f, LOCK_EX); $i = json_decode(file_get_contents('${dir}/models.json'), true);
echo "held\\n"; sleep(2); $i['models'][] = ['id' => '${OTHER}', 'lib' => 'x.wasm', 'bytes' => 2]; file_put_contents('${dir}/models.json', json_encode($i)); flock($f, LOCK_UN);`], { stdio: ['ignore', 'pipe', 'ignore'] });
  const done = new Promise<void>(resolve => saver.once('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    saver.stdout!.on('data', d => String(d).includes('held') && resolve());
    saver.once('exit', () => reject(new Error('the lock holder stopped early')));
  });
  const list = await call('models.php?op=list');
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const sha = createHash('sha256').update(program).digest('hex');
  assert.equal(list.json.models.find((m: { id: string }) => m.id === ID).libSha256, sha);
  await done;
  const index = JSON.parse(readFileSync(join(models, 'models.json'), 'utf8')) as { models: { id: string; libSha256?: string }[] };
  assert.deepEqual(index.models.map(m => m.id), [ID, OTHER], 'the model saved meanwhile keeps its line');
  assert.equal(index.models[0].libSha256, sha, 'and the checksum worked out by the list is kept');
});

test('a program changed by hand is never vouched for: the list gives the pin, and does not write it into the index', { skip: noPhp }, async () => {
  writeFileSync(join(models, 'libs', LIB), Buffer.from('\0asm a different program'));
  writeFileSync(join(models, 'models.json'), JSON.stringify({ models: [{ id: ID, lib: LIB, bytes: 1 }] }));
  const list = await call('models.php?op=list');
  assert.equal(list.status, 200, JSON.stringify(list.json));
  assert.equal(list.json.models.find((m: { id: string }) => m.id === ID).libSha256, createHash('sha256').update(program).digest('hex'));
  const index = JSON.parse(readFileSync(join(models, 'models.json'), 'utf8')) as { models: { id: string; libSha256?: string }[] };
  assert.equal(index.models[0].libSha256, undefined, 'nothing is written for a program that does not match its pin');
});
