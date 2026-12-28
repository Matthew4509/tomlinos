// Audit round 4 lesser fault L10, the AI cost book: AI4-P1-4, one model in OpenRouter's list with a price too large to
// write does not stop the list (and every OpenRouter question) for everyone; AI4-P1-8, a set-aside dated ahead (a clock
// that ran fast once) does not block questions while the spend shown is $0; AI4-P1-9, a cost book held for a moment at
// the end of an answer does not leave the answer with no "done" and no error.
// Against stand-ins for Anthropic and OpenRouter on 127.0.0.1 only: nothing leaves this computer.
// Needs PHP (PHP_BIN, or php on the PATH).
//   node --test test/audit4-l10-ai-book.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { startPhp } from './php-server.ts';

const AI_PORT = 3444;
const OR_PORT = 3449;
let BASE = '';
// Stand-in keys and password, made at run time: the stand-ins only check that the same value comes back.
const AKEY = ['sk', 'ant', 'api03', randomBytes(24).toString('hex')].join('-');
const ORKEY = ['sk', 'or', 'v1', randomBytes(24).toString('hex')].join('-');
const PW = randomBytes(12).toString('hex');
const root = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'audit4-l10-book-'));
const FLAGS = [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0'];
let php: ChildProcess | null = null;
const servers: Server[] = [];
let cookie = '';
let uid = '';
// The OpenRouter model list, as raw JSON text (so that numbers past any double, like 1e400, can be written).
let orModelsJson = '';
let slow = false;

function startFakes(): Promise<void> {
  const anthropic = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const json = (s: number, o: unknown) => (res.writeHead(s, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)));
      if (req.headers['x-api-key'] !== AKEY) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'bad' } });
      if (req.method === 'GET' && req.url!.startsWith('/v1/models')) return json(200, { data: [{ type: 'model', id: 'claude-haiku-4-5', display_name: 'x', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'claude-haiku-4-5', last_id: 'claude-haiku-4-5' });
      if (!(req.method === 'POST' && req.url!.startsWith('/v1/messages'))) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'no' } });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 50, output_tokens: 1 } } });
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      const finish = () => {
        send('content_block_stop', { index: 0 });
        send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
        send('message_stop', {});
        res.end();
      };
      let i = 0;
      const t = setInterval(() => {
        if (i++ < (slow ? 6 : 1)) return send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `part ${i} ` } });
        clearInterval(t);
        finish();
      }, slow ? 300 : 1);
    });
  });
  const openrouter = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const json = (s: number, o: unknown) => (res.writeHead(s, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)));
      if (req.url === '/api/v1/models') return (res.writeHead(200, { 'Content-Type': 'application/json' }), res.end(orModelsJson));
      if (req.headers.authorization !== `Bearer ${ORKEY}`) return json(401, { error: { code: 401, message: 'bad key' } });
      if (req.url === '/api/v1/key') return json(200, { data: { label: 'x' } });
      if (req.url !== '/api/v1/chat/completions') return json(404, { error: { code: 404, message: 'no' } });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const data = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      let i = 0;
      const t = setInterval(() => {
        if (i++ < (slow ? 6 : 1)) return data({ choices: [{ delta: { content: `part ${i} ` } }] });
        clearInterval(t);
        data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20, cost: 0.0001 } });
        res.write('data: [DONE]\n\n');
        res.end();
      }, slow ? 300 : 1);
    });
  });
  servers.push(anthropic, openrouter);
  return Promise.all([
    new Promise<void>(r => anthropic.listen(AI_PORT, '127.0.0.1', r)),
    new Promise<void>(r => openrouter.listen(OR_PORT, '127.0.0.1', r)),
  ]).then(() => undefined);
}

async function api(file: string, op: string, body?: unknown): Promise<{ status: number; data: any; text: string }> {
  const res = await fetch(`${BASE}/api/${file}.php?op=${op}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, data, text };
}

const skip = !hasPhp;
const GOOD = { id: 'maker/model-x', name: 'Model X', pricing: { prompt: '0.00001', completion: '0.00003' }, context_length: 100000 };
const ask = (file: 'ai' | 'openrouter') => api(file, 'chat', { messages: [{ role: 'user', content: 'hi' }] });
const lines = (text: string) => text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return { raw: l }; } });
const aiDir = () => join(root, 'accounts', 'ai');
const book = (kind: string) => join(aiDir(), `${uid}-${kind}-${new Date().toISOString().slice(0, 7)}.json`);
const readBook = (kind: string) => JSON.parse(readFileSync(book(kind), 'utf8'));
// Runs PHP code with the AI libraries loaded, in a scratch folder of its own; returns what it printed, parsed as JSON.
// Only stand-in addresses are ever named to it, so nothing it runs can reach a real service.
const PHP_ENV = { ...process.env, DESKTOP_AI_TEST_URL: `http://127.0.0.1:${AI_PORT}`, DESKTOP_OR_TEST_URL: `http://127.0.0.1:${OR_PORT}` };
const phpArgs = (code: string) => [...FLAGS, '-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/claude.php'; require 'server/lib/openrouter.php'; $d = $argv[1]; ${code}`, mkdtempSync(join(root, 'unit-'))];
const phpRun = (code: string): any => {
  const r = spawnSync(PHP, phpArgs(code), { encoding: 'utf8', env: PHP_ENV });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
};
// The same, for code that talks to the stand-ins (which answer from this process, so it must not be held up).
const phpRunAsync = (code: string): Promise<any> => new Promise((resolve, reject) => {
  const p = spawn(PHP, phpArgs(code), { env: PHP_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  p.stdout!.on('data', c => (out += c));
  p.stderr!.on('data', c => (err += c));
  p.on('close', status => (status === 0 ? resolve(JSON.parse(out)) : reject(new Error(err + out))));
});
/**
 * Holds a file so that no other program may read it for `ms` (as a backup or virus check can): on Windows opened with
 * no sharing, elsewhere made unreadable for the time.
 */
const hold = (path: string, ms: number): Promise<void> => {
  if (process.platform !== 'win32') {
    chmodSync(path, 0o000);
    return new Promise(r => setTimeout(() => { chmodSync(path, 0o600); r(); }, ms));
  }
  const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$f=[IO.File]::Open('${path.replace(/'/g, "''")}','Open','ReadWrite','None'); Start-Sleep -Milliseconds ${ms}; $f.Close()`], { stdio: 'ignore' });
  return new Promise(r => p.on('exit', () => r()));
};
const setModels = async (models: string) => {
  orModelsJson = models;
  rmSync(join(aiDir(), 'openrouter-models.json'), { force: true });
  return api('openrouter', 'models');
};

before(async () => {
  if (skip) return;
  await portFree(AI_PORT);
  await portFree(OR_PORT);
  await startFakes();
  const docs = join(root, 'docs');
  mkdirSync(docs, { recursive: true });
  ({ proc: php, base: BASE } = await startPhp({ args: [...FLAGS], docroot: docs, env: { DESKTOP_DATA_DIR: root, DESKTOP_MODELS_DIR: join(root, 'models'), DESKTOP_AI_TEST_URL: `http://127.0.0.1:${AI_PORT}`, DESKTOP_OR_TEST_URL: `http://127.0.0.1:${OR_PORT}` } }));
  const res = await fetch(`${BASE}/api/auth.php?op=setup`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'owner', password: PW }) });
  assert.equal(res.status, 200);
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
  uid = (await res.json()).user.id;
  assert.equal((await setModels(JSON.stringify({ data: [GOOD] }))).status, 200);
  assert.equal((await api('ai', 'save', { key: AKEY, model: 'claude-haiku-4-5', cap: '5' })).status, 200);
  assert.equal((await api('openrouter', 'save', { key: ORKEY, model: 'maker/model-x', cap: '5' })).status, 200);
});

after(async () => {
  if (php) await new Promise<void>(r => { php!.once('exit', () => r()); php!.kill(); });
  for (const s of servers) s.close();
  rmSync(root, { recursive: true, force: true });
});

// ---- AI4-P1-4 --------------------------------------------------------------------------------------------------------
test('AI4-P1-4: one model with a price too large to write (or any other number past a double) leaves the list working for the others', { skip }, async () => {
  const good = JSON.stringify(GOOD);
  const bad = [
    '{"id":"maker/inf-a","name":"Inf A","pricing":{"prompt":"1e400","completion":"1"},"context_length":1000}',
    '{"id":"maker/inf-b","name":"Inf B","pricing":{"prompt":1e400,"completion":1e400},"context_length":1000}',
    '{"id":"maker/inf-c","name":"Inf C","pricing":{"prompt":"0.00001","completion":"0.00003","request":"1e400"},"context_length":1000}',
    '{"id":"maker/inf-d","name":"Inf D","pricing":{"prompt":"0.00001","completion":"0.00003","internal_reasoning":"1e400"},"context_length":1000}',
    '{"id":"maker/inf-e","name":"Inf E","pricing":{"prompt":"0.00001","completion":"0.00003"},"context_length":1e400}',
    '{"id":"maker/inf-f","name":"Inf F","pricing":{"prompt":"1e307","completion":"1e307","image":"1e307","web_search":"1e307"},"context_length":-1e400}',
  ];
  try {
    const m = await setModels(`{"data":[${good},${bad.join(',')}]}`);
    assert.equal(m.status, 200, m.text.slice(0, 200));
    const ids = (m.data.models as Array<{ id: string }>).map(x => x.id);
    assert.ok(ids.includes('maker/model-x'), ids.join(', '));
    for (const x of m.data.models) assert.ok(Number.isFinite(x.in) && Number.isFinite(x.out), JSON.stringify(x));
    const q = await ask('openrouter');
    assert.equal(q.status, 200, q.text.slice(0, 200));
    assert.ok(lines(q.text).some(l => l.done));
  } finally {
    await setModels(JSON.stringify({ data: [GOOD] }));
  }
});

test('AI4-P1-4 (sibling): a model list that cannot be kept on disk is still used, and the words do not blame a data file', { skip }, async () => {
  const r = await phpRunAsync(`
    // The kept list is in the way as a folder, so it cannot be written.
    mkdir(ai_dir($d) . '/openrouter-models.json');
    try { $m = or_models($d, true); echo json_encode(['n' => count($m), 'id' => $m[0]['id'] ?? '']); }
    catch (Throwable $e) { echo json_encode(['error' => $e->getMessage()]); }`);
  assert.equal(r.error, undefined, `the list stopped: ${r.error}`);
  assert.equal(r.id, 'maker/model-x');
});

// ---- AI4-P1-8 --------------------------------------------------------------------------------------------------------
// Days ahead, but inside this month: from the 28th on, four days ahead is next month, kept in another book. Held at the
// month's last second; in its last 15 minutes no in-month date is far enough ahead, so the test is then not telling.
const AHEAD = `
    $ahead = min($now + 4 * 86400, strtotime(gmdate('Y-m-t 23:59:59', $now) . ' UTC'));`;
test('AI4-P1-8: a set-aside dated days ahead is counted and shown, never a hidden block with $0 shown', { skip }, () => {
  const r = phpRun(`$now = time();${AHEAD}
    $set = ai_reserve($d, 'u1', 100, 900000, $ahead);
    $shownBefore = ai_ledger_total(ai_ledger_read($d, 'u1', ai_month($now)));
    $b = ai_reserve($d, 'u1', 100, 200000, $now);
    echo json_encode(['ahead' => $set !== null, 'now' => $b !== null, 'shownBefore' => $shownBefore, 'shown' => ai_ledger_total(ai_ledger_read($d, 'u1', ai_month($now)))]);`);
  assert.ok(r.ahead);
  // It is taken as a request that died (dated where no running request can be): counted at the most it could have
  // cost, and shown so, as any other set-aside that was never booked.
  assert.equal(r.shownBefore, 900000, `shown before another question: ${r.shownBefore}`);
  assert.equal(r.shown, 900000, `shown after: ${r.shown}`);
  assert.equal(r.now, false, 'a $0.20 question on top of $0.90 counted is past a $1 cap');
});

test('AI4-P1-8: with room under the cap, a question is still taken beside a set-aside dated ahead', { skip }, () => {
  const r = phpRun(`$now = time();${AHEAD}
    ai_reserve($d, 'u1', 500, 900000, $ahead);
    $b = ai_reserve($d, 'u1', 500, 200000, $now);
    $l = ai_ledger_read($d, 'u1', ai_month($now));
    echo json_encode(['now' => $b !== null, 'shown' => ai_ledger_total($l)]);`);
  assert.equal(r.now, true);
  assert.equal(r.shown, 900000);
});

test('AI4-P1-8 (siblings): a book rebuilt from its day log counts a set-aside dated ahead the same way', { skip }, () => {
  const r = phpRun(`$now = time();${AHEAD}
    ai_reserve($d, 'u1', 500, 900000, $ahead);
    $path = ai_user_file($d, 'u1', 'cost-' . ai_month($now));
    $l = ai_ledger_rebuild($path);
    file_put_contents($path, '[]');
    echo json_encode(['unbooked' => array_values(array_map(fn ($x) => !empty($x['unbooked']), $l['reserved'])), 'shown' => ai_ledger_total(ai_ledger_read($d, 'u1', ai_month($now)))]);`);
  assert.deepEqual(r.unbooked, [true]);
  assert.equal(r.shown, 900000);
});

test('AI4-P1-8 (control): a set-aside of a question running now is not counted as one that died', { skip }, () => {
  const r = phpRun(`$now = time();
    ai_reserve($d, 'u1', 500, 900000, $now + 5);
    echo json_encode(['shown' => ai_ledger_total(ai_ledger_read($d, 'u1', ai_month($now)))]);`);
  assert.equal(r.shown, 0);
});

// ---- AI4-P1-9 --------------------------------------------------------------------------------------------------------
for (const [file, kind] of [['ai', 'cost'], ['openrouter', 'or-cost']] as const) {
  test(`AI4-P1-9: ${file}: a cost book held for a moment at the end of an answer: the answer still ends with done, and is booked`, { skip }, async () => {
    assert.equal((await ask(file)).status, 200);
    const before = readBook(kind);
    slow = true;
    try {
      const req = ask(file);
      await new Promise(r => setTimeout(r, 700));
      const held = hold(book(kind), 2500);
      const q = await req;
      await held;
      const ls = lines(q.text);
      assert.equal(ls.filter(l => typeof l.t === 'string').length, 6, q.text.slice(0, 300));
      assert.ok(ls.at(-1)?.done, `the answer ended with ${JSON.stringify(ls.at(-1))}`);
      const after = readBook(kind);
      assert.ok(after.spent > before.spent, `booked ${after.spent - before.spent}`);
      assert.deepEqual(Object.keys(after.reserved ?? {}), Object.keys(before.reserved ?? {}));
    } finally { slow = false; }
  });

  test(`AI4-P1-9: ${file}: a cost book held for longer: the answer still ends, in words, and the set-aside stays counted`, { skip }, async () => {
    const before = readBook(kind);
    slow = true;
    try {
      const req = ask(file);
      await new Promise(r => setTimeout(r, 700));
      const held = hold(book(kind), 14000);
      const q = await req;
      await held;
      const ls = lines(q.text);
      assert.equal(ls.filter(l => typeof l.t === 'string').length, 6, q.text.slice(0, 300));
      const end = ls.at(-1);
      assert.ok(typeof end?.error === 'string', `the answer ended with ${JSON.stringify(end)}`);
      assert.match(end.error, /cost/i);
      assert.doesNotMatch(end.error, /accounts file|\.json/);
      const after = readBook(kind);
      // Not booked, so the set-aside stays: it counts at the most the question could have cost (never as $0).
      assert.equal(after.spent, before.spent);
      assert.equal(Object.keys(after.reserved ?? {}).length, Object.keys(before.reserved ?? {}).length + 1);
    } finally { slow = false; }
  });
}

test('AI4-P1-9 (sibling): the next question after a held book still works', { skip }, async () => {
  for (const file of ['ai', 'openrouter'] as const) {
    const q = await ask(file);
    assert.equal(q.status, 200, q.text.slice(0, 200));
    assert.ok(lines(q.text).at(-1)?.done);
  }
  assert.ok(existsSync(book('cost')));
});
