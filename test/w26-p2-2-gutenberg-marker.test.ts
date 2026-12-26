// W26-P2-2 (Reader walk): the Gutenberg start-marker trim runs on text books only, and only for a marker near the top
// (an end marker near the end); an EPUB, or a book quoting a marker further in, keeps every page.
// Run: node --test test/w26-p2-2-gutenberg-marker.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

// library.js is a browser module: it reads a meta tag and listens for messages when it loads.
const g = globalThis as Record<string, unknown>;
g.document ??= { querySelector: () => null };
if (!g.window) {
  const win: Record<string, unknown> = { addEventListener() {} };
  win.parent = win;
  g.window = win;
}
// @ts-expect-error plain JavaScript module with no types
const { parseGutenberg } = await import('../public/reader/library.js');

const START = '*** START OF THE PROJECT GUTENBERG EBOOK SAMPLE ***';
const END = '*** END OF THE PROJECT GUTENBERG EBOOK SAMPLE ***';
const filler = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} line ${i}.`).join('\n');
const has = (lines: string[], text: string) => lines.some(l => l.includes(text));

test('W26-P2-2: a real Gutenberg text still opens without its licence header and footer', () => {
  const text = ['The Project Gutenberg eBook of Sample', 'This eBook is for the use of anyone anywhere.', '', START, '', 'Chapter one begins here.', filler(50, 'Book'), END, filler(350, 'Licence')].join('\n');
  const { lines } = parseGutenberg(text);
  assert.ok(!has(lines, 'for the use of anyone'), 'the header is cut');
  assert.ok(has(lines, 'Chapter one begins here.'));
  assert.ok(!has(lines, 'Licence line 0.'), 'the licence after the end is cut');
});

test('W26-P2-2: a text book quoting the start marker deep inside keeps the pages before it', () => {
  const text = ['The first page of my own book.', filler(400, 'Story'), START, 'More of the story.'].join('\n');
  const { lines } = parseGutenberg(text);
  assert.ok(has(lines, 'The first page of my own book.'), 'the first page is kept');
  assert.ok(has(lines, 'More of the story.'));
});

test('W26-P2-2: an end marker quoted far from the end does not cut the rest of the book', () => {
  const text = [START, 'Opening.', END, filler(1200, 'After')].join('\n');
  const { lines } = parseGutenberg(text);
  assert.ok(has(lines, 'After line 1199.'), 'the book goes on after the quoted marker');
});

test('W26-P2-2: an EPUB (Marker Inside) keeps its first page, whatever markers it quotes', () => {
  const text = ['The first page of Marker Inside.', '', START, '', 'The second page.', END, 'The last page.'].join('\n');
  const { lines } = parseGutenberg(text, { epub: true });
  for (const t of ['The first page of Marker Inside.', 'The second page.', 'The last page.']) assert.ok(has(lines, t), t);
  // The same words as a text file are taken as a Gutenberg text (the marker is near the top).
  assert.ok(!has(parseGutenberg(text).lines, 'The first page of Marker Inside.'));
});
