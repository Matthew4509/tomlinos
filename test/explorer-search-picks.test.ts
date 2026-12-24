// File Explorer: search results are rows that can be chosen, one or many, as in a folder: a click chooses one,
// Ctrl+click adds or takes one away, Shift+click and Shift+arrow choose a run; the File and Edit menus then act on
// the chosen results, never on the folder hidden behind them.
//   node --test test/explorer-search-picks.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Picks } from '../src/apps/explorer/picks.ts';

test('a click chooses one; Ctrl+click adds and takes away; Shift+click chooses from the last plain choice', () => {
  const p = new Picks();
  assert.deepEqual(p.list(), []);
  p.click(2);
  assert.deepEqual(p.list(), [2]);
  p.click(4, { ctrl: true });
  p.click(0, { ctrl: true });
  assert.deepEqual(p.list(), [0, 2, 4]);
  p.click(2, { ctrl: true });
  assert.deepEqual(p.list(), [0, 4], 'Ctrl+click on a chosen one takes it away');
  p.click(1);
  p.click(3, { shift: true });
  assert.deepEqual(p.list(), [1, 2, 3]);
  p.click(0, { shift: true });
  assert.deepEqual(p.list(), [0, 1], 'the run is from the same starting row, upwards too');
  p.click(5, { shift: true, ctrl: true });
  assert.deepEqual(p.list(), [0, 1, 2, 3, 4, 5], 'Ctrl+Shift adds the run to what is chosen');
  assert.equal(p.at, 5);
});

test('the arrows move the choice; with Shift they make the run longer', () => {
  const p = new Picks();
  p.move(1, 3);
  assert.deepEqual(p.list(), [0], 'the first arrow press lands on the first row');
  p.move(1, 3);
  p.move(1, 3, true);
  assert.deepEqual(p.list(), [1, 2]);
  p.move(1, 3, true);
  assert.deepEqual(p.list(), [1, 2], 'not past the last row');
  p.move(-1, 3);
  assert.deepEqual(p.list(), [1]);
});

test('Select all, right-click, and a new search', () => {
  const p = new Picks();
  p.all(3);
  assert.deepEqual(p.list(), [0, 1, 2]);
  p.menuOn(1);
  assert.deepEqual(p.list(), [0, 1, 2], 'right-click on a chosen row keeps the others with it');
  p.click(0);
  p.menuOn(2);
  assert.deepEqual(p.list(), [2], 'right-click on another row chooses it alone');
  p.clear();
  assert.deepEqual(p.list(), []);
  assert.equal(p.at, -1);
});

test('while results show, the menus and the toolbar act on the chosen results, not the hidden folder', () => {
  // The window itself needs a browser: this checks how File Explorer is put together.
  const src = readFileSync('src/apps/explorer.ts', 'utf8');
  assert.match(src, /const chosen = \(\) => \(searchShown\(\) \? picks\.list\(\)\.map\(i => hits\[i\]\.path\) : view\.selectedPaths\(\)\);/);
  assert.doesNotMatch(src, /enabled: \(\) => cmd\.chosen\(\)/, 'no menu item counts the hidden selection');
  // Every folder-view command is reached either through inFolder (the search is left first) or only when no results
  // show (the other side of a searchShown() choice).
  for (const m of src.matchAll(/cmd\.(open|rename|selectAll|paste|create|chosen)\(/g)) {
    const before = src.slice(Math.max(0, m.index! - 90), m.index);
    assert.ok(/inFolder\(\(\) => $/.test(before) || /searchShown\(\) \? [^:]+ : $/.test(before), `${m[0]} at ${m.index}: ${before}`);
  }
});
