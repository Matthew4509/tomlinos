// PDF: the unpacked streams a document keeps for reuse stay within a total, and a big one (a scanned page's picture)
// is not kept at all, so paging through a long scanned PDF does not pile up memory in the worker until it dies.
// Run: node --test test/cb-pdf-stream-cache.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { Dict, Name, PdfDocument, Stream } from '../src/apps/pdf/objects.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const flate = (size: number, fill: number) => {
  const dict = new Dict();
  dict.map.set('Filter', new Name('FlateDecode'));
  return new Stream(dict, deflateSync(Buffer.alloc(size, fill)));
};
const kept = (doc: PdfDocument) => [...((doc as unknown as { decoded: Map<Stream, Uint8Array> }).decoded.values())].reduce((n, b) => n + b.length, 0);

test('CB105: the unpacked streams kept stay within a total, the most recently used kept', async () => {
  const doc = await PdfDocument.open(enc('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n'));
  const streams = Array.from({ length: 30 }, (_, i) => flate(4 * 1024 * 1024, i));
  for (const s of streams) assert.equal((await doc.streamData(s))[0], streams.indexOf(s));
  assert.ok(kept(doc) <= 64 * 1024 * 1024, `${Math.round(kept(doc) / 1048576)} MB kept`);
  // The last one read is still kept (read again, the same bytes come back at once).
  const last = streams[streams.length - 1];
  assert.equal(await doc.streamData(last), await doc.streamData(last));
  // A stream bigger than the most kept for one is unpacked and given, not kept.
  const before = kept(doc);
  assert.equal((await doc.streamData(flate(20 * 1024 * 1024, 7))).length, 20 * 1024 * 1024);
  assert.equal(kept(doc), before);
});
