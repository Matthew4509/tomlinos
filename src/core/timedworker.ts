// Work that could freeze the page, run in a worker with a time limit. Work running on the page cannot be interrupted;
// a worker can be stopped. One worker, one job at a time: a new job stops the one before it, and on the time limit the
// worker is stopped (a new one starts for the next job). When no worker can be started (the page's security policy does
// not allow it), the job goes to the user's own `inPage` instead, which decides: Light Code's pattern search
// (apps/notepadpro/regexguard.ts) refuses a pattern in plain words, since one could freeze the page, and still searches
// words as typed; Photo Editor's filters (apps/photoedit/filterguard.ts) run in the page, as before the worker.

/** The parts of a Worker the runner uses (a browser Worker, or a stand-in in the tests). */
export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}
/** Starts a worker; throws when none can be started. */
export type Spawn = () => WorkerLike;

/** A job ended because a newer one took its place, or the runner was stopped. */
export class SupersededError extends Error {}

/** A worker's answer: the value, or the words of what went wrong. */
export type WorkAnswer = { ok: true; value: unknown } | { ok: false; error: string };

export interface TimedWorkerOptions<Job> {
  spawn: Spawn;
  /** What a job does when no worker can be started: the work done in the page, or an answer refusing it. */
  inPage(job: Job): WorkAnswer;
  /** The error a job ends with when it runs past its time. */
  tooSlow(): Error;
  /** The error when the worker itself fails. */
  failed(): Error;
  /** Said once (console) when the work runs in the page because no worker could be started. */
  noWorker: string;
}

export class TimedWorker<Job> {
  private worker: WorkerLike | null = null;
  private inPage = false;
  private current: { reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private readonly o: TimedWorkerOptions<Job>;

  constructor(o: TimedWorkerOptions<Job>) {
    this.o = o;
  }

  /** Starts the worker if there is none yet; false when none can be started, so jobs run in the page. */
  hasWorker(): boolean {
    if (!this.worker && !this.inPage) {
      try {
        this.worker = this.o.spawn();
      } catch (error) {
        this.inPage = true;
        console.warn(this.o.noWorker, error);
      }
    }
    return !this.inPage;
  }

  /** Runs `job`, ending it with the tooSlow error after `ms`. A job still running is stopped first. */
  run<T>(job: Job, ms: number): Promise<T> {
    if (this.current) this.stop(new SupersededError('A newer job took its place.'));
    return new Promise<T>((resolve, reject) => {
      if (!this.hasWorker()) {
        const got = this.o.inPage(job);
        return got.ok ? resolve(got.value as T) : reject(new Error(got.error));
      }
      const worker = this.worker!;
      const timer = setTimeout(() => this.stop(this.o.tooSlow()), ms);
      this.current = { reject, timer };
      worker.onmessage = e => {
        clearTimeout(timer);
        this.current = null;
        const got = e.data as WorkAnswer;
        if (got.ok) resolve(got.value as T);
        else reject(new Error(got.error));
      };
      worker.onerror = () => this.stop(this.o.failed());
      worker.postMessage(job);
    });
  }

  /** Ends the job under way (if any) with `why`, and the worker with it (a new one starts for the next job). */
  stop(why: Error = new SupersededError('Stopped.')): void {
    const job = this.current;
    this.current = null;
    if (!job) return;
    this.close();
    clearTimeout(job.timer);
    job.reject(why);
  }

  /** Stops any job and ends the worker (the window closed). */
  close(): void {
    if (this.current) return this.stop();
    this.worker?.terminate();
    this.worker = null;
  }
}
