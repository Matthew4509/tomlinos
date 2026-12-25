// Write keeps a Markdown file's front matter (its settings block at the top) as a grey label and writes it back to a
// .md word for word. A Word document has no place for it, and a save as .docx left it out without a word; Write now
// asks first, as it does for the other parts a save leaves out.
// Run: node --test test/p3-g3-j-write.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasFrontMatter, readMarkdown } from '../src/apps/write/markdown.ts';
import { writeDocx } from '../src/apps/write/docx.ts';
import { buildSchema } from '../src/apps/write/schema.ts';
import { readZip } from '../src/core/unzip.ts';
import { defaultPage, type NodeJSON } from '../src/apps/write/model.ts';

const schemaP = import('../public/vendor/prosemirror.js' as string).then(pm => ({ schema: buildSchema(pm) }));

test('C5: a document read from a .md with front matter is known to hold it (through the editor\'s schema); one without is not', async () => {
  const { schema } = await schemaP;
  const withIt = schema.nodeFromJSON(readMarkdown('---\ntitle: Notes\ntags: [a, b]\n---\n\n# Notes\n\nText\n')).toJSON();
  assert.equal(hasFrontMatter(withIt), true);
  const without = schema.nodeFromJSON(readMarkdown('# Notes\n\n---\n\nText\n')).toJSON();
  assert.equal(hasFrontMatter(without), false);
});

test('C5: the .docx really has nothing of the front matter (which is why Write asks)', async () => {
  const { schema } = await schemaP;
  const doc = schema.nodeFromJSON(readMarkdown('---\ntitle: Quarterly notes\n---\n\nBody text\n')).toJSON();
  const bytes = await writeDocx(doc as NodeJSON, defaultPage('en-GB'), 'Notes');
  const part = readZip(bytes).find(f => f.parts.join('/') === 'word/document.xml')!;
  const xml = new TextDecoder().decode(await part.read());
  assert.match(xml, /Body text/);
  assert.doesNotMatch(xml, /Quarterly notes/);
});

test('C5: Save as .docx asks before leaving the front matter out', () => {
  const src = readFileSync(new URL('../src/apps/write.ts', import.meta.url), 'utf8');
  assert.match(src, /if \(as === 'docx'\) \{[\s\S]{0,200}hasFrontMatter\(view\.state\.doc\.toJSON\(\)\) && !\(await shell\.dialogs\.confirm\(\{ title: 'Save without the front matter\?'/);
});
