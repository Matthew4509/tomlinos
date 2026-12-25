// AI Stop while the AI has not begun its answer: the relay (ai.php for Claude, openrouter.php for OpenRouter) kept up
// a quiet stretch with empty lines only once the AI's headers had come, because PHP's reader waited for those without a
// word. Until then a closed tab (Stop) went unnoticed and the request upstream ran on. Now the request is sent through
// cURL and the wait for the headers is kept up too: a Stop then cuts the request off within seconds, and it is booked as
// any stop before the first words is. A refusal that comes after such a wait is said as an answer line, booked at $0.
// Against stand-ins on 127.0.0.1 (free ports) only: nothing leaves this computer. Needs PHP (PHP_BIN, or php on the PATH).
//   node --test test/server-k-ai-headers.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { extFlags, hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';

let BASE = '';
// Stand-in keys and password, made at run time: the stand-in only checks that the same value comes back.
const AKEY = ['sk', 'ant', 'api03', randomBytes(24).toString('hex')].join('-');
const ORKEY = ['sk', 'or', 'v1', randomBytes(24).toString('hex')].join('-');
const PW = randomBytes(12).toString('hex');
const root = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'server-k-ai-headers-'));
const FLAGS = [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0'];
let php: ChildProcess | null = null;
const fakes: Server[] = [];
let cookie = '';
let uid = '';
// How long the stand-in waits before its headers, and what it then answers (200 with a short answer, or a refusal).
let headersAfterMs = 0;
let refuse = 0;
// Whether the server hung up on the last chat request before the stand-in answered it.
let last = { closedEarly: false, answered: false };

/** Waits headersAfterMs, then answers with answer(); notes in `last` whether the server hung up first. */
function slowStart(res: ServerResponse, answer: () => void): void {
  const state = { closedEarly: false, answered: false };
  last = state;
  const timer = setTimeout(() => {
    state.answered = true;
    answer();
  }, headersAfterMs);
  res.on('close', () => {
    clearTimeout(timer);
    if (!state.answered) state.closedEarly = true;
  });
}

function listen(s: Server): Promise<number> {
  fakes.push(s);
  return new Promise(r => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
}

function startFakes(): Promise<[number, number]> {
  const anthropic = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const json = (s: number, o: unknown) => (res.writeHead(s, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)));
      if (req.headers['x-api-key'] !== AKEY) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'bad' } });
      if (req.method === 'GET' && req.url!.startsWith('/v1/models')) return json(200, { data: [{ type: 'model', id: 'claude-haiku-4-5', display_name: 'x', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'claude-haiku-4-5', last_id: 'claude-haiku-4-5' });
      if (!(req.method === 'POST' && req.url!.startsWith('/v1/messages'))) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'no' } });
      slowStart(res, () => {
        if (refuse) return json(refuse, { type: 'error', error: { type: 'invalid_request_error', message: 'no' } });
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 50, output_tokens: 1 } } });
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hello there' } });
        send('content_block_stop', { index: 0 });
        send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
        send('message_stop', {});
        res.end();
      });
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
      slowStart(res, () => {
        if (refuse) return json(refuse, { error: { code: refuse, message: 'no' } });
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const data = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        data({ choices: [{ delta: { content: 'hello there' } }] });
        data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } });
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
  });
  return Promise.all([listen(anthropic), listen(openrouter)]);
}

async function auth(op: string, body: unknown): Promise<{ cookie: string; data: any }> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(res.status, 200, `${op}: ${res.status}`);
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], data: await res.json() };
}

const chat = (file: 'ai' | 'openrouter', signal?: AbortSignal) => fetch(`${BASE}/api/${file}.php?op=chat`, {
  method: 'POST', signal,
  headers: { 'X-Desktop-Store': '1', Cookie: cookie, 'Content-Type': 'application/json' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
});
const book = (kind: string) => join(root, 'accounts', 'ai', `${uid}-${kind}-${new Date().toISOString().slice(0, 7)}.json`);
const readBook = (kind: string) => (existsSync(book(kind)) ? JSON.parse(readFileSync(book(kind), 'utf8')) : { spent: 0, reserved: {}, log: [] });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const skip = !hasPhp;

before(async () => {
  if (skip) return;
  const [aiPort, orPort] = await startFakes();
  const docs = join(root, 'docs');
  mkdirSync(docs, { recursive: true });
  ({ proc: php, base: BASE } = await startPhp({ args: [...FLAGS], docroot: docs, env: { DESKTOP_DATA_DIR: root, DESKTOP_MODELS_DIR: join(root, 'models'), DESKTOP_AI_TEST_URL: `http://127.0.0.1:${aiPort}`, DESKTOP_OR_TEST_URL: `http://127.0.0.1:${orPort}` }, cwd: join(import.meta.dirname, '..') }));
  const owner = await auth('setup', { name: 'owner', password: PW });
  cookie = owner.cookie;
  uid = owner.data.user.id;
  const saved = await fetch(`${BASE}/api/ai.php?op=save`, { method: 'POST', headers: { 'X-Desktop-Store': '1', Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: AKEY, model: 'claude-haiku-4-5', cap: '5' }) });
  assert.equal(saved.status, 200, await saved.text());
  const models = await fetch(`${BASE}/api/openrouter.php?op=models`, { headers: { 'X-Desktop-Store': '1', Cookie: cookie } });
  assert.equal(models.status, 200, await models.text());
  const orSaved = await fetch(`${BASE}/api/openrouter.php?op=save`, { method: 'POST', headers: { 'X-Desktop-Store': '1', Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: ORKEY, model: 'maker/model-x', cap: '5' }) });
  assert.equal(orSaved.status, 200, await orSaved.text());
});

after(async () => {
  if (php) await new Promise<void>(r => { php!.once('exit', () => r()); php!.kill(); });
  for (const s of fakes) s.close();
  rmSync(root, { recursive: true, force: true });
});

for (const [file, who, kind] of [['ai', 'Claude', 'cost'], ['openrouter', 'OpenRouter', 'or-cost']] as const) {
  test(`${who}: Stop before the AI has begun its answer cuts the request off within seconds, and the stop is booked`, { skip }, async () => {
    const before = readBook(kind);
    headersAfterMs = 20000;
    refuse = 0;
    const stop = new AbortController();
    const asked = chat(file, stop.signal).then(res => res.body?.pipeTo(new WritableStream())).catch(() => null);
    await wait(2500);
    stop.abort();
    await asked;
    const done = () => {
      const now = readBook(kind);
      return last.closedEarly && now.spent > before.spent && Object.keys(now.reserved ?? {}).length === Object.keys(before.reserved ?? {}).length;
    };
    // Well inside the wait: a relay that keeps up only once the headers come would still be waiting.
    for (let i = 0; i < 80 && !done(); i++) await wait(100);
    assert.ok(last.closedEarly, 'the stand-in was not hung up on within 8 seconds of Stop, before it answered');
    const after = readBook(kind);
    const entry = after.log.at(-1);
    assert.equal(after.log.length, before.log.length + 1, 'one booking for the one request');
    assert.ok(after.spent > before.spent, `nothing booked for a stopped request: ${JSON.stringify(entry)}`);
    assert.deepEqual(Object.keys(after.reserved ?? {}), Object.keys(before.reserved ?? {}), 'the set-aside was replaced by the booking');
    assert.match(String(entry.note), /stopped/);
    if (file === 'ai') {
      // No count came: the question as the reserve counted it, and an output estimated, as any stop before words is.
      assert.ok(entry.est === true && entry.in > 0 && entry.out >= 1, `estimated: ${JSON.stringify(entry)}`);
    } else {
      assert.match(String(entry.note), /booked at the most it could cost/);
    }
  });

  test(`${who}: an answer that is slow to begin arrives whole, with the wait kept up by empty lines`, { skip }, async () => {
    const before = readBook(kind);
    headersAfterMs = 3500;
    refuse = 0;
    const res = await chat(file);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(/^\n\n/.test(text), `the wait was kept up with empty lines: ${JSON.stringify(text.slice(0, 80))}`);
    const lines = text.split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l));
    assert.equal(lines.filter(l => typeof l.t === 'string').map(l => l.t).join(''), 'hello there');
    assert.ok(lines.at(-1)?.done, `the answer ends with done: ${JSON.stringify(lines.at(-1))}`);
    assert.equal(lines.filter(l => l.error).length, 0, JSON.stringify(lines));
    const entry = readBook(kind).log.at(-1);
    assert.equal(readBook(kind).log.length, before.log.length + 1);
    assert.equal(entry.out, 20, 'the count the AI sent is what is booked');
    assert.notEqual(entry.est, true);
  });

  test(`${who}: a refusal after a slow start is said as an answer line and booked at nothing`, { skip }, async () => {
    const before = readBook(kind);
    headersAfterMs = 2500;
    refuse = 400;
    try {
      const res = await chat(file);
      assert.equal(res.status, 200, 'the answer had begun (empty lines) before the refusal came');
      const text = await res.text();
      const lines = text.split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l));
      assert.equal(lines.length, 1, JSON.stringify(lines));
      assert.ok(typeof lines[0].error === 'string' && lines[0].error.length > 10, JSON.stringify(lines));
      assert.doesNotMatch(lines[0].error, /sk-|127\.0\.0\.1|\.php/);
    } finally {
      refuse = 0;
    }
    const after = readBook(kind);
    const entry = after.log.at(-1);
    assert.equal(after.log.length, before.log.length + 1);
    assert.equal(entry.cost, 0, JSON.stringify(entry));
    assert.match(String(entry.note), /refused \(400\)/);
    assert.equal(after.spent, before.spent);
    assert.deepEqual(Object.keys(after.reserved ?? {}), Object.keys(before.reserved ?? {}));
  });
}
