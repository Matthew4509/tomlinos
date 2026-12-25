// W26-P0-2: a 2 KB EPUB whose page nests 60,000 tags deep held the whole desktop still for about 21 s: its XHTML parse
// fails, and the HTML parser that reads it then takes time that grows with the square of the nesting. Now the depth is
// counted first (a quick scan, nothing parsed) and a page past MAX_NESTING is refused in plain words. Mail's HTML
// reader and Write's paste use the same count (their tests are below). Node has no DOM: a stand-in DOMParser records
// what it is asked to parse. The real-browser step is "W26-P0-2" in test/browser-walk-round3.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';
import { MAX_NESTING, nestsDeeper, withoutTags } from '../src/core/inert.ts';

const parsed: string[] = [];
const el = (attrs: Record<string, string>) => ({ getAttribute: (name: string) => attrs[name] ?? null });
(globalThis as Record<string, unknown>).DOMParser = class {
  parseFromString(input: string, type: string) {
    if (input.includes('<container')) {
      parsed.push('container');
      return { querySelector: () => el({ 'full-path': 'OEBPS/content.opf' }), getElementsByTagName: () => [], getElementsByTagNameNS: () => [] };
    }
    if (input.includes('<package')) {
      parsed.push('opf');
      const items = [...input.matchAll(/<item id="([^"]+)" href="([^"]+)"/g)].map(m => el({ id: m[1], href: m[2] }));
      const refs = [...input.matchAll(/<itemref idref="([^"]+)"/g)].map(m => el({ idref: m[1] }));
      return { querySelector: () => null, getElementsByTagName: () => [], getElementsByTagNameNS: (_ns: string, name: string) => (name === 'item' ? items : name === 'itemref' ? refs : []) };
    }
    parsed.push(type);
    const body = { nodeType: 1, localName: 'body', childNodes: [{ nodeType: 3, nodeValue: input.replace(/<[^>]*>/g, ' '), childNodes: [] }] };
    // As XHTML the stand-in "fails" on any page that is not well formed, so the HTML reading is reached.
    const failed = type === 'application/xhtml+xml' && input.includes('<br>');
    return { body, documentElement: body, getElementsByTagName: (n: string) => (n === 'parsererror' && failed ? [{}] : []) };
  }
};
const { epubToText } = await import('../src/apps/reader-epub.ts');

const enc = new TextEncoder();
const container = '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>';
const opf = (pages: string[]) => `<package>${pages.map((p, i) => `<item id="c${i}" href="${p}"/>`).join('')}${pages.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</package>`;
const book = (pages: Record<string, string>) => zipDeflate([
  { name: 'META-INF/container.xml', data: enc.encode(container), modified: 0 },
  { name: 'OEBPS/content.opf', data: enc.encode(opf(Object.keys(pages))), modified: 0 },
  ...Object.entries(pages).map(([n, body]) => ({ name: `OEBPS/${n}`, data: enc.encode(`<html><body>${body}</body></html>`), modified: 0 })),
]);

test('W26-P0-2: the nesting count finds a deep page and lets ordinary ones through', () => {
  assert.equal(nestsDeeper('<div>'.repeat(60000) + 'x' + '</div>'.repeat(60000)), true);
  assert.equal(nestsDeeper('<div>'.repeat(MAX_NESTING) + '</div>'.repeat(MAX_NESTING)), false);
  // Paragraphs, list items and pictures that are never closed do not nest; thousands of them are an ordinary page.
  assert.equal(nestsDeeper('<p>one<li>two<br><img src=x>'.repeat(5000)), false);
  // "<a/>" holds nothing as XML, but the HTML parser opens a tag for it.
  assert.equal(nestsDeeper('<a id="p"/>'.repeat(5000), MAX_NESTING, true), false);
  assert.equal(nestsDeeper('<a id="p"/>'.repeat(5000), MAX_NESTING, false), true);
  assert.equal(withoutTags('<b>bold</b> &amp; <i>more</i>').trim(), 'bold  &amp;  more');
});

test('W26-P0-2: a book page nested 60,000 deep is refused in plain words before it is parsed', async () => {
  parsed.length = 0;
  const epub = await book({ 'a.xhtml': '<p>First words.</p>', 'deep.xhtml': '<div>'.repeat(60000) + 'Deep words' + '</div>'.repeat(60000) });
  await assert.rejects(epubToText(epub, 'Deep'), /“OEBPS\/deep\.xhtml” has tags inside tags more than 1,000 deep/);
  assert.deepEqual(parsed, ['container', 'opf', 'application/xhtml+xml'], 'only the first page was parsed');
});

test('W26-P0-2: a page that is not well formed is counted again as HTML reads it before the HTML parse', async () => {
  parsed.length = 0;
  // As XML these 2,000 "<span/>" hold nothing; as HTML each opens a tag, 2,000 deep.
  const epub = await book({ 'loose.xhtml': '<br>' + '<span/>'.repeat(2000) + 'Loose words' });
  await assert.rejects(epubToText(epub, 'Loose'), /more than 1,000 deep/);
  assert.deepEqual(parsed, ['container', 'opf', 'application/xhtml+xml'], 'the HTML parse was not reached');
});

test('W26-P0-2: the count and the tag removal take one pass, even over thousands of "<" that never close', () => {
  const crafted = '<a '.repeat(300000) + '<script '.repeat(100000);
  const t0 = Date.now();
  assert.equal(nestsDeeper(crafted), false);
  assert.ok(!withoutTags(crafted).includes('<'));
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  assert.equal(withoutTags('a<script>if (x < 1) y();</script>b<style>p{}</style>c<b>d</b>').replace(/\s+/g, ' ').trim(), 'a b c d');
});

test('W26-P0-2 siblings: an email nested 60,000 deep is read as its words, with no tags left to parse', async () => {
  const seen: string[] = [];
  const g = globalThis as Record<string, unknown>;
  const keep = g.DOMParser;
  g.Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
  g.DOMParser = class {
    parseFromString(input: string) {
      seen.push(input);
      const body = { nodeType: 1, localName: 'body', childNodes: [{ nodeType: 3, textContent: input, nodeValue: input, childNodes: [] }] };
      return { body, documentElement: body };
    }
  };
  try {
    const { htmlToText, safeHtml } = await import('../src/apps/mail/safehtml.ts');
    const deep = '<div>'.repeat(60000) + 'Deep words' + '</div>'.repeat(60000);
    htmlToText(deep);
    const doc = { createDocumentFragment: () => ({ appendChild() {} }), createTextNode: (t: string) => ({ t }) } as unknown as Document;
    safeHtml(deep, doc);
    assert.equal(seen.length, 2);
    for (const input of seen) {
      assert.ok(!input.includes('<'), 'tags were handed to the parser');
      assert.match(input, /Deep words/);
    }
    // An ordinary email is parsed as it is.
    seen.length = 0;
    htmlToText('<p>Hello <b>there</b></p>');
    assert.equal(seen[0], '<p>Hello <b>there</b></p>');
  } finally {
    g.DOMParser = keep;
  }
});
