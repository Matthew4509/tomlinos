// PDF Viewer: a PDF is opened and its pages drawn in a worker (src/apps/pdf/drawguard.ts, drawjob.ts, drawworker.ts),
// so a file made to take long cannot freeze the desktop: the worker is stopped on its time limit and a new one takes
// the next page. Before, the reader and renderer ran on the page itself, with only a 10 second budget a page.
// The stand-in workers here run the real worker-side code (drawjob.ts) in this process, with stand-in canvases.
//   node --test test/pdf-worker.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PdfError } from '../src/apps/pdf/objects.ts';
import { DrawSide, type DrawAnswer, type DrawJob } from '../src/apps/pdf/drawjob.ts';
import { PdfPages, WORKER_POLICY, type Spawn, type WorkerLike } from '../src/apps/pdf/drawguard.ts';

// ---- Stand-in canvases ----
class Ctx {
  lineWidth = 1; fillStyle = ''; strokeStyle = ''; globalAlpha = 1; font = ''; lineCap = ''; lineJoin = ''; miterLimit = 1; lineDashOffset = 0;
  drawn: unknown[] = [];
  save() {} restore() {} transform() {} scale() {} fill() {} stroke() {} getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; }
  fillText() {} strokeText() {} measureText(t: string) { return { width: 55 * t.length }; } putImageData() {}
  drawImage(source: unknown) { this.drawn.push(source); }
  fillRect() {} rect() {} clip() {} beginPath() {} closePath() {} moveTo() {} lineTo() {} bezierCurveTo() {} setLineDash() {}
}
/** A picture handed back by the worker: knows whether it was let go. */
class Picture {
  closed = false;
  width: number;
  height: number;
  constructor(width: number, height: number) { this.width = width; this.height = height; }
  close() { this.closed = true; }
}
/** The worker's OffscreenCanvas. */
class Offscreen {
  ctx = new Ctx();
  width = 1;
  height = 1;
  constructor(w = 1, h = 1) { this.width = w; this.height = h; }
  getContext() { return this.ctx; }
  transferToImageBitmap() { return new Picture(this.width, this.height); }
}
/** The canvas on the page. */
class PageCanvas {
  ctx = new Ctx();
  width = 300;
  height = 150;
  getContext() { return this.ctx; }
}
const g = globalThis as Record<string, unknown>;
g.ImageData = class { width: number; height: number; data: Uint8ClampedArray; constructor(w: number, h: number) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } };
g.OffscreenCanvas = Offscreen;
/** The page's document, only while a test draws on the page (the worker has none). */
const withDocument = async <T>(fn: () => Promise<T>): Promise<T> => {
  g.document = { createElement: () => new PageCanvas() };
  try {
    return await fn();
  } finally {
    delete g.document;
  }
};

// ---- Test files ----
const enc = (s: string) => new TextEncoder().encode(s);
function pdf(pages: string[]): Uint8Array {
  const objs: Record<number, string> = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 3: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' };
  const kids: string[] = [];
  pages.forEach((content, i) => {
    const id = 10 + i * 2;
    kids.push(`${id} 0 R`);
    objs[id] = `<< /Type /Page /Parent 2 0 R /Contents ${id + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    objs[id + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} /MediaBox [0 0 200 100] >>`;
  let out = '%PDF-1.4\n';
  for (const [id, body] of Object.entries(objs)) out += `${id} 0 obj\n${body}\nendobj\n`;
  return enc(out + 'trailer\n<< /Root 1 0 R >>\n%%EOF\n');
}
const label = (n: number) => `BT /F1 12 Tf 10 50 Td (Page ${n}) Tj ET`;
const THREE = pdf([label(1), label(2), label(3)]);
// 20,000 small squares: the drawing pauses (every 4000 steps) and looks whether it is still wanted.
const BUSY = pdf([Array.from({ length: 20000 }, () => '0 0 1 1 re f').join('\n') + '\n' + label(1), label(2)]);

// ---- Stand-in workers ----
type Hang = (job: DrawJob) => boolean;
/** A worker running the real worker-side code here; `hang` picks jobs it never answers (a loop that never pauses). */
class FakeWorker implements WorkerLike {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  posted: DrawJob[] = [];
  transferred: unknown[] = [];
  private side: DrawSide;
  private hang: Hang;
  constructor(hang: Hang = () => false, canvas = true) {
    this.hang = hang;
    this.side = new DrawSide(() => new Offscreen() as unknown as OffscreenCanvas, (answer: DrawAnswer, transfer: Transferable[] = []) => {
      this.transferred.push(...transfer);
      setImmediate(() => !this.terminated && this.onmessage?.({ data: answer }));
    });
    setImmediate(() => !this.terminated && this.onmessage?.({ data: { kind: 'ready', canvas } }));
  }
  postMessage(job: unknown): void {
    const j = job as DrawJob;
    this.posted.push(j);
    if (this.hang(j)) return;
    setImmediate(() => !this.terminated && void this.side.handle(j));
  }
  terminate(): void {
    this.terminated = true;
  }
}
function workers(hangFirst: Hang = () => false, canvas = true) {
  const made: FakeWorker[] = [];
  const spawn: Spawn = () => {
    const w = new FakeWorker(made.length === 0 ? hangFirst : () => false, canvas);
    made.push(w);
    return w;
  };
  return { made, spawn };
}
const LIMITS = { ready: 2000, open: 2000, draw: 120 };
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
};
const kinds = (w: FakeWorker) => w.posted.map(j => j.kind);

test('a page that never finishes is stopped at its time limit, and the next page still draws in a new worker', async () => {
  const { made, spawn } = workers(job => job.kind === 'draw' && job.page === 0);
  const pages = await PdfPages.open(THREE, spawn, LIMITS);
  assert.equal(pages.inPage, false, 'drawn in the worker');
  assert.equal(pages.pages.length, 3);
  const canvas = new PageCanvas();
  const t0 = Date.now();
  await assert.rejects(pages.draw(pages.pages[0], canvas as unknown as HTMLCanvasElement, 1, () => true), (e: unknown) => e instanceof PdfError && /took too long/.test(e.message));
  assert.ok(Date.now() - t0 < 1500, `stopped at the limit, not later (${Date.now() - t0} ms)`);
  assert.equal(made[0].terminated, true, 'the worker that was stuck was stopped');
  assert.equal(canvas.ctx.drawn.length, 0, 'nothing was drawn for the stopped page');
  const r = await pages.draw(pages.pages[1], canvas as unknown as HTMLCanvasElement, 1, () => true);
  assert.match(r.text, /Page 2/);
  assert.equal(made.length, 2, 'a new worker took the next page');
  assert.deepEqual(kinds(made[1]), ['open', 'draw'], 'it opened the file again first');
  assert.equal(canvas.ctx.drawn.length, 1, 'the next page was drawn on the canvas');
  assert.equal((canvas.ctx.drawn[0] as Picture).closed, true, 'the picture was let go once drawn');
  assert.equal(canvas.width, 200);
  pages.close();
  assert.equal(made[1].terminated, true, 'closing ends the worker');
});

test('opening that runs past its time limit stops the worker and says so', async () => {
  const { made, spawn } = workers(job => job.kind === 'open');
  await assert.rejects(PdfPages.open(THREE, spawn, { ...LIMITS, open: 100 }), (e: unknown) => e instanceof PdfError && /took too long to open/.test(e.message));
  assert.equal(made[0].terminated, true);
});

test('a file that is not a PDF is refused with the reader\'s own words, from the worker', async () => {
  const { made, spawn } = workers();
  await assert.rejects(PdfPages.open(enc('just some text'), spawn, LIMITS), (e: unknown) => e instanceof PdfError && /does not look like a PDF/.test(e.message));
  assert.equal(made[0].terminated, true, 'the worker is ended with the refusal');
});

test('a drawing no longer wanted ends at once, the canvas is left alone, and the worker stops it at its next pause', async () => {
  const { made, spawn } = workers();
  const pages = await PdfPages.open(BUSY, spawn, LIMITS);
  const canvas = new PageCanvas();
  let generation = 1;
  const old = pages.draw(pages.pages[0], canvas as unknown as HTMLCanvasElement, 1, () => generation === 1);
  await new Promise(r => setTimeout(r, 5));
  generation = 2;
  const fresh = pages.draw(pages.pages[1], canvas as unknown as HTMLCanvasElement, 1, () => generation === 2);
  const r = await old;
  assert.equal(r.text, '', 'the old drawing ends with nothing');
  assert.ok(made[0].posted.some(j => j.kind === 'drop'), 'the worker was told to stop it');
  const r2 = await fresh;
  assert.match(r2.text, /Page 2/);
  assert.equal(canvas.ctx.drawn.length, 1, 'only the newer page was drawn on the canvas');
  assert.equal(made.length, 1, 'the same worker went on: one stopped at a pause needs no new one');
  for (const p of made[0].transferred) assert.equal((p as Picture).closed, true, 'every picture handed back was let go');
  pages.close();
});

/** A worker the test answers by hand. */
class HandWorker implements WorkerLike {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  posted: DrawJob[] = [];
  terminated = false;
  postMessage(job: unknown) { this.posted.push(job as DrawJob); }
  terminate() { this.terminated = true; }
  say(data: unknown) { this.onmessage?.({ data }); }
}
const tick = () => new Promise(r => setImmediate(r));

test('an answer for a page no longer wanted, or for another job, is let go and never drawn', async () => {
  const w = new HandWorker();
  const opening = PdfPages.open(THREE, () => w, LIMITS);
  w.say({ kind: 'ready', canvas: true });
  await tick();
  const open = w.posted.at(-1)!;
  assert.equal(open.kind, 'open');
  w.say({ kind: 'done', id: open.id, ok: true, value: [{ box: [0, 0, 200, 100], rotate: 0 }] });
  const pages = await opening;
  const canvas = new PageCanvas();
  let generation = 1;
  const drawing = pages.draw(pages.pages[0], canvas as unknown as HTMLCanvasElement, 1, () => generation === 1);
  await tick();
  const job = w.posted.at(-1)!;
  assert.equal(job.kind, 'draw');
  // An answer to some other job (an earlier one): not this drawing's.
  const stray = new Picture(10, 10);
  w.say({ kind: 'done', id: job.id + 100, ok: true, value: { text: 'stray', note: null, boxes: [], picture: stray } });
  assert.equal(stray.closed, true, 'a stray picture is let go');
  // The page was turned just before the worker answered.
  generation = 2;
  const late = new Picture(200, 100);
  w.say({ kind: 'done', id: job.id, ok: true, value: { text: 'old page', note: null, boxes: [], picture: late } });
  const r = await drawing;
  assert.equal(r.text, '', 'the old page\'s words are not handed on');
  assert.equal(canvas.ctx.drawn.length, 0, 'the canvas was not touched');
  assert.equal(canvas.width, 300);
  assert.equal(late.closed, true, 'the late picture is let go');
  pages.close();
  assert.equal(w.terminated, true);
});

test('Find reads a page\'s words without a picture being made', async () => {
  const { made, spawn } = workers();
  const pages = await PdfPages.open(THREE, spawn, LIMITS);
  const r = await pages.draw(pages.pages[2], null, 0.1, () => true);
  assert.match(r.text, /Page 3/);
  assert.equal(made[0].transferred.length, 0, 'no picture was made');
  pages.close();
});

test('no worker can be started: the file is opened and drawn on the page, as before', async () => {
  await withDocument(() => quiet(async () => {
    const pages = await PdfPages.open(THREE, () => { throw new Error('refused'); }, LIMITS);
    assert.equal(pages.inPage, true);
    const canvas = new PageCanvas();
    const r = await pages.draw(pages.pages[0], canvas as unknown as HTMLCanvasElement, 1, () => true);
    assert.match(r.text, /Page 1/);
    assert.equal(canvas.width, 200, 'drawn straight onto the page\'s canvas');
    pages.close();
  }));
});

test('a worker with no OffscreenCanvas, or one that fails to load, means drawing on the page', async () => {
  await withDocument(() => quiet(async () => {
    const { made, spawn } = workers(() => false, false);
    const pages = await PdfPages.open(THREE, spawn, LIMITS);
    assert.equal(pages.inPage, true);
    assert.equal(made[0].terminated, true, 'the worker that cannot draw is ended');
    const w = new HandWorker();
    const opening = PdfPages.open(THREE, () => w, LIMITS);
    w.onerror?.(new Error('the worker file did not load'));
    assert.equal((await opening).inPage, true);
    assert.equal(w.terminated, true);
  }));
});

test('the worker\'s drawing makes its own scratch canvases: it never reaches for a document', async () => {
  assert.equal(g.document, undefined);
  const sent: DrawAnswer[] = [];
  const side = new DrawSide(() => new Offscreen() as unknown as OffscreenCanvas, a => sent.push(a));
  await side.handle({ kind: 'open', id: 1, bytes: THREE });
  await side.handle({ kind: 'draw', id: 2, page: 0, scale: 2, picture: true });
  const drawn = sent[1] as Extract<DrawAnswer, { ok: true }>;
  assert.equal(drawn.ok, true, JSON.stringify(sent[1]));
  const value = drawn.value as unknown as { text: string; picture: Picture };
  assert.match(value.text, /Page 1/);
  assert.equal(value.picture.width, 400, 'the picture is the page at the scale asked');
  await side.handle({ kind: 'draw', id: 3, page: 9, scale: 1, picture: true });
  assert.equal((sent[2] as { ok: boolean }).ok, false, 'a page not in the file is an error, not a crash');
});

test('the worker starts only through its own Trusted Types policy, listed in the page\'s policy with its reason', () => {
  const headers = JSON.parse(readFileSync('security-headers.json', 'utf8'));
  assert.ok(headers.csp['trusted-types'].includes(WORKER_POLICY), 'the policy name is allowed');
  assert.match(headers.why[WORKER_POLICY], /drawworker\.js/);
  const src = readFileSync('src/apps/pdf/drawguard.ts', 'utf8');
  assert.match(src, /new URL\('\.\/drawworker\.js', import\.meta\.url\)/);
  assert.match(src, /if \(u !== url\) throw/, 'the policy passes that one address and no other');
});

test('the PDF Viewer opens and draws only through the worker side, and ends the worker when its window closes', () => {
  const src = readFileSync('src/apps/pdf.ts', 'utf8');
  // (assert.ok, so a failure names the check rather than printing the whole file)
  assert.ok(!/from '\.\/pdf\/render\.ts'/.test(src), 'the viewer no longer draws on the page itself');
  assert.ok(!/PdfDocument\.open/.test(src), 'nor opens the file on the page itself');
  assert.ok(/PdfPages\.open\(/.test(src), 'it opens the file through PdfPages');
  assert.ok(/app\.signal\.addEventListener\('abort', \(\) => doc\.close\(\)/.test(src), 'closing the window ends the worker');
});
