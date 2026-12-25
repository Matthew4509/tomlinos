// PDF Viewer, L9 (MED4-P1-7): "Getting page N ready to print" for a long PDF could be stopped only by closing the
// window. Now a Cancel printing button (and Escape) stops it: the drawing of the page under way is abandoned, what was
// made is let go, and the status bar says printing was cancelled. print() needs a browser, so this checks the shape
// of the code; the PDF step of browser-audit4-l9-media.mjs presses the button in a real page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/apps/pdf.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const print = src.slice(src.indexOf('async function print()'), src.indexOf('async function show()'));

test('L9 MED4-P1-7: a Cancel printing button is in the toolbar, hidden until pages are being got ready', () => {
  assert.match(src, /const cancelPrint = h\('button', \{[^}]*hidden: true \}, 'Cancel printing'\)/);
  assert.match(src, /h\('div', \{ class: 'toolbar' \}, [^)]*cancelPrint\)/);
  assert.match(print, /cancelPrint\.hidden = false/);
  assert.match(src, /on\(cancelPrint, 'click', \(\) => preparing\?\.abort\(\)/);
  assert.match(src, /event\.key === 'Escape' && preparing\) preparing\.abort\(\)/);
});

test('L9 MED4-P1-7: every page drawn for print stops when cancelled, and the clean-up says so', () => {
  assert.match(print, /renderPage\(doc, page, scratch, scale, going\)/);
  assert.equal((print.match(/if \(!going\(\)\)/g) ?? []).length, 4, 'checked after drawing, after a page that could not be drawn, after the picture is made, and after the pictures are ready');
  assert.match(print, /pageStatus\('Printing was cancelled'\)/);
  // Once the pages are ready the button goes, before the print box opens.
  assert.ok(print.indexOf('endPreparing();\n      style = new CSSStyleSheet()') > 0);
});
