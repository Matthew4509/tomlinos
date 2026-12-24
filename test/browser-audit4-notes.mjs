// Round-4 audit fixes for Light Notes (app id "editor") and Light Code (notepadpro) in a real Chrome. Needs the dev
// server on a FRESH, EMPTY data folder (the first step sets up the owner) and a fresh build.
//   node test/browser-audit4-notes.mjs [http://127.0.0.1:3710] [screenshot folder]
// NOT4-P0-6: Replace all on a 100 KB note is done within a second; one Ctrl+Z gives the text back exactly, Ctrl+Y and
//   Shift+Ctrl+Z put it in again, and the window is marked unsaved.
// NOT4-P0-7: Light Code, Close tab > Save, then typing while the save is on its way: the tab stays open with that text.
// NOT4-P1-3: Light Code, a read that fails (503) is not called "not there any more".
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3710';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'quartz-meadow-ferry-62';
let passed = 0;
const failures = [];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 5000 });

const within = (fn, ms = 90000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
async function step(name, fn, ms) {
  try {
    await within(fn, ms);
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 900));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const writeFile = (path, text) => page.evaluate(async ([pa, t]) => {
  const { FileSystem } = await import('/app/fs/fs.js');
  const { ServerStore } = await import('/app/store/server-store.js');
  await new FileSystem(new ServerStore('api/store.php')).writeFile(pa, new TextEncoder().encode(t));
}, [path, text]);
const readFile = path => page.evaluate(async pa => {
  const { FileSystem } = await import('/app/fs/fs.js');
  const { ServerStore } = await import('/app/store/server-store.js');
  const fs = new FileSystem(new ServerStore('api/store.php'));
  return (await fs.exists(pa)) ? new TextDecoder().decode(await fs.readFile(pa)) : null;
}, path);

const D = () => page.locator('.dialog').last();
const LC = () => page.locator('.win', { has: page.locator('.npp') }).last();
const LN = () => page.locator('.win', { has: page.locator('.editor') }).last();
const lnBox = () => LN().locator('textarea.editor-text');
const lnValue = () => lnBox().evaluate(a => a.value);
async function startApp(label) {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label.toLowerCase()}"]`).first().click();
}
async function closeAll() {
  for (let i = 0; i < 60; i++) {
    if (await page.locator('.dialog').count()) {
      const b = page.locator('.dialog').last().getByRole('button', { name: /Close without saving|Cancel|Do not save|OK|without saving|Later/ }).first();
      if (await b.count()) await b.click().catch(() => {});
      else await page.keyboard.press('Escape');
      await page.waitForTimeout(80);
      continue;
    }
    const wins = page.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click().catch(() => {});
    await page.waitForTimeout(120);
  }
}
async function openInLN(name) {
  await closeAll();
  await startApp('Light Notes');
  await lnBox().waitFor();
  await lnBox().focus();
  await page.keyboard.press('Control+o');
  await D().getByText(name, { exact: true }).first().dblclick();
  await page.waitForFunction(n => {
    const w = [...document.querySelectorAll('.win')].filter(x => x.querySelector('.editor-text')).pop();
    const a = w?.querySelector('textarea.editor-text');
    return a && !a.readOnly && w.textContent.includes(n);
  }, name, { timeout: 15000 });
}
async function openInLC(name) {
  await closeAll();
  await startApp('Light Code');
  await LC().locator('.cm-content').waitFor({ timeout: 15000 });
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+o');
  await D().getByText(name, { exact: true }).first().dblclick();
  await LC().locator('.npp-tab-name', { hasText: name }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
}
const lcDoc = () => page.evaluate(async () => {
  const cm = await import('/vendor/codemirror.js');
  const els = document.querySelectorAll('.npp .cm-editor');
  return cm.EditorView.findFromDOM(els[els.length - 1]).state.doc.toString();
});
/** Clicks Replace all inside the page and times the click's own work (the handler is synchronous). */
const timedReplaceAll = () => page.evaluate(() => {
  const w = [...document.querySelectorAll('.win')].filter(x => x.querySelector('.editor-text')).pop();
  const b = [...w.querySelectorAll('button')].find(x => x.textContent === 'Replace all');
  const t = performance.now();
  b.click();
  return Math.round(performance.now() - t);
});
const lnStatus = () => LN().locator('.editor-status').textContent().catch(() => '');
/** Waits out the status bar's pause (a long text's status follows 150 ms after a change). */
const settled = () => page.waitForTimeout(400);

console.log('Light Notes / Light Code round-4 fixes against ' + BASE);
await page.goto(BASE);
await step('set up the owner', async () => {
  await page.locator('#gate-title, #root').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(2000);
  if (!(await page.locator('#gate-title', { hasText: 'Set up this desktop' }).count())) {
    // A second run on the same data folder: sign in as the owner made by the first.
    const r = await page.evaluate(async pw => (await fetch('api/auth.php?op=login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desktop-Store': '1' }, body: JSON.stringify({ name: 'sampleowner', password: pw }) })).status, PASS);
    ok(r === 200, 'sign in: ' + r);
    await page.reload();
    await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
    return;
  }
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
}, 90000);

const line = 'alpha beta gamma delta\n';
const big = line.repeat(Math.floor(100_000 / line.length));
const replaced = big.replaceAll('beta', 'BETA');

await step('NOT4-P0-6: Replace all on a 100 KB note is done within 1 s, and the window shows it is not saved', async () => {
  await writeFile('/Documents/ln-100.txt', big);
  await openInLN('ln-100.txt');
  await lnBox().focus();
  await page.keyboard.press('Control+h');
  await LN().locator('input[aria-label="Find"]').fill('beta');
  await LN().locator('input[aria-label="Replace with"]').fill('BETA');
  const ms = await timedReplaceAll();
  console.log(`       Replace all on 100 KB: ${ms} ms`);
  ok((await lnValue()) === replaced, 'the text is not every "beta" replaced');
  ok(ms < 1000, `Replace all took ${ms} ms`);
  await settled();
  ok((await lnStatus()).includes('not saved'), 'the status bar does not say "not saved": ' + (await lnStatus()));
  ok(await LN().evaluate(w => w.textContent.includes('Replaced')), 'no "Replaced n matches" note');
}, 120000);

await step('NOT4-P0-6: one Ctrl+Z gives the 100 KB text back exactly, Ctrl+Y and Shift+Ctrl+Z put the change in again', async () => {
  await lnBox().focus();
  let t = Date.now();
  await page.keyboard.press('Control+z');
  ok((await lnValue()) === big, 'one Ctrl+Z did not give the text back exactly');
  const undoMs = Date.now() - t;
  await settled();
  ok(!(await lnStatus()).includes('not saved'), 'after the undo the note is back as saved, but the status bar says "not saved"');
  t = Date.now();
  await page.keyboard.press('Control+y');
  ok((await lnValue()) === replaced, 'Ctrl+Y did not put the change in again');
  const redoMs = Date.now() - t;
  await page.keyboard.press('Control+z');
  ok((await lnValue()) === big, 'Ctrl+Z after the redo did not take it back');
  await page.keyboard.press('Control+Shift+z');
  ok((await lnValue()) === replaced, 'Shift+Ctrl+Z did not put the change in again');
  console.log(`       Ctrl+Z ${undoMs} ms, Ctrl+Y ${redoMs} ms`);
  ok(undoMs < 1500 && redoMs < 1500, `Ctrl+Z ${undoMs} ms, Ctrl+Y ${redoMs} ms`);
}, 60000);

await step('NOT4-P0-6: typing after Replace all is undone first, then the next Ctrl+Z takes the Replace all back; the Edit menu Undo does the same', async () => {
  await lnBox().evaluate(a => a.setSelectionRange(0, 0));
  // One letter: the browser undoes typing from code letter by letter.
  await page.keyboard.type('Z');
  ok((await lnValue()) === 'Z' + replaced, 'typing did not go in at the start');
  await page.keyboard.press('Control+z');
  ok((await lnValue()) === replaced, 'Ctrl+Z did not take the typing back first: ' + JSON.stringify((await lnValue()).slice(0, 40)));
  await LN().locator('.cbar-title[data-menu="Edit"]').click();
  await page.locator('.menu [role="menuitem"]', { hasText: 'Undo' }).first().click();
  ok((await lnValue()) === big, 'Edit > Undo did not take the Replace all back');
  await settled();
  await LN().locator('.cbar-title[data-menu="Edit"]').click();
  await page.locator('.menu [role="menuitem"]', { hasText: 'Redo' }).first().click();
  ok((await lnValue()) === replaced, 'Edit > Redo did not put it in again');
}, 60000);

await step('NOT4-P0-6: Ctrl+S after Replace all saves the replaced text', async () => {
  await lnBox().focus();
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(1500);
  ok((await readFile('/Documents/ln-100.txt')) === replaced, 'the file does not hold the replaced text');
  await settled();
  ok(!(await lnStatus()).includes('not saved'), 'still "not saved" after Ctrl+S');
}, 60000);

await step('NOT4-P0-6: Replace all on a 4 MB note answers within 3 s, and one Ctrl+Z gives it back exactly', async () => {
  const huge = line.repeat(Math.floor(4_000_000 / line.length));
  await writeFile('/Documents/ln-4mb.txt', huge);
  await openInLN('ln-4mb.txt');
  await lnBox().focus();
  await page.keyboard.press('Control+h');
  await LN().locator('input[aria-label="Find"]').fill('beta');
  await LN().locator('input[aria-label="Replace with"]').fill('BETA');
  const ms = await timedReplaceAll();
  ok((await lnValue()) === huge.replaceAll('beta', 'BETA'), 'not every "beta" replaced');
  await lnBox().focus();
  const t = Date.now();
  await page.keyboard.press('Control+z');
  await page.evaluate(() => 1);
  const undoMs = Date.now() - t;
  ok((await lnValue()) === huge, 'one Ctrl+Z did not give the 4 MB text back exactly');
  console.log(`       Replace all on 4 MB: ${ms} ms, Ctrl+Z ${undoMs} ms`);
  ok(ms < 3000 && undoMs < 3000, `Replace all ${ms} ms, Ctrl+Z ${undoMs} ms`);
}, 120000);

await step('Replace all on a short note is still undone by Ctrl+Z exactly (the browser\'s own undo)', async () => {
  const small = 'one beta\ntwo beta\nthree\n';
  await writeFile('/Documents/ln-small.txt', small);
  await openInLN('ln-small.txt');
  await lnBox().focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('typed');
  await page.keyboard.press('Control+h');
  await LN().locator('input[aria-label="Find"]').fill('beta');
  await LN().locator('input[aria-label="Replace with"]').fill('B');
  await timedReplaceAll();
  ok((await lnValue()) === 'one B\ntwo B\nthree\ntyped', 'not replaced: ' + JSON.stringify(await lnValue()));
  await lnBox().focus();
  await page.keyboard.press('Control+z');
  ok((await lnValue()) === small + 'typed', 'Ctrl+Z did not give the text back: ' + JSON.stringify(await lnValue()));
  // The browser keeps one undo list for the whole page: the Find and Replace boxes' own typing is undone on the way
  // (as before), then the letters typed before the Replace all, one by one.
  for (let i = 0; i < 12 && (await lnValue()) !== small; i++) await page.keyboard.press('Control+z');
  ok((await lnValue()) === small, 'the typing before the Replace all is no longer undone: ' + JSON.stringify(await lnValue()));
}, 60000);

await step('NOT4-P0-7: Light Code, Close tab > Save, then typing while the save is on its way: the tab stays open, unsaved, with that text', async () => {
  await writeFile('/Documents/slow.txt', 'start\n');
  await openInLC('slow.txt');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('typed-before');
  await page.route('**/api/store.php?op=commit', async route => {
    await new Promise(r => setTimeout(r, 2500));
    await route.continue();
  });
  await page.keyboard.press('Alt+w');
  await D().getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(300);
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('TYPED-DURING-SAVE');
  await page.waitForTimeout(4000);
  await page.unroute('**/api/store.php?op=commit');
  const disk = await readFile('/Documents/slow.txt');
  const tabOpen = await LC().locator('.npp-tab-name', { hasText: 'slow.txt' }).count();
  const note = (await page.locator('.dialog').count()) ? await D().textContent() : '';
  console.log(`       disk: ${JSON.stringify(disk)}; tab still open: ${!!tabOpen}; note: ${JSON.stringify(note)}`);
  ok(disk === 'start\ntyped-before', 'the save did not write the text from when it started: ' + JSON.stringify(disk));
  ok(tabOpen, 'the tab was closed, so the text typed during the save is gone');
  ok((await lcDoc()).includes('TYPED-DURING-SAVE'), 'the tab lost the text typed during the save');
  ok(/not saved yet/.test(note), 'no plain note that the newer typing is not saved yet');
  await D().getByRole('button', { name: 'OK' }).click();
  // Still marked unsaved: closing it asks again.
  await page.keyboard.press('Alt+w');
  await D().getByText('has changes that are not saved').waitFor({ timeout: 5000 });
  await D().getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1500);
  ok((await readFile('/Documents/slow.txt')) === 'start\ntyped-beforeTYPED-DURING-SAVE', 'the second save did not write everything');
  ok(!(await LC().locator('.npp-tab-name', { hasText: 'slow.txt' }).count()), 'with nothing typed during it, Save closes the tab');
}, 60000);

await step('NOT4-P1-3: Light Code, a read that fails with 503 says it could not be read just now (not "not there any more")', async () => {
  await writeFile('/Documents/busy.txt', 'hello\n');
  await closeAll();
  await startApp('Light Code');
  await LC().locator('.cm-content').waitFor({ timeout: 15000 });
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+o');
  const item = D().getByText('busy.txt', { exact: true }).first();
  await item.waitFor();
  await page.route(u => u.pathname.endsWith('/api/store.php') && u.searchParams.has('key'), route =>
    route.request().method() === 'GET' ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The server is busy."}' }) : route.continue());
  await item.dblclick();
  await D().getByText('Could not open that').waitFor({ timeout: 10000 });
  const text = await D().textContent();
  await page.unroute(u => u.pathname.endsWith('/api/store.php') && u.searchParams.has('key'));
  console.log('       said: ' + JSON.stringify(text));
  ok(!/not there any more/.test(text), 'a 503 is called "not there any more"');
  ok(/could not be read just now/.test(text) && /try again/.test(text), 'no "could not be read just now, try again"');
  await D().getByRole('button', { name: 'OK' }).click();
}, 60000);

await step('no uncaught page errors', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  failed: ' + f);
await browser.close().catch(() => {});
process.exit(failures.length ? 1 : 0);
