// Opens a PDF and draws its pages in a worker (drawworker.ts, drawjob.ts), so a file made to take long cannot freeze the
// desktop. Work running on the page cannot be interrupted; a worker can be stopped. A job that runs past its time limit
// stops the worker, and a new one (which opens the file again) takes the next job.
// One job at a time, in the order asked, so the job whose time runs out is the one stopped, never another beside it.
// A drawing no longer wanted (a newer page asked for, Find closed, Cancel printing, the window closed) ends at once for
// whoever asked, and the worker is told to drop it at its next pause; the next job waits for that, still under the
// dropped job's own time limit, so a worker that does not pause is stopped as any other.
// Where no worker can be started (the page's policy does not list WORKER_POLICY, a browser with no OffscreenCanvas in
// its workers, or the worker file does not load), the file is opened and drawn on the page as it was before the worker,
// with the renderer's own limits (render.ts: 10 seconds a page). Refusing every PDF there would leave those browsers
// with no PDF Viewer at all, and drawing on the page is no worse than it always was.
import { PdfDocument, PdfError } from './objects.ts';
import { MAX_MS, renderPage, type RenderResult } from './render.ts';
import type { DrawAnswer, DrawJob, Drawn, PageSize } from './drawjob.ts';
import type { Spawn, WorkerLike } from '../../core/timedworker.ts';

export type { Spawn, WorkerLike };

/** A page of the open PDF: its place in the file, its box and its turn. */
export interface PageInfo extends PageSize {
  index: number;
}

/** How long, in milliseconds, the worker has to say it started, to open the file, and to draw one page. */
export interface Limits {
  ready: number;
  open: number;
  draw: number;
}
/**
 * Opening has no deadline of its own in the reader (its size limits keep it finite): a minute is far past what a real
 * file of the largest size the viewer opens takes. A page gets the renderer's own budget, after which it hands back
 * what it drew, and five seconds more for the steps that do not look at the clock (unpacking one large stream, say).
 */
export const LIMITS: Limits = { ready: 10_000, open: 60_000, draw: MAX_MS + 5_000 };
/** How often a drawing under way is asked whether it is still wanted. */
const WATCH_MS = 100;

const TOO_SLOW_OPEN = 'This PDF took too long to open, so it is not shown.';
const TOO_SLOW_PAGE = 'This page took too long to draw, so it is not shown.';
const CANNOT_OPEN = 'This PDF could not be opened.';
const CANNOT_DRAW = 'This page could not be drawn.';
const NO_WORKER = 'The PDF Viewer draws its pages on the page itself: no worker could be started here.';

/** The Trusted Types policy name the page's security policy must list for the worker to start (security-headers.json). */
export const WORKER_POLICY = 'tomlinos-pdf-worker';
type ScriptUrlPolicy = { createScriptURL(url: string): unknown };
type TrustedTypesFactory = { createPolicy(name: string, rules: { createScriptURL(url: string): string }): ScriptUrlPolicy };
let policy: ScriptUrlPolicy | null | undefined;

/**
 * The worker's address as the page lets it be used. The page refuses a plain address for a worker (Trusted Types), so a
 * policy that passes this one address and no other makes it; when the page's policy does not list that name, null
 * (asked once, from the policy the page carries, so a refused attempt never shows as an error in the page).
 */
function workerUrl(): unknown {
  const url = new URL('./drawworker.js', import.meta.url).href;
  const tt = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
  if (!tt) return url;
  if (policy === undefined) {
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
    const listed = !/require-trusted-types-for/.test(csp) || new RegExp(`trusted-types[^;]*\\s${WORKER_POLICY}(\\s|;|$)`).test(csp);
    try {
      policy = listed ? tt.createPolicy(WORKER_POLICY, {
        createScriptURL: (u: string) => {
          if (u !== url) throw new TypeError('Only the PDF Viewer’s worker may start here.');
          return u;
        },
      }) : null;
    } catch {
      policy = null;
    }
  }
  return policy ? policy.createScriptURL(url) : null;
}

const browserWorker: Spawn = () => {
  const url = workerUrl();
  if (url === null) throw new Error('The page does not allow the PDF worker.');
  return new Worker(url as string, { type: 'module' }) as unknown as WorkerLike;
};

type Body = { kind: 'open'; bytes: Uint8Array } | { kind: 'draw'; page: number; scale: number; picture: boolean };
/** What became of a job: its value, its error, or null when it is no longer wanted. */
type Outcome = { value: unknown } | { error: Error } | null;
interface Ask {
  body: Body;
  ms: number;
  tooSlow: string;
  failed: string;
  alive: () => boolean;
  done: boolean;
  settle(outcome: Outcome): void;
}

/** A picture handed back that nobody will draw: let go now rather than when the browser gets round to it. */
function letGo(value: unknown): void {
  (value as Partial<Drawn> | null)?.picture?.close?.();
}

/** The worker side of one open PDF: one worker, one job at a time, each with its time limit. */
class WorkerJobs {
  private worker: WorkerLike | null = null;
  /** The worker in hand has the file open (a new worker opens it again before its first drawing). */
  private opened = false;
  private queue: Ask[] = [];
  private current: { id: number; ask: Ask; worker: WorkerLike; end(outcome: Outcome): void } | null = null;
  private pumping = false;
  private closed = false;
  private nextId = 0;
  private readonly bytes: Uint8Array;
  private readonly spawn: Spawn;
  private readonly limits: Limits;

  constructor(bytes: Uint8Array, spawn: Spawn, limits: Limits) {
    // A copy of the bytes goes to each worker, and a view copies the whole buffer under it: keep only the file's own.
    this.bytes = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    this.spawn = spawn;
    this.limits = limits;
  }

  /** Starts the first worker and waits for it to say it can draw; false when it cannot (the page draws instead). */
  start(): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      let worker: WorkerLike;
      try {
        worker = this.spawn();
      } catch (error) {
        console.warn(NO_WORKER, error);
        return resolve(false);
      }
      this.worker = worker;
      let answered = false;
      const done = (ok: boolean, why?: unknown) => {
        if (answered) return;
        answered = true;
        clearTimeout(timer);
        if (ok) this.attach(worker);
        else {
          this.kill();
          console.warn(NO_WORKER, why);
        }
        resolve(ok);
      };
      const timer = setTimeout(() => done(false, 'The worker did not start in time.'), this.limits.ready);
      worker.onmessage = e => {
        const answer = e.data as DrawAnswer;
        if (answer.kind === 'ready') done(answer.canvas, 'The worker has no OffscreenCanvas to draw on.');
      };
      worker.onerror = error => done(false, error);
    });
  }

  /** Runs `body` in its turn; resolves null when it is no longer wanted (`alive` false, or the PDF closed). */
  run(body: Body, ms: number, tooSlow: string, failed: string, alive: () => boolean): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.queue.push({
        body, ms, tooSlow, failed, alive, done: false,
        settle: outcome => (outcome === null ? resolve(null) : 'error' in outcome ? reject(outcome.error) : resolve(outcome.value)),
      });
      // A newer job often means the one under way is no longer wanted (the page was turned): ask now, not at the next look.
      this.check();
      void this.pump();
    });
  }

  close(): void {
    this.closed = true;
    const current = this.current;
    this.kill();
    current?.end(null);
    for (const ask of this.queue.splice(0)) this.settle(ask, null);
  }

  private settle(ask: Ask, outcome: Outcome): void {
    if (ask.done) {
      if (outcome && 'value' in outcome) letGo(outcome.value);
      return;
    }
    ask.done = true;
    ask.settle(outcome);
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let ask = this.queue.shift(); ask; ask = this.queue.shift()) {
        if (this.closed || !ask.alive()) {
          this.settle(ask, null);
          continue;
        }
        if (ask.body.kind === 'draw' && !this.opened) {
          // A new worker (the last one was stopped): it opens the file again first, under the opening's own limit.
          let opening: Outcome = null;
          await this.exchange({
            body: { kind: 'open', bytes: this.bytes }, ms: this.limits.open, tooSlow: TOO_SLOW_OPEN, failed: CANNOT_OPEN,
            alive: () => !this.closed, done: false, settle: o => (opening = o),
          });
          if (!this.opened) {
            this.settle(ask, opening && 'error' in opening ? opening : null);
            continue;
          }
        }
        await this.exchange(ask);
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Sends one job to the worker and waits for its answer, or for its time limit (which stops the worker). */
  private exchange(ask: Ask): Promise<void> {
    return new Promise<void>(finished => {
      let worker: WorkerLike;
      try {
        worker = this.ensureWorker();
      } catch {
        this.settle(ask, { error: new PdfError(ask.failed) });
        return finished();
      }
      const id = ++this.nextId;
      const end = (outcome: Outcome) => {
        clearTimeout(timer);
        clearInterval(watch);
        if (this.current?.id === id) this.current = null;
        this.settle(ask, outcome);
        finished();
      };
      const timer = setTimeout(() => {
        this.kill();
        end({ error: new PdfError(ask.tooSlow) });
      }, ask.ms);
      const watch = setInterval(() => this.check(), WATCH_MS);
      this.current = { id, ask, worker, end };
      worker.postMessage({ ...ask.body, id } satisfies DrawJob);
    });
  }

  /** The job under way is no longer wanted: whoever asked hears so now, and the worker drops it at its next pause. */
  private check(): void {
    const c = this.current;
    if (!c || c.ask.done || c.ask.alive()) return;
    c.worker.postMessage({ kind: 'drop', id: c.id } satisfies DrawJob);
    this.settle(c.ask, null);
  }

  private ensureWorker(): WorkerLike {
    if (!this.worker) {
      this.worker = this.spawn();
      this.opened = false;
      this.attach(this.worker);
    }
    return this.worker;
  }

  private attach(worker: WorkerLike): void {
    worker.onmessage = e => {
      const answer = e.data as DrawAnswer;
      if (answer.kind !== 'done') return;
      const c = this.current;
      // An answer to a job that is not the one under way (it was dropped, or its worker stopped): nobody wants it.
      if (!c || c.worker !== worker || c.id !== answer.id) {
        if (answer.ok) letGo(answer.value);
        return;
      }
      if (!answer.ok) return c.end({ error: answer.pdf ? new PdfError(answer.error) : new Error(answer.error) });
      if (c.ask.body.kind === 'open') this.opened = true;
      // Checked against the asker once more as the answer comes: the page may have been turned since the last look.
      if (!c.ask.alive()) this.settle(c.ask, null);
      c.end({ value: answer.value });
    };
    worker.onerror = () => {
      const c = this.current;
      if (c?.worker === worker) {
        this.kill();
        c.end({ error: new PdfError(c.ask.failed) });
      } else if (this.worker === worker) this.kill();
    };
  }

  private kill(): void {
    this.worker?.terminate();
    this.worker = null;
    this.opened = false;
  }
}

const nothing = (): RenderResult => ({ text: '', note: null, boxes: [] });

/** One open PDF, drawn in a worker (or, where none can start, on the page). */
export class PdfPages {
  readonly pages: PageInfo[];
  /** True when the pages are drawn on the page itself, because no worker could be started. */
  readonly inPage: boolean;
  private readonly jobs: WorkerJobs | null;
  private readonly doc: PdfDocument | null;
  private readonly drawMs: number;

  private constructor(sizes: PageSize[], jobs: WorkerJobs | null, doc: PdfDocument | null, drawMs: number) {
    this.pages = sizes.map((p, index) => ({ index, box: p.box, rotate: p.rotate }));
    this.jobs = jobs;
    this.doc = doc;
    this.inPage = !!doc;
    this.drawMs = drawMs;
  }

  /** Opens `bytes`: in a worker, or on the page where none can start. A file the reader refuses throws its PdfError. */
  static async open(bytes: Uint8Array, spawn: Spawn = browserWorker, limits: Limits = LIMITS): Promise<PdfPages> {
    const jobs = new WorkerJobs(bytes, spawn, limits);
    if (await jobs.start()) {
      try {
        const sizes = await jobs.run({ kind: 'open', bytes }, limits.open, TOO_SLOW_OPEN, CANNOT_OPEN, () => true);
        if (!sizes) throw new PdfError(CANNOT_OPEN);
        return new PdfPages(sizes as PageSize[], jobs, null, limits.draw);
      } catch (error) {
        jobs.close();
        throw error;
      }
    }
    jobs.close();
    const doc = await PdfDocument.open(bytes);
    return new PdfPages(doc.pages, null, doc, limits.draw);
  }

  /**
   * Draws `page` at `scale` onto `canvas` (none: only its words are wanted, as Find wants them). When `alive` turns
   * false before the drawing is done, it ends with nothing and the canvas is left as it was, as the renderer does.
   * A page that runs past its time limit throws a PdfError saying so.
   */
  async draw(page: PageInfo, canvas: HTMLCanvasElement | null, scale: number, alive: () => boolean): Promise<RenderResult> {
    if (this.doc) {
      const surface = canvas ?? document.createElement('canvas');
      try {
        return await renderPage(this.doc, this.doc.pages[page.index], surface, scale, alive, { textOnly: !canvas });
      } finally {
        if (!canvas) surface.width = surface.height = 0;
      }
    }
    const got = (await this.jobs!.run({ kind: 'draw', page: page.index, scale, picture: !!canvas }, this.drawMs, TOO_SLOW_PAGE, CANNOT_DRAW, alive)) as Drawn | null;
    if (!got) return nothing();
    const { picture, ...result } = got;
    try {
      if (!alive()) return nothing();
      if (canvas && picture) {
        const ctx = canvas.getContext('2d');
        if (!ctx) return { ...result, note: 'The browser would not give this viewer a drawing surface.' };
        canvas.width = picture.width;
        canvas.height = picture.height;
        ctx.drawImage(picture, 0, 0);
      }
      return result;
    } finally {
      picture?.close();
    }
  }

  /** Ends the worker and lets the file go (the window closed). Drawings still asked for end with nothing. */
  close(): void {
    this.jobs?.close();
  }
}
