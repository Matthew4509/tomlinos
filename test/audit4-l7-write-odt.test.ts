// Write: an .odt whose sections (or lists and sections in turn) are nested thousands deep opens or is refused in plain
// words, never with a raw "call stack" error; and the title of a LibreOffice contents page (or of another index) is kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';
import { readOdt } from '../src/apps/write/odt.ts';
import { writeDocx } from '../src/apps/write/docx.ts';
import { readZip } from '../src/apps/archive/read.ts';
import { plainText } from '../src/apps/write/model.ts';

const enc = new TextEncoder();
const T = (n: string, s: string) => ({ name: n, data: enc.encode(s), modified: 0 });
const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const odt = (inner: string) => zipDeflate([
  T('mimetype', 'application/vnd.oasis.opendocument.text'),
  T('content.xml', `<?xml version="1.0"?><office:document-content ${NS}><office:body><office:text>${inner}</office:text></office:body></office:document-content>`),
]);
/** Opens it, or gives the refusal's words; a raw stack error is a failure either way. */
async function open(bytes: Uint8Array): Promise<{ text: string } | { refused: string }> {
  try {
    const r = await readOdt(bytes);
    return { text: plainText(r.doc) };
  } catch (error) {
    assert.ok(!(error instanceof RangeError), `a raw error: ${(error as Error).message}`);
    assert.doesNotMatch((error as Error).message, /call stack|Maximum/i);
    return { refused: (error as Error).message };
  }
}

test('WRI4-P1-2: sections nested 5,000 deep open (their text shown), with no raw stack error', async () => {
  const N = 5000;
  const r = await open(await odt(`<text:p>top</text:p>${'<text:section>'.repeat(N)}<text:p>deep</text:p>${'</text:section>'.repeat(N)}<text:p>after</text:p>`));
  assert.ok('text' in r, `refused: ${'refused' in r ? r.refused : ''}`);
  assert.match(r.text, /top[\s\S]*deep[\s\S]*after/);
});

test('WRI4-P1-2: a list, a section in its item, a list in that section, and so on 3,000 deep: refused in plain words', async () => {
  const N = 3000;
  const open1 = '<text:list><text:list-item><text:section>';
  const close1 = '</text:section></text:list-item></text:list>';
  const r = await open(await odt(`${open1.repeat(N)}<text:p>deep</text:p>${close1.repeat(N)}`));
  assert.ok('refused' in r, 'a file nested this deep opened');
  assert.match(r.refused, /deep/i);
  assert.match(r.refused, /damaged/i);
});

test('WRI4-P1-2: ordinary nesting (sections three deep, a list in a section) still opens as before', async () => {
  const r = await open(await odt('<text:section><text:section><text:section><text:p>a</text:p><text:list><text:list-item><text:p>b</text:p></text:list-item></text:list></text:section></text:section></text:section><text:p>c</text:p>'));
  assert.ok('text' in r);
  assert.match(r.text, /a[\s\S]*b[\s\S]*c/);
});

const TOC = '<text:table-of-content><text:table-of-content-source><text:index-title-template>Contents</text:index-title-template></text:table-of-content-source><text:index-body><text:index-title><text:p>Table of Contents</text:p></text:index-title><text:p>Intro 1</text:p></text:index-body></text:table-of-content><text:p>Body</text:p>';

test('WRI4-P1-3: the title of an .odt contents page (text:index-title) is shown, before its entries', async () => {
  const r = await readOdt(await odt(TOC));
  const text = plainText(r.doc);
  assert.match(text, /Table of Contents[\s\S]*Intro 1[\s\S]*Body/, text);
  // The title template in the source part is not shown as text of its own.
  assert.equal(text.split('Contents').length - 1, 1, text);
});

test('WRI4-P1-3: the contents title is still there in the Word copy saved from it', async () => {
  const r = await readOdt(await odt(TOC));
  const saved = await writeDocx(r.doc, r.page, 't');
  let xml = '';
  for (const e of readZip(saved)) if (!e.folder && e.parts.join('/') === 'word/document.xml') xml = new TextDecoder().decode(await e.read());
  assert.match(xml, /Table of Contents/);
});

test('WRI4-P1-3: other LibreOffice indexes (a user index, a list of tables, a bibliography) keep their titles and entries', async () => {
  const idx = (tag: string, title: string, entry: string) => `<text:${tag}><text:index-body><text:index-title><text:p>${title}</text:p></text:index-title><text:p>${entry}</text:p></text:index-body></text:${tag}>`;
  const r = await readOdt(await odt(idx('user-index', 'Terms', 'term one') + idx('table-index', 'Tables', 'table one') + idx('object-index', 'Objects', 'object one') + idx('bibliography', 'Sources', 'source one')));
  const text = plainText(r.doc);
  for (const w of ['Terms', 'term one', 'Tables', 'table one', 'Objects', 'object one', 'Sources', 'source one']) assert.ok(text.includes(w), `${w} is missing: ${text}`);
});
