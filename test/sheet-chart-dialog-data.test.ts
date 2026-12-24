// Sheet: in the Chart dialog, a data box that does not read (a typing slip, or emptied) keeps the dialog open with the
// reason in plain words, instead of OK keeping the old data and saying nothing. The dialog needs a browser, so this
// checks how it is put together.
//   node --test test/sheet-chart-dialog-data.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/apps/sheet/charts-ui.ts', 'utf8');
const edit = src.slice(src.indexOf('async function edit(id: number)'), src.indexOf('function insert(type: ChartType)'));

test('readData says whether the data box read, and an emptied box is a problem, not ignored', () => {
  const read = edit.slice(edit.indexOf('const readData = '), edit.indexOf('for (const el of [typeSel'));
  assert.match(read, /const readData = \(\): boolean => \{/);
  assert.doesNotMatch(read, /if \(!text \|\| text === dataBlock\(draft\)\) return;/, 'an emptied box is not passed over');
  assert.match(read, /if \(!text\) \{\s+problem\.textContent = '[^']+';\s+return false;/);
});

test('OK with a data box that does not read asks again, with the same form and the reason shown', () => {
  // The one "ask until it reads" form (shell/dialogs.ts askForm, tested in shell-askform.test.ts), checked by readData.
  assert.match(edit, /= await askForm<'delete'>\(shell\.dialogs, \{/);
  assert.match(edit, /submit: \(\) => \(readData\(\) \? null : /);
  const after = edit.slice(edit.indexOf('done.abort();'));
  assert.doesNotMatch(after, /readData\(\)/, 'not read again after the dialog has closed');
});
