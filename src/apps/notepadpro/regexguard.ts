// Runs Light Code's pattern work in a worker with a time limit. A pattern that backtracks for ever, like (a+)+$, would
// freeze the page if run on it, and a running pattern cannot be interrupted; a worker can be stopped. On the time limit
// the worker is stopped (a new one starts for the next job) and the job ends with TooSlowError.
import { answer, type JobAnswer, type RegexJob } from './regexjob.ts';

export const TOO_SLOW = 'The search pattern takes too long on this text, so the search stopped. A repeat inside a repeat, such as (a+)+, can take for ever: make the pattern simpler.';

export class TooSlowError extends Error {
  constructor() {
    super(TOO_SLOW);
  }
}
/** A job ended because a newer one took its place. */
export class SupersededError extends Error {}

/** The parts of a Worker the runner uses (a browser Worker, or a stand-in in the tests). */
export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}
export type Spawn = () => WorkerLike;

/** The Trusted Types policy name the page's security policy must list for the worker to start (security-headers.json). */
export const WORKER_POLICY = 'tomlinos-regex-worker';
type ScriptUrlPolicy = { createScriptURL(url: string): unknown };
type TrustedTypesFactory = { createPolicy(name: string, rules: { createScriptURL(url: string): string }): ScriptUrlPolicy };
let policy: ScriptUrlPolicy | null | undefined;

/**
 * The worker's address as the page lets it be used. The page refuses a plain address for a worker (Trusted Types), so a
 * policy that passes this one address and no other makes it; when the page's policy does not list that name, null
 * (asked once, from the policy the page carries, so a refused attempt never shows as an error in the page).
 */
function workerUrl(): unknown {
  const url = new URL('./regexworker.js', import.meta.url).href;
  const tt = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
  if (!tt) return url;
  if (policy === undefined) {
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
    const listed = !/require-trusted-types-for/.test(csp) || new RegExp(`trusted-types[^;]*\\s${WORKER_POLICY}(\\s|;|$)`).test(csp);
    try {
      policy = listed ? tt.createPolicy(WORKER_POLICY, {
        createScriptURL: (u: string) => {
          if (u !== url) throw new TypeError('Only Light Code’s pattern worker may start here.');
          return u;
        },
      }) : null;
    } catch {
      policy = null;
    }
  }
  return policy ? policy.createScriptURL(url) : null;
}

/** No worker could be started: the job runs in the page as before (it can freeze on a pattern that backtracks for ever). */
class NoWorkerError extends Error {}

const browserWorker: Spawn = () => {
  const url = workerUrl();
  if (url === null) throw new NoWorkerError('The page does not allow the pattern worker.');
  return new Worker(url as string, { type: 'module' }) as unknown as WorkerLike;
};

/** One worker, one job at a time; a new job stops the one before it (its answer is no longer wanted). */
export class RegexRunner {
  private worker: WorkerLike | null = null;
  private inPage = false;
  private current: { reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;

  private readonly spawn: Spawn;

  constructor(spawn: Spawn = browserWorker) {
    this.spawn = spawn;
  }

  /** Starts the worker if there is none yet; false when none can be started, so jobs run in the page. */
  hasWorker(): boolean {
    if (!this.worker && !this.inPage) {
      try {
        this.worker = this.spawn();
      } catch (error) {
        // No worker (the page's security policy does not list WORKER_POLICY): the work is done in the page, as it was
        // before the worker, rather than not at all.
        this.inPage = true;
        console.warn('Light Code runs search patterns in the page: no worker could be started.', error);
      }
    }
    return !this.inPage;
  }

  run<T>(job: RegexJob, ms: number): Promise<T> {
    if (this.current) this.stop(new SupersededError('A newer search took its place.'));
    return new Promise<T>((resolve, reject) => {
      if (!this.hasWorker()) {
        const got = answer(job);
        return got.ok ? resolve(got.value as T) : reject(new Error(got.error));
      }
      const worker = this.worker!;
      const timer = setTimeout(() => this.stop(new TooSlowError()), ms);
      this.current = { reject, timer };
      worker.onmessage = e => {
        clearTimeout(timer);
        this.current = null;
        const got = e.data as JobAnswer;
        if (got.ok) resolve(got.value as T);
        else reject(new Error(got.error));
      };
      worker.onerror = () => this.stop(new Error('The search could not be run.'));
      worker.postMessage(job);
    });
  }

  /** Ends the job under way (if any) with `why`, and the worker with it (a new one starts for the next job). */
  stop(why: Error = new SupersededError('Stopped.')): void {
    const job = this.current;
    this.current = null;
    if (job) this.close();
    if (job) {
      clearTimeout(job.timer);
      job.reject(why);
    }
  }

  /** Stops any job and ends the worker (the window closed). */
  close(): void {
    if (this.current) return this.stop();
    this.worker?.terminate();
    this.worker = null;
  }
}
