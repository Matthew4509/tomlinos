// A store whose saves can be held on their way, for tests of what happens while a save is still going: the person types
// in the form, opens another file, presses Send again. hold() makes the next writes wait; waiting() resolves once one
// is waiting; release() lets them all go. Reads are never held. Use it under a FileSystem:
//   const store = new HeldStore(); const fs = new FileSystem(store);
//   store.hold(); const saving = fs.writeText(...); await store.waiting(); ...type...; store.release(); await saving;
import { MemoryStore } from '../src/store/memory-store.ts';
import type { StoreOp } from '../src/store/store.ts';

export class HeldStore extends MemoryStore {
  private holding = false;
  private queued: Array<() => void> = [];
  private watchers: Array<() => void> = [];

  /** The next writes wait until release(). */
  hold(): void {
    this.holding = true;
  }

  /** Resolves once a write is waiting (at once if one already is). */
  waiting(): Promise<void> {
    if (this.queued.length) return Promise.resolve();
    return new Promise(r => void this.watchers.push(r));
  }

  /** Lets every waiting write go, and stops holding; resolves after they have had a turn to finish. */
  async release(): Promise<void> {
    this.holding = false;
    const go = this.queued;
    this.queued = [];
    for (const g of go) g();
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
  }

  override async commit(ops: StoreOp[]): Promise<Record<string, string>> {
    const writes = ops.some(o => o.op !== 'check');
    if (this.holding && writes) {
      await new Promise<void>(go => {
        this.queued.push(go);
        const w = this.watchers;
        this.watchers = [];
        for (const r of w) r();
      });
    }
    return super.commit(ops);
  }
}

/** A save function that waits until released: for code that saves through a callback rather than a store. */
export function heldSave<T>(result: T): { save: () => Promise<T>; started: () => boolean; release: () => Promise<void> } {
  let go = () => {};
  let began = false;
  const gate = new Promise<void>(r => (go = r));
  return {
    save: async () => {
      began = true;
      await gate;
      return result;
    },
    started: () => began,
    release: async () => {
      go();
      for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
    },
  };
}
