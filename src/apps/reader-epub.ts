// An EPUB book as plain text for the Reader: the zip is read, its contents list (the OPF file) gives the order of the
// pages, and each page's words are taken out paragraph by paragraph. Nothing in the book is run or shown as a page:
// only its text is kept. Every page is parsed through the page's one Trusted Types policy (src/core/inert.ts) into a
// document that is never shown, so nothing in it runs or loads.
import { ArchiveError, readZip } from '../core/unzip.ts';
import { parseInert } from '../core/inert.ts';

export interface PlainBook { title: string; author: string; text: string }

const MAX_BOOK_TEXT = 20 * 1024 * 1024;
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
export async function epubToText(bytes: Uint8Array, fallbackTitle: string): Promise<PlainBook> {
  try {
    return await readBook(bytes, fallbackTitle);
  } catch (error) {
    if (error instanceof BookError || error instanceof ArchiveError) throw error;
    console.error('Reader: an EPUB book could not be read:', error);
    throw new BookError('This book could not be read. It may be damaged, or not an EPUB book.');
  }
}

async function readBook(bytes: Uint8Array, fallbackTitle: string): Promise<PlainBook> {
  const entries = new Map(readZip(bytes).filter(e => !e.folder).map(e => [e.parts.join('/'), e]));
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
  for (const ref of Array.from(opf.getElementsByTagNameNS('*', 'itemref'))) {
    if (size > MAX_BOOK_TEXT) {
      pages.push(`[The rest of this book is not shown: it is longer than the Reader holds (${megabytes(MAX_BOOK_TEXT)} of text).]`);
      break;
    }
    await breathe();
    const path = manifest.get(ref.getAttribute('idref') ?? '');
    const page = path ? await decode(path) : null;
    if (!page) continue;
    let doc = parseInert(page, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = parseInert(page, 'text/html');
    const text = pageText(doc);
    if (!text) continue;
    pages.push(text);
    size += text.length;
  }
  if (!pages.length) throw new BookError('This EPUB book has no text the Reader can show (it may be locked or only pictures).');
  return { title: meta('title') || fallbackTitle, author: meta('creator'), text: pages.join('\n\n\n') };
}
