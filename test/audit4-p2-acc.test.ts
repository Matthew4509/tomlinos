// Audit round 4, accounts, the lesser (P2) faults:
// ACC4-P2-6 a session file dated ahead (made while the clock ran fast) neither idled out nor ended at 30 days until the
//   clock caught up; an unlock link's and a picture check's "until" made then lasted as long.
// ACC4-P2-8 a set-up cut off after the owner was saved left SETUP-CODE.txt behind for good.
// ACC4-P2-10 a people file of the wrong shape (a list) answered a right password differently from a wrong one.
// ACC4-P2-11 a right "Forgot your password?" kept the try it charged to the address.
// ACC4-P2-12 each digit's strokes in the picture check shared one colour and width, and every stray line one grey.
// ACC4-P2-13 a config.php saved with a byte-order mark put that mark in front of every API reply.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3975: not used by any other test.
const PORT = 3975;
const BASE = `http://127.0.0.1:${PORT}`;
const root = join(import.meta.dirname, '..');
const data = tempDir('desktop-p2-acc-');
const A = join(data, 'accounts');
const USERS = join(A, 'users.json');
const COPY = join(A, 'users.last-good.json');
// Stand-in passwords and keys, made for this run.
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
const forgetBrakes = () => rmSync(join(A, 'throttle.json'), { force: true });
const throttle = () => (existsSync(join(A, 'throttle.json')) ? JSON.parse(readFileSync(join(A, 'throttle.json'), 'utf8')) : { ip: {}, name: {} });
const ipTries = () => Object.values((throttle().ip ?? {}) as Record<string, number[]>).reduce((n, list) => n + list.length, 0);

/** Runs PHP code with the accounts libraries loaded, on this test's data folder; returns what it printed. */
function phpRun(code: string): string {
  const r = spawnSync(PHP, ['-d', 'display_errors=0', '-d', 'log_errors=0', '-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/captcha.php'; $d = getenv('DESKTOP_DATA_DIR'); ${code}`],
    { cwd: root, env: { ...process.env, DESKTOP_DATA_DIR: data }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return r.stdout;
}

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

// ---- ACC4-P2-6: times dated ahead -----------------------------------------------------------------------------------

/** A session file for the owner as if made with the clock this many seconds fast; returns its cookie. */
function plantSession(ahead: number, stage = 'full'): string {
  const token = randomBytes(32).toString('hex');
  const at = Math.floor(Date.now() / 1000) + ahead;
  mkdirSync(join(A, 'sessions'), { recursive: true });
  writeFileSync(join(A, 'sessions', `${createHash('sha256').update(token).digest('hex')}.json`),
    JSON.stringify({ user: owner.id, stage, created: at, seen: at, locked: false, fails: 0, ip: '127.0.0.1', agent: 'test' }));
  return `tomlinos=${token}`;
}

test('ACC4-P2-6: a session dated a year ahead is not taken as signed in, and its file is removed', { skip: noPhp }, async () => {
  const cookie = plantSession(365 * 86400);
  const st = await call('status', undefined, cookie);
  assert.equal(st.status, 200, st.text);
  assert.equal(st.json.signedIn, false, `a session from a clock a year fast is still signed in: ${st.text}`);
  const r = await call('sessions', undefined, cookie);
  assert.equal(r.status, 401, r.text);
  const token = cookie.split('=')[1];
  assert.ok(!existsSync(join(A, 'sessions', `${createHash('sha256').update(token).digest('hex')}.json`)), 'the session file is still there');
});

test('ACC4-P2-6: a session a few seconds ahead (two servers whose clocks differ a little) still works', { skip: noPhp }, async () => {
  const cookie = plantSession(30);
  const st = await call('status', undefined, cookie);
  assert.equal(st.json?.signedIn, true, st.text);
});

test('ACC4-P2-6 siblings: a picture check or unlock link whose "until" is far past its lifetime is not live', { skip: noPhp }, async () => {
  // The picture check: a right answer to a picture "made" a year ahead is refused; one made now is taken.
  const out = phpRun(`
    $answer = '23456';
    $kept = ['aaaaaaaaaaaaaaaaaaaaaaaa' => ['hash' => hash('sha256', $answer), 'until' => time() + 365 * 86400, 'ip' => '127.0.0.1'],
             'bbbbbbbbbbbbbbbbbbbbbbbb' => ['hash' => hash('sha256', $answer), 'until' => time() + CAPTCHA_TTL, 'ip' => '127.0.0.1']];
    auth_write_json(captcha_file($d), $kept);
    echo json_encode([captcha_check($d, 'aaaaaaaaaaaaaaaaaaaaaaaa', $answer), captcha_check($d, 'bbbbbbbbbbbbbbbbbbbbbbbb', $answer)]);`);
  assert.deepEqual(JSON.parse(out), [false, true], 'a picture made with the clock a year fast is still live');
  // The unlock link: one dated a year ahead is not offered.
  const token = randomBytes(32).toString('base64url');
  const users = JSON.parse(readFileSync(USERS, 'utf8'));
  users[sam.id].unlock = { hash: createHash('sha256').update(token).digest('hex'), until: Math.floor(Date.now() / 1000) + 365 * 86400, tries: 3 };
  writeFileSync(USERS, JSON.stringify(users));
  try {
    const r = await call('unlock-link', { token });
    assert.equal(r.status, 400, `an unlock link a year ahead is still live: ${r.text}`);
  } finally {
    delete users[sam.id].unlock;
    writeFileSync(USERS, JSON.stringify(users));
  }
});

// ---- ACC4-P2-8: a set-up code left behind ---------------------------------------------------------------------------

test('ACC4-P2-8: a set-up code file left behind once an owner exists is removed', { skip: noPhp }, async () => {
  const file = join(A, 'SETUP-CODE.txt');
  writeFileSync(file, 'abcd-efgh-ijkl\n');
  const st = await call('status');
  assert.equal(st.status, 200, st.text);
  assert.ok(!existsSync(file), 'SETUP-CODE.txt is still there although the desktop has an owner');
});

// ---- ACC4-P2-10: a people file of the wrong shape -------------------------------------------------------------------

test('ACC4-P2-10: a people file that is a list answers a right and a wrong password the same way', { skip: noPhp }, async () => {
  const good = readFileSync(USERS);
  const copy = readFileSync(COPY);
  try {
    forgetBrakes();
    rmSync(COPY);
    writeFileSync(USERS, JSON.stringify(Object.values(JSON.parse(good.toString('utf8')))));
    const right = await login(sam);
    forgetBrakes();
    const wrong = await login({ name: sam.name, password: pass() });
    assert.equal(right.status, wrong.status, `right ${right.status} ${right.text} / wrong ${wrong.status} ${wrong.text}`);
    assert.equal(right.json?.error, wrong.json?.error);
  } finally {
    writeFileSync(USERS, good);
    writeFileSync(COPY, copy);
    forgetBrakes();
  }
  assert.equal((await login(sam)).status, 200);
});

// ---- ACC4-P2-11: "Forgot your password?" gives the try back -----------------------------------------------------------

test('ACC4-P2-11: a right "Forgot your password?" gives back the try it charged to the address', { skip: noPhp }, async () => {
  forgetBrakes();
  const rk = randomBytes(32).toString('hex');
  const made = await call('recovery-key', { rkAuth: rk, password: sam.password }, sam.cookie);
  assert.equal(made.status, 200, made.text);
  forgetBrakes();
  for (let i = 0; i < 3; i++) {
    const r = await call('recover-start', { name: sam.name, rkAuth: rk });
    assert.equal(r.status, 200, r.text);
  }
  assert.equal(ipTries(), 0, `right recovery keys used up the address's tries: ${JSON.stringify(throttle())}`);
  // A wrong one still counts.
  const bad = await call('recover-start', { name: sam.name, rkAuth: randomBytes(32).toString('hex') });
  assert.equal(bad.status, 401, bad.text);
  assert.equal(ipTries(), 1);
  forgetBrakes();
});

// ---- ACC4-P2-12: the picture check's strokes ------------------------------------------------------------------------

test('ACC4-P2-12: the picture check\'s strokes cannot be sorted into digits by colour and width', { skip: noPhp }, () => {
  const svgs = JSON.parse(phpRun(`$o = []; for ($i = 0; $i < 20; $i++) { $o[] = captcha_svg('23456'); } echo json_encode($o);`)) as string[];
  for (const svg of svgs) {
    const looks = [...svg.matchAll(/<path [^>]*stroke="([^"]+)" stroke-width="([^"]+)"/g)].map(m => `${m[1]} ${m[2]}`);
    assert.ok(looks.length >= 10, `only ${looks.length} strokes`);
    const counts = new Map<string, number>();
    for (const l of looks) counts.set(l, (counts.get(l) ?? 0) + 1);
    const most = Math.max(...counts.values());
    // Five digits of two or more pieces each, plus six stray lines: grouped by look, no group may be a digit's worth.
    assert.ok(most <= 2, `${most} strokes share one colour and width: ${[...counts].filter(([, n]) => n === most).map(([k]) => k)}`);
    assert.ok(!svg.includes('#8a93a6'), 'the stray lines are all one fixed grey');
  }
});

// ---- ACC4-P2-13: config.php with a byte-order mark ------------------------------------------------------------------

test('ACC4-P2-13: a config.php saved with a byte-order mark puts nothing in front of a reply', { skip: noPhp }, () => {
  const stage = tempDir('desktop-p2-acc-bom-');
  cpSync(join(root, 'server', 'lib'), join(stage, 'lib'), { recursive: true });
  const example = readFileSync(join(root, 'server', 'config.example.php'), 'utf8');
  writeFileSync(join(stage, 'config.php'), '\ufeff' + example);
  const r = spawnSync(PHP, ['-d', 'display_errors=0', '-d', 'log_errors=0', '-r', `require getenv('S') . '/lib/http.php'; $c = api_config(); echo 'START', is_array($c) && isset($c['data_dir']) ? ' config read' : ' no config';`],
    { cwd: stage, env: { ...process.env, S: stage, DESKTOP_DATA_DIR: join(stage, 'data') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'START config read', `printed before the reply: ${JSON.stringify(r.stdout.slice(0, 10))}`);
});
