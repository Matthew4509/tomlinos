// CAD Draft, decision 7 (DXF): a value smaller than 0.0000000001 is still written as 0 (safe for every DXF reader),
// but the output's note counts them, so the change is said. Numbers the writer works out itself are not counted.
// Run: node --test test/audit4-d-cad-dxf-tiny.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { P } from '../src/apps/cad/geom.ts';
import { newDrawing, type Ent } from '../src/apps/cad/model.ts';
import { DXF_VERSION_LIST, readDxf, writeDxf } from '../src/apps/cad/dxf.ts';
import { sampleDrawing } from './cad-sample-drawing.ts';

const opts = { textAsLines: false, construction: true, hidden: true };

test('two tiny coordinates of a line are written as 0 and the note says "2 values smaller than 0.0000000001 were written as 0"', () => {
  const d = newDrawing('mm');
  d.ents = [{ type: 'line', a: P(3e-11, -7e-13), b: P(10, 5), id: 1, layer: 'Geometry' } as Ent];
  for (const version of DXF_VERSION_LIST) {
    const w = writeDxf(d, { ...opts, version });
    const back = readDxf(w.bytes).drawing.ents[0] as Ent & { a: { x: number; y: number } };
    assert.equal(back.a.x, 0, version);
    assert.ok(w.notes.includes('2 values smaller than 0.0000000001 were written as 0.'), `${version}: ${w.notes.join(' | ')}`);
  }
});

test('an ordinary drawing says nothing of tiny values (the writer\'s own rounding noise is not counted)', () => {
  for (const units of ['mm', 'inch'] as const) {
    for (const version of DXF_VERSION_LIST) {
      const w = writeDxf(sampleDrawing(units), { ...opts, version });
      assert.ok(!w.notes.some(n => /smaller than/.test(n)), `${units} ${version}: ${w.notes.join(' | ')}`);
    }
  }
});

test('one tiny value is said in the singular', () => {
  const d = newDrawing('mm');
  d.ents = [{ type: 'circle', c: P(1e-12, 4), r: 5, id: 1, layer: 'Geometry' } as Ent];
  assert.ok(writeDxf(d, { ...opts, version: '2018' }).notes.includes('1 value smaller than 0.0000000001 was written as 0.'));
});
