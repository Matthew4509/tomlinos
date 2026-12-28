// Saving over a Word file keeps what it had around the body, in its own prefix, and footnote words as typed; a
// Markdown file keeps links to files beside it and its tables' column alignment (CB39, CB43, CB44, CB47, CB48).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';
import { readZip } from '../src/core/unzip.ts';
import { parseXml } from '../src/core/xml.ts';
import { readDocx, writeDocx } from '../src/apps/write/docx.ts';
import { markdownLoses, MD_TARGET, readMarkdown, writeMarkdown } from '../src/apps/write/markdown.ts';
import { linkHref, type NodeJSON } from '../src/apps/write/model.ts';

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

async function wordFile(document: string, rels: string[] = [], extra: Array<{ name: string; text: string }> = []): Promise<Uint8Array> {
  const enc = new TextEncoder();
  return zipDeflate([
    { name: '[Content_Types].xml', data: enc.encode('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/></Types>'), modified: 0 },
    { name: '_rels/.rels', data: enc.encode(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`), modified: 0 },
    { name: 'word/document.xml', data: enc.encode(document), modified: 0 },
    { name: 'word/_rels/document.xml.rels', data: enc.encode(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`), modified: 0 },
    ...extra.map(e => ({ name: e.name, data: enc.encode(e.text), modified: 0 })),
  ]);
}

async function part(bytes: Uint8Array, name: string): Promise<string> {
  const e = readZip(bytes).find(x => x.parts.join('/') === name);
  assert.ok(e, `${name} is in the file`);
  return new TextDecoder().decode(await e!.read());
}

const words = (doc: NodeJSON): string[] => (doc.content ?? []).map(b => (b.content ?? []).map(n => n.text ?? '').join(''));

test('CB39: a new footnote with $& $$ and $` in it is saved word for word into the file’s own footnotes', async () => {
  const notes = `<?xml version="1.0"?><w:footnotes xmlns:w="${NS_W}"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote></w:footnotes>`;
  const file = await wordFile(`<?xml version="1.0"?><w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}"><w:body><w:p><w:r><w:t>Text</w:t></w:r></w:p></w:body></w:document>`,
    [`<Relationship Id="rId5" Type="${REL}/footnotes" Target="footnotes.xml"/>`], [{ name: 'word/footnotes.xml', text: notes }]);
  const read = await readDocx(file);
  const said = 'Costs $& more, $$ and $` too';
  const doc: NodeJSON = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Text' }, { type: 'footnote', attrs: { text: said } }] }] };
  const saved = await writeDocx(doc, read.page, '', read.source);
  const xml = await part(saved, 'word/footnotes.xml');
  assert.doesNotThrow(() => parseXml(xml));
  assert.ok(xml.includes(said.replace('&', '&amp;')), xml);
  assert.ok(xml.trimEnd().endsWith('</w:footnotes>'));
  assert.equal(xml.split('<w:footnotes').length, 2, 'the part holds one footnotes element');
  const again = await readDocx(saved);
  const note = again.doc.content![0].content!.find(n => n.type === 'footnote');
  assert.equal(note?.attrs?.text, said);
});

test('CB43: a page colour (w:background) before the body, and its picture’s relationship, survive a save over the file', async () => {
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}" xmlns:v="urn:schemas-microsoft-com:vml">`
    + '<w:background w:color="FFFF99"><v:background id="bg" fillcolor="#ff9"><v:fill r:id="rId7" type="tile"/></v:background></w:background>'
    + '<w:body><w:p><w:r><w:t>Old</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>';
  const file = await wordFile(doc, [`<Relationship Id="rId7" Type="${REL}/image" Target="media/paper.png"/>`], [{ name: 'word/media/paper.png', text: 'png' }]);
  const read = await readDocx(file);
  const saved = await writeDocx({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New words' }] }] }, read.page, '', read.source);
  const main = await part(saved, 'word/document.xml');
  assert.doesNotThrow(() => parseXml(main));
  assert.ok(main.includes('<w:background w:color="FFFF99">'), main);
  assert.ok(main.includes('r:id="rId7"'), main);
  assert.ok(main.indexOf('<w:background') < main.indexOf('<w:body>'));
  assert.ok(main.includes('New words') && !main.includes('>Old<'));
  assert.equal(main.split('<w:sectPr').length, 2, 'one section, not the old one as well');
  const rels = await part(saved, 'word/_rels/document.xml.rels');
  assert.ok(rels.includes('Id="rId7"'), 'the page picture’s relationship is kept');
  assert.equal(await part(saved, 'word/media/paper.png'), 'png');
  assert.deepEqual(words((await readDocx(saved)).doc), ['New words']);
});

test('CB44: a document written with another prefix (ns0:document) saves as matching, well-formed XML', async () => {
  const doc = `<?xml version="1.0"?><ns0:document xmlns:ns0="${NS_W}" xmlns:ns1="${NS_R}"><ns0:body><ns0:p><ns0:r><ns0:t>Prefixed</ns0:t></ns0:r></ns0:p>`
    + '<ns0:sectPr><ns0:pgSz ns0:w="12240" ns0:h="15840"/><ns0:pgMar ns0:top="1440" ns0:right="1440" ns0:bottom="1440" ns0:left="1440"/><ns0:cols ns0:space="720"/></ns0:sectPr></ns0:body></ns0:document>';
  const read = await readDocx(await wordFile(doc));
  assert.deepEqual(words(read.doc), ['Prefixed']);
  const saved = await writeDocx({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Saved again' }] }] }, read.page, '', read.source);
  const main = await part(saved, 'word/document.xml');
  const root = parseXml(main);
  assert.equal(root.name, 'document');
  assert.ok(main.trimEnd().endsWith('</ns0:document>'), main);
  assert.match(main, /<ns0:document [^>]*xmlns:w="http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main"/, 'the w: prefix Write writes with is bound');
  assert.ok(main.includes('<ns0:body>') && main.includes('</ns0:body>'));
  // The section is written once, with the paper size inside it, and its columns kept.
  assert.equal(main.split(/<(?:ns0|w):sectPr\b/).length, 2, main);
  assert.match(main, /<w:sectPr>[^]*<w:pgSz [^]*<w:cols w:space="720"\/>[^]*<\/w:sectPr>/);
  assert.deepEqual(words((await readDocx(saved)).doc), ['Saved again']);
});

test('CB47: a link to a file beside it keeps its target on a Markdown round trip, and is never a web address', () => {
  const src = 'Read [the guide](docs/setup.md), [the top](#intro) and [our site](https://example.com/x).\n';
  const doc = readMarkdown(src);
  const links = (doc.content![0].content ?? []).filter(n => n.marks?.some(m => m.type === 'link')).map(n => [n.text, String(n.marks!.find(m => m.type === 'link')!.attrs!.href)]);
  assert.deepEqual(links, [['the guide', `${MD_TARGET}docs/setup.md`], ['the top', `${MD_TARGET}#intro`], ['our site', 'https://example.com/x']]);
  // Never taken as an address to open.
  assert.equal(linkHref(`${MD_TARGET}docs/setup.md`), null);
  assert.equal(writeMarkdown(doc), src);
  assert.deepEqual(markdownLoses(doc), []);
  // A target with a title and angle brackets goes back as it was written.
  const odd = 'See [a](<my notes.md> "Notes") and [b](javascript:alert(1)).\n';
  assert.equal(writeMarkdown(readMarkdown(odd)), odd);
});

test('CB48: a table’s column alignment colons are read into its cells and written back', () => {
  const src = '| Left | Mid | Right | Plain |\n| :--- | :---: | ---: | --- |\n| a | b | c | d |\n';
  const doc = readMarkdown(src);
  const table = doc.content![0];
  const aligns = table.content!.map(r => r.content!.map(c => c.content![0].attrs?.align ?? null));
  assert.deepEqual(aligns, [['left', 'center', 'right', null], ['left', 'center', 'right', null]]);
  assert.equal(writeMarkdown(doc), src);
  assert.deepEqual(markdownLoses(doc), []);
  // Short forms read the same.
  assert.equal(writeMarkdown(readMarkdown('a | b\n:-:|--:\n1 | 2\n')), '| a | b |\n| :---: | ---: |\n| 1 | 2 |\n');
  // A cell aligned otherwise than its column is still said as a loss.
  const mixed = structuredClone(doc);
  mixed.content![0].content![1].content![0].content![0].attrs = { style: 'normal', align: 'right' };
  assert.deepEqual(markdownLoses(mixed), ['alignment and spacing']);
});
