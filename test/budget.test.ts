// The shared work budget (src/core/budget.ts) and the time-limited worker (src/core/timedworker.ts), and the PDF reader
// giving the page a turn while it reads a big file (so clicks and keys are answered during the read).
// No browser needed. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Budget, BudgetSpent } from '../src/core/budget.ts';
import { SupersededError, TimedWorker, type WorkerLike } from '../src/core/timedworker.ts';
import { PdfDocument } from '../src/apps/pdf/objects.ts';

test('a budget counts against each limit, keeps the first note, and runs out at its deadline', () => {
  let now = 1000;
  const b = new Budget(500, () => now);
  assert.equal(b.count('ops', 3, 'too many ops'), 1);
  b.count('ops', 3, 'too many ops');
  b.count('ops', 3, 'too many ops');
  assert.throws(() => b.count('ops', 3, 'too many ops'), (e: unknown) => e instanceof BudgetSpent && e.note === 'too many ops');
  assert.equal(b.note, 'too many ops');
  assert.throws(() => b.count('letters', 0, 'too many letters'), BudgetSpent);
  assert.equal(b.note, 'too many ops', 'the first limit that ran out is the one said');
  b.reset('ops');
  assert.equal(b.used('ops'), 0);
  b.time('too slow');
  now += 501;
  assert.throws(() => b.time('too slow'), BudgetSpent);
  assert.equal(b.elapsed(), 501);
});

test('breathe waits a turn only once enough time has gone by', async () => {
  let now = 0;
  const b = new Budget(Infinity, () => now);
  let turned = false;
  setTimeout(() => (turned = true), 0);
  await b.breathe();
  assert.equal(turned, false, 'waited a turn before any time went by');
  now = 60;
  await b.breathe();
  assert.equal(turned, true, 'did not give the page a turn after 60 ms');
});

/** A stand-in worker the test answers by hand. */
function fakeWorker() {
  const made: Array<WorkerLike & { jobs: unknown[]; ended: boolean }> = [];
  const spawn = () => {
    const w = { jobs: [] as unknown[], ended: false, onmessage: null, onerror: null, postMessage(m: unknown) { this.jobs.push(m); }, terminate() { this.ended = true; } } as WorkerLike & { jobs: unknown[]; ended: boolean };
    made.push(w);
    return w;
  };
  return { made, spawn };
}
const options = (spawn: () => WorkerLike) => ({
  spawn,
  inPage: (job: number) => ({ ok: true as const, value: job * 2 }),
  tooSlow: () => new Error('too slow'),
  failed: () => new Error('failed'),
  noWorker: 'no worker',
});

test('a timed worker answers, stops a job past its time with a new worker for the next, and a newer job replaces an older', async () => {
  const f = fakeWorker();
  const runner = new TimedWorker<number>(options(f.spawn));
  const first = runner.run<number>(1, 1000);
  f.made[0].onmessage!({ data: { ok: true, value: 42 } });
  assert.equal(await first, 42);
  const slow = runner.run<number>(2, 5);
  await assert.rejects(slow, /too slow/);
  assert.equal(f.made[0].ended, true, 'the stuck worker was not stopped');
  const old = runner.run<number>(3, 1000);
  const newer = runner.run<number>(4, 1000);
  await assert.rejects(old, SupersededError);
  f.made[f.made.length - 1].onmessage!({ data: { ok: false, error: 'bad pattern' } });
  await assert.rejects(newer, /bad pattern/);
  runner.close();
});

test('with no worker allowed, the job runs in the page', async () => {
  const runner = new TimedWorker<number>({ ...options(() => { throw new Error('refused'); }), noWorker: 'no worker (test)' });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await runner.run<number>(21, 1000), 42);
    assert.equal(runner.hasWorker(), false);
  } finally {
    console.warn = warn;
  }
});

test('reading a PDF with very many objects gives the page turns, so it answers clicks during the read', async () => {
  const parts = ['%PDF-1.4\n'];
  for (let i = 1; i <= 60000; i++) parts.push(`${i + 10} 0 obj\n<< /N ${i} /Filler (${'x'.repeat(40)}) >>\nendobj\n`);
  parts.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
  const bytes = new TextEncoder().encode(parts.join(''));
  let turns = 0;
  let reading = true;
  const tick = () => {
    if (!reading) return;
    turns++;
    setTimeout(tick, 0);
  };
  setTimeout(tick, 0);
  const doc = await PdfDocument.open(bytes);
  reading = false;
  assert.equal(doc.pages.length, 1);
  assert.ok(turns > 0, 'the page never had a turn while the file was read');
});
