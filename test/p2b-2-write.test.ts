// Write: a picture deleted from an opened Word file is not kept inside the saved file, a chart or text box that a new
// file cannot hold is named before saving, and Replace All right after typing is its own Undo.
// Run: node --test test/p2b-2-write.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readZip } from '../src/apps/archive/read.ts';
import { keptLeftOut, readDocx, writeDocx } from '../src/apps/write/docx.ts';
import { findAll, replaceAll } from '../src/apps/write/find.ts';
import { addPicture } from '../src/apps/write/images.ts';
import { defaultPage, type NodeJSON } from '../src/apps/write/model.ts';
import { buildSchema } from '../src/apps/write/schema.ts';

// A 1 x 1 pixel PNG.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
const para = (...content: NodeJSON[]): NodeJSON => ({ type: 'paragraph', attrs: { style: 'normal' }, content });
const names = async (bytes: Uint8Array) => (await readZip(bytes)).map(e => e.parts.join('/'));
const pmP = import('../public/vendor/prosemirror.js' as string);

test('a picture deleted from an opened Word file is not kept inside the saved file', async () => {
  const pic = addPicture(PNG)!;
  const first = await writeDocx({ type: 'doc', content: [para({ type: 'text', text: 'Hi' }, { type: 'image', attrs: { src: pic, width: 20, height: 20, alt: '' } })] }, defaultPage('en-GB'));
  assert.ok((await names(first)).includes('word/media/image1.png'));
  const read = await readDocx(first);
  const saved = await writeDocx({ ...read.doc, content: [para({ type: 'text', text: 'Hi' })] }, read.page, '', read.source);
  assert.deepEqual((await names(saved)).filter(n => n.includes('media/')), []);
  const rels = new TextDecoder().decode(await (await readZip(saved)).find(e => e.parts.join('/') === 'word/_rels/document.xml.rels')!.read());
  assert.doesNotMatch(rels, /image1\.png/);
  // Kept in the text, it is there once (not the file's copy and Write's copy).
  const again = await writeDocx(read.doc, read.page, '', read.source);
  assert.equal((await names(again)).filter(n => n.includes('media/')).length, 1);
  assert.equal((await readDocx(again)).doc.content?.[0].content?.some(n => n.type === 'image'), true);
});

test('a chart or text box a new file cannot hold is named before the save', async () => {
  const chart: NodeJSON = { type: 'opaque_inline', attrs: { xml: '<w:r><w:drawing><c:chart r:id="rId9"/></w:drawing></w:r>', label: 'Chart' } };
  const box: NodeJSON = { type: 'opaque_block', attrs: { xml: '<w:p><w:r><w:t>plain</w:t></w:r></w:p>', label: 'Text box' } };
  const doc: NodeJSON = { type: 'doc', content: [para({ type: 'text', text: 'See ' }, chart), box] };
  assert.deepEqual(keptLeftOut(doc), ['Chart']);
  // What the save writes says the same.
  const leftOut: string[] = [];
  await writeDocx(doc, defaultPage('en-GB'), '', undefined, { leftOut });
  assert.deepEqual([...new Set(leftOut)], keptLeftOut(doc));
  // Saved over the Word file it came from, nothing is left out.
  const read = await readDocx(await writeDocx({ type: 'doc', content: [para({ type: 'text', text: 'x' })] }, defaultPage('en-GB')));
  assert.deepEqual(keptLeftOut(doc, read.source), []);
});

test('Replace All right after typing is an Undo of its own', async () => {
  const pm = await pmP;
  const schema = buildSchema(pm);
  let state = pm.EditorState.create({ doc: schema.nodeFromJSON({ type: 'doc', content: [para({ type: 'text', text: 'cat and cat' })] }), plugins: [pm.history()] });
  const apply = (tr: any) => (state = state.apply(tr));
  // Typing, then Replace All a moment later (well inside the half second that joins typing into one Undo).
  apply(state.tr.insertText('!', state.doc.content.size - 1).setTime(1000));
  const tr = replaceAll(state, findAll(state.doc, 'cat', { matchCase: false, wholeWord: false }), 'dog');
  apply(tr.setTime(1100));
  assert.equal(state.doc.textContent, 'dog and dog!');
  pm.undo(state, (t: any) => apply(t));
  assert.equal(state.doc.textContent, 'cat and cat!', 'one Undo takes back the replace only');
  pm.undo(state, (t: any) => apply(t));
  assert.equal(state.doc.textContent, 'cat and cat');
});
