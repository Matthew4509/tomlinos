// PDF viewer: one page at a time, with Previous/Next, a page box, zoom and fit-to-width. Our own reader and renderer
// (src/apps/pdf/); it shows text, shapes and pictures, not every feature. The words of the page are also kept as text
// beside the picture, so a screen reader and the tests can read them.
// Edit > Find (Ctrl+F) searches the words of every page and marks each match on the page; File > Print (Ctrl+P) draws
// every page as a picture at its own paper size and prints them at actual size, nothing scaled.
// The file is opened and its pages drawn in a worker (pdf/drawguard.ts) that is stopped when a page takes too long, so
// a PDF made to take long never freezes the desktop.
import { css, h, on } from '../core/dom.ts';
import { formatSize } from '../core/format.ts';
import { baseName } from '../fs/names.ts';
import { PdfError } from './pdf/objects.ts';
import { PdfPages, type PageInfo } from './pdf/drawguard.ts';
import { printPages } from '../shell/print.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { openableViewer } from './viewer.ts';
import { around, offerDocument } from '../ai/tools/surfaces.ts';

const MAX_PDF_BYTES = 60 * 1024 * 1024;
const MAX_CANVAS_PIXELS = 16_000_000;
/** Printing draws each page at 150 dots per inch, or less for a page so big it would not fit in a canvas. */
const PRINT_SCALE = 150 / 72;
const MAX_PRINT_PIXELS = 12_000_000;
/** All the pages of one print together: past this, every page is drawn smaller, down to 72 dots per inch. */
const MAX_PRINT_TOTAL = 150_000_000;
const MIN_PRINT_SCALE = 1;

/**
 * The scale each page is drawn at for one print, so that the pictures of all of them stay under a total bound (a long
 * scanned PDF would otherwise fill the browser's memory). Null when even at 72 dots per inch they would not fit: then
 * a range of the pages is printed instead.
 */
export function printScales(sizes: Array<{ w: number; h: number }>): number[] | null {
  const scales = sizes.map(({ w, h }) => Math.min(PRINT_SCALE, Math.sqrt(MAX_PRINT_PIXELS / (w * h))));
  const total = scales.reduce((sum, s, i) => sum + s * s * sizes[i].w * sizes[i].h, 0);
  if (total <= MAX_PRINT_TOTAL) return scales;
  const shrink = Math.sqrt(MAX_PRINT_TOTAL / total);
  const smaller = scales.map(s => s * shrink);
  return smaller.every((s, i) => s >= Math.min(scales[i], MIN_PRINT_SCALE) - 1e-9) ? smaller : null;
}

/** "3" or "3-10" as pages from (counted from 0) and to (not included), or what is wrong with it. */
export function pageRange(text: string, count: number): { from: number; to: number } | string {
  const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(text);
  if (!m) return 'Type a page number, or two with a dash between them (such as 1-20).';
  const first = Number(m[1]);
  const last = m[2] === undefined ? first : Number(m[2]);
  if (first < 1 || last > count) return `The pages are 1 to ${count}.`;
  if (last < first) return 'The first page comes before the last.';
  return { from: first - 1, to: last };
}

/** What the menus run in the PDF that is open now (none when no PDF is open). */
interface PdfActions {
  print: (() => void) | null;
  find: ((back?: boolean) => void) | null;
  openFind: (() => void) | null;
}

export const pdfApp: AppDef = {
  ...APPS.pdf,
  launch(app, arg) {
    app.root.classList.add('pdf');
    const acts: PdfActions = { print: null, find: null, openFind: null };
    return openableViewer(app, arg, {
      name: 'PDF Viewer', openTitle: 'Open a PDF', folder: '/Documents', types: [{ label: 'PDF document', ext: ['pdf'] }],
      load: (view, path) => showPdf(view, path, acts),
      fileItems: [
        { separator: true },
        { label: 'Print...', icon: 'print', shortcut: 'Ctrl+P', enabled: () => !!acts.print, action: () => acts.print?.() },
      ],
      editItems: [
        { label: 'Find...', icon: 'find', shortcut: 'Ctrl+F', enabled: () => !!acts.openFind, action: () => acts.openFind?.() },
        { label: 'Find next', shortcut: 'F3', enabled: () => !!acts.find, action: () => acts.find?.(false) },
        { label: 'Find previous', shortcut: 'Shift+F3', enabled: () => !!acts.find, action: () => acts.find?.(true) },
      ],
    });
  },
};

/**
 * Draws `page` of `doc` onto `canvas` (null: only its words are wanted), in the worker. It takes the renderer's own
 * arguments, so the calls below read as they did when the page was drawn here.
 */
function renderPage(doc: PdfPages, page: PageInfo, canvas: HTMLCanvasElement | null, scale: number, alive: () => boolean) {
  return doc.draw(page, canvas, scale, alive);
}

/** The page's size on paper in points, turned as it is shown. */
function paperSize(page: PageInfo): { w: number; h: number } {
  const [x0, y0, x1, y1] = page.box;
  const sideways = page.rotate === 90 || page.rotate === 270;
  return { w: sideways ? y1 - y0 : x1 - x0, h: sideways ? x1 - x0 : y1 - y0 };
}

/** Text with each run of spaces and line breaks made one space, in lower case, and where each letter came from. */
export function foldText(text: string): { folded: string; from: number[] } {
  let folded = '';
  const from: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (!folded.endsWith(' ')) {
        folded += ' ';
        from.push(i);
      }
      continue;
    }
    // Accents are passed over too, so "cafe" finds "café" (as a browser's own Find does).
    for (const c of ch.toLowerCase().normalize('NFD')) {
      if (/\p{M}/u.test(c)) continue;
      folded += c;
      from.push(i);
    }
  }
  return { folded, from };
}

/** Every place `query` is found in `text`, as offsets into `text` (start, end), ignoring case, accents and spacing. */
export function findIn(text: string, query: string): Array<[number, number]> {
  const q = foldText(query.trim()).folded;
  if (!q) return [];
  const { folded, from } = foldText(text);
  const found: Array<[number, number]> = [];
  for (let at = folded.indexOf(q); at >= 0; at = folded.indexOf(q, at + q.length)) found.push([from[at], from[at + q.length - 1] + 1]);
  return found;
}

async function showPdf(app: AppHandle, arg: string | undefined, acts: PdfActions): Promise<void> {
  const shell = app.shell;
  app.signal.addEventListener('abort', () => {
    acts.print = acts.find = acts.openFind = null;
  }, { once: true });
  if (!arg) {
    app.setTitle(APPS.pdf.title);
    app.root.append(h('p', { class: 'app-message' }, 'Use File > Open to choose a PDF.'));
    return;
  }
  app.setTitle(baseName(arg));
  // Once the window has moved on to another file (or closed), this file's words are not shown over it.
  const message = (text: string, detail?: string) => {
    if (app.signal.aborted) return;
    app.root.replaceChildren(h('div', { class: 'app-message', role: 'alert' }, h('p', {}, text), detail ? h('p', { class: 'dialog-detail' }, detail) : null));
  };

  let doc: PdfPages;
  try {
    const entry = await shell.fs.stat(arg);
    if (!entry || entry.kind !== 'file') return message('That file is not there any more.', 'It may have been moved or deleted.');
    if (entry.size > MAX_PDF_BYTES) return message(`This PDF is ${formatSize(entry.size)}.`, `This viewer opens PDFs up to ${formatSize(MAX_PDF_BYTES)}. You can still download it from File Explorer.`);
    doc = await PdfPages.open(await shell.fs.readFile(arg));
  } catch (error) {
    // A file the window has moved on from says nothing, neither in the window nor in a box over the file shown now.
    if (app.signal.aborted) return;
    if (error instanceof PdfError) return message(error.message, 'The file was not changed. You can download it from File Explorer and open it another way.');
    await shell.report('Could not open the PDF', error);
    return message('This PDF could not be opened.');
  }
  if (app.signal.aborted) return doc.close();
  // The worker (and its copy of the file) goes with the window.
  app.signal.addEventListener('abort', () => doc.close(), { once: true });

  let index = 0;
  let zoom = 0; // 0 = fit to width
  let generation = 0;
  const prev = h('button', { type: 'button', class: 'tool', 'aria-label': 'Previous page', title: 'Previous page (Page Up)' }, '←');
  const next = h('button', { type: 'button', class: 'tool', 'aria-label': 'Next page', title: 'Next page (Page Down)' }, '→');
  const pageBox = h('input', { type: 'number', class: 'field page-box', min: 1, max: doc.pages.length, value: 1, 'aria-label': 'Page number' });
  const of = h('span', { class: 'pdf-of' }, `of ${doc.pages.length}`);
  const out = h('button', { type: 'button', class: 'tool', 'aria-label': 'Zoom out', title: 'Zoom out (-)' }, '−');
  const inn = h('button', { type: 'button', class: 'tool', 'aria-label': 'Zoom in', title: 'Zoom in (+)' }, '+');
  const fit = h('button', { type: 'button', class: 'tool wide', title: 'Fit the page to the window width' }, 'Fit width');
  const canvas = h('canvas', { class: 'pdf-canvas', role: 'img', 'aria-label': 'PDF page' });
  // The find marks lie over the page, in a layer the size of the canvas that lets clicks through.
  const marks = h('div', { 'data-pdf-marks': '', 'aria-hidden': 'true' });
  css(marks, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, 'pointer-events': 'none' });
  const sheet = h('div', { class: 'pdf-sheet' }, canvas, marks);
  css(sheet, { position: 'relative', margin: '0 auto' });
  const textEl = h('div', { class: 'visually-hidden', 'data-pdf-text': '' });
  const stage = h('div', { class: 'pdf-stage', tabindex: 0, 'aria-label': 'Page' }, sheet);
  const status = h('div', { class: 'statusbar', role: 'status' });

  // The find bar (Ctrl+F): Enter finds the next match, Shift+Enter the one before, Escape closes it.
  const findInput = h('input', { type: 'search', class: 'field', 'aria-label': 'Find in the PDF', placeholder: 'Find', spellcheck: false });
  const findTool = (label: string, title: string, extra: Record<string, string> = {}) => h('button', { type: 'button', class: 'tool wide', title, ...extra }, label);
  const findPrev = findTool('Previous', 'Find previous (Shift+Enter)');
  const findNext = findTool('Next', 'Find next (Enter)');
  const findClose = findTool('×', 'Close (Escape)', { 'aria-label': 'Close find' });
  const findNote = h('div', { class: 'find-note', role: 'status', 'aria-live': 'polite' });
  const findBar = h('div', { class: 'find-bar', hidden: true }, h('div', { class: 'find-row' }, findInput, findPrev, findNext, findClose), findNote);

  // Shown only while pages are being got ready to print: a long PDF takes a while, and this stops it (so does Escape).
  const cancelPrint = h('button', { type: 'button', class: 'tool wide', title: 'Stop getting the pages ready to print (Escape)', hidden: true }, 'Cancel printing');
  app.root.replaceChildren(h('div', { class: 'toolbar' }, prev, next, pageBox, of, out, inn, fit, cancelPrint), findBar, stage, textEl, status);

  /** How big to draw: `css` is the size on screen (pixels per point); `scale` is the bitmap's, sharper on dense screens. */
  const scaleFor = (page: PageInfo): { scale: number; css: number; width: number } => {
    const { w: pw, h: ph } = paperSize(page);
    const cssScale = zoom || Math.max(0.2, Math.min(4, (stage.clientWidth - 24) / pw));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Never make a canvas bigger than the browser can safely hold.
    const cap = Math.sqrt(MAX_CANVAS_PIXELS / (pw * ph));
    return { scale: Math.min(cssScale * dpr, cap), css: cssScale, width: pw * cssScale };
  };

  // ---- Find ----
  /** The words of each page, kept once read (the page shown, or a page read without being shown). */
  const texts: Array<string | undefined> = [];
  /** Pages whose words could not be read (a page the viewer cannot draw): searched as empty, and Find says so. */
  const unread = new Set<number>();
  /** Where the letters of the page shown were drawn (see RenderResult.boxes), and the canvas's size on screen. */
  let shownBoxes: number[] = [];
  let shownWidth = 0;
  let matches: Array<{ page: number; start: number; end: number }> = [];
  let matchedQuery: string | null = null;
  let currentMatch = -1;
  let searching = 0;
  /** The search running now (folded), so Enter again while it runs does not start it over. */
  let searchingFor: string | null = null;

  const pageStatus = (note: string | null = null) => `Page ${index + 1} of ${doc.pages.length}${note ? '. ' + note : ''}`;

  function paintMarks(scroll: boolean): void {
    marks.replaceChildren();
    if (findBar.hidden || !matches.length || !canvas.width || !shownWidth) return;
    const ratio = shownWidth / canvas.width;
    let currentEl: HTMLElement | null = null;
    matches.forEach((m, n) => {
      if (m.page !== index) return;
      const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
      for (let i = 0; i < shownBoxes.length; i += 6) {
        const at = shownBoxes[i];
        if (at + shownBoxes[i + 1] <= m.start || at >= m.end) continue;
        const [x, y, w, hh] = [shownBoxes[i + 2], shownBoxes[i + 3], shownBoxes[i + 4], shownBoxes[i + 5]];
        const last = rects[rects.length - 1];
        if (last && Math.abs(last.y - y) < hh / 2 && x >= last.x - 1) {
          const right = Math.max(last.x + last.w, x + w);
          last.y = Math.min(last.y, y);
          last.h = Math.max(last.h, hh);
          last.w = right - last.x;
        } else rects.push({ x, y, w, h: hh });
      }
      for (const r of rects) {
        const mark = h('div', { class: 'pdf-mark', 'data-pdf-mark': n === currentMatch ? 'current' : '' });
        css(mark, {
          position: 'absolute', left: r.x * ratio, top: r.y * ratio, width: Math.max(2, r.w * ratio), height: Math.max(2, r.h * ratio),
          background: n === currentMatch ? 'rgba(255, 140, 0, 0.45)' : 'rgba(255, 220, 0, 0.4)',
          outline: n === currentMatch ? '2px solid rgb(230, 100, 0)' : 'none', 'mix-blend-mode': 'multiply',
        });
        marks.append(mark);
        if (n === currentMatch && !currentEl) currentEl = mark;
      }
    });
    if (scroll && currentEl) (currentEl as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** The words of page `i`, read by drawing it small, with no picture made. */
  async function textOf(i: number, alive: () => boolean): Promise<string> {
    const known = texts[i];
    if (known !== undefined) return known;
    let text = '';
    try {
      text = (await renderPage(doc, doc.pages[i], null, 0.1, alive)).text;
      unread.delete(i);
    } catch {
      text = '';
      if (alive()) unread.add(i);
    }
    if (alive()) texts[i] = text;
    return text;
  }

  // The AI's PDF tools read pages and find words through the viewer's own reading (textOf) and search (findIn); look only.
  offerDocument(app, {
    kind: 'pages', app: 'pdf', unit: 'page',
    name: () => baseName(arg),
    path: () => arg,
    pages: async () => doc.pages.length,
    pageText: (n, signal) => textOf(n - 1, () => !signal.aborted && !app.signal.aborted),
    async find(words, signal) {
      const out: Array<{ page: number; text: string }> = [];
      for (let i = 0; i < doc.pages.length && out.length < 50; i++) {
        if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
        const text = await textOf(i, () => !signal.aborted && !app.signal.aborted);
        for (const [start, end] of findIn(text, words)) {
          out.push({ page: i + 1, text: around(text, start, end) });
          if (out.length >= 50) break;
        }
      }
      return out;
    },
  });

  async function find(back = false): Promise<void> {
    if (findBar.hidden) openFind();
    const query = findInput.value;
    if (!query.trim()) {
      findNote.textContent = 'Type a word to find.';
      return;
    }
    const folded = foldText(query.trim()).folded;
    if (folded !== matchedQuery) {
      // The same search is already running: it goes on, rather than starting again from the first page.
      if (folded === searchingFor) return;
      const mine = ++searching;
      searchingFor = folded;
      const alive = () => mine === searching && !app.signal.aborted;
      const found: typeof matches = [];
      let anyText = false;
      const started = performance.now();
      try {
        for (let i = 0; i < doc.pages.length; i++) {
          // Pages can be slow to read: the note says how far it has got once it takes more than a moment, whatever the
          // number of pages.
          if (i === 0 || (doc.pages.length > 20 && i % 10 === 0) || performance.now() - started > 500) findNote.textContent = `Searching page ${i + 1} of ${doc.pages.length}...`;
          const text = await textOf(i, alive);
          if (!alive()) return;
          if (text.trim()) anyText = true;
          for (const [start, end] of findIn(text, query)) found.push({ page: i, start, end });
        }
      } finally {
        if (mine === searching) searchingFor = null;
      }
      matches = found;
      matchedQuery = folded;
      currentMatch = -1;
      if (!found.length) {
        const missed = unread.size ? ` ${unread.size === 1 ? '1 page' : unread.size + ' pages'} could not be read, so ${unread.size === 1 ? 'it was' : 'they were'} not searched.` : '';
        findNote.textContent = (anyText || unread.size ? `Not found: "${query.trim()}".` : 'This PDF has no words to search. Its pages may be scanned pictures.') + missed;
        paintMarks(false);
        return;
      }
    }
    if (!matches.length) return;
    if (currentMatch < 0) {
      currentMatch = -1;
      if (back) {
        for (let n = matches.length - 1; n >= 0 && currentMatch < 0; n--) if (matches[n].page <= index) currentMatch = n;
      } else currentMatch = matches.findIndex(m => m.page >= index);
      if (currentMatch < 0) currentMatch = back ? matches.length - 1 : 0;
    } else currentMatch = (currentMatch + (back ? -1 : 1) + matches.length) % matches.length;
    const m = matches[currentMatch];
    const missed = unread.size ? ` ${unread.size === 1 ? '1 page' : unread.size + ' pages'} could not be read and ${unread.size === 1 ? 'was' : 'were'} not searched.` : '';
    findNote.textContent = `${currentMatch + 1} of ${matches.length} (page ${m.page + 1})${missed ? '.' + missed : ''}`;
    if (m.page !== index) go(m.page);
    else paintMarks(true);
  }

  function openFind(): void {
    findBar.hidden = false;
    findInput.focus();
    findInput.select();
  }
  function closeFind(): void {
    findBar.hidden = true;
    searching++;
    paintMarks(false);
    stage.focus({ preventScroll: true });
  }
  on(findInput, 'input', () => {
    matchedQuery = null;
    matches = [];
    currentMatch = -1;
    findNote.textContent = '';
    paintMarks(false);
  }, app.signal);
  on(findInput, 'keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter') void find(event.shiftKey);
    else if (event.key === 'Escape') closeFind();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }, app.signal);
  on(findNext, 'click', () => void find(false), app.signal);
  on(findPrev, 'click', () => void find(true), app.signal);
  on(findClose, 'click', closeFind, app.signal);

  // ---- Print ----
  /** True while pages are being got ready to print (a second Print meanwhile is ignored). */
  let printing = false;
  /** Counts prints, so an earlier print ending (its afterprint, or this one replacing it) leaves the newer one's status alone. */
  let printSeq = 0;
  /** Set while pages are being got ready to print; Cancel printing (or Escape) aborts it. */
  let preparing: AbortController | null = null;
  on(cancelPrint, 'click', () => preparing?.abort(), app.signal);
  async function print(): Promise<void> {
    if (printing) return;
    printing = true;
    // Too many pages for one print: the person picks a range of them (the most that fit, from the start, to begin).
    const paper = doc.pages.map(paperSize);
    let from = 0;
    let to = doc.pages.length;
    let scales = printScales(paper);
    if (!scales) {
      let fit = 1;
      for (let lo = 1, hi = paper.length; lo <= hi;) {
        const mid = (lo + hi) >> 1;
        if (printScales(paper.slice(0, mid))) { fit = mid; lo = mid + 1; } else hi = mid - 1;
      }
      const tooMany = (range: { from: number; to: number }) => !printScales(paper.slice(range.from, range.to));
      const answer = await shell.dialogs.prompt({
        title: 'Print some of the pages',
        label: `This PDF has ${doc.pages.length} pages, too many to print in one go. Pages to print (at most about ${fit} at a time):`,
        value: `1-${fit}`, ok: 'Print',
        check: v => {
          const range = pageRange(v, doc.pages.length);
          if (typeof range === 'string') return range;
          return tooMany(range) ? `That is too many pages for one print: print about ${fit} at a time.` : null;
        },
      });
      const range = answer === null ? null : pageRange(answer, doc.pages.length);
      if (!range || typeof range === 'string' || app.signal.aborted) {
        printing = false;
        return;
      }
      from = range.from;
      to = range.to;
      scales = printScales(paper.slice(from, to))!;
    }
    const urls: string[] = [];
    const pages: HTMLElement[] = [];
    const mine = ++printSeq;
    const sizes = new Map<string, number>();
    const rules: string[] = [];
    const pictures: HTMLImageElement[] = [];
    let style: CSSStyleSheet | null = null;
    let cleaned = false;
    const stop = new AbortController();
    preparing = stop;
    cancelPrint.hidden = false;
    const going = () => !app.signal.aborted && !stop.signal.aborted;
    const endPreparing = () => {
      if (preparing === stop) preparing = null;
      // A hidden button keeps no focus: the page gets it back, so the PDF's keys (Ctrl+P again, PageDown) still work.
      if (document.activeElement === cancelPrint) stage.focus();
      cancelPrint.hidden = true;
    };
    /** Cancel printing was pressed: everything made so far is let go, and the status bar says so. */
    const cancelled = () => {
      cleanup();
      printing = false;
      if (!app.signal.aborted) status.textContent = pageStatus('Printing was cancelled');
    };
    /**
     * Lets go of what this print made: the page pictures and the paper sizes. Run when the print is over (the shared
     * printPages says when: afterprint, or the next print), never on a timer, as a browser whose print() returns at
     * once is still reading the pictures then.
     */
    const cleanup = () => {
      endPreparing();
      if (cleaned) return;
      cleaned = true;
      if (style) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== style);
      for (const u of urls) URL.revokeObjectURL(u);
      if (!app.signal.aborted && mine === printSeq) status.textContent = pageStatus();
    };
    /** Pages this viewer could not draw: left out of the print (the rest still print), each with its reason. */
    const missed: Array<{ page: number; why: string }> = [];
    try {
      for (let i = from; i < to; i++) {
        status.textContent = `Getting page ${i + 1} of ${doc.pages.length} ready to print...`;
        const page = doc.pages[i];
        const { w, h: ph } = paper[i];
        const scale = scales[i - from];
        const scratch = document.createElement('canvas');
        try {
          await renderPage(doc, page, scratch, scale, going);
        } catch (error) {
          scratch.width = scratch.height = 0;
          if (!going()) return cancelled();
          // One page this viewer cannot draw (an unsupported filter, a page past its limits) does not stop the rest.
          if (!(error instanceof PdfError)) throw error;
          missed.push({ page: i + 1, why: error.message });
          continue;
        }
        if (!going()) { scratch.width = scratch.height = 0; return cancelled(); }
        const blob = await new Promise<Blob | null>(done => scratch.toBlob(done, 'image/png'));
        scratch.width = scratch.height = 0;
        if (!going()) return cancelled();
        if (!blob) throw new Error('The browser could not turn a page into a picture to print.');
        const url = URL.createObjectURL(blob);
        urls.push(url);
        const key = `${w.toFixed(2)}x${ph.toFixed(2)}`;
        let k = sizes.get(key);
        if (k === undefined) {
          k = sizes.size;
          sizes.set(key, k);
          rules.push(`@page pdf-size-${k} { size: ${w.toFixed(2)}pt ${ph.toFixed(2)}pt; margin: 0; }`, `.pdf-print-size-${k} { page: pdf-size-${k}; }`);
        }
        const picture = h('img', { src: url, alt: '' });
        css(picture, { display: 'block', width: `${w.toFixed(2)}pt`, height: `${ph.toFixed(2)}pt` });
        pictures.push(picture);
        pages.push(h('div', { class: `print-sheet-page pdf-print-size-${k}`, 'data-pdf-print-page': String(i + 1) }, picture));
      }
      await Promise.all(pictures.map(p => p.decode().catch(() => {})));
      if (!going()) return cancelled();
      if (missed.length) {
        const names = missed.length === 1 ? `Page ${missed[0].page}` : `Pages ${missed.slice(0, 8).map(m => m.page).join(', ')}${missed.length > 8 ? ` and ${missed.length - 8} more` : ''}`;
        // One page: its reason in the viewer's own words, as a sentence of its own.
        const why = missed.length === 1 ? ` ${missed[0].why.replace(/([^.])$/, '$1.')}` : '';
        if (!pages.length) {
          cleanup();
          printing = false;
          await shell.dialogs.alert('Could not print the PDF', `${names} could not be drawn by this viewer.${why} There is nothing to print: you can download the PDF from File Explorer and print it from another program.`);
          return;
        }
        endPreparing();
        const rest = await shell.dialogs.confirm({
          title: 'Some pages cannot be printed',
          text: `${names} could not be drawn by this viewer.${why} ${missed.length === 1 ? 'It' : 'They'} would be left out; the other pages print as they are.`,
          ok: 'Print the rest',
          cancel: 'Cancel',
        });
        if (!rest || !going()) return cancelled();
      }
      endPreparing();
      style = new CSSStyleSheet();
      style.replaceSync(rules.join('\n'));
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, style];
      status.textContent = 'Printing at actual size...';
    } catch (error) {
      cleanup();
      printing = false;
      await shell.report('Could not print the PDF', error);
      return;
    }
    try {
      await printPages(pages, { onDone: cleanup });
    } catch (error) {
      cleanup();
      await shell.report('Could not print the PDF', error);
    } finally {
      // Another Print may start now; this one's pictures stay until its print is over.
      printing = false;
    }
  }

  async function show(): Promise<void> {
    const mine = ++generation;
    const page = doc.pages[index];
    pageBox.value = String(index + 1);
    prev.disabled = index === 0;
    next.disabled = index === doc.pages.length - 1;
    const size = scaleFor(page);
    status.textContent = 'Drawing...';
    try {
      const result = await renderPage(doc, page, canvas, size.scale, () => mine === generation);
      if (mine !== generation) return;
      css(canvas, { width: size.width });
      css(sheet, { width: size.width });
      textEl.textContent = result.text;
      texts[index] = result.text;
      shownBoxes = result.boxes;
      shownWidth = size.width;
      status.textContent = pageStatus(result.note);
      paintMarks(true);
    } catch (error) {
      if (mine !== generation) return;
      shownBoxes = [];
      marks.replaceChildren();
      // The page before is not left showing under this page's number (the worker draws a page whole or not at all).
      canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      textEl.textContent = '';
      status.textContent = 'This page could not be drawn.';
      if (error instanceof PdfError) status.textContent = error.message;
      else console.error(error);
    }
  }

  const go = (i: number) => {
    const clamped = Math.max(0, Math.min(doc.pages.length - 1, i));
    // The page box always ends up showing the page shown, even when what was typed is out of range.
    pageBox.value = String(clamped + 1);
    if (clamped === index && generation) return;
    index = clamped;
    stage.scrollTop = 0;
    void show();
  };
  const setZoom = (z: number) => {
    zoom = Math.max(0.25, Math.min(4, z));
    void show();
  };
  const currentZoom = () => scaleFor(doc.pages[index]).css;
  on(prev, 'click', () => go(index - 1), app.signal);
  on(next, 'click', () => go(index + 1), app.signal);
  on(out, 'click', () => setZoom(currentZoom() / 1.25), app.signal);
  on(inn, 'click', () => setZoom(currentZoom() * 1.25), app.signal);
  on(fit, 'click', () => {
    zoom = 0;
    void show();
  }, app.signal);
  on(pageBox, 'change', () => {
    // The box's own number (so "1e1" is page 10, as the box shows it), and only a whole page number.
    const n = Number(pageBox.value);
    if (!pageBox.value.trim() || !Number.isInteger(n)) pageBox.value = String(index + 1);
    else go(n - 1);
  }, app.signal);
  on(app.root, 'keydown', (event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) return;
    if (event.key === 'PageDown' || (event.key === 'ArrowRight' && event.altKey)) go(index + 1);
    else if (event.key === 'PageUp' || (event.key === 'ArrowLeft' && event.altKey)) go(index - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(doc.pages.length - 1);
    else if (event.key === '+' || event.key === '=') setZoom(currentZoom() * 1.25);
    else if (event.key === '-') setZoom(currentZoom() / 1.25);
    else if (event.key === 'Escape' && preparing) preparing.abort();
    else if (event.key === 'Escape' && !findBar.hidden) closeFind();
    else return;
    event.preventDefault();
  }, app.signal);
  let lastWidth = stage.clientWidth;
  const observer = new ResizeObserver(() => {
    if (zoom === 0 && Math.abs(stage.clientWidth - lastWidth) > 8) {
      lastWidth = stage.clientWidth;
      void show();
    }
  });
  observer.observe(stage);
  app.signal.addEventListener('abort', () => {
    generation++;
    searching++;
    observer.disconnect();
  }, { once: true });
  acts.print = () => void print();
  acts.find = back => void find(back);
  acts.openFind = openFind;
  await show();
  stage.focus({ preventScroll: true });
}
