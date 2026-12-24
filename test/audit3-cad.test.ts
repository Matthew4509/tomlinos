// Round-3 audit of CAD Draft (app id "cad"): crafted, cut-short and huge DXF and DWG files, every number through every
// format, and what a saved drawing opens again as. A failing test names a fault still open; { todo } marks a P1/P2.
// Run: node --test test/audit3-cad.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { P } from '../src/apps/cad/geom.ts';
import { newDrawing, readTcad, tooBigToSave, writeTcad, type Ent } from '../src/apps/cad/model.ts';
import { DXF_VERSION_LIST, readDxf, writeDxf } from '../src/apps/cad/dxf.ts';
import { writeDwg } from '../src/apps/cad/dwg/write.ts';
import { readDwg } from '../src/apps/cad/dwg/read.ts';
import { toUnits } from '../src/apps/cad/edit.ts';
import { dimLabel, type DimShape } from '../src/apps/cad/notes.ts';

const enc = (lines: string[]) => new TextEncoder().encode(lines.join('\r\n') + '\r\n');
/** A DXF with a BLOCKS section and an ENTITIES section. */
const dxf = (body: string[], blocks: string[] = []) =>
  enc(['0', 'SECTION', '2', 'BLOCKS', ...blocks, '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...body, '0', 'ENDSEC', '0', 'EOF']);
const opts = { textAsLines: false, construction: true, hidden: true };
const DXF_URL = new URL('../src/apps/cad/dxf.ts', import.meta.url).href;

/**
 * Opens the bytes with the real DXF reader in a worker, as CAD Draft does when a file is opened (on the page's one
 * thread): the answer, or 'hung' when it has not finished within `ms` (the worker is then stopped).
 */
function openWithin(bytes: Uint8Array, ms: number): Promise<{ done: true; ok: boolean; text: string } | { done: false }> {
  const code = `const { parentPort, workerData } = require('node:worker_threads');
import(workerData.url).then(m => {
  try { const r = m.readDxf(workerData.bytes); parentPort.postMessage({ ok: true, text: r.drawing.ents.length + ' items; ' + r.report.join(' ') }); }
  catch (e) { parentPort.postMessage({ ok: false, text: String(e && e.message) }); }
});`;
  return new Promise(resolve => {
    const w = new Worker(code, { eval: true, workerData: { url: DXF_URL, bytes } });
    const timer = setTimeout(() => {
      void w.terminate();
      resolve({ done: false });
    }, ms);
    w.once('message', m => {
      clearTimeout(timer);
      void w.terminate();
      resolve({ done: true, ...m });
    });
    w.once('error', e => {
      clearTimeout(timer);
      resolve({ done: true, ok: false, text: 'crashed: ' + e.message });
    });
  });
}

// ---- Rule 3: a crafted, cut-short or huge DXF is refused or opened with a count, never hangs --------------------------

test('CAD3-P0-1: a 17 KB DXF of 300 repeated inserts of an empty block opens or is refused within 5 s (it takes about 16 s, 3,000 inserts about 160 s, freezing the page)', async () => {
  const body: string[] = [];
  for (let i = 0; i < 300; i++) body.push('0', 'INSERT', '8', '0', '2', 'E', '10', '0', '20', '0', '70', '1000', '71', '1000');
  const r = await openWithin(dxf(body, ['0', 'BLOCK', '2', 'E', '10', '0', '20', '0', '0', 'ENDBLK']), 5000);
  assert.ok(r.done, 'the reader was still working after 5 s: the repeat counts (1000 x 1000 per insert) are looped through even when the block is empty');
});

test('CAD3-P0-2: one curve (SPLINE) whose control points are 10^12 apart opens or is refused within 5 s (the reader splits it to 2^24 pieces and runs out of time and memory)', async () => {
  const r = await openWithin(dxf(['0', 'SPLINE', '8', '0', '70', '8', '71', '3',
    '40', '0', '40', '0', '40', '0', '40', '0', '40', '1', '40', '1', '40', '1', '40', '1',
    '10', '0', '20', '0', '10', '1e12', '20', '1e12', '10', '2e12', '20', '-1e12', '10', '3e12', '20', '0']), 5000);
  assert.ok(r.done, 'the reader was still working after 5 s on a file of one curve');
});

test('CAD3-P0-3: one insert repeating 2,000 times a circle stretched a million times one way opens or is refused within 5 s (about 2,400 arcs a copy: some 30 s and 4.7 million points; the item cap counts copies, not points)', async () => {
  const r = await openWithin(dxf(['0', 'INSERT', '8', '0', '2', 'B', '10', '0', '20', '0', '41', '1000000', '42', '1', '70', '2000', '71', '1', '44', '1'],
    ['0', 'BLOCK', '2', 'B', '10', '0', '20', '0', '0', 'CIRCLE', '8', '0', '10', '0', '20', '0', '40', '1000', '0', 'ENDBLK']), 5000);
  assert.ok(r.done, 'the reader was still working after 5 s: each stretched copy is redrawn as thousands of arcs with no cap on the points made');
});

test('CAD3-P0-4: a DXF cut short (no end of section, no EOF) is said to be cut short, not opened as if whole', () => {
  const d = newDrawing('mm');
  d.ents = Array.from({ length: 100 }, (_, i) => ({ type: 'line', a: P(i, 0), b: P(i, 10), id: i + 1, layer: 'Geometry' }) as Ent);
  for (const version of ['R12', '2018'] as const) {
    const lines = writeDxf(d, { ...opts, version }).text.split('\r\n');
    const cut = new TextEncoder().encode(lines.slice(0, Math.floor(lines.length * 0.6) & ~1).join('\r\n') + '\r\n');
    let report = '';
    try {
      const r = readDxf(cut);
      report = r.report.join(' ');
      assert.ok(r.drawing.ents.length < 100, 'the cut file still had every line');
    } catch {
      continue; // Refused: also right.
    }
    assert.match(report, /cut short|ends early|incomplete|not complete|truncat|damaged/i, `${version}: a file with about half its lines opened with no word that it is cut short: "${report.slice(0, 300)}"`);
  }
});

test('CAD3-P0-4 (b): a DXF cut short inside a LINE (after its first point) does not open a line to 0,0 that is not in the file', () => {
  const lines = ['0', 'SECTION', '2', 'ENTITIES'];
  for (let i = 1; i <= 3; i++) lines.push('0', 'LINE', '8', 'CUT', '10', String(i * 10), '20', '5', '11', String(i * 10), '21', '50');
  lines.push('0', 'LINE', '8', 'CUT', '10', '40', '20', '5');
  let r;
  try {
    r = readDxf(enc(lines));
  } catch {
    return; // Refused: also right.
  }
  const made = r.drawing.ents.filter(e => e.type === 'line' && ((e.b.x === 0 && e.b.y === 0) || (e.a.x === 0 && e.a.y === 0)));
  assert.equal(made.length, 0, `a line from 40,5 to 0,0 was drawn from half a record: ${r.report.join(' ')}`);
});

test('CAD3-P1-1: a polyline arc that a DXF opens with (bulge 1e200) is either left out on opening or stops Save; it is not saved into a drawing that then opens without it', () => {
  const r = readDxf(dxf(['0', 'LWPOLYLINE', '8', 'CUT', '90', '3', '70', '0', '10', '0', '20', '0', '42', '1e200', '10', '10', '20', '0', '10', '20', '20', '0']));
  if (!r.drawing.ents.length) return;
  if (tooBigToSave(r.drawing)) return;
  const back = readTcad(writeTcad(r.drawing));
  assert.equal(back.damaged, 0, `saved, then opened again: ${back.why}`);
});

test('CAD3-P2-1: a coordinate under 0.00000000005 (5e-11) is written to a DXF as 0, and the output note says so', () => {
  const d = newDrawing('mm');
  d.ents = [{ type: 'line', a: P(3e-11, 7e-13), b: P(10, 5), id: 1, layer: 'Geometry' } as Ent];
  const w = writeDxf(d, { ...opts, version: '2018' });
  const back = readDxf(w.bytes).drawing.ents[0] as Ent & { a: { x: number; y: number } };
  assert.equal(back.a.x, 0);
  assert.ok(w.notes.includes('2 values smaller than 0.0000000001 were written as 0.'), w.notes.join(' | '));
});

test('CAD3-P2-2: a UTF-16 DXF is read, or refused with a message that says why (not "line 1 should be a group code number")', () => {
  const s = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '1', '21', '1', '0', 'ENDSEC', '0', 'EOF'].join('\r\n');
  const u = new Uint8Array(2 + s.length * 2);
  u[0] = 0xff;
  u[1] = 0xfe;
  for (let i = 0; i < s.length; i++) u[2 + i * 2] = s.charCodeAt(i);
  try {
    assert.equal(readDxf(u).drawing.ents.length, 1);
  } catch (e) {
    assert.match((e as Error).message, /UTF-16|Unicode|encoding|letters/i);
  }
});

test('CAD3-P2-3: an item of a .tcad whose layer is not in its list of layers gets that layer made for it, and the note says so', () => {
  const text = JSON.stringify({ tomlinCad: 1, units: 'mm', current: 'Geometry', layers: [{ name: 'Geometry', colour: '#ffffff', on: true, locked: false, lineType: 'continuous' }],
    items: [{ type: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, layer: 'Lost layer' }] });
  const r = readTcad(text);
  assert.equal(r.drawing.ents[0].layer, 'Lost layer', 'the item went to Geometry');
  assert.ok(r.drawing.layers.some(l => l.name === 'Lost layer'), 'no layer was made for it');
  assert.match(r.renamed.join(' '), /Lost layer/, 'nothing was said');
});

// ---- Rule 1: every coordinate keeps its digits ---------------------------------------------------------------------

test('rule 1: 17-digit coordinates come back exactly from .tcad, every DXF release and DWG 2004', () => {
  const vals = [123.456789012345, -98.76543210987654, 0.1 + 0.2, 1e-7, 1.2345678901234567e14, 1 / 3, -1e-9, 999999.9999999999];
  const d = newDrawing('mm');
  d.ents = vals.slice(1).map((v, i) => ({ type: 'line', a: P(vals[i], v), b: P(v + 10, 5), id: i + 1, layer: 'Geometry' }) as Ent);
  const nums = (ents: Ent[]) => ents.filter(e => e.type === 'line').flatMap(e => (e.type === 'line' ? [e.a.x, e.a.y, e.b.x, e.b.y] : []));
  const want = nums(d.ents);
  assert.deepEqual(nums(readTcad(writeTcad(d)).drawing.ents), want, '.tcad');
  for (const version of DXF_VERSION_LIST) assert.deepEqual(nums(readDxf(writeDxf(d, { ...opts, version }).bytes).drawing.ents), want, `DXF ${version}`);
  assert.deepEqual(nums(readDwg(writeDwg(d, opts).bytes).drawing.ents), want, 'DWG');
});

// ---- Rule 3 for DWG: damaged copies of the reference files never hang and never throw a raw error ---------------------

test('rule 3: 600 damaged and cut-short copies of the reference DWG files (2000 to 2018) each open or are refused with a message, within 2 s each', () => {
  const fix = new URL('./fixtures/dwg/', import.meta.url);
  for (const f of ['acadsharp-full-AC1015.dwg', 'acadsharp-full-AC1018.dwg', 'acadsharp-full-AC1024.dwg', 'acadsharp-full-AC1027.dwg', 'acadsharp-full-AC1032.dwg', 'tomlin-sample-2004.dwg']) {
    const b = new Uint8Array(readFileSync(new URL(f, fix)));
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const tries: Uint8Array[] = [];
    for (let k = 1; k < 30; k++) tries.push(b.subarray(0, Math.floor((b.length * k) / 30)));
    for (let k = 0; k < 70; k++) {
      const c = b.slice();
      for (let j = 0; j < 4; j++) c[Math.floor(rnd() * c.length)] ^= 1 << Math.floor(rnd() * 8);
      tries.push(c);
    }
    for (const bytes of tries) {
      const t0 = performance.now();
      try {
        readDwg(bytes);
      } catch (e) {
        assert.match((e as Error).constructor.name, /Problem$/, `${f}: a raw ${(e as Error).constructor.name}: ${(e as Error).message}`);
      }
      assert.ok(performance.now() - t0 < 2000, `${f}: took ${Math.round(performance.now() - t0)} ms`);
    }
  }
});

// ---- Rule 2: what CAD Draft writes opens with the same layers, items and text ----------------------------------------

test('rule 2: layers (shown, locked, colour, line type, any letters) and items per layer come back from DXF 2000 to 2018 and DWG', () => {
  const d = newDrawing('mm');
  d.layers = [
    { name: 'Geometry', colour: '#40e0ff', on: true, locked: false, lineType: 'continuous' },
    { name: 'Locked one', colour: '#ff8040', on: true, locked: true, lineType: 'dashed' },
    { name: 'Hidden one', colour: '#ff6090', on: false, locked: false, lineType: 'centre' },
    { name: 'Ünïcode ✓ 層', colour: '#c0a0ff', on: true, locked: false, lineType: 'hidden' },
    { name: 'Text', colour: '#ffffff', on: true, locked: false, lineType: 'continuous' },
  ];
  d.ents = [
    { type: 'line', a: P(0, 0), b: P(10, 0), id: 1, layer: 'Geometry' },
    { type: 'circle', c: P(5, 5), r: 2, id: 2, layer: 'Locked one' },
    { type: 'arc', c: P(5, 5), r: 3, a0: 0.1, a1: 2, id: 3, layer: 'Hidden one' },
    { type: 'poly', pts: [P(0, 0), P(1, 1), P(2, 0)], bulges: [0.3, 0, 0], closed: false, id: 4, layer: 'Ünïcode ✓ 層' },
    { type: 'text', p: P(1, 1), text: 'Hello 層 ✓ ±0.1 Ø6', h: 3, angle: 0.5, align: 'right', id: 5, layer: 'Text' },
  ] as Ent[];
  const sum = (ents: Ent[]) => ents.map(e => `${e.layer}:${e.type}`).sort();
  const layers = (ls: typeof d.layers) => ls.filter(l => l.name !== '0' && l.name !== 'Construction').map(l => JSON.stringify(l)).sort();
  const reads = [...DXF_VERSION_LIST.filter(v => v !== 'R12').map(v => readDxf(writeDxf(d, { ...opts, version: v }).bytes)), readDwg(writeDwg(d, opts).bytes)];
  for (const r of reads) {
    assert.deepEqual(sum(r.drawing.ents), sum(d.ents));
    assert.deepEqual(layers(r.drawing.layers), layers(d.layers));
    assert.equal(r.drawing.ents.find(e => e.type === 'text')?.type === 'text' && (r.drawing.ents.find(e => e.type === 'text') as { text: string }).text, 'Hello 層 ✓ ±0.1 Ø6');
  }
});

// ---- Rule 8: unit changes convert every length and keep a dimension's precision --------------------------------------

test('rule 8 (CAD-P1-5 again): Units mm to inches as the window does it (toUnits) shows 600 mm as 23.622 in', () => {
  const d: DimShape = { type: 'dim', kind: 'linear', pts: [P(0, 0), P(600, 0), P(300, 20)], dir: 0, h: 3.5, arrow: 2.5, dp: 2, text: '' };
  assert.equal(dimLabel(toUnits(d, 1 / 25.4) as DimShape), '23.622');
});
