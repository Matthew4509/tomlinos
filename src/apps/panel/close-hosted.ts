// Closing an app the Panel runs in one of its sections, as the shell closes an ordinary window: an app with a save of
// its own is asked Save / Close without saving / Keep it open; one with a close check of its own runs it; one with
// unsaved work and neither is asked Close without saving / Keep it open. Light Code registers a save but no close
// check, so without this its File > Close window dropped unsaved tabs and their recovery copies.

export type HostedAnswer = 'save' | 'discard' | 'keep';

export interface HostedClose {
  title: string;
  /** Read again after a save: typed while the save was on its way, the work is not saved yet. */
  dirty: boolean;
  guard: (() => boolean | Promise<boolean>) | null;
  save: (() => Promise<boolean>) | null;
  prepare: (() => void) | null;
}

/** True when the hosted app may close now (saved, left on purpose, or nothing unsaved). */
export async function mayCloseHosted(entry: HostedClose, ask: (title: string, canSave: boolean) => Promise<HostedAnswer>): Promise<boolean> {
  entry.prepare?.();
  if (entry.dirty && entry.save) {
    const answer = await ask(entry.title, true);
    if (answer === 'keep') return false;
    if (answer === 'save') {
      if (!(await entry.save())) return false;
      if (entry.dirty) return false;
      if (entry.guard && !(await entry.guard())) return false;
    }
    return true;
  }
  if (entry.guard) return entry.guard();
  if (entry.dirty) return (await ask(entry.title, false)) === 'discard';
  return true;
}
