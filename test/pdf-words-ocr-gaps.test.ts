// The words a PDF page gives Find and the screen reader: the invisible words a scanner lays over a scanned page (text
// mode 3) are words too, and two words placed apart on one line with no space letter between them are read as two words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PdfDocument } from '../src/apps/pdf/objects.ts';
import { renderPage } from '../src/apps/pdf/render.ts';

const enc = (s: string) => new TextEncoder().encode(s);
function onePage(content: string): Uint8Array {
  const objs: Record<number, string> = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] >>',
    3: '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    4: `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    // Every letter 500 wide (12 units at size 24), so where each word ends is exact.
    5: `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 126 /Widths [${Array(95).fill(500).join(' ')}] >>`,
  };
  return enc('%PDF-1.4\n' + Object.entries(objs).map(([id, b]) => `${id} 0 obj\n${b}\nendobj\n`).join('') + 'trailer\n<< /Root 1 0 R >>\n%%EOF\n');
}

/** A stand-in canvas that counts the letters actually painted. */
let painted = 0;
class Ctx {
  lineWidth = 1; fillStyle = ''; strokeStyle = ''; globalAlpha = 1; font = ''; lineCap = ''; lineJoin = ''; miterLimit = 1; lineDashOffset = 0;
  save() {} restore() {} transform() {} scale() {} fill() {} stroke() {}
  getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; }
  fillText() { painted++; } strokeText() { painted++; } measureText(t: string) { return { width: 5 * t.length }; } putImageData() {}
  drawImage() {} fillRect() {} rect() {} clip() {} beginPath() {} closePath() {} moveTo() {} lineTo() {} bezierCurveTo() {} setLineDash() {}
}
class Canvas { ctx = new Ctx(); width = 1; height = 1; getContext() { return this.ctx; } }
(globalThis as Record<string, unknown>).document = { createElement: () => new Canvas() };

async function words(content: string, textOnly = true): Promise<string> {
  const doc = await PdfDocument.open(onePage(content));
  const r = await renderPage(doc, doc.pages[0], new Canvas() as never, 0.1, () => true, { textOnly });
  return r.text;
}

test('the invisible words a scanner lays over a scanned page (text mode 3) can be searched, and are not painted', async () => {
  const ocr = 'BT 3 Tr /F1 24 Tf 72 700 Td (Invoice number 4471) Tj ET';
  assert.match(await words(ocr), /Invoice number 4471/);
  painted = 0;
  assert.match(await words(ocr, false), /Invoice number 4471/);
  assert.equal(painted, 0, 'invisible words are never painted');
});

test('words in the other modes are still read: mode 0 (painted) and mode 7 (clip only)', async () => {
  assert.match(await words('BT /F1 24 Tf 72 700 Td (Invoice number 4471) Tj ET'), /Invoice number 4471/);
  assert.match(await words('BT 7 Tr /F1 24 Tf 72 700 Td (Clipped words) Tj ET'), /Clipped words/);
});

test('two words placed apart on one line with no space letter (Td or Tm) are read with a space between them', async () => {
  const text = await words('BT /F1 24 Tf 72 700 Td (Hello) Tj 80 0 Td (World) Tj ET BT /F1 24 Tf 1 0 0 1 72 600 Tm (Total) Tj 1 0 0 1 150 600 Tm (due) Tj ET');
  assert.match(text, /Hello World/, JSON.stringify(text));
  assert.match(text, /Total due/, JSON.stringify(text));
});

test('letters set close together on a line (kerning, a word split into pieces) are not torn apart by a space', async () => {
  // "Wo" (ending at 96) then "rd" placed 1 unit after it, as PDF makers do around kerned pairs, and a TJ with small
  // kerning numbers.
  const text = await words('BT /F1 24 Tf 72 700 Td (Wo) Tj ET BT /F1 24 Tf 1 0 0 1 97 700 Tm (rd) Tj ET BT /F1 24 Tf 72 650 Td [(A) 80 (V) 60 (A)] TJ ET');
  assert.match(text, /Word/, JSON.stringify(text));
  assert.match(text, /AVA/, JSON.stringify(text));
});
