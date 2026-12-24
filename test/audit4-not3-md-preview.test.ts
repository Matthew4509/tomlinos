// Light Code, round-3 audit NOT3-P1-9 (re-run in round 4): typing in a 2 MB Markdown file with the preview on held the
// page for seconds, as every change parsed the whole text in one go and rebuilt every element of the preview. Now the
// text is parsed a step at a time with the page given back in between, and only the blocks a change touched are drawn
// again (the browser check is in test/browser-audit3-notes.mjs).
// Run: node --test test/audit4-not3-md-preview.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedBlocks, layoutMarkdown, parseInSlices, renderMarkdown, type MarkdownParser } from '../src/apps/notepadpro/markdown.ts';

const cm = await import(new URL('../public/vendor/codemirror.js', import.meta.url).href);
const parser = (cm.markdownParser as { configure(x: unknown): MarkdownParser }).configure(cm.GFM);

const para = 'Some *text* with a [link](https://example.invalid) and `code`.\n\n';
const SAMPLE = '# Title\n\nA [ref link][r] and www.example.com.\n\n- one\n- two\n\n```js\nlet a = 1;\n\nlet b = 2;\n```\n\n> quote\n> more\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[r]: https://example.org\n';

test('NOT3-P1-9: a long text is parsed a step at a time, giving the page back, and reads the same as parsed at once', async () => {
  const text = SAMPLE + para.repeat(Math.floor((2 * 1024 * 1024) / para.length));
  let pauses = 0;
  const tree = await parseInSlices(parser, text, () => false, 8, async () => void pauses++);
  assert.ok(tree, 'parsed');
  assert.ok(pauses > 5, `the page was given back ${pauses} times while 2 MB was parsed`);
  const sliced = layoutMarkdown(text, tree!);
  const whole = layoutMarkdown(text, parser.parse(text));
  assert.equal(sliced.keys.length, whole.keys.length);
  assert.deepEqual(sliced.keys.slice(0, 50).map((_, i) => sliced.render(i)), whole.keys.slice(0, 50).map((_, i) => whole.render(i)));
});

test('NOT3-P1-9: a newer change stops a parse under way', async () => {
  const text = para.repeat(20000);
  let pauses = 0;
  const tree = await parseInSlices(parser, text, () => pauses >= 2, 1, async () => void pauses++);
  assert.equal(tree, null);
});

test('NOT3-P1-9: the preview drawn block by block is the preview drawn whole', () => {
  const laid = layoutMarkdown(SAMPLE, parser.parse(SAMPLE));
  assert.deepEqual(laid.keys.flatMap((_, i) => laid.render(i)), renderMarkdown(SAMPLE, parser));
  // The reference link took its address from the "[r]:" line at the end.
  assert.match(JSON.stringify(laid.render(1)), /https:\/\/example\.org/);
});

test('NOT3-P1-9: one letter typed in a long text redraws only the block it is in', () => {
  const text = para.repeat(10000);
  const before = layoutMarkdown(text, parser.parse(text));
  const at = para.length * 5000 + 5;
  const typed = text.slice(0, at) + 'x' + text.slice(at);
  const after = layoutMarkdown(typed, parser.parse(typed));
  assert.equal(after.refs, before.refs);
  assert.deepEqual(changedBlocks(before.keys, after.keys), { start: 5000, oldEnd: 5001, newEnd: 5001 });
  // A new paragraph (Enter twice in the middle of one) is one block replaced by two; a block removed is one gone.
  const split = text.slice(0, at) + '\n\n' + text.slice(at);
  assert.deepEqual(changedBlocks(before.keys, layoutMarkdown(split, parser.parse(split)).keys), { start: 5000, oldEnd: 5001, newEnd: 5002 });
  const cut = text.slice(0, para.length * 5000) + text.slice(para.length * 5001);
  const gone = changedBlocks(before.keys, layoutMarkdown(cut, parser.parse(cut)).keys);
  assert.equal(gone.oldEnd - gone.start, 1);
  assert.equal(gone.newEnd - gone.start, 0);
});

test('NOT3-P1-9: a changed "[name]: address" line is seen, so the links are drawn again', () => {
  const a = layoutMarkdown(SAMPLE, parser.parse(SAMPLE));
  const other = SAMPLE.replace('https://example.org', 'https://example.net');
  const b = layoutMarkdown(other, parser.parse(other));
  assert.notEqual(a.refs, b.refs);
  // The paragraph with the link has the same text, so only the refs say it must be drawn again.
  assert.equal(a.keys[1], b.keys[1]);
});
