// Photo Editor's filter worker: runs one filter job at a time (filterjob.ts) and hands the pixels back. Cancel, or a
// newer preview, ends a job by stopping this worker (filterguard.ts), never by waiting.
import { answer, type FilterJob } from './filterjob.ts';

const scope = self as unknown as { onmessage: ((e: MessageEvent<FilterJob>) => void) | null; postMessage(m: unknown, transfer: Transferable[]): void };
scope.onmessage = e => {
  const got = answer(e.data);
  scope.postMessage(got, got.ok ? [got.value.buffer] : []);
};
