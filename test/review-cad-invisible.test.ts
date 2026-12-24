// Items made invisible in the program that made a drawing (DXF group 60 = 1; the DWG entity's invisible flag) are left
// out and counted in the report, not drawn: CAD Draft's drawings go to cutters, where a hidden line drawn is a real cut.
// Run: node --test test/review-cad-invisible.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDxf } from '../src/apps/cad/dxf.ts';

const dxf = (entities: string) => new TextEncoder().encode(['0', 'SECTION', '2', 'ENTITIES', entities, '0', 'ENDSEC', '0', 'EOF', ''].join('\n'));
const line = (x: number, hidden: boolean) => ['0', 'LINE', '8', '0', ...(hidden ? ['60', '1'] : []), '10', String(x), '20', '0', '11', String(x + 10), '21', '0'].join('\n');

test('a DXF item made invisible is left out and said; a visible one (60 = 0, or none) is drawn', () => {
  const r = readDxf(dxf([line(0, false), line(20, true), line(40, true), ['0', 'LINE', '8', '0', '60', '0', '10', '60', '20', '0', '11', '70', '21', '0'].join('\n')].join('\n')));
  assert.equal(r.drawing.ents.length, 2);
  assert.equal(r.leftOut, 2);
  assert.match(r.report.join('\n'), /Left out \(CAD Draft does not draw these\): 2 hidden items \(made invisible in the program that made the file\)/);
});

test('a hidden polyline is left out with its points, and the next item is still read', () => {
  const poly = ['0', 'POLYLINE', '8', '0', '60', '1', '66', '1', '0', 'VERTEX', '8', '0', '10', '0', '20', '0', '0', 'VERTEX', '8', '0', '10', '5', '20', '5', '0', 'SEQEND', '8', '0'].join('\n');
  const r = readDxf(dxf([poly, line(0, false)].join('\n')));
  assert.equal(r.drawing.ents.length, 1);
  assert.equal(r.drawing.ents[0].type, 'line');
  assert.equal(r.leftOut, 1);
});

test('the DWG reader hands an invisible item on as hidden (group 60), so the same rule leaves it out', () => {
  // Read from the source: no DWG at hand has an invisible item, and the flag sits deep in an object's bits.
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'apps', 'cad', 'dwg', 'read.ts'), 'utf8');
  const common = src.slice(src.indexOf('const common = () => {'), src.indexOf('const ext = '));
  assert.match(common, /if \(o\.invisible\) tag\(60, 1\)/);
});
