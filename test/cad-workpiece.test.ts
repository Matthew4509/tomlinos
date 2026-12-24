// CAD Draft's workpiece: a fixed area from 0,0 to its width and height (up and to the right), kept in the drawing;
// which items stand outside it (shown in yellow); the size that fits round what is drawn; and its place in a DXF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { P } from '../src/apps/cad/geom.ts';
import { writeDxf } from '../src/apps/cad/dxf.ts';
import {
  MAX_PRESETS, changePreset, fitWorkpiece, keepPreset, newDrawing, outsideWorkpiece, presetName, readPresets, readTcad, readWorkpiece, writeTcad, type Ent, type WorkpiecePreset,
} from '../src/apps/cad/model.ts';

const wp = { w: 1000, h: 500 };
const ent = (shape: object, id = 1): Ent => ({ id, layer: 'Geometry', ...shape }) as Ent;

test('a new drawing has no workpiece', () => {
  assert.equal(newDrawing().workpiece, null);
});

test('the workpiece is kept in a .tcad and comes back; a drawing from before has none', () => {
  const d = newDrawing();
  d.workpiece = { w: 1220, h: 2440 };
  assert.deepEqual(readTcad(writeTcad(d)).drawing.workpiece, { w: 1220, h: 2440 });
  const old = JSON.parse(writeTcad(newDrawing()));
  assert.equal('workpiece' in old, false, 'none is written when there is none');
  assert.equal(readTcad(JSON.stringify(old)).drawing.workpiece, null);
});

test('a damaged workpiece is left off, not opened wrong', () => {
  for (const bad of [{ w: 0, h: 5 }, { w: -1, h: 5 }, { w: 'x', h: 5 }, { w: 5 }, { w: Infinity, h: 5 }, { w: 1e9, h: 5 }, 'big', null]) {
    assert.equal(readWorkpiece(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(readWorkpiece({ w: 600, h: 400 }), { w: 600, h: 400 });
});

test('items wholly on the workpiece are inside; touching its edge counts as inside', () => {
  assert.equal(outsideWorkpiece(ent({ type: 'line', a: P(0, 0), b: P(1000, 500) }), wp), false);
  assert.equal(outsideWorkpiece(ent({ type: 'circle', c: P(50, 50), r: 50 }), wp), false);
  assert.equal(outsideWorkpiece(ent({ type: 'text', p: P(10, 10), text: 'HI', h: 5, angle: 0, align: 'left' }), wp), false);
});

test('items reaching past any side, or below or left of 0,0, are outside', () => {
  assert.equal(outsideWorkpiece(ent({ type: 'line', a: P(900, 10), b: P(1001, 10) }), wp), true, 'past the right');
  assert.equal(outsideWorkpiece(ent({ type: 'line', a: P(10, 10), b: P(10, 501) }), wp), true, 'past the top');
  assert.equal(outsideWorkpiece(ent({ type: 'circle', c: P(30, 30), r: 40 }), wp), true, 'below and left of 0,0');
  assert.equal(outsideWorkpiece(ent({ type: 'line', a: P(2000, 2000), b: P(2100, 2000) }), wp), true, 'wholly off it');
});

test('construction lines never count as outside (they run on for ever)', () => {
  assert.equal(outsideWorkpiece(ent({ type: 'xline', p: P(10, 10), d: P(1, 0) }), wp), false);
});

test('the size that fits round what is drawn: from 0,0 to past the furthest item, rounded up', () => {
  const ents = [ent({ type: 'line', a: P(0, 0), b: P(612.4, 10) }), ent({ type: 'circle', c: P(100, 300), r: 20.2 }, 2)];
  assert.deepEqual(fitWorkpiece(ents, 'mm'), { w: 613, h: 321 });
  assert.deepEqual(fitWorkpiece([ent({ type: 'line', a: P(0, 0), b: P(3.21, 1.5) })], 'inch'), { w: 3.25, h: 1.5 });
  assert.equal(fitWorkpiece([], 'mm'), null, 'nothing drawn');
  assert.equal(fitWorkpiece([ent({ type: 'line', a: P(-50, -50), b: P(-10, -10) })], 'mm'), null, 'nothing up and right of 0,0');
});

test('a preset with no name typed is called Preset width x height', () => {
  assert.equal(presetName(1000, 500, 'mm'), 'Preset 1000 x 500');
  assert.equal(presetName(48, 96.5, 'inch'), 'Preset 48 x 96.5');
});

const p = (name: string, w: number, h = 500, units: 'mm' | 'inch' = 'mm'): WorkpiecePreset => ({ name, w, h, units });

test('presets keep their places: a new one goes last; the same name, or the same size with no name of its own, is replaced where it is; ten at most', () => {
  let list = keepPreset([], p('Table A', 1000));
  list = keepPreset(list, p(presetName(2440, 1220, 'mm'), 2440, 1220));
  assert.deepEqual(list.map(q => q.name), ['Table A', 'Preset 2440 x 1220']);
  // The same name with a new size: that preset changes, in its place.
  list = keepPreset(list, p('Table A', 1200));
  assert.deepEqual(list.map(q => [q.name, q.w]), [['Table A', 1200], ['Preset 2440 x 1220', 2440]]);
  // The same size under a name of its own, where the one kept has none: named in its place, not kept twice.
  list = keepPreset(list, p('Big sheet', 2440, 1220));
  assert.deepEqual(list.map(q => q.name), ['Table A', 'Big sheet']);
  // Another name for a named one of the same size is another preset (audit 4, CAD4-P2-3).
  list = keepPreset(list, p('Plywood', 2440, 1220));
  assert.deepEqual(list.map(q => q.name), ['Table A', 'Big sheet', 'Plywood']);
  list = list.filter(q => q.name !== 'Plywood');
  // The same numbers in inches are another preset.
  list = keepPreset(list, p('Inch', 1200, 500, 'inch'));
  assert.equal(list.length, 3);
  for (let i = 0; i < 12; i++) list = keepPreset(list, p(`P${i}`, 10 + i));
  assert.equal(list.length, MAX_PRESETS);
  assert.equal(list[MAX_PRESETS - 1].name, 'P11');
  assert.ok(!list.some(q => q.name === 'Table A'), 'the oldest went');
});

test('changing a preset keeps its place; another of the new name goes', () => {
  const list = [p('A', 1), p('B', 2), p('C', 3)];
  assert.deepEqual(changePreset(list, 1, p('B2', 20)).map(q => [q.name, q.w]), [['A', 1], ['B2', 20], ['C', 3]]);
  assert.deepEqual(changePreset(list, 1, p('C', 20)).map(q => [q.name, q.w]), [['A', 1], ['C', 20]]);
});

test('kept presets are read back; damaged ones are left out', () => {
  const good = { name: 'Table A', w: 1000, h: 500, units: 'mm' };
  assert.deepEqual(readPresets([good, { name: '', w: 1, h: 1 }, { name: 'X', w: -1, h: 1 }, 'junk', { name: 'In', w: 2, h: 3, units: 'inch' }]), [good, { name: 'In', w: 2, h: 3, units: 'inch' }]);
  assert.deepEqual(readPresets('nothing'), []);
  assert.equal(readPresets(Array.from({ length: 15 }, (_, i) => ({ ...good, name: `P${i}` }))).length, MAX_PRESETS);
});

test('a DXF gives the workpiece as its drawing limits', () => {
  const d = newDrawing();
  d.workpiece = { w: 1220, h: 610 };
  d.ents.push(ent({ type: 'line', a: P(10, 10), b: P(20, 20) }));
  const text = writeDxf(d, { textAsLines: false, construction: false, hidden: false }).text;
  const after = (name: string) => {
    const lines = text.split(/\r?\n/).map(l => l.trim());
    const i = lines.indexOf(name);
    return [Number(lines[i + 2]), Number(lines[i + 4])];
  };
  assert.deepEqual(after('$LIMMIN'), [0, 0]);
  assert.deepEqual(after('$LIMMAX'), [1220, 610]);
});
