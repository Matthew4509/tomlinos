// Write never loses part of a .md file without saying so:
//   - a .md file saved in place keeps each code block's language and its front matter, word for word;
//   - a Markdown line too long to read for its markup is said when the file is opened.
// Run: node --test test/review-write-md.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMarkdown, writeMarkdown } from '../src/apps/write/markdown.ts';
import { plainText } from '../src/apps/write/model.ts';
import { buildSchema } from '../src/apps/write/schema.ts';

const schemaP = import('../public/vendor/prosemirror.js' as string).then(pm => ({ schema: buildSchema(pm) }));

test('saving a .md file keeps every code block\'s language', async () => {
  const md = '# Notes\n\n```ts\nconst a = 1;\n```\n\nText\n\n~~~python\nprint(1)\n\nprint(2)\n~~~\n\n```\nplain\n```\n';
  const changes = new Set<string>();
  const doc = readMarkdown(md, changes);
  const { schema } = await schemaP;
  schema.nodeFromJSON(doc).check();
  // Through the editor's own document, as a save does: the language must survive the schema.
  const back = writeMarkdown(schema.nodeFromJSON(doc).toJSON());
  assert.match(back, /```ts\nconst a = 1;\n```/);
  assert.match(back, /```python\nprint\(1\)\n\nprint\(2\)\n```/);
  assert.match(back, /```\nplain\n```/);
  assert.deepEqual([...changes], []);
  // Two code blocks one after the other in different languages stay two blocks.
  const two = writeMarkdown(schema.nodeFromJSON(readMarkdown('```js\na\n```\n```css\nb\n```\n')).toJSON());
  assert.match(two, /```js\na\n```\n\n```css\nb\n```/);
});

test('saving a .md file keeps its front matter word for word, first, and says nothing is lost', async () => {
  const front = '---\ntitle: Hello: world\ntags: [a, b]\n# a comment\n\nempty above: yes\n---\n';
  const md = `${front}\nBody text\n\n---\n\nAfter a rule\n`;
  const changes = new Set<string>();
  const doc = readMarkdown(md, changes);
  const { schema } = await schemaP;
  const saved = writeMarkdown(schema.nodeFromJSON(doc).toJSON());
  assert.ok(saved.startsWith(front), saved);
  assert.match(saved, /Body text\n\nAfter a rule/);
  // The rule further down is still said; the front matter is not.
  assert.deepEqual([...changes], ['lines across the page']);
  // One key (which would read as an underlined heading without the rule), and the "..." closing YAML also allows.
  for (const one of ['---\ntitle: x\n---\nBody\n', '---\ntitle: x\n...\nBody\n']) {
    const out = writeMarkdown(schema.nodeFromJSON(readMarkdown(one)).toJSON());
    assert.ok(out.startsWith(one.split('Body')[0]), out);
    assert.match(out, /Body/);
  }
  // A rule at the top with no closing one is not front matter: read as before.
  const ruled = readMarkdown('---\n\nJust text\n');
  assert.equal(plainText(ruled).trim(), 'Just text');
});

test('a Markdown line too long to read for its markup is said when the file is opened', () => {
  const changes = new Set<string>();
  readMarkdown(`Short **bold** line\n\n${'word *star* '.repeat(2500)}\n`, changes);
  assert.ok([...changes].some(c => /very long lines/.test(c)), [...changes].join('; '));
  const fine = new Set<string>();
  readMarkdown('Short **bold** line\n', fine);
  assert.deepEqual([...fine], []);
});
