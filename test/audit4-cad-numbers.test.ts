// CAD Draft, audit round 4: huge numbers keep their exponent, DXF layer names match whatever their letter case,
// and a block that inserts itself is named and left out instead of refusing the whole file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/apps/cad/model.ts';
import * as N from '../src/apps/cad/notes.ts';
import * as S from '../src/apps/cad/svg.ts';
import * as D from '../src/apps/cad/dxf.ts';
import * as G from '../src/apps/cad/geom.ts';

const enc = (l: string[]) => new TextEncoder().encode(l.join('\r\n') + '\r\n');
const ents = (items: string[], blocks: string[] = []) => enc(['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','BLOCKS',...blocks,'0','ENDSEC','0','SECTION','2','ENTITIES',...items,'0','ENDSEC','0','EOF']);

test('CAD4-P0-1: a huge value is shown as itself, never with its exponent cut short (1e30 is not 1e+3)', () => {
  assert.equal(Number(M.fmt(1e30, 'mm')), 1e30, 'List / status value');
  assert.equal(Number(M.fmt(1.5e30, 'inch')), 1.5e30);
  assert.equal(Number(M.fmt(-2e40, 'mm')), -2e40);
  assert.equal(Number(N.dimNumber(1.5e30, 2)), 1.5e30, 'dimension label');
  assert.equal(Number(N.dimNumber(1e30, 0)), 1e30);
  // Ordinary numbers are trimmed as before.
  assert.equal(M.fmt(600, 'mm'), '600');
  assert.equal(M.fmt(12.5, 'mm'), '12.5');
  assert.equal(M.fmt(0.0001, 'mm'), '0');
  assert.equal(N.dimNumber(600, 0), '600');
  assert.equal(N.dimNumber(12.5, 2), '12.5');
  assert.equal(S.svgNum(1.25), '1.25');
  assert.equal(S.svgNum(-0.0000001), '0');
  assert.equal(G.trimZeros('1.5e+30'), '1.5e+30');
  assert.equal(G.trimZeros('100'), '100');
  assert.equal(G.trimZeros('100.500'), '100.5');
});

test('CAD4-P0-1: an SVG of a drawing too far out is refused in plain words, never written at the wrong place', () => {
  assert.equal(Number(S.svgNum(999_999_999_999)), 999_999_999_999, 'a big number below the limit is written whole');
  assert.throws(() => S.svgNum(1e30), (e: unknown) => e instanceof M.CadProblem && /too big for an SVG/.test((e as Error).message));
  const d = M.newDrawing('mm');
  d.ents.push({ id: 1, layer: d.layers[0].name, type: 'line', a: G.P(1e30, 0), b: G.P(1e30, 10) } as M.Ent);
  // Refused as a CadProblem, which the Output dialog shows in its own words (not written with the line at 1000).
  assert.throws(() => S.writeSvg(d, { white: false, textAsLines: false, construction: false }), (e: unknown) => e instanceof M.CadProblem && /too big for an SVG/.test((e as Error).message));
  // A drawing of a sane size still writes.
  const ok = M.newDrawing('mm');
  ok.ents.push({ id: 1, layer: ok.layers[0].name, type: 'line', a: G.P(0, 0), b: G.P(1e9, 10) } as M.Ent);
  assert.match(S.writeSvg(ok, { white: false, textAsLines: false, construction: false }).text, /x2="1000000000"/);
});

test('CAD4-P1-1: DXF layer names match as AutoCAD does (case does not matter): an item on "wall" is on table layer "Wall"', () => {
  const r = D.readDxf(enc(['0','SECTION','2','TABLES','0','TABLE','2','LAYER','0','LAYER','2','Wall','70','0','62','1','6','DASHED','0','ENDTAB','0','ENDSEC',
    '0','SECTION','2','ENTITIES','0','LINE','8','wall','10','0','20','0','11','1','21','1','0','LINE','8','WALL','10','0','20','0','11','2','21','2','0','ENDSEC','0','EOF']));
  assert.deepEqual(r.drawing.ents.map((e: M.Ent) => e.layer), ['Wall', 'Wall']);
  const layer = r.drawing.layers.find(l => l.name === 'Wall')!;
  assert.equal(layer.lineType, 'dashed', 'the line keeps its layer line type');
  assert.equal(r.drawing.layers.filter(l => l.name.toLowerCase() === 'wall').length, 1, 'one layer, not two');
});

test('CAD4-P1-2: a block that inserts itself opens the rest of the file and names the loop', () => {
  const blk = ['0','BLOCK','8','0','2','A','70','0','10','0','20','0','0','INSERT','8','0','2','A','10','0','20','0','0','INSERT','8','0','2','A','10','5','20','0','0','LINE','8','L','10','0','20','0','11','1','21','1','0','ENDBLK','8','0'];
  const line = ['0','LINE','8','L','10','0','20','0','11','9','21','9'];
  const t0 = Date.now();
  const r = D.readDxf(ents(['0','INSERT','8','0','2','A','10','0','20','0', ...line], blk));
  assert.ok(Date.now() - t0 < 2000, 'quick');
  assert.equal(r.drawing.ents.length, 2, 'the block line and the loose line');
  assert.match(r.report.join(' '), /inserts itself/i);
  assert.doesNotMatch(r.report.join(' '), /200,000/);
});
