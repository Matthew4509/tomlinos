// Hardening checks for the Tomlin link switch (config.php 'tomlin_link'), on an install laid out as the zip lays it out
// (public_html/api/ doors handing over to tomlinos/, config.example.php rewritten to keep data in tomlinos/data), made
// here in a throw-away folder by copying, so no zip is built. A fresh install has no config.php: the switch is off.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { join } from 'node:path';
import { codeKeys, joinCodes, newCode, sealRequest, webAsk, webFinish } from '../src/apps/tomlin/crypto.ts';
import { specAnswer, specCodeKeys } from './tomlin-home.ts';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3776: not used by any other test.
const PORT = 3776;
const BASE = `http://127.0.0.1:${PORT}`;
const root = join(import.meta.dirname, '..');
const stage = tempDir('desktop-harden-tomlin-');
const web = join(stage, 'public_html');
const priv = join(stage, 'tomlinos');
const errorLog = join(stage, 'php-error.log');
const example = readFileSync(join(root, 'server', 'config.example.php'), 'utf8');
const SWITCH_LINE = "'tomlin_link' => getenv('DESKTOP_TOMLIN_LINK') === '1',";
let php: ChildProcess | null = null;

const ALL_OPS = ['open', 'pairing', 'confirm', 'links', 'remove', 'ask', 'answers', 'pair-ask', 'pair-answer', 'poll', 'answer', 'bye'];
const HOME_OPS = ['pair-ask', 'pair-answer', 'poll', 'answer', 'bye'];

async function door(op: string, body: string, extra: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/tomlin.php?op=${op}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(HOME_OPS.includes(op) ? {} : { 'X-Desktop-Store': '1' }), ...extra },
    body,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}
const FIT = JSON.stringify({ v: 1, pairId: 'a'.repeat(22), token: 'b'.repeat(43), tokenHash: 'c'.repeat(64), name: 'Home PC', version: '1', wait: 0 });

/** config.php for this install: the example with the switch line replaced (null: the line left out, as in an older example). */
function writeConfig(line: string | null): void {
  assert.ok(example.includes(SWITCH_LINE), 'config.example.php: the tomlin_link line changed; update this test');
  const text = example
    .replace(SWITCH_LINE, line ?? '')
    .replace("'data_dir' => getenv('DESKTOP_DATA_DIR') ?: dirname(__DIR__, 2) . '/desktop-data',", "'data_dir' => __DIR__ . '/data',");
  writeFileSync(join(priv, 'config.php'), text);
}
const isOn = async () => (await door('poll', FIT)).status !== 503;

before(async () => {
  if (noPhp) return;
  // As tools/package.mjs lays it out (the parts tomlin.php needs).
  mkdirSync(join(web, 'api'), { recursive: true });
  for (const dir of ['api', 'lib']) cpSync(join(root, 'server', dir), join(priv, dir), { recursive: true });
  writeFileSync(join(priv, 'config.example.php'), example.replace("'data_dir' => getenv('DESKTOP_DATA_DIR') ?: dirname(__DIR__, 2) . '/desktop-data',", "'data_dir' => getenv('DESKTOP_DATA_DIR') ?: __DIR__ . '/data',"));
  mkdirSync(join(priv, 'data'), { recursive: true });
  for (const name of ['tomlin.php', 'auth.php']) {
    writeFileSync(join(web, 'api', name), `<?php\n// Door only: the real code lives outside the web root.\nrequire __DIR__ . '/../../tomlinos/api/${name}';\n`);
  }
  await portFree(PORT);
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.DESKTOP_TOMLIN_LINK;
  delete env.DESKTOP_DATA_DIR;
  php = spawn(PHP, ['-d', 'log_errors=1', '-d', `error_log=${errorLog}`, '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', web], { env, stdio: 'ignore', cwd: stage });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${BASE}/api/tomlin.php?op=poll`, { method: 'POST' }); break; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
});

after(() => {
  php?.kill();
});

test('H2.1 a fresh zip install (no config.php): every door answers 503 switched off, no tomlin folder is made, nothing goes to the error log', { skip: noPhp }, async () => {
  rmSync(join(priv, 'config.php'), { force: true });
  rmSync(errorLog, { force: true });
  for (const op of ALL_OPS) {
    const r = await door(op, FIT);
    assert.equal(r.status, 503, `${op}: ${r.status} ${JSON.stringify(r.json)}`);
    assert.equal(r.json?.off, true, op);
  }
  assert.deepEqual(readdirSync(join(priv, 'data')), [], `tomlinos/data holds ${readdirSync(join(priv, 'data')).join(', ')}`);
  assert.ok(!existsSync(errorLog) || readFileSync(errorLog, 'utf8').trim() === '', `the error log says: ${existsSync(errorLog) ? readFileSync(errorLog, 'utf8') : ''}`);
});

test('H2.5 switched off: an over-size body, a body that is not JSON, and no body at all get 503 too, never a parse error', { skip: noPhp }, async () => {
  rmSync(join(priv, 'config.php'), { force: true });
  for (const op of ['poll', 'ask', 'pair-answer']) {
    for (const [what, body] of [['over-size', JSON.stringify({ v: 1, box: 'x'.repeat(2_000_000) })], ['not JSON', '{"v":1,'], ['empty', '']] as const) {
      const r = await door(op, body);
      assert.equal(r.status, 503, `${op}, ${what}: ${r.status} ${JSON.stringify(r.json)}`);
    }
  }
  // The guard still runs first: a page from another site is refused as before (403), not told the switch's state.
  const cross = await door('links', FIT, { Origin: 'https://elsewhere.example', 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(cross.status, 403, JSON.stringify(cross.json));
  assert.deepEqual(readdirSync(join(priv, 'data')), []);
});

test('H2.2 config.php from an older example (no tomlin_link line), false, 0, \'0\' and \'\': off; true: on', { skip: noPhp }, async () => {
  for (const [line, on] of [
    [null, false], ["'tomlin_link' => false,", false], ["'tomlin_link' => 0,", false], ["'tomlin_link' => '0',", false],
    ["'tomlin_link' => '',", false], ["'tomlin_link' => true,", true],
  ] as const) {
    writeConfig(line);
    assert.equal(await isOn(), on, `${line ?? '(no tomlin_link line)'} should be ${on ? 'on' : 'off'}`);
  }
  rmSync(join(priv, 'config.php'), { force: true });
});

// The switch is read as a yes/no the way people write it: 'true', 'on', 'yes' (any case, spaces around ignored) and 1
// turn it on; text that says off, or that is not a yes/no at all, leaves it off.
test('H2.2 text that says on (\'true\', \'on\', \'yes\', \' TRUE \', 1) turns the link on; \'false\', \'off\', \'no\', \'maybe\' leave it off', { skip: noPhp }, async () => {
  for (const [value, on] of [
    ["'true'", true], ["'on'", true], ["'yes'", true], ["' TRUE '", true], ['1', true],
    ["'false'", false], ["'off'", false], ["'no'", false], ["'maybe'", false],
  ] as const) {
    writeConfig(`'tomlin_link' => ${value},`);
    assert.equal(await isOn(), on, `'tomlin_link' => ${value} should be ${on ? 'on' : 'off'}`);
  }
  rmSync(join(priv, 'config.php'), { force: true });
});

/** Every file under a folder with the SHA-256 of its bytes, to show that nothing changed. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      if (statSync(f).isDirectory()) walk(f);
      else out[f.slice(dir.length)] = createHash('sha256').update(readFileSync(f)).digest('hex');
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

test('H2.3 a link made while on, then switched off, then on again: kept whole at the server, and works again at both ends', { skip: noPhp }, async () => {
  writeConfig("'tomlin_link' => true,");
  const authCall = async (op: string, body: unknown, cookie = '') => {
    const res = await fetch(`${BASE}/api/auth.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    assert.equal(res.status, 200, `${op}: ${res.status} ${await res.clone().text()}`);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] || cookie;
  };
  const cookie = await authCall('setup', { name: 'owner', password: 'tomlin-switch-passphrase-1' });
  const web = (op: string, body: unknown) => door(op, JSON.stringify(body), { Cookie: cookie });
  const home = (op: string, body: unknown) => door(op, JSON.stringify(body));
  // Linked while on.
  const code = joinCodes(newCode(), newCode());
  const c = await codeKeys(code);
  const { ask, priv: askKey } = await webAsk(c, 'owner at this desktop');
  assert.equal((await web('open', { v: 1, pairId: c.pairId, ask })).status, 200);
  const sk = specCodeKeys(code);
  const got = await home('pair-ask', { v: 1, pairId: sk.pairId });
  const made = specAnswer(sk, got.json.ask, { id: 'home-id-0001', name: 'Workshop PC' })!;
  assert.equal((await home('pair-answer', { v: 1, pairId: sk.pairId, answer: made.answer })).status, 200);
  const done = await webFinish(c, ask, askKey, (await web('pairing', { pairId: c.pairId })).json.answer);
  assert.equal((await web('confirm', { pairId: c.pairId, ok: true })).status, 200);
  const tokenHash = createHash('sha256').update(made.keys.token).digest('hex');
  const poll = () => home('poll', { v: 1, token: made.keys.token, name: 'Workshop PC', version: '1', wait: 0 });
  assert.equal((await poll()).status, 200);
  // A request is waiting when the switch goes off.
  const box1 = await sealRequest(done.keys, 'status', {});
  assert.equal((await web('ask', { tokenHash, id: box1.id, box: box1.box })).status, 200);

  const before = snapshot(join(priv, 'data', 'tomlin'));
  assert.ok(Object.keys(before).length > 0, 'the link is kept in tomlinos/data/tomlin');
  writeConfig(null);
  for (const r of [await poll(), await web('links', {}), await web('ask', { tokenHash, id: box1.id, box: box1.box }), await home('bye', { v: 1, token: made.keys.token })]) {
    assert.equal(r.status, 503, JSON.stringify(r.json));
  }
  assert.deepEqual(snapshot(join(priv, 'data', 'tomlin')), before, 'switched off, the door changed what it keeps');

  writeConfig("'tomlin_link' => true,");
  const links = await web('links', {});
  assert.equal(links.status, 200);
  assert.equal(links.json.links.length, 1, 'the link is still listed in the browser');
  const back = await poll();
  assert.equal(back.status, 200, JSON.stringify(back.json));
  assert.equal(back.json.requests.length, 1, 'the request asked before the switch went off is handed out now');
  const box2 = await sealRequest(done.keys, 'status', {});
  assert.equal((await web('ask', { tokenHash, id: box2.id, box: box2.box })).status, 200, 'a new request is taken');
  assert.equal((await poll()).json.requests.length, 1, 'and reaches the home PC');
  rmSync(join(priv, 'config.php'), { force: true });
});

// ---- allow_remote: the same reading of yes and no ---------------------------------------------------------------------

const REMOTE_LINE = "'allow_remote' => false,";
/** Runs one door's guard with PHP's command line as a visitor from another computer, on this install's config.php. */
function asVisitor(code: string): string {
  const r = spawnSync(PHP, ['-r', `$_SERVER['REMOTE_ADDR'] = '203.0.113.9'; $_SERVER['HTTP_HOST'] = 'desk.example'; $_SERVER['HTTP_X_DESKTOP_STORE'] = '1'; ${code}`], { cwd: stage, encoding: 'utf8' });
  return r.stdout + r.stderr;
}
const remoteSays = (value: string) => {
  assert.ok(example.includes(REMOTE_LINE), 'config.example.php: the allow_remote line changed; update this test');
  writeConfig(SWITCH_LINE);
  writeFileSync(join(priv, 'config.php'), readFileSync(join(priv, 'config.php'), 'utf8').replace(REMOTE_LINE, `'allow_remote' => ${value},`));
  // Let in, a visitor goes on to the next check (plain http is refused); kept out, they are told the desktop is local only.
  const verdict = (out: string) => (/only answers the computer it runs on/.test(out) ? 'off' : /secure connection/.test(out) ? 'on' : `? ${out.slice(0, 200)}`);
  return {
    guard: verdict(asVisitor(`require 'tomlinos/lib/http.php'; api_guard();`)),
    modelfile: verdict(asVisitor(`require 'tomlinos/api/modelfile.php';`)),
  };
};

test('allow_remote: only true, 1, \'1\', \'true\', \'on\' or \'yes\' let other computers in; \'false\', \'off\', \'no\' and anything else keep them out', { skip: noPhp }, () => {
  cpSync(join(root, 'server', 'api', 'modelfile.php'), join(priv, 'api', 'modelfile.php'));
  for (const [value, want] of [
    ['false', 'off'], ['0', 'off'], ["''", 'off'], ["'0'", 'off'], ["'false'", 'off'], ["'off'", 'off'], ["'no'", 'off'], ["'maybe'", 'off'],
    ['true', 'on'], ['1', 'on'], ["'1'", 'on'], ["'true'", 'on'], ["' TRUE '", 'on'], ["'on'", 'on'], ["'yes'", 'on'],
  ] as const) {
    assert.deepEqual(remoteSays(value), { guard: want, modelfile: want }, `'allow_remote' => ${value}`);
  }
  rmSync(join(priv, 'config.php'), { force: true });
});

test('the model files door, on this computer, answers only its own address names (DNS rebinding), as every other door does', { skip: noPhp }, async () => {
  cpSync(join(root, 'server', 'api', 'modelfile.php'), join(priv, 'api', 'modelfile.php'));
  writeFileSync(join(web, 'api', 'modelfile.php'), `<?php\nrequire __DIR__ . '/../../tomlinos/api/modelfile.php';\n`);
  writeConfig(SWITCH_LINE);
  // fetch() will not send another Host, so a plain request.
  const at = (host: string) => new Promise<string>((done, fail) => {
    httpGet({ host: '127.0.0.1', port: PORT, path: '/api/modelfile.php', headers: { Host: host } }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => done(`${res.statusCode} ${text}`));
    }).on('error', fail);
  });
  for (const host of [`evil.example:${PORT}`, `127.0.0.1.evil.example:${PORT}`]) {
    assert.match(await at(host), /^403 .*only answers its own address/, host);
  }
  // Its own names go on to the sign-in check.
  for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`]) {
    assert.doesNotMatch(await at(host), /only answers its own address/, host);
  }
  rmSync(join(priv, 'config.php'), { force: true });
});
