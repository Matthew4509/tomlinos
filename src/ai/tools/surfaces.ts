// What a document app offers the AI's tools (the Documents, Sheet and PDF groups): a small surface over the document
// open in one of its windows. The app makes it from its own code (its own find, its own commands, its own Undo), so the
// tools hold no second copy of any app's logic, and every change a surface makes is one step on that app's Undo.
//
// An app offers its surface with offerDocument(app, surface) when its window has a document; it goes when the window
// closes. The tool host (aichat/toolrun.ts) lists the surfaces of the open windows, front first (openSurface below).
// Nothing here saves a file: a changed document shows as unsaved in its window, and the person saves it.

/** A job on a text document (Write, Light Notes, Light Code). */
export type TextJob =
  | { op: 'insert'; text: string; where: Where; anchor: string }
  | { op: 'replace'; find: string; with: string; all: boolean; matchCase: boolean }
  | { op: 'format'; text: string; style: FormatStyle; level: number; all: boolean }
  | { op: 'table'; rows: string[][]; where: Where; anchor: string };

/** Where an insert goes: at the start or end of the document, or just before or after the words of `anchor`. */
export type Where = 'start' | 'end' | 'before' | 'after';
export const WHERE: readonly Where[] = ['end', 'start', 'after', 'before'];

export type FormatStyle = 'bold' | 'italic' | 'heading' | 'title' | 'bullet_list' | 'numbered_list' | 'normal';
export const FORMAT_STYLES: readonly FormatStyle[] = ['bold', 'italic', 'heading', 'title', 'bullet_list', 'numbered_list', 'normal'];

/** What a job did, or would do: how many places it changes, or why it cannot be done (words for the model). */
export type JobResult = { ok: true; places: number; note?: string } | { ok: false; why: string };

/** One heading of a document's outline. */
export interface OutlineEntry {
  level: number;
  text: string;
  line: number;
}

interface SurfaceBase {
  /** The app's id ("write", "editor", "notepadpro", "sheet", "pdf", "reader"). */
  readonly app: string;
  /** The document's name as its window shows it. */
  name(): string;
  /** The file it was opened from or saved to; null for one never saved. */
  path(): string | null;
  /** Another file the window holds (a tab of Light Code), by the file system's name key. */
  holds?(key: string): boolean;
  /** Brings that file to the front of the window (its tab). */
  choose?(key: string): void;
}

export interface TextSurface extends SurfaceBase {
  readonly kind: 'text';
  /** Write: real bold, headings, lists and tables. Otherwise they are written as Markdown marks, where `markdown` lets. */
  readonly rich: boolean;
  /** Whether a plain-text document takes Markdown marks (not a code file). Always true for Write. */
  markdown(): boolean;
  /** The text, a paragraph or line a line (Write gives its own Markdown of the document). */
  read(): string;
  outline(): OutlineEntry[];
  /** The lines (of read()) that hold the words, with each line's number. */
  find(words: string, matchCase: boolean): Array<{ line: number; text: string }>;
  /** What the job would do, changing nothing. */
  plan(job: TextJob): JobResult;
  /** Does the job as one step on the app's Undo. */
  apply(job: TextJob): JobResult;
}

/** A job on a workbook (Spreadsheet). `sheet` is a sheet's name, or '' for the one shown. */
export type SheetJob =
  | { op: 'write'; sheet: string; at: string; rows: string[][] }
  | { op: 'formula'; sheet: string; cell: string; formula: string }
  | { op: 'chart'; sheet: string; range: string; type: string; title: string };

export interface SheetInfo {
  sheets: Array<{ name: string; used: string | null; charts: number; shown: boolean }>;
  selected: string;
}

export interface SheetSurface extends SurfaceBase {
  readonly kind: 'sheet';
  info(): SheetInfo;
  /** The cells of `range` (the used part of the sheet when ''): each non-empty cell's address, what it shows and its formula. */
  read(sheet: string, range: string, most: number): { ok: true; sheet: string; range: string; cells: Array<{ at: string; shown: string; formula?: string }>; more: boolean } | { ok: false; why: string };
  plan(job: SheetJob): JobResult;
  apply(job: SheetJob): JobResult;
}

/** A document of pages to read (PDF Viewer), or a book in parts (Reader). Look only. */
export interface PageSurface extends SurfaceBase {
  readonly kind: 'pages';
  /** What one of its pages is called: "page" in a PDF, "part" of a book. */
  readonly unit: 'page' | 'part';
  /** How many pages it has (a book is read first, so this can take a moment). */
  pages(signal: AbortSignal): Promise<number>;
  /** The words of page `n` (from 1). */
  pageText(n: number, signal: AbortSignal): Promise<string>;
  /** Every page holding the words, with the stretch round each find. */
  find(words: string, signal: AbortSignal): Promise<Array<{ page: number; text: string }>>;
}

export type DocSurface = TextSurface | SheetSurface | PageSurface;

/** The surfaces of the open windows, by window id. */
const offered = new Map<string, DocSurface>();

/** Offers a window's document to the AI's tools until the window closes. A second offer replaces the first. */
export function offerDocument(app: { readonly id: string; readonly signal: AbortSignal }, surface: DocSurface): void {
  if (app.signal.aborted) return;
  const first = !offered.has(app.id);
  offered.set(app.id, surface);
  if (first) app.signal.addEventListener('abort', () => offered.delete(app.id), { once: true });
}

/** The surface a window offers, if any. */
export const openSurface = (windowId: string): DocSurface | undefined => offered.get(windowId);

/** The stretch of `text` round a find (start..end), on one line, for a find tool's list. */
export function around(text: string, start: number, end: number, room = 60): string {
  const from = Math.max(0, start - room);
  const to = Math.min(text.length, end + room);
  return `${from > 0 ? '...' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '...' : ''}`;
}
