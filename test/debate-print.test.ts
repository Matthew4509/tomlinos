// Printing through the browser (T-cad-3, T-cad-4, T-pdf-reader-3 in the code review): CAD Draft, Spreadsheet, Write and
// PDF Viewer put their pages in a holder, mark the body so only the holder prints, and call print(). Where print()
// returns at once (phones), the pages must stay until the print is over, not be taken away a second later.
// The pages are built on a stand-in page (test/dom-stand-in.ts); the browser half is the cad, write and pdf suites.
// Run: node --test test/debate-print.test.ts
import { standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { printNow as printWrite } from '../src/apps/write/print.ts';
import type { PageSetup } from '../src/apps/write/model.ts';
import { printNow as printSheet, type PrintContext } from '../src/apps/sheet/print-ui.ts';
import { Workbook } from '../src/apps/sheet/workbook.ts';

const page = globalThis as unknown as { print: () => void; dispatchEvent: (e: Event) => boolean };
let prints = 0;
/** A browser whose print() returns at once, as phones do; afterprint comes later (or never). */
page.print = () => {
  prints++;
};
const holders = () => standInDocument.body.querySelectorAll('.sheet-print');
const marked = () => standInDocument.body.classList.contains('printing-sheet');
const afterprint = () => page.dispatchEvent(new Event('afterprint'));
const writePage = { paper: 'a4', orient: 'portrait' } as PageSetup;

test('T-cad-4: a print that does not wait keeps its pages until the print is over, not one second', async () => {
  prints = 0;
  printWrite({ pages: [[]], size: { w: 595, h: 842 } }, writePage);
  await sleep(0);
  assert.equal(prints, 1);
  await sleep(1300);
  assert.equal(holders().length, 1, 'the pages are still there for the print preview, past a second');
  assert.ok(marked(), 'and only they are shown for printing');
  afterprint();
  assert.equal(holders().length, 0, 'gone once the print is over');
  assert.ok(!marked());
});

test('T-cad-4: the same for a spreadsheet: its pages stay until the print is over', async () => {
  prints = 0;
  const wb = new Workbook();
  wb.setInput(0, 0, 0, 'Budget');
  printSheet({ wb, shell: { dialogs: { alert: async () => {} } }, fileLabel: () => 'Book1' } as unknown as PrintContext);
  assert.equal(prints, 1);
  await sleep(1300);
  assert.equal(holders()[0]?.querySelectorAll('.print-sheet-page').length, 1, 'the page is still there past a second');
  afterprint();
  assert.equal(holders().length, 0);
});

// ---- The shared printPages (src/shell/print.ts) ------------------------------------------------------------------------
const { printPages } = await import('../src/shell/print.ts');
const sheetPage = (name: string) => {
  const el = standInDocument.createElement('div');
  el.setAttribute('class', 'print-sheet-page');
  el.setAttribute('data-name', name);
  return el as unknown as HTMLElement;
};
const shownPages = () => holders().flatMap(h => h.children.map(c => c.getAttribute('data-name')));

test('T-cad-3: one print at a time: the next print ends the last one first (its pages, its clean-up)', async () => {
  let done = 0;
  await printPages([sheetPage('drawing')], { onDone: () => done++ });
  assert.deepEqual(shownPages(), ['drawing']);
  await printPages([sheetPage('sheet 1'), sheetPage('sheet 2')]);
  assert.equal(done, 1, 'the first print let go of what it made');
  assert.deepEqual(shownPages(), ['sheet 1', 'sheet 2'], 'only the new pages print');
  afterprint();
  assert.deepEqual(shownPages(), []);
});

test('T-cad-4: a browser that blocks in print() cleans up as soon as the print box closes', async () => {
  const before = page.print;
  page.print = () => {
    page.dispatchEvent(new Event('beforeprint'));
    assert.ok(marked() && holders().length === 1, 'the pages are there while it prints');
    page.dispatchEvent(new Event('afterprint'));
  };
  let done = 0;
  assert.equal(await printPages([sheetPage('p')], { onDone: () => done++ }), true);
  page.print = before;
  assert.equal(holders().length, 0);
  assert.ok(!marked());
  assert.equal(done, 1);
});

test('T-cad-4: with no afterprint, a print of the whole page later does not print these pages', async () => {
  let done = 0;
  await printPages([sheetPage('p')], { onDone: () => done++ });
  page.dispatchEvent(new Event('beforeprint')); // this print's own preview
  assert.equal(holders().length, 1);
  page.dispatchEvent(new Event('beforeprint')); // the browser's own Print, much later, with no afterprint between
  assert.equal(holders().length, 0, 'the stale pages are gone before it prints');
  assert.ok(!marked());
  assert.equal(done, 1);
});

test('T-cad-3: printing waits for ready with the pages in place, and does not print if another print took over', async () => {
  prints = 0;
  let loaded!: () => void;
  const ready = new Promise<void>(r => (loaded = r));
  const first = printPages([sheetPage('drawing')], { ready });
  assert.deepEqual(shownPages(), ['drawing'], 'the pages are in the page while the photo loads');
  assert.ok(!marked(), 'not marked for printing yet');
  await printPages([sheetPage('other')]);
  loaded();
  assert.equal(await first, false, 'the drawing is not printed after the other print');
  assert.equal(prints, 1);
  assert.deepEqual(shownPages(), ['other']);
  afterprint();
});

test('T-pdf-reader-3: the clean-up (PDF Viewer lets go of its page pictures there) does not run until the print is over', async () => {
  let done = 0;
  await printPages([sheetPage('pdf page')], { onDone: () => done++ });
  await sleep(1300);
  assert.equal(done, 0, 'the pictures are kept while a print that did not wait may still be reading them');
  afterprint();
  assert.equal(done, 1);
  afterprint();
  assert.equal(done, 1, 'once only');
});
