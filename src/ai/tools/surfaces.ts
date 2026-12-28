// What a document app offers the AI's tools (the Documents, Sheet, PDF, Images and CAD groups): a small surface over the document
// open in one of its windows. The app makes it from its own code (its own find, its own commands, its own Undo), so the
// tools hold no second copy of any app's logic, and every change a surface makes is one step on that app's Undo.
//
// An app offers its surface with offerDocument(app, surface) when its window has a document; it goes when the window
// closes. The tool host (aichat/toolrun.ts) lists the surfaces of the open windows, front first (openSurface below).
// A change made here shows as unsaved in its window. The person saves it, unless they allow the AI to (saving, below).
import type { Picture } from './picture.ts';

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
  /**
   * Saving into the document's own file through the app's own Save (ai/tools/save.ts, only on a card or with
   * Auto-approve, or when "Allow auto-save" is on). Left out: a document only looked at.
   */
  saving?: { unsaved(): boolean; save(): Promise<boolean> };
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

/**
 * A shape for draw_shape. Every number is a percent of the picture, 0 to 100, from its top left: x of its width, y of
 * its height, and a radius of its shorter side (so a circle stays round on any picture).
 */
export interface ShapeSpec {
  kind: 'rect' | 'ellipse' | 'circle' | 'line' | 'arrow' | 'curve' | 'polygon' | 'star';
  /** rect, ellipse, line, arrow: x1 y1 x2 y2; curve: x1 y1 x2 y2 and how far it bends (+ down, - up); circle, star:
   *  the middle x y; polygon: x y of each corner. */
  points: number[];
  /** circle, star: the radius. */
  r?: number;
  /** A star's points. */
  tips?: number;
  /** Hex colours; null: none. A line's colour is its outline. */
  fill: string | null;
  outline: string | null;
  /** The outline's or line's width in pixels; null: one that suits the picture's size. */
  width: number | null;
}

export const TURNS = ['right', 'left', 'around', 'flip_left_right', 'flip_upside_down'] as const;
export type Turn = (typeof TURNS)[number];
export const IMAGE_FILTERS = ['greyscale', 'sepia', 'invert', 'blur', 'motion_blur', 'sharpen', 'reduce_noise', 'add_noise', 'pixelate', 'emboss', 'find_edges', 'vignette'] as const;
export type ImageFilter = (typeof IMAGE_FILTERS)[number];

/** A job on a picture open in Photo Editor. Places are in percent of the picture as ShapeSpec's; sizes in pixels. */
export type ImageJob =
  | { op: 'shapes'; shapes: ShapeSpec[] }
  /** x y: the middle of the words; size: their height in percent of the picture's height. */
  | { op: 'text'; text: string; x: number; y: number; size: number; colour: string; outline: string | null; bold: boolean }
  /** x y null: the whole layer (inside the selection); else the area of one colour round that point (the paint bucket). */
  | { op: 'fill'; x: number | null; y: number | null; colour: string; tolerance: number }
  | { op: 'crop'; x1: number; y1: number; x2: number; y2: number }
  | { op: 'resize'; width: number; height: number }
  | { op: 'rotate'; turn: Turn }
  /** Each -100 to 100, as Colours › Brightness and contrast has them. */
  | { op: 'adjust'; brightness: number; contrast: number; colour: number }
  /** amount 1 to 100: how strong, along the filter window's own main setting; null: the window's usual. */
  | { op: 'filter'; filter: ImageFilter; amount: number | null }
  | { op: 'layer'; name: string };

export interface ImageInfo {
  width: number;
  height: number;
  /** Bottom first. `text`: the words of a text layer. */
  layers: Array<{ name: string; visible: boolean; opacity: number; mode: string; locked: boolean; text: string | null; mask: boolean }>;
  /** The layer the tools change (an index into layers). */
  active: number;
  /** True while Photo Editor paints on the active layer's mask. */
  onMask: boolean;
  /** The selection's box in pixels, or null. */
  selection: { x: number; y: number; w: number; h: number } | null;
  /** The main colours (hex, or null for see-through), each with its share from 0 to 1. */
  colours: Array<{ hex: string | null; share: number }>;
  /** The file's size in bytes, when it has one. */
  bytes: number | null;
  /** True when what shows is as saved. */
  saved: boolean;
  /** Undo steps there are. */
  undo: number;
}

/** A picture open in Photo Editor (editable) or Pictures (look only: change tools are told to open it in Photo Editor). */
export interface ImageSurface extends SurfaceBase {
  readonly kind: 'image';
  readonly editable: boolean;
  info(): Promise<ImageInfo>;
  /**
   * The picture as it shows, flattened and made small (ai/tools/picture.ts canvasPicture), for view_image; null when
   * nothing shows or the browser will not read it back.
   */
  picture(): Promise<Picture | null>;
  /** What the job would do, changing nothing (places: how many things it draws). */
  plan(job: ImageJob): JobResult;
  /** Does the job as one step on Photo Editor's Undo. */
  apply(job: ImageJob, signal: AbortSignal, card?: object): Promise<JobResult>;
}

/**
 * A dimension for cad_dimension, in the drawing's units. Linear ones measure from x1 y1 to x2 y2, their line `offset`
 * away on `side` (aligned: left or right walking from the first point to the second); radius and diameter ones measure
 * the circle round x y, their number put out along `angle` (degrees). `text`: '' for the measured size, else the words
 * shown (<> stands for the size).
 */
export type CadDim =
  | { kind: 'horizontal' | 'vertical' | 'aligned'; x1: number; y1: number; x2: number; y2: number; side: CadSide; offset: number; text: string }
  | { kind: 'radius' | 'diameter'; x: number; y: number; r: number; angle: number; text: string };
export type CadSide = 'above' | 'below' | 'left' | 'right';

/**
 * A job on a drawing open in CAD Draft. Every number is in the drawing's own units (millimetres or inches, as it is
 * set), from its 0,0: x across to the right, y UP (as on paper, not down as in a picture); angles in degrees,
 * anticlockwise from pointing right.
 */
export type CadJob =
  /** Lines joining the points in turn (back to the first when closed), as separate lines or one polyline. */
  | { op: 'lines'; points: Array<[number, number]>; closed: boolean; polyline: boolean }
  /** A rectangle (one closed polyline) from x0 y0 to x1 y1, its corners rounded by r (0: square). */
  | { op: 'rect'; x0: number; y0: number; x1: number; y1: number; r: number }
  /** Circles (one, or a pattern of holes). */
  | { op: 'circles'; circles: Array<{ x: number; y: number; r: number }> }
  /** An arc round x y, from `start` anticlockwise to `end` (degrees). */
  | { op: 'arc'; x: number; y: number; r: number; start: number; end: number }
  | { op: 'dims'; dims: CadDim[] }
  /** Words whose foot is at x y (left end, middle or right end by `align`); h null: the drawing's text height. */
  | { op: 'text'; text: string; x: number; y: number; h: number | null; angle: number; align: 'left' | 'centre' | 'right' }
  /** The layer new shapes go on: made when there is none of that name; colour (by name) and line type set when given. */
  | { op: 'layer'; name: string; colour: string | null; lineType: string | null };

export interface CadInfo {
  units: 'mm' | 'inch';
  /** Colours by name; items: how many are on it. */
  layers: Array<{ name: string; colour: string; lineType: string; on: boolean; locked: boolean; items: number }>;
  /** The layer new shapes go on. */
  current: string;
  /** How many items of each kind, by the names Utils › List gives them. */
  counts: Array<{ type: string; n: number }>;
  items: number;
  /** The box round every item, or null. */
  extent: { x0: number; y0: number; x1: number; y1: number } | null;
  workpiece: { w: number; h: number } | null;
  /** Items reaching outside the workpiece. */
  outside: number;
  textH: number;
  dimH: number;
  dp: number;
  saved: boolean;
  undo: number;
}

/** A drawing open in CAD Draft. */
export interface CadSurface extends SurfaceBase {
  readonly kind: 'cad';
  info(): CadInfo;
  /** One line a drawing item, oldest first, as Utils › List says them (the layer named only: null for all). */
  list(layer: string | null): string[];
  /** The newest rectangle in the drawing (a closed polyline whose corners are square to the axes), or null. */
  lastRect(): { x0: number; y0: number; x1: number; y1: number } | null;
  /** The newest circle in the drawing, or null. */
  lastCircle(): { x: number; y: number; r: number } | null;
  /** What the job would do, changing nothing (places: how many items it adds). */
  plan(job: CadJob): JobResult;
  /**
   * Does the job through CAD Draft's own model code. Every job of one card (`card`) is ONE step on CAD Draft's Undo,
   * so one Ctrl+Z takes back all the person allowed at once, and only that.
   */
  apply(job: CadJob, card: object): JobResult;
}

export type DocSurface = TextSurface | SheetSurface | PageSurface | ImageSurface | CadSurface;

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
