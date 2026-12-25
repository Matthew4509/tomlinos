// Picking rows in a list the way a file list does: a click picks one, Ctrl+click adds or takes one away, Shift+click
// picks the run from the last plain or Ctrl pick (the anchor), Up and Down move the pick (with Shift, the run grows from
// the anchor), Ctrl with Up or Down moves only the keyboard's row and Ctrl+Space adds it or takes it away, Ctrl+A picks
// them all, and a click on empty space picks none. The keyboard stays on the list itself, so the list names the
// keyboard's row (aria-activedescendant) for a screen reader, and the row has the "row-current" look.
//
// `RowPicks` is the model (no page needed: test/p3-g3-g-files.test.ts). `selectableList` hears the presses and keys on a
// list element; the app draws the rows, says which row an element is, and repaints the picked look in `paint` (only the
// look: a row rebuilt between the two clicks of a double-click takes the row from under the second click).
//
// Used by the Recycle Bin. Two other lists could follow: Mail's message list (one message at a time, kept in mail.ts),
// and File Explorer's search hits (explorer/picks.ts, by position, where Ctrl+Shift adds a run and Ctrl with an arrow
// does not toggle; moving them here would change those small rules).
import { on } from '../core/dom.ts';

export interface Mods {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export class RowPicks {
  readonly selected = new Set<string>();
  /** Where a Shift range starts: the last plain or Ctrl pick. */
  anchor: string | null = null;
  /** The row the keyboard is on: moves with every pick, while a Shift range keeps its anchor. */
  cursor: string | null = null;

  private readonly keys: () => readonly string[];

  /** `keys`: the rows' keys in the order shown. */
  constructor(keys: () => readonly string[]) {
    this.keys = keys;
  }

  pick(key: string, mods: Mods): void {
    this.cursor = key;
    const keys = this.keys();
    // An anchor whose row has gone (restored or deleted) starts no run: the click is taken as a plain pick.
    if (mods.shiftKey && this.anchor && keys.includes(this.anchor)) {
      const a = keys.indexOf(this.anchor);
      const b = keys.indexOf(key);
      this.selected.clear();
      for (const k of keys.slice(Math.min(a, b), Math.max(a, b) + 1)) this.selected.add(k);
    } else if (mods.ctrlKey || mods.metaKey) {
      if (!this.selected.delete(key)) this.selected.add(key);
      this.anchor = key;
    } else {
      this.selected.clear();
      this.selected.add(key);
      this.anchor = key;
    }
  }

  /** Moves the keyboard's row only (Ctrl with Up or Down): the picks and the anchor stay. */
  move(key: string): void {
    this.cursor = key;
  }

  /** The key one row down (1) or up (-1) from the cursor, kept inside the list; null when the list is empty. */
  next(step: 1 | -1): string | null {
    const keys = this.keys();
    const at = keys.indexOf((this.cursor ?? this.anchor) as string);
    return keys[Math.max(0, Math.min(keys.length - 1, at + step))] ?? null;
  }

  all(): void {
    for (const k of this.keys()) this.selected.add(k);
  }

  clear(): void {
    this.selected.clear();
  }

  /** Forgets picks whose rows are gone (after the list was read again), and an anchor or cursor on such a row. */
  keep(): void {
    const now = new Set(this.keys());
    for (const k of [...this.selected]) if (!now.has(k)) this.selected.delete(k);
    if (this.anchor !== null && !now.has(this.anchor)) this.anchor = null;
    if (this.cursor !== null && !now.has(this.cursor)) this.cursor = null;
  }
}

export interface SelectableOptions {
  signal: AbortSignal;
  /** The rows' keys in the order shown. */
  keys: () => readonly string[];
  /** The key of the row an element is in; null for empty space. */
  keyOf: (target: EventTarget | null) => string | null;
  /** The row of a key, to scroll into view. */
  rowOf: (key: string) => HTMLElement | null;
  /** Shows what is picked (the rows' look, the buttons, the status line). */
  paint: () => void;
}

export interface SelectableList {
  readonly picks: RowPicks;
  /** A pick made by the app (a right-click on a row not picked), painted and scrolled to like the others. */
  pick(key: string, mods: Mods): void;
  /** Names the keyboard's row on the list again: call it after the rows were made anew. */
  mark(): void;
}

let lists = 0;

/** Hears presses and Up, Down, Ctrl+Space and Ctrl+A on `list`; other keys (Enter, Delete) stay the app's. */
export function selectableList(list: HTMLElement, opts: SelectableOptions): SelectableList {
  const picks = new RowPicks(opts.keys);
  const prefix = `pick-list-${++lists}-row-`;
  let rows = 0;
  let marked: HTMLElement | null = null;
  const mark = () => {
    const row = picks.cursor === null ? null : opts.rowOf(picks.cursor);
    if (marked && marked !== row) marked.classList.remove('row-current');
    marked = row;
    if (!row) {
      list.removeAttribute('aria-activedescendant');
      return;
    }
    if (!row.getAttribute('id')) row.setAttribute('id', prefix + ++rows);
    row.classList.add('row-current');
    list.setAttribute('aria-activedescendant', row.getAttribute('id')!);
  };
  const pick = (key: string, mods: Mods) => {
    picks.pick(key, mods);
    opts.paint();
    mark();
    opts.rowOf(key)?.scrollIntoView({ block: 'nearest' });
  };
  on(list, 'pointerdown', (event: PointerEvent) => {
    if (event.button !== 0) return;
    const key = opts.keyOf(event.target);
    if (key) pick(key, event);
    else {
      picks.clear();
      opts.paint();
    }
  }, opts.signal);
  on(list, 'keydown', (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = picks.next(event.key === 'ArrowDown' ? 1 : -1);
      if (!next) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
        picks.move(next);
        mark();
        opts.rowOf(next)?.scrollIntoView({ block: 'nearest' });
      } else pick(next, event);
    } else if (event.key === ' ' && (event.ctrlKey || event.metaKey) && picks.cursor !== null) {
      event.preventDefault();
      pick(picks.cursor, { ctrlKey: true, metaKey: false, shiftKey: false });
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      picks.all();
      opts.paint();
    }
  }, opts.signal);
  return { picks, pick, mark };
}
