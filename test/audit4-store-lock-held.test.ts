// File store, CAD4-P2-5 (round 4 audit, not CAD's own): with the store's .lock held open by another program for a
// moment (a virus scanner, a backup), a read or a save was answered 500 "could not finish"; it is a 503 "try again in a
// moment" with a Retry-After of a few seconds, in plain words with no path, and the store works again once it is let go.
// A commit body that is not in the store's form (JSON, a word, an unknown operation) was answered "commit body is cut
// short", which it is not: it is a 400 that says the change sent is not in the form the store expects.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH. The held-lock test holds the file with Windows file
// sharing (PowerShell), so it runs on Windows only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';
import { encodeCommit } from '../src/store/server-store.ts';

const noPhp = !hasPhp && 'no PHP';
const noWin = process.platform !== 'win32' && 'holds a file with Windows file sharing';
// 3465: not used by any other test.
const PORT = 3465;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('tomlinos-store-lock-');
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

/** The store folder of the one account (data/users/<id>/store or wherever it is): the folder that holds .lock. */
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

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, [...extFlags('openssl', 'mbstring'), '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models-dir'), DESKTOP_TEST_CAPTCHA: '1', DESKTOP_TOMLIN_LINK: '0' },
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
  const set = await call('auth.php?op=setup', { method: 'POST', body: JSON.stringify({ name: 'owner', password: PASS }) });
  assert.equal(set.status, 200, await set.text());
});

after(() => {
  php?.kill();
});

test('CAD4-P2-5: with the store lock held by another program, a read and a save are a 503 with Retry-After and plain "try again" words', { skip: noPhp || noWin }, async () => {
  const key = randomUUID();
  const first = await put(key, 'one');
  const firstText = await first.text();
  assert.equal(first.status, 200, firstText);
  const v1 = (JSON.parse(firstText) as { versions: Record<string, string> }).versions[key];
  const release = await hold(join(storeDir(), '.lock'));
  let read: Response, save: Response, readText: string, saveText: string;
  try {
    read = await call(`store.php?key=${key}`);
    readText = await read.text();
    save = await put(key, 'two', v1);
    saveText = await save.text();
  } finally {
    await release();
  }
  for (const [what, res, text] of [['read', read, readText], ['save', save, saveText]] as const) {
    assert.equal(res.status, 503, `${what}: ${res.status} ${text.slice(0, 200)}`);
    const wait = Number(res.headers.get('Retry-After'));
    assert.ok(Number.isInteger(wait) && wait >= 1 && wait <= 30, `${what}: Retry-After is a few seconds, not ${res.headers.get('Retry-After')}`);
    const error = (JSON.parse(text) as { error: string }).error;
    assert.match(error, /try again in a moment/i, `${what}: ${error}`);
    assert.match(error, /nothing was changed/i, `${what}: ${error}`);
    assert.doesNotMatch(error, /[A-Z]:\\|\/Users\/|\.lock|\.php|line \d+|could not finish/i, `${what}: ${error}`);
  }
  assert.match((JSON.parse(saveText) as { error: string }).error, /could not save/i, 'a save is said as a save');
  // Let go: the store works again, and the save that met the hold changed nothing.
  const after = await call(`store.php?key=${key}`);
  assert.equal(after.status, 200);
  assert.equal(new TextDecoder().decode(await after.arrayBuffer()), 'one');
  assert.equal((await put(key, 'two', v1)).status, 200);
});

test('CAD4-P2-5: a commit body not in the store\'s form is a 400 that says so, not "cut short", with no path', { skip: noPhp }, async () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  for (const [what, body] of [
    ['JSON', enc('{"not":"binary"}')],
    ['the word null', enc('null')],
    ['a JSON list', enc('[1,2,3]')],
    ['an unknown operation', new Uint8Array([9, 1, 0, 47, 0])],
  ] as const) {
    const res = await commit(body);
    const text = await res.text();
    assert.equal(res.status, 400, `${what}: ${res.status} ${text.slice(0, 200)}`);
    const error = (JSON.parse(text) as { error: string }).error;
    assert.doesNotMatch(error, /cut short/i, `${what}: ${error}`);
    assert.match(error, /not in the form the store expects/i, `${what}: ${error}`);
    assert.doesNotMatch(error, /[A-Z]:\\|\/Users\/|\.php|line \d+/i, `${what}: ${error}`);
  }
  // A put that stops part-way through (its key is promised but not sent) is still a 400 in the same plain words.
  const part = await commit(new Uint8Array([1, 5, 0]));
  const partText = await part.text();
  assert.equal(part.status, 400, partText);
  assert.match((JSON.parse(partText) as { error: string }).error, /not in the form the store expects/i);
  // The store still takes a good commit afterwards.
  assert.equal((await put(randomUUID(), 'fine')).status, 200);
});
