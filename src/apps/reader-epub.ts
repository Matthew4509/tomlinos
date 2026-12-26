// An EPUB book as plain text for the Reader: the zip is read, its contents list (the OPF file) gives the order of the
// pages, and each page's words are taken out paragraph by paragraph. Nothing in the book is run or shown as a page:
// only its text is kept. Every page is parsed through the page's one Trusted Types policy (src/core/inert.ts) into a
// document that is never shown, so nothing in it runs or loads.
import { ArchiveError, readZip, type ArchiveEntry } from '../core/unzip.ts';
import { MAX_NESTING, nestsDeeper, parseInert } from '../core/inert.ts';

export interface PlainBook { title: string; author: string; text: string }

const MAX_BOOK_TEXT = 20 * 1024 * 1024;
/**
 * The most markup the pages of one book may unpack to in all. Each page is parsed in one go on the page's one thread,
 * so a book of many big pages with few words (which add little to the text kept) would hold the desktop again and
 * again: past this the rest of the book is not read, and the text says so.
 */
export const MAX_BOOK_MARKUP = 32 * 1024 * 1024;
/**
 * The most one file of the book may unpack to. A page is parsed in one go on the page's one thread (about a fifth of a
 * second a megabyte of dense markup), so a bigger one would hold the whole desktop still. It is checked on the size
 * the zip lists, before anything is unpacked; the unpacker holds the file to that size (a zip that lies is refused).
 */
export const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
/** Lets the desktop answer clicks and keys between one page and the next. */
const breathe = () => new Promise<void>(done => setTimeout(done, 0));

/**
 * A file of the book as text, in the encoding it says it is in, as XML is read: a byte mark (UTF-8, UTF-16 either way
 * round) first; then UTF-16 with no mark, known by its first "<" with a zero byte beside it; then the encoding its
 * XML declaration names (<?xml ... encoding="iso-8859-1"?>); else UTF-8. An encoding the browser does not know is read
 * as UTF-8.
 */
export function xmlText(bytes: Uint8Array): string {
  const [a, b, c] = bytes;
  let encoding = 'utf-8';
  if (a === 0xef && b === 0xbb && c === 0xbf) encoding = 'utf-8';
  else if (a === 0xff && b === 0xfe) encoding = 'utf-16le';
  else if (a === 0xfe && b === 0xff) encoding = 'utf-16be';
  else if (a === 0x3c && b === 0) encoding = 'utf-16le';
  else if (a === 0 && b === 0x3c) encoding = 'utf-16be';
  else {
    // The declaration is plain ASCII at the very start, so its first bytes can be read as such.
    const head = String.fromCharCode(...bytes.subarray(0, 200));
    const named = /^\s*<\?xml[^>]*?\bencoding\s*=\s*["']([A-Za-z0-9._-]{1,40})["']/.exec(head)?.[1];
    // A declaration saying UTF-16 over bytes that are not (no zero bytes, no mark) is wrong: they are read as UTF-8.
    if (named && !/^utf-?16/i.test(named)) encoding = named;
  }
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** A reason in plain words, shown to the person as it is. */
class BookError extends Error {}
const BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'tr', 'section', 'article', 'header', 'footer', 'dt', 'dd', 'figcaption']);

/** A path inside the zip, from a link relative to the file that holds it ("../Text/ch1.xhtml#top"). */
function resolve(fromFile: string, href: string): string {
  const parts = fromFile.split('/').slice(0, -1);
  let link = href.split('#')[0];
  try { link = decodeURIComponent(link); } catch { /* left as it is */ }
  for (const part of link.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/** The words of one page, a blank line between paragraphs; a heading stands on its own, and a table's cells keep a space between them. */
export function pageText(doc: Document): string {
  const out: string[] = [];
  let line = '';
  const flush = () => {
    const t = line.replace(/\s+/g, ' ').trim();
    if (t) out.push(t);
    line = '';
  };
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) line += child.nodeValue ?? '';
      else if (child.nodeType === 1) {
        const name = (child as Element).localName.toLowerCase();
        if (name === 'script' || name === 'style' || name === 'head') continue;
        if (name === 'br') { line += ' '; continue; }
        const block = BLOCKS.has(name);
        if (block) flush();
        walk(child);
        if (block) flush();
        // Cells are written with no space between them as often as not: "<td>Name</td><td>Age</td>".
        else if (name === 'td' || name === 'th') line += ' ';
      }
    }
  };
  walk(doc.body ?? doc.documentElement);
  flush();
  return out.join('\n\n');
}

/**
 * The book's title, author and words. A reason it cannot be read is in plain words; a fault inside the browser is kept
 * for the console and the person is told only that the book could not be read.
 */
export async function epubToText(bytes: Uint8Array, fallbackTitle: string, signal?: AbortSignal): Promise<PlainBook> {
  try {
    return await readBook(bytes, fallbackTitle, signal);
  } catch (error) {
    if (error instanceof BookError || error instanceof ArchiveError) throw error;
    if (signal?.aborted) throw new BookError('The book was not read: its window was closed.');
    console.error('Reader: an EPUB book could not be read:', error);
    throw new BookError('This book could not be read. It may be damaged, or not an EPUB book.');
  }
}

async function readBook(bytes: Uint8Array, fallbackTitle: string, signal?: AbortSignal): Promise<PlainBook> {
  // Read as a book, so a refusal of the whole zip speaks of a book and the Reader. Of two files of one name, the first
  // is read, as other EPUB readers do.
  const entries = new Map<string, ArchiveEntry>();
  for (const e of readZip(bytes, 'book')) {
    const path = e.parts.join('/');
    if (!e.folder && !entries.has(path)) entries.set(path, e);
  }
  const decode = async (path: string): Promise<string | null> => {
    const entry = entries.get(path);
    if (!entry || entry.locked) return null;
    if (entry.size > MAX_PAGE_BYTES) {
      throw new BookError(`This book has a page too big for the Reader: “${path}” unpacks to ${megabytes(entry.size)}, and the most it reads in one page is ${megabytes(MAX_PAGE_BYTES)}.`);
    }
    return xmlText(await entry.read());
  };
  const container = await decode('META-INF/container.xml');
  if (!container) throw new BookError('This is not an EPUB book (it has no META-INF/container.xml).');
  const opfPath = parseInert(container, 'application/xml').querySelector('rootfile')?.getAttribute('full-path') ?? '';
  const opfText = await decode(opfPath);
  if (!opfText) throw new BookError('This EPUB book has no list of its pages.');
  const opf = parseInert(opfText, 'application/xml');
  const meta = (name: string) => opf.getElementsByTagNameNS('*', name)[0]?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const manifest = new Map<string, string>();
  for (const item of Array.from(opf.getElementsByTagNameNS('*', 'item'))) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    if (id && href) manifest.set(id, resolve(opfPath, href));
  }
  const pages: string[] = [];
  let size = 0;
  let markup = 0;
  // A page the contents list names more than once is read once (a list can name one big page hundreds of times).
  const read = new Set<string>();
  for (const ref of Array.from(opf.getElementsByTagNameNS('*', 'itemref'))) {
    if (size > MAX_BOOK_TEXT) {
      pages.push(`[The rest of this book is not shown: it is longer than the Reader holds (${megabytes(MAX_BOOK_TEXT)} of text).]`);
      break;
    }
    await breathe();
    // The window was closed: the rest is not read.
    signal?.throwIfAborted();
    const path = manifest.get(ref.getAttribute('idref') ?? '');
    if (!path || read.has(path)) continue;
    read.add(path);
    // A page too big to read at all is refused by decode (in words naming the page), not taken as where the book ends.
    const pageSize = entries.get(path)?.size ?? 0;
    if (pageSize <= MAX_PAGE_BYTES && markup + pageSize > MAX_BOOK_MARKUP) {
      pages.push(`[The rest of this book is not shown: its pages are bigger than the Reader reads (${megabytes(MAX_BOOK_MARKUP)} in all).]`);
      break;
    }
    const page = await decode(path);
    if (!page) continue;
    markup += page.length;
    // Tags nested thousands deep take the HTML parser many seconds (the square of the depth): such a page is refused.
    const tooDeep = (xml: boolean) => {
      if (nestsDeeper(page, MAX_NESTING, xml)) throw new BookError(`This book has a page the Reader cannot read: “${path}” has tags inside tags more than ${MAX_NESTING.toLocaleString('en-GB')} deep.`);
    };
    tooDeep(true);
    let doc = parseInert(page, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) {
      tooDeep(false);
      doc = parseInert(page, 'text/html');
    }
    const text = pageText(doc);
    if (!text) continue;
    pages.push(text);
    size += text.length;
  }
  if (!pages.length) {
    // A contents list that could not be read whole names no pages, or not all of them: that is the reason, not locks.
    if (opf.getElementsByTagName('parsererror').length) throw new BookError('This EPUB book’s list of its pages is damaged, so the Reader cannot tell which pages hold its text.');
    throw new BookError('This EPUB book has no text the Reader can show (it may be locked or only pictures).');
  }
  return { title: meta('title') || fallbackTitle, author: meta('creator'), text: pages.join('\n\n\n') };
}
