// PDF Viewer Find reads a page's words with the same run that draws it, but asked for words only it no longer unpacks
// or draws the page's pictures (a scanned book's every page is one large picture). A stand-in canvas records drawing.
// Run: node --test test/pdf-find-text-only.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PdfDocument } from '../src/apps/pdf/objects.ts';
import { renderPage } from '../src/apps/pdf/render.ts';

const enc = (s: string) => new TextEncoder().encode(s);
function pdf(objects: Record<number, string>): Uint8Array {
  const parts: string[] = ['%PDF-1.4\n'];
  for (const [id, body] of Object.entries(objects)) parts.push(`${id} 0 obj\n${body}\nendobj\n`);
  parts.push('trailer\n<< /Root 1 0 R >>\n%%EOF\n');
  return enc(parts.join(''));
}
const stream = (dict: string, data: string) => `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`;

class Ctx {
  lineWidth = 1; fillStyle = ''; strokeStyle = ''; globalAlpha = 1; font = ''; lineCap = ''; lineJoin = ''; miterLimit = 1; lineDashOffset = 0;
  words: string[] = [];
  pictures = 0;
  boxes = 0;
  save() {} restore() {} transform() {} scale() {} fill() {} stroke() {}
  getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; }
  fillText(text: string) { this.words.push(text); }
  strokeText() {} measureText(t: string) { return { width: 5 * t.length }; } putImageData() {}
  drawImage() { this.pictures++; }
  fillRect() { this.boxes++; }
  rect() {} clip() {} beginPath() {} closePath() {} moveTo() {} lineTo() {} bezierCurveTo() {} setLineDash() {}
}
class Canvas { ctx = new Ctx(); width = 1; height = 1; getContext() { return this.ctx; } }
(globalThis as Record<string, unknown>).document = { createElement: () => new Canvas() };

const content = 'BT /F1 12 Tf 10 250 Td (Find me) Tj ET q 100 0 0 100 50 50 cm /Im1 Do Q q 20 0 0 20 0 0 cm BI /W 2 /H 2 /CS /G /BPC 8 ID \u0001\u0002\u0003\u0004 EI Q';
const bytes = pdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>',
  3: '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> /Contents 4 0 R >>',
  4: stream('', content),
  5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  6: stream('/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8', '\u0001\u0002\u0003\u0004'),
});

async function read(textOnly: boolean) {
  const doc = await PdfDocument.open(bytes);
  const read: unknown[] = [];
  const streamData = doc.streamData.bind(doc);
  doc.streamData = (s => {
    read.push(s);
    return streamData(s);
  }) as typeof doc.streamData;
  const canvas = new Canvas();
  const result = await renderPage(doc, doc.pages[0], canvas as never, 0.1, () => true, { textOnly });
  return { result, ctx: canvas.ctx, read: read.length };
}

test('words only: the same words, but the page\'s pictures are neither read nor drawn', async () => {
  const drawn = await read(false);
  const words = await read(true);
  assert.match(drawn.result.text, /Find me/);
  assert.equal(words.result.text, drawn.result.text, 'the same words either way');
  // Drawn in full: the white page, then a light box for each picture (the stand-in cannot unpack pictures).
  assert.equal(drawn.ctx.boxes + drawn.ctx.pictures, 3, 'both pictures were drawn');
  assert.equal(words.ctx.boxes + words.ctx.pictures, 1, 'only the white page: no picture drawn');
  assert.ok(words.read < drawn.read, `the picture's data was not read (${words.read} streams read, against ${drawn.read})`);
});
