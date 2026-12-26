// Gap 1 in a real headless Chrome: a sheet of 100,000 rows (to column AMJ) opens, scrolls to its last row, takes a new
// value under 10,000 formulas, sorts and saves, each in a time a person would call fine. Each time is printed.
// Needs the dev server on a FRESH, EMPTY data folder and a fresh build in out/:
//   node test/browser-gap1-sheet-size.mjs http://127.0.0.1:<port>
import { chromium } from 'playwright-core';
import { randomBytes } from 'node:crypto';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3911';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// A stand-in owner password, made for this run only.
const PASS = 'pw-' + randomBytes(12).toString('hex');
const ROWS = 100_000;
let passed = 0;
const failures = [];
const times = [];
const within = (fn, ms = 180000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
const ok = (c, what) => { if (!c) throw new Error(what); };
async function step(name, fn) {
  try { await within(fn); passed++; console.log('  ok   ' + name); }
  catch (e) { failures.push(name); console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0].slice(0, 500)}`); }
}
/** A time measured: printed, and it fails the step past `most` ms. */
const took = (what, ms, most) => {
  times.push(`${what}: ${Math.round(ms)} ms`);
  console.log(`       ${what}: ${Math.round(ms)} ms`);
  ok(ms <= most, `${what} took ${Math.round(ms)} ms (more than ${most} ms)`);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.route('**/*', r => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('dialog', d => { problems.push('native dialog: ' + d.type()); d.dismiss(); });

const win = () => page.locator('.win:has(.sheet)').last();
const nameBox = () => win().locator('.name-box');
const goTo = async a => { await nameBox().fill(a); await nameBox().press('Enter'); };
const cell = async a => {
  await goTo(a);
  const live = win().locator('[role=status][aria-live]').last();
  await page.waitForFunction(([el, x]) => el?.textContent?.startsWith(x + ':'), [await live.elementHandle(), a]);
  return (await live.textContent()).slice(a.length + 2).trim();
};
const pick = () => page.locator('.dialog:has(.pick)').last();
async function menu(top, item) {
  await win().locator(`.cbar-title[data-menu="${top}"]`).click();
  await page.locator('.menu-item', { hasText: item }).first().click();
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
/** Pastes text into the active cell as Ctrl+V does, and gives the time until the grid has drawn the result. */
const paste = text => page.evaluate(async t => {
  const scroller = [...document.querySelectorAll('.win .sheet .grid-scroll')].pop();
  const data = new DataTransfer();
  data.setData('text/plain', t);
  const started = performance.now();
  scroller.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return performance.now() - started;
}, text);
/** Time from now until the next two frames are drawn (the work a key or click set off, then its paint). */
const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

console.log('Spreadsheet at 100,000 rows, against ' + BASE);
await page.goto(BASE);
await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up' }).waitFor({ timeout: 30000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  if (await page.getByLabel('User name (for signing in)').count()) await page.getByLabel('User name (for signing in)').fill('tester');
  await page.locator('.gate input[type=password]').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
});

await step('gap 1: 100,000 rows of five columns paste in; the last row and column AMJ are on the sheet', async () => {
  await openSheet();
  const lines = [];
  for (let r = 0; r < ROWS; r++) lines.push([(r * 7919) % ROWS, `name ${r % 977}`, r, r * 2, `row ${r}`].join('\t'));
  took('paste 100,000 rows (500,000 cells) and draw them', await paste(lines.join('\n')), 15000);
  ok(!(await page.locator('.dialog', { hasText: 'did not fit' }).count()), 'the paste said rows did not fit');
  ok((await cell('E100000')).includes('row 99999'), `E100000: ${await cell('E100000')}`);
  await goTo('AMJ100000');
  ok((await nameBox().inputValue()) === 'AMJ100000', 'the name box does not reach AMJ100000');
});

await step('gap 1: scrolling to the last row and back draws each screen quickly', async () => {
  await goTo('A1');
  const frames = await page.evaluate(async () => {
    const scroller = [...document.querySelectorAll('.win .sheet .grid-scroll')].pop();
    const next = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const out = [];
    const at = async y => {
      const started = performance.now();
      scroller.scrollTop = y;
      scroller.dispatchEvent(new Event('scroll'));
      await next();
      out.push(performance.now() - started);
    };
    await at(scroller.scrollHeight);
    for (let i = 0; i < 30; i++) await at(scroller.scrollTop - 600);
    await at(0);
    return { worst: Math.max(...out), mean: out.reduce((a, b) => a + b, 0) / out.length, bottom: scroller.scrollHeight };
  });
  took('jump to the last row (one frame)', frames.worst, 1000);
  times.push(`a scroll step, on average: ${Math.round(frames.mean)} ms`);
  console.log(`       a scroll step, on average: ${Math.round(frames.mean)} ms`);
  const started = Date.now();
  await win().locator('.grid-scroll').click({ position: { x: 120, y: 60 } });
  await page.keyboard.press('Control+End');
  await settle();
  took('Ctrl+End to the last cell in use', Date.now() - started, 2000);
  ok((await nameBox().inputValue()) === 'E100000', `Ctrl+End went to ${await nameBox().inputValue()}`);
});

await step('gap 1: a new value typed under 10,000 formulas shows them worked out at once', async () => {
  await goTo('I1');
  const formulas = Array.from({ length: 10000 }, (_, i) => `=$H$1*${i + 1}`).join('\n');
  took('paste 10,000 formulas', await paste(formulas), 8000);
  await goTo('J1');
  await page.keyboard.type('=SUM(I1:I10000)');
  await page.keyboard.press('Enter');
  await goTo('H1');
  await page.keyboard.type('5');
  const started = Date.now();
  await page.keyboard.press('Enter');
  await settle();
  took('Enter on a value 10,000 formulas depend on (with their total on screen)', Date.now() - started, 1500);
  ok((await cell('J1')).replace(/,/g, '').includes(String(5 * 10000 * 10001 / 2)), `J1: ${await cell('J1')}`);
  ok((await cell('I10000')).replace(/,/g, '').includes('50000'), `I10000: ${await cell('I10000')}`);
});

await step('gap 1: sorting the 100,000 rows A to Z keeps each row whole', async () => {
  await goTo('A1');
  const started = Date.now();
  await menu('Data', 'Sort A to Z');
  await settle();
  took('Data > Sort A to Z on 100,000 rows', Date.now() - started, 8000);
  ok((await cell('A1')) === '0', `A1 after sorting: ${await cell('A1')}`);
  ok((await cell('A100000')).replace(/,/g, '') === '99999', `A100000 after sorting: ${await cell('A100000')}`);
  // The row that held 1 in A (the r with r * 7919 % 100,000 = 1) is now row 2, and still says "row r" in E.
  const one = [...Array(ROWS).keys()].find(r => (r * 7919) % ROWS === 1);
  ok((await cell('E2')) === `row ${one}`, `E2 after sorting: ${await cell('E2')} (expected row ${one})`);
  const back = Date.now();
  await page.keyboard.press('Control+Z');
  await settle();
  took('Undo of the sort', Date.now() - back, 5000);
  ok((await cell('A2')) === '7,919' || (await cell('A2')) === '7919', `A2 after Undo: ${await cell('A2')}`);
});

await step('gap 1: Save as .sheet, close, and open it again: the last row comes back', async () => {
  await menu('File', 'Save as...');
  await pick().waitFor();
  await pick().locator('.pick-name-box').fill('gap1-big.sheet');
  const started = Date.now();
  await pick().locator('.btn.primary').click();
  await page.locator('.dialog:has(.pick)').waitFor({ state: 'detached', timeout: 60000 });
  await page.waitForFunction(() => ![...document.querySelectorAll('.task-label')].some(t => t.textContent.trim().endsWith('*')), null, { timeout: 60000 });
  took('save 100,000 rows as .sheet (to the server)', Date.now() - started, 15000);
  ok(!(await page.locator('.dialog', { hasText: /too big|not saved/i }).count()), 'the save was refused');
  await win().locator('.win-close').first().click();
  await page.waitForTimeout(400);
  await openSheet();
  await menu('File', 'Open...');
  await pick().waitFor();
  const opened = Date.now();
  await pick().locator('.pick-row', { hasText: 'gap1-big' }).first().dblclick();
  await page.waitForFunction(() => [...document.querySelectorAll('.task-label')].some(t => t.textContent.includes('gap1-big')), null, { timeout: 60000 });
  await settle();
  took('open the 100,000-row .sheet', Date.now() - opened, 15000);
  ok((await cell('E100000')).includes('row 99999'), `E100000 after opening: ${await cell('E100000')}`);
});

console.log(`\n${passed} passed, ${failures.length} failed, 0 info`);
if (failures.length) console.log('FAILED: ' + failures.join(' | '));
console.log('times: ' + JSON.stringify(times));
console.log('page problems: ' + JSON.stringify([...new Set(problems)].slice(0, 10)));
await browser.close();
process.exit(failures.length ? 1 : 0);
