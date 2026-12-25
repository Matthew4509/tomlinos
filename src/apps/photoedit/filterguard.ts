// Runs Photo Editor's filters in a worker (core/timedworker.ts), so a blur on a big photo does not freeze the desktop
// and Cancel can stop it: the worker is stopped (a new one starts for the next job). The pixels are handed to the worker
// and back, not copied. The page's security policy must allow the worker by name (FILTER_WORKER_POLICY, in
// security-headers.json), as Light Code's pattern worker is (notepadpro/regexguard.ts, whose policy is its own).
import { SupersededError, TimedWorker, type Spawn, type WorkerLike } from '../../core/timedworker.ts';
import { answer, type FilterJob, type FilterKind, type FilterValues } from './filterjob.ts';

export { SupersededError, type Spawn, type WorkerLike };

/** The Trusted Types policy name the page's security policy must list for the worker to start (security-headers.json). */
export const FILTER_WORKER_POLICY = 'tomlinos-filter-worker';
/** A filter on the biggest picture can take a while; past this it is taken to have failed. */
export const FILTER_LIMIT_MS = 10 * 60_000;
type ScriptUrlPolicy = { createScriptURL(url: string): unknown };
type TrustedTypesFactory = { createPolicy(name: string, rules: { createScriptURL(url: string): string }): ScriptUrlPolicy };
let policy: ScriptUrlPolicy | null | undefined;

/**
 * The worker's address as the page lets it be used: under Trusted Types, through a policy that passes this one address
 * and no other; null when the page's policy does not list that name (asked once, from the policy the page carries, so
 * a refused attempt never shows as an error in the page). The same steps as regexguard.ts, for its own worker.
 */
function workerUrl(): unknown {
  const url = new URL('./filterworker.js', import.meta.url).href;
  const tt = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
  if (!tt) return url;
  if (policy === undefined) {
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
    const listed = !/require-trusted-types-for/.test(csp) || new RegExp(`trusted-types[^;]*\\s${FILTER_WORKER_POLICY}(\\s|;|$)`).test(csp);
    try {
      policy = listed ? tt.createPolicy(FILTER_WORKER_POLICY, {
        createScriptURL: (u: string) => {
          if (u !== url) throw new TypeError('Only Photo Editor’s filter worker may start here.');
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
  if (url === null) throw new Error('The page does not allow the filter worker.');
  const w = new Worker(url as string, { type: 'module' });
  const like: WorkerLike = {
    onmessage: null,
    onerror: null,
    // The pixels are handed over (the copy here is left empty), not copied: a big photo's are hundreds of megabytes.
    postMessage: job => w.postMessage(job, [(job as FilterJob).data.buffer]),
    terminate: () => w.terminate(),
  };
  w.onmessage = e => like.onmessage?.({ data: e.data });
  w.onerror = e => like.onerror?.(e);
  return like;
};

/** One worker, one filter at a time; a new job (or Cancel) stops the one before it. */
export class FilterRunner extends TimedWorker<FilterJob> {
  constructor(spawn: Spawn = browserWorker) {
    super({
      spawn,
      // No worker (the page's security policy does not list FILTER_WORKER_POLICY): the filter runs in the page, as it
      // did before the worker (the window waits for it), rather than not at all.
      inPage: answer,
      tooSlow: () => new Error('The filter took too long on this picture, so it was stopped. Try a smaller selection or a smaller radius.'),
      failed: () => new Error('The filter could not be run.'),
      noWorker: 'Photo Editor runs filters in the page: no worker could be started.',
    });
  }
}

const keyOf = (v: FilterValues) => JSON.stringify(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)));

/**
 * The filter window's result: worked out in the worker for the settings asked last; an answer for older settings, or
 * one that lands after the picture changed (`still` false), is dropped. Apply may use `result` only when readyFor the
 * settings shown.
 */
export class FilterPreview {
  result: Uint8ClampedArray | null = null;
  /** Why the last one did not come (a failure, or the picture changed), in words; null otherwise. */
  error: string | null = null;
  /** The last one failed in a way asking again may mend (the worker failed, ran out of time or of memory); not when
   *  the picture changed, whose answer would be dropped again. */
  mayRetry = false;
  working = false;
  private seq = 0;
  private key = '';

  private readonly runner: FilterRunner;
  private readonly kind: FilterKind;
  private readonly original: Uint8ClampedArray;
  private readonly width: number;
  private readonly height: number;
  private readonly still: () => boolean;

  constructor(runner: FilterRunner, kind: FilterKind, original: Uint8ClampedArray, width: number, height: number, still: () => boolean = () => true) {
    this.runner = runner;
    this.kind = kind;
    this.original = original;
    this.width = width;
    this.height = height;
    this.still = still;
  }

  /** True when the result held is for these settings and nothing is being worked out. */
  readyFor(values: FilterValues): boolean {
    return !this.working && this.result !== null && this.key === keyOf(values);
  }

  /** Works these settings out. True when its result is the one now held; false when a newer one, Cancel, a failure or
   *  a change to the picture took its place (`error` says which of the last two). */
  async request(values: FilterValues): Promise<boolean> {
    const mine = ++this.seq;
    const key = keyOf(values);
    this.working = true;
    this.error = null;
    this.mayRetry = false;
    // The old result is not used again (its settings are not the ones asked for): the pixels it came back in are filled
    // with the original again and handed to the worker for this job, rather than a new copy as big as the part filtered
    // (48 MB for a 4000 x 3000 photo) made for every preview. Only a job stopped part-way loses its pixels with the
    // worker, so the next one makes a new copy.
    const spare = this.result && this.result.length === this.original.length ? this.result : null;
    this.result = null;
    const pixels = spare ?? new Uint8ClampedArray(this.original.length);
    pixels.set(this.original);
    try {
      const data = await this.runner.run<Uint8ClampedArray>({ kind: this.kind, values: { ...values }, data: pixels, width: this.width, height: this.height }, FILTER_LIMIT_MS);
      if (mine !== this.seq) return false;
      this.working = false;
      if (!this.still()) {
        this.error = 'The picture changed while the filter was being worked out, so it is not shown.';
        return false;
      }
      this.result = data;
      this.key = key;
      return true;
    } catch (error) {
      if (mine !== this.seq || error instanceof SupersededError) return false;
      this.working = false;
      this.error = error instanceof Error ? error.message : 'The filter could not be run.';
      this.mayRetry = true;
      return false;
    }
  }

  /** Stops the job under way (the worker with it); nothing it worked out is kept. */
  cancel(): void {
    this.seq++;
    this.working = false;
    this.runner.stop();
  }
}
