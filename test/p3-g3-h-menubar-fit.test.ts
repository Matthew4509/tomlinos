// The Classic menu bar fits its titles by their widths as drawn; a window that is opening is drawn a little smaller
// for a moment (its scale animation), so the widths are taken back to their own size first. Measured then, Write's
// titles all seemed to fit a 400 px window, and Help ended past its edge once the window was full size.
// Run: node --test test/p3-g3-h-menubar-fit.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawnScale, fitCount } from '../src/shell/menubar.ts';

const drawn = (width: number, offsetWidth: number) => ({ getBoundingClientRect: () => ({ width }), offsetWidth });

test('a row drawn at 97% while its window opens says so; one at its own size (up to a pixel of rounding) says 1', () => {
  assert.equal(drawnScale(drawn(386.06, 398)), 386.06 / 398);
  assert.equal(drawnScale(drawn(397.6, 398)), 1);
  assert.equal(drawnScale(drawn(398.9, 398)), 1);
  assert.equal(drawnScale(drawn(0, 0)), 1, 'not drawn: nothing to tell');
  assert.equal(drawnScale(drawn(120, 0)), 1);
});

test('eight titles that do not fit 378 px are not taken to fit because they were measured at 97%', () => {
  const own = [40, 41, 45, 50, 58, 50, 50, 46]; // 380 px at their own size, plus the » button (24)
  const room = 378;
  const scale = drawnScale(drawn(398 * 0.97, 398));
  const asDrawn = own.map(w => w * 0.97);
  assert.equal(fitCount(asDrawn, room, 24 * 0.97), 8, 'read as drawn they seem to fit (Help then ends past the edge)');
  assert.equal(fitCount(asDrawn.map(w => w / scale), room, (24 * 0.97) / scale), 7, 'taken back to their size, Help goes into »');
});
