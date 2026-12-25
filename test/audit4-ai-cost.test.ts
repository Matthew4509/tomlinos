// Audit round 4 of the AI unit, the cost book: a cost worked out from an absurd price or token count never wraps round
// below zero (AI4-P0-1, AI4-P0-2), and a cost book damaged into another valid JSON shape is never read as $0 spent
// (AI4-P0-5). Against stand-ins for Anthropic and OpenRouter on 127.0.0.1 only: nothing leaves this computer.
// Needs PHP (PHP_BIN, or php on the PATH).
//   node --test test/audit4-ai-cost.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';

const PORT = 3712;
const AI_PORT = 3722;
const OR_PORT = 3723;
const BASE = `http://127.0.0.1:${PORT}`;
// Stand-in keys and passwords, made at run time: the stand-in servers only check that the same value comes back.
const AKEY = ['sk', 'ant', 'api03', randomBytes(24).toString('hex')].join('-');
const ORKEY = ['sk', 'or', 'v1', randomBytes(24).toString('hex')].join('-');
const PW1 = randomBytes(12).toString('hex');
const PW2 = randomBytes(12).toString('hex');
const TEMP_PARENT = process.env.AUDIT_TMP ?? tmpdir();
const root = mkdtempSync(join(TEMP_PARENT, 'audit4-ai-cost-'));
const FLAGS = [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0'];
let php: ChildProcess | null = null;
const servers: Server[] = [];
const who: Record<'owner' | 'sam', { cookie: string; id: string }> = { owner: { cookie: '', id: '' }, sam: { cookie: '', id: '' } };

let hugeInput = false;
let orModels: unknown[] = [];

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
      // A provider fault reporting a count far past any real one: 2e18 tokens times $5 a million does not fit a whole number.
      send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: hugeInput ? 2e18 : 50, output_tokens: 1 } } });
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hello' } });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } });
      send('message_stop', {});
      res.end();
    });
  });
  const openrouter = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const json = (s: number, o: unknown) => (res.writeHead(s, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)));
      if (req.url === '/api/v1/models') return json(200, { data: orModels });
      if (req.headers.authorization !== `Bearer ${ORKEY}`) return json(401, { error: { code: 401, message: 'bad key' } });
      if (req.url === '/api/v1/key') return json(200, { data: { label: 'x' } });
      if (req.url !== '/api/v1/chat/completions') return json(404, { error: { code: 404, message: 'no' } });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const data = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      data({ choices: [{ delta: { content: 'Answer text. ' } }] });
      data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 3 } });
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  servers.push(anthropic, openrouter);
  return Promise.all([
    new Promise<void>(r => anthropic.listen(AI_PORT, '127.0.0.1', r)),
    new Promise<void>(r => openrouter.listen(OR_PORT, '127.0.0.1', r)),
  ]).then(() => undefined);
}

async function api(person: 'owner' | 'sam', file: string, op: string, body?: unknown): Promise<{ status: number; data: any; text: string }> {
  const res = await fetch(`${BASE}/api/${file}.php?op=${op}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', Cookie: who[person].cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, data, text };
}

async function auth(op: string, body: unknown, cookie = ''): Promise<{ cookie: string; data: any }> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, `${op}: ${res.status}`);
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] || cookie, data: await res.json() };
}

const skip = !hasPhp;
const ask = (file: 'ai' | 'openrouter', person: 'owner' | 'sam' = 'owner') => api(person, file, 'chat', { messages: [{ role: 'user', content: 'hi' }] });
const aiDir = () => join(root, 'accounts', 'ai');
const month = () => new Date().toISOString().slice(0, 7);
const book = (id: string, kind = 'cost') => join(aiDir(), `${id}-${kind}-${month()}.json`);
const spentOf = (id: string, kind = 'cost') => (existsSync(book(id, kind)) ? Number(JSON.parse(readFileSync(book(id, kind), 'utf8')).spent) : 0);
const setOrModel = async (pricing: Record<string, string>) => {
  orModels = [{ id: 'maker/model-x', name: 'Model X', pricing, context_length: 100000 }];
  rmSync(join(aiDir(), 'openrouter-models.json'), { force: true });
  const m = await api('owner', 'openrouter', 'models');
  assert.equal(m.status, 200, m.text.slice(0, 200));
};
// Runs PHP code with the AI libraries loaded, in a scratch folder of its own; returns what it printed, parsed as JSON.
const phpRun = (code: string): any => {
  const dir = mkdtempSync(join(root, 'unit-'));
  const r = spawnSync(PHP, [...FLAGS, '-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/claude.php'; require 'server/lib/openrouter.php'; $d = $argv[1]; ${code}`, dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
};

before(async () => {
  if (skip) return;
  await portFree(PORT);
  await portFree(AI_PORT);
  await portFree(OR_PORT);
  await startFakes();
  const docs = join(root, 'docs');
  mkdirSync(docs, { recursive: true });
  php = spawn(PHP, [...FLAGS, '-S', `127.0.0.1:${PORT}`, '-t', docs, 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: root, DESKTOP_MODELS_DIR: join(root, 'models'), DESKTOP_AI_TEST_URL: `http://127.0.0.1:${AI_PORT}`, DESKTOP_OR_TEST_URL: `http://127.0.0.1:${OR_PORT}` },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { await fetch(`${BASE}/storage.json`); up = true; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  if (!up) throw new Error('PHP test server did not start');
  const owner = await auth('setup', { name: 'owner', password: PW1 });
  who.owner = { cookie: owner.cookie, id: owner.data.user.id };
  const made = await auth('user-create', { name: 'sam', next: PW2, password: PW1, display: 'Sam' }, owner.cookie);
  const sam = await auth('login', { name: 'sam', password: PW2 });
  who.sam = { cookie: sam.cookie, id: made.data.user.id };
  await setOrModel({ prompt: '0.00001', completion: '0.00003' });
  assert.equal((await api('owner', 'ai', 'save', { key: AKEY, model: 'claude-haiku-4-5', cap: '5' })).status, 200);
  assert.equal((await api('owner', 'openrouter', 'save', { key: ORKEY, model: 'maker/model-x', cap: '5' })).status, 200);
});

after(async () => {
  if (php) await new Promise<void>(r => { php!.once('exit', () => r()); php!.kill(); });
  for (const s of servers) s.close();
  rmSync(root, { recursive: true, force: true });
});

// ---- AI4-P0-1 / AI4-P0-2: cost math that cannot wrap round ------------------------------------------------------------
test('AI4-P0-1: an OpenRouter model priced absurdly high is refused by the cap (the most it could cost must not wrap round below zero)', { skip }, async () => {
  await setOrModel({ prompt: '2e9', completion: '2e9' });
  const before = spentOf(who.owner.id, 'or-cost');
  try {
    const q = await ask('openrouter');
    const after = spentOf(who.owner.id, 'or-cost');
    assert.equal(q.status, 402, `answered ${q.status}; booked ${after - before} millionths: ${q.text.slice(0, 200)}`);
    assert.equal(after, before);
  } finally {
    await setOrModel({ prompt: '0.00001', completion: '0.00003' });
  }
});

test('AI4-P0-2: a Claude Opus answer reporting a gigantic input count is never booked as $0 (the cost must not wrap round)', { skip }, async () => {
  assert.equal((await api('sam', 'ai', 'save', { key: AKEY, model: 'claude-opus-5', cap: '5' })).status, 200);
  const before = spentOf(who.sam.id);
  hugeInput = true;
  try {
    const q = await ask('ai', 'sam');
    const after = spentOf(who.sam.id);
    assert.ok(after > before, `answered ${q.status}; spent before ${before}, after ${after}: ${q.text.slice(-200)}`);
    const done = q.text.split('\n').filter(Boolean).map(l => JSON.parse(l)).find(l => l.done);
    assert.ok(done && done.cost > 0, `the done line shows a cost of ${done?.cost}`);
    // Booked that large, it rightly refuses the next question this month.
    assert.equal((await ask('ai', 'sam')).status, 402);
  } finally { hugeInput = false; }
});

test('AI4-P0-1/2 (siblings): no cost worked out from any price or count wraps round below zero', { skip }, () => {
  const r = phpRun(`
    $absurd = ['in' => or_per_million('2e9'), 'out' => or_per_million('2e9'), 'reason' => or_per_million('2e9')] + or_fees(['request' => '1e300']);
    echo json_encode([
      'orWorst' => or_worst_micro($absurd, 4000), 'orCost' => or_cost_micro($absurd, PHP_INT_MAX, PHP_INT_MAX),
      'orDamagedList' => or_cost_micro(['in' => 'x', 'out' => null], 10, 10),
      'claudeHuge' => ai_cost_micro('claude-opus-5', PHP_INT_MAX, PHP_INT_MAX, PHP_INT_MAX, PHP_INT_MAX),
      'claudeTokens' => ai_cost_micro('claude-opus-5', ai_tokens(2e18), 1),
      'negative' => ai_cost_micro('claude-haiku-4-5', -5, 1), 'tokensNeg' => ai_tokens(-5), 'tokensInf' => ai_tokens(1e400),
      'priceInf' => or_per_million('1e400'), 'feeInf' => or_fees(['request' => '1e400']),
      'exact' => ai_cost_micro('claude-opus-5', 1000000, 1000000), 'ceiling' => AI_COST_CEILING,
    ]);`);
  for (const k of ['orWorst', 'orCost', 'orDamagedList', 'claudeHuge', 'claudeTokens']) {
    assert.ok(Number.isInteger(r[k]) && r[k] > 5_000_000, `${k} = ${r[k]}: must be past a $5 cap, never wrapped round`);
  }
  assert.equal(r.claudeHuge, r.ceiling, 'a cost past every number is held at the ceiling');
  assert.equal(r.negative, -1, 'a count below nothing cannot be worked out (booked at the set-aside)');
  assert.equal(r.tokensNeg, null);
  assert.equal(r.tokensInf, null);
  assert.equal(r.priceInf, null, 'a price too large to write leaves the model out');
  assert.equal(r.feeInf, null);
  assert.equal(r.exact, 30_000_000, 'ordinary prices are worked out as before');
});

test('AI4-P0-2 (sibling): a cost that could not be read is booked at what was set aside, never as $0', { skip }, () => {
  const r = phpRun(`
    $a = ai_reserve($d, 'u1', 500, 400000, null);
    $booked = ai_book($d, 'u1', $a, ['model' => 'claude-haiku-4-5', 'in' => 0, 'out' => 0, 'cost' => -1]);
    $l = ai_ledger_read($d, 'u1', ai_month());
    echo json_encode(['booked' => $booked, 'spent' => $l['spent'], 'note' => end($l['log'])['note'] ?? '']);`);
  assert.equal(r.booked, 400000);
  assert.equal(r.spent, 400000);
  assert.match(r.note, /could not be read/);
});

// ---- AI4-P0-5: a cost book in another valid shape --------------------------------------------------------------------
test('AI4-P0-5: a Claude cost book damaged into another valid shape (a list) is not read as $0 spent', { skip }, async () => {
  const id = who.owner.id;
  assert.equal((await ask('ai')).status, 200);
  const spent = spentOf(id);
  assert.ok(spent > 0);
  const keep = readFileSync(book(id));
  try {
    for (const shape of ['[]', '{}', '"x"', '{"spent":"x","reserved":[],"log":[]}', '{"spent":-5,"reserved":[],"log":[]}', '{"spent":0.5}', '{"spent":0,"reserved":{"a":{"m":"9","at":1}}}', '{"spent":0,"reserved":"x"}']) {
      writeFileSync(book(id), shape);
      const s = await api('owner', 'ai', 'settings');
      assert.equal(s.status, 200, `${shape}: ${s.text.slice(0, 200)}`);
      assert.equal(s.data.spent, Math.round(spent / 100) / 1e4, `${shape}: read as spent $${s.data.spent}, not rebuilt from the day log`);
    }
    // The damaged bytes are kept beside the book for the owner (once each), and the next booking writes the mended book.
    const kept = readdirSync(aiDir()).filter(n => n.startsWith(`${id}-cost-${month()}.damaged-`));
    assert.ok(kept.length >= 7, kept.join(', '));
    writeFileSync(book(id), '[]');
    assert.equal((await ask('ai')).status, 200);
    const mended = JSON.parse(readFileSync(book(id), 'utf8'));
    assert.ok(Number.isInteger(mended.spent) && mended.spent > spent, `book after the next question: ${JSON.stringify(mended).slice(0, 120)}`);
  } finally { writeFileSync(book(id), keep); }
});

test('AI4-P0-5 (fail closed): a damaged book whose day log cannot rebuild it refuses paid questions in plain words, never $0', { skip }, async () => {
  const id = who.owner.id;
  const keep = readFileSync(book(id));
  const log = book(id).replace(/\.json$/, '.log');
  const keepLog = readFileSync(log);
  try {
    writeFileSync(book(id), '[]');
    writeFileSync(log, 'not a line\n{"cut short\n');
    const s = await api('owner', 'ai', 'settings');
    assert.notEqual(s.status, 200, `settings read ${s.text.slice(0, 120)}`);
    const q = await ask('ai');
    assert.equal(q.status, 409, q.text.slice(0, 200));
    assert.match(q.data.error, /cost book .*damaged.*nothing is sent/);
    // A book that went missing is rebuilt from its day log too, never read as $0.
    writeFileSync(log, keepLog);
    rmSync(book(id));
    const again = await api('owner', 'ai', 'settings');
    assert.equal(again.status, 200);
    assert.ok(again.data.spent > 0, `a missing book read as spent $${again.data.spent}`);
  } finally {
    writeFileSync(book(id), keep);
    writeFileSync(log, keepLog);
  }
});

test('AI4-P0-5 (OpenRouter book): the same holds for the OpenRouter cost book', { skip }, async () => {
  const id = who.owner.id;
  assert.equal((await ask('openrouter')).status, 200);
  const keep = readFileSync(book(id, 'or-cost'));
  try {
    writeFileSync(book(id, 'or-cost'), '{"reserved":[],"log":[]}');
    const s = await api('owner', 'openrouter', 'settings');
    assert.ok(s.status !== 200 || s.data.spent > 0, `read as spent $${s.data?.spent}`);
  } finally { writeFileSync(book(id, 'or-cost'), keep); }
});
