// CAD Draft's one Text window, worked out by hand: text on a point, on a line and round a circle (outside or inside,
// the right way up or upside down), bent on the flat and round a circle, the answers Change text shows for a text
// there already, and bent circle text kept through .tcad and written to DXF and SVG as lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { P, dist, type Pt } from '../src/apps/cad/geom.ts';
import { writeDxf } from '../src/apps/cad/dxf.ts';
import { newDrawing, readTcad, writeTcad, type Ent } from '../src/apps/cad/model.ts';
import { arcFootRadius, arcGoesAsLines, arcInside, arcLetters, textShapeStrokes, type TextShape } from '../src/apps/cad/notes.ts';
import { isFlat, presetWarp } from '../src/apps/cad/textbox.ts';
import { arcAnchor, formOf, previewOf, textAtPoint, textInBox, textOnCircle, textOnLine, withForm, type TextForm } from '../src/apps/cad/textform.ts';

const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
const nearPt = (a: Pt, b: Pt, tol = 1e-9) => assert.ok(dist(a, b) <= tol, `${a.x},${a.y} is not ${b.x},${b.y}`);
const form = (over: Partial<TextForm> = {}): TextForm => ({ text: 'HELLO', h: 10, on: 'point', align: 'left', angle: 0, upside: false, inside: false, ...over });
/** The nearest and furthest a text's strokes come to a point. */
function reach(t: TextShape, c: Pt): [number, number] {
  const d = textShapeStrokes(t).flat().map(q => dist(q, c));
  return [Math.min(...d), Math.max(...d)];
}
function bounds(t: TextShape): { x0: number; x1: number; y0: number; y1: number } {
  const pts = textShapeStrokes(t).flat();
  return { x0: Math.min(...pts.map(q => q.x)), x1: Math.max(...pts.map(q => q.x)), y0: Math.min(...pts.map(q => q.y)), y1: Math.max(...pts.map(q => q.y)) };
}

test('on a point: the words start, are centred or end there, turned as asked', () => {
  const t = textAtPoint(form({ angle: Math.PI / 2 }), P(50, 20));
  nearPt(t.p, P(50, 20));
  near(t.angle, Math.PI / 2);
  assert.equal(t.align, 'left');
  assert.equal(t.box, undefined);
  assert.equal(t.arc, undefined);
  // Turned a quarter turn, the letters run up from the point and stand to its left.
  const b = bounds(t);
  assert.ok(b.y0 >= 20 - 1e-6 && b.x1 <= 50 + 1e-6, JSON.stringify(b));
});

test('upside down on a point: the same span along the line, hanging under it', () => {
  const up = bounds(textAtPoint(form(), P(0, 0)));
  const down = textAtPoint(form({ upside: true }), P(0, 0));
  near(down.angle, Math.PI);
  assert.equal(down.align, 'right');
  const b = bounds(down);
  near(b.x0, up.x0, 1e-6);
  near(b.x1, up.x1, 1e-6);
  assert.ok(b.y1 <= 1e-6 && b.y0 < -5, 'under the line: ' + JSON.stringify(b));
});

test('on a line: along its slope, never back to front, from its left end, middle or right end', () => {
  // The line is drawn right to left; the words still read left to right.
  const a = P(100, 0);
  const b = P(0, 0);
  const left = textOnLine(form({ on: 'line', align: 'left' }), a, b);
  near(left.angle, 0);
  nearPt(left.p, P(0, 0));
  assert.equal(left.align, 'left');
  const middle = textOnLine(form({ on: 'line', align: 'centre' }), a, b);
  nearPt(middle.p, P(50, 0));
  assert.equal(middle.align, 'centre');
  const right = textOnLine(form({ on: 'line', align: 'right' }), a, b);
  nearPt(right.p, P(100, 0));
  assert.equal(right.align, 'right');
  near(bounds(right).x1, 100, 1e-6);
  // A sloping line gives its slope.
  near(textOnLine(form({ on: 'line' }), P(0, 0), P(10, 10)).angle, Math.PI / 4);
});

test('upside down on a line: placed from the same end, under the line', () => {
  const t = textOnLine(form({ on: 'line', align: 'left', upside: true }), P(0, 0), P(100, 0));
  nearPt(t.p, P(0, 0));
  const b = bounds(t);
  near(b.x0, 0, 1e-6);
  assert.ok(b.x1 > 10 && b.y1 <= 1e-6, JSON.stringify(b));
});

test('a drawing from before: clockwise text is outside the circle and anticlockwise text inside, feet on the circle', () => {
  const old = (cw: boolean): TextShape => ({ type: 'text', p: P(0, cw ? 50 : -50), text: 'HELLO', h: 10, angle: 0, align: 'centre', arc: { c: P(0, 0), r: 50, cw } });
  assert.equal(arcInside(old(true).arc!), false);
  assert.equal(arcInside(old(false).arc!), true);
  near(arcFootRadius(old(true).arc!, 10), 50);
  near(arcFootRadius(old(false).arc!, 10), 50);
  const [o0, o1] = reach(old(true), P(0, 0));
  assert.ok(o0 >= 50 - 1e-6 && o1 <= 61, `outside: ${o0} to ${o1}`);
  const [i0, i1] = reach(old(false), P(0, 0));
  // Each letter stands square to the circle at its own middle, so its two feet reach a hair past the circle.
  assert.ok(i1 <= 50 + 0.6 && i0 >= 39, `inside: ${i0} to ${i1}`);
});

test('round a circle: outside or inside, the right way up or upside down (four ways)', () => {
  const c = P(0, 0);
  const make = (inside: boolean, upside: boolean) => textOnCircle(form({ on: 'circle', align: 'centre', inside, upside }), c, 50, P(0, upside ? -80 : 80));
  // Outside, the right way up: feet on the circle, tops away from it, reading clockwise.
  const a = make(false, false);
  nearPt(a.p, P(0, 50));
  assert.deepEqual([a.arc!.cw, a.arc!.side], [true, 'out']);
  let [lo, hi] = reach(a, c);
  assert.ok(lo >= 50 - 1e-6 && hi > 59 && hi <= 61.5, `${lo} to ${hi}`);
  // Inside, the right way up: tops touch the circle from inside.
  const b = make(true, false);
  assert.deepEqual([b.arc!.cw, b.arc!.side], [true, 'in']);
  [lo, hi] = reach(b, c);
  assert.ok(hi <= 50 + 0.6 && lo >= 39 && lo < 41, `${lo} to ${hi}`);
  // Outside, upside down: under the circle it reads the right way up, tops touching the circle.
  const d = make(false, true);
  nearPt(d.p, P(0, -50));
  assert.deepEqual([d.arc!.cw, d.arc!.side], [false, 'out']);
  [lo, hi] = reach(d, c);
  assert.ok(lo >= 50 - 0.6 && hi <= 61.5 && hi > 59, `${lo} to ${hi}`);
  // Inside, upside down: feet on the circle, tops at the centre.
  const e = make(true, true);
  assert.deepEqual([e.arc!.cw, e.arc!.side], [false, 'in']);
  [lo, hi] = reach(e, c);
  assert.ok(hi <= 50 + 0.6 && lo < 41 && lo >= 39, `${lo} to ${hi}`);
  // Under the circle, upside-down text reads left to right: its first letter is to the left of its last.
  const letters = arcLetters(d);
  assert.ok(letters[0].at.x < letters[letters.length - 1].at.x, 'reads left to right under the circle');
  // Over the top, the right way up does too.
  const top = arcLetters(a);
  assert.ok(top[0].at.x < top[top.length - 1].at.x, 'reads left to right over the top');
});

test('round a circle the words are one line', () => {
  assert.equal(textOnCircle(form({ on: 'circle', text: 'ONE\nTWO' }), P(0, 0), 50, P(0, 50)).text, 'ONE TWO');
});

test('an open arc is placed from its start, middle or end as the words read; a whole circle is clicked', () => {
  const arc = { k: 'arc' as const, c: P(0, 0), r: 10, a0: 0, a1: Math.PI };
  // The right way up the words read clockwise: they start at the arc's left end (angle pi) and end at its right (0).
  nearPt(arcAnchor(form({ on: 'circle', align: 'left' }), arc)!, P(-10, 0));
  nearPt(arcAnchor(form({ on: 'circle', align: 'centre' }), arc)!, P(0, 10));
  nearPt(arcAnchor(form({ on: 'circle', align: 'right' }), arc)!, P(10, 0));
  // Upside down they read the other way round.
  nearPt(arcAnchor(form({ on: 'circle', align: 'left', upside: true }), arc)!, P(10, 0));
  assert.equal(arcAnchor(form({ on: 'circle' }), { ...arc, a1: 2 * Math.PI }), null);
});

test('bent on a point: the words become a box round the letters, bent', () => {
  const flat = textAtPoint(form(), P(0, 0));
  const t = textAtPoint(form({ warp: presetWarp('arch', 80) }), P(0, 0));
  assert.ok(t.box && t.box.warp && !isFlat(t.box.warp));
  const fb = bounds(flat);
  const b = bounds(t);
  near(b.x0, fb.x0, 1e-6);
  assert.ok(b.y1 > fb.y1 + 1, `the arch rises: ${b.y1} over ${fb.y1}`);
  // A bend of strength 0 leaves plain text.
  assert.equal(textAtPoint(form({ warp: presetWarp('arch', 0) }), P(0, 0)).box, undefined);
});

test('bent round a circle: the bend is kept with the circle and the letters follow both', () => {
  const c = P(0, 0);
  const plain = textOnCircle(form({ on: 'circle', align: 'centre' }), c, 50, P(0, 50));
  const t = textOnCircle(form({ on: 'circle', align: 'centre', warp: presetWarp('arch', 100) }), c, 50, P(0, 50));
  assert.ok(t.arc!.warp && !t.box);
  assert.ok(arcGoesAsLines(t));
  assert.ok(!arcGoesAsLines(plain));
  const [, plainHi] = reach(plain, c);
  const [lo, hi] = reach(t, c);
  assert.ok(hi > plainHi + 2, `the arch lifts the middle further from the circle: ${hi} over ${plainHi}`);
  assert.ok(lo >= 50 - 4.5, `the tails stay near the circle: ${lo}`);
  // It still spans the same sweep of the circle, centred on the top.
  const xs = textShapeStrokes(t).flat().map(q => q.x);
  near(Math.min(...xs), -Math.max(...xs), 1.5);
  // Strength 0 is not a bend.
  assert.equal(textOnCircle(form({ on: 'circle', warp: presetWarp('wave', 0) }), c, 50, P(0, 50)).arc!.warp, undefined);
});

test('in a box: the words fill it; upside down the box is turned over where it is', () => {
  const t = textInBox(form({ on: 'box' }), P(10, 5), 100, 20);
  assert.deepEqual([t.box!.w, t.box!.h], [100, 20]);
  const b = bounds(t);
  near(b.x0, 10, 1e-6);
  near(b.x1, 110, 1e-6);
  const over = textInBox(form({ on: 'box', upside: true }), P(10, 5), 100, 20);
  near(over.angle, Math.PI);
  const ob = bounds(over);
  near(ob.x0, 10, 1e-6);
  near(ob.x1, 110, 1e-6);
  assert.ok(ob.y0 >= 5 - 1e-6 && ob.y1 <= 25 + 1e-6, JSON.stringify(ob));
});

test('Change text shows the answers that made a text, and the same answers leave it as it was', () => {
  const cases: TextShape[] = [
    textAtPoint(form({ angle: 0.3, align: 'centre' }), P(3, 4)),
    textAtPoint(form({ upside: true, align: 'left' }), P(3, 4)),
    textOnCircle(form({ on: 'circle', align: 'right', inside: true }), P(1, 2), 40, P(1, 80)),
    textOnCircle(form({ on: 'circle', align: 'centre', upside: true, warp: presetWarp('wave', 60) }), P(1, 2), 40, P(1, -80)),
    textInBox(form({ on: 'box', warp: presetWarp('bulge', 40) }), P(0, 0), 80, 30),
    textInBox(form({ on: 'box', upside: true }), P(0, 0), 80, 30),
  ];
  for (const t of cases) {
    const f = formOf(t);
    const again = withForm(t, f);
    const a = textShapeStrokes(t).flat();
    const b = textShapeStrokes(again).flat();
    assert.equal(a.length, b.length, JSON.stringify(f));
    a.forEach((q, i) => nearPt(q, b[i], 1e-6));
  }
  // What each shows.
  assert.deepEqual([formOf(cases[1]).upside, formOf(cases[1]).align, formOf(cases[1]).angle], [true, 'left', 0]);
  assert.deepEqual([formOf(cases[2]).on, formOf(cases[2]).inside, formOf(cases[2]).upside], ['circle', true, false]);
  assert.equal(formOf(cases[3]).warp?.preset, 'wave');
  assert.deepEqual([formOf(cases[4]).on, formOf(cases[4]).warp?.preset], ['box', 'bulge']);
  assert.equal(formOf(cases[5]).upside, true);
  // A text from an older drawing, anticlockwise along the inside: inside and upside down.
  const old: TextShape = { type: 'text', p: P(0, -50), text: 'OLD', h: 5, angle: 0, align: 'centre', arc: { c: P(0, 0), r: 50, cw: false } };
  assert.deepEqual([formOf(old).inside, formOf(old).upside], [true, true]);
});

test('Change text: new answers keep the text on its point, its circle or its box', () => {
  const onPoint = textAtPoint(form(), P(7, 8));
  const turned = withForm(onPoint, { ...formOf(onPoint), upside: true, text: 'BYE' });
  nearPt(turned.p, P(7, 8));
  assert.equal(turned.text, 'BYE');
  near(turned.angle, Math.PI);
  const onCircle = textOnCircle(form({ on: 'circle' }), P(1, 2), 40, P(1, 80));
  const inside = withForm(onCircle, { ...formOf(onCircle), inside: true });
  nearPt(inside.arc!.c, P(1, 2));
  near(inside.arc!.r, 40);
  nearPt(inside.p, onCircle.p);
  assert.equal(inside.arc!.side, 'in');
  const box = textInBox(form({ on: 'box' }), P(0, 0), 80, 30);
  const bentBox = withForm(box, { ...formOf(box), warp: presetWarp('flag', 50), upside: true });
  assert.deepEqual([bentBox.box!.w, bentBox.box!.h, bentBox.box!.warp?.preset], [80, 30, 'flag']);
  near(bentBox.angle, Math.PI);
  // Bending a plain text from Change text makes it a box where its letters were.
  const nowBent = withForm(onPoint, { ...formOf(onPoint), warp: presetWarp('arch', 50) });
  assert.ok(nowBent.box?.warp);
  near(bounds(nowBent).x0, bounds(onPoint).x0, 1e-6);
});

test('the preview shows the text with what it sits on', () => {
  const onCircle = previewOf(form({ on: 'circle' }));
  assert.ok(onCircle.shape.arc && onCircle.guides[0].length > 60 && onCircle.anchor);
  assert.ok(previewOf(form({ on: 'circle', upside: true })).anchor!.y < 0, 'upside down is shown under the circle');
  near(previewOf(form({ on: 'circle' }), 123).shape.arc!.r, 123);
  assert.equal(previewOf(form({ on: 'box' })).guides[0].length, 5);
  assert.equal(previewOf(form({ on: 'line', align: 'right' })).shape.align, 'right');
  // Nothing typed yet: there is still something to look at.
  assert.ok(textShapeStrokes(previewOf(form({ text: '' })).shape).length > 0);
});

test('bent text round a circle, inside or outside, comes back from a .tcad as it was', () => {
  const d = newDrawing();
  const t = textOnCircle(form({ on: 'circle', inside: true, warp: presetWarp('wave', 70) }), P(5, 5), 60, P(5, 90));
  d.ents.push({ ...t, id: 1, layer: d.current } as Ent);
  const back = readTcad(writeTcad(d)).drawing.ents[0] as Ent & TextShape;
  assert.equal(back.arc!.side, 'in');
  assert.deepEqual(back.arc!.warp, t.arc!.warp);
  const a = textShapeStrokes(t).flat();
  const b = textShapeStrokes(back).flat();
  a.forEach((q, i) => nearPt(q, b[i], 1e-9));
});

test('a damaged bend on circle text is refused, not opened wrong', () => {
  const d = newDrawing();
  const t = textOnCircle(form({ on: 'circle', warp: presetWarp('wave', 70) }), P(5, 5), 60, P(5, 90));
  d.ents.push({ ...t, id: 1, layer: d.current } as Ent);
  const o = JSON.parse(writeTcad(d));
  o.items[0].arc.warp.top = [1, 2];
  const back = readTcad(JSON.stringify(o));
  assert.deepEqual([back.drawing.ents.length, back.damaged], [0, 1]);
  assert.match(back.why ?? '', /damaged curves/);
});

test('DXF: bent circle text is written as polylines; plain circle text stays letters of text', () => {
  const d = newDrawing();
  d.ents.push({ ...textOnCircle(form({ on: 'circle', warp: presetWarp('arch', 80) }), P(0, 0), 60, P(0, 60)), id: 1, layer: d.current } as Ent);
  const bent = writeDxf(d, { textAsLines: false, construction: false, hidden: false });
  assert.ok(!/\n\s*0\r?\nTEXT\r?\n/.test(bent.text), 'no TEXT for the bent one');
  assert.ok(bent.notes.some(n => /1 stretched or bent text box is written as polylines/.test(n)), bent.notes.join(' | '));
  const p = newDrawing();
  p.ents.push({ ...textOnCircle(form({ on: 'circle', inside: true }), P(0, 0), 60, P(0, 60)), id: 1, layer: p.current } as Ent);
  const plain = writeDxf(p, { textAsLines: false, construction: false, hidden: false });
  assert.equal((plain.text.match(/\n\s*0\r?\nTEXT\r?\n/g) ?? []).length, 5, 'five letters of text');
});
