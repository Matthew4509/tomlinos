// Write's pages on screen. The editor is one long strip of paper; this measures every line of every paragraph
// (and every table row) where the browser drew it, asks layout.ts where the pages break, and puts an empty block of
// the right height before each line that starts a page (a "spacer", which is not part of the document). Over the
// strip it draws what lies between the writing of one page and the next: the bottom margin with the footer, the grey
// gap between sheets, the next top margin with the header. Text never lands there because the spacers keep it out.
import { css, h } from '../../core/dom.ts';
import { paginate, pageTop, type Geometry, type Pages, type Unit } from './layout.ts';
import { fillLine, PX_PER_IN, type PageBox, type PageSetup } from './model.ts';
import type { DecorationSet, EditorView, PMNode, ViewDesc } from './prosemirror-types.ts';
import type { PM } from './schema.ts';

/** The grey gap between sheets on screen, in pixels at 100%. */
export const GAP = 24;

/** Where a spacer goes: inside a paragraph before a line, before a block, or at the top of every cell of a table row. */
type Place = { kind: 'at'; pos: number } | { kind: 'cells'; pos: number[] };

export interface Measured {
  unit: Unit;
  place: () => Place | null;
  /** A whole paragraph measured as one box: its lines, measured one by one (asked only when it does not fit its page). */
  lines?: () => Measured[];
  /** Taken as the last measuring left it (MeasureCache): where its space went then, if it had one. */
  reused?: { placed?: Place | null };
}

/**
 * While measuring: whether a paragraph with no page space inside it may be taken as one box at first. Its lines are
 * measured only when it does not fit where it falls, so a long document of short paragraphs is not measured letter by
 * letter (that took most of a second each time in a document of 36,000 lines).
 */
let wholeParagraphs = false;

export const geometryOf = (box: PageBox): Geometry => ({ pageH: box.h, top: box.top, body: box.body, gap: GAP });

/** A spacer element's box, if `el` is one. */
const isSpacer = (el: Element | null | undefined): el is HTMLElement => !!el && el.classList.contains('wp-spacer');

/** The paper's top-left corner on screen and its zoom, to turn screen positions into paper pixels at 100%. */
export interface Frame {
  left: number;
  top: number;
  k: number;
}

export function frameOf(paper: HTMLElement, widthPx: number): Frame {
  const r = paper.getBoundingClientRect();
  return { left: r.left, top: r.top, k: r.width / widthPx || 1 };
}

const yOf = (f: Frame, y: number) => (y - f.top) / f.k;

/**
 * The editor's own record of each child of a node it shows (its "view description"), in the order of the children.
 * Asking the editor for one node's box by its position (view.nodeDOM) walks from the top of the document each time,
 * which over a long document (tens of thousands of paragraphs) made laying out the pages take many seconds; walking
 * the children once, side by side with the document's, finds them all in one pass. Undefined where none is found
 * (the caller then asks by position).
 */
function childDescs(desc: ViewDesc | undefined, node: PMNode): Array<ViewDesc | undefined> {
  const out: Array<ViewDesc | undefined> = [];
  const kids: readonly ViewDesc[] = desc?.children ?? [];
  let j = 0;
  node.forEach(child => {
    let k = j;
    // (Only a few widgets, such as the spaces before a page, sit between one child's record and the next.)
    while (k < kids.length && k - j < 8 && kids[k].node !== child) k++;
    if (k < kids.length && kids[k].node === child) {
      out.push(kids[k]);
      j = k + 1;
    } else out.push(undefined);
  });
  return out;
}

const domOfDesc = (desc: ViewDesc | undefined): HTMLElement | null => (desc ? ((desc.nodeDOM ?? desc.dom) as HTMLElement | null) : null);

/**
 * Where the line below `boundary` (on the strip) starts: the first of the paragraph's letters whose middle is below it,
 * found by halves (a few dozen measurements, however long the paragraph). Null when none is, or it cannot be told.
 */
function lineStart(view: EditorView, texts: Text[], f: Frame, boundary: number): number | null {
  const starts: number[] = [];
  let total = 0;
  for (const t of texts) {
    starts.push(total);
    total += t.data.length;
  }
  if (!total) return null;
  const range = document.createRange();
  const at = (i: number): [Text, number] => {
    let lo = 0;
    let hi = texts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= i) lo = mid;
      else hi = mid - 1;
    }
    return [texts[lo], i - starts[lo]];
  };
  const below = (i: number): boolean => {
    const [node, off] = at(i);
    range.setStart(node, off);
    range.setEnd(node, off + 1);
    const rs = range.getClientRects();
    const r = rs[rs.length - 1] ?? range.getBoundingClientRect();
    return r.height > 0 && yOf(f, (r.top + r.bottom) / 2) >= boundary;
  };
  let lo = 0;
  let hi = total;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (below(mid)) hi = mid;
    else lo = mid + 1;
  }
  if (lo >= total) return null;
  try {
    const [node, off] = at(lo);
    return view.posAtDOM(node, off);
  } catch {
    return null;
  }
}

/** The lines of a paragraph, each with its own box (half way between one line's letters and the next's). */
function paragraphUnits(view: EditorView, node: PMNode, pos: number, f: Frame, desc?: ViewDesc): Measured[] {
  const dom = (domOfDesc(desc) ?? view.nodeDOM(pos)) as HTMLElement | null;
  if (!dom || !(dom instanceof HTMLElement)) return [];
  const box = dom.getBoundingClientRect();
  const pTop = yOf(f, box.top);
  const pBottom = yOf(f, box.bottom);
  // A paragraph holding a footnote's number is measured line by line: the note belongs to the line its number is on.
  if (wholeParagraphs && !dom.querySelector('.wp-spacer, .wp-fn') && node.content.size) {
    const whole = wholeParagraphs;
    return [{
      unit: { top: pTop, height: Math.max(1, pBottom - pTop), spacer: 0 },
      place: () => ({ kind: 'at', pos: pos + 1 }),
      lines: () => {
        wholeParagraphs = false;
        try {
          return paragraphUnits(view, node, pos, f, desc);
        } finally {
          wholeParagraphs = whole;
        }
      },
    }];
  }
  const spacers = [...dom.querySelectorAll<HTMLElement>('.wp-spacer')].map(s => {
    const r = s.getBoundingClientRect();
    return { top: yOf(f, r.top), bottom: yOf(f, r.bottom) };
  });
  // Every piece of text and every picture, as boxes on the strip.
  const rects: Array<{ top: number; bottom: number; left: number; x: number; y: number; img?: boolean }> = [];
  const range = document.createRange();
  // The paragraph's own letters (not those inside a footnote number or a field), to find where each line starts.
  const texts: Text[] = [];
  const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: n => ((n as Element).classList?.contains('wp-spacer') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) {
      if (!(n as Text).data) continue;
      if (!n.parentElement?.closest('[contenteditable="false"]')) texts.push(n as Text);
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.height > 0) rects.push({ top: yOf(f, r.top), bottom: yOf(f, r.bottom), left: r.left, x: r.left, y: (r.top + r.bottom) / 2 });
    } else if ((n as Element).nodeName === 'IMG') {
      const r = (n as Element).getBoundingClientRect();
      if (r.height > 0) rects.push({ top: yOf(f, r.top), bottom: yOf(f, r.bottom), left: r.left, x: r.left + 1, y: (r.top + r.bottom) / 2, img: true });
    }
  }
  if (!rects.length) {
    const sp = spacers[0];
    const spacer = sp ? sp.bottom - sp.top : 0;
    return [{ unit: { top: pTop, height: Math.max(1, pBottom - pTop - spacer), spacer }, place: () => ({ kind: 'at', pos: pos + 1 }) }];
  }
  rects.sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Array<{ top: number; bottom: number; x: number; y: number; img?: boolean }> = [];
  for (const r of rects) {
    const line = lines[lines.length - 1];
    if (line && r.top < line.bottom - 2) {
      line.top = Math.min(line.top, r.top);
      line.bottom = Math.max(line.bottom, r.bottom);
      if (r.x < line.x) {
        line.x = r.x;
        line.y = r.y;
        line.img = r.img;
      }
    } else lines.push({ top: r.top, bottom: r.bottom, x: r.x, y: r.y, img: r.img });
  }
  const out: Measured[] = [];
  const first = pos + 1;
  const last = pos + node.nodeSize - 1;
  for (let k = 0; k < lines.length; k++) {
    const prevBottom = k ? lines[k - 1].bottom : pTop;
    const own = spacers.find(s => s.top >= prevBottom - 1 && s.bottom <= lines[k].top + 1);
    const boxTop = own ? own.bottom : k === 0 ? pTop : (lines[k - 1].bottom + lines[k].top) / 2;
    const next = lines[k + 1];
    const nextOwn = next ? spacers.find(s => s.top >= lines[k].bottom - 1 && s.bottom <= next.top + 1) : undefined;
    const boxBottom = !next ? pBottom : nextOwn ? nextOwn.top : (lines[k].bottom + next.top) / 2;
    const line = lines[k];
    out.push({
      unit: { top: own ? own.top : boxTop, height: Math.max(1, boxBottom - boxTop), spacer: own ? own.bottom - own.top : 0 },
      place: () => {
        if (k === 0) return { kind: 'at', pos: first };
        // A line that starts with letters: found among them by halves. The editor's own way (posAtCoords) tries every
        // letter of a paragraph off screen, so one paragraph of many pages took seconds a page (WRI4-P0-2).
        const found = line.img ? null : lineStart(view, texts, f, (lines[k - 1].bottom + line.top) / 2);
        if (found !== null) return { kind: 'at', pos: Math.max(first, Math.min(last, found)) };
        const hit = view.posAtCoords({ left: line.x + 1, top: line.y });
        if (!hit) return null;
        return { kind: 'at', pos: Math.max(first, Math.min(last, hit.pos)) };
      },
    });
  }
  return out;
}

/** The first place inside a cell where a spacer can go (the start of its first paragraph, or before its first block). */
function cellStart(cell: PMNode, cellPos: number): number {
  return cell.firstChild?.isTextblock ? cellPos + 2 : cellPos + 1;
}

function tableUnits(view: EditorView, table: PMNode, pos: number, f: Frame, desc?: ViewDesc): Measured[] {
  const out: Measured[] = [];
  const outer = (domOfDesc(desc) ?? view.nodeDOM(pos)) as HTMLElement | null;
  const before = outer?.previousElementSibling;
  const rows = childDescs(desc, table);
  table.forEach((row, offset, index) => {
    const rowPos = pos + 1 + offset;
    const tr = (domOfDesc(rows[index]) ?? view.nodeDOM(rowPos)) as HTMLElement | null;
    if (!tr) return;
    const r = tr.getBoundingClientRect();
    let top = yOf(f, r.top);
    let spacer = 0;
    if (index === 0 && isSpacer(before)) {
      const s = before.getBoundingClientRect();
      spacer = s.height / f.k;
      top = yOf(f, s.top);
    } else if (index > 0) {
      const s = tr.querySelector('.wp-spacer');
      if (s) spacer = s.getBoundingClientRect().height / f.k;
    }
    const height = index === 0 ? yOf(f, r.bottom) - yOf(f, r.top) : yOf(f, r.bottom) - top - spacer;
    out.push({
      unit: { top, height: Math.max(1, height), spacer },
      place: () => {
        if (index === 0) return { kind: 'at', pos };
        const cells: number[] = [];
        row.forEach((cell, cellOffset) => cells.push(cellStart(cell, rowPos + 1 + cellOffset)));
        return { kind: 'cells', pos: cells };
      },
    });
  });
  return out;
}

function blockUnits(view: EditorView, node: PMNode, pos: number, f: Frame, out: Measured[], desc?: ViewDesc): void {
  const name = node.type.name;
  if (name === 'paragraph') out.push(...paragraphUnits(view, node, pos, f, desc));
  else if (name === 'table') out.push(...tableUnits(view, node, pos, f, desc));
  else if (node.isAtom && node.isBlock) {
    const dom = (domOfDesc(desc) ?? view.nodeDOM(pos)) as HTMLElement | null;
    if (!dom) return;
    const r = dom.getBoundingClientRect();
    const prev = dom.previousElementSibling;
    const spacer = isSpacer(prev) ? prev.getBoundingClientRect().height / f.k : 0;
    out.push({ unit: { top: yOf(f, r.top) - spacer, height: Math.max(1, r.height / f.k), spacer, breakAfter: name === 'page_break' }, place: () => ({ kind: 'at', pos }) });
  } else {
    // Lists (and list items): their paragraphs and tables, in order.
    const kids = childDescs(desc, node);
    node.forEach((child, offset, i) => blockUnits(view, child, pos + 1 + offset, f, out, kids[i]));
  }
}

/**
 * A paragraph taken whole that is moved to a new page, or is the last thing on its page (it may run past its end), is
 * measured line by line, and the pages are worked out again, until every such paragraph is. `blockOf` (one for each
 * unit: the top-level block it is in) is kept in step with the units.
 */
export function splitToFit(measured: Measured[], g: Geometry, blockOf: number[] = []): Measured[] {
  let units = measured;
  for (let round = 0; round < 50; round++) {
    const trial = paginate(units.map(m => m.unit), g);
    const split = units.map((m, i) => !!m.lines && (trial.spacers[i] > 0 || i === units.length - 1 || trial.pageOf[i + 1] !== trial.pageOf[i]));
    if (!split.some(Boolean)) break;
    const blocks = blockOf.slice();
    blockOf.length = 0;
    units = units.flatMap((m, i) => {
      const out = split[i] ? m.lines!() : [m];
      for (let k = 0; k < out.length; k++) blockOf.push(blocks[i]);
      return out;
    });
  }
  return units;
}

/**
 * What the last measuring of a sheet found, so the next one measures again only from the block before the first one
 * that changed (T-write-4): a block is taken as it was when it and every block above it are the same nodes, no space
 * before a page changed above its end, and the page box and zoom are the same. Anything else that moves the lines
 * (typefaces or pictures arriving, the contents page or the merge fields drawn again) forgets it (forgetMeasures),
 * and the next measuring is a whole one. A document with footnotes is always measured whole: which of its paragraphs
 * are measured line by line depends on how the whole measuring went, and with footnotes that can move a page break.
 * Printing always measures the whole document.
 */
export interface MeasureCache {
  key: string;
  /** The last measuring had footnotes. */
  notes: boolean;
  /** The document's top-level blocks as measured, and the spaces before pages that were on the page then. */
  blocks: PMNode[];
  spacers: Array<{ pos: number; height: number }>;
  /** For each block, the units the measuring ended with (without footnotes), each with where its space went. */
  units: Array<Array<{ unit: Unit; placed?: Place | null }>>;
}

export const measureCache = (): MeasureCache => ({ key: '', notes: false, blocks: [], spacers: [], units: [] });
export function forgetMeasures(cache: MeasureCache): void {
  cache.key = '';
  cache.notes = false;
  cache.blocks = [];
  cache.units = [];
}

/**
 * How many of the document's first blocks can be taken as last measured: the same nodes as then, each ending at or
 * before the first place where the spaces before pages are not the same as then (`ends`: where each block ends).
 */
export function reusableBlocks(before: readonly PMNode[], now: readonly PMNode[], ends: readonly number[], spacersThen: ReadonlyArray<{ pos: number; height: number }>, spacersNow: ReadonlyArray<{ pos: number; height: number }>): number {
  const a = [...spacersThen].sort((x, y) => x.pos - y.pos);
  const b = [...spacersNow].sort((x, y) => x.pos - y.pos);
  let differ = Infinity;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] && b[i] && a[i].pos === b[i].pos && a[i].height === b[i].height) continue;
    differ = Math.min(a[i]?.pos ?? Infinity, b[i]?.pos ?? Infinity);
    break;
  }
  let n = 0;
  while (n < now.length && n < before.length && now[n] === before[n] && ends[n] <= differ) n++;
  return n;
}

/**
 * How many of the first blocks the next measuring takes as they were (the rest it measures afresh): none when the page
 * box or zoom changed (`key`) or there are footnotes, now or then; otherwise all of reusableBlocks but the last (the
 * block just before a change is measured again, as whether it is taken whole depends on what follows it).
 */
export function blocksToReuse(cache: MeasureCache | undefined, key: string, notes: boolean, nodes: readonly PMNode[], ends: readonly number[], shown: ReadonlyArray<{ pos: number; height: number }>): number {
  if (!cache || cache.key !== key || notes || cache.notes) return 0;
  const same = reusableBlocks(cache.blocks, nodes, ends, cache.spacers, shown);
  return same === nodes.length && same === cache.blocks.length ? same : Math.max(0, same - 1);
}

export interface Laid {
  pages: Pages;
  spacers: Array<{ pos: number; height: number }>;
  /** For each page, the footnotes on it (their numbers less one, in the order of the text). */
  notesOn: number[][];
}

/**
 * Measures the document as the editor shows it and works out the spacers its pages need. `noteHeights` are the
 * footnotes' heights at the foot of a page, in the order their numbers appear in the text.
 */
export function measure(view: EditorView, paper: HTMLElement, box: PageBox, noteHeights: number[] = [], cache?: MeasureCache, shown: ReadonlyArray<{ pos: number; height: number }> = []): Laid {
  const f = frameOf(paper, box.w);
  const doc = view.state.doc;
  let measured: Measured[] = [];
  /** The top-level block each unit is in. */
  const blockOf: number[] = [];
  const nodes: PMNode[] = [];
  const ends: number[] = [];
  doc.forEach((node, offset) => {
    nodes.push(node);
    ends.push(offset + node.nodeSize);
  });
  // The page box, the zoom, the paper's width as drawn (none while its window is hidden) and the screen's pixel size.
  const key = `${JSON.stringify(box)}|${f.k}|${paper.getBoundingClientRect().width}|${globalThis.devicePixelRatio ?? 1}`;
  const reuse = blocksToReuse(cache, key, noteHeights.length > 0, nodes, ends, shown);
  const top = childDescs(view.docView, doc);
  // Paragraphs are taken whole at first; one with a footnote's number in it is not (paragraphUnits).
  wholeParagraphs = true;
  try {
    doc.forEach((node, offset, i) => {
      const from = measured.length;
      if (i < reuse) measured.push(...cache!.units[i].map(c => ({ unit: { ...c.unit }, place: () => c.placed ?? null, reused: c })));
      else blockUnits(view, node, offset, f, measured, top[i]);
      for (let k = from; k < measured.length; k++) blockOf.push(i);
    });
  } finally {
    wholeParagraphs = false;
  }
  measured = splitToFit(measured, geometryOf(box), blockOf);
  for (const m of measured) delete m.lines;
  // Each footnote belongs to the line (or table row) its number is on.
  const unitNotes: number[][] = measured.map(() => []);
  [...view.dom.querySelectorAll('.wp-fn')].forEach((el, i) => {
    const r = el.getBoundingClientRect();
    const mid = yOf(f, (r.top + r.bottom) / 2);
    let best = -1;
    for (let k = 0; k < measured.length; k++) if (measured[k].unit.top <= mid + 1) best = k;
    if (best < 0) return;
    measured[best].unit.notes = (measured[best].unit.notes ?? 0) + (noteHeights[i] ?? 0);
    unitNotes[best].push(i);
  });
  const pages = paginate(measured.map(m => m.unit), geometryOf(box));
  const notesOn: number[][] = Array.from({ length: pages.count }, () => []);
  unitNotes.forEach((list, k) => notesOn[pages.pageOf[k]]?.push(...list));
  const spacers: Array<{ pos: number; height: number }> = [];
  const placed: Array<Place | null | undefined> = [];
  pages.spacers.forEach((height, i) => {
    if (height <= 0) return;
    const place = measured[i].place();
    placed[i] = place;
    if (!place) return;
    if (place.kind === 'at') spacers.push({ pos: place.pos, height });
    else for (const pos of place.pos) spacers.push({ pos, height });
  });
  if (cache) {
    // A block taken as it was that now needs a space where it had none (it cannot: nothing above it changed) would
    // have no place for it: the whole document is measured instead.
    if (pages.spacers.some((height, i) => height > 0 && measured[i].reused && measured[i].reused.placed === undefined)) {
      forgetMeasures(cache);
      return measure(view, paper, box, noteHeights, cache, shown);
    }
    cache.key = key;
    cache.notes = noteHeights.length > 0;
    cache.blocks = nodes;
    cache.spacers = shown.map(s => ({ pos: s.pos, height: s.height }));
    cache.units = nodes.map(() => []);
    measured.forEach((m, i) => {
      const { notes: _notes, ...unit } = m.unit;
      cache.units[blockOf[i]].push(pages.spacers[i] > 0 ? { unit, placed: placed[i] ?? null } : { unit });
    });
  }
  return { pages, spacers, notesOn };
}

/** The spacers as editor decorations (each a block of empty space the person cannot type into). */
export function spacerDecorations(pm: PM, doc: PMNode, spacers: Array<{ pos: number; height: number }>): DecorationSet {
  return pm.DecorationSet.create(doc, spacers.map(s => pm.Decoration.widget(s.pos, () => {
    const el = h('div', { class: 'wp-spacer', contenteditable: 'false', 'aria-hidden': 'true' });
    css(el, { height: `${s.height}px` });
    return el;
    // (Its height is kept here too: the layout compares it with what it measures, to see whether anything moved.)
  }, { side: -1, key: `sp${Math.round(s.height * 100)}`, ignoreSelection: true, height: s.height })));
}

export const sameSpacers = (a: Array<{ pos: number; height: number }>, b: Array<{ pos: number; height: number }>): boolean =>
  a.length === b.length && a.every((s, i) => s.pos === b[i].pos && Math.abs(s.height - b[i].height) < 0.5);

/**
 * Draws what is around the writing of each page: the header and footer in the margins, and between one page's writing
 * and the next, the bottom margin, the grey gap and the next top margin (covering anything that runs through, such as
 * a table's lines). The paper is made as tall as its pages.
 */
export function drawFurniture(layer: HTMLElement, paper: HTMLElement, page: PageSetup, box: PageBox, count: number, notes?: { heights: number[]; on: number[][]; text: (i: number) => string }): void {
  const g = geometryOf(box);
  const total = count * box.h + (count - 1) * GAP;
  css(paper, { width: `${box.w}px`, height: `${total}px` });
  css(layer, { height: `${total}px` });
  const parts: HTMLElement[] = [];
  const line = (which: 'header' | 'footer', i: number): void => {
    const l = page[which];
    if (!l.l && !l.c && !l.r) return;
    const top = which === 'header' ? pageTop(g, i) + page.margins.header * PX_PER_IN : pageTop(g, i) + box.h - page.margins.footer * PX_PER_IN - 18;
    const el = h('div', { class: `wp-hf wp-${which}` },
      h('span', { class: 'wp-hf-l' }, fillLine(l.l, i + 1, count)), h('span', { class: 'wp-hf-c' }, fillLine(l.c, i + 1, count)), h('span', { class: 'wp-hf-r' }, fillLine(l.r, i + 1, count)));
    css(el, { top: `${top}px`, left: `${box.left}px`, right: `${box.right}px` });
    parts.push(el);
  };
  for (let i = 0; i < count; i++) {
    line('header', i);
    line('footer', i);
    // The footnotes at the foot of the writing, under a short rule.
    const on = notes?.on[i] ?? [];
    if (on.length) {
      const height = on.reduce((sum, n) => sum + (notes!.heights[n] ?? 0), 0);
      const block = h('div', { class: 'wp-notes' }, ...on.map(n => h('p', { class: 'wp-note' }, h('sup', {}, String(n + 1)), ` ${notes!.text(n)}`)));
      css(block, { top: `${pageTop(g, i) + box.top + box.body - height}px`, left: `${box.left}px`, width: `${box.w - box.left - box.right}px` });
      parts.push(block);
    }
    if (i < count - 1) {
      const from = pageTop(g, i) + box.top + box.body;
      const bottomMargin = h('div', { class: 'wp-mask' });
      css(bottomMargin, { top: `${from}px`, height: `${box.bottom}px` });
      const gap = h('div', { class: 'wp-gap' });
      css(gap, { top: `${pageTop(g, i) + box.h}px`, height: `${GAP}px` });
      const topMargin = h('div', { class: 'wp-mask' });
      css(topMargin, { top: `${pageTop(g, i + 1)}px`, height: `${box.top}px` });
      parts.push(bottomMargin, gap, topMargin);
    }
  }
  // The header and footer lines go over the masks.
  parts.sort((a, b) => Number(a.classList.contains('wp-hf')) - Number(b.classList.contains('wp-hf')));
  layer.replaceChildren(...parts);
}

/** Which page (1, 2, ...) the cursor is on, from its position on the strip. */
export function pageOfCursor(view: EditorView, paper: HTMLElement, box: PageBox): number {
  try {
    const c = view.coordsAtPos(view.state.selection.head);
    const f = frameOf(paper, box.w);
    return Math.max(1, Math.floor(yOf(f, c.top) / (box.h + GAP)) + 1);
  } catch {
    return 1;
  }
}
