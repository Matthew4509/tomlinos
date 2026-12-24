// Which of File Explorer's search results are chosen, by their place in the list, chosen as in a folder: a click
// chooses one, Ctrl+click adds or takes one away, Shift+click (and Shift+arrow) chooses the run from the last plain
// choice. Kept apart from the window so it can be tested without a browser.

export class Picks {
  private chosen = new Set<number>();
  /** Where a Shift run starts: the last row chosen without Shift. */
  private anchor = -1;
  /** The row the keyboard is on (-1: none yet). */
  at = -1;

  click(i: number, how: { ctrl?: boolean; shift?: boolean } = {}): void {
    if (how.shift && this.anchor >= 0) {
      if (!how.ctrl) this.chosen.clear();
      const [a, b] = this.anchor < i ? [this.anchor, i] : [i, this.anchor];
      for (let k = a; k <= b; k++) this.chosen.add(k);
    } else if (how.ctrl) {
      if (!this.chosen.delete(i)) this.chosen.add(i);
      this.anchor = i;
    } else {
      this.chosen.clear();
      this.chosen.add(i);
      this.anchor = i;
    }
    this.at = i;
  }

  /** An arrow key: one row up or down (of `count`), chosen alone, or with Shift the run made longer. */
  move(step: 1 | -1, count: number, shift = false): void {
    if (!count) return;
    const next = this.at < 0 ? 0 : Math.max(0, Math.min(count - 1, this.at + step));
    this.click(next, { shift });
  }

  /** A right-click: a row not chosen becomes the only one; on one already chosen, the others stay with it. */
  menuOn(i: number): void {
    if (!this.chosen.has(i)) this.click(i);
    this.at = i;
  }

  all(count: number): void {
    this.chosen = new Set(Array.from({ length: count }, (_, i) => i));
    if (this.at < 0 && count) this.at = 0;
  }

  clear(): void {
    this.chosen.clear();
    this.anchor = -1;
    this.at = -1;
  }

  has(i: number): boolean {
    return this.chosen.has(i);
  }

  /** The chosen rows, in list order. */
  list(): number[] {
    return [...this.chosen].sort((a, b) => a - b);
  }
}
