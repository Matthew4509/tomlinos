// Photo Editor: a filter runs in a worker (photoedit/filterguard.ts, filterjob.ts), so a blur on a big photo leaves the
// desktop usable and Cancel stops it. The pixels are handed to the worker and back; an answer for settings no longer
// shown, or one that lands after the picture changed, is never used. A Node worker stands in for the browser's here,
// loaded with the same job code.
//   node --test test/photoedit-filter-worker.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { answer, runFilter, type FilterJob } from '../src/apps/photoedit/filterjob.ts';
import { FilterPreview, FilterRunner, SupersededError, type Spawn, type WorkerLike } from '../src/apps/photoedit/filterguard.ts';
import { gaussianBlur, pixelate } from '../src/apps/photoedit/filters.ts';
import { FILTER_TITLES, defaultValues, type FilterKind } from '../src/apps/photoedit/filter-ui.ts';

const JOB = new URL('../src/apps/photoedit/filterjob.ts', import.meta.url).href;
/** A Node worker running filterjob.ts, handing the pixels over both ways as the browser one does. */
const nodeWorker: Spawn = () => {
  const w = new Worker(`const { parentPort, workerData } = require('node:worker_threads');
    const job = import(workerData.url);
    parentPort.on('message', async j => { const got = (await job).answer(j); parentPort.postMessage(got, got.ok ? [got.value.buffer] : []); });`, { eval: true, workerData: { url: JOB } });
  const like: WorkerLike = {
    onmessage: null, onerror: null,
    postMessage: m => w.postMessage(m, [(m as FilterJob).data.buffer as ArrayBuffer]),
    terminate: () => void w.terminate(),
  };
  w.on('message', data => like.onmessage?.({ data }));
  w.on('error', e => like.onerror?.(e));
  w.unref();
  return like;
};

function picture(w: number, h: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i += 4) {
    d[i] = (i * 7) % 256;
    d[i + 1] = (i * 13) % 256;
    d[i + 2] = (i * 3) % 256;
    d[i + 3] = 255;
  }
  return d;
}

test('every filter runs the same as a job as it does called directly', () => {
  const w = 12, h = 9;
  for (const kind of Object.keys(FILTER_TITLES) as FilterKind[]) {
    const v = { ...defaultValues(kind), seed: 7 };
    const job = answer({ kind, values: v, data: picture(w, h), width: w, height: h });
    assert.ok(job.ok, kind);
    const direct = picture(w, h);
    runFilter(kind, { data: direct, width: w, height: h }, v);
    assert.deepEqual([...job.value], [...direct], kind);
  }
  const p = picture(w, h);
  gaussianBlur({ data: p, width: w, height: h }, 3);
  const q = picture(w, h);
  runFilter('gaussian', { data: q, width: w, height: h }, { radius: 3 });
  assert.deepEqual([...q], [...p], 'the job runs filters.ts itself');
});

test('in the worker: the right pixels come back, handed over rather than copied', async () => {
  const runner = new FilterRunner(nodeWorker);
  try {
    const w = 40, h = 30;
    const data = picture(w, h);
    const sent = data;
    const got = await runner.run<Uint8ClampedArray>({ kind: 'pixelate', values: { size: 5 }, data, width: w, height: h }, 10_000);
    assert.equal(sent.byteLength, 0, 'the pixels were handed to the worker, not copied');
    const want = picture(w, h);
    pixelate({ data: want, width: w, height: h }, 5);
    assert.deepEqual([...got], [...want]);
  } finally {
    runner.close();
  }
});

test('Cancel stops a long filter at once; the next one runs in a new worker', async () => {
  const runner = new FilterRunner(nodeWorker);
  try {
    const w = 3000, h = 2000;
    const slow = runner.run({ kind: 'gaussian', values: { radius: 100 }, data: picture(w, h), width: w, height: h }, 60_000);
    await new Promise(r => setTimeout(r, 200));
    const t = Date.now();
    runner.stop();
    await assert.rejects(slow, SupersededError);
    assert.ok(Date.now() - t < 500, 'stopped at once');
    const got = await runner.run<Uint8ClampedArray>({ kind: 'pixelate', values: { size: 2 }, data: picture(4, 4), width: 4, height: 4 }, 10_000);
    assert.equal(got.length, 64);
  } finally {
    runner.close();
  }
});

test('the window’s result: only for the settings asked last, never after the picture changed, and none after Cancel', async () => {
  const runner = new FilterRunner(nodeWorker);
  try {
    const w = 20, h = 20;
    const original = picture(w, h);
    let same = true;
    const preview = new FilterPreview(runner, 'pixelate', original, w, h, () => same);
    // Two quick asks: the first is dropped, the second is the one held.
    const first = preview.request({ size: 2 });
    const second = preview.request({ size: 4 });
    assert.equal(preview.readyFor({ size: 4 }), false, 'not ready while it is worked out');
    assert.equal(await first, false);
    assert.equal(await second, true);
    assert.equal(preview.readyFor({ size: 4 }), true);
    assert.equal(preview.readyFor({ size: 2 }), false, 'a result for other settings is not offered');
    assert.equal(original.byteLength, w * h * 4, 'the window keeps its own copy of the pixels');
    // The picture changes while a filter is being worked out: its answer is not used.
    const late = preview.request({ size: 5 });
    same = false;
    assert.equal(await late, false);
    assert.match(preview.error ?? '', /picture changed/);
    assert.equal(preview.readyFor({ size: 5 }), false);
    // Cancel: nothing is kept, and a job under way is stopped.
    same = true;
    const stopped = preview.request({ size: 3 });
    preview.cancel();
    assert.equal(await stopped, false);
    assert.equal(preview.readyFor({ size: 3 }), false);
  } finally {
    runner.close();
  }
});

test('no worker allowed: the filter still runs (in the page, as before), and says so once', async () => {
  const warn = console.warn;
  let said = 0;
  console.warn = () => void said++;
  const runner = new FilterRunner(() => {
    throw new Error('The page does not allow the filter worker.');
  });
  try {
    const got = await runner.run<Uint8ClampedArray>({ kind: 'pixelate', values: { size: 2 }, data: picture(4, 4), width: 4, height: 4 }, 1000);
    assert.equal(got.length, 64);
    await runner.run({ kind: 'pixelate', values: { size: 2 }, data: picture(4, 4), width: 4, height: 4 }, 1000);
    assert.equal(said, 1);
  } finally {
    console.warn = warn;
    runner.close();
  }
});

test('the worker has its own Trusted Types policy in the page’s security policy, with its reason', () => {
  const spec = JSON.parse(readFileSync('security-headers.json', 'utf8'));
  assert.ok(spec.csp['trusted-types'].includes('tomlinos-filter-worker'));
  assert.ok(spec.csp['trusted-types'].includes('tomlinos-regex-worker'), 'Light Code’s stays as it was');
  assert.ok(spec.csp['trusted-types'].includes('tomlinos-pdf-worker'), 'the PDF Viewer’s stays its own');
  assert.notEqual(spec.why['tomlinos-filter-worker'], spec.why['tomlinos-pdf-worker']);
  assert.match(spec.why['tomlinos-filter-worker'], /filterguard\.ts/);
  assert.match(readFileSync('src/apps/photoedit/filterguard.ts', 'utf8'), /FILTER_WORKER_POLICY = 'tomlinos-filter-worker'/);
});
