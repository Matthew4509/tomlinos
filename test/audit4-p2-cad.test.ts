// CAD Draft, audit round 4, the P2 faults: .tcad layers whose names differ only by spaces are kept apart (and the
// person told), a named workpiece preset is never replaced by another of another name, and a DXF number written
// 0x10, Infinity or left empty is not read as a number.
// Run: node --test test/audit4-p2-cad.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/apps/cad/model.ts';
import * as D from '../src/apps/cad/dxf.ts';
import * as G from '../src/apps/cad/geom.ts';

const enc = (l: string[]) => new TextEncoder().encode(l.join('\r\n') + '\r\n');
const ents = (items: string[]) => enc(['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...items, '0', 'ENDSEC', '0', 'EOF']);

test('CAD4-P2-2: two .tcad layers whose names differ only by spaces stay two layers, each with its own look and items, and it is said', () => {
  const d = M.newDrawing('mm');
  d.layers.push({ name: 'B', colour: '#ff0000', on: true, locked: false, lineType: 'continuous' }, { name: 'B ', colour: '#00ff00', on: false, locked: false, lineType: 'dashed' });
  d.ents.push({ id: 1, layer: 'B', type: 'point', p: G.P(1, 1) } as M.Ent, { id: 2, layer: 'B ', type: 'point', p: G.P(5, 5) } as M.Ent);
  d.current = 'B ';
  const back = M.readTcad(M.writeTcad(d));
  assert.equal(back.drawing.layers.length, d.layers.length, 'no layer joined to another');
  const b = back.drawing.layers.find(l => l.name === 'B')!;
  const other = back.drawing.layers.find(l => l.name === 'B (2)')!;
  assert.ok(b && other, JSON.stringify(back.drawing.layers.map(l => l.name)));
  assert.equal(b.colour, '#ff0000');
  assert.deepEqual([other.colour, other.on, other.lineType], ['#00ff00', false, 'dashed'], 'the second layer keeps its own look');
  assert.equal(back.drawing.ents.find(e => e.id === 1)!.layer, 'B');
  assert.equal(back.drawing.ents.find(e => e.id === 2)!.layer, 'B (2)', 'its item stays on it');
  assert.equal(back.drawing.current, 'B (2)', 'the current layer follows it');
  assert.equal(back.renamed.length, 1);
  assert.match(back.renamed[0], /“B ” is shown as “B \(2\)”.*apart from spaces/);
  // A drawing with no such layers says nothing.
  assert.deepEqual(M.readTcad(M.writeTcad(M.newDrawing('mm'))).renamed, []);
});

test('CAD4-P2-2: a long layer name keeps its new name inside the 64-letter limit', () => {
  const long = 'L'.repeat(64);
  const d = M.newDrawing('mm');
  d.layers.push({ name: long, colour: '#ff0000', on: true, locked: false, lineType: 'continuous' }, { name: ` ${long}`, colour: '#00ff00', on: true, locked: false, lineType: 'continuous' });
  const back = M.readTcad(M.writeTcad(d));
  const names = back.drawing.layers.map(l => l.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.every(n => n.length <= 64), JSON.stringify(names));
});

const p = (name: string, w: number, h = 500, units: 'mm' | 'inch' = 'mm'): M.WorkpiecePreset => ({ name, w, h, units });

test('CAD4-P2-3: a new workpiece preset with its own name never replaces another named preset of the same size', () => {
  const list = M.keepPreset([], p('Oak board', 1000));
  const after = M.keepPreset(list, p('Pine board', 1000));
  assert.deepEqual(after.map(q => q.name), ['Oak board', 'Pine board']);
});

test('CAD4-P2-3: a preset with no name of its own is named in its place, and is not kept twice beside a named one', () => {
  let list = M.keepPreset([], p(M.presetName(1000, 500, 'mm'), 1000));
  list = M.keepPreset(list, p('Oak board', 1000));
  assert.deepEqual(list.map(q => q.name), ['Oak board'], 'the unnamed one takes the name');
  list = M.keepPreset(list, p(M.presetName(1000, 500, 'mm'), 1000));
  assert.deepEqual(list.map(q => q.name), ['Oak board'], 'no second preset of the same size with no name');
});

test('CAD4-P2-3: past the tenth preset the one let go is named', () => {
  let list: M.WorkpiecePreset[] = [];
  for (let i = 0; i < M.MAX_PRESETS; i++) {
    const r = M.addPreset(list, p(`P${i}`, 10 + i));
    assert.equal(r.dropped, null);
    list = r.list;
  }
  const r = M.addPreset(list, p('Eleventh', 99));
  assert.equal(r.list.length, M.MAX_PRESETS);
  assert.equal(r.dropped?.name, 'P0');
  assert.equal(r.list.at(-1)?.name, 'Eleventh');
});

test('CAD4-P2-4: a DXF coordinate written 0x10, Infinity or left empty is not read as a number; the item is left out and counted', () => {
  const line = (x: string) => ['0', 'LINE', '8', 'L', '10', x, '20', '0', '11', '10', '21', '10'];
  for (const bad of ['0x10', '', '0b1', '0o7', 'Infinity', '1e', '--1', '1.2.3']) {
    const r = D.readDxf(ents(line(bad)));
    assert.equal(r.drawing.ents.length, 0, `${JSON.stringify(bad)} read as ${JSON.stringify(r.drawing.ents.map(e => (e as { a: { x: number } }).a.x))}`);
    assert.equal(r.leftOut, 1, JSON.stringify(bad));
  }
  // Numbers as DXF writes them still read.
  for (const [good, x] of [['16', 16], ['-0.5', -0.5], ['.5', 0.5], ['5.', 5], ['1.5E+3', 1500], ['+2', 2], ['  3.25  ', 3.25]] as const) {
    const r = D.readDxf(ents(line(good)));
    assert.equal(r.drawing.ents.length, 1, good);
    assert.equal((r.drawing.ents[0] as { a: { x: number } }).a.x, x, good);
  }
  assert.ok(Number.isNaN(D.dxfNumber('0x10')));
  assert.equal(D.dxfNumber('1e-5'), 1e-5);
});
