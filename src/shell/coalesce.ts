// Reads asked for faster than they finish, shared: while a read of one thing is on its way, every further ask for the
// same thing waits for ONE more read after it, which they all share, instead of each sending a read of its own. An ask
// for another thing (a view that moved on to another folder) starts at once.

/** `load` reads what `current()` names now; the function returned runs it as said above. */
export function coalesced(load: () => Promise<void>, current: () => string): () => Promise<void> {
  let running: { what: string; done: Promise<void> } | null = null;
  let queued: { what: string; done: Promise<void> } | null = null;
  const ask = (): Promise<void> => {
    const what = current();
    if (!running || running.what !== what) {
      const run = { what, done: load() };
      running = run;
      queued = null;
      const clear = () => {
        if (running === run) running = null;
      };
      run.done.then(clear, clear);
      return run.done;
    }
    if (queued?.what !== what) {
      // Once it starts, asks that come after it wait for the next one: they may follow a change it did not see.
      const start = (): Promise<void> => {
        if (queued === next) queued = null;
        return ask();
      };
      const next: { what: string; done: Promise<void> } = { what, done: running.done.then(start, start) };
      queued = next;
    }
    return queued.done;
  };
  return ask;
}
