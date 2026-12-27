// The PDF and Reader group (look only): read_pdf_page, find_in_pdf. A PDF open in PDF Viewer is read through the
// viewer's own reading of a page's words and its own Find (pdf.ts); a book opened from the files in Reader through the
// Reader's own reading of the file (reader.ts), in parts of about 3,000 letters. Nothing changes.
import { plural } from '../../../core/format.ts';
import { documentFor, openOf, named, plainWords } from '../opendoc.ts';
import { ToolRefused, type ToolContext, type ToolDef, type ToolGroup } from '../types.ts';
import type { PageSurface } from '../surfaces.ts';

const PATH = { type: 'string', description: 'The open PDF or book\'s file, like /Documents/manual.pdf (the one in front when not given)', maxLength: 1024 } as const;

/** The page count, with a book's reading fault given as words. */
async function pagesOf(doc: PageSurface, ctx: ToolContext): Promise<number> {
  try {
    return await doc.pages(ctx.signal);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ToolRefused(plainWords(error instanceof Error ? error.message : String(error)));
  }
}

const readPdfPage: ToolDef = {
  name: 'read_pdf_page', group: 'PDF and Reader', kind: 'look',
  description: 'Reads the words of one page of the PDF open in PDF Viewer (or one part of a book open in Reader).',
  parameters: { type: 'object', properties: { page: { type: 'integer', description: 'The page (or part), from 1', minimum: 1, maximum: 100_000 }, path: PATH }, required: ['page'] },
  async run(args, ctx) {
    const doc = await documentFor(args, ctx, 'pages');
    const count = await pagesOf(doc, ctx);
    const n = Number(args.page);
    if (n > count) throw new ToolRefused(`${named(doc)} has ${plural(count, doc.unit)}; there is no ${doc.unit} ${n}.`);
    const text = await doc.pageText(n, ctx.signal);
    if (ctx.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    if (!text.trim()) return { ok: true, words: `${doc.unit === 'page' ? 'Page' : 'Part'} ${n} of ${count} has no words to read${doc.unit === 'page' ? ' (it may be a scanned picture, or a page the viewer cannot read)' : ''}.` };
    const cut = text.length > ctx.readLimit;
    return {
      ok: true,
      words: `${doc.unit === 'page' ? 'Page' : 'Part'} ${n} of ${count} of ${named(doc)}${cut ? ` (its first ${ctx.readLimit} letters of ${text.length})` : ''}:`,
      data: { from: `read_pdf_page ${doc.path() ?? doc.name()} ${doc.unit} ${n}`, text: cut ? text.slice(0, ctx.readLimit) : text },
    };
  },
};

const findInPdf: ToolDef = {
  name: 'find_in_pdf', group: 'PDF and Reader', kind: 'look',
  description: 'Finds the pages of the open PDF (or parts of the open book) that hold the words, with the words round each.',
  parameters: { type: 'object', properties: { words: { type: 'string', description: 'Words to find', maxLength: 500 }, path: PATH }, required: ['words'] },
  async run(args, ctx) {
    const doc = await documentFor(args, ctx, 'pages');
    await pagesOf(doc, ctx);
    const found = await doc.find(String(args.words), ctx.signal);
    if (ctx.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    if (!found.length) return { ok: true, words: `“${String(args.words)}” is not in ${named(doc)}.` };
    const pages = new Set(found.map(f => f.page)).size;
    return {
      ok: true,
      words: `Found ${plural(found.length, 'time')} on ${plural(pages, doc.unit)} of ${named(doc)}${found.length >= 50 ? ' (the first 50)' : ''}:`,
      data: { from: `find_in_pdf ${doc.path() ?? doc.name()}`, text: found.map(f => `${doc.unit} ${f.page}: ${f.text}`).join('\n') },
    };
  },
};

export const pdfGroup: ToolGroup = {
  name: 'PDF and Reader',
  tools: [readPdfPage, findInPdf],
  offered: host => openOf(host, 'pages').length > 0,
};
