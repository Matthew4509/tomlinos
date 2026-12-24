// Runs Light Code's pattern work in a worker with a time limit (core/timedworker.ts). A pattern that backtracks for
// ever, like (a+)+$, would freeze the page if run on it, and a running pattern cannot be interrupted; a worker can be
// stopped. On the time limit the worker is stopped (a new one starts for the next job) and the job ends with TooSlowError.
import { SupersededError, TimedWorker, type Spawn, type WorkerLike } from '../../core/timedworker.ts';
import { answer, type JobAnswer, type RegexJob } from './regexjob.ts';

export { SupersededError, type Spawn, type WorkerLike };

export const TOO_SLOW = 'The search pattern takes too long on this text, so the search stopped. A repeat inside a repeat, such as (a+)+, can take for ever: make the pattern simpler.';

export class TooSlowError extends Error {
  constructor() {
    super(TOO_SLOW);
  }
}

export const NO_WORKER = 'Search by pattern cannot be used here: this page does not allow the helper that runs patterns safely, and a pattern run on the page itself could freeze the desktop. Untick the pattern box (regex or regexp) to search for the words as typed.';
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

/** No worker could be started: a pattern job is refused (inPage below), as it could freeze the page. */
class NoWorkerError extends Error {}

/**
 * The work done in the page when no worker can be started: words searched as typed (they cannot backtrack), never a
 * pattern, which is refused with NO_WORKER rather than run where it could freeze the desktop.
 */
function inPage(job: RegexJob): JobAnswer {
  const pattern = job.kind === 'probe' || job.options.regex;
  return pattern ? { ok: false, error: NO_WORKER } : answer(job);
}

const browserWorker: Spawn = () => {
  const url = workerUrl();
  if (url === null) throw new NoWorkerError('The page does not allow the pattern worker.');
  return new Worker(url as string, { type: 'module' }) as unknown as WorkerLike;
};

/** One worker, one job at a time; a new job stops the one before it (its answer is no longer wanted). */
export class RegexRunner extends TimedWorker<RegexJob> {
  constructor(spawn: Spawn = browserWorker) {
    super({
      spawn,
      inPage,
      tooSlow: () => new TooSlowError(),
      failed: () => new Error('The search could not be run.'),
      // No worker (the page's security policy does not list WORKER_POLICY): patterns are refused, words as typed still
      // run in the page.
      noWorker: 'Light Code refuses search patterns: no worker could be started, and a pattern run in the page could freeze it.',
    });
  }
}
