// Audit round 4 lesser fault L3 (AI4-P1-5), the server half: a Claude answer streams to the page as it is written, so
// Stop ends the request to Anthropic part-way and the rest is not paid for. What a stopped answer cost is booked from
// what came (the input count Anthropic reported, the words received standing in for the output). The same for
// OpenRouter, whose answers were read the same way (in 8 KB lumps: a short answer came all at once at its end).
// Against stand-ins on 127.0.0.1 only: nothing leaves this computer. Needs PHP (PHP_BIN, or php on the PATH).
//   node --test test/audit4-l3-claude-stream.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';

const PORT = 3446;
const AI_PORT = 3447;
const OR_PORT = 3448;
const BASE = `http://127.0.0.1:${PORT}`;
// Stand-in key and password, made at run time: the stand-in only checks that the same value comes back.
const AKEY = ['sk', 'ant', 'api03', randomBytes(24).toString('hex')].join('-');
const ORKEY = ['sk', 'or', 'v1', randomBytes(24).toString('hex')].join('-');
const PW = randomBytes(12).toString('hex');
const root = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'audit4-l3-stream-'));
const FLAGS = [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0'];
const PARTS = 30;
const GAP = 200;
let php: ChildProcess | null = null;
const fakes: Server[] = [];
let cookie = '';
let uid = '';
// What the stand-in managed to send of the last answer, and whether the server hung up on it before the end.
let last = { sent: 0, closedEarly: false, ended: false };

// Sends PARTS pieces GAP ms apart through `piece`, then `finish`; notes in `last` whether the server hung up first.
function slowly(res: import('node:http').ServerResponse, piece: (n: number) => void, finish: () => void): void {
  const state = { sent: 0, closedEarly: false, ended: false };
  last = state;
  const t = setInterval(() => {
    if (state.sent < PARTS) return piece(++state.sent);
    clearInterval(t);
    finish();
    state.ended = true;
    res.end();
  }, GAP);
  res.on('close', () => {
    clearInterval(t);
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
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      slowly(res, n => send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `part ${n} ` } }), () => {
        send('content_block_stop', { index: 0 });
        send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 90 } });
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
      slowly(res, n => data({ choices: [{ delta: { content: `part ${n} ` } }] }), () => {
        data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 90 } });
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
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(res.status, 200, `${op}: ${res.status}`);
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], data: await res.json() };
}

const chat = (signal?: AbortSignal, file: 'ai' | 'openrouter' = 'ai') => fetch(`${BASE}/api/${file}.php?op=chat`, {
  method: 'POST', signal,
  headers: { 'X-Desktop-Store': '1', Cookie: cookie, 'Content-Type': 'application/json' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
});
const book = (kind = 'cost') => join(root, 'accounts', 'ai', `${uid}-${kind}-${new Date().toISOString().slice(0, 7)}.json`);
const readBook = (kind = 'cost') => (existsSync(book(kind)) ? JSON.parse(readFileSync(book(kind), 'utf8')) : { spent: 0, reserved: {}, log: [] });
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
    env: { ...process.env, DESKTOP_DATA_DIR: root, DESKTOP_MODELS_DIR: join(root, 'models'), DESKTOP_AI_TEST_URL: `http://127.0.0.1:${AI_PORT}`, DESKTOP_OR_TEST_URL: `http://127.0.0.1:${OR_PORT}` },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { await fetch(`${BASE}/storage.json`); up = true; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  if (!up) throw new Error('PHP test server did not start');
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

for (const [file, who] of [['ai', 'Claude'], ['openrouter', 'OpenRouter']] as const) {
test(`AI4-P1-5: ${who}: an answer streams: the first words reach the page long before the answer ends`, { skip }, async () => {
  const t0 = Date.now();
  const res = await chat(undefined, file);
  assert.equal(res.status, 200);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  // When the tenth piece came: a reader that waits for 8 KB at a time passes the first piece on (it came with the
  // answer's start) and then holds the rest until the end.
  let tTenth = -1;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
    if (tTenth < 0 && (text.match(/"t":/g) ?? []).length >= 10) tTenth = Date.now() - t0;
  }
  const tAll = Date.now() - t0;
  const lines = text.split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.equal(lines.filter(l => typeof l.t === 'string').length, PARTS);
  assert.ok(lines.at(-1)?.done, `the answer ends with done: ${text.slice(-200)}`);
  assert.ok(tTenth >= 0 && tTenth < tAll - (PARTS * GAP) / 3, `the tenth piece of ${PARTS} came after ${tTenth} ms of ${tAll} ms: the answer was held back until it was complete`);
});

test(`AI4-P1-5: ${who}: Stop ends the request part-way, and what came is booked from the counts sent`, { skip }, async () => {
  const kind = file === 'ai' ? 'cost' : 'or-cost';
  const before = readBook(kind);
  const stop = new AbortController();
  const res = await chat(stop.signal, file);
  assert.equal(res.status, 200);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  while (!/"t":/.test(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
  }
  stop.abort();
  // The server hangs up on Anthropic well before the answer would have ended, and books what came.
  for (let i = 0; i < 100 && !(last.closedEarly && Object.keys(readBook(kind).reserved ?? {}).length === Object.keys(before.reserved ?? {}).length && readBook(kind).spent > before.spent); i++) {
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(last.closedEarly, `the stand-in sent ${last.sent} of ${PARTS} parts and was never hung up on (ended: ${last.ended})`);
  assert.ok(last.sent < PARTS - 5, `the stand-in sent ${last.sent} of ${PARTS} parts before the server hung up`);
  const after = readBook(kind);
  const entry = after.log.at(-1);
  assert.ok(after.spent > before.spent, `nothing booked for a stopped answer: ${JSON.stringify(entry)}`);
  assert.deepEqual(Object.keys(after.reserved ?? {}), Object.keys(before.reserved ?? {}), 'the set-aside was replaced by the booking');
  assert.match(String(entry.note), /stopped/);
  if (file === 'ai') assert.equal(entry.in, 50, 'the input count Anthropic reported is what is booked');
  assert.ok(entry.est === true && entry.out > 0 && entry.out < 8000, `output estimated from the words that came: ${JSON.stringify(entry)}`);
});
}
