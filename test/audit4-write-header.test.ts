// A Word header or footer of more than one line (a letterhead: a name, an address, a logo) is never cut short without
// a word: opening it says what Write does not show, and a header changed in Write keeps the other lines and the logo
// (with the picture they name) in the saved file. A date field in the changed line is asked about before the save.
// LibreOffice headers of more than one line are named on opening too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';
import { headerChangeLoses, readDocx, writeDocx } from '../src/apps/write/docx.ts';
import { readOdt } from '../src/apps/write/odt.ts';
import { readZip } from '../src/apps/archive/read.ts';

const enc = new TextEncoder();
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
const T = (n: string, s: string | Uint8Array) => ({ name: n, data: typeof s === 'string' ? enc.encode(s) : s, modified: 0 });
const said = (r: { dropped: string[]; kept: string[] }) => [...r.dropped, ...r.kept].join(' | ');
const LOGO = '<w:r><w:drawing><wp:anchor><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="Logo"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rLogo"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

/** A Word letter whose header has two lines (and, with `logo`, a picture beside the first) and whose footer has two. */
const letterhead = (opts: { logo?: boolean; date?: boolean } = {}) => zipDeflate([
  T('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>'),
  T('_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
  T('word/_rels/document.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rH" Type="${REL}/header" Target="header1.xml"/><Relationship Id="rF" Type="${REL}/footer" Target="footer1.xml"/></Relationships>`),
  T('word/header1.xml', `<?xml version="1.0"?><w:hdr ${W_NS}><w:p><w:r><w:t>Acme Ltd</w:t></w:r>${opts.logo ? LOGO : ''}${opts.date ? '<w:fldSimple w:instr=" DATE \\@ &quot;d MMMM yyyy&quot; "><w:r><w:t>1 May</w:t></w:r></w:fldSimple>' : ''}</w:p><w:p><w:r><w:t>1 High Street, Leeds</w:t></w:r></w:p></w:hdr>`),
  ...(opts.logo ? [T('word/_rels/header1.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rLogo" Type="${REL}/image" Target="media/logo.png"/></Relationships>`), T('word/media/logo.png', PNG)] : []),
  T('word/footer1.xml', `<?xml version="1.0"?><w:ftr ${W_NS}><w:p><w:r><w:t>Registered in England</w:t></w:r></w:p><w:p><w:r><w:t>Company number 123</w:t></w:r></w:p></w:ftr>`),
  T('word/document.xml', `<?xml version="1.0"?><w:document ${W_NS}><w:body><w:p><w:r><w:t>Dear Sir</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rH"/><w:footerReference w:type="default" r:id="rF"/></w:sectPr></w:body></w:document>`),
]);

const unzip = async (bytes: Uint8Array) => {
  const files = new Map<string, string>();
  for (const e of readZip(bytes)) if (!e.folder) files.set(e.parts.join('/'), new TextDecoder().decode(await e.read()));
  return files;
};
/** The header or footer part Word shows after the save, and its relationships part. */
const shownPart = (files: Map<string, string>, tag: 'headerReference' | 'footerReference') => {
  const rid = new RegExp(`<w:${tag}[^>]*r:id="([^"]+)"`).exec(files.get('word/document.xml') ?? '')?.[1];
  const rel = new RegExp(`<Relationship[^>]*Id="${rid}"[^>]*>`).exec(files.get('word/_rels/document.xml.rels') ?? '')?.[0] ?? '';
  const target = /Target="([^"]+)"/.exec(rel)?.[1] ?? '';
  return { target, xml: files.get('word/' + target) ?? '', rels: files.get(`word/_rels/${target}.rels`) ?? '' };
};

test('WRI4-P0-1: a Word header of more than one line says on opening what Write does not show', async () => {
  const r = await readDocx(await letterhead({ logo: true }));
  assert.deepEqual(r.page.header, { l: 'Acme Ltd', c: '', r: '' });
  assert.match(said(r), /the header’s other lines and picture or logo \(Write shows its first line only; saving keeps the rest\)/, said(r));
  assert.match(said(r), /the footer’s other lines/, 'the footer of two lines is named too');
  assert.equal(r.dropped.length, 0, 'nothing is listed as lost: Save does not warn of a loss that does not happen');
});

test('WRI4-P0-1b: changing that header in Write and saving keeps its second line, its logo and the logo picture', async () => {
  const r = await readDocx(await letterhead({ logo: true }));
  const saved = await writeDocx(r.doc, { ...r.page, header: { ...r.page.header, r: 'Page &P' } }, 't', r.source);
  const files = await unzip(saved);
  const head = shownPart(files, 'headerReference');
  assert.ok(head.xml.includes('1 High Street, Leeds'), `the second line is kept in ${head.target}`);
  assert.ok(head.xml.includes('Acme Ltd') && /PAGE/.test(head.xml), 'the changed line is there, with its page number');
  assert.ok(head.xml.includes('r:embed="rLogo"'), 'the logo is kept');
  assert.ok(head.rels.includes('Target="media/logo.png"'), 'the logo names its picture');
  assert.ok(files.has('word/media/logo.png'), 'the picture file is kept');
  assert.equal((head.xml.match(/Acme Ltd/g) ?? []).length, 1, 'the changed line is not there twice');
  // The footer, not changed, is the file's own.
  assert.equal(shownPart(files, 'footerReference').target, 'footer1.xml');

  // Opened again and changed again: still both lines and the logo, and the first new part is not left behind.
  const again = await readDocx(saved);
  assert.equal(again.page.header.r, 'Page &P');
  const twice = await unzip(await writeDocx(again.doc, { ...again.page, header: { l: 'Acme Group', c: '', r: '' } }, 't', again.source));
  const head2 = shownPart(twice, 'headerReference');
  assert.ok(head2.xml.includes('Acme Group') && head2.xml.includes('1 High Street, Leeds') && head2.xml.includes('rLogo'));
  assert.ok(head2.rels.includes('media/logo.png') && twice.has('word/media/logo.png'));
  assert.ok(!twice.has(`word/${head.target}`) && !twice.has(`word/_rels/${head.target}.rels`), 'the part of the earlier save went with its relationships');
});

test('a footer changed in Write keeps its other lines; emptied, the lines Write did not show stay', async () => {
  const r = await readDocx(await letterhead());
  const changed = await unzip(await writeDocx(r.doc, { ...r.page, footer: { l: '', c: '&P', r: '' } }, 't', r.source));
  const foot = shownPart(changed, 'footerReference');
  assert.ok(foot.xml.includes('Company number 123') && /PAGE/.test(foot.xml) && !foot.xml.includes('Registered in England'));
  const emptied = await unzip(await writeDocx(r.doc, { ...r.page, footer: { l: '', c: '', r: '' } }, 't', r.source));
  assert.ok(shownPart(emptied, 'footerReference').xml.includes('Company number 123'), 'the line Write did not show is not taken out');
});

test('a header of one line changed in Write is that line only, and nothing is asked', async () => {
  const one = await zipDeflate([
    T('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'),
    T('_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    T('word/_rels/document.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rH" Type="${REL}/header" Target="header1.xml"/></Relationships>`),
    T('word/header1.xml', `<?xml version="1.0"?><w:hdr ${W_NS}><w:p><w:r><w:t>Acme Ltd</w:t></w:r></w:p></w:hdr>`),
    T('word/document.xml', `<?xml version="1.0"?><w:document ${W_NS}><w:body><w:p><w:r><w:t>Hi</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rH"/></w:sectPr></w:body></w:document>`),
  ]);
  const r = await readDocx(one);
  assert.ok(!/header/.test(said(r)), said(r));
  const page = { ...r.page, header: { l: 'Acme', c: '', r: '' } };
  assert.deepEqual(headerChangeLoses(r.source, page), []);
  const files = await unzip(await writeDocx(r.doc, page, 't', r.source));
  const head = shownPart(files, 'headerReference');
  assert.ok(head.xml.includes('>Acme<') && !head.xml.includes('Acme Ltd'));
  const cleared = await unzip(await writeDocx(r.doc, { ...r.page, header: { l: '', c: '', r: '' } }, 't', r.source));
  assert.ok(!/<w:headerReference/.test(cleared.get('word/document.xml')!), 'emptied, a one-line header is gone, as before');
});

test('a date field in the header line: named on opening, and a change to that line is asked about before saving', async () => {
  const r = await readDocx(await letterhead({ date: true }));
  assert.match(said(r), /date or other field/);
  assert.deepEqual(headerChangeLoses(r.source, r.page), [], 'not changed: nothing lost, nothing asked');
  assert.deepEqual(headerChangeLoses(r.source, { ...r.page, footer: { l: 'x', c: '', r: '' } }), [], 'only the footer changed');
  assert.deepEqual(headerChangeLoses(r.source, { ...r.page, header: { l: 'Acme', c: '', r: '' } }), ['a date or other field in the header']);
});

test('WRI4 sibling: a LibreOffice header or footer of more than one line is named on opening', async () => {
  const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"';
  const bytes = await zipDeflate([
    T('mimetype', 'application/vnd.oasis.opendocument.text'),
    T('content.xml', `<?xml version="1.0"?><office:document-content ${NS}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    T('styles.xml', `<?xml version="1.0"?><office:document-styles ${NS}><office:master-styles><style:master-page style:name="Standard"><style:header><text:p/><text:p>Acme Ltd<draw:frame draw:name="Logo"/></text:p><text:p>1 High Street</text:p></style:header><style:footer><text:p>Page <text:page-number>1</text:page-number></text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`),
  ]);
  const r = await readOdt(bytes);
  assert.equal(r.page.header.c, 'Acme Ltd', 'the first line with words is shown (not the empty one before it)');
  assert.match(r.dropped.join(' | '), /the header’s other lines and picture or logo/);
  assert.ok(!/footer/.test(r.dropped.join(' | ')), 'a footer of one line is not named');
});
