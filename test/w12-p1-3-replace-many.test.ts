// W12-P1-3: Replace in open files made one change per match (1.5 million in a 3 MB tab of "a" lines), which froze the
// page for about 6 s, and Undo for about 9 s. Over ONE_CHANGE_MATCHES matches in a tab, the matches now go in as one
// change from the first to the last: the same text, undone in one step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ONE_CHANGE_MATCHES, replaceChanges } from '../src/apps/notepadpro/findfiles.ts';

const apply = (text: string, changes: Array<{ from: number; to: number; insert: string }>) => {
  let out = '';
  let at = 0;
  for (const c of changes) {
    out += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return out + text.slice(at);
};
const hitsOf = (text: string, find: string, insert: string) => {
  const hits: Array<{ from: number; to: number; insert: string }> = [];
  for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + find.length)) hits.push({ from: i, to: i + find.length, insert });
  return hits;
};

test('W12-P1-3: many matches in a tab go in as one change, giving the same text', () => {
  const text = 'head\n' + 'a\n'.repeat(ONE_CHANGE_MATCHES + 10) + 'tail';
  const hits = hitsOf(text, 'a', 'bb');
  const changes = replaceChanges(text, hits);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].from, hits[0].from);
  assert.equal(changes[0].to, hits[hits.length - 1].to);
  assert.equal(apply(text, changes), text.replaceAll('a', 'bb'));
});

test('W12-P1-3: a few matches still go in one change each (bookmarks and the caret on the lines between stay put)', () => {
  const text = 'one a two a three a';
  const hits = hitsOf(text, 'a', 'X');
  assert.deepEqual(replaceChanges(text, hits), hits);
});
