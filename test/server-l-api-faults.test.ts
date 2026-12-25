// Mail and Chat answer what nothing in them catches through the shared front door (api_answer_faults in
// server/lib/http.php), as the other request scripts do, with the same status and words they gave from their own
// handlers: a held file a 503 "try again" with a Retry-After, anything else a 500 in words; Chat still promises that
// nothing was lost or changed (C52). Against PHP's own test server.
// Needs PHP (PHP_BIN, or php on the PATH). The held file is a folder where the file should be, which PHP cannot open on
// Windows only (elsewhere it reads as empty), so that one check runs on Windows only.
//   node --test test/server-l-api-faults.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extFlags, hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
const noWin = process.platform !== 'win32' && 'a folder in place of a file reads as empty here, not as held';
const root = join(import.meta.dirname, '..');
const data = tempDir('tomlinos-l-faults-');
let BASE = '';
let php: ChildProcess;
let cookie = '';

async function call(path: string, body?: unknown): Promise<{ status: number; text: string; retry: string | null }> {
  const res = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, text: await res.text(), retry: res.headers.get('retry-after') };
}

before(async () => {
  if (noPhp) return;
  ({ proc: php, base: BASE } = await startPhp({ args: [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0'], env: { DESKTOP_DATA_DIR: data, DESKTOP_TEST_CAPTCHA: '1' }, cwd: root }));
  const set = await call('/api/auth.php?op=setup', { name: 'robin', password: 'copper-meadow-82' });
  assert.equal(set.status, 200, set.text);
});

after(() => {
  php?.kill();
});

test('C52: Chat, a damaged file nothing in it catches: a 500 in words that says nothing was lost', { skip: noPhp }, async () => {
  const ok = await call('/api/chat.php?op=state');
  assert.equal(ok.status, 200, ok.text);
  // The General key file is read strictly (the "who is online" file, which Chat can do without, is mended instead).
  const presence = join(data, 'chat', 'general.json');
  writeFileSync(presence, 'not json');
  try {
    const r = await call('/api/chat.php?op=state');
    assert.equal(r.status, 500, r.text);
    assert.deepEqual(JSON.parse(r.text), { error: 'Chat could not finish (the reason is in the server error log). Nothing was lost; try again.' });
  } finally {
    rmSync(presence, { force: true });
  }
});

test('C52: Chat, a file held just now: a 503 "try again" with a Retry-After that says nothing was changed', { skip: noPhp || noWin }, async () => {
  const keys = join(data, 'chat', 'keys.json');
  rmSync(keys, { force: true });
  mkdirSync(keys);
  try {
    const r = await call('/api/chat.php?op=state');
    assert.equal(r.status, 503, r.text);
    assert.equal(r.retry, '5');
    assert.deepEqual(JSON.parse(r.text), { error: 'The server could not read its files just now. Try again in a moment; nothing was changed.' });
  } finally {
    rmSync(keys, { recursive: true, force: true });
  }
  assert.equal((await call('/api/chat.php?op=state')).status, 200);
});

test('C52: Mail, a fault nothing in it catches (the request brakes\' lock cannot be opened): a 500 in words', { skip: noPhp }, async () => {
  const lock = join(data, 'accounts', '.rates.lock');
  rmSync(lock, { force: true });
  mkdirSync(lock);
  try {
    const r = await call('/api/mail.php?op=folders', {});
    assert.equal(r.status, 500, r.text);
    assert.deepEqual(JSON.parse(r.text), { error: 'Mail could not finish (the reason is in the server error log). Try again.' });
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
});

test('C52: Mail and Chat set the shared front door right after their headers, and keep no handler of their own', () => {
  for (const [name, call] of [['mail', "api_answer_faults('Mail');"], ['chat', "api_answer_faults('Chat', 'Nothing was lost; try again.', 'Try again in a moment; nothing was changed.');"]]) {
    const src = readFileSync(join(root, 'server', 'api', `${name}.php`), 'utf8');
    assert.ok(src.includes(`\napi_headers();\r\n${call}\r\napi_guard();`) || src.includes(`\napi_headers();\n${call}\napi_guard();`), name);
    assert.doesNotMatch(src, /set_exception_handler|catch \(Throwable \$error\)/, name);
  }
});
