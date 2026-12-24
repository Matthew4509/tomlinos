// Audit round 4 lesser fault L3, the page half (src/net/service.ts stream, src/apps/assistant/claude.ts askClaude):
// AI4-P1-6, a streamed answer that ends with no "done" and no error is told as cut off, never taken for a whole answer;
// AI4-P1-7, a line that cannot be read (a server fault's web page) neither throws away the words that came nor shows
// the browser's raw parse error words; it is passed over, and the answer is told as cut off.
//   node --test test/audit4-l3-stream-cut.test.ts
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ServiceApi } from '../src/net/service.ts';
import { askClaude } from '../src/apps/assistant/claude.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The server's answer as the given pieces of text, one after another; `breakAfter` makes the connection fail then. */
function streamed(pieces: string[], breakAfter = false): void {
  globalThis.fetch = (async () => {
    const enc = new TextEncoder();
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctl) {
        if (i < pieces.length) ctl.enqueue(enc.encode(pieces[i++]));
        else if (breakAfter) ctl.error(new TypeError('network error'));
        else ctl.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
  }) as typeof fetch;
}

const api = () => new ServiceApi('/api/auth.php', 'ai');
const ask = () => askClaude(api(), [{ role: 'user', content: 'hi' }], () => {}, new AbortController().signal);
const DONE = '{"done":true,"model":"m","in":1,"out":2,"cost":0.01,"stop":"end_turn","spent":0.01,"cap":5}\n';

test('control: a whole answer ends with done and no error', async () => {
  streamed(['{"t":"Hello "}\n', '{"t":"there."}\n', DONE]);
  const r = await ask();
  assert.equal(r.text, 'Hello there.');
  assert.ok(r.done);
  assert.equal(r.error, null);
});

test('AI4-P1-6: an answer that simply ends with no done and no error is told as cut off, its words kept', async () => {
  streamed(['{"t":"The first half of the answer, "}\n']);
  const r = await ask();
  assert.equal(r.text, 'The first half of the answer, ');
  assert.equal(r.done, null);
  assert.ok(r.error && /broke off|cut off|before it finished/i.test(r.error), `told as: ${r.error}`);
});

test('AI4-P1-7: a line that cannot be read keeps the words that came, and no raw parse error is shown', async () => {
  streamed(['{"t":"Some words "}\n', '<br /><b>Fatal error</b>: Allowed memory size exhausted in ai.php<br />\n']);
  const r = await ask();
  assert.equal(r.text, 'Some words ');
  assert.ok(r.error, 'told as cut off');
  assert.doesNotMatch(r.error!, /Unexpected token|is not valid JSON|JSON\.parse/, `the browser's own words shown: ${r.error}`);
  assert.match(r.error!, /could not be read|broke off/i);
});

test('AI4-P1-7: a bad line between good ones is passed over: the words after it still come, and done still counts', async () => {
  streamed(['{"t":"one "}\n{"t":"tw', 'o "}\n', 'Warning: something\n', '{"t":"three"}\n', DONE]);
  const r = await ask();
  assert.equal(r.text, 'one two three');
  assert.ok(r.done);
  assert.equal(r.error, null);
});

test('AI4-P1-7 (sibling): the connection failing after some words keeps them and says it broke off', async () => {
  streamed(['{"t":"Kept words"}\n'], true);
  const r = await ask();
  assert.equal(r.text, 'Kept words');
  assert.ok(r.error && /broke off/i.test(r.error), `told as: ${r.error}`);
});

test('control: the connection failing before any words still throws (the question goes back in the box)', async () => {
  streamed([], true);
  await assert.rejects(ask());
});

test('control: Stop (an abort) still ends the read as an AbortError, the words so far left to the page', async () => {
  streamed(['{"t":"a"}\n']);
  const stop = new AbortController();
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(ctl) {
        ctl.enqueue(new TextEncoder().encode('{"t":"a"}\n'));
        init.signal!.addEventListener('abort', () => ctl.error(new DOMException('stopped', 'AbortError')));
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
  }) as typeof fetch;
  let seen = '';
  const p = askClaude(api(), [{ role: 'user', content: 'hi' }], t => { seen = t; stop.abort(); }, stop.signal);
  await assert.rejects(p, { name: 'AbortError' });
  assert.equal(seen, 'a');
});
