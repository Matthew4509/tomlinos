// CAD Draft's Save as and Save a PDF write the name the save window gives back, as given: the window's rule
// (finalSaveName) already ends every name in one of the listed endings, so CAD Draft adds none of its own and asks no
// second "Replace it?". These are CAD Draft's own lists of endings.
// Run: node --test test/cad-save-endings.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finalSaveName } from '../src/shell/picktypes.ts';
import type { FileTypeChoice } from '../src/shell/filepicker.ts';

const SAVE: FileTypeChoice[] = [
  { label: 'CAD Draft drawing', ext: ['tcad'] },
  { label: 'DXF drawing', ext: ['dxf'] },
  { label: 'SVG drawing', ext: ['svg'] },
  { label: 'DWG drawing, AutoCAD 2004', ext: ['dwg'] },
];
const PDF: FileTypeChoice[] = [{ label: 'PDF document', ext: ['pdf'] }];

test('Save a PDF: every name typed comes back ending in .pdf, never with a second ending stacked on', () => {
  for (const [typed, want] of [['plan', 'plan.pdf'], ['plan.pdf', 'plan.pdf'], ['plan.PDF', 'plan.PDF'], ['plan.dxf', 'plan.pdf'], ['plan.tcad', 'plan.pdf'], ['plan v1.2', 'plan v1.2.pdf']]) {
    const got = finalSaveName(typed, PDF, 0).name;
    assert.equal(got, want, typed);
    assert.match(got, /\.pdf$/i);
  }
});

test('Save as: every name typed comes back with a drawing ending, so what is not DXF, SVG or DWG is a .tcad', () => {
  for (const typed of ['plan', 'plan.pdf', 'plan.TCAD', 'plan.dxf', 'plan.svg', 'plan.dwg', 'plan v1.2', 'notes.txt']) {
    assert.match(finalSaveName(typed, SAVE, 0).name, /\.(tcad|dxf|svg|dwg)$/i, typed);
  }
  assert.equal(finalSaveName('plan.dwg', SAVE, 0).index, 3, 'a DWG ending picks the DWG entry');
});
