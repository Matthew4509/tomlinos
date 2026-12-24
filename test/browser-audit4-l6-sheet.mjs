// Spreadsheet in a real headless Chrome, in the smallest window the desktop offers (320 x 300): the grid keeps some cells
// on screen under the menu bar, toolbars, formula bar and sheet tabs, and a cell can be typed into and read back.
// Needs the dev server on a FRESH, EMPTY data folder:  node test/browser-audit4-l6-sheet.mjs http://127.0.0.1:<port>
import { chromium } from 'playwright-core';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3603';
const SHOTS = process.argv[3] ?? null;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// A stand-in owner password, made for this run only.
const PASS = 'pw-' + randomBytes(12).toString('hex');
let passed = 0;
const failures = [];
const infos = [];
const blocked = [];
const within = (fn, ms = 60000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
const ok = (c, what) => { if (!c) throw new Error(what); };
const ONLY = process.env.SHEET_SMALL_ONLY ? new RegExp(process.env.SHEET_SMALL_ONLY) : null;
async function run(kind, name, fn) {
  if (ONLY && !ONLY.test(name) && !/owner|redirect/.test(name)) return;
  try { await within(fn); passed++; console.log('  ok   ' + name); }
  catch (e) {
    (kind === 'step' ? failures : infos).push(name);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/sheet-small-${kind}-${failures.length + infos.length}.png` }).catch(() => {});
    console.log(`  ${kind === 'step' ? 'FAIL' : 'info'} ${name}\n       ${String(e.message).split('\n')[0].slice(0, 500)}`);
  }
  await closeAll().catch(() => {});
}
const step = (n, f) => run('step', n, f);
const note = (n, f) => run('note', n, f);

const PROFILE = (process.env.SHEET_SMALL_PROFILE ?? join(process.env.TEMP ?? '.', 'tomlinos-l-docs/sheet-small-profile')) + '-' + Date.now();
const context = await chromium.launchPersistentContext(PROFILE, { executablePath: CHROME, headless: true, viewport: { width: 1280, height: 800 } });
const browser = { close: () => context.close() };
await context.route('**/*', r => {
  const u = new URL(r.request().url());
  if (u.hostname === '127.0.0.1') return r.continue();
  blocked.push(u.origin);
  return r.abort();
});
let page = context.pages()[0] ?? (await context.newPage());
const problems = [];
const watch = p => {
  p.on('pageerror', e => problems.push('pageerror: ' + e.message));
  // A reload with unsaved work raises the page's "leave site?" (beforeunload): leave, as a person reloading would.
  p.on('dialog', d => { if (d.type() === 'beforeunload') return d.accept(); problems.push('native dialog: ' + d.type() + ' ' + d.message()); d.dismiss(); });
};
watch(page);

const win = () => page.locator('.win:has(.sheet)').last();
const nameBox = () => win().locator('.name-box');
const goTo = async a => { await nameBox().fill(a); await nameBox().press('Enter'); };
const cell = async a => {
  await goTo(a);
  const live = win().locator('[role=status][aria-live]').last();
  await page.waitForFunction(([el, x]) => el?.textContent?.startsWith(x + ':'), [await live.elementHandle(), a]);
  return (await live.textContent()).slice(a.length + 2).trim();
};
const typeAt = async (a, t) => { await goTo(a); await page.keyboard.type(t); await page.keyboard.press('Enter'); };
async function closeAll() {
  for (let i = 0; i < 30; i++) {
    const d = page.locator('.dialog').last();
    if (await d.count()) {
      const b = d.getByRole('button', { name: /Close without saving|Don.t save|Do not save|Cancel|OK|Not now|Later/ }).first();
      if (await b.count()) await b.click().catch(() => {}); else await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      continue;
    }
    const close = page.locator('.win .win-close').last();
    if (!(await close.count())) return;
    await close.click().catch(() => {});
    await page.waitForTimeout(200);
  }
}
async function openSheet() {
  if (!(await page.locator('.start-filter').isVisible().catch(() => false))) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('spreadsheet');
  await page.locator('.start-item', { hasText: 'Spreadsheet' }).first().click();
  await win().locator('.grid-scroll').waitFor({ state: 'attached' });
  await page.waitForTimeout(300);
  const offer = page.locator('.dialog', { hasText: 'not saved' });
  if (await offer.count()) await offer.getByRole('button').last().click();
}

console.log('Spreadsheet in a small window, against ' + BASE);
await page.goto(BASE);
await step('set up the owner (fresh data folder)', async () => {
  await page.waitForTimeout(2000);
  if (await page.getByText('Log in for more').count()) await page.getByText('Log in for more').first().click();
  await page.locator('.gate input[type=password]').first().waitFor({ timeout: 30000 });
  if (!(await page.locator('.gate h1', { hasText: 'Set up' }).count())) {
    // Owner made by an earlier run on this data folder: sign in instead.
    await page.locator('.gate input:not([type=password]):not([type=checkbox])').first().fill('tester');
    await page.locator('.gate input[type=password]').first().fill(PASS);
    await page.locator('.gate-go').click();
    await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
    return;
  }
  await page.getByLabel('Your name').fill('Sample Owner');
  if (await page.getByLabel('User name (for signing in)').count()) await page.getByLabel('User name (for signing in)').fill('tester');
  await page.locator('.gate input[type=password]').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
});


/** How much of the grid shows: the scroll area's height, and how many of its cells (below the column letters) fit in it. */
async function gridRoom() {
  return win().locator('.grid-scroll').evaluate(el => {
    const r = el.getBoundingClientRect();
    const winBox = el.closest('.win')?.getBoundingClientRect();
    // The part of the grid inside the window (a grid pushed below the window's bottom edge is not seen).
    const bottom = Math.min(r.bottom, winBox ? winBox.bottom : innerHeight, innerHeight);
    const right = Math.min(r.right, winBox ? winBox.right : innerWidth, innerWidth);
    // What takes the height, for the message when there is too little: each part of the window, top to bottom.
    const parts = [...(el.closest('.sheet')?.children ?? [])].map(c => `${c.className.split(' ')[0]}=${Math.round(c.getBoundingClientRect().height)}`).join(' ');
    return { height: Math.max(0, Math.round(bottom - r.top)), width: Math.max(0, Math.round(right - r.left)), parts: `window ${Math.round(winBox?.height ?? 0)}: ${parts}` };
  });
}

for (const [w, h] of [[320, 300], [320, 360], [400, 300]]) {
  await step(`SHE4-P1-3: at ${w}x${h} the grid shows cells below its column letters, and a cell can be typed into`, async () => {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(400);
    try {
      await openSheet();
      const room = await gridRoom();
      // Column letters take about 22 px, a row about 20 px: at least the letters and two rows of cells.
      ok(room.height >= 62, `the grid has ${room.height} px of height in the window (no cell row can be seen); ${room.parts}`);
      ok(room.width >= 120, `the grid has ${room.width} px of width in the window`);
      await typeAt('A1', '42');
      ok((await cell('A1')).includes('42'), 'A1 did not take 42');
      // The menu bar still works.
      await win().locator('.cbar-title[data-menu="File"]').click();
      ok(await page.locator('.menu-item', { hasText: 'Save as' }).first().isVisible(), `the File menu does not show Save as at ${w}x${h}`);
      await page.keyboard.press('Escape');
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(200);
    }
  });
}

await step('SHE4-P1-3: in a full-size window the toolbars, formula bar and sheet tabs are all on show as before', async () => {
  await openSheet();
  for (const sel of ['.classic-bar', '.formula-bar', '.tabs-bar']) ok(await win().locator(sel).first().isVisible(), `${sel} is not shown`);
  const room = await gridRoom();
  ok(room.height > 300, `the grid has only ${room.height} px in a 1280x800 window`);
});

console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
if (failures.length) console.log('FAILED: ' + failures.join(' | '));
if (infos.length) console.log('INFO: ' + infos.join(' | '));
console.log('page problems: ' + JSON.stringify([...new Set(problems)].slice(0, 10)));
console.log('not reached (blocked, not 127.0.0.1): ' + JSON.stringify([...new Set(blocked)]));
await browser.close();
process.exit(failures.length ? 1 : 0);
