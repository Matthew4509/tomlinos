// Pictures that say they are bigger than the desktop decodes (pictureTooBig, 50 million pixels) are not handed to the
// browser: Write's pictures in a document it opens, the photo under a CAD drawing (in the .tcad and when one is
// opened), and Mail's pictures within a message's text. A small file can declare 60,000 x 60,000 pixels (14 GB once
// decoded). The picker's thumbnails already had the check (T-shell-11).
// Run: node --test test/p3-g3-j-pictures.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addPicture, pictureOverSize, TOO_BIG_PICTURES } from '../src/apps/write/images.ts';
import { readRtf } from '../src/apps/write/rtf.ts';
import { readPhoto } from '../src/apps/cad/photo.ts';
import { toBase64 } from '../src/core/base64.ts';

function pngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}

/** The start of a JPEG whose frame says it is width x height. */
function jpegHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9, 0, 0]);
  new DataView(b.buffer).setUint16(7, height);
  new DataView(b.buffer).setUint16(9, width);
  return b;
}

const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

test('C11: Write keeps no picture (no address) that says it is 60,000 x 60,000; an ordinary one is kept', () => {
  assert.equal(addPicture(pngHeader(60_000, 60_000)), null);
  assert.equal(pictureOverSize(pngHeader(60_000, 60_000)), true);
  assert.equal(pictureOverSize(pngHeader(800, 600)), false);
  assert.match(addPicture(pngHeader(800, 600)) ?? '', /^p\d+$/);
});

test('C11: an RTF holding a huge picture says that picture was too big to open, not that it could not be read', () => {
  const rtf = (png: Uint8Array) => new TextEncoder().encode(`{\\rtf1\\ansi Before {\\pict\\pngblip\\picw100\\pich100 ${hex(png)}} after\\par}`);
  const huge = readRtf(rtf(pngHeader(60_000, 60_000)));
  assert.ok(huge.dropped.includes(TOO_BIG_PICTURES), huge.dropped.join('; '));
  assert.ok(!JSON.stringify(huge.doc).includes('"image"'));
  const ordinary = readRtf(rtf(pngHeader(100, 100)));
  assert.deepEqual(ordinary.dropped, []);
  assert.ok(JSON.stringify(ordinary.doc).includes('"image"'));
});

test('C11: a .tcad photo whose JPEG says it is huge is not read (whatever size the file gives beside it)', () => {
  const photo = (jpeg: Uint8Array) => ({ jpeg: toBase64(jpeg), px: 800, py: 600, at: { x: 0, y: 0 }, u: { x: 100, y: 0 }, opacity: 0.5, on: true, name: 'site.jpg' });
  assert.equal(readPhoto(photo(jpegHeader(60_000, 60_000))), null);
  const ok = readPhoto(photo(jpegHeader(800, 600)));
  assert.ok(ok && ok.px === 800);
});

test('C11: the CAD window checks a photo before decoding it, and Mail makes no address for a huge picture', () => {
  const cad = readFileSync(new URL('../src/apps/cad.ts', import.meta.url), 'utf8');
  assert.match(cad, /async function photoFrom\(raw: Uint8Array\): Promise<\{[^}]*\}> \{\s*const tooBig = pictureTooBig\(raw\);\s*if \(tooBig\) throw new CadProblem\(tooBig\);/);
  const mail = readFileSync(new URL('../src/apps/mail.ts', import.meta.url), 'utf8');
  assert.match(mail, /const blobUrl = \(type: string, data: Uint8Array\): string \| null => \{\s*if \(pictureTooBig\(data\)\) return null;/);
  assert.match(mail, /!shownPicture\(a\) \|\| !pics\.has\(a\.cid!\)/, 'a picture left out of the text is offered as a file');
});
