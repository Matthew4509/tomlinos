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

test('L8: the cut-off and the note agree: 4e-11, 6e-11 and 9.9e-11 are written as 0 and counted, 1e-10 is written in full and not counted', () => {
  const d = newDrawing('mm');
  d.ents = [{ type: 'line', a: P(4e-11, 6e-11), b: P(9.9e-11, 1e-10), id: 1, layer: 'Geometry' } as Ent];
  for (const version of DXF_VERSION_LIST) {
    const w = writeDxf(d, { ...opts, version });
    const lines = new TextDecoder().decode(w.bytes).split(/\r?\n/);
    const at = lines.findIndex((l, i) => l.trim() === 'LINE' && lines[i - 1].trim() === '0');
    assert.ok(at > 0, `${version}: no LINE written`);
    const value = (code: string) => {
      for (let i = at + 1; i < lines.length - 1; i += 2) {
        if (lines[i].trim() === '0') break;
        if (lines[i].trim() === code) return lines[i + 1].trim();
      }
      return undefined;
    };
    assert.deepEqual([value('10'), value('20'), value('11'), value('21')], ['0.0', '0.0', '0.0', '0.0000000001'], version);
    const back = readDxf(w.bytes).drawing.ents[0] as Ent & { a: { x: number; y: number }; b: { x: number; y: number } };
    assert.deepEqual([back.a.x, back.a.y, back.b.x, back.b.y], [0, 0, 0, 1e-10], version);
    assert.ok(w.notes.includes('3 values smaller than 0.0000000001 were written as 0.'), `${version}: ${w.notes.join(' | ')}`);
  }
});
