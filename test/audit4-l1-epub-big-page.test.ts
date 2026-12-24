// Reader, L1 (MED4-P0-3): an EPUB whose one page unpacks to 60 MB held the whole desktop still for 13-18 s, because
// every page was unpacked and parsed on the page's one thread and the book's size cap was checked only after that.
// Now a file of the book over MAX_PAGE_BYTES (by the size the zip lists) is refused in plain words before it is unpacked
// or parsed, the desktop gets a turn between one page and the next, and a book cut at the text cap says so.
// Node has no DOM: a stand-in DOMParser reads the few things the EPUB reader asks of the contents files and records what
// it was asked to parse. The real-browser check is the "Bomb Book" step of browser-audit4-media-epub.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate, zipStore } from '../src/core/zip.ts';

const parsed: string[] = [];
let pageWords = (input: string) => input.replace(/<[^>]*>/g, ' ');
const el = (attrs: Record<string, string>) => ({ getAttribute: (name: string) => attrs[name] ?? null });
const g = globalThis as Record<string, unknown>;
g.DOMParser = class {
  parseFromString(input: string, type: string) {
    parsed.push(type === 'application/xml' ? (input.includes('<container') ? 'container' : 'opf') : 'page');
    if (input.includes('<container')) {
      return { querySelector: () => el({ 'full-path': 'OEBPS/content.opf' }), getElementsByTagName: () => [], getElementsByTagNameNS: () => [] };
    }
    if (input.includes('<package')) {
      const items = [...input.matchAll(/<item id="([^"]+)" href="([^"]+)"/g)].map(m => el({ id: m[1], href: m[2] }));
      const refs = [...input.matchAll(/<itemref idref="([^"]+)"/g)].map(m => el({ idref: m[1] }));
      const title = { textContent: 'Stand-in Book' };
      return {
        querySelector: () => null,
        getElementsByTagName: () => [],
        getElementsByTagNameNS: (_ns: string, name: string) => name === 'item' ? items : name === 'itemref' ? refs : name === 'title' ? [title] : [],
      };
    }
    const body = { nodeType: 1, localName: 'body', childNodes: [{ nodeType: 3, nodeValue: pageWords(input), childNodes: [] }] };
    return { body, documentElement: body, getElementsByTagName: () => [] };
  }
};
const { epubToText, MAX_PAGE_BYTES } = await import('../src/apps/reader-epub.ts');

const enc = new TextEncoder();
const container = '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>';
const opf = (pages: string[]) => `<package>${pages.map((p, i) => `<item id="c${i}" href="${p}"/>`).join('')}${pages.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</package>`;
const page = (words: string) => `<html><body><p>${words}</p></body></html>`;

test('L1 MED4-P0-3: a page that unpacks to more than the page cap is refused in plain words before it is parsed', async () => {
  parsed.length = 0;
  const big = 'x'.repeat(MAX_PAGE_BYTES + 1024);
  const book = await zipDeflate([
    { name: 'META-INF/container.xml', data: enc.encode(container), modified: 0 },
    { name: 'OEBPS/content.opf', data: enc.encode(opf(['one.xhtml', 'big.xhtml'])), modified: 0 },
    { name: 'OEBPS/one.xhtml', data: enc.encode(page('Alpha')), modified: 0 },
    { name: 'OEBPS/big.xhtml', data: enc.encode(page(big)), modified: 0 },
  ]);
  await assert.rejects(epubToText(book, 'Book'), (error: Error) => {
    assert.match(error.message, /too big for the Reader/);
    assert.match(error.message, /big\.xhtml/);
    assert.match(error.message, /\d+ MB/);
    assert.ok(!/RangeError|TypeError|undefined|null/.test(error.message), `technical text shown: ${error.message}`);
    return true;
  });
  assert.equal(parsed.filter(p => p === 'page').length, 1, 'only the small page was parsed; the big one never was');
});

test('L1 sibling: a contents list (OPF) over the page cap is refused the same way, before it is parsed', async () => {
  parsed.length = 0;
  const book = await zipDeflate([
    { name: 'META-INF/container.xml', data: enc.encode(container), modified: 0 },
    { name: 'OEBPS/content.opf', data: enc.encode(opf(['one.xhtml']) + ' '.repeat(MAX_PAGE_BYTES)), modified: 0 },
    { name: 'OEBPS/one.xhtml', data: enc.encode(page('Alpha')), modified: 0 },
  ]);
  await assert.rejects(epubToText(book, 'Book'), /too big for the Reader: “OEBPS\/content\.opf”/);
  assert.deepEqual(parsed, ['container'], 'the contents list was not parsed');
});

test('L1 MED4-P0-3: the desktop gets a turn between one page and the next', async () => {
  parsed.length = 0;
  const names = ['a.xhtml', 'b.xhtml', 'c.xhtml', 'd.xhtml'];
  const book = zipStore([
    { name: 'META-INF/container.xml', data: enc.encode(container), modified: 0 },
    { name: 'OEBPS/content.opf', data: enc.encode(opf(names)), modified: 0 },
    ...names.map(n => ({ name: `OEBPS/${n}`, data: enc.encode(page(`Words of ${n}`)), modified: 0 })),
  ]);
  let ticks = 0;
  let running = true;
  const tick = () => { ticks++; if (running) setTimeout(tick, 0); };
  setTimeout(tick, 0);
  const seen: number[] = [];
  const keep = pageWords;
  pageWords = input => { seen.push(ticks); return keep(input); };
  try {
    const out = await epubToText(book, 'Book');
    assert.match(out.text, /Words of a\.xhtml[\s\S]*Words of d\.xhtml/);
  } finally {
    running = false;
    pageWords = keep;
  }
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] > seen[i - 1], `no turn for the desktop between page ${i} and page ${i + 1}: ${JSON.stringify(seen)}`);
});

test('L1 sibling: a book cut at the text cap says so at the end, rather than ending without a word', async () => {
  parsed.length = 0;
  const names = ['a.xhtml', 'b.xhtml', 'c.xhtml', 'd.xhtml'];
  const book = zipStore([
    { name: 'META-INF/container.xml', data: enc.encode(container), modified: 0 },
    { name: 'OEBPS/content.opf', data: enc.encode(opf(names)), modified: 0 },
    ...names.map(n => ({ name: `OEBPS/${n}`, data: enc.encode(page(n)), modified: 0 })),
  ]);
  const keep = pageWords;
  // Each page stands for 7 MB of words, so the fourth is past the 20 MB the Reader holds.
  const seven = 'w'.repeat(7 * 1024 * 1024);
  pageWords = () => seven;
  try {
    const out = await epubToText(book, 'Book');
    assert.match(out.text.slice(-300), /The rest of this book is not shown/);
    assert.equal(parsed.filter(p => p === 'page').length, 3, 'the page past the cap was not parsed');
  } finally {
    pageWords = keep;
  }
});
