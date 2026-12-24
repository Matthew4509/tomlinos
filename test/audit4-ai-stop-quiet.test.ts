// AI Stop during a quiet stretch: the relay (ai.php for Claude, openrouter.php for OpenRouter) noticed a closed tab only
// when it next wrote words, so while the model was silent (a slow first word, a model thinking, OpenRouter's processing
// comments or Anthropic's pings that carry no words) the request upstream ran on, and was paid for, until the words came.
// Now every second of such a stretch the relay writes an empty line, which the page's reader passes over, so PHP sees
// the closed tab within a few seconds; it hangs up upstream and books the stop as it books any stop.
// Against stand-ins on 127.0.0.1 only: nothing leaves this computer. Needs PHP (PHP_BIN, or php on the PATH).
//   node --test test/audit4-ai-stop-quiet.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ServiceApi } from '../src/net/service.ts';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';

// 3467-3469: not used by any other test.
const PORT = 3467;
const AI_PORT = 3468;
const OR_PORT = 3469;
const BASE = `http://127.0.0.1:${PORT}`;
// Stand-in keys and password, made at run time: the stand-in only checks that the same value comes back.
const AKEY = ['sk', 'ant', 'api03', randomBytes(24).toString('hex')].join('-');
const ORKEY = ['sk', 'or', 'v1', randomBytes(24).toString('hex')].join('-');
const PW = randomBytes(12).toString('hex');
const root = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'audit4-ai-stop-quiet-'));
const FLAGS = [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0'];
const PARTS = 5;
let php: ChildProcess | null = null;
const fakes: Server[] = [];
let cookie = '';
let uid = '';
// How long the stand-in stays quiet before its first words, for the next answer.
let quietMs = 0;
// What the stand-in managed to send of the last answer, and whether the server hung up on it before the end.
let last = { sent: 0, closedEarly: false, ended: false };
const realFetch = globalThis.fetch;

// Quiet for quietMs (with `idle` every 500 ms when given, words that carry nothing), then PARTS pieces 100 ms apart,
// then `finish`; notes in `last` whether the server hung up first.
function later(res: ServerResponse, idle: (() => void) | null, piece: (n: number) => void, finish: () => void): void {
  const state = { sent: 0, closedEarly: false, ended: false };
  last = state;
  const timers: NodeJS.Timeout[] = [];
  if (idle) timers.push(setInterval(idle, 500));
  timers.push(setTimeout(() => {
    timers.forEach(t => clearInterval(t));
    timers.push(setInterval(() => {
      if (state.sent < PARTS) return piece(++state.sent);
      timers.forEach(t => clearInterval(t));
      finish();
      state.ended = true;
      res.end();
    }, 100));
  }, quietMs));
  res.on('close', () => {
    timers.forEach(t => clearInterval(t));
    if (!state.ended) state.closedEarly = true;
  });
}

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
      // Quite silent: nothing at all comes while the model is slow to start.
      later(res, null, n => {
        if (n === 1) send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `part ${n} ` } });
      }, () => {
        send('content_block_stop', { index: 0 });
        send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
        send('message_stop', {});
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
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const data = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      // OpenRouter's own comments while a model thinks: lines come, but no words.
      later(res, () => res.write(': OPENROUTER PROCESSING\n\n'), n => data({ choices: [{ delta: { content: `part ${n} ` } }] }), () => {
        data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } });
        res.write('data: [DONE]\n\n');
      });
    });
  });
  fakes.push(anthropic, openrouter);
  return Promise.all([
    new Promise<void>(r => anthropic.listen(AI_PORT, '127.0.0.1', r)),
    new Promise<void>(r => openrouter.listen(OR_PORT, '127.0.0.1', r)),
  ]).then(() => undefined);
}

async function auth(op: string, body: unknown): Promise<{ cookie: string; data: any }> {
  const res = await realFetch(`${BASE}/api/auth.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(res.status, 200, `${op}: ${res.status}`);
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], data: await res.json() };
}

const chat = (signal: AbortSignal, file: 'ai' | 'openrouter') => realFetch(`${BASE}/api/${file}.php?op=chat`, {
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
  await portFree(PORT);
  await portFree(AI_PORT);
  await portFree(OR_PORT);
  await startFakes();
  const docs = join(root, 'docs');
  mkdirSync(docs, { recursive: true });
  php = spawn(PHP, [...FLAGS, '-S', `127.0.0.1:${PORT}`, '-t', docs, 'server/dev-router.php'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DESKTOP_DATA_DIR: root, DESKTOP_MODELS_DIR: join(root, 'models'), DESKTOP_AI_TEST_URL: `http://127.0.0.1:${AI_PORT}`, DESKTOP_OR_TEST_URL: `http://127.0.0.1:${OR_PORT}` },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { await realFetch(`${BASE}/storage.json`); up = true; } catch { await wait(100); }
  }
  if (!up) throw new Error('PHP test server did not start');
  const owner = await auth('setup', { name: 'owner', password: PW });
  cookie = owner.cookie;
  uid = owner.data.user.id;
  const saved = await realFetch(`${BASE}/api/ai.php?op=save`, { method: 'POST', headers: { 'X-Desktop-Store': '1', Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: AKEY, model: 'claude-haiku-4-5', cap: '5' }) });
  assert.equal(saved.status, 200, await saved.text());
  const models = await realFetch(`${BASE}/api/openrouter.php?op=models`, { headers: { 'X-Desktop-Store': '1', Cookie: cookie } });
  assert.equal(models.status, 200, await models.text());
  const orSaved = await realFetch(`${BASE}/api/openrouter.php?op=save`, { method: 'POST', headers: { 'X-Desktop-Store': '1', Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: ORKEY, model: 'maker/model-x', cap: '5' }) });
  assert.equal(orSaved.status, 200, await orSaved.text());
});

after(async () => {
  globalThis.fetch = realFetch;
  if (php) await new Promise<void>(r => { php!.once('exit', () => r()); php!.kill(); });
  for (const s of fakes) s.close();
  rmSync(root, { recursive: true, force: true });
});

for (const [file, who, kind] of [['ai', 'Claude', 'cost'], ['openrouter', 'OpenRouter', 'or-cost']] as const) {
  test(`${who}: Stop while the model is still quiet ends the request upstream within seconds, and the stop is booked`, { skip }, async () => {
    const before = readBook(kind);
    quietMs = 20000;
    const stop = new AbortController();
    const asked = chat(stop.signal, file).then(res => res.body?.pipeTo(new WritableStream())).catch(() => null);
    await wait(2500);
    stop.abort();
    await asked;
    const done = () => {
      const now = readBook(kind);
      return last.closedEarly && now.spent > before.spent && Object.keys(now.reserved ?? {}).length === Object.keys(before.reserved ?? {}).length;
    };
    // Well inside the quiet stretch: a relay that notices only at the next words would still be waiting.
    for (let i = 0; i < 80 && !done(); i++) await wait(100);
    assert.ok(last.closedEarly, `the stand-in was not hung up on within 8 seconds of Stop (sent ${last.sent} of ${PARTS} parts)`);
    assert.equal(last.sent, 0, 'no words were sent before the hang-up');
    const after = readBook(kind);
    const entry = after.log.at(-1);
    assert.ok(after.spent > before.spent, `nothing booked for a stopped answer: ${JSON.stringify(entry)}`);
    assert.deepEqual(Object.keys(after.reserved ?? {}), Object.keys(before.reserved ?? {}), 'the set-aside was replaced by the booking');
    assert.match(String(entry.note), /stopped/);
    if (file === 'ai') {
      assert.equal(entry.in, 50, 'the input count Anthropic reported is what is booked');
      assert.ok(entry.est === true && entry.out >= 1, `output estimated: ${JSON.stringify(entry)}`);
    } else {
      // No words and no count: booked at the most it could have cost, as any such stop is.
      assert.match(String(entry.note), /booked at the most it could cost/);
    }
  });

  test(`${who}: an answer with a quiet stretch arrives whole, and the page's reader passes over the empty lines kept up meanwhile`, { skip }, async () => {
    quietMs = 3500;
    let raw: Response | null = null;
    globalThis.fetch = (async (url: string | URL, init: RequestInit = {}) => {
      const { cache: _cache, ...rest } = init;
      const headers = new Headers(rest.headers);
      headers.set('Cookie', cookie);
      const res = await realFetch(new URL(String(url), BASE), { ...rest, headers });
      raw = res.clone();
      return res;
    }) as typeof fetch;
    const lines: Record<string, unknown>[] = [];
    let unreadable = -1;
    try {
      ({ unreadable } = await new ServiceApi('/api/auth.php', file).stream('chat', { messages: [{ role: 'user', content: 'hi' }] }, l => lines.push(l)));
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(unreadable, 0, 'every line the page read was an answer line or passed over');
    assert.equal(lines.filter(l => typeof l.t === 'string').map(l => l.t).join(''), Array.from({ length: PARTS }, (_, i) => `part ${i + 1} `).join(''));
    assert.ok(lines.at(-1)?.done, `the answer ends with done: ${JSON.stringify(lines.at(-1))}`);
    assert.equal(lines.filter(l => l.error).length, 0, JSON.stringify(lines));
    const text = await (raw as unknown as Response).text();
    assert.ok(/^\n/.test(text), `the quiet stretch was kept up with empty lines: ${JSON.stringify(text.slice(0, 80))}`);
  });
}
