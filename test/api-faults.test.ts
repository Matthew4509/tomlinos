// The five request scripts that had no catch-all (calendar, books, apps, models, update): an error nothing caught was
// an empty 500 (PHP shows no errors to the page), and a file held just now an empty 500 instead of the 503 "try again"
// the other scripts give. They now share one front door, api_answer_faults() in server/lib/http.php: a held file is a
// 503 with a Retry-After, anything else a 500 in words naming what could not finish. Against PHP's own test server.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
// Run: node --test test/api-faults.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
const root = join(import.meta.dirname, '..');
// 3839: not used by any other test.
const PORT = 3839;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-api-faults-');
const web = tempDir('desktop-api-faults-web-');
const PASS = 'copper-meadow-82';
let php: ChildProcess;
let cookie = '';

// The test's own router: /fault?kind= runs the shared front door and then fails that way; everything else is the
// real dev server (server/dev-router.php), with this test's web folder as the site.
const router = join(data, 'router.php');
writeFileSync(router, `<?php
declare(strict_types=1);
if (str_starts_with($_SERVER['REQUEST_URI'] ?? '', '/fault')) {
    require ${JSON.stringify(join(root, 'server/lib/http.php'))};
    require ${JSON.stringify(join(root, 'server/lib/auth.php'))};
    api_headers();
    api_answer_faults('The test');
    $kind = (string) ($_GET['kind'] ?? '');
    if ($kind === 'held') { throw new AuthFileUnreadable('an accounts file cannot be read just now (people.json)'); }
    if ($kind === 'json-held') { throw new JsonFileUnreadable('held'); }
    if ($kind === 'error') { strlen([]); }
    if ($kind === 'refused') { api_fail(409, 'Its own refusal.'); }
    api_json(['ok' => true]);
}
return require ${JSON.stringify(join(root, 'server/dev-router.php'))};
`);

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
  await portFree(PORT);
  php = spawn(PHP, [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', web, router], {
    cwd: root,
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_TEST_CAPTCHA: '1' },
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
  const set = await call('/api/auth.php?op=setup', { name: 'robin', password: PASS });
  assert.equal(set.status, 200, set.text);
});

after(() => {
  php?.kill();
});

test('the shared front door: a held file is a 503 "try again" with a Retry-After; any other fault a 500 in words', { skip: noPhp }, async () => {
  for (const kind of ['held', 'json-held']) {
    const r = await call(`/fault?kind=${kind}`);
    assert.equal(r.status, 503, `${kind}: ${r.text}`);
    assert.equal(r.retry, '5');
    assert.deepEqual(JSON.parse(r.text), { error: 'The server could not read its files just now. Try again in a moment.' });
  }
  const r = await call('/fault?kind=error');
  assert.equal(r.status, 500, r.text);
  assert.deepEqual(JSON.parse(r.text), { error: 'The test could not finish (the reason is in the server error log). Try again.' });
  // A script's own answers and refusals are untouched.
  assert.deepEqual([(await call('/fault?kind=refused')).status, (await call('/fault')).text], [409, '{"ok":true}']);
});

test('apps: a fault nothing in the script catches (the app store\'s lock cannot be made) is said in words, not an empty 500', { skip: noPhp }, async () => {
  // An app moved aside by a stopped update is put back under the lock as the list is read; a lock that cannot be
  // opened (here a folder stands where the lock file goes) throws, and nothing in apps.php caught it.
  mkdirSync(join(web, 'apps', 'game.old'), { recursive: true });
  mkdirSync(join(data, 'appstore.lock'));
  const r = await call('/api/apps.php?op=here');
  assert.equal(r.status, 500);
  assert.notEqual(r.text, '', 'an empty 500');
  assert.deepEqual(JSON.parse(r.text), { error: 'The app store could not finish (the reason is in the server error log). Try again.' });
});

test('the five scripts that had no catch-all all use the shared front door, right after their headers', () => {
  for (const name of ['calendar', 'books', 'apps', 'models', 'update']) {
    assert.match(readFileSync(join(root, 'server/api', `${name}.php`), 'utf8'), /\napi_headers\(\);\r?\napi_answer_faults\('(?:[^'\\]|\\.)+'\);\r?\napi_guard\(/, name);
  }
});
