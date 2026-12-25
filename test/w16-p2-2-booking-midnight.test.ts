// W16-P2-2: a booking window left open across midnight follows the day: "Tomorrow" becomes "Today" and the today mark
// moves, instead of keeping the words and the mark of the day it was opened on.
// Run: node --test test/w16-p2-2-booking-midnight.test.ts
import { standInDocument, StandInElement } from './dom-stand-in.ts';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

void standInDocument;
const { dayPicker } = await import('../src/apps/projects/entry-ui.ts');

const textOf = (el: StandInElement): string => el.kids.map(k => (k instanceof StandInElement ? textOf(k) : k.textContent)).join('');
function find(el: StandInElement, test: (e: StandInElement) => boolean): StandInElement[] {
  const out: StandInElement[] = [];
  for (const k of el.kids) if (k instanceof StandInElement) out.push(...(test(k) ? [k] : []), ...find(k, test));
  return out;
}

test('W16-P2-2: past midnight the chosen day is called Today, and the today mark is on the new day', () => {
  mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date(2026, 11, 29, 23, 59, 0) });
  try {
    const stop = new AbortController();
    const picker = dayPicker('2026-12-30', stop.signal, () => {});
    const el = picker.el as unknown as StandInElement;
    const said = () => textOf(find(el, e => e.classList.contains('dp-said'))[0]);
    const today = () => find(el, e => e.classList.contains('today')).map(e => e.dataset.day);
    assert.match(said(), /^Tomorrow, /);
    assert.deepEqual(today(), ['2026-12-29']);
    mock.timers.tick(2 * 60_000);
    assert.match(said(), /^Today, /, 'after midnight');
    assert.deepEqual(today(), ['2026-12-30']);
    stop.abort();
  } finally {
    mock.timers.reset();
  }
});
