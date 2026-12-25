// File store: with its .usage or .count (the totals kept beside the records) held open by another program for a moment
// (a virus scanner, a backup), a save was answered 500 "could not finish", and the save then landed later by itself
// (its journal was written before the totals could be replaced). A read that met a cut-off save still to finish was a
// 500 too. Now both are a 503 "try again in a moment" with a Retry-After, as a held store lock is, the save changes
// nothing, and the store works again once the file is let go.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH. The file is held with Windows file sharing
// (PowerShell), so the tests run on Windows only.
//   node --test test/server-k-store-totals.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extFlags, hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';
import { tempDir } from './tmp.ts';
import { encodeCommit } from '../src/store/server-store.ts';

const noPhp = !hasPhp && 'no PHP';
const noWin = process.platform !== 'win32' && 'holds a file with Windows file sharing';
let BASE = '';
const data = tempDir('tomlinos-store-totals-');
const PASS = randomBytes(18).toString('base64url');
let php: ChildProcess | null = null;
let cookie = '';

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${BASE}/api/${path}`, {
    ...init,
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) },
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return res;
}

const commit = (body: Uint8Array) => call('store.php?op=commit', { method: 'POST', body: body as BodyInit, headers: { 'Content-Type': 'application/octet-stream' } });
const put = (key: string, text: string, expect = '') => commit(encodeCommit([{ op: 'put', key, expect, data: new TextEncoder().encode(text) }]));
const read = async (key: string) => new TextDecoder().decode(await (await call(`store.php?key=${key}`)).arrayBuffer());

/** The store folder of the one account: the folder that holds .lock beside objects. */
function storeDir(): string {
  const walk = (dir: string): string | null => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) {
        if (e.name === '.lock' && readdirSync(dir).includes('objects')) return dir;
        continue;
      }
      const found = walk(join(dir, e.name));
      if (found) return found;
    }
    return null;
  };
  const found = walk(data);
  assert.ok(found, 'the store folder is found');
  return found;
}

/** Holds a file open with no sharing from another program; resolves once it is held, and the function lets go. */
async function hold(path: string, seconds = 20): Promise<() => Promise<void>> {
  const ps = `$f = [System.IO.File]::Open('${path.replace(/'/g, "''")}', 'Open', 'ReadWrite', [System.IO.FileShare]::None); 'held'; [Console]::Out.Flush(); Start-Sleep -Seconds ${seconds}; $f.Close()`;
  const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise<void>((done, fail) => {
    p.stdout!.on('data', d => String(d).includes('held') && done());
    p.once('exit', c => fail(new Error('the holding program stopped early: ' + c)));
  });
  return async () => {
    if (p.exitCode === null) {
      const gone = new Promise(r => p.once('exit', r));
      p.kill();
      await gone;
    }
  };
}

/** A "try again" answer, as a held store lock gets: 503, a Retry-After of a few seconds, plain words with no path. */
function assertTryAgain(what: string, res: Response, text: string, said: RegExp): void {
  assert.equal(res.status, 503, `${what}: ${res.status} ${text.slice(0, 200)}`);
  const wait = Number(res.headers.get('Retry-After'));
  assert.ok(Number.isInteger(wait) && wait >= 1 && wait <= 30, `${what}: Retry-After is a few seconds, not ${res.headers.get('Retry-After')}`);
  const error = (JSON.parse(text) as { error: string }).error;
  assert.match(error, /try again in a moment/i, `${what}: ${error}`);
  assert.match(error, /nothing was changed/i, `${what}: ${error}`);
  assert.match(error, said, `${what}: ${error}`);
  assert.doesNotMatch(error, /[A-Z]:\\|\/Users\/|\.usage|\.count|\.php|line \d+|could not finish/i, `${what}: ${error}`);
}

before(async () => {
  if (noPhp) return;
  ({ proc: php, base: BASE } = await startPhp({ args: [...extFlags('openssl', 'mbstring'), '-d', 'display_errors=0'], env: { DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models-dir'), DESKTOP_TEST_CAPTCHA: '1', DESKTOP_TOMLIN_LINK: '0' }, cwd: join(import.meta.dirname, '..') }));
  const set = await call('auth.php?op=setup', { method: 'POST', body: JSON.stringify({ name: 'owner', password: PASS }) });
  assert.equal(set.status, 200, await set.text());
});

after(() => {
  php?.kill();
});

for (const total of ['.usage', '.count']) {
  test(`with the store's ${total} held by another program, a save is a 503 "try again" that changes nothing`, { skip: noPhp || noWin }, async () => {
    const key = randomUUID();
    const first = await put(key, 'one');
    const firstText = await first.text();
    assert.equal(first.status, 200, firstText);
    const v1 = (JSON.parse(firstText) as { versions: Record<string, string> }).versions[key];
    const dir = storeDir();
    assert.ok(existsSync(join(dir, total)), `${total} is kept`);
    const release = await hold(join(dir, total));
    let save: Response, saveText: string;
    try {
      save = await put(key, 'two', v1);
      saveText = await save.text();
    } finally {
      await release();
    }
    assertTryAgain('save', save, saveText, /could not save/i);
    // Let go: no save was left waiting to land by itself, and the store takes the same save now.
    assert.ok(!existsSync(join(dir, '.journal')), 'no cut-off save was left behind');
    assert.equal(await read(key), 'one');
    const again = await put(key, 'two', v1);
    assert.equal(again.status, 200, await again.text());
    assert.equal(await read(key), 'two');
  });
}

test('with a cut-off save still to finish and the store\'s .usage held, a read is a 503 "try again", and the next read finishes it', { skip: noPhp || noWin }, async () => {
  const key = randomUUID();
  assert.equal((await put(key, 'kept')).status, 200);
  const dir = storeDir();
  const usage = Number(readFileSync(join(dir, '.usage'), 'utf8'));
  const count = Number(readFileSync(join(dir, '.count'), 'utf8'));
  // A save cut off after its journal was written (it has no moves left, only its totals): the next read finishes it.
  writeFileSync(join(dir, '.journal'), JSON.stringify({ moves: [], usage: usage + 1, count }));
  const release = await hold(join(dir, '.usage'));
  let res: Response, text: string;
  try {
    res = await call(`store.php?key=${key}`);
    text = await res.text();
  } finally {
    await release();
  }
  assertTryAgain('read', res, text, /could not read/i);
  assert.equal(await read(key), 'kept');
  assert.ok(!existsSync(join(dir, '.journal')), 'the cut-off save was finished once the file was let go');
  assert.equal(Number(readFileSync(join(dir, '.usage'), 'utf8')), usage + 1, 'with its totals');
});
