// Audit round 3 of the AI unit: Chat > Agents' paid AIs (server/api/ai.php, server/api/openrouter.php, lib/claude.php,
// lib/openrouter.php) and the shared request brake (lib/outbound.php rate_take), against stand-ins for Anthropic (3190)
// and OpenRouter (3192) on 127.0.0.1 only: nothing leaves this computer. Each test is named after its finding; a P0 test
// fails until the fault is fixed, a P1 test is marked todo. Needs PHP (PHP_BIN, or php on the PATH).
//   node --test test/audit3-ai.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';

const PORT = 3509;
const AI_PORT = 3190;
const OR_PORT = 3192;
const BASE = `http://127.0.0.1:${PORT}`;
const AKEY = 'sk-ant-api03-audit3-ai-stand-in-key-0000000000000000000000-qrst';
const ORKEY = 'sk-or-v1-audit3-ai-stand-in-key-00000000000000000000000000-uvwx';
// Scratch data goes in the audit's own temp folder when it exists, else the system temp folder.
const TEMP_PARENT = process.env.AUDIT_TMP ?? tmpdir();
const root = mkdtempSync(join(TEMP_PARENT, 'audit3-ai-'));
let php: ChildProcess | null = null;
const servers: Server[] = [];
const who: Record<'owner' | 'sam', { cookie: string; id: string }> = { owner: { cookie: '', id: '' }, sam: { cookie: '', id: '' } };

type AiMode = 'ok' | 'negative-input';
type OrMode = 'ok' | 'negative-tokens-no-cost' | 'huge-cost' | 'ends-mid-answer' | 'ends-before-words';
let aiMode: AiMode = 'ok';
let orMode: OrMode = 'ok';
let aiPosts = 0;
let orPosts = 0;

function startFakes(): Promise<void> {
  const anthropic = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const json = (s: number, o: unknown) => (res.writeHead(s, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)));
      if (req.headers['x-api-key'] !== AKEY) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'bad' } });
      if (req.method === 'GET' && req.url!.startsWith('/v1/models')) return json(200, { data: [{ type: 'model', id: 'claude-haiku-4-5', display_name: 'x', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'claude-haiku-4-5', last_id: 'claude-haiku-4-5' });
      if (req.method === 'POST' && req.url!.startsWith('/v1/messages')) {
        aiPosts++;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        // A provider fault (or a man in the middle on a broken proxy) reporting a count below nothing.
        const input = aiMode === 'negative-input' ? -100000000 : 50;
        send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: input, output_tokens: 1 } } });
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hello' } });
        send('content_block_stop', { index: 0 });
        send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } });
        send('message_stop', {});
        return res.end();
      }
      json(404, { type: 'error', error: { type: 'not_found_error', message: 'no' } });
    });
  });
  const openrouter = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const json = (s: number, o: unknown) => (res.writeHead(s, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)));
      if (req.url === '/api/v1/models') return json(200, { data: [{ id: 'maker/model-x', name: 'Model X', pricing: { prompt: '0.00001', completion: '0.00003' }, context_length: 100000 }] });
      if (req.headers.authorization !== `Bearer ${ORKEY}`) return json(401, { error: { code: 401, message: 'bad key' } });
      if (req.url === '/api/v1/key') return json(200, { data: { label: 'x' } });
      if (req.url === '/api/v1/chat/completions') {
        orPosts++;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const data = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        if (orMode === 'ends-before-words') return res.end(); // read the question, then the stream simply ends
        data({ choices: [{ delta: { content: 'The first half of the answer, ' } }] });
        if (orMode === 'ends-mid-answer') return res.end(); // no finish_reason, no usage, no [DONE]: cut short
        if (orMode === 'negative-tokens-no-cost') data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: -10000000, completion_tokens: 2 } });
        else if (orMode === 'huge-cost') data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 1e13 } });
        else data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.0001 } });
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      json(404, { error: { code: 404, message: 'no' } });
    });
  });
  servers.push(anthropic, openrouter);
  return Promise.all([
    new Promise<void>(r => anthropic.listen(AI_PORT, '127.0.0.1', r)),
    new Promise<void>(r => openrouter.listen(OR_PORT, '127.0.0.1', r)),
  ]).then(() => undefined);
}

async function api(person: 'owner' | 'sam', file: string, op: string, body?: unknown, query: Record<string, string> = {}): Promise<{ status: number; data: any; text: string }> {
  const res = await fetch(`${BASE}/api/${file}.php?${new URLSearchParams({ op, ...query })}`, {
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
const lines = (text: string) => text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return { raw: l }; } });
const ask = (file: 'ai' | 'openrouter', text: string, person: 'owner' | 'sam' = 'owner') => api(person, file, 'chat', { messages: [{ role: 'user', content: text }] });
const accounts = () => join(root, 'accounts');
const month = () => new Date().toISOString().slice(0, 7);

before(async () => {
  if (skip) return;
  await portFree(PORT);
  await portFree(AI_PORT);
  await portFree(OR_PORT);
  await startFakes();
  php = spawn(PHP, [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'out', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: root, DESKTOP_AI_TEST_URL: `http://127.0.0.1:${AI_PORT}`, DESKTOP_OR_TEST_URL: `http://127.0.0.1:${OR_PORT}` },
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { await fetch(`${BASE}/storage.json`); up = true; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  if (!up) throw new Error('PHP test server did not start');
  const owner = await auth('setup', { name: 'owner', password: 'audit3-ai-passphrase-1' });
  who.owner = { cookie: owner.cookie, id: owner.data.user.id };
  const made = await auth('user-create', { name: 'sam', next: 'audit3-ai-passphrase-2', password: 'audit3-ai-passphrase-1', display: 'Sam' }, owner.cookie);
  const sam = await auth('login', { name: 'sam', password: 'audit3-ai-passphrase-2' });
  who.sam = { cookie: sam.cookie, id: made.data.user.id };
  assert.equal((await api('owner', 'ai', 'save', { key: AKEY, model: 'claude-haiku-4-5', cap: '5' })).status, 200);
  assert.equal((await api('owner', 'openrouter', 'save', { key: ORKEY, model: 'maker/model-x', cap: '5' })).status, 200);
});

after(async () => {
  php?.kill();
  for (const s of servers) s.close();
  await new Promise(r => setTimeout(r, 400));
  rmSync(root, { recursive: true, force: true });
});

// ---- Rule 1: spending never passes the cap -------------------------------------------------------------------------

test('AI3 (control): twelve set-asides at once, from twelve processes, never take more than the cap holds', { skip }, async () => {
  // PHP's own test server on Windows answers one request at a time, so a burst through it proves nothing: twelve PHP
  // processes call the real ai_reserve on one data folder at the same moment instead. Haiku 4.5: the most one short
  // question can cost is $0.040201, so a $0.10 limit holds two.
  const dir = mkdtempSync(join(TEMP_PARENT, 'audit3-ai-burst-'));
  const code = `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/claude.php'; echo ai_reserve($argv[1], 'u1', 10, 40201) === null ? 'no' : 'yes';`;
  try {
    const one = () => new Promise<string>(resolve => {
      const p = spawn(PHP, [...extFlags('openssl'), '-d', 'display_errors=0', '-r', code, dir], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      p.stdout!.on('data', c => (out += c));
      p.on('close', () => resolve(out.trim()));
    });
    const got = await Promise.all(Array.from({ length: 12 }, one));
    assert.equal(got.filter(g => g === 'yes').length, 2, `set-asides granted: ${got.join(',')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AI3 (control): a question set aside at 23:59 on the last day still counts against the new month\'s cap, and is booked once', { skip }, () => {
  const dir = mkdtempSync(join(TEMP_PARENT, 'audit3-ai-month-'));
  const code = `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/claude.php';
    $d = $argv[1]; $t1 = gmmktime(23, 59, 30, 11, 30, 2026); $t2 = $t1 + 60; $e = ['model' => 'claude-haiku-4-5', 'in' => 1, 'out' => 1, 'cost' => 40201];
    $r1 = ai_reserve($d, 'u1', 10, 40201, $t1); $r2 = ai_reserve($d, 'u1', 10, 40201, $t2); $r3 = ai_reserve($d, 'u1', 10, 40201, $t2);
    ai_book($d, 'u1', $r1, $e, $t2 + 5); ai_book($d, 'u1', $r2, $e, $t2 + 6);
    echo json_encode(['r' => [$r1 !== null, $r2 !== null, $r3 !== null], 'nov' => count(ai_ledger_read($d, 'u1', '2026-11')['reserved']), 'dec' => ai_ledger_read($d, 'u1', '2026-12')['spent']]);`;
  try {
    const r = spawnSync(PHP, [...extFlags('openssl'), '-d', 'display_errors=0', '-r', code, dir], { encoding: 'utf8' });
    const got = JSON.parse(r.stdout);
    assert.deepEqual(got, { r: [true, true, false], nov: 0, dec: 80402 }, r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AI3-P0-1: a Claude answer whose reported input count is below nothing never lowers the month\'s spending', { skip }, async () => {
  const before = (await api('owner', 'ai', 'settings')).data.spent;
  aiMode = 'negative-input';
  const r = await ask('ai', 'hi');
  aiMode = 'ok';
  assert.equal(r.status, 200);
  const after = (await api('owner', 'ai', 'settings')).data.spent;
  assert.ok(after >= before, `spent went from $${before} to $${after}: the monthly cap was lifted by a figure from the provider`);
});

test('AI3-P0-2: an OpenRouter answer with a token count below nothing and no cost never lowers the month\'s spending', { skip }, async () => {
  const before = (await api('owner', 'openrouter', 'settings')).data.spent;
  orMode = 'negative-tokens-no-cost';
  const r = await ask('openrouter', 'hi');
  orMode = 'ok';
  assert.equal(r.status, 200);
  const after = (await api('owner', 'openrouter', 'settings')).data.spent;
  assert.ok(after >= before, `spent went from $${before} to $${after}: the monthly cap was lifted by a figure from the provider`);
});

test('AI3-P1-1: an absurdly large cost from OpenRouter is booked as large, never wrapped round to nothing or below', { skip }, async () => {
  const before = (await api('owner', 'openrouter', 'settings')).data.spent;
  // The book is put back afterwards: booked as large, it rightly refuses every later question this month.
  const book = join(accounts(), 'ai', `${who.owner.id}-or-cost-${month()}.json`);
  const had = readFileSync(book);
  orMode = 'huge-cost';
  try {
    const r = await ask('openrouter', 'hi');
    assert.equal(r.status, 200);
    const after = (await api('owner', 'openrouter', 'settings')).data.spent;
    assert.ok(after > before, `spent went from $${before} to $${after} after a reported cost of $1e13`);
  } finally {
    orMode = 'ok';
    writeFileSync(book, had);
  }
});

test('CH-P1-2 (variant): an OpenRouter stream that simply ends before any words is not booked at $0', { skip }, async () => {
  orMode = 'ends-before-words';
  const r = await ask('openrouter', 'x'.repeat(20000));
  orMode = 'ok';
  assert.equal(r.status, 200);
  const row = (await api('owner', 'openrouter', 'log')).data.rows[0];
  assert.ok(row.cost > 0.01, `booked $${row.cost} (note: "${row.note}") for a 20,000-letter question the model read`);
});

// ---- Rule 3: a part answer is marked as part -------------------------------------------------------------------------

test('AI3-P1-2: an OpenRouter answer that stops half way (no finish, no count, no [DONE]) is reported as cut short', { skip }, async () => {
  orMode = 'ends-mid-answer';
  const r = await ask('openrouter', 'tell me a story');
  orMode = 'ok';
  assert.equal(r.status, 200);
  const got = lines(r.text);
  const text = got.filter(l => typeof l.t === 'string').map(l => l.t).join('');
  assert.ok(text.length > 0, 'the first half reached the browser');
  const told = got.some(l => typeof l.error === 'string') || got.some(l => l.done && /max_tokens|length|cut|part/i.test(String(l.stop)));
  // The Claude path says "The connection to Anthropic broke off before the answer finished. The part that came is shown."
  assert.ok(told, `the half answer arrives as a finished one: ${JSON.stringify(got.filter(l => l.done || l.error))}`);
});

// ---- Rule 2: keys never come back, never on disk in plain -----------------------------------------------------------

test('AI3 (control): neither key is on the server\'s disk in plain, nor in any answer to the owner or another person', { skip }, async () => {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else {
        const t = readFileSync(p).toString('latin1');
        if (t.includes(AKEY.slice(10, 40)) || t.includes(ORKEY.slice(10, 40))) hits.push(p.slice(root.length));
      }
    }
  };
  walk(root);
  assert.deepEqual(hits, [], 'a key is kept in plain');
  for (const file of ['ai', 'openrouter']) for (const op of ['settings', 'log']) for (const p of ['owner', 'sam'] as const) {
    const r = await api(p, file, op);
    assert.ok(!r.text.includes(AKEY.slice(10, 40)) && !r.text.includes(ORKEY.slice(10, 40)), `${file} ${op} (${p}) leaks a key`);
  }
});

// ---- Damaged and dated-ahead files (finders 2 and 4) ----------------------------------------------------------------

test('AI3-P0-3: a damaged shared request-brake file (accounts/rates.json) does not stop every person\'s Chat, AI and Mail', { skip }, async () => {
  const path = join(accounts(), 'rates.json');
  const kept = readFileSync(path);
  // Cut short, as a full disk or a copy stopped half way leaves it.
  writeFileSync(path, kept.subarray(0, Math.floor(kept.length / 2)));
  try {
    const owner = await ask('ai', 'hi');
    const samSave = await api('sam', 'ai', 'save', { key: '', model: 'claude-haiku-4-5', cap: '3' });
    assert.ok(owner.status === 200 && samSave.status === 200,
      `with one cut-short brake file: the owner's question answered ${owner.status} "${owner.text.slice(0, 120)}", another person's settings save ${samSave.status} "${samSave.text.slice(0, 120)}"`);
  } finally {
    writeFileSync(path, kept);
  }
});

test('AI3-P1-3: brake entries dated ahead (a clock that ran fast once) do not lock a person out for longer than the brake\'s hour', { skip, todo: 'P1' }, async () => {
  const path = join(accounts(), 'rates.json');
  const kept = readFileSync(path);
  const all = JSON.parse(kept.toString('utf8'));
  const ahead = Math.floor(Date.now() / 1000) + 365 * 86400;
  all[`or-save:${who.sam.id}`] = Array.from({ length: 10 }, (_, i) => ahead + i);
  writeFileSync(path, JSON.stringify(all));
  try {
    const r = await api('sam', 'openrouter', 'save', { key: '', model: '', cap: '2' });
    const wait = Number(r.data?.wait ?? 0);
    assert.ok(r.status === 200 || wait <= 3600, `refused ${r.status} with a wait of ${wait} seconds (${Math.round(wait / 86400)} days)`);
  } finally {
    writeFileSync(path, kept);
  }
});

test('AI3-P1-4: a damaged Claude cost book is told in words with a way out, not an empty 500', { skip }, async () => {
  const dir = join(accounts(), 'ai');
  const path = join(dir, `${who.owner.id}-cost-${month()}.json`);
  mkdirSync(dir, { recursive: true });
  const had = existsSync(path) ? readFileSync(path) : null;
  // No earlier copies to fall back on (see the next test), so the book cannot be read at all.
  const copies = [1, 2, 3, 4].map(n => `${path}.${n}`).map(p => ({ p, kept: existsSync(p) ? readFileSync(p) : null }));
  for (const { p } of copies) rmSync(p, { force: true });
  // Cut short (a write that never finished).
  writeFileSync(path, '{"spent":0,"reserved":{},"lo');
  try {
    const s = await api('owner', 'ai', 'settings');
    const q = await ask('ai', 'hi');
    // Refusing to spend is right (the cap cannot be checked); saying nothing is not.
    assert.notEqual(q.status, 200, 'it must not spend with an unreadable cost book');
    assert.ok(s.data && typeof s.data.error === 'string' && q.data && typeof q.data.error === 'string',
      `settings answered ${s.status} "${s.text.slice(0, 80)}", a question ${q.status} "${q.text.slice(0, 80)}"`);
  } finally {
    if (had) writeFileSync(path, had); else rmSync(path, { force: true });
    for (const { p, kept } of copies) if (kept) writeFileSync(p, kept); else rmSync(p, { force: true });
  }
});

test('AI3-P1-4b: a damaged cost book falls back on its newest good copy (book.1 to book.4), never on $0', { skip }, async () => {
  const dir = join(accounts(), 'ai');
  const path = join(dir, `${who.owner.id}-cost-${month()}.json`);
  mkdirSync(dir, { recursive: true });
  const had = existsSync(path) ? readFileSync(path) : null;
  const copies = [1, 2, 3, 4].map(n => `${path}.${n}`).map(p => ({ p, kept: existsSync(p) ? readFileSync(p) : null }));
  // Each save keeps the one before as .1 and moves the older ones down.
  const q0 = await ask('ai', 'hi');
  assert.equal(q0.status, 200, q0.text.slice(0, 120));
  assert.ok(existsSync(`${path}.1`), 'a save keeps the copy before it as .1');
  // The newest copy is damaged too; .2 is good and holds 123 micro-dollars.
  writeFileSync(path, '{"spent":5,"reser');
  writeFileSync(`${path}.1`, '{"spe');
  writeFileSync(`${path}.2`, JSON.stringify({ spent: 123, reserved: {}, log: [] }));
  try {
    const q = await ask('ai', 'hi');
    assert.equal(q.status, 200, `a question with a good copy to fall back on: ${q.status} "${q.text.slice(0, 120)}"`);
    const now = JSON.parse(readFileSync(path, 'utf8'));
    assert.ok(now.spent >= 123, `the book carries on from the good copy (spent ${now.spent}), not from $0`);
  } finally {
    if (had) writeFileSync(path, had); else rmSync(path, { force: true });
    for (const { p, kept } of copies) if (kept) writeFileSync(p, kept); else rmSync(p, { force: true });
  }
});
