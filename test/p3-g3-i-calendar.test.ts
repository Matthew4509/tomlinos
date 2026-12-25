// L6, from the Calendar browser audit's notes (test/browser-audit-calendar.mjs):
// - Page Down in the month did nothing (the chosen day stayed 26 Nov; the suite expects 26 Dec): only the arrow keys
//   and Enter were handled. Page Down and Page Up now move a month on or back, to the same date or the month's last.
// - Escape in the event form did nothing. It now leaves the form as Cancel does, asking first when something changed.
// - In a narrow window (the phone layout) an empty band of 184 px showed under the day panel: the narrow rule that puts
//   the month above the day was less specific than the wide rules that place them in three columns, so those still
//   won; the month and the day sat side by side in columns made up on the spot, and the day panel (at most 45% high)
//   left the rest of its row empty.
// The window needs a page, so the keys and the layout are checked in the source and the style sheet.
// Run: node --test test/p3-g3-i-calendar.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { monthOn } from '../src/apps/calendar.ts';

const src = readFileSync(new URL('../src/apps/calendar.ts', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('L6: a month on or back keeps the date, or takes the month\'s last day when it is shorter', () => {
  assert.equal(monthOn('2026-11-26', 1), '2026-12-26');
  assert.equal(monthOn('2026-11-26', -1), '2026-10-26');
  assert.equal(monthOn('2026-12-15', 1), '2027-01-15');
  assert.equal(monthOn('2026-01-15', -1), '2025-12-15');
  assert.equal(monthOn('2026-01-31', 1), '2026-02-28');
  assert.equal(monthOn('2028-01-31', 1), '2028-02-29');
  assert.equal(monthOn('2026-03-31', -1), '2026-02-28');
});

test('L6: the month\'s keys include Page Down and Page Up, which move by a month', () => {
  const at = src.indexOf("on(grid, 'keydown'");
  const body = src.slice(at, src.indexOf('}, app.signal);', at));
  assert.match(body, /PageDown/);
  assert.match(body, /PageUp/);
  assert.match(body, /monthOn\(chosen, event\.key === 'PageDown' \? 1 : -1\)/);
});

test('L6: Escape in the event form leaves it the way a changed form is left (asking first)', () => {
  const at = src.indexOf('function edit(existing: CalEvent | null): void {');
  const body = src.slice(at, src.indexOf('\n    function ', at + 10));
  const esc = body.indexOf("event.key !== 'Escape'");
  assert.ok(esc > 0, 'the form listens for Escape');
  assert.match(body.slice(esc, esc + 300), /leaveForm\(\)\.then\(ok => ok && !signal\.aborted && drawDay\(true\)\)/);
});

/** A selector's specificity as [ids, classes, tags]; enough for the plain selectors this style sheet uses here. */
function specificity(sel: string): [number, number, number] {
  return [(sel.match(/#/g) ?? []).length, (sel.match(/\.[\w-]+/g) ?? []).length, (sel.replace(/\.[\w-]+|#[\w-]+|[>*+~]/g, ' ').match(/[a-z][\w-]*/gi) ?? []).length];
}
const beats = (a: number[], b: number[]) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] >= b[2];

test('L6: in a narrow window the rule that stacks the month over the day outweighs the wide rules that place them', () => {
  const media = css.slice(css.indexOf('@media (max-width: 720px)'));
  const narrow = /([^{}]*)\{\s*grid-column: auto; grid-row: auto; \}/.exec(media);
  assert.ok(narrow, 'the narrow rule is there');
  const narrowSels = narrow[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map(s => s.trim()).filter(Boolean);
  for (const part of ['cal-month-grid', 'cal-side']) {
    const wide = new RegExp(`(\\.cal-main\\.with-list > \\.${part})\\s*\\{[^}]*grid-row: 1`).exec(css);
    assert.ok(wide, `the wide rule for .${part}`);
    const mine = narrowSels.find(s => s.includes(`.${part}`) || s.endsWith('*'));
    assert.ok(mine, `the narrow rule covers .${part}`);
    assert.ok(beats(specificity(mine), specificity(wide[1])), `${mine} is outweighed by ${wide[1]}`);
  }
});
