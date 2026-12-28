// Write's readers stand up to damaged or crafted files: an .rtf list that skips a level opens, a negative \bin in an
// .rtf cannot loop for ever, and an .odt of repeated cells inside repeated tables stops at one limit for the file.
// Run: node --test test/cb-write-readers.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRtf } from '../src/apps/write/rtf.ts';
import { readOdt } from '../src/apps/write/odt.ts';
import { plainText } from '../src/apps/write/model.ts';
import { zipDeflate } from '../src/core/zip.ts';
import type { NodeJSON } from '../src/apps/write/model.ts';

const enc = new TextEncoder();

test('CB49: an .rtf list that jumps two levels (level 0, then level 2) opens with all its items', () => {
  const item = (level: number, text: string) => `\\pard\\ls1\\ilvl${level}{\\listtext\\'95\\tab}${text}\\par`;
  const read = readRtf(enc.encode(`{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Calibri;}}${item(0, 'One')}${item(2, 'Deep')}${item(0, 'Two')}}`));
  assert.match(plainText(read.doc), /One[\s\S]*Deep[\s\S]*Two/);
});

test('CB50: a negative \\bin in an .rtf does not move the reading back, so the file opens and does not hang', () => {
  const read = readRtf(enc.encode('{\\rtf1 \\bin-7 Hello}'));
  assert.match(plainText(read.doc), /Hello/);
});

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
const odt = (inner: string) => zipDeflate([
  { name: 'mimetype', data: enc.encode('application/vnd.oasis.opendocument.text'), modified: 0 },
  { name: 'content.xml', data: enc.encode(`<?xml version="1.0"?><office:document-content ${NS}><office:body><office:text>${inner}</office:text></office:body></office:document-content>`), modified: 0 },
]);
const countCells = (n: NodeJSON): number => (n.type === 'table_cell' ? 1 : 0) + (n.content ?? []).reduce((s, k) => s + countCells(k), 0);

test('CB51: repeated cells and rows of tables inside tables stop at one limit for the whole file', async () => {
  // Each level: one row repeated 2,000 times, of one cell repeated 20 times, holding the level below.
  let inner = '<text:p>x</text:p>';
  for (let d = 0; d < 3; d++) {
    inner = `<table:table><table:table-row table:number-rows-repeated="2000"><table:table-cell table:number-columns-repeated="20">${inner}</table:table-cell></table:table-row></table:table>`;
  }
  const read = await readOdt(await odt(inner));
  const cells = countCells(read.doc);
  assert.ok(cells <= 200_000, `${cells.toLocaleString('en-GB')} cells were built from a tiny file`);
  assert.ok(read.dropped.some(d => /limit/.test(d)), 'what was left out is said');
});

test('CB51: an ordinary table with a few repeated cells opens whole', async () => {
  const read = await readOdt(await odt('<table:table><table:table-row table:number-rows-repeated="3"><table:table-cell table:number-columns-repeated="4"><text:p>a</text:p></table:table-cell></table:table-row></table:table>'));
  assert.equal(countCells(read.doc), 12);
  assert.deepEqual(read.dropped.filter(d => /limit/.test(d)), []);
});

test('CB29: a big Markdown file is measured as text is: its paragraphs, longest line and the cost of long lines', async () => {
  const { readMarkdown } = await import('../src/apps/write/markdown.ts');
  const { layoutSize } = await import('../src/apps/write/model.ts');
  assert.equal(layoutSize(readMarkdown(Array.from({ length: 50 }, (_, i) => `Line ${i}`).join('\n\n'))).blocks, 50);
  const long = layoutSize(readMarkdown(`# Title\n\n${'word '.repeat(10_000)}\n\n- item\n- item`));
  assert.equal(long.blocks, 4);
  assert.ok(long.longest >= 49_999);
  // A code block's lines each count as a line, not as one long paragraph.
  const code = layoutSize(readMarkdown(`\`\`\`\n${Array.from({ length: 1000 }, () => 'x'.repeat(100)).join('\n')}\n\`\`\``));
  assert.equal(code.longest, 100);
});

test('CB29: Write refuses a Markdown, RTF or OpenDocument file too big to lay out, as it does a plain text one', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/apps/write.ts', import.meta.url), 'utf8');
  const reader = src.slice(src.indexOf('async function readDocumentFile'), src.indexOf("if (ext === '.txt'"));
  for (const read of ['readRtf(bytes)', 'readOdt(bytes)', 'readMarkdown(read.text, changes)']) {
    assert.match(reader, new RegExp(`${read.replace(/[()]/g, '\\$&')};\\s*const tooBig = docTooBig\\(`), `${read} is checked`);
  }
  assert.match(reader, /\.md'[\s\S]*bytes\.length > MAX_TEXT_BYTES/);
});
