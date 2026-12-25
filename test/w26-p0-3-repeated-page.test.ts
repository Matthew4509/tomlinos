// W26-P0-3: a 12 KB EPUB whose contents list names one empty 7.5 MB page 300 times held the desktop for minutes: each
// mention was unpacked and parsed again, a page with no words never reached the text cap, and closing the Reader did
// not stop it. Now each page is read once, the markup read in all is capped (MAX_BOOK_MARKUP), and the window's signal
// stops the reading. Node has no DOM: a stand-in DOMParser records each page it is asked to parse. The real-browser
// step is "W26-P0-3" in test/browser-walk-round3.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';

const parsed: string[] = [];
const el = (attrs: Record<string, string>) => ({ getAttribute: (name: string) => attrs[name] ?? null });
(globalThis as Record<string, unknown>).DOMParser = class {
  parseFromString(input: string) {
    if (input.includes('<container')) return { querySelector: () => el({ 'full-path': 'OEBPS/content.opf' }), getElementsByTagName: () => [], getElementsByTagNameNS: () => [] };
    if (input.includes('<package')) {
      const items = [...input.matchAll(/<item id="([^"]+)" href="([^"]+)"/g)].map(m => el({ id: m[1], href: m[2] }));
      const refs = [...input.matchAll(/<itemref idref="([^"]+)"/g)].map(m => el({ idref: m[1] }));
      return { querySelector: () => null, getElementsByTagName: () => [], getElementsByTagNameNS: (_ns: string, name: string) => (name === 'item' ? items : name === 'itemref' ? refs : []) };
    }
    parsed.push(/<title>([^<]*)/.exec(input)?.[1] ?? 'page');
    const body = { nodeType: 1, localName: 'body', childNodes: [{ nodeType: 3, nodeValue: input.replace(/<[^>]*>/g, ''), childNodes: [] }] };
    return { body, documentElement: body, getElementsByTagName: () => [] };
  }
};
const { epubToText, MAX_BOOK_MARKUP } = await import('../src/apps/reader-epub.ts');

const enc = new TextEncoder();
const container = '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>';
const page = (title: string, body: string) => enc.encode(`<html><head><title>${title}</title></head><body>${body}</body></html>`);
function book(items: string[], spine: number[], pages: Record<string, Uint8Array>) {
  const opf = `<package>${items.map((p, i) => `<item id="c${i}" href="${p}"/>`).join('')}${spine.map(i => `<itemref idref="c${i}"/>`).join('')}</package>`;
  return zipDeflate([
    { name: 'META-INF/container.xml', data: enc.encode(container), modified: 0 },
    { name: 'OEBPS/content.opf', data: enc.encode(opf), modified: 0 },
    ...Object.entries(pages).map(([n, data]) => ({ name: `OEBPS/${n}`, data, modified: 0 })),
  ]);
}

test('W26-P0-3: a page the contents list names 300 times is read once', async () => {
  parsed.length = 0;
  const epub = await book(['e.xhtml', 'w.xhtml'], [...Array(300).fill(0), 1], { 'e.xhtml': page('empty', '<i></i>'.repeat(1000)), 'w.xhtml': page('words', '<p>The only words.</p>') });
  const out = await epubToText(epub, 'Empty Pages');
  assert.deepEqual(parsed, ['empty', 'words']);
  assert.match(out.text, /The only words\./);
});

test('W26-P0-3: the markup read in all is capped, so many big pages with no words are not all parsed', async () => {
  parsed.length = 0;
  const big = page('big', '<i></i>'.repeat(1_000_000));
  const names = Array.from({ length: 10 }, (_, i) => `p${i}.xhtml`);
  const epub = await book([...names, 'w.xhtml'], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], { ...Object.fromEntries(names.map(n => [n, big])), 'w.xhtml': page('words', '<p>Words.</p>') });
  await epubToText(epub, 'Big Pages').catch(() => undefined);
  const most = Math.floor(MAX_BOOK_MARKUP / big.length);
  assert.ok(parsed.length <= most, `${parsed.length} pages of ${big.length} bytes parsed; at most ${most} fit the cap`);
});

test('W26-P0-3: closing the window stops the reading, and says why', async () => {
  parsed.length = 0;
  const names = Array.from({ length: 20 }, (_, i) => `p${i}.xhtml`);
  const epub = await book(names, names.map((_, i) => i), Object.fromEntries(names.map(n => [n, page(n, `<p>Words of ${n}</p>`)])));
  const stop = new AbortController();
  const reading = epubToText(epub, 'Long', stop.signal);
  stop.abort();
  await assert.rejects(reading, /not read: its window was closed/);
  assert.ok(parsed.length <= 1, `${parsed.length} pages were parsed after the window closed`);
});
