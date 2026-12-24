// The Reader's EPUB pages as plain text: a table's cells written with no space between their tags keep a space between
// their words, and a row stays one line. Node has no DOM: the page is a small stand-in tree of elements and text.
// Run: node --test test/reader-epub-cells.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageText } from '../src/apps/reader-epub.ts';

type Fake = { nodeType: number; localName?: string; nodeValue?: string; childNodes: Fake[] };
const el = (localName: string, ...childNodes: (Fake | string)[]): Fake =>
  ({ nodeType: 1, localName, childNodes: childNodes.map(c => (typeof c === 'string' ? { nodeType: 3, nodeValue: c, childNodes: [] } : c)) });
const page = (body: Fake) => ({ body }) as unknown as Document;

test('EPUB table cells with no space between the tags keep their words apart', () => {
  const table = el('table', el('tr', el('th', 'Name'), el('th', 'Age')), el('tr', el('td', 'Ann'), el('td', '34')));
  assert.equal(pageText(page(el('body', el('p', 'People'), table))), 'People\n\nName Age\n\nAnn 34');
});

test('words inside a paragraph are not split by inline tags', () => {
  assert.equal(pageText(page(el('body', el('p', 'A ', el('em', 'very'), ' long', el('b', 'er'), ' day')))), 'A very longer day');
});
