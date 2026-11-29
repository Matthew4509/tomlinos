// CAD Draft's Basic and Advanced layouts: which drawings have layers of their own (so the window shows the layer
// menus by itself), and an item described without its layer for the Basic layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { P } from '../src/apps/cad/geom.ts';
import { describe, hasOwnLayers, newDrawing, type Ent } from '../src/apps/cad/model.ts';

test('a new drawing has no layers of its own: only the ones CAD Draft keeps', () => {
  assert.equal(hasOwnLayers(newDrawing()), false);
  assert.equal(hasOwnLayers(newDrawing('inch')), false);
});

test('a drawing with a layer added, or one hidden or locked, has layers of its own', () => {
  const added = newDrawing();
  added.layers.push({ name: 'Holes', colour: '#ff0000', on: true, locked: false, lineType: 'continuous' });
  assert.equal(hasOwnLayers(added), true);
  const hidden = newDrawing();
  hidden.layers[0].on = false;
  assert.equal(hasOwnLayers(hidden), true, 'a hidden layer needs the menus to show it again');
  const locked = newDrawing();
  locked.layers[3].locked = true;
  assert.equal(hasOwnLayers(locked), true, 'a locked layer needs the menus to unlock it');
});

test('a drawing from another program with one layer of its own has none to manage; with two it has', () => {
  // A DXF with everything on layer 0 (the reader adds Construction).
  const one = newDrawing();
  one.layers = [{ name: '0', colour: '#ffffff', on: true, locked: false, lineType: 'continuous' }, one.layers[1]];
  one.current = '0';
  assert.equal(hasOwnLayers(one), false);
  const two = newDrawing();
  two.layers = [{ name: '0', colour: '#ffffff', on: true, locked: false, lineType: 'continuous' }, { name: 'CUT', colour: '#ff0000', on: true, locked: false, lineType: 'continuous' }, two.layers[1]];
  two.current = '0';
  assert.equal(hasOwnLayers(two), true);
});

test('an item is described with its layer, or without it for the Basic layout', () => {
  const line: Ent = { id: 1, layer: 'Geometry', type: 'line', a: P(0, 0), b: P(10, 0) };
  assert.equal(describe(line, 'mm')[0], 'Line on layer Geometry');
  assert.equal(describe(line, 'mm', false)[0], 'Line');
  assert.deepEqual(describe(line, 'mm', false).slice(1), describe(line, 'mm').slice(1));
});
