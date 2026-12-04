// Round-3 audit of Write (unit WRI3): what a WordPad, LibreOffice or Word file must show (the program that wrote it is
// the oracle), and every character through each kind Write saves. P0 tests fail now and pass once fixed; P1 and P2
// tests are marked todo.
// Run: node --test test/audit3-write.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';
import { readDocx, writeDocx } from '../src/apps/write/docx.ts';
import { readRtf } from '../src/apps/write/rtf.ts';
import { readOdt } from '../src/apps/write/odt.ts';
import { readMarkdown, writeMarkdown, markdownLoses } from '../src/apps/write/markdown.ts';
import { plainText, defaultPage, docFromText, decodeText, type NodeJSON } from '../src/apps/write/model.ts';

const enc = new TextEncoder();
const ODT_NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
/** An .odt as LibreOffice writes one: content.xml with these automatic styles and this body. */
const odt = (body: string, auto = '') => zipDeflate([
  { name: 'mimetype', data: enc.encode('application/vnd.oasis.opendocument.text'), modified: 0 },
  { name: 'content.xml', data: enc.encode(`<?xml version="1.0"?><office:document-content ${ODT_NS}><office:automatic-styles>${auto}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`), modified: 0 },
]);
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const docx = (body: string) => zipDeflate([
  { name: '[Content_Types].xml', data: enc.encode('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'), modified: 0 },
  { name: '_rels/.rels', data: enc.encode('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'), modified: 0 },
  { name: 'word/document.xml', data: enc.encode(`<?xml version="1.0"?><w:document ${W_NS}><w:body>${body}</w:body></w:document>`), modified: 0 },
]);
const NUM_STYLE = '<text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/></text:list-style>';
const listStarts = (doc: NodeJSON) => (doc.content ?? []).filter(b => b.type === 'ordered_list').map(b => Number(b.attrs?.order ?? 1));
/** Every node of a document, depth first. */
const nodes = (n: NodeJSON): NodeJSON[] => [n, ...(n.content ?? []).flatMap(nodes)];

// ---- P0 -------------------------------------------------------------------------------------------------------------

test('WRI3-P0-1: a WordPad file with Russian and Greek (fonts with their own character set, \\fcharset) shows those letters, not accented Latin', () => {
  const rtf = "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fnil\\fcharset0 Calibri;}{\\f1\\fnil\\fcharset204 Calibri;}{\\f2\\fnil\\fcharset161 Calibri;}}\\f1\\'cf\\'f0\\'e8\\'e2\\'e5\\'f2\\f0  \\f2\\'e1\\'e2\\'e3\\par}";
  assert.equal(plainText(readRtf(enc.encode(rtf)).doc), 'Привет αβγ');
});

test('WRI3-P0-1b: a Japanese RTF in its own code page (\\ansicpg932, Shift-JIS) shows Japanese, not Latin letters', () => {
  const rtf = "{\\rtf1\\ansi\\ansicpg932\\deff0{\\fonttbl{\\f0\\fnil\\fcharset128 MS Mincho;}}\\f0\\'82\\'a0\\'82\\'a2\\par}";
  assert.equal(plainText(readRtf(enc.encode(rtf)).doc), 'あい');
});

test('WRI3-P0-2: a LibreOffice numbered list that carries on after a paragraph (text:continue-numbering) goes on at 3, not 1', async () => {
  const body = '<text:list text:style-name="L1"><text:list-item><text:p>one</text:p></text:list-item><text:list-item><text:p>two</text:p></text:list-item></text:list><text:p>between</text:p><text:list text:style-name="L1" text:continue-numbering="true"><text:list-item><text:p>three</text:p></text:list-item></text:list>';
  assert.deepEqual(listStarts((await readOdt(await odt(body, NUM_STYLE))).doc), [1, 3]);
});

test('WRI3-P0-2b: a LibreOffice list joined to an earlier one by name (text:continue-list) goes on from it', async () => {
  const body = '<text:list xml:id="list9" text:style-name="L1"><text:list-item><text:p>one</text:p></text:list-item></text:list><text:p>between</text:p><text:list text:continue-list="list9" text:style-name="L1"><text:list-item><text:p>two</text:p></text:list-item></text:list>';
  assert.deepEqual(listStarts((await readOdt(await odt(body, NUM_STYLE))).doc), [1, 2]);
});

test('WRI3-P0-2c: a LibreOffice list set to start at 5 (in its style, or on its first item) starts at 5', async () => {
  const style5 = '<text:list-style style:name="L5"><text:list-level-style-number text:level="1" style:num-format="1" text:start-value="5" style:num-suffix="."/></text:list-style>';
  assert.deepEqual(listStarts((await readOdt(await odt('<text:list text:style-name="L5"><text:list-item><text:p>five</text:p></text:list-item></text:list>', style5))).doc), [5]);
  assert.deepEqual(listStarts((await readOdt(await odt('<text:list text:style-name="L1"><text:list-item text:start-value="7"><text:p>seven</text:p></text:list-item></text:list>', NUM_STYLE))).doc), [7]);
});

test('WRI3-P0-3: a table inside a list item of a LibreOffice file is kept (or said), not silently left out', async () => {
  const body = '<text:list text:style-name="L1"><text:list-item><text:p>item</text:p><table:table><table:table-column/><table:table-row><table:table-cell><text:p>CELL-IN-LIST</text:p></table:table-cell></table:table-row></table:table></text:list-item></text:list>';
  const read = await readOdt(await odt(body, NUM_STYLE));
  assert.ok(plainText(read.doc).includes('CELL-IN-LIST') || read.dropped.some(d => /table/i.test(d)), `shown: ${JSON.stringify(plainText(read.doc))}, said: ${JSON.stringify(read.dropped)}`);
});

// ---- P1 -------------------------------------------------------------------------------------------------------------

test('WRI3-P1-3: spaces LibreOffice wrote at the start and end of a paragraph (text:s) are kept', { todo: 'P1' }, async () => {
  const read = await readOdt(await odt('<text:p><text:s text:c="4"/>indented</text:p><text:p>end<text:s/></text:p>'));
  assert.equal(plainText(read.doc), '    indented\nend ');
});

test('WRI3-P1-5: a numbered paragraph of LibreOffice (text:numbered-paragraph) keeps its words', { todo: 'P1' }, async () => {
  const read = await readOdt(await odt('<text:numbered-paragraph text:list-id="x"><text:p>NUMBERED-PARA</text:p></text:numbered-paragraph>'));
  assert.ok(plainText(read.doc).includes('NUMBERED-PARA') || read.dropped.length > 0);
});

test('WRI3-P1-6: an RTF table inside a table cell (\\nestcell) keeps its cells apart, not run together as one word', { todo: 'P1' }, () => {
  const rtf = '{\\rtf1\\ansi\\trowd\\cellx2000\\cellx4000\\intbl A\\cell {\\trowd\\cellx1000\\itap2 inner1\\nestcell inner2\\nestcell{\\*\\nesttableprops\\trowd\\cellx1000\\nestrow}} B\\cell\\row\\pard after\\par}';
  const text = plainText(readRtf(enc.encode(rtf)).doc);
  assert.ok(!text.includes('inner1inner2'), text);
});

test('WRI3-P1-7: RTF cells joined down (\\clvmgf / \\clvmrg) are one cell, not an extra empty one', { todo: 'P1' }, () => {
  const rtf = '{\\rtf1\\ansi\\trowd\\clvmgf\\cellx2000\\cellx4000\\intbl Tall\\cell R1\\cell\\row\\trowd\\clvmrg\\cellx2000\\cellx4000\\intbl \\cell R2\\cell\\row\\pard x\\par}';
  const table = readRtf(enc.encode(rtf)).doc.content![0];
  assert.equal(table.content![0].content![0].attrs?.rowspan, 2);
});

test('WRI3-P1-8: table rows and cells wrapped in custom XML (Word 2007 files) are shown, as Word shows them', { todo: 'P1' }, async () => {
  const read = await readDocx(await docx('<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:customXml><w:tc><w:p><w:r><w:t>CELL-IN-CUSTOM</w:t></w:r></w:p></w:tc></w:customXml></w:tr><w:customXml><w:tr><w:tc><w:p><w:r><w:t>ROW-IN-CUSTOM</w:t></w:r></w:p></w:tc></w:tr></w:customXml></w:tbl>'));
  const text = plainText(read.doc);
  assert.ok(text.includes('CELL-IN-CUSTOM') && text.includes('ROW-IN-CUSTOM'), text);
});

test('WRI3-P1-4: absurd sizes in a file (a 50-million-point letter, spacing of 800 km) are held to what the editor offers', { todo: 'P1' }, async () => {
  const fromRtf = readRtf(enc.encode('{\\rtf1\\ansi\\sb999999999\\fs99999999 big\\par}')).doc;
  const fromDocx = (await readDocx(await docx('<w:p><w:pPr><w:spacing w:before="999999999"/></w:pPr><w:r><w:rPr><w:sz w:val="99999999"/></w:rPr><w:t>big</w:t></w:r></w:p>'))).doc;
  for (const d of [fromRtf, fromDocx]) {
    for (const n of nodes(d)) {
      assert.ok(Number(n.attrs?.before ?? 0) <= 1584, `space before ${n.attrs?.before}`);
      for (const m of n.marks ?? []) if (m.type === 'size') assert.ok(Number(m.attrs?.pt) <= 1638, `size ${m.attrs?.pt}`);
    }
  }
});

// ---- P2 -------------------------------------------------------------------------------------------------------------

test('WRI3-P2-1: spaces at the start of a paragraph are said before a Markdown save leaves them out', { todo: 'P2' }, () => {
  const doc: NodeJSON = { type: 'doc', content: [{ type: 'paragraph', attrs: { style: 'normal' }, content: [{ type: 'text', text: '    four spaces' }] }] };
  assert.ok(markdownLoses(doc).length > 0 || writeMarkdown(doc).startsWith('    ') === false && plainText(readMarkdown(writeMarkdown(doc))) === '    four spaces');
});

// ---- Guards (pass now) ----------------------------------------------------------------------------------------------

test('every character survives .docx, .md and .txt (emoji, right-to-left, combining marks, tabs, a 200,000-letter line)', async () => {
  const samples = ['a\tb\t\tc', 'smile 😀 family 👨‍👩‍👧 flag 🇬🇧', 'שלום עולם مرحبا بالعالم', 'e\u0301 a\u0308 Z\u0335\u0336', 'a\u00a0b\u200dc\u2060d', '<tag> & "q" ]]> &amp;', '中文テスト한국어 𝔘𝔫𝔦 𠀀', 'C:\\p\\*s* _u_ `t` [x](y) # h', 'L'.repeat(200000)];
  for (const t of samples) {
    const d: NodeJSON = { type: 'doc', content: [{ type: 'paragraph', attrs: { style: 'normal' }, content: [{ type: 'text', text: t }] }] };
    assert.equal(plainText((await readDocx(await writeDocx(d, defaultPage()))).doc), t, 'docx');
    assert.equal(plainText(readMarkdown(writeMarkdown(d))), t, 'md');
    assert.equal(plainText(docFromText(decodeText(enc.encode(plainText(d).replace(/\n/g, '\r\n'))).text)), t, 'txt');
  }
});

test('a negative \\bin count in an RTF file does not hang the reader', () => {
  const started = Date.now();
  readRtf(enc.encode('{\\rtf1\\ansi hello \\bin-5 world\\par}'));
  assert.ok(Date.now() - started < 2000);
});
