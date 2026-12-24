// Audit round 4, accounts: a sign-in history file held for a moment (server/lib/auth.php auth_history_write).
// ACC4-P1-3 a password change or a new recovery key that had gone through answered 503 "nothing was changed" when the
// sign-in history file was held for a moment (the new recovery key was then never shown). The change stands and is
// answered as done; the history line waits beside the file, is shown, and is taken into the file at its next write.
// ACC4-P1-4 the same at sign-in: the browser was signed in, yet told "nothing was changed", and the sign-in was missing
// from the history.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH. The held-file tests run on Windows only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
const noWin = process.platform !== 'win32' && 'holds a file with Windows file sharing';
// 3426: not used by any other test.
const PORT = 3426;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-l4-history-');
const A = join(data, 'accounts');
const USERS = join(A, 'users.json');
// Stand-in passwords, made for this run.
const pass = () => `${randomBytes(9).toString('base64url')}-${randomBytes(9).toString('base64url')}`;
let php: ChildProcess | undefined;
const owner = { name: 'owner', password: pass(), id: '', cookie: '' };
const sam = { name: 'sam', password: pass(), id: '', cookie: '' };

type Answer = { status: number; json: any; text: string; cookie: string };
async function call(op: string, body?: unknown, cookie = ''): Promise<Answer> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON: the test says so where it matters.
  }
  return { status: res.status, json, text, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] || cookie };
}
const login = async (who: { name: string; password: string }) => call('login', { name: who.name, password: who.password });
const history = async (cookie: string): Promise<string[]> => {
  const r = await call('history', undefined, cookie);
  assert.equal(r.status, 200, r.text);
  return r.json.history.map((h: any) => h.event);
};

/** Holds one file open with no sharing from a second process, as a virus scanner or sync program does for a moment. */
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
const forgetBrakes = () => {
  for (const f of ['throttle.json']) rmSync(join(A, f), { force: true });
};

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-d', 'display_errors=0', '-d', 'log_errors=1', '-d', `error_log=${join(data, 'php-error.log')}`, '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models') },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    try {
      await fetch(`${BASE}/storage.json`);
      up = true;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  if (!up) throw new Error('PHP test server did not start');
  const made = await call('setup', { name: owner.name, password: owner.password });
  assert.equal(made.status, 200, made.text);
  owner.id = made.json.user.id;
  owner.cookie = made.cookie;
  const s = await call('user-create', { name: sam.name, display: sam.name, next: sam.password, password: owner.password }, owner.cookie);
  assert.equal(s.status, 200, s.text);
  sam.id = s.json.user.id;
  const signed = await login(sam);
  assert.equal(signed.status, 200, signed.text);
  sam.cookie = signed.cookie;
});

after(() => {
  php?.kill();
});

// ---- ACC4-P1-3 / P1-4: a held history file --------------------------------------------------------------------------

test('ACC4-P1-3: a password change that went through is answered as done while the history file is held, and its line is kept', { skip: noPhp || noWin }, async () => {
  forgetBrakes();
  const next = pass();
  const release = await hold(join(A, 'history', `${sam.id}.json`));
  let r: Answer;
  try {
    r = await call('password', { password: sam.password, next }, sam.cookie);
  } finally {
    await release();
  }
  const works = (await login({ name: sam.name, password: next })).status === 200;
  assert.ok(works, 'the new password works');
  sam.password = next;
  assert.equal(r.status, 200, `the password was changed, but the answer was ${r.status}: ${r.text}`);
  assert.ok((await history(sam.cookie)).includes('Password changed'), 'the password change is in the history once the file is free');
});

test('ACC4-P1-3: a new recovery key that was saved is answered as done (so it is shown) while the history file is held', { skip: noPhp || noWin }, async () => {
  forgetBrakes();
  const before = JSON.parse(readFileSync(USERS, 'utf8'))[sam.id].rkey ?? null;
  const release = await hold(join(A, 'history', `${sam.id}.json`));
  let r: Answer;
  try {
    r = await call('recovery-key', { password: sam.password, rkAuth: randomBytes(32).toString('hex') }, sam.cookie);
  } finally {
    await release();
  }
  const now = JSON.parse(readFileSync(USERS, 'utf8'))[sam.id].rkey ?? null;
  assert.notEqual(now, before, 'the new recovery key was saved');
  assert.equal(r.status, 200, `the key was saved (the old one stopped working), but the answer was ${r.status}: ${r.text}`);
  assert.ok((await history(sam.cookie)).some(e => e.startsWith('New recovery key made')));
});

test('ACC4-P1-4: a right sign-in while the history file is held is answered signed in, and shows in the history', { skip: noPhp || noWin }, async () => {
  forgetBrakes();
  const release = await hold(join(A, 'history', `${sam.id}.json`));
  let r: Answer;
  try {
    r = await login(sam);
  } finally {
    await release();
  }
  assert.equal(r.status, 200, `the answer was ${r.status}: ${r.text}`);
  assert.equal((await call('status', undefined, r.cookie)).json?.signedIn, true);
  // Shown before anything else is written: the line waits beside the file.
  assert.equal((await history(r.cookie))[0], 'Signed in', 'the sign-in is the newest line');
  // Taken into the file itself at the next write.
  await call('logout', {}, r.cookie);
  const events = JSON.parse(readFileSync(join(A, 'history', `${sam.id}.json`), 'utf8')).map((h: any) => h.event);
  assert.deepEqual(events.slice(0, 2), ['Signed out', 'Signed in']);
  assert.ok(!readdirSync(join(A, 'history')).some(n => n.startsWith(sam.id) && n !== `${sam.id}.json`), 'nothing left waiting beside the file');
});

