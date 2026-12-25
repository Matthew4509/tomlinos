// Faults from the app walk (W12 to W21, 25 Dec 2026) that only show in a real Chrome: each step is named by its fault ID
// and failed before its fix. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and
// `npm run build` done.
//   node test/browser-walk-w12-w21.mjs [http://127.0.0.1:3138] [screenshot folder]
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3138';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
let passed = 0;
const failures = [];

/** ONLY=<words>: run just the steps whose names hold them (and the set-up). */
const ONLY = process.env.ONLY ?? '';
async function step(name, fn) {
  if (ONLY && !name.includes(ONLY) && !name.startsWith('set up')) return;
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  await closeAll().catch(() => {});
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const D = () => page.locator('.dialog');

async function closeAll() {
  for (let i = 0; i < 60; i++) {
    const dialog = D();
    if (await dialog.count()) {
      await dialog.first().getByRole('button', { name: /without saving|Do not save|Discard|Cancel|Close anyway|OK/ }).first().click({ timeout: 2000 }).catch(() => dialog.first().getByRole('button').last().click());
      continue;
    }
    if (!(await page.locator('.win').count())) return;
    await page.evaluate(() => document.querySelectorAll('.win .win-close').forEach(b => b.click()));
    await page.waitForTimeout(200);
  }
}
const openApp = async label => {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
const tmWin = () => page.locator('.win', { has: page.locator('.tm') });
const tmRows = () => tmWin().locator('.tm-row');
async function openTm() {
  await openApp('task manager');
  await tmWin().locator('.tm-tabs').waitFor();
  if (await tmWin().locator('.tm-pane').first().isHidden()) await tmWin().getByRole('tab', { name: 'Apps' }).click();
  await tmWin().locator('.tm-list').waitFor();
}
const termWin = () => page.locator('.win', { has: page.locator('.term-in') }).first();
async function term(line) {
  const input = termWin().locator('.term-in');
  await input.fill(line);
  await input.press('Enter');
  await page.waitForTimeout(200);
}

console.log('Walk W12 to W21 fixes, against ' + BASE);
await page.goto(BASE);

await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

// ---- Task Manager (W21) ----

await step('W21-P1-1: Stop under "Measure my files" ends it within a second while a folder read never answers', async () => {
  await openApp('terminal');
  await termWin().locator('.term-in').waitFor();
  await term('mkdir hangdir');
  for (let i = 0; i < 4; i++) await term(`mkdir hangdir/d${i}`);
  await openTm();
  await tmWin().getByRole('tab', { name: 'Performance' }).click();
  let lists = 0;
  const held = [];
  await page.route(/store\.php\?key=/, async route => {
    if (++lists === 3) return void held.push(route); // never answered while the step looks
    return route.continue();
  });
  await tmWin().getByRole('button', { name: 'Measure my files' }).click();
  const stop = tmWin().getByRole('button', { name: 'Stop', exact: true });
  await page.waitForFunction(() => true);
  for (let i = 0; i < 40 && !held.length; i++) await page.waitForTimeout(100);
  ok(held.length === 1, `a folder read is held (reads: ${lists})`);
  ok(await stop.isVisible(), 'Stop is shown while measuring');
  await stop.click();
  await page.waitForTimeout(1000);
  const out = await tmWin().locator('.tm-files strong').innerText();
  const greyed = await tmWin().getByRole('button', { name: 'Measure my files' }).isDisabled();
  for (const r of held) await r.continue().catch(() => {});
  ok(/^stopped, so far/.test(out) && !greyed, `1 s after Stop it says "${out}", and Measure is ${greyed ? 'still greyed out' : 'ready'}`);
});

await step('W21-P1-2: after End task by keyboard, the focus stays in the Task Manager (on the list)', async () => {
  await openApp('calculator');
  await openApp('settings');
  await openTm();
  await tmWin().locator('.tm-list').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  eq(await page.evaluate(() => document.activeElement?.textContent), 'End task', 'Tab from the list reaches End task');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  eq(await tmRows().count(), 1, 'rows left');
  const where = await page.evaluate(() => {
    const a = document.activeElement;
    return a === document.body ? 'the page body' : a?.className ?? '';
  });
  ok(/tm-list/.test(where), `the focus went to ${where}`);
});

await step('W21-P1-3: the window list tells a screen reader which row is chosen (aria-activedescendant)', async () => {
  await openApp('calculator');
  await openApp('settings');
  await openTm();
  const list = tmWin().locator('.tm-list');
  await list.focus();
  eq(await list.getAttribute('aria-activedescendant'), null, 'nothing chosen yet');
  await page.keyboard.press('ArrowDown');
  const id = await list.getAttribute('aria-activedescendant');
  ok(id, 'aria-activedescendant is set after ArrowDown');
  const row = tmWin().locator(`[id="${id}"]`);
  eq(await row.getAttribute('aria-selected'), 'true', 'it names the chosen row');
  await page.keyboard.press('ArrowDown');
  const second = await list.getAttribute('aria-activedescendant');
  ok(second && second !== id, 'it follows the choice');
  eq(await page.evaluate(() => document.activeElement?.classList.contains('tm-list')), true, 'the focus stays on the list');
});

await closeAll();
await browser.close();
if (problems.length) console.log('page errors:\n  ' + problems.join('\n  '));
console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
process.exit(failures.length ? 1 : 0);
