// The DWG reader takes out or rewords the DXF reader's report lines and refusals by what they are (a code, the reason
// alone), not by matching their English, so rewording a sentence in the DXF reader cannot quietly change DWG's report.
// Run: node --test test/p3-cad-report-lines.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDxf } from '../src/apps/cad/dxf.ts';
import { CadProblem } from '../src/apps/cad/model.ts';

const enc = (lines: string[]) => new TextEncoder().encode(lines.join('\r\n') + '\r\n');
const file = (items: string[], blocks: string[] = []) => enc([
  '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
  ...(blocks.length ? ['0', 'SECTION', '2', 'BLOCKS', ...blocks, '0', 'ENDSEC'] : []),
  '0', 'SECTION', '2', 'ENTITIES', ...items, '0', 'ENDSEC', '0', 'EOF',
]);

test('a curve drawn through its fit points has its report line under a code', () => {
  const read = readDxf(file(['0', 'SPLINE', '8', 'A', '70', '8', '71', '3', '74', '3', '11', '0', '21', '0', '11', '10', '21', '10', '11', '20', '21', '0']));
  const line = read.lines['fit-curves'];
  assert.ok(line, 'the fit-curves line is coded');
  assert.ok(read.report.includes(line), 'and it is the line in the report');
  assert.equal(read.lines.empty, undefined);
});

test('a file with nothing to draw has its "nothing" line under a code; one with something has none', () => {
  const empty = readDxf(file([]));
  assert.ok(empty.lines.empty && empty.report.at(-1) === empty.lines.empty);
  assert.equal(empty.lines['fit-curves'], undefined);
  const one = readDxf(file(['0', 'LINE', '8', 'A', '10', '0', '20', '0', '11', '5', '21', '0']));
  assert.deepEqual(one.lines, {});
});

test('a DXF refused while its items are read carries the reason alone, for DWG to say of itself', () => {
  const block = ['0', 'BLOCK', '8', '0', '2', 'B', '70', '0', '10', '0', '20', '0', '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '1', '21', '0', '0', 'ENDBLK'];
  const insert = ['0', 'INSERT', '8', 'A', '2', 'B', '10', '0', '20', '0', '70', '1000', '71', '1000'];
  let caught: unknown;
  try {
    readDxf(file(insert, block));
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof CadProblem);
  assert.match(caught.message, /^This DXF cannot be opened: it holds more than/);
  assert.match(caught.reason ?? '', /^it holds more than [\d,]+ items$/);
});
