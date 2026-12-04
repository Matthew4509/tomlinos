// Light Code's pattern worker: runs one job at a time (regexjob.ts) and sends back its answer. A job that takes too long
// is ended by stopping this worker (regexguard.ts), never by waiting.
import { answer, type RegexJob } from './regexjob.ts';

const scope = self as unknown as { onmessage: ((e: MessageEvent<RegexJob>) => void) | null; postMessage(m: unknown): void };
scope.onmessage = e => scope.postMessage(answer(e.data));
