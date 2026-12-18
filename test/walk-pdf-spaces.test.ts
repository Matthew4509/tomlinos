// Write's PDF puts each word where the screen drew it, in Helvetica, Times or Courier. A word that is wider in that
// typeface than on screen (Calibri is narrower than Helvetica) ran into the space after it, so "walk-through letter"
// read "walk-throughletter". A word now ends where it ended on screen: it is squeezed a little to fit, never stretched.
// Run: node --test test/walk-pdf-spaces.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PdfPage } from '../src/apps/sheet/pdf.ts';
import { textWidth } from '../src/apps/sheet/paint.ts';

const tm = (op: string) => op.match(/(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) Tm/)!.slice(1).map(Number);

test('pdf: a word wider in the PDF typeface than its room on screen is squeezed to end where it did', () => {
  const page = new PdfPage(600, 800);
  const natural = textWidth('through ', 11, false, 'sans');
  page.text(10, 100, 'through ', { size: 11, fit: natural * 0.8 });
  const [a, b, c, d] = tm(page.ops[0]);
  assert.ok(Math.abs(a - 0.8) < 0.01, `squeezed across to 80%: ${a}`);
  assert.equal(b, 0);
  assert.equal(c, 0);
  assert.equal(d, 1, 'the height is kept');
});

test('pdf: a word that fits is drawn as it is (never stretched), and a word with no room given is unchanged', () => {
  const page = new PdfPage(600, 800);
  const natural = textWidth('letter', 11, false, 'sans');
  page.text(10, 100, 'letter', { size: 11, fit: natural * 1.5 });
  page.text(10, 120, 'letter', { size: 11 });
  assert.equal(tm(page.ops[0])[0], 1);
  assert.equal(tm(page.ops[1])[0], 1);
});

test('pdf: the underline of a squeezed word is as long as the word drawn', () => {
  const page = new PdfPage(600, 800);
  const natural = textWidth('word ', 11, false, 'sans');
  page.text(10, 100, 'word ', { size: 11, fit: natural / 2, underline: true });
  const line = page.ops[1].match(/(\S+) (\S+) m (\S+) (\S+) l S/)!.slice(1).map(Number);
  assert.ok(Math.abs(line[2] - line[0] - natural / 2) < 0.05, `underline ${line[2] - line[0]} vs ${natural / 2}`);
});

test('write: each word on the page carries its width on screen into the PDF', () => {
  const src = readFileSync(new URL('../src/apps/write/print.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /k: 'text', x: at\.x, base: [^\n]*w: pxToPt\(piece\.r\.width \/ f\.k\)/, 'a word keeps its width on screen');
  assert.match(src, /page\.text\([^\n]*fit: it\.w/, 'the PDF is given that width');
});
