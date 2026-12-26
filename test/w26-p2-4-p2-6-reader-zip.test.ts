// W26-P2-4: an EPUB holding two files of one name showed the second one's words; now the first is read, as other EPUB
// readers do. W26-P2-6: an EPUB of more than 20,000 files was refused as holding "more than this opener will list",
// words for the Archive Opener; now the refusal speaks of a book and the Reader. Node has no DOM: a stand-in DOMParser
// reads the few things the EPUB reader asks of the contents files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipStore } from '../src/core/zip.ts';

const el = (attrs: Record<string, string>) => ({ getAttribute: (name: string) => attrs[name] ?? null });
(globalThis as Record<string, unknown>).DOMParser = class {
  parseFromString(input: string) {
    if (input.includes('<container')) return { querySelector: () => el({ 'full-path': 'OEBPS/content.opf' }), getElementsByTagName: () => [], getElementsByTagNameNS: () => [] };
    if (input.includes('<package')) {
      const items = [...input.matchAll(/<item id="([^"]+)" href="([^"]+)"/g)].map(m => el({ id: m[1], href: m[2] }));
      const refs = [...input.matchAll(/<itemref idref="([^"]+)"/g)].map(m => el({ idref: m[1] }));
      return { querySelector: () => null, getElementsByTagName: () => [], getElementsByTagNameNS: (_ns: string, name: string) => (name === 'item' ? items : name === 'itemref' ? refs : []) };
    }
    const body = { nodeType: 1, localName: 'body', childNodes: [{ nodeType: 3, nodeValue: input.replace(/<[^>]*>/g, ''), childNodes: [] }] };
    return { body, documentElement: body, getElementsByTagName: () => [] };
  }
};
const { epubToText } = await import('../src/apps/reader-epub.ts');

const enc = new TextEncoder();
const container = { name: 'META-INF/container.xml', data: enc.encode('<container><rootfile full-path="OEBPS/content.opf"/></container>'), modified: 0 };
const opf = { name: 'OEBPS/content.opf', data: enc.encode('<package><item id="c0" href="one.xhtml"/><itemref idref="c0"/></package>'), modified: 0 };

test('W26-P2-4: of two files of one name in an EPUB, the first is read', async () => {
  const book = zipStore([
    container,
    opf,
    { name: 'OEBPS/one.xhtml', data: enc.encode('<html><body><p>The first twin</p></body></html>'), modified: 0 },
    { name: 'OEBPS/one.xhtml', data: enc.encode('<html><body><p>The second twin</p></body></html>'), modified: 0 },
  ]);
  assert.equal((await epubToText(book, 'Twins')).text, 'The first twin');
});

test('W26-P2-6: an EPUB of more than 20,000 files is refused in words for a book in the Reader', async () => {
  // The end record is all that is read before the refusal: one entry, with a count of 20,001.
  const book = zipStore([container]);
  const end = book.length - 22;
  book[end + 8] = book[end + 10] = 20001 & 0xff;
  book[end + 9] = book[end + 11] = 20001 >> 8;
  await assert.rejects(epubToText(book, 'Many'), (e: Error) => {
    assert.equal(e.message, 'This book is made of more than 20,000 files, more than the Reader opens in one book.');
    assert.doesNotMatch(e.message, /opener|list/);
    return true;
  });
});
