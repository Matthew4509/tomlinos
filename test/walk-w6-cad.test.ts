// Walk W6 (December 2026) of CAD Draft: a file named .dwg that is empty or not a DWG was refused as "not a DXF
// drawing", which names a kind the person did not open. Fails before its fix.
// Run: node --test test/walk-w6-cad.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDxfNamed } from '../src/apps/cad/dxf.ts';

const refusal = (name: string, bytes: Uint8Array) => {
  try {
    readDxfNamed(name, bytes);
  } catch (error) {
    return (error as Error).message;
  }
  return 'opened';
};

test('W6-P2-1: an empty or not-DWG file named .dwg is refused as not a DWG, not as "not a DXF"', () => {
  for (const bytes of [new Uint8Array(0), new TextEncoder().encode('hello, this is not a drawing')]) {
    const said = refusal('plan.dwg', bytes);
    assert.doesNotMatch(said, /DXF/, said);
    assert.match(said, /DWG/, said);
  }
  assert.match(refusal('plan.dwg', new Uint8Array(0)), /empty/);
  // A real DXF named .dwg still opens; a broken .dxf keeps its DXF words.
  const dxf = new TextEncoder().encode('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n');
  assert.equal(refusal('plan.dwg', dxf), 'opened');
  assert.match(refusal('plan.dxf', new Uint8Array(0)), /not a DXF/);
});
