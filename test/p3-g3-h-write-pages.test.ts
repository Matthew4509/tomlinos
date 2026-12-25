// Write lays out its pages again from the first block that changed (T-write-4): the blocks above it are taken as the
// last measuring left them, and the page breaks must be the ones a whole measuring finds. What decides which blocks
// are taken (reusableBlocks, blocksToReuse), and that the breaks from those blocks plus the rest measured afresh are
// the breaks of a whole measuring, over many made-up documents; and why a document with footnotes is measured whole.
// (The measuring itself reads the page, so it is checked in the browser suites with Write, not here.)
// Run: node --test test/p3-g3-h-write-pages.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paginate, type Geometry, type Unit } from '../src/apps/write/layout.ts';
import { blocksToReuse, measureCache, reusableBlocks, splitToFit, type MeasureCache, type Measured } from '../src/apps/write/measure.ts';
import type { PMNode } from '../src/apps/write/prosemirror-types.ts';

const node = () => ({}) as PMNode;
/** A unit with the height of the footnote on its line (measure() gives the units their footnotes after splitting). */
type M = Measured & { fn?: number };

test('the blocks taken as they were: the same nodes, up to the first that changed', () => {
  const a = [node(), node(), node(), node()];
  const ends = [10, 20, 30, 40];
  assert.equal(reusableBlocks(a, a, ends, [], []), 4, 'nothing changed: all of them');
  assert.equal(reusableBlocks(a, [a[0], a[1], node(), a[3]], ends, [], []), 2, 'the third changed');
  assert.equal(reusableBlocks(a, a.slice(0, 2), ends, [], []), 2, 'blocks taken out at the end');
  assert.equal(reusableBlocks(a.slice(0, 2), a, ends, [], []), 2, 'blocks added at the end');
  assert.equal(reusableBlocks([], a, ends, [], []), 0, 'nothing measured yet');
});

test('the blocks taken as they were end at or before the first space before a page that is not as it was', () => {
  const a = [node(), node(), node(), node()];
  const ends = [10, 20, 30, 40];
  const then = [{ pos: 11, height: 50 }, { pos: 31, height: 20 }];
  assert.equal(reusableBlocks(a, a, ends, then, then), 4, 'the same spaces');
  assert.equal(reusableBlocks(a, a, ends, then, [{ pos: 11, height: 50 }, { pos: 31, height: 21 }]), 3, 'a space in the fourth block changed height');
  assert.equal(reusableBlocks(a, a, ends, then, [{ pos: 11, height: 50 }]), 3, 'a space in the fourth block went');
  assert.equal(reusableBlocks(a, a, ends, then, [{ pos: 11, height: 50 }, { pos: 20, height: 9 }, { pos: 31, height: 20 }]), 2, 'a new space before the third block: the second ends there and is taken');
  assert.equal(reusableBlocks(a, a, ends, then, [{ pos: 5, height: 1 }, ...then]), 0, 'a new space in the first block');
  assert.equal(reusableBlocks(a, a, ends, [...then].reverse(), then), 4, 'the order the spaces are listed in does not matter');
});

/**
 * A made-up document: paragraphs of lines (each paragraph its own line height), and now and then a page break. A
 * paragraph with a footnote (`note`: its height at the foot of the page, on its first line) is measured line by line.
 */
type Block = { lines: number; h: number; note?: number } | { pageBreak: true };

/** Its units as the page would measure them with no spaces shown: each paragraph whole, its lines on asking. */
function measureFrom(blocks: Block[], from: number, g: Geometry): { units: M[]; blockOf: number[] } {
  let y = g.top;
  const units: M[] = [];
  const blockOf: number[] = [];
  blocks.forEach((b, i) => {
    const top = y;
    if ('pageBreak' in b) {
      y += 12;
      if (i >= from) {
        units.push({ unit: { top, height: 12, spacer: 0, breakAfter: true }, place: () => ({ kind: 'at', pos: i * 1000 }) });
        blockOf.push(i);
      }
      return;
    }
    y += b.lines * b.h;
    if (i < from) return;
    const lines = (): M[] => Array.from({ length: b.lines }, (_, k) => ({ unit: { top: top + k * b.h, height: b.h, spacer: 0 }, place: () => ({ kind: 'at', pos: i * 1000 + k }), ...(k === 0 && b.note ? { fn: b.note } : {}) }));
    if (b.note) {
      for (const line of lines()) {
        units.push(line);
        blockOf.push(i);
      }
      return;
    }
    units.push({ unit: { top, height: b.lines * b.h, spacer: 0 }, place: () => ({ kind: 'at', pos: i * 1000 }), lines });
    blockOf.push(i);
  });
  return { units, blockOf };
}

/** The spaces before pages, by where they go, as measure() works them out from the units. */
function spacesOf(units: M[], g: Geometry): string[] {
  const pages = paginate(units.map(m => ({ ...m.unit, notes: m.fn })), g);
  const out: string[] = [];
  pages.spacers.forEach((height, i) => {
    if (height <= 0) return;
    const place = units[i].place();
    if (place?.kind === 'at') out.push(`${place.pos}:${height}`);
  });
  return out;
}

/** A whole measuring: every block measured, then split where they do not fit (the footnotes go on after, as in measure()). */
function whole(blocks: Block[], g: Geometry): { units: M[]; blockOf: number[] } {
  const m = measureFrom(blocks, 0, g);
  const units: M[] = splitToFit(m.units, g, m.blockOf);
  for (const u of units) delete u.lines;
  return { units, blockOf: m.blockOf };
}

/** The first `keep` blocks as `before` ended (each unit as it was), the rest measured afresh, as measure() does. */
function fromChanged(before: { units: M[]; blockOf: number[] }, blocks: Block[], g: Geometry, keep: number): M[] {
  const kept: M[] = [];
  const keptOf: number[] = [];
  before.units.forEach((m, i) => {
    if (before.blockOf[i] >= keep) return;
    kept.push({ unit: { ...(m.unit as Unit) }, place: m.place, fn: m.fn });
    keptOf.push(before.blockOf[i]);
  });
  const rest = measureFrom(blocks, keep, g);
  const units: M[] = splitToFit([...kept, ...rest.units], g, [...keptOf, ...rest.blockOf]);
  for (const u of units) delete u.lines;
  return units;
}

/** A small fixed random sequence, so a failure can be run again. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** A made-up document of `n` blocks, with footnotes in some paragraphs when `notes`. */
function madeUp(r: () => number, notes: boolean): Block[] {
  return Array.from({ length: 5 + Math.floor(r() * 60) }, () =>
    r() < 0.05 ? { pageBreak: true } : { lines: 1 + Math.floor(r() * (r() < 0.1 ? 80 : 8)), h: [18, 20, 22.4, 31][Math.floor(r() * 4)], ...(notes && r() < 0.3 ? { note: 20 + Math.floor(r() * 300) } : {}) });
}

/** The same document with one block changed (more or fewer lines, or a block put in or taken out there). */
function changeOne(r: () => number, blocks: Block[]): { next: Block[]; at: number } {
  const at = Math.floor(r() * blocks.length);
  const next = blocks.slice();
  const kind = r();
  if (kind < 0.6) next[at] = { lines: 1 + Math.floor(r() * 30), h: 20 };
  else if (kind < 0.8) next.splice(at, 0, { lines: 1 + Math.floor(r() * 10), h: 18 });
  else next.splice(at, 1);
  return { next, at };
}

/** How many blocks measure() takes as they were: the blocks as nodes (the same node where a block is unchanged). */
function reused(blocks: Block[], next: Block[], at: number, notes: boolean): number {
  const before = blocks.map(() => node());
  const now = next.map((_, i) => (i < at ? before[i] : node()));
  const ends = now.map((_, i) => (i + 1) * 10);
  const cache: MeasureCache = { ...measureCache(), key: 'same', notes, blocks: before };
  return blocksToReuse(cache, 'same', notes, now, ends, []);
}

test('which blocks are taken as they were: all but the one before the first change; none with footnotes or a new zoom', () => {
  const a = [node(), node(), node(), node()];
  const ends = [10, 20, 30, 40];
  const cache: MeasureCache = { ...measureCache(), key: 'k', blocks: a };
  assert.equal(blocksToReuse(cache, 'k', false, [a[0], a[1], a[2], node()], ends, []), 2, 'the fourth changed: the third is measured again too');
  assert.equal(blocksToReuse(cache, 'k', false, [node(), a[1], a[2], a[3]], ends, []), 0);
  assert.equal(blocksToReuse(cache, 'k', false, a, ends, []), 4, 'nothing changed');
  assert.equal(blocksToReuse(cache, 'other zoom', false, a, ends, []), 0);
  assert.equal(blocksToReuse(cache, 'k', true, a, ends, []), 0, 'footnotes now');
  assert.equal(blocksToReuse({ ...cache, notes: true }, 'k', false, a, ends, []), 0, 'footnotes then');
  assert.equal(blocksToReuse(undefined, 'k', false, a, ends, []), 0, 'the letters\' sheet keeps nothing');
});

test('the page breaks from the first changed block are the breaks of a whole measuring (3,000 made-up documents)', () => {
  const g: Geometry = { pageH: 1123, top: 96, body: 931, gap: 24 };
  const r = random(7);
  for (let doc = 0; doc < 3000; doc++) {
    const blocks = madeUp(r, false);
    const before = whole(blocks, g);
    const { next, at } = changeOne(r, blocks);
    const want = spacesOf(whole(next, g).units, g);
    const got = spacesOf(fromChanged(before, next, g, reused(blocks, next, at, false)), g);
    assert.deepEqual(got, want, `document ${doc}, block ${at} changed`);
  }
});

test('why a document with footnotes is always measured whole: taking blocks as they were could move a break there', () => {
  const g: Geometry = { pageH: 1123, top: 96, body: 931, gap: 24 };
  const r = random(7);
  let moved = 0;
  for (let doc = 0; doc < 3000; doc++) {
    const blocks = madeUp(r, true);
    const before = whole(blocks, g);
    const { next, at } = changeOne(r, blocks);
    const want = spacesOf(whole(next, g).units, g);
    assert.equal(reused(blocks, next, at, true), 0, 'none is taken as it was');
    if (JSON.stringify(spacesOf(fromChanged(before, next, g, Math.max(0, at - 1)), g)) !== JSON.stringify(want)) moved++;
  }
  assert.ok(moved > 0, 'with footnotes, the paragraphs measured line by line depend on how the whole measuring went');
});
