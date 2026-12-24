// PDF Viewer, L9 (MED4-P1-8): a filled-in form field with no saved look (no appearance stream, as many form fillers
// write with NeedAppearances) was not drawn at all, and nothing said so. Now its value is drawn plainly into its box:
// a text or list field's words in a plain font, a ticked box a tick; one that cannot be drawn so (a signature with no
// look) is named in the page's note. A stand-in canvas records what is drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PdfDocument } from '../src/apps/pdf/objects.ts';
import { renderPage, pdfTextString } from '../src/apps/pdf/render.ts';

const enc = (s: string) => new TextEncoder().encode(s);
function join(...parts: Array<string | Uint8Array>): Uint8Array {
  const bytes = parts.map(p => (typeof p === 'string' ? enc(p) : p));
  const out = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of bytes) { out.set(b, at); at += b.length; }
  return out;
}
function pdf(objects: Record<number, string>): Uint8Array {
  const parts: string[] = ['%PDF-1.4\n'];
  for (const [id, body] of Object.entries(objects)) parts.push(`${id} 0 obj\n${body}\nendobj\n`);
  parts.push('trailer\n<< /Root 1 0 R >>\n%%EOF\n');
  return join(...parts);
}

class Ctx {
  lineWidth = 1; fillStyle = ''; strokeStyle = ''; globalAlpha = 1; font = ''; lineCap = ''; lineJoin = ''; miterLimit = 1; lineDashOffset = 0;
  drawn: Array<{ text: string; font: string; fill: string }> = [];
  strokes = 0;
  fills = 0;
  save() {} restore() {} transform() {} scale() {} fill() { this.fills++; } stroke() { this.strokes++; }
  getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; }
  fillText(text: string) { this.drawn.push({ text, font: this.font, fill: this.fillStyle }); }
  strokeText() {} measureText(t: string) { return { width: 5 * t.length }; } putImageData() {} drawImage() {}
  fillRect() {} rect() {} clip() {} beginPath() {} closePath() {} moveTo() {} lineTo() {} bezierCurveTo() {} setLineDash() {}
}
class Canvas { ctx = new Ctx(); width = 1; height = 1; getContext() { return this.ctx; } }
(globalThis as Record<string, unknown>).document = { createElement: () => new Canvas() };

async function draw(bytes: Uint8Array) {
  const doc = await PdfDocument.open(bytes);
  const canvas = new Canvas();
  const result = await renderPage(doc, doc.pages[0], canvas as never, 1, () => true);
  return { result, ctx: canvas.ctx };
}
const page = (annots: string, extra: Record<number, string>) => pdf({
  1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] /NeedAppearances true >> >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>',
  3: `<< /Type /Page /Parent 2 0 R /Annots [${annots}] >>`,
  ...extra,
});

test('L9 MED4-P1-8: a filled-in text field with no saved look has its words drawn, at the size and colour it asks for', async () => {
  const { result, ctx } = await draw(page('10 0 R', {
    10: '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Sample Name) /DA (/Helv 11 Tf 0 0 1 rg) /Rect [20 200 220 220] >>',
  }));
  const hit = ctx.drawn.find(d => d.text === 'Sample Name');
  assert.ok(hit, `the value was not drawn: ${JSON.stringify(ctx.drawn)}`);
  assert.match(hit.font, /^11px /);
  assert.equal(hit.fill, 'rgb(0,0,255)');
  assert.equal(result.note, null);
});

test('L9 MED4-P1-8: the field\'s type and value may come from the field above the widget; a UTF-16 value reads right', async () => {
  const utf16 = '<FEFF' + Array.from('Café', c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '>';
  const { ctx } = await draw(page('11 0 R', {
    10: `<< /FT /Tx /T (parent) /V ${utf16} /Kids [11 0 R] >>`,
    11: '<< /Type /Annot /Subtype /Widget /Parent 10 0 R /Rect [20 200 220 220] >>',
  }));
  assert.ok(ctx.drawn.some(d => d.text === 'Café'), JSON.stringify(ctx.drawn));
});

test('L9 MED4-P1-8: a ticked box with no saved look gets a tick; an unticked one gets nothing', async () => {
  const ticked = await draw(page('10 0 R', { 10: '<< /Type /Annot /Subtype /Widget /FT /Btn /V /Yes /AS /Yes /Rect [20 20 40 40] >>' }));
  assert.ok(ticked.ctx.strokes >= 1, 'no tick drawn');
  assert.equal(ticked.result.note, null);
  const unticked = await draw(page('10 0 R', { 10: '<< /Type /Annot /Subtype /Widget /FT /Btn /V /Off /AS /Off /Rect [20 20 40 40] >>' }));
  assert.equal(unticked.ctx.strokes, 0);
  assert.equal(unticked.result.note, null);
});

test('L9 MED4-P1-8: a multi-line field draws each line; a password field never shows its letters', async () => {
  const multi = await draw(page('10 0 R', { 10: '<< /Type /Annot /Subtype /Widget /FT /Tx /Ff 4096 /V (first line\\nsecond line) /DA (/Helv 0 Tf 0 g) /Rect [20 100 220 200] >>' }));
  assert.deepEqual(multi.ctx.drawn.map(d => d.text), ['first line', 'second line']);
  const secret = await draw(page('10 0 R', { 10: '<< /Type /Annot /Subtype /Widget /FT /Tx /Ff 8192 /V (hunter) /Rect [20 100 220 120] >>' }));
  assert.ok(secret.ctx.drawn.every(d => !d.text.includes('hunter')), JSON.stringify(secret.ctx.drawn));
  assert.ok(secret.ctx.drawn.some(d => d.text === '••••••'));
});

test('L9 MED4-P1-8: a field that cannot be drawn without its look (a signed signature) is named in the note', async () => {
  const { result } = await draw(page('10 0 R', {
    10: '<< /Type /Annot /Subtype /Widget /FT /Sig /T (sign) /V 11 0 R /Rect [20 20 120 60] >>',
    11: '<< /Type /Sig /Filter /Adobe.PPKLite >>',
  }));
  assert.match(result.note ?? '', /One filled-in form field has no saved look that this viewer can draw, so it is not shown\./);
});

test('L9 MED4-P1-8: a link or a note with no look is not a form field and is not reported', async () => {
  const { result, ctx } = await draw(page('10 0 R 12 0 R', {
    10: '<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] >>',
    12: '<< /Type /Annot /Subtype /Widget /FT /Tx /Rect [20 20 120 60] >>',
  }));
  assert.equal(result.note, null);
  assert.equal(ctx.drawn.length, 0);
});

test('PDF text strings: UTF-16BE and UTF-8 after a mark, else one byte a letter', () => {
  assert.equal(pdfTextString(Uint8Array.of(0xfe, 0xff, 0, 0x41, 0, 0xe9)), 'Aé');
  assert.equal(pdfTextString(Uint8Array.of(0xef, 0xbb, 0xbf, 0xc3, 0xa9)), 'é');
  assert.equal(pdfTextString(Uint8Array.of(0x41, 0xe9)), 'Aé');
});
