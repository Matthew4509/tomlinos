// Light Notes' own undo for a big change (Replace all over many lines). The browser's typing undo takes such a text in
// line by line, which grows with the square of the text's size, so the change goes in at once and is kept here instead.
// Ctrl+Z takes it back in one step while the text is still exactly as the change left it; Ctrl+Y puts it in again.

/** The part of a text that a change replaced: `removed` at `start` became `inserted`. */
export interface Span {
  start: number;
  removed: string;
  inserted: string;
}

/** What to put in the text box: `text` in place of start..end, then select `sel`. */
export interface Patch {
  start: number;
  end: number;
  text: string;
  sel: [number, number];
}

interface Entry {
  /** The whole text in the state this entry leads back from (after the change for undo, before it for redo). */
  text: string;
  span: Span;
  selBefore: [number, number];
  selAfter: [number, number];
}

/** The smallest span that turns `before` into `after` (what is the same at both ends is left out). */
export function spanOf(before: string, after: string): Span {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let tail = 0;
  while (tail < most - start && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  return { start, removed: before.slice(start, before.length - tail), inserted: after.slice(start, after.length - tail) };
}

/** How many line breaks a text holds. */
export function lineBreaks(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

export class TextHistory {
  private undos: Entry[] = [];
  private redos: Entry[] = [];

  /** Each entry holds a whole copy of the text (up to 5 MB), so only the last few big changes can be taken back. */
  private readonly limit: number;
  constructor(limit = 10) {
    this.limit = limit;
  }

  /** A big change was put in: `after` is the whole text now. A new change ends what could be redone. */
  record(after: string, span: Span, selBefore: [number, number], selAfter: [number, number]): void {
    this.undos.push({ text: after, span, selBefore, selAfter });
    if (this.undos.length > this.limit) this.undos.shift();
    this.redos = [];
  }

  /** Something else changed the text (typing, a paste): what was undone here can no longer be redone. */
  dropRedo(): void {
    this.redos = [];
  }

  /**
   * How many letters undo (or redo) would take out and put in for this text, or 0 when it would give no patch (nothing
   * to undo, or the text has changed since). Nothing is taken off the list.
   */
  ready(way: 'undo' | 'redo', current: string): number {
    const list = way === 'undo' ? this.undos : this.redos;
    const top = list[list.length - 1];
    return top && top.text === current ? Math.max(1, top.span.removed.length + top.span.inserted.length) : 0;
  }

  /** The patch that takes the last big change back, if the text is still exactly as that change left it. */
  undo(current: () => string): Patch | null {
    const top = this.undos[this.undos.length - 1];
    if (!top) return null;
    const now = current();
    if (now !== top.text) return null;
    this.undos.pop();
    const { start, removed, inserted } = top.span;
    const end = start + inserted.length;
    this.redos.push({ ...top, text: now.slice(0, start) + removed + now.slice(end) });
    return { start, end, text: removed, sel: top.selBefore };
  }

  /** The patch that puts the last undone big change in again, if the text is still exactly as the undo left it. */
  redo(current: () => string): Patch | null {
    const top = this.redos[this.redos.length - 1];
    if (!top) return null;
    const now = current();
    if (now !== top.text) return null;
    this.redos.pop();
    const { start, removed, inserted } = top.span;
    const end = start + removed.length;
    this.undos.push({ ...top, text: now.slice(0, start) + inserted + now.slice(end) });
    return { start, end, text: inserted, sel: top.selAfter };
  }
}
