// Owner's decision on AI4-P1-1: a cost the service reports above the most that question could cost (its set-aside) is
// booked in full, for Claude and OpenRouter alike; the month then counts as at its cap, so no further question is taken
// until next month; and the cost log (the spending page) names that reply. Against stand-ins for Anthropic and
// OpenRouter on 127.0.0.1 only: nothing leaves this computer. Needs PHP (PHP_BIN, or php on the PATH).
//   node --test test/audit4-d-ai-cost-over.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';

const PORT = 3991;
const AI_PORT = 3992;
const OR_PORT = 3993;
const BASE = `http://127.0.0.1:${PORT}`;
// Stand-in keys and passwords, made at run time: the stand-in servers only check that the same value comes back.
const AKEY = ['sk', 'ant', 'api03', randomBytes(24).toString('hex')].join('-');
const ORKEY = ['sk', 'or', 'v1', randomBytes(24).toString('hex')].join('-');
const PW1 = randomBytes(12).toString('hex');
const PW2 = randomBytes(12).toString('hex');
const root = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'audit4-d-ai-over-'));
const FLAGS = [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0'];
let php: ChildProcess | null = null;
const servers: Server[] = [];
const who: Record<'owner' | 'sam', { cookie: string; id: string }> = { owner: { cookie: '', id: '' }, sam: { cookie: '', id: '' } };

let claudeOut = 2; // output tokens Anthropic reports; past 8,000 (the longest answer asked for) is past the set-aside
let orCost = 0.0001; // OpenRouter's own figure for the answer, in dollars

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
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hello' } });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: claudeOut } });
      send('message_stop', {});
      res.end();
    });
  });
  const openrouter = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const json = (s: number, o: unknown) => (res.writeHead(s, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)));
      if (req.url === '/api/v1/models') return json(200, { data: [{ id: 'maker/model-x', name: 'Model X', pricing: { prompt: '0.00001', completion: '0.00003' }, context_length: 100000 }] });
      if (req.headers.authorization !== `Bearer ${ORKEY}`) return json(401, { error: { code: 401, message: 'bad key' } });
      if (req.url === '/api/v1/key') return json(200, { data: { label: 'x' } });
      if (req.url !== '/api/v1/chat/completions') return json(404, { error: { code: 404, message: 'no' } });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const data = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      data({ choices: [{ delta: { content: 'Answer text. ' } }] });
      data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 3, cost: orCost } });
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
const ask = (file: 'ai' | 'openrouter', person: 'owner' | 'sam') => api(person, file, 'chat', { messages: [{ role: 'user', content: 'hi' }] });
const month = () => new Date().toISOString().slice(0, 7);
const book = (id: string, kind: string) => join(root, 'accounts', 'ai', `${id}-${kind}-${month()}.json`);
const spentOf = (id: string, kind: string) => (existsSync(book(id, kind)) ? Number(JSON.parse(readFileSync(book(id, kind), 'utf8')).spent) : 0);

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
  assert.equal((await api('owner', 'openrouter', 'models')).status, 200);
  assert.equal((await api('owner', 'openrouter', 'save', { key: ORKEY, model: 'maker/model-x', cap: '5' })).status, 200);
  assert.equal((await api('sam', 'ai', 'save', { key: AKEY, model: 'claude-haiku-4-5', cap: '5' })).status, 200);
});

after(async () => {
  if (php) await new Promise<void>(r => { php!.once('exit', () => r()); php!.kill(); });
  for (const s of servers) s.close();
  rmSync(root, { recursive: true, force: true });
});

test('AI4-P1-1 (OpenRouter): a cost reported above the set-aside is booked in full, stops the month and is named on the spending page', { skip }, async () => {
  const id = who.owner.id;
  assert.equal((await ask('openrouter', 'owner')).status, 200, 'an ordinary answer first');
  assert.equal((await ask('openrouter', 'owner')).status, 200, 'an ordinary answer leaves the month open');
  const before = spentOf(id, 'or-cost');
  orCost = 50;
  try {
    const q = await ask('openrouter', 'owner');
    assert.equal(q.status, 200);
    const booked = spentOf(id, 'or-cost') - before;
    assert.equal(booked, 50_000_000, `booked ${booked} millionths, not the $50 OpenRouter reported`);
  } finally { orCost = 0.0001; }
  const next = await ask('openrouter', 'owner');
  assert.equal(next.status, 402, `the next question was taken: ${next.text.slice(0, 200)}`);
  assert.match(next.data.error, /No more questions are sent this month: on .* a reply from Model X was reported to cost \$50\.00, more than the most it could cost \(\$0\.\d\d\)/);
  const log = await api('owner', 'openrouter', 'log');
  assert.equal(log.status, 200);
  assert.equal(log.data.over.model, 'Model X');
  assert.equal(log.data.over.cost, 50);
  assert.ok(log.data.over.most > 0 && log.data.over.most < 1, `most expected ${log.data.over.most}`);
  assert.ok(Math.abs(log.data.over.at - Date.now() / 1000) < 120, 'dated now');
  assert.match(log.data.rows[0].note, /reported above the most it could cost/);
  // The Claude book of the same person is its own: untouched.
  assert.equal((await api('owner', 'ai', 'log')).data.over, null);
});

test('AI4-P1-1 (Claude): tokens reported past the set-aside are booked in full and the month counts as at its cap, even well under it', { skip }, async () => {
  const id = who.sam.id;
  assert.equal((await ask('ai', 'sam')).status, 200);
  const before = spentOf(id, 'cost');
  claudeOut = 9000; // 1,000 more than the longest answer asked for: a few cents, far under the $5 cap
  try {
    const q = await ask('ai', 'sam');
    assert.equal(q.status, 200);
    const booked = spentOf(id, 'cost') - before;
    assert.equal(booked, 50 * 1 + 9000 * 5, `booked ${booked} millionths, not what Anthropic reported`);
  } finally { claudeOut = 2; }
  const s = await api('sam', 'ai', 'settings');
  assert.ok(s.data.spent < 1, `spent $${s.data.spent}`);
  const next = await ask('ai', 'sam');
  assert.equal(next.status, 402, `the next question was taken: ${next.text.slice(0, 200)}`);
  assert.match(next.data.error, /a reply from Claude Haiku 4\.5 was reported to cost \$0\.05, more than the most it could cost \(\$0\.04\)/);
  const log = await api('sam', 'ai', 'log');
  assert.equal(log.data.over.model, 'Claude Haiku 4.5');
  assert.equal(log.data.over.cost, 0.0451);
  assert.equal(log.data.over.most, 0.0402);
});
