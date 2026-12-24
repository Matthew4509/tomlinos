// Printing in a real Chrome, as a browser whose print() returns at once (phones do; desktop Chrome waits): CAD Draft,
// Spreadsheet, Write and PDF Viewer keep their pages (and PDF Viewer its page pictures) until the print is over
// (afterprint), not one second; the next print, or a print of the whole page, ends the last one; one print at a time.
// T-cad-3, T-cad-4 and T-pdf-reader-3 in the code review; the unit half is test/debate-print.test.ts.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-print.mjs [http://127.0.0.1:3043]     (or SUITES=print bash tools/run-browser-tests.sh <folder>)
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { tempDir } from './tmp.ts';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
let passed = 0;
const failures = [];

async function step(name, fn) {
  try {
    await page.evaluate(() => { window.__prints = []; });
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
  await endPrint().catch(() => {});
  await closeAll().catch(() => {});
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

// A three-page PDF, made here.
function threePages() {
  const objs = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 3: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' };
  const kids = [];
  for (let i = 0; i < 3; i++) {
    const id = 10 + i * 2;
    kids.push(`${id} 0 R`);
    objs[id] = `<< /Type /Page /Parent 2 0 R /Contents ${id + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    objs[id + 1] = ['<< /Length LEN /Filter /FlateDecode >>', deflateSync(Buffer.from(`BT /F1 36 Tf 72 700 Td (Page ${i + 1}) Tj ET`))];
  }
  objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count 3 /MediaBox [0 0 612 792] >>`;
  const parts = [Buffer.from('%PDF-1.4\n')];
  for (const [id, body] of Object.entries(objs)) {
    if (typeof body === 'string') parts.push(Buffer.from(`${id} 0 obj\n${body}\nendobj\n`));
    else parts.push(Buffer.from(`${id} 0 obj\n${body[0].replace('LEN', String(body[1].length))}\nstream\n`), body[1], Buffer.from('\nendstream\nendobj\n'));
  }
  parts.push(Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n'));
  return Buffer.concat(parts);
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
// print() that returns at once and never says the print is over: what is printed is looked at when it is called.
await context.addInitScript(() => {
  window.__prints = [];
  window.print = () => {
    const holder = document.querySelector('body > .sheet-print');
    window.__prints.push({ marked: document.body.classList.contains('printing-sheet'), pages: holder ? holder.querySelectorAll('.print-sheet-page').length : 0, cls: holder?.querySelector('.print-sheet-page')?.className ?? '' });
  };
});
const page = await context.newPage();
const front = () => page.locator('.win.active');
const D = () => page.locator('.dialog').last();

async function closeAll() {
  for (let i = 0; i < 20; i++) {
    const dialog = page.locator('.dialog');
    if (await dialog.count()) {
      const discard = dialog.getByRole('button', { name: /without saving|Don.t save/ });
      if (await discard.count()) await discard.first().click();
      else await dialog.getByRole('button').last().click();
      continue;
    }
    const wins = page.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click();
    await page.waitForTimeout(150);
  }
}
async function openApp(label) {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
}
/** What is in the page for printing now. */
const printState = () => page.evaluate(() => {
  const holder = document.querySelector('body > .sheet-print');
  const imgs = holder ? [...holder.querySelectorAll('img')] : [];
  return { holders: document.querySelectorAll('body > .sheet-print').length, pages: holder ? holder.querySelectorAll('.print-sheet-page').length : 0, marked: document.body.classList.contains('printing-sheet'), sheets: document.adoptedStyleSheets.length, srcs: imgs.map(i => i.src) };
});
const prints = () => page.evaluate(() => window.__prints);
const afterprint = () => page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
const endPrint = afterprint;
/** Whether a blob address still gives its picture (it is let go once the print is over). */
const readable = src => page.evaluate(s => new Promise(done => {
  const img = new Image();
  img.onload = () => done(true);
  img.onerror = () => done(false);
  img.src = s;
}), src);

/** After a print that did not wait: the pages stay past the old one-second clean-up, then go on afterprint. */
async function keptUntilOver(pagesWanted) {
  await page.waitForFunction(() => window.__prints.length > 0, null, { timeout: 15000 });
  const p = (await prints()).at(-1);
  ok(p.marked && p.pages === pagesWanted, `what print() saw: ${JSON.stringify(p)}`);
  await page.waitForTimeout(2000);
  const kept = await printState();
  ok(kept.holders === 1 && kept.pages === pagesWanted && kept.marked, `two seconds after print() returned, the pages for the print preview were taken away: ${JSON.stringify(kept)}`);
  return kept;
}
async function goneAfterPrint() {
  await afterprint();
  const after = await printState();
  ok(after.holders === 0 && !after.marked && after.sheets === 0, `left after the print was over: ${JSON.stringify(after)}`);
}

async function printWrite() {
  await openApp('write');
  const W = page.locator('.win', { has: page.locator('.write') }).last();
  await W.locator('.wp-doc').waitFor();
  await W.locator('.wp-furniture').waitFor({ state: 'attached' });
  await W.locator('.wp-doc').click();
  await page.keyboard.type('A letter to print');
  await page.keyboard.press('Control+P');
  await D().locator('.pp-count').waitFor();
  await D().getByRole('button', { name: 'Print', exact: true }).click();
}
async function printSheet() {
  await openApp('spreadsheet');
  const S = page.locator('.win', { has: page.locator('.sheet-grid, .sheet') }).last();
  await S.waitFor();
  await page.waitForTimeout(500);
  await page.keyboard.type('Budget');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+P');
  await D().getByRole('button', { name: 'Print', exact: true }).waitFor({ timeout: 10000 });
  await D().getByRole('button', { name: 'Print', exact: true }).click();
}
async function printCad() {
  await openApp('cad draft');
  const W = page.locator('.win', { has: page.locator('.cad') }).last();
  await W.locator('.cad-canvas').waitFor();
  await W.getByRole('button', { name: 'Maximise' }).click();
  await page.waitForTimeout(300);
  // A line typed in, as the CAD suite draws.
  await W.locator('.cad-canvas').focus();
  await page.keyboard.type('line');
  await page.keyboard.press('Enter');
  for (const p of ['0,0', '1000,500']) {
    const box = W.locator('.cad-command-line input:visible').first();
    await box.fill(p);
    await box.press('Enter');
  }
  await page.keyboard.press('Escape');
  await W.locator('.cad-canvas').focus();
  await page.keyboard.press('Control+p');
  await D().getByRole('button', { name: 'Print...' }).click();
}

console.log('Printing, against ' + BASE);
await page.goto(BASE);

await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

await step('T-cad-4: Write: a print that does not wait keeps its pages until the print is over', async () => {
  await printWrite();
  await keptUntilOver(1);
  await goneAfterPrint();
});

await step('T-cad-4: Spreadsheet: the same', async () => {
  await printSheet();
  await keptUntilOver(1);
  await goneAfterPrint();
});

await step('T-cad-4: CAD Draft: the same', async () => {
  await printCad();
  const p = await keptUntilOver(1);
  ok(p.pages === 1, 'one page');
  await goneAfterPrint();
});

const dir = tempDir('tomlinos-print-');
await step('T-pdf-reader-3: PDF Viewer keeps its page pictures until the print is over, then lets them go', async () => {
  writeFileSync(join(dir, 'three.pdf'), threePages());
  await page.keyboard.press('Control+Alt+e');
  const w = front();
  await w.locator('.item', { hasText: 'Documents' }).first().dblclick();
  const chooser = page.waitForEvent('filechooser');
  await w.getByRole('button', { name: 'Upload' }).click();
  (await chooser).setFiles([join(dir, 'three.pdf')]);
  await w.locator('.item', { hasText: 'three' }).first().waitFor({ timeout: 15000 });
  await w.locator('.item', { hasText: 'three' }).first().dblclick();
  const v = page.locator('.win', { has: page.locator('.pdf-stage') }).last();
  await v.locator('.statusbar', { hasText: /Page 1 of 3/ }).waitFor({ timeout: 20000 });
  await v.locator('canvas').click();
  await page.keyboard.press('Control+p');
  const kept = await keptUntilOver(3);
  ok(kept.sheets === 1, 'the paper sizes are kept while it prints');
  for (const src of kept.srcs) ok(await readable(src), `a page picture was let go while the print may still read it: ${src}`);
  eq(await v.locator('.statusbar').innerText(), 'Printing at actual size...', 'the status while it prints');
  await goneAfterPrint();
  for (const src of kept.srcs) ok(!(await readable(src)), 'the page pictures are let go once the print is over');
  eq(await v.locator('.statusbar').innerText(), 'Page 1 of 3', 'the status is back');
});

await step('T-cad-3: one print at a time: printing in Write while a spreadsheet print is not over prints only Write\'s pages', async () => {
  await printSheet();
  await keptUntilOver(1);
  const before = (await prints()).length;
  await printWrite();
  await page.waitForFunction(n => window.__prints.length > n, before, { timeout: 15000 });
  const p = (await prints()).at(-1);
  ok(p.cls.includes('paper-') && p.pages === 1, `what print() saw: ${JSON.stringify(p)}`);
  const s = await printState();
  ok(s.holders === 1, `one holder: ${JSON.stringify(s)}`);
  await goneAfterPrint();
});

await step('T-cad-4: with no afterprint, a print of the whole page later does not print the old pages', async () => {
  await printWrite();
  await keptUntilOver(1);
  // The print's own preview, then much later the browser's own Print of the page.
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  ok((await printState()).holders === 1, 'still there after its own beforeprint');
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  const s = await printState();
  ok(s.holders === 0 && !s.marked, `the old pages would be printed with the page: ${JSON.stringify(s)}`);
});

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
process.exit(failures.length ? 1 : 0);
