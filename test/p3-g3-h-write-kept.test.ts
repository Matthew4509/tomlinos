// Write: a kept part's token (what its copied HTML carries, so pasting brings the part back) is let go when the last
// window that has had the part closes, unless another open window has it or it is in the last thing copied; shown
// again, the part gets a new token that pastes as before. The key a window holds is the one the part's drawing uses.
// Run: node --test test/p3-g3-h-write-kept.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSchema, keptHolder, keptKey, keptKeyOf, keptPart, keptToken, noteCopiedKept } from '../src/apps/write/schema.ts';

let n = 0;
/** A kept part no other test uses. */
const part = () => ({ xml: `<w:txbx n="${++n}"/>`, label: `Text box ${n}` });

test('closing the only window that had a kept part lets its token go; shown again it gets a new one', () => {
  const a = new AbortController();
  const held = keptHolder(a.signal);
  const p = part();
  const token = keptToken(p.xml, p.label);
  held.add(keptKey(p.xml, p.label));
  assert.deepEqual(keptPart(token), { xml: p.xml, label: p.label });
  a.abort();
  assert.equal(keptPart(token), undefined, 'the token is let go');
  const again = keptToken(p.xml, p.label);
  assert.notEqual(again, token);
  assert.deepEqual(keptPart(again), { xml: p.xml, label: p.label }, 'the new token pastes the part');
});

test('a kept part another open window has keeps its token until that one closes too', () => {
  const a = new AbortController(), b = new AbortController();
  const ha = keptHolder(a.signal), hb = keptHolder(b.signal);
  const p = part();
  const token = keptToken(p.xml, p.label);
  ha.add(keptKey(p.xml, p.label));
  hb.add(keptKey(p.xml, p.label));
  a.abort();
  assert.ok(keptPart(token), 'B still has it');
  b.abort();
  assert.equal(keptPart(token), undefined);
});

test('a kept part in the last thing copied keeps its token after its window closes, until something else is copied', () => {
  const a = new AbortController();
  const held = keptHolder(a.signal);
  const p = part();
  const token = keptToken(p.xml, p.label);
  held.add(keptKey(p.xml, p.label));
  noteCopiedKept([keptKey(p.xml, p.label)]);
  a.abort();
  assert.ok(keptPart(token), 'copy, close, paste elsewhere still works');
  noteCopiedKept([]);
  // A window that has it again (pasted there) and then closes lets it go.
  const b = new AbortController();
  keptHolder(b.signal).add(keptKey(p.xml, p.label));
  b.abort();
  assert.equal(keptPart(token), undefined);
});

test('a token no window took stays (as before), and a Markdown part with its words is a part of its own', () => {
  const p = part();
  const token = keptToken(p.xml, p.label);
  const md = keptToken('', 'Front matter', '---\ntitle: x\n---');
  const a = new AbortController();
  keptHolder(a.signal).add(keptKey('', 'Front matter'));
  a.abort();
  assert.ok(keptPart(token));
  assert.deepEqual(keptPart(md), { xml: '', label: 'Front matter', md: '---\ntitle: x\n---' }, 'not the part with no words');
});

test("a kept part's node gives the key its drawing's token is made from; other nodes give none", async () => {
  const pm = await import('../public/vendor/prosemirror.js' as string);
  const schema = buildSchema(pm);
  const inline = schema.nodes.opaque_inline.create({ xml: '<w:object/>', label: 'Equation' });
  const block = schema.nodes.opaque_block.create({ xml: '', label: 'Front matter', md: 'title: y' });
  assert.equal(keptKeyOf(inline), keptKey('<w:object/>', 'Equation'));
  assert.equal(keptKeyOf(block), keptKey('', 'Front matter', 'title: y'));
  assert.equal(keptKeyOf(schema.nodes.paragraph.create()), null);
  // The node's drawing carries the token of that key.
  const spec = schema.nodes.opaque_inline.spec as { toDOM: (node: unknown) => [string, Record<string, string>, ...unknown[]] };
  assert.equal(keptPart(spec.toDOM(inline)[1]['data-wp-kept'])?.xml, '<w:object/>');
});
