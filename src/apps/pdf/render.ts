// Drawing one PDF page onto a canvas: paths, colours, text, pictures and nested "form" pieces. Our own code.
// Not drawn: gradients and patterns (a flat grey stands in), soft masks, blend modes. Annotations and filled-in form
// fields are drawn from their saved look (the appearance stream). A filled-in form field with no saved look has its
// value drawn plainly (text in a plain font, a tick for a ticked box); one that cannot be drawn so is named in the note.
// A page is stopped, with a note, if it is too complicated (operation or time limit) so a hostile file cannot hang the tab.
import { Cmd, Dict, Lexer, Name, PStr, Stream, type Obj, type Page, type PdfDocument } from './objects.ts';
import { loadFont, type PdfFont } from './fonts.ts';
import { Budget, BudgetSpent } from '../../core/budget.ts';

/** The most annotations (notes, form fields, stamps) drawn on one page; past it the page's note says how many are not. */
export const MAX_ANNOTATIONS = 2000;

const MAX_OPS = 2_500_000;
/** A page's time budget: past it, what is drawn so far is shown with a note. The worker's limit is set from it (drawguard.ts). */
export const MAX_MS = 10_000;
const MAX_FORM_DEPTH = 10;
const MAX_IMAGE_PIXELS = 40_000_000;
/** The most a page's joined contents may hold: the limit one unpacked stream has (objects.ts). */
const MAX_CONTENTS = 160 * 1024 * 1024;
/** Letters drawn on one page: as many as the page's text keeps for Find and copying (more is a crafted file). */
const MAX_LETTERS = 300_000;
/** Numbers, names and strings in a row with no operator to use them: nothing a real page has; past it, the rest is junk. */
const MAX_LOOSE_OPERANDS = 100_000;
/** An Indexed colour table has at most 256 colours (PDF 8.6.6.3), whatever the file claims. */
const MAX_PALETTE = 256;
/** The most letters of one form field's value drawn without a saved look. */
const MAX_FIELD_LETTERS = 10_000;

/** A PDF text string as letters (PDF 7.9.2.2): UTF-16BE or UTF-8 after a byte-order mark, otherwise one byte a letter. */
export function pdfTextString(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes.subarray(3));
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

type Matrix = [number, number, number, number, number, number];
const mul = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];

interface GState {
  fill: string;
  stroke: string;
  fillSpace: string;
  strokeSpace: string;
  alpha: number;
  strokeAlpha: number;
  font: PdfFont | null;
  size: number;
  charSpace: number;
  wordSpace: number;
  hScale: number;
  leading: number;
  rise: number;
  mode: number;
  /** "0 w": the thinnest line the screen can show (one pixel), whatever the zoom. */
  hair: boolean;
}

export interface RenderResult {
  text: string;
  note: string | null;
  /**
   * Where each letter of `text` was drawn, for Find: runs of six numbers (offset in `text`, its length, then x, y,
   * width and height in canvas pixels). Empty when the canvas cannot say where it drew (the tests' stand-in).
   */
  boxes: number[];
}

const MAX_BOXES = 300_000;

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const rgb = (r: number, g: number, b: number) => `rgb(${clamp255(r * 255)},${clamp255(g * 255)},${clamp255(b * 255)})`;
const gray = (g: number) => rgb(g, g, g);
const cmyk = (c: number, m: number, y: number, k: number) => rgb((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k));

function colourFrom(space: string, n: number[]): string {
  if (space === 'pattern') return 'rgb(128,128,128)';
  if (n.length === 1) return space === 'separation' ? gray(1 - n[0]) : gray(n[0]);
  if (n.length === 3) return rgb(n[0], n[1], n[2]);
  if (n.length === 4) return cmyk(n[0], n[1], n[2], n[3]);
  return 'rgb(0,0,0)';
}

/** A canvas to draw on: one on the page, or an OffscreenCanvas in the PDF worker (drawjob.ts), which has no document. */
export interface Surface {
  width: number;
  height: number;
  getContext(id: '2d'): unknown;
}

/**
 * A canvas of `width` by `height` for work nobody sees (measuring letters, unpacking a picture): an OffscreenCanvas in
 * the worker, where there is no document to make one from.
 */
function scratchCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof document === 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Draws `page` into `canvas` at `scale` (pixels per PDF point, already including the screen's pixel ratio). With
 * `textOnly` only its words are wanted (Find): the same run of the page, but its pictures are not unpacked or drawn.
 */
export async function renderPage(
  doc: PdfDocument,
  page: Page,
  canvas: Surface,
  scale: number,
  isCurrent: () => boolean,
  options: { textOnly?: boolean } = {},
): Promise<RenderResult> {
  const [x0, y0, x1, y1] = page.box;
  const rotated = page.rotate === 90 || page.rotate === 270;
  const w = (x1 - x0) * scale;
  const h = (y1 - y0) * scale;
  canvas.width = Math.max(1, Math.round(rotated ? h : w));
  canvas.height = Math.max(1, Math.round(rotated ? w : h));
  // An OffscreenCanvas's drawing is the page canvas's, less the parts that need a document (focus rings and the like),
  // none of which are used here.
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
  if (!ctx) return { text: '', note: 'The browser would not give this viewer a drawing surface.', boxes: [] };
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // PDF space has y going up; move the origin to the bottom-left of the box and flip, turning for /Rotate.
  ctx.save();
  if (page.rotate === 90) ctx.transform(0, 1, -1, 0, canvas.width, 0);
  else if (page.rotate === 180) ctx.transform(-1, 0, 0, -1, canvas.width, canvas.height);
  else if (page.rotate === 270) ctx.transform(0, -1, 1, 0, 0, canvas.height);
  ctx.transform(scale, 0, 0, -scale, -x0 * scale, y1 * scale);
  ctx.rect(x0, y0, x1 - x0, y1 - y0);
  ctx.clip();
  ctx.beginPath();

  const run = new Run(doc, ctx, isCurrent, !!options.textOnly);
  const contents = doc.resolve(page.dict.map.get('Contents'));
  const parts = Array.isArray(contents) ? contents : [contents];
  const chunks: Uint8Array[] = [];
  let total = 0;
  // The page's pieces are joined no larger than one unpacked stream may be: a list naming one large stream many times
  // (or many large ones) would otherwise be joined into one enormous copy and read for minutes.
  for (const part of parts) {
    const s = doc.resolve(part as Obj);
    if (s instanceof Stream) {
      const bytes = await doc.streamData(s);
      if (total + bytes.length + 1 > MAX_CONTENTS) {
        run.note = 'This page is larger than this viewer will draw, so only the first part is shown.';
        break;
      }
      chunks.push(bytes, Uint8Array.of(10));
      total += bytes.length + 1;
    }
  }
  let all: Uint8Array;
  if (chunks.length === 2) all = chunks[0];
  else {
    all = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.length;
    }
  }
  try {
    await run.execute(all, page.resources, 0);
    await run.annotations(page.dict);
  } catch (error) {
    if (!(error instanceof Stop) && !(error instanceof BudgetSpent)) throw error;
  }
  if (!run.abandoned) ctx.restore();
  const text = run.text.join('').slice(0, MAX_LETTERS);
  const boxes: number[] = [];
  for (let i = 0; i < run.boxes.length; i += 6) if (run.boxes[i] + run.boxes[i + 1] <= text.length) for (let k = 0; k < 6; k++) boxes.push(run.boxes[i + k]);
  return { text, note: run.note, boxes };
}

class Stop extends Error {}

class Run {
  text: string[] = [];
  /** The length of text joined, kept as it grows. */
  private length = 0;
  boxes: number[] = [];
  note: string | null = null;
  /** The page's limits (core/budget.ts): operations, letters and time. */
  private budget = new Budget(MAX_MS);
  private state: GState = {
    fill: '#000', stroke: '#000', fillSpace: 'gray', strokeSpace: 'gray', alpha: 1, strokeAlpha: 1,
    font: null, size: 0, charSpace: 0, wordSpace: 0, hScale: 1, leading: 0, rise: 0, mode: 0, hair: false,
  };
  /**
   * A newer drawing of this canvas has started. This one stops without touching the canvas again: its restore() would
   * pop the newer drawing's own saved state, and the rest of that page would be drawn unscaled and unflipped.
   */
  abandoned = false;
  private gone(): boolean {
    if (!this.isCurrent()) this.abandoned = true;
    return this.abandoned;
  }
  private stack: GState[] = [];
  private tm: Matrix = [1, 0, 0, 1, 0, 0];
  private tlm: Matrix = [1, 0, 0, 1, 0, 0];
  private measureCtx: CanvasRenderingContext2D | null = null;
  /** Widths already measured on this page, by face and letter. */
  private measured = new Map<string, number>();
  /**
   * Pictures already unpacked on this page: one drawn many times is unpacked once. A stencil mask takes the fill
   * colour, so it is kept by colour as well.
   */
  private pictures = new Map<Stream, Map<unknown, Map<string, CanvasImageSource | null>>>();
  private keptPixels = 0;
  private lastY: number | null = null;
  /** Where the last letter read on the current line ended (text space x), to tell a word gap from letters set close. */
  private lastEnd: number | null = null;

  private doc: PdfDocument;
  private ctx: CanvasRenderingContext2D;
  private isCurrent: () => boolean;
  /** Only the words are wanted: pictures are passed over. */
  private textOnly: boolean;

  constructor(doc: PdfDocument, ctx: CanvasRenderingContext2D, isCurrent: () => boolean, textOnly = false) {
    this.doc = doc;
    this.ctx = ctx;
    this.isCurrent = isCurrent;
    this.textOnly = textOnly;
  }

  private add(piece: string): void {
    this.text.push(piece);
    this.length += piece.length;
  }

  /** Notes where the letter about to be drawn sits on the canvas: its box in text space (y up), through the canvas's matrix. */
  private place(piece: string, width: number): void {
    const ctx = this.ctx as CanvasRenderingContext2D & { getTransform?: () => DOMMatrix };
    if (typeof ctx.getTransform !== 'function' || this.boxes.length >= MAX_BOXES * 6) return;
    const m = ctx.getTransform();
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [x, y] of [[0, -0.22], [width, -0.22], [0, 0.9], [width, 0.9]]) {
      xs.push(m.a * x + m.c * y + m.e);
      ys.push(m.b * x + m.d * y + m.f);
    }
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    this.boxes.push(this.length, piece.length, left, top, Math.max(...xs) - left, Math.max(...ys) - top);
  }

  private stop(note: string): never {
    this.note ??= note;
    throw new Stop();
  }

  /** Counts one more of `name` against its limit; past it, the page stops with `note`. */
  private count(name: string, max: number, note: string): number {
    try {
      return this.budget.count(name, max, note);
    } catch {
      return this.stop(note);
    }
  }

  /** The page's time limit, looked at between operations and inside any step that can take long on its own. */
  private checkTime(): void {
    if (this.budget.elapsed() > this.budget.ms) this.stop('This page took too long to draw, so only part of it is shown.');
  }

  async execute(bytes: Uint8Array, resources: Dict | null, depth: number): Promise<void> {
    const doc = this.doc;
    const ctx = this.ctx;
    const lexer = new Lexer(bytes, 0);
    let args: Obj[] = [];
    let pathOpen = false;
    let clipRule: 'nonzero' | 'evenodd' | null = null;
    const baseStack = this.stack.length;
    if (this.gone()) throw new Stop();
    const num = (i: number) => (typeof args[i] === 'number' ? (args[i] as number) : 0);
    const fonts = doc.dict(resources?.map.get('Font'));
    const xobjects = doc.dict(resources?.map.get('XObject'));
    const extg = doc.dict(resources?.map.get('ExtGState'));
    const paint = async (fill: boolean, stroke: boolean, rule: 'nonzero' | 'evenodd') => {
      const s = this.state;
      if (fill) {
        ctx.globalAlpha = s.alpha;
        ctx.fillStyle = s.fill;
        ctx.fill(rule);
      }
      if (stroke) {
        if (s.hair && typeof ctx.getTransform === 'function') {
          const m = ctx.getTransform();
          ctx.lineWidth = 1 / (Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1);
        }
        ctx.globalAlpha = s.strokeAlpha;
        ctx.strokeStyle = s.stroke;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (clipRule) {
        ctx.clip(clipRule);
        clipRule = null;
      }
      ctx.beginPath();
      pathOpen = false;
    };
    let loose = 0;
    for (;;) {
      const tok = lexer.read(false);
      if (tok === undefined) break;
      if (!(tok instanceof Cmd)) {
        args.push(tok);
        if (args.length > 64) args.shift();
        // Operands are counted too, so a page of numbers with no operator is stopped like any other.
        if (++loose > MAX_LOOSE_OPERANDS) this.stop('This page holds data this viewer cannot read, so only the first part is shown.');
        if ((loose & 4095) === 0) this.checkTime();
        continue;
      }
      loose = 0;
      const ops = this.count('ops', MAX_OPS, 'This page is very complicated, so only the first part is shown.');
      if (ops % 500 === 0) {
        this.checkTime();
        if (ops % 4000 === 0) {
          await new Promise(r => setTimeout(r, 0));
          if (this.gone()) throw new Stop();
        }
      }
      const s = this.state;
      switch (tok.cmd) {
        case 'q': this.stack.push({ ...s }); ctx.save(); break;
        case 'Q': if (this.stack.length > baseStack) { this.state = this.stack.pop()!; ctx.restore(); } break;
        case 'cm': ctx.transform(num(0), num(1), num(2), num(3), num(4), num(5)); break;
        case 'w': s.hair = num(0) <= 0; ctx.lineWidth = Math.max(num(0), 0.01); break;
        case 'J': ctx.lineCap = (['butt', 'round', 'square'] as const)[num(0)] ?? 'butt'; break;
        case 'j': ctx.lineJoin = (['miter', 'round', 'bevel'] as const)[num(0)] ?? 'miter'; break;
        case 'M': ctx.miterLimit = Math.max(num(0), 1); break;
        case 'd': {
          const list = Array.isArray(args[0]) ? (args[0] as Obj[]).filter((x): x is number => typeof x === 'number' && x >= 0) : [];
          ctx.setLineDash(list.some(x => x > 0) ? list : []);
          ctx.lineDashOffset = num(1);
          break;
        }
        case 'gs': {
          const g = doc.dict(extg?.map.get((args[0] as Name)?.name));
          if (g) {
            const lw = doc.resolve(g.map.get('LW'));
            if (typeof lw === 'number') ctx.lineWidth = Math.max(lw, 0.01);
            const ca = doc.resolve(g.map.get('ca'));
            if (typeof ca === 'number') s.alpha = Math.max(0, Math.min(1, ca));
            const cs = doc.resolve(g.map.get('CA'));
            if (typeof cs === 'number') s.strokeAlpha = Math.max(0, Math.min(1, cs));
          }
          break;
        }
        // Paths
        case 'm': ctx.moveTo(num(0), num(1)); pathOpen = true; break;
        case 'l': ctx.lineTo(num(0), num(1)); break;
        case 'c': ctx.bezierCurveTo(num(0), num(1), num(2), num(3), num(4), num(5)); break;
        case 'v': ctx.bezierCurveTo(num(0), num(1), num(0), num(1), num(2), num(3)); break;
        case 'y': ctx.bezierCurveTo(num(0), num(1), num(2), num(3), num(2), num(3)); break;
        case 'h': ctx.closePath(); break;
        case 're': ctx.rect(num(0), num(1), num(2), num(3)); pathOpen = true; break;
        case 'S': await paint(false, true, 'nonzero'); break;
        case 's': ctx.closePath(); await paint(false, true, 'nonzero'); break;
        case 'f': case 'F': await paint(true, false, 'nonzero'); break;
        case 'f*': await paint(true, false, 'evenodd'); break;
        case 'B': await paint(true, true, 'nonzero'); break;
        case 'B*': await paint(true, true, 'evenodd'); break;
        case 'b': ctx.closePath(); await paint(true, true, 'nonzero'); break;
        case 'b*': ctx.closePath(); await paint(true, true, 'evenodd'); break;
        case 'n': await paint(false, false, 'nonzero'); break;
        case 'W': clipRule = 'nonzero'; break;
        case 'W*': clipRule = 'evenodd'; break;
        // Colour
        case 'g': s.fill = gray(num(0)); s.fillSpace = 'gray'; break;
        case 'G': s.stroke = gray(num(0)); s.strokeSpace = 'gray'; break;
        case 'rg': s.fill = rgb(num(0), num(1), num(2)); s.fillSpace = 'rgb'; break;
        case 'RG': s.stroke = rgb(num(0), num(1), num(2)); s.strokeSpace = 'rgb'; break;
        case 'k': s.fill = cmyk(num(0), num(1), num(2), num(3)); s.fillSpace = 'cmyk'; break;
        case 'K': s.stroke = cmyk(num(0), num(1), num(2), num(3)); s.strokeSpace = 'cmyk'; break;
        case 'cs': case 'CS': {
          const name = args[0] instanceof Name ? args[0].name : '';
          const csRes = doc.dict(resources?.map.get('ColorSpace'));
          const def = name && csRes ? doc.resolve(csRes.map.get(name)) : null;
          let kind = name.toLowerCase().replace('device', '');
          if (Array.isArray(def) && def[0] instanceof Name) kind = def[0].name === 'Separation' ? 'separation' : def[0].name === 'Pattern' ? 'pattern' : kind;
          if (kind === 'pattern') kind = 'pattern';
          if (tok.cmd === 'cs') s.fillSpace = kind; else s.strokeSpace = kind;
          break;
        }
        case 'sc': case 'scn': case 'SC': case 'SCN': {
          const n = args.filter((x): x is number => typeof x === 'number');
          const fillOp = tok.cmd === 'sc' || tok.cmd === 'scn';
          const space = fillOp ? s.fillSpace : s.strokeSpace;
          const colour = n.length ? colourFrom(args.some(a => a instanceof Name) ? 'pattern' : space, n) : 'rgb(128,128,128)';
          if (fillOp) s.fill = colour; else s.stroke = colour;
          break;
        }
        // Text
        case 'BT': this.tm = [1, 0, 0, 1, 0, 0]; this.tlm = [1, 0, 0, 1, 0, 0]; break;
        case 'ET': break;
        case 'Tf': {
          const name = args[0] instanceof Name ? args[0].name : '';
          const fd = doc.dict(fonts?.map.get(name));
          s.font = fd ? await loadFont(doc, fd) : null;
          s.size = num(1);
          break;
        }
        case 'Tc': s.charSpace = num(0); break;
        case 'Tw': s.wordSpace = num(0); break;
        case 'Tz': s.hScale = num(0) / 100; break;
        case 'TL': s.leading = num(0); break;
        case 'Ts': s.rise = num(0); break;
        case 'Tr': s.mode = num(0); break;
        case 'Td': this.moveText(num(0), num(1)); break;
        case 'TD': s.leading = -num(1); this.moveText(num(0), num(1)); break;
        case 'Tm': this.tm = [num(0), num(1), num(2), num(3), num(4), num(5)]; this.tlm = [...this.tm] as Matrix; break;
        case 'T*': this.moveText(0, -s.leading); break;
        case 'Tj': this.show(args[0]); break;
        case "'": this.moveText(0, -s.leading); this.show(args[0]); break;
        case '"': s.wordSpace = num(0); s.charSpace = num(1); this.moveText(0, -s.leading); this.show(args[2]); break;
        case 'TJ': {
          const list = Array.isArray(args[0]) ? args[0] : [];
          for (const item of list) {
            if (item instanceof PStr) this.show(item);
            else if (typeof item === 'number') {
              const adjust = (-item / 1000) * s.size * s.hScale;
              this.tm = mul([1, 0, 0, 1, adjust, 0], this.tm);
              if (item < -200 && this.text.length && !this.text[this.text.length - 1].endsWith(' ')) this.add(' ');
            }
          }
          break;
        }
        // Pictures and pieces
        case 'Do': {
          const name = args[0] instanceof Name ? args[0].name : '';
          const xo = doc.resolve(xobjects?.map.get(name));
          if (xo instanceof Stream) {
            const kind = (doc.get(xo.dict, 'Subtype') as Name | null)?.name;
            if (kind === 'Image') {
              if (!this.textOnly) await this.image(xo, resources);
            }
            else if (kind === 'Form' && depth < MAX_FORM_DEPTH) await this.form(xo, resources, depth);
            // A picture or piece can take long by itself: the time limit is looked at after every one.
            this.checkTime();
          }
          break;
        }
        case 'BI': {
          // An inline picture: its dictionary (short key names allowed), then ID, its data, and EI.
          const dict = new Dict();
          for (let n = 0; n < 256; n++) {
            const key = lexer.read(false);
            if (key === undefined || (key instanceof Cmd && key.cmd === 'ID')) break;
            if (!(key instanceof Name)) continue;
            const value = lexer.read(false);
            if (value === undefined || (value instanceof Cmd && value.cmd === 'ID')) break;
            dict.map.set(key.name, value);
          }
          const d = lexer.data;
          // One white-space byte follows ID; the data starts after it.
          const start = Math.min(d.length, lexer.pos + 1);
          // With no filter the data's length is known from the size, so bytes inside it that spell EI are passed over.
          let p = start;
          const w = doc.num(dict.map.get('W') ?? dict.map.get('Width'), 0);
          const h = doc.num(dict.map.get('H') ?? dict.map.get('Height'), 0);
          if (!dict.map.has('F') && !dict.map.has('Filter') && w > 0 && h > 0) {
            const mask = doc.resolve(dict.map.get('IM') ?? dict.map.get('ImageMask')) === true;
            const cs = doc.resolve(dict.map.get('CS') ?? dict.map.get('ColorSpace'));
            const csName = cs instanceof Name ? cs.name : '';
            const comps = mask ? 1 : ['RGB', 'DeviceRGB', 'CalRGB'].includes(csName) ? 3 : ['CMYK', 'DeviceCMYK'].includes(csName) ? 4 : 1;
            const bpc = mask ? 1 : doc.num(dict.map.get('BPC') ?? dict.map.get('BitsPerComponent'), 8);
            const size = Math.ceil((w * comps * bpc) / 8) * h;
            if (Number.isFinite(size) && start + size <= d.length) p = start + size;
          }
          const isSpace = (c: number | undefined) => c === undefined || c === 10 || c === 32 || c === 13 || c === 9 || c === 0 || c === 12;
          while (p < d.length - 1 && !(d[p] === 0x45 && d[p + 1] === 0x49 && (p === start || isSpace(d[p - 1])) && isSpace(d[p + 2]))) p++;
          const end = p > start && isSpace(d[p - 1]) ? p - 1 : p;
          lexer.pos = p + 2;
          if (end > start && !this.textOnly) {
            await this.image(new Stream(dict, d.subarray(start, end)), resources);
            this.checkTime();
          }
          break;
        }
        default: break;
      }
      args = [];
    }
    while (this.stack.length > baseStack) {
      this.state = this.stack.pop()!;
      ctx.restore();
    }
    void pathOpen;
  }

  private moveText(tx: number, ty: number): void {
    this.tlm = mul([1, 0, 0, 1, tx, ty], this.tlm);
    this.tm = [...this.tlm] as Matrix;
  }

  private measure(font: PdfFont, ch: string): number {
    const key = `${font.style} ${font.weight} 100px ${font.family}\n${ch}`;
    const known = this.measured.get(key);
    if (known !== undefined) return known;
    if (!this.measureCtx) this.measureCtx = scratchCanvas(1, 1).getContext('2d') as CanvasRenderingContext2D | null;
    const m = this.measureCtx!;
    m.font = `${font.style} ${font.weight} 100px ${font.family}`;
    const width = (m.measureText(ch).width / 100) * 1000;
    if (this.measured.size < 20_000) this.measured.set(key, width);
    return width;
  }

  private show(value: Obj | undefined): void {
    if (!(value instanceof PStr)) return;
    const s = this.state;
    const font = s.font;
    if (!font || !s.size) return;
    const ctx = this.ctx;
    const bytes = value.bytes;
    const step = font.twoByte ? 2 : 1;
    for (let i = 0; i + step <= bytes.length; i += step) {
      // One string can hold millions of letters: the page's letter limit and time limit are kept inside it too.
      const letters = this.count('letters', MAX_LETTERS, 'This page has more text than this viewer will draw, so only the first part is shown.');
      if ((letters & 1023) === 0) this.checkTime();
      const code = step === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
      const ch = font.text(code);
      let width = font.width(code);
      if (width === null) width = ch ? this.measure(font, ch) : 500;
      // A two-byte font with no map from its codes to letters: its letters cannot be drawn in a system face.
      if (!ch && font.twoByte) this.note ??= 'Some text on this page is in a font this viewer cannot read, so it is not shown.';
      const trm = mul([s.size * s.hScale, 0, 0, s.size, 0, s.rise], this.tm);
      let read = false;
      // Mode 3 (invisible) letters are words too: a scanner lays its OCR words over a scanned page that way. They are
      // read and placed for Find and the screen reader; mode 3 paints nothing (below).
      if (ch && ch.trim() !== '') {
        read = true;
        // Start a new line of extracted text when the baseline moves.
        const y = Math.round(this.tm[5]);
        const last = this.text.length ? this.text[this.text.length - 1] : '';
        if (this.lastY !== null && y !== this.lastY && this.text.length && !last.endsWith('\n')) this.add('\n');
        else if (this.lastY === y && this.lastEnd !== null && this.text.length && !last.endsWith(' ') && !last.endsWith('\n')) {
          // Two words placed apart on one line (a Td or Tm move, no space letter): a gap of more than a quarter of the
          // letter size is a space; letters set close (kerning, a word in pieces) stay together.
          if (this.tm[4] - this.lastEnd > 0.25 * s.size * Math.hypot(this.tm[0], this.tm[1])) this.add(' ');
        }
        this.lastY = y;
        ctx.save();
        ctx.transform(trm[0], trm[1], trm[2], trm[3], trm[4], trm[5]);
        this.place(ch, Math.max(0.2, width / 1000));
        ctx.scale(1, -1);
        ctx.font = `${font.style} ${font.weight} 1px ${font.family}`;
        ctx.globalAlpha = s.alpha;
        // Modes 4 to 6 paint as 0 to 2 and add the letters to the clip; 7 only clips, so nothing is painted.
        const paintMode = s.mode >= 4 && s.mode <= 6 ? s.mode - 4 : s.mode;
        if (paintMode === 1 || paintMode === 2) {
          ctx.strokeStyle = s.stroke;
          ctx.lineWidth = 0.02;
          ctx.strokeText(ch, 0, 0);
        }
        if (paintMode === 0 || paintMode === 2) {
          ctx.fillStyle = s.fill;
          ctx.fillText(ch, 0, 0);
        }
        ctx.restore();
        this.add(ch);
      } else if (ch === ' ' && this.text.length && !this.text[this.text.length - 1].endsWith(' ')) {
        this.add(' ');
      }
      const advance = ((width / 1000) * s.size + s.charSpace + (step === 1 && code === 32 ? s.wordSpace : 0)) * s.hScale;
      this.tm = mul([1, 0, 0, 1, advance, 0], this.tm);
      if (read || ch === ' ') this.lastEnd = this.tm[4];
    }
  }

  private async form(xo: Stream, resources: Dict | null, depth: number): Promise<void> {
    const doc = this.doc;
    const ctx = this.ctx;
    ctx.save();
    this.stack.push({ ...this.state });
    const m = doc.resolve(xo.dict.map.get('Matrix'));
    if (Array.isArray(m) && m.length >= 6) ctx.transform(...(m.slice(0, 6).map(v => doc.num(v, 0)) as Matrix));
    const b = doc.resolve(xo.dict.map.get('BBox'));
    if (Array.isArray(b) && b.length >= 4) {
      const v = b.slice(0, 4).map(x => doc.num(x, 0));
      ctx.beginPath();
      ctx.rect(Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.abs(v[2] - v[0]), Math.abs(v[3] - v[1]));
      ctx.clip();
      ctx.beginPath();
    }
    const savedTm = this.tm;
    const savedTlm = this.tlm;
    try {
      await this.execute(await doc.streamData(xo), doc.dict(xo.dict.map.get('Resources')) ?? resources, depth + 1);
    } finally {
      this.tm = savedTm;
      this.tlm = savedTlm;
      this.state = this.stack.pop() ?? this.state;
      if (!this.abandoned) ctx.restore();
    }
  }

  /** Each annotation's saved look (a filled-in field, a stamp, a signature, a highlight), drawn into its rectangle. */
  async annotations(pageDict: Dict): Promise<void> {
    const doc = this.doc;
    const ctx = this.ctx;
    const list = doc.resolve(pageDict.map.get('Annots'));
    if (!Array.isArray(list)) return;
    let notShown = 0;
    for (const item of list.slice(0, MAX_ANNOTATIONS)) {
      const a = doc.dict(item as Obj);
      if (!a) continue;
      const flags = doc.num(a.map.get('F'), 0);
      if (flags & (2 | 32)) continue; // Hidden, NoView
      const ap = doc.dict(a.map.get('AP'));
      let look = doc.resolve(ap?.map.get('N') ?? null);
      if (look instanceof Dict) {
        // A checkbox or radio button: one look per state, chosen by AS.
        const state = doc.resolve(a.map.get('AS') ?? null);
        look = state instanceof Name ? doc.resolve(look.map.get(state.name) ?? null) : null;
      }
      if (!(look instanceof Stream)) {
        if (!this.fieldWithoutLook(a)) notShown++;
        continue;
      }
      const rectObj = doc.resolve(a.map.get('Rect') ?? null);
      const boxObj = doc.resolve(look.dict.map.get('BBox') ?? null);
      if (!Array.isArray(rectObj) || rectObj.length < 4 || !Array.isArray(boxObj) || boxObj.length < 4) continue;
      const r = rectObj.slice(0, 4).map(v => doc.num(v, 0));
      const b = boxObj.slice(0, 4).map(v => doc.num(v, 0));
      const mObj = doc.resolve(look.dict.map.get('Matrix') ?? null);
      const m: Matrix = Array.isArray(mObj) && mObj.length >= 6 ? (mObj.slice(0, 6).map(v => doc.num(v, 0)) as Matrix) : [1, 0, 0, 1, 0, 0];
      // The look's box, through its own matrix, is fitted to the annotation's rectangle (PDF 12.5.5).
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]]) {
        xs.push(m[0] * x + m[2] * y + m[4]);
        ys.push(m[1] * x + m[3] * y + m[5]);
      }
      const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys), by1 = Math.max(...ys);
      const rx0 = Math.min(r[0], r[2]), rx1 = Math.max(r[0], r[2]), ry0 = Math.min(r[1], r[3]), ry1 = Math.max(r[1], r[3]);
      if (bx1 - bx0 <= 0 || by1 - by0 <= 0) continue;
      const sx = (rx1 - rx0) / (bx1 - bx0);
      const sy = (ry1 - ry0) / (by1 - by0);
      ctx.save();
      try {
        ctx.transform(sx, 0, 0, sy, rx0 - bx0 * sx, ry0 - by0 * sy);
        await this.form(look, null, 0);
      } finally {
        if (!this.abandoned) ctx.restore();
      }
    }
    if (notShown && !this.note) this.note = `${notShown === 1 ? 'One filled-in form field has' : `${notShown} filled-in form fields have`} no saved look that this viewer can draw, so ${notShown === 1 ? 'it is' : 'they are'} not shown.`;
    const past = list.length - MAX_ANNOTATIONS;
    if (past > 0) {
      const more = `This page has ${list.length.toLocaleString('en-GB')} notes, fields and stamps; the viewer draws the first ${MAX_ANNOTATIONS.toLocaleString('en-GB')}, so ${past.toLocaleString('en-GB')} ${past === 1 ? 'is' : 'are'} not shown.`;
      this.note = this.note ? `${this.note} ${more}` : more;
    }
  }

  /**
   * A form field (a widget) with no saved look: its value drawn plainly into its rectangle, as other viewers do. A text
   * or list field shows its words in a plain font, at the size and colour its /DA asks for; a ticked box a tick, a
   * chosen round button a dot. False when it has a value that cannot be drawn so (a signature); true otherwise,
   * including when there is nothing to draw (not a field, an empty field, a box not ticked).
   */
  private fieldWithoutLook(a: Dict): boolean {
    const doc = this.doc;
    const ctx = this.ctx;
    const sub = doc.resolve(a.map.get('Subtype') ?? null);
    if (!(sub instanceof Name) || sub.name !== 'Widget') return true;
    // A field's type, value and looks may sit on the widget or be inherited from the field above it (PDF 12.7.4).
    const inherited = (key: string): Obj => {
      let at: Dict | null = a;
      for (let i = 0; at && i < 12; i++) {
        const v = at.map.get(key);
        if (v !== undefined) return doc.resolve(v);
        at = doc.dict(at.map.get('Parent'));
      }
      return null;
    };
    const type = inherited('FT');
    const kind = type instanceof Name ? type.name : '';
    const flags = doc.num(inherited('Ff'), 0);
    const rectObj = doc.resolve(a.map.get('Rect') ?? null);
    if (!Array.isArray(rectObj) || rectObj.length < 4) return true;
    const r = rectObj.slice(0, 4).map(v => doc.num(v, 0));
    const x0 = Math.min(r[0], r[2]), x1 = Math.max(r[0], r[2]), y0 = Math.min(r[1], r[3]), y1 = Math.max(r[1], r[3]);
    const w = x1 - x0, hgt = y1 - y0;
    if (!(w > 0 && hgt > 0) || !Number.isFinite(w + hgt)) return true;
    const value = inherited('V');
    // The size and colour the field asks for ("/Helv 10 Tf 0 0 1 rg"); 0 means fit the box.
    const da = inherited('DA');
    const daText = da instanceof PStr ? pdfTextString(da.bytes) : '';
    const sizeMatch = /(\d+(?:\.\d+)?)\s+Tf/.exec(daText);
    const colourMatch = /(?:^|\s)((?:[\d.]+\s+){1,4})(g|rg|k)(?:\s|$)/.exec(daText);
    const colour = colourMatch ? colourFrom(colourMatch[2] === 'g' ? 'gray' : colourMatch[2] === 'k' ? 'cmyk' : 'rgb', colourMatch[1].trim().split(/\s+/).map(Number)) : '#000';
    const clipped = (draw: () => void) => {
      ctx.save();
      try {
        ctx.beginPath();
        ctx.rect(x0, y0, w, hgt);
        ctx.clip();
        ctx.beginPath();
        ctx.fillStyle = colour;
        ctx.strokeStyle = colour;
        draw();
      } finally {
        ctx.restore();
      }
    };
    if (kind === 'Btn') {
      if (flags & (1 << 16)) return true; // a push button has no value
      const as = doc.resolve(a.map.get('AS') ?? null);
      const radio = (flags & (1 << 15)) !== 0;
      // A round button's own "on" name is in its looks, which it has not got: only its AS can say it is the one chosen.
      const state = as instanceof Name ? as.name : !radio && value instanceof Name ? value.name : 'Off';
      if (state === 'Off') return true;
      const side = Math.min(w, hgt);
      const cx = x0 + w / 2, cy = y0 + hgt / 2;
      clipped(() => {
        ctx.beginPath();
        if (radio) {
          ctx.moveTo(cx + side * 0.25, cy);
          for (let i = 1; i <= 16; i++) ctx.lineTo(cx + Math.cos((i / 16) * 2 * Math.PI) * side * 0.25, cy + Math.sin((i / 16) * 2 * Math.PI) * side * 0.25);
          ctx.fill();
        } else {
          ctx.lineWidth = Math.max(0.5, side * 0.12);
          ctx.moveTo(cx - side * 0.3, cy);
          ctx.lineTo(cx - side * 0.08, cy - side * 0.25);
          ctx.lineTo(cx + side * 0.32, cy + side * 0.28);
          ctx.stroke();
        }
      });
      return true;
    }
    if (kind !== 'Tx' && kind !== 'Ch') return value === null || value === undefined;
    const words = value instanceof PStr ? pdfTextString(value.bytes)
      : Array.isArray(value) ? value.map(v => doc.resolve(v)).filter((v): v is PStr => v instanceof PStr).map(v => pdfTextString(v.bytes)).join(', ')
        : value instanceof Name ? value.name : '';
    if (!words) return true;
    const multiline = kind === 'Tx' && (flags & (1 << 12)) !== 0;
    const secret = kind === 'Tx' && (flags & (1 << 13)) !== 0;
    const shown = (secret ? '•'.repeat(Math.min(words.length, 64)) : words).slice(0, MAX_FIELD_LETTERS);
    const lines = multiline ? shown.split(/\r\n|\r|\n/) : [shown.replace(/[\r\n]+/g, ' ')];
    const asked = sizeMatch ? Number(sizeMatch[1]) : 0;
    const size = Math.max(2, Math.min(asked > 0 ? asked : multiline ? 12 : (hgt - 2) * 0.75, 100));
    const align = doc.num(inherited('Q'), 0);
    clipped(() => {
      ctx.font = `${size}px Helvetica, Arial, sans-serif`;
      lines.forEach((line, i) => {
        const width = ctx.measureText(line).width;
        const x = align === 1 ? x0 + (w - width) / 2 : align === 2 ? x1 - 2 - width : x0 + 2;
        // One line sits in the middle of the box; several run down from its top.
        const y = multiline ? y1 - 2 - size * (i + 1) + size * 0.22 : y0 + (hgt - size) / 2 + size * 0.22;
        if (multiline && y < y0 - size) return;
        ctx.save();
        // PDF space has y going up: the letters are flipped back upright where they are drawn.
        ctx.transform(1, 0, 0, -1, x, y);
        ctx.fillText(line, 0, 0);
        ctx.restore();
      });
    });
    return true;
  }

  private async image(xo: Stream, resources: Dict | null): Promise<void> {
    const doc = this.doc;
    const ctx = this.ctx;
    const width = doc.num(xo.dict.map.get('Width') ?? xo.dict.map.get('W'), 0);
    const height = doc.num(xo.dict.map.get('Height') ?? xo.dict.map.get('H'), 0);
    if (width < 1 || height < 1 || width * height > MAX_IMAGE_PIXELS) return;
    let source: CanvasImageSource | null = null;
    const isMask = doc.resolve(xo.dict.map.get('ImageMask') ?? xo.dict.map.get('IM')) === true;
    let byStream = this.pictures.get(xo);
    if (!byStream) this.pictures.set(xo, (byStream = new Map()));
    const key = isMask ? this.state.fill : '';
    const resKey = resources ?? this;
    let byRes = byStream.get(resKey);
    if (!byRes) byStream.set(resKey, (byRes = new Map()));
    if (byRes.has(key)) source = byRes.get(key) ?? null;
    else {
      try {
        const filter = doc.imageFilter(xo);
        if (filter === 'DCTDecode' || filter === 'DCT') {
          const bytes = await doc.streamData(xo);
          source = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
        } else if (filter === 'JPXDecode' || filter === 'CCITTFaxDecode' || filter === 'JBIG2Decode') {
          source = null;
        } else {
          source = await this.rawImage(xo, width, height, resources);
        }
      } catch (error) {
        if (error instanceof Stop) throw error;
        source = null;
      }
      // Kept up to the pixels of one largest picture, so a page of many different pictures holds no more than before.
      if (!source) byRes.set(key, null);
      else if (this.keptPixels + width * height <= MAX_IMAGE_PIXELS) {
        this.keptPixels += width * height;
        byRes.set(key, source);
      }
    }
    if (this.gone()) throw new Stop();
    ctx.save();
    ctx.globalAlpha = this.state.alpha;
    ctx.transform(1, 0, 0, -1, 0, 1);
    if (source) {
      ctx.drawImage(source, 0, 0, 1, 1);
    } else {
      // A picture in a form this viewer cannot read: a light box marks where it is.
      ctx.fillStyle = 'rgba(200,200,200,0.5)';
      ctx.fillRect(0, 0, 1, 1);
    }
    ctx.restore();
  }

  private async rawImage(xo: Stream, width: number, height: number, resources: Dict | null): Promise<CanvasImageSource | null> {
    const doc = this.doc;
    const data = await doc.streamData(xo);
    const bpc = doc.num(xo.dict.map.get('BitsPerComponent') ?? xo.dict.map.get('BPC'), 8);
    const isMask = doc.resolve(xo.dict.map.get('ImageMask') ?? xo.dict.map.get('IM')) === true;
    const out = new ImageData(width, height);
    this.checkTime();
    const px = out.data;
    const csObj = doc.resolve(xo.dict.map.get('ColorSpace') ?? xo.dict.map.get('CS'));
    let comps = 1;
    let palette: Uint8Array | null = null;
    let cmykSpace = false;
    const spaceName = (o: Obj): string => (o instanceof Name ? o.name : '');
    // An Indexed colour table may be kept in a stream of its own: read it now (the space is worked out without waiting).
    const tables = new Map<Stream, Uint8Array>();
    if (Array.isArray(csObj) && ['Indexed', 'I'].includes(spaceName(doc.resolve(csObj[0])))) {
      const lookup = doc.resolve(csObj[3]);
      if (lookup instanceof Stream) tables.set(lookup, await doc.streamData(lookup));
    }
    const resolveSpace = (o: Obj): void => {
      const named = spaceName(o);
      if (named === 'DeviceRGB' || named === 'RGB' || named === 'CalRGB') comps = 3;
      else if (named === 'DeviceCMYK' || named === 'CMYK') { comps = 4; cmykSpace = true; }
      else if (named === 'DeviceGray' || named === 'G' || named === 'CalGray') comps = 1;
      else if (Array.isArray(o)) {
        const kind = spaceName(doc.resolve(o[0]));
        if (kind === 'ICCBased') {
          const icc = doc.resolve(o[1]);
          comps = icc instanceof Stream ? doc.num(icc.dict.map.get('N'), 3) : 3;
          cmykSpace = comps === 4;
        } else if (kind === 'Indexed' || kind === 'I') {
          comps = 1;
          const base = doc.resolve(o[1]);
          const lookup = doc.resolve(o[3]);
          let baseComps = 3;
          const bn = spaceName(base);
          if (bn === 'DeviceGray' || bn === 'G') baseComps = 1;
          else if (bn === 'DeviceCMYK' || bn === 'CMYK') baseComps = 4;
          else if (Array.isArray(base) && spaceName(doc.resolve(base[0])) === 'ICCBased') {
            const icc = doc.resolve(base[1]);
            baseComps = icc instanceof Stream ? doc.num(icc.dict.map.get('N'), 3) : 3;
          }
          const table = lookup instanceof PStr ? lookup.bytes : lookup instanceof Stream ? tables.get(lookup) ?? new Uint8Array(0) : new Uint8Array(0);
          const bytes = table.length ? table : null;
          // At most the 256 colours a table can have (an index is one byte) are built: a table, or a highest index,
          // claiming millions of colours would otherwise build millions of entries.
          const colours = Math.max(1, Math.min(MAX_PALETTE, bytes ? Math.floor(bytes.length / baseComps) : Math.floor(doc.num(o[2], 255)) + 1));
          const raw = bytes ? bytes.subarray(0, colours * baseComps) : new Uint8Array(colours * baseComps);
          palette = new Uint8Array(colours * 4);
          for (let i = 0; i < colours && (i + 1) * baseComps <= raw.length; i++) {
            const v = Array.from(raw.subarray(i * baseComps, i * baseComps + baseComps), x => x / 255);
            const c = baseComps === 1 ? gray(v[0]) : baseComps === 4 ? cmyk(v[0], v[1], v[2], v[3]) : rgb(v[0], v[1], v[2]);
            const m = /(\d+),(\d+),(\d+)/.exec(c)!;
            palette.set([+m[1], +m[2], +m[3], 255], i * 4);
          }
        } else if (kind === 'Separation' || kind === 'DeviceN') comps = 1;
        else if (kind === 'CalRGB' || kind === 'Lab') comps = 3;
      } else if (typeof named === 'string' && named) {
        const csRes = doc.dict(resources?.map.get('ColorSpace'));
        const looked = csRes ? doc.resolve(csRes.map.get(named)) : null;
        if (looked) resolveSpace(looked);
      }
    };
    if (!isMask) resolveSpace(csObj);
    const rowBytes = Math.ceil((width * (isMask ? 1 : comps) * (isMask ? 1 : bpc)) / 8);
    if (data.length < rowBytes * height * 0.5 && data.length < rowBytes) return null;
    const sep = Array.isArray(csObj) && spaceName(doc.resolve(csObj[0])) === 'Separation';
    const decode = doc.resolve(xo.dict.map.get('Decode') ?? xo.dict.map.get('D'));
    const inverted = Array.isArray(decode) && doc.num(decode[0], 0) === 1;
    const fillRgb = /(\d+),(\d+),(\d+)/.exec(this.state.fill) ?? ['', '0', '0', '0'];
    const max = (1 << bpc) - 1;
    for (let y = 0; y < height; y++) {
      if ((y & 63) === 63) this.checkTime();
      const row = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        if (isMask) {
          const bit = (data[row + (x >> 3)] >> (7 - (x & 7))) & 1;
          const paintIt = inverted ? bit === 1 : bit === 0;
          px[o] = +fillRgb[1]; px[o + 1] = +fillRgb[2]; px[o + 2] = +fillRgb[3];
          px[o + 3] = paintIt ? 255 : 0;
          continue;
        }
        const sample = (c: number): number => {
          const idx = x * comps + c;
          if (bpc === 8) return data[row + idx] ?? 0;
          if (bpc === 16) return data[row + idx * 2] ?? 0;
          const bit = idx * bpc;
          const v = ((data[row + (bit >> 3)] ?? 0) >> (8 - bpc - (bit & 7))) & max;
          return palette ? v : Math.round((v * 255) / max);
        };
        if (palette) {
          const i = (bpc === 8 ? data[row + x] : sample(0)) ?? 0;
          px[o] = palette[i * 4] ?? 0; px[o + 1] = palette[i * 4 + 1] ?? 0; px[o + 2] = palette[i * 4 + 2] ?? 0; px[o + 3] = 255;
        } else if (comps === 3) {
          px[o] = sample(0); px[o + 1] = sample(1); px[o + 2] = sample(2); px[o + 3] = 255;
        } else if (comps === 4 || cmykSpace) {
          const k = 1 - sample(3) / 255;
          px[o] = (255 - sample(0)) * k; px[o + 1] = (255 - sample(1)) * k; px[o + 2] = (255 - sample(2)) * k; px[o + 3] = 255;
        } else {
          let g = sample(0);
          if (sep || inverted) g = 255 - g;
          px[o] = px[o + 1] = px[o + 2] = g;
          px[o + 3] = 255;
        }
      }
    }
    // A soft mask gives each pixel its opacity.
    const sm = doc.resolve(xo.dict.map.get('SMask'));
    if (sm instanceof Stream) {
      const sw = doc.num(sm.dict.map.get('Width'), 0);
      const sh = doc.num(sm.dict.map.get('Height'), 0);
      if (sw > 0 && sh > 0 && sw * sh <= MAX_IMAGE_PIXELS && (doc.get(sm.dict, 'BitsPerComponent') ?? 8) === 8 && !doc.imageFilter(sm)) {
        const mask = await doc.streamData(sm);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) px[(y * width + x) * 4 + 3] = mask[Math.floor((y * sh) / height) * sw + Math.floor((x * sw) / width)] ?? 255;
        }
      }
    }
    const canvas = scratchCanvas(width, height);
    (canvas.getContext('2d') as CanvasRenderingContext2D).putImageData(out, 0, 0);
    return canvas;
  }
}

export { Dict };
