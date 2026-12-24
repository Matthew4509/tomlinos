// AVIF pictures are listed as openable by Pictures and Photo Editor, but their size was not read before decoding, so
// a small AVIF declaring a huge picture went straight to the decoder. The size is now read from the file's header
// (the "ispe" box inside meta / iprp / ipco) and an over-size AVIF is refused like the other kinds. The header is
// built here by hand, as no AVIF encoder is at hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageSize, pictureTooBig } from '../src/core/imagesize.ts';

const box = (type: string, ...parts: Uint8Array[]): Uint8Array => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return new Uint8Array(Buffer.concat([head, body]));
};
const full = (type: string, ...parts: Uint8Array[]) => box(type, new Uint8Array(4), ...parts);
const u32 = (...n: number[]) => {
  const b = Buffer.alloc(4 * n.length);
  n.forEach((v, i) => b.writeUInt32BE(v, 4 * i));
  return new Uint8Array(b);
};
const ftyp = (major = 'avif', ...compatible: string[]) =>
  box('ftyp', new TextEncoder().encode(major), u32(0), new TextEncoder().encode([major, 'mif1', 'miaf', ...compatible].join('')));
const ispe = (w: number, h: number) => full('ispe', u32(w, h));
/** A minimal AVIF: ftyp, then meta holding hdlr, pitm and iprp / ipco with the given properties, then an empty mdat. */
function avif(props: Uint8Array[], brand = 'avif', ...compatible: string[]): Uint8Array {
  const hdlr = full('hdlr', u32(0), new TextEncoder().encode('pict'), u32(0, 0, 0), new Uint8Array(1));
  const pitm = full('pitm', new Uint8Array([0, 1]));
  const ipco = box('ipco', ...props);
  const meta = full('meta', hdlr, pitm, box('iprp', ipco, full('ipma', u32(1), new Uint8Array([0, 1, 1, 0x81]))));
  return new Uint8Array(Buffer.concat([ftyp(brand, ...compatible), meta, box('mdat')]));
}

test('an AVIF\'s width and height are read from its ispe box', () => {
  assert.deepEqual(imageSize(avif([ispe(1920, 1080)])), { width: 1920, height: 1080 });
  // An AVIF sequence (avis), and a file whose main brand is mif1 with avif among the others.
  assert.deepEqual(imageSize(avif([ispe(640, 480)], 'avis')), { width: 640, height: 480 });
  assert.deepEqual(imageSize(avif([ispe(800, 600)], 'mif1', 'avif')), { width: 800, height: 600 });
});

test('a small AVIF declaring a huge picture is refused before decoding, a normal one is not', () => {
  const bomb = avif([ispe(60000, 60000)]);
  assert.ok(bomb.length < 300, `the bomb is ${bomb.length} bytes`);
  assert.match(pictureTooBig(bomb)!, /60,000 × 60,000 pixels/);
  assert.equal(pictureTooBig(avif([ispe(4000, 3000)])), null);
});

test('the largest ispe counts: a small one first (a thumbnail or the alpha plane) does not hide a huge one', () => {
  const s = imageSize(avif([ispe(64, 64), box('pixi', new Uint8Array([0, 0, 0, 0, 3, 8, 8, 8])), ispe(50000, 40000)]));
  assert.deepEqual(s, { width: 50000, height: 40000 });
  assert.ok(pictureTooBig(avif([ispe(64, 64), ispe(50000, 40000)])));
});

test('a 64-bit box size and a box running to the end of the file (size 0) are read', () => {
  const props = box('ipco', ispe(30000, 30000));
  const iprp = box('iprp', props);
  const metaBody = Buffer.concat([new Uint8Array(4), iprp]);
  const big = Buffer.alloc(16);
  big.writeUInt32BE(1, 0);
  big.write('meta', 4, 'latin1');
  big.writeUInt32BE(0, 8);
  big.writeUInt32BE(16 + metaBody.length, 12);
  assert.deepEqual(imageSize(new Uint8Array(Buffer.concat([ftyp(), big, metaBody]))), { width: 30000, height: 30000 });
  const toEnd = Buffer.alloc(8);
  toEnd.write('meta', 4, 'latin1');
  assert.deepEqual(imageSize(new Uint8Array(Buffer.concat([ftyp(), toEnd, metaBody]))), { width: 30000, height: 30000 });
});

test('a damaged AVIF header never loops or reads past the end: it answers null or a size, at once', () => {
  const good = avif([ispe(1000, 1000)]);
  // Every cut-off length of a real header.
  for (let n = 0; n <= good.length; n++) {
    const s = imageSize(good.subarray(0, n));
    assert.ok(s === null || (Number.isFinite(s.width) && Number.isFinite(s.height)), `cut at ${n}`);
  }
  // Box sizes of 0..15 (too small for their own header), and sizes far past the end, at every box.
  for (let at = 0; at + 4 <= good.length; at++) {
    for (const size of [0, 1, 2, 7, 8, 9, 15, 0x7fffffff, 0xffffffff]) {
      const bad = new Uint8Array(good);
      new DataView(bad.buffer).setUint32(at, size);
      const s = imageSize(bad);
      assert.ok(s === null || (Number.isFinite(s.width) && Number.isFinite(s.height)), `size ${size} at ${at}`);
    }
  }
  // A 64-bit size of 0 or 8 (smaller than its own 16-byte header) must not stall on one place.
  for (const lo of [0, 8, 15]) {
    const stuck = Buffer.alloc(16);
    stuck.writeUInt32BE(1, 0);
    stuck.write('meta', 4, 'latin1');
    stuck.writeUInt32BE(lo, 12);
    assert.equal(imageSize(new Uint8Array(Buffer.concat([ftyp(), stuck, stuck, stuck]))), null);
  }
  // An ispe cut short (no room for its height) is not read.
  const shortIspe = box('ispe', new Uint8Array(4), u32(5000));
  assert.equal(imageSize(avif([shortIspe])), null);
  // An ISO file that is not an AVIF (an MP4) is left alone.
  assert.equal(imageSize(new Uint8Array(Buffer.concat([box('ftyp', new TextEncoder().encode('isom'), u32(0), new TextEncoder().encode('isomiso2mp41')), box('meta', new Uint8Array(4), box('iprp', box('ipco', ispe(60000, 60000))))]))), null);
});

test('an AVIF with no ispe answers null (left to the browser), as other unknown kinds do', () => {
  assert.equal(imageSize(avif([box('pixi', new Uint8Array([0, 0, 0, 0, 3, 8, 8, 8]))])), null);
  assert.equal(pictureTooBig(avif([])), null);
});
