// The PDF Viewer's work done in its worker (drawworker.ts): the file is opened there once and each page drawn on an
// OffscreenCanvas, so a file made to take long keeps the worker busy, never the desktop. The page side (drawguard.ts)
// hands out one job at a time and stops the worker when a job runs past its time limit.
import { PdfDocument, PdfError } from './objects.ts';
import { renderPage, type RenderResult } from './render.ts';

export type DrawJob =
  /** Read the file (a copy of its bytes); answered with each page's box and turn. */
  | { kind: 'open'; id: number; bytes: Uint8Array }
  /** Draw a page at `scale`; with `picture`, the drawing is handed back (Find wants only the words). */
  | { kind: 'draw'; id: number; page: number; scale: number; picture: boolean }
  /** The drawing `id` is no longer wanted: it stops at its next pause (the renderer pauses every few thousand steps). */
  | { kind: 'drop'; id: number };

/** A page's box and turn: what the page side needs to size it, and to print it on its own paper. */
export interface PageSize {
  box: [number, number, number, number];
  rotate: number;
}

/** A page drawn: its words and where they are (RenderResult), and the picture (null when none was asked for). */
export interface Drawn extends RenderResult {
  picture: ImageBitmap | null;
}

export type DrawAnswer =
  /** Sent once, as the worker starts: whether it can draw here (an OffscreenCanvas with 2D drawing). */
  | { kind: 'ready'; canvas: boolean }
  | { kind: 'done'; id: number; ok: true; value: PageSize[] | Drawn }
  /** `pdf`: the words are the reader's own (PdfError), fit to show as they are. */
  | { kind: 'done'; id: number; ok: false; error: string; pdf: boolean };

/** Whether this worker can draw: an OffscreenCanvas that gives 2D drawing and hands its picture over. */
export function canDraw(): boolean {
  try {
    return typeof OffscreenCanvas === 'function' && !!new OffscreenCanvas(1, 1).getContext('2d') && typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function';
  } catch {
    return false;
  }
}

export class DrawSide {
  private doc: PdfDocument | null = null;
  /** Drawings under way, and the ones of them no longer wanted. */
  private running = new Set<number>();
  private dropped = new Set<number>();
  private readonly makeCanvas: () => OffscreenCanvas;
  private readonly post: (answer: DrawAnswer, transfer?: Transferable[]) => void;

  constructor(makeCanvas: () => OffscreenCanvas, post: (answer: DrawAnswer, transfer?: Transferable[]) => void) {
    this.makeCanvas = makeCanvas;
    this.post = post;
  }

  async handle(job: DrawJob): Promise<void> {
    if (job.kind === 'drop') {
      if (this.running.has(job.id)) this.dropped.add(job.id);
      return;
    }
    const { id } = job;
    try {
      if (job.kind === 'open') {
        this.doc = await PdfDocument.open(job.bytes);
        this.post({ kind: 'done', id, ok: true, value: this.doc.pages.map(p => ({ box: p.box, rotate: p.rotate })) });
        return;
      }
      const doc = this.doc;
      if (!doc) throw new Error('No PDF is open in the worker.');
      const page = doc.pages[job.page];
      if (!page) throw new PdfError('That page is not in this PDF.');
      this.running.add(id);
      const canvas = this.makeCanvas();
      const result = await renderPage(doc, page, canvas, job.scale, () => !this.dropped.has(id), { textOnly: !job.picture });
      const picture = job.picture && !this.dropped.has(id) ? canvas.transferToImageBitmap() : null;
      // The canvas is let go at once: its memory is the size of the page drawn.
      canvas.width = canvas.height = 0;
      const value: Drawn = { ...result, picture };
      this.post({ kind: 'done', id, ok: true, value }, picture ? [picture] : []);
    } catch (error) {
      this.post({ kind: 'done', id, ok: false, error: error instanceof Error ? error.message : String(error), pdf: error instanceof PdfError });
    } finally {
      this.running.delete(id);
      this.dropped.delete(id);
    }
  }
}
