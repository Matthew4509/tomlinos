// Write opening a Word file whose paragraph mark was deleted as a tracked change: Write shows tracked changes accepted,
// so the two paragraphs become one (with the second one's look, as the mark that is left is its), and the opening note
// names the tracked change. A whole paragraph deleted as a tracked change leaves no empty paragraph behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';
import { readDocx } from '../src/apps/write/docx.ts';

const enc = new TextEncoder();
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const T = (n: string, s: string) => ({ name: n, data: enc.encode(s), modified: 0 });
const docx = (body: string) => zipDeflate([
  T('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'),
  T('_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
  T('word/document.xml', `<?xml version="1.0"?><w:document ${W_NS}><w:body>${body}<w:sectPr/></w:body></w:document>`),
]);
const GONE = '<w:pPr><w:rPr><w:del w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>';
const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const texts = (node: any): string[] => {
  const out: string[] = [];
  const walk = (n: any) => {
    if (n.type === 'paragraph') out.push((n.content ?? []).map((k: any) => k.text ?? '').join(''));
    else for (const k of n.content ?? []) walk(k);
  };
  walk(node);
  return out;
};
const said = (r: { dropped: string[]; kept: string[] }) => [...r.dropped, ...r.kept].join(' | ');

test('WRI4-P2-2: a paragraph mark deleted as a tracked change joins the two paragraphs, and is named', async () => {
  const r = await readDocx(await docx(`<w:p>${GONE}${run('First half')}</w:p><w:p>${run(' and second half')}</w:p><w:p>${run('Next')}</w:p>`));
  assert.deepEqual(texts(r.doc), ['First half and second half', 'Next']);
  assert.match(said(r), /tracked changes/);
});

test('WRI4-P2-2: the joined paragraph has the second paragraph\'s look (its mark is the one left)', async () => {
  const r = await readDocx(await docx(`<w:p>${GONE}${run('Left ')}</w:p><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run('centred')}</w:p>`));
  const paras = (r.doc.content ?? []).filter((n: any) => n.type === 'paragraph');
  assert.equal(paras.length, 1);
  assert.equal(texts(r.doc)[0], 'Left centred');
  assert.equal((paras[0] as any).attrs?.align, 'center');
});

test('WRI4-P2-2: a whole paragraph deleted as a tracked change leaves no empty paragraph', async () => {
  const r = await readDocx(await docx(`<w:p>${run('Before')}</w:p><w:p>${GONE}<w:del w:id="2" w:author="A"><w:r><w:delText>Gone</w:delText></w:r></w:del></w:p><w:p>${run('After')}</w:p>`));
  assert.deepEqual(texts(r.doc), ['Before', 'After']);
});

test('WRI4-P2-2: several marks deleted in a row join all the paragraphs; one before a table is kept as it is', async () => {
  const r = await readDocx(await docx(`<w:p>${GONE}${run('a')}</w:p><w:p>${GONE}${run('b')}</w:p><w:p>${run('c')}</w:p><w:p>${GONE}${run('d')}</w:p><w:tbl><w:tr><w:tc><w:p>${run('cell')}</w:p></w:tc></w:tr></w:tbl><w:p>${GONE}${run('last')}</w:p>`));
  assert.deepEqual(texts(r.doc), ['abc', 'd', 'cell', 'last']);
});

test('WRI4-P2-2: a paragraph mark inserted as a tracked change keeps the two paragraphs and is named', async () => {
  const r = await readDocx(await docx(`<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="A"/></w:rPr></w:pPr>${run('one')}</w:p><w:p>${run('two')}</w:p>`));
  assert.deepEqual(texts(r.doc), ['one', 'two']);
  assert.match(said(r), /tracked changes/);
});

test('WRI4-P2-2: a file with no tracked changes says nothing of them', async () => {
  const r = await readDocx(await docx(`<w:p>${run('one')}</w:p><w:p>${run('two')}</w:p>`));
  assert.deepEqual(texts(r.doc), ['one', 'two']);
  assert.doesNotMatch(said(r), /tracked changes/);
});
