// CAD Draft, decision 7 (SVG): a number of 1e15 or more is still refused, but the refusal names the item (its kind,
// its layer and its number in the drawing's list) so the person can find it.
// Run: node --test test/audit4-d-cad-svg-big.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { P } from '../src/apps/cad/geom.ts';
import { CadProblem, newDrawing, type Ent } from '../src/apps/cad/model.ts';
import { writeSvg } from '../src/apps/cad/svg.ts';

const o = { white: true, textAsLines: false, construction: true };

test('the SVG refusal of a number of 1e15 or more names the item: its kind, its layer and its number', () => {
  const d = newDrawing('mm');
  d.ents = [
    { type: 'line', a: P(0, 0), b: P(10, 5), id: 1, layer: 'Geometry' },
    { type: 'circle', c: P(50, 50), r: 5, id: 2, layer: 'Geometry' },
    { type: 'circle', c: P(2e15, 0), r: 5, id: 3, layer: 'Text' },
  ] as Ent[];
  assert.throws(() => writeSvg(d, o), (e: unknown) => {
    const m = (e as Error).message;
    assert.ok(e instanceof CadProblem);
    assert.match(m, /too big for an SVG/);
    assert.match(m, /circle/i);
    assert.match(m, /layer Text/);
    assert.match(m, /item 3\b/i);
    return true;
  });
});

test('a radius of 1e15 or more is named the same way; an ordinary drawing still writes', () => {
  const d = newDrawing('mm');
  d.ents = [{ type: 'arc', c: P(0, 0), r: 1e16, a0: 0, a1: 1, id: 1, layer: 'Geometry' }] as Ent[];
  assert.throws(() => writeSvg(d, o), /Arc on layer Geometry/);
  d.ents = [{ type: 'line', a: P(0, 0), b: P(1e9, 5), id: 1, layer: 'Geometry' }] as Ent[];
  assert.match(writeSvg(d, o).text, /x2="1000000000"/);
});
