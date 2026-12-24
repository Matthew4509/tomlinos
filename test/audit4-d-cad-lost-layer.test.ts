// CAD Draft, decision on CAD4-P2-1 (= CAD3-P2-3): an item of a .tcad on a layer the file does not list gets that
// layer made for it (with the default look), and the drawing's note says so; a re-save writes the layer in the list.
// Run: node --test test/audit4-d-cad-lost-layer.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTcad, writeTcad } from '../src/apps/cad/model.ts';

const file = (items: unknown[]) => JSON.stringify({ tomlinCad: 1, units: 'mm', current: 'Geometry',
  layers: [{ name: 'Geometry', colour: '#40e0ff', on: true, locked: false, lineType: 'dashed' }], items });

test('an item on a layer the file does not list goes on a layer of that name, made with the default look, and the note says so', () => {
  const r = readTcad(file([
    { type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, layer: 'Lost layer' },
    { type: 'line', a: { x: 0, y: 0 }, b: { x: 2, y: 1 }, layer: 'Lost layer' },
    { type: 'line', a: { x: 0, y: 0 }, b: { x: 3, y: 1 }, layer: 'Geometry' },
  ]));
  assert.deepEqual(r.drawing.ents.map(e => e.layer), ['Lost layer', 'Lost layer', 'Geometry']);
  const made = r.drawing.layers.find(l => l.name === 'Lost layer');
  assert.deepEqual(made, { name: 'Lost layer', colour: '#ffffff', on: true, locked: false, lineType: 'continuous' });
  assert.equal(r.damaged + r.skipped, 0);
  const note = r.renamed.join(' ');
  assert.match(note, /Lost layer/);
  assert.match(note, /2 items/);
  // Saved again, the layer is in the list and the items stay on it, with nothing more to say.
  const back = readTcad(writeTcad(r.drawing));
  assert.deepEqual(back.drawing.ents.map(e => e.layer), ['Lost layer', 'Lost layer', 'Geometry']);
  assert.deepEqual(back.renamed, []);
});

test('an item with no layer name at all still goes on the first layer, as before', () => {
  const r = readTcad(file([{ type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 } }]));
  assert.equal(r.drawing.ents[0].layer, 'Geometry');
  assert.equal(r.drawing.layers.length, 1);
});
