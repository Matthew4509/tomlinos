// CAD Draft's snaps stay quick on a drawing of many lines through one point (Copy round a centre allows 10,000): only
// the pieces nearest the pointer are paired for crossings, so a pointer move near the centre no longer works out
// millions of pairs, all crossing at the same point.
// Loads the snap code (src/apps/cad/snap.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const S = new URL("../src/apps/cad/", import.meta.url).href;
const { P } = await import(S + 'geom.ts');
const { findSnaps } = await import(S + 'snap.ts');

// What the CAD window asks on a pointer move (cad.ts: reach 14 px, magnet 40 px, on-item 8 px) with 200 mm spokes
// fitted to about 1300 px across, so about 6.5 px a millimetre.
const scale = 6.5;
const query = { at: P(0.4, 0.3), reach: 14 / scale, modes: new Set(['end', 'mid', 'centre', 'intersection', 'quadrant']), from: null, grid: 0, magnet: 40 / scale, onItem: 8 / scale } as const;
const spokes = (n: number) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI;
  return { id: i + 1, layer: 'Geometry', type: 'line' as const, a: P(-100 * Math.cos(a), -100 * Math.sin(a)), b: P(100 * Math.cos(a), 100 * Math.sin(a)) };
});

test('a pointer move near the centre of 3,000 spokes (the tool allows 10,000) finds the centre snap in under 250 ms', () => {
  const ents = spokes(3000);
  findSnaps(spokes(50), query); // warm up
  const t = performance.now();
  const found = findSnaps(ents, query);
  const ms = performance.now() - t;
  assert.ok(Math.hypot(found[0].p.x, found[0].p.y) < 1e-9, 'the centre is the snap');
  assert.ok(ms < 250, `one pointer move took ${ms.toFixed(0)} ms`);
});

test('the work grows no faster than the spokes: 2,000 spokes take under 4x what 500 take, plus 50 ms', () => {
  const time = (n: number) => { const e = spokes(n); const t = performance.now(); findSnaps(e, query); return performance.now() - t; };
  time(200);
  const one = time(500);
  const four = time(2000);
  assert.ok(four < one * 4 + 50, `500 spokes ${one.toFixed(0)} ms, 2,000 spokes ${four.toFixed(0)} ms`);
});
