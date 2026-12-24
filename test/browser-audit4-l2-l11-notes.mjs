// L2 and L11 of the round-4 audit, for Light Notes (app id "editor"), Light Code (notepadpro) and Pictures, in a real
// Chrome. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner) and a fresh build.
//   node test/browser-audit4-l2-l11-notes.mjs [http://127.0.0.1:3431] [screenshot folder]
// NOT4-P1-2: a file of 2.4 million empty lines: Light Notes says at once that it is more lines than it opens and offers
//   Light Code, which opens it in reasonable time and keeps up with keys; Light Notes still opens 100,000 lines.
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3431';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// A stand-in password made for this run only (the data folder is a fresh one).
const PASS = `pw-${randomBytes(12).toString('base64url')}`;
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

console.log('Light Notes / Light Code / Pictures, L2 and L11, against ' + BASE);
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


const emptyLines = '\n'.repeat(2_400_000);

await step('NOT4-P1-2: Light Notes says at once, in words, that 2.4 million lines are more than it opens, and its button opens the file in Light Code', async () => {
  await writeFile('/Documents/empty-lines.txt', emptyLines);
  await closeAll();
  await startApp('Light Notes');
  await lnBox().waitFor();
  await lnBox().focus();
  await page.keyboard.press('Control+o');
  const t0 = Date.now();
  await D().getByText('empty-lines.txt', { exact: true }).first().dblclick();
  await LN().locator('.app-message', { hasText: '2,400,001 lines' }).waitFor({ timeout: 10000 });
  const saidMs = Date.now() - t0;
  await shot('l11-too-many-lines');
  const said = await LN().locator('.app-message').textContent();
  console.log(`       said in ${saidMs} ms: ${JSON.stringify(said)}`);
  ok(/Light Code/.test(said) && /safe where it is/.test(said), 'the note does not say the file is safe and Light Code opens it');
  ok(await lnBox().isDisabled(), 'the text box can still be typed in');
  ok(saidMs < 5000, `the note took ${saidMs} ms`);
  const t1 = Date.now();
  await LN().getByRole('button', { name: 'Open in Light Code' }).click();
  await LC().locator('.npp-tab-name', { hasText: 'empty-lines.txt' }).waitFor({ timeout: 15000 });
  const codeMs = Date.now() - t1;
  ok(!(await LN().count()), 'the Light Notes window that could not open it is still there');
  await LC().locator('.cm-content').focus();
  const t2 = Date.now();
  await page.keyboard.type('k');
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(1))));
  const keyMs = Date.now() - t2;
  console.log(`       Light Code opened it in ${codeMs} ms, one key ${keyMs} ms`);
  ok((await lcDoc()).length === emptyLines.length + 1, 'the key did not go in');
  ok(codeMs < 10000 && keyMs < 1000, `Light Code open ${codeMs} ms, key ${keyMs} ms`);
}, 180000);

await step('NOT4-P1-2: Light Notes still opens a file of 100,000 lines, and a key answers within 1.5 s', async () => {
  const text = 'line of text\n'.repeat(100_000);
  await writeFile('/Documents/many-lines.txt', text);
  const t0 = Date.now();
  await openInLN('many-lines.txt');
  const openMs = Date.now() - t0;
  await lnBox().focus();
  const t1 = Date.now();
  await page.keyboard.type('k');
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(1))));
  const keyMs = Date.now() - t1;
  console.log(`       open ${openMs} ms, one key ${keyMs} ms`);
  ok((await lnValue()).length === text.length + 1, 'the key did not go in');
  // The browser's own text box takes about half a second a key at this size (Light Notes adds little to it).
  ok(openMs < 10000 && keyMs < 1500, `open ${openMs} ms, key ${keyMs} ms`);
}, 180000);

await step('NOT4-P1-2: Light Code keeps up in a file of 2.4 million lines: the arrows and typing each answer within 300 ms', async () => {
  await openInLC('empty-lines.txt');
  await LC().locator('.cm-content').focus();
  const times = [];
  for (const k of ['ArrowDown', 'ArrowDown', 'x', 'y', 'Backspace', 'ArrowUp']) {
    const t = Date.now();
    await page.keyboard.press(k);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(1))));
    times.push(Date.now() - t);
  }
  console.log(`       keys: ${times.join(', ')} ms`);
  ok(Math.max(...times) < 300, `slowest key ${Math.max(...times)} ms`);
  // The size in the status bar catches up once typing pauses.
  await page.waitForTimeout(500);
  ok(/2,400,001 lines|2400001 lines/.test(await LC().locator('.npp-status').textContent()), 'the status bar does not show the line count');
}, 180000);

await step('no uncaught page errors', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  failed: ' + f);
await browser.close().catch(() => {});
process.exit(failures.length ? 1 : 0);
