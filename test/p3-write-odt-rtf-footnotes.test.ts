// Write: footnotes in an OpenDocument (.odt) or RTF file open as Write's own footnotes, with their words, where they
// stand in the text, instead of being left out; endnotes (which Write does not have) are still left out and said.
// Run: node --test test/p3-write-odt-rtf-footnotes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';
import { readOdt } from '../src/apps/write/odt.ts';
import { readRtf } from '../src/apps/write/rtf.ts';
import type { NodeJSON } from '../src/apps/write/model.ts';

const enc = new TextEncoder();
const T = (n: string, s: string) => ({ name: n, data: enc.encode(s), modified: 0 });
const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const odt = (inner: string) => zipDeflate([
  T('mimetype', 'application/vnd.oasis.opendocument.text'),
  T('content.xml', `<?xml version="1.0"?><office:document-content ${NS}><office:body><office:text>${inner}</office:text></office:body></office:document-content>`),
]);
const rtf = (body: string) => readRtf(enc.encode(`{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0 Calibri;}}\\pard\\qc ${body}\\par}`));
/** The first paragraph's parts: text as itself, a footnote as [its words]. */
const parts = (doc: NodeJSON) => (doc.content?.[0]?.content ?? []).map(n => (n.type === 'footnote' ? `[${n.attrs!.text}]` : n.type === 'text' ? n.text : n.type));

test('an .odt footnote opens as a footnote with its words, where it stands', async () => {
  const read = await readOdt(await odt('<text:p>Seen<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation>'
    + '<text:note-body><text:p>The <text:span>source</text:span>, page<text:s/>4.</text:p><text:p>Second line.</text:p></text:note-body></text:note> here.</text:p>'));
  assert.deepEqual(parts(read.doc), ['Seen', '[The source, page 4. Second line.]', ' here.']);
  assert.ok(!read.dropped.some(d => /footnote/.test(d)), read.dropped.join('; '));
});

test('an .odt endnote is still left out, and said', async () => {
  const read = await readOdt(await odt('<text:p>End<text:note text:note-class="endnote"><text:note-citation>i</text:note-citation><text:note-body><text:p>Later.</text:p></text:note-body></text:note>.</text:p>'));
  assert.deepEqual(parts(read.doc), ['End.']);
  assert.ok(read.dropped.includes('endnotes'), read.dropped.join('; '));
});

test('an RTF footnote opens as a footnote with its words, and leaves the paragraph it stands in as it was', () => {
  const read = rtf('Seen{\\super\\chftn}{\\footnote\\pard\\plain\\ql\\fs20{\\super\\chftn} The \\b source\\b0 , page\\~4.\\par Second\\u8217?s line.} here.');
  assert.deepEqual(parts(read.doc), ['Seen', '[The source, page 4. Second’s line.]', ' here.']);
  // \pard\ql inside the note does not reach the centred paragraph round it.
  assert.equal(read.doc.content![0].attrs?.align, 'center');
  assert.ok(!read.dropped.some(d => /footnote/.test(d)), read.dropped.join('; '));
});

test('an RTF endnote (\\ftnalt) is still left out, and said', () => {
  const read = rtf('End{\\footnote\\ftnalt\\pard Later.}.');
  assert.deepEqual(parts(read.doc), ['End.']);
  assert.ok(read.dropped.includes('endnotes'), read.dropped.join('; '));
});
