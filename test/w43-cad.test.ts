// CAD Draft: a .tcad whose photo cannot be read says so on its own ("The photo under the drawing could not be read and
// was left out.") rather than counting it as a damaged item, and one left-out item reads "It was", not "They were".
// Run: node --test test/w43-cad.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { leftOutWords, readTcad } from '../src/apps/cad/model.ts';

const tcad = (photo: unknown, items: unknown[] = [{ type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, layer: 'Geometry' }]) => JSON.stringify({
  tomlinCad: 1, units: 'mm', current: 'Geometry',
  layers: [{ name: 'Geometry', colour: '#40e0ff', on: true, locked: false, lineType: 'continuous' }],
  items, ...(photo === undefined ? {} : { photo }) });

test('W43: a damaged photo alone is said as the photo, not as an item', () => {
  const read = readTcad(tcad({ jpeg: 'not base64!', px: 10, py: 10 }));
  assert.deepEqual([read.damaged, read.skipped, read.photoLost], [0, 0, true]);
  assert.deepEqual(leftOutWords(read), { words: 'The photo under the drawing could not be read and was left out.', one: true });
});

test('W43: a damaged photo with a damaged item says both, each in its own words', () => {
  const read = readTcad(tcad(false, [{ type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, layer: 'Geometry' }, { type: 'line', a: { x: 0 }, layer: 'Geometry' }]));
  assert.deepEqual([read.damaged, read.photoLost], [1, true]);
  const said = leftOutWords(read);
  assert.match(said.words, /^An item could not be opened: 1 item is damaged \(.+\)\. It was left out\. The photo under the drawing could not be read and was left out\.$/);
  assert.equal(said.one, false);
  assert.doesNotMatch(said.words, /photo under the drawing is damaged/);
});

test('W43: two left-out items read "They were"; nothing left out says nothing', () => {
  assert.deepEqual(leftOutWords({ skipped: 1, damaged: 1, why: 'a number is missing', photoLost: false }), {
    words: 'Some items could not be opened: 1 item is of a kind this version of CAD Draft does not know; 1 item is damaged (a number is missing). They were left out.',
    one: false,
  });
  assert.deepEqual(leftOutWords(readTcad(tcad(undefined))), { words: '', one: false });
});

test('W43: CAD Draft opens a drawing with an unreadable photo as a copy, with these words', () => {
  const src = readFileSync(new URL('../src/apps/cad.ts', import.meta.url), 'utf8');
  assert.match(src, /if \(read\.skipped \|\| read\.damaged \|\| read\.photoLost\)/);
  assert.match(src, /leftOutWords\(read\)/);
  assert.doesNotMatch(src, /\. They were left out\. Saving this copy/);
});
