// A reader's work budget: counts with their limits, a deadline, and the "only part is shown" note a reader ends with
// when one runs out. The limits themselves stay with each format (they are what that format's files need); this is the
// shared clock and bookkeeping, so a new reader does not invent its own. Used by the PDF reader and page drawing.
//
//   const budget = new Budget(10_000);
//   budget.count('ops', 2_500_000, 'This page is very complicated, so only the first part is shown.');
//   budget.time('This page took too long to draw, so only part of it is shown.');  // every so often
//   await budget.breathe();  // in async work: lets the page answer clicks and keys now and then
//
// A spent budget throws BudgetSpent carrying the note; the reader catches it, keeps what it has, and shows the note.

/** Thrown when a count passes its limit or the deadline passes. `note` says, in plain words, what was left out. */
export class BudgetSpent extends Error {
  readonly note: string;
  constructor(note: string) {
    super(note);
    this.name = 'BudgetSpent';
    this.note = note;
  }
}

/** How long async work runs before it gives the page a turn (so clicks and keys are answered). */
export const BREATHE_MS = 50;

export class Budget {
  /** The note of the limit that ran out, or null while there is budget left. */
  note: string | null = null;
  private readonly started: number;
  private readonly counts = new Map<string, number>();
  private lastBreath: number;
  private readonly now: () => number;

  /** The deadline, in milliseconds from when the work started (Infinity: none). */
  readonly ms: number;

  /** `ms`: the deadline from now (Infinity: none). `now`: the clock (the tests pass their own). */
  constructor(ms: number = Infinity, now: () => number = () => Date.now()) {
    this.ms = ms;
    this.now = now;
    this.started = now();
    this.lastBreath = this.started;
  }

  /** Milliseconds since the work started. */
  elapsed(): number {
    return this.now() - this.started;
  }

  /** How far `name` has counted. */
  used(name: string): number {
    return this.counts.get(name) ?? 0;
  }

  /** Counts `by` more of `name`; past `max`, the budget is spent with `note`. Returns the new count. */
  count(name: string, max: number, note: string, by = 1): number {
    const n = (this.counts.get(name) ?? 0) + by;
    this.counts.set(name, n);
    if (n > max) this.spend(note);
    return n;
  }

  /** Starts `name` again from nothing (a count that is per item, such as operands in a row). */
  reset(name: string): void {
    this.counts.delete(name);
  }

  /** Past the deadline, the budget is spent with `note`. Cheap: call it every so many steps, not on every one. */
  time(note: string): void {
    if (this.now() - this.started > this.ms) this.spend(note);
  }

  /** Ends the work now with `note` (the first note given is the one kept). */
  spend(note: string): never {
    this.note ??= note;
    throw new BudgetSpent(note);
  }

  /** In async work: once BREATHE_MS has gone by since the last turn, waits one turn of the page's event loop. */
  async breathe(): Promise<void> {
    const t = this.now();
    if (t - this.lastBreath < BREATHE_MS) return;
    await new Promise(r => setTimeout(r, 0));
    this.lastBreath = this.now();
  }
}
