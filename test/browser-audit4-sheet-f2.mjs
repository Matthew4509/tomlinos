// Spreadsheet in a real headless Chrome: F2 then Enter (nothing typed) keeps a percent cell's value and every digit.
// Needs the dev server on a FRESH, EMPTY data folder:  node test/browser-audit4-sheet-f2.mjs http://127.0.0.1:<port> <data folder>
import { chromium } from 'playwright-core';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3603';
const DATA = process.argv[3];
const SHOTS = process.argv[4] ?? null;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'copper-meadow-lantern-73';
let passed = 0;
const failures = [];
const infos = [];
const blocked = [];
const within = (fn, ms = 60000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
const ok = (c, what) => { if (!c) throw new Error(what); };
const ONLY = process.env.SHEET_F2_ONLY ? new RegExp(process.env.SHEET_F2_ONLY) : null;
async function run(kind, name, fn) {
  if (ONLY && !ONLY.test(name) && !/owner|redirect/.test(name)) return;
  try { await within(fn); passed++; console.log('  ok   ' + name); }
  catch (e) {
    (kind === 'step' ? failures : infos).push(name);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/sheet-f2-${kind}-${failures.length + infos.length}.png` }).catch(() => {});
    console.log(`  ${kind === 'step' ? 'FAIL' : 'info'} ${name}\n       ${String(e.message).split('\n')[0].slice(0, 500)}`);
  }
  await closeAll().catch(() => {});
}
const step = (n, f) => run('step', n, f);
const note = (n, f) => run('note', n, f);

const PROFILE = (process.env.SHEET_F2_PROFILE ?? join(process.env.TEMP ?? '.', 'tomlinos-sheet-f2-profile')) + '-' + Date.now();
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
const pick = () => page.locator('.dialog:has(.pick)').last();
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
  await win().locator('.grid-scroll').waitFor();
  await page.waitForTimeout(300);
  const offer = page.locator('.dialog', { hasText: 'not saved' });
  if (await offer.count()) await offer.getByRole('button').last().click();
}
async function menu(top, item) {
  await win().locator(`.cbar-title[data-menu="${top}"]`).click();
  await page.locator('.menu-item', { hasText: item }).first().click();
}
async function saveAsName(name) {
  await menu('File', 'Save as...');
  await pick().waitFor();
  await pick().locator('.pick-name-box').fill(name);
  await pick().locator('.btn.primary').click();
  await page.locator('.dialog:has(.pick)').waitFor({ state: 'detached', timeout: 8000 });
  await page.waitForTimeout(800);
}
async function openByName(name) {
  await menu('File', 'Open...');
  await pick().waitFor();
  await pick().locator('.pick-row', { hasText: name }).first().dblclick();
  await page.waitForTimeout(1500);
}
const f2Enter = async a => { await goTo(a); await win().locator('.grid-scroll').focus().catch(() => {}); await goTo(a); await page.keyboard.press('F2'); await page.waitForTimeout(100); await page.keyboard.press('Enter'); await page.waitForTimeout(150); };
function filesUnder(dir, out = []) {
  for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) filesUnder(p, out); else out.push(p); }
  return out;
}

console.log('Spreadsheet F2 round trip, against ' + BASE);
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

await step('redirect: a saved sheet lands in the audit data folder', async () => {
  await openSheet();
  await typeAt('A1', 'sheet-f2-marker-cell');
  await saveAsName('sheet-f2-marker.sheet');
  const hit = filesUnder(DATA).filter(p => { try { return readFileSync(p).includes('sheet-f2-marker'); } catch { return false; } });
  ok(hit.length > 0, `no file under ${DATA} holds the marker`);
  console.log('       marker found in ' + hit.length + ' file(s) under the audit data folder, e.g. ' + hit[0].slice(DATA.length));
});

await step('SHE4-P0-1 (browser): F2 then Enter on a cell shown as 46% (0.4567) keeps 0.4567', async () => {
  await openSheet();
  await typeAt('A1', '0.4567');
  await typeAt('B1', '=A1*10000');
  await goTo('A1');
  await win().locator('button[title="Percent format"]:visible').first().click();
  ok((await cell('A1')).includes('46%'), `A1 shows ${await cell('A1')}`);
  ok((await cell('B1')).includes('4567'), `B1 before: ${await cell('B1')}`);
  await f2Enter('A1');
  const b1 = await cell('B1');
  ok(b1.includes('4567'), `after F2 + Enter on A1 (no change typed), B1 = A1*10000 shows ${b1}: the value was rounded to what the cell shows`);
  ok((await cell('A1')).includes('46%'), `after F2 + Enter A1 shows ${await cell('A1')} (the percent format with no decimals is kept)`);
  // The formula bar shows the full value, as Excel's does.
  const bar = await win().locator('.formula-input').first().inputValue();
  ok(bar === '45.67%', `the formula bar shows ${bar} for A1 (45.67% expected)`);
});

await step('SHE4-P0-2 (browser): F2 then Enter on 1234567890123456 keeps the 16th digit', async () => {
  await openSheet();
  await typeAt('A1', '1234567890123456');
  await typeAt('B1', '=A1-1234567890123450');
  ok((await cell('B1')).includes('6'), `B1 before: ${await cell('B1')}`);
  await f2Enter('A1');
  const b1 = await cell('B1');
  ok(/(^|\D)6(\D|$)/.test(b1), `after F2 + Enter on A1, B1 shows ${b1} (6 expected)`);
});


console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
if (failures.length) console.log('FAILED: ' + failures.join(' | '));
if (infos.length) console.log('INFO: ' + infos.join(' | '));
console.log('page problems: ' + JSON.stringify([...new Set(problems)].slice(0, 10)));
console.log('not reached (blocked, not 127.0.0.1): ' + JSON.stringify([...new Set(blocked)]));
await browser.close();
process.exit(failures.length ? 1 : 0);
