// CAD Draft, faults of the consultant audit that lost work: a locked layer could be deleted with its items (CA99); C
// with too few points ended the polyline or curve tool and threw its points away (CA106); a photo that could not be
// read was dropped without a word, so the next Save wrote the drawing without it (CA116).
// Run: node --test test/consult-cad-data.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { P } from '../src/apps/cad/geom.ts';
import { readTcad, type Shape } from '../src/apps/cad/model.ts';
import { TOOLS, type ToolCtx } from '../src/apps/cad/tools.ts';

const src = readFileSync(new URL('../src/apps/cad.ts', import.meta.url), 'utf8');

test('CA99: Delete the layer refuses a locked layer that has items, as Delete a layer’s items does', () => {
  const body = src.slice(src.indexOf('async function deleteLayer('), src.indexOf('function layerMenu('));
  assert.ok(body.length > 100);
  const lockAt = body.search(/if \(l\.locked && n\) return problem\(/);
  assert.ok(lockAt > 0, 'deleteLayer checks l.locked');
  assert.ok(lockAt < body.indexOf('commit('), 'before anything is changed');
  assert.ok(lockAt < body.indexOf('dialogs.ask'), 'before it asks what to do with the items');
});

function ctx() {
  const added: Shape[] = [];
  const problems: string[] = [];
  const c = { add: (s: Shape[]) => { added.push(...s); return [1]; }, say: () => {}, problem: (t: string) => { problems.push(t); }, finished: () => {} } as unknown as ToolCtx;
  return { c, added, problems };
}

for (const id of ['polyline', 'spline'] as const) {
  test(`CA106: C with only two points on the ${id} tool says three are needed and keeps the tool and its points`, () => {
    const { c, added, problems } = ctx();
    const t = TOOLS[id].make(c);
    t.point!(P(0, 0));
    t.point!(P(10, 0));
    assert.equal(t.word!('c'), true);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /three points or more/);
    assert.equal(t.done, false, 'the tool carries on');
    assert.equal(added.length, 0);
    // A third point, then C, closes it with all three.
    t.point!(P(10, 10));
    t.word!('c');
    assert.equal(t.done, true);
    assert.equal(added.length, 1);
    const s = added[0] as { pts?: unknown[]; fit?: unknown[]; closed: boolean };
    assert.equal((s.pts ?? s.fit)!.length, 3);
    assert.equal(s.closed, true);
  });
}

const tcad = (photo: unknown) => JSON.stringify({ tomlinCad: 1, units: 'mm', current: 'Geometry',
  layers: [{ name: 'Geometry', colour: '#40e0ff', on: true, locked: false, lineType: 'continuous' }],
  items: [{ type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, layer: 'Geometry' }], ...(photo === undefined ? {} : { photo }) });

test('CA116: a photo in the file that cannot be read is left out and said, so the drawing opens as a copy', () => {
  const r = readTcad(tcad({ jpeg: 'not base64!', px: 10, py: 10 }));
  assert.equal(r.drawing.photo, null);
  assert.equal(r.photoLost, true);
  assert.equal(r.damaged, 0, 'the photo is not counted as an item');
  assert.equal(r.drawing.ents.length, 1, 'the items still open');
});

test('CA116: a drawing with no photo is not counted as damaged', () => {
  assert.equal(readTcad(tcad(undefined)).photoLost, false);
  assert.equal(readTcad(tcad(null)).photoLost, false);
});
