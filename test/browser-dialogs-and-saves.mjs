// The two shell release blockers, in a real Chrome. W16-P0-1 (memo A3): a press on a dialog's dimmed backdrop closed it,
// throwing away what was typed, and a double click on a button that opens a dialog opened it and closed it again.
// W19-P0-1 (memo A1): a setting changed under a second before a reload was lost. Each step failed before its fix.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-dialogs-and-saves.mjs [http://127.0.0.1:3139] [screenshot folder]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3139';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'meadow-copper-kettle-41';
let passed = 0;
const failures = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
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
  for (let i = 0; i < 40; i++) {
    if (await D().count()) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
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
/** Whether leaving the page now would ask first (the shell's own beforeunload handler says so). */
const asksOnLeave = () => page.evaluate(() => {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
});
async function signInAgain() {
  const gate = page.locator('.gate input.gate-input').last();
  await page.locator('#desktop .item, .gate input.gate-input').first().waitFor({ timeout: 20000 });
  if (await gate.isVisible().catch(() => false)) {
    await gate.fill(PASS);
    await page.locator('.gate-go').click();
  }
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
}

console.log('Dialog backdrop and quick saves, against ' + BASE);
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

const projects = () => page.locator('.win', { has: page.locator('.win-title-text', { hasText: 'My Projects' }) }).first();
const addButton = () => projects().getByRole('button', { name: 'Add project' }).first();

await step('W16-P0-1: a press on the backdrop of Add project leaves it open, with the typing kept; Escape closes it', async () => {
  await openApp('my projects');
  await addButton().click();
  await D().waitFor();
  await D().getByLabel('Name').fill('Garden shed');
  await D().getByLabel('Notes').fill('A page of notes that must not be lost to a stray click.');
  await page.mouse.click(8, 400);
  await page.waitForTimeout(300);
  eq(await D().count(), 1, 'dialogs open after a press outside');
  eq(await D().getByLabel('Name').inputValue(), 'Garden shed', 'the name typed');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  eq(await D().count(), 0, 'dialogs open after Escape');
});

await step('W16-P2-1: a double click on a button that opens a dialog leaves the dialog open', async () => {
  await openApp('my projects');
  await addButton().dblclick();
  await page.waitForTimeout(600);
  eq(await D().count(), 1, 'dialogs open after a double click');
});

await step('A3: the second click of a double click, landing on a dialog button drawn under the pointer, does not press it', async () => {
  await openApp('my projects');
  // Where the dialog's Cancel will be drawn, then the opener moved there.
  await addButton().click();
  await D().waitFor();
  const box = await D().getByRole('button', { name: 'Cancel' }).boundingBox();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await addButton().evaluate((b, at) => Object.assign(b.style, { position: 'fixed', left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px`, zIndex: 1 }), box);
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(600);
  eq(await D().count(), 1, 'dialogs open after the double click');
});

await step('W19-P0-1: a Recycle Bin rule is on the server at once; the page asks before leaving only while it is on its way', async () => {
  await openApp('settings');
  const days = page.getByLabel('Days to keep deleted items');
  await days.waitFor();
  const clear = page.getByLabel('Clear old items');
  if (await days.isDisabled()) await clear.selectOption('days');
  await page.waitForTimeout(500);
  await days.fill('60');
  await days.press('Tab');
  // Settled: no question; then a reload keeps 60.
  await page.waitForTimeout(800);
  eq(await asksOnLeave(), false, 'asks on leaving once saved');
  await page.reload();
  await signInAgain();
  await openApp('settings');
  await page.getByLabel('Days to keep deleted items').waitFor();
  await page.waitForTimeout(500);
  eq(await page.getByLabel('Days to keep deleted items').inputValue(), '60', 'days after a reload');
});

await step('W19-P0-1: a setting chosen just before leaving raises the leave question until it is saved', async () => {
  await openApp('settings');
  const days = page.getByLabel('Days to keep deleted items');
  await days.waitFor();
  // Every settings write held for a moment, so "on its way" lasts long enough to look.
  let release;
  const held = new Promise(r => (release = r));
  await page.route(/store\.php\?op=commit/, async route => {
    await held;
    await route.continue();
  });
  await days.fill('45');
  await days.press('Tab');
  await page.waitForTimeout(200);
  const asked = await asksOnLeave();
  release();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  ok(asked, 'leaving while the change is on its way asks first');
  await page.waitForTimeout(1200);
  eq(await asksOnLeave(), false, 'no question once it is on the server');
});

await step('W23-P1-5: an app pinned to the Start menu is still pinned after a reload 300 ms later', async () => {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('calculator');
  const item = page.locator('.start-menu .start-item[data-app="calculator"]').first();
  await item.click({ button: 'right' });
  const pin = page.locator('.menu-item').filter({ hasText: /Add to Favourites|Pin to Start/ }).first();
  await pin.click();
  await page.waitForTimeout(300);
  await page.reload();
  await signInAgain();
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('calculator');
  await page.locator('.start-menu .start-item[data-app="calculator"]').first().click({ button: 'right' });
  const words = await page.locator('.menu').last().innerText();
  await page.keyboard.press('Escape');
  ok(/Remove from Favourites|Unpin from Start/.test(words), 'not pinned after the reload: ' + words.replace(/\s+/g, ' '));
});

await step('W16-P2-3: Remove project hides it from the list (it is kept); View > Removed projects puts it back', async () => {
  await openApp('my projects');
  await addButton().click();
  await D().getByLabel('Name').fill('Typo projct');
  await D().getByRole('button', { name: 'Add' }).click();
  await projects().locator('.proj-name', { hasText: 'Typo projct' }).click();
  await projects().getByRole('button', { name: 'Remove project' }).click();
  await D().getByRole('button', { name: 'Remove project' }).click();
  await page.waitForTimeout(500);
  eq(await projects().locator('.proj-name', { hasText: 'Typo projct' }).count(), 0, 'rows of it in the list after Remove');
  await projects().locator('.cbar-title', { hasText: 'View' }).click();
  await page.locator('.menu-item').filter({ hasText: /^Removed projects/ }).first().click();
  await projects().getByRole('button', { name: 'Put back' }).click();
  await page.waitForTimeout(500);
  await projects().locator('.cbar-title', { hasText: 'View' }).click();
  await page.locator('.menu-item').filter({ hasText: /^Projects$/ }).first().click();
  eq(await projects().locator('.proj-name', { hasText: 'Typo projct' }).count(), 1, 'rows of it after Put back');
});

await closeAll();
await browser.close();
if (problems.length) console.log('page errors:\n  ' + problems.join('\n  '));
console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
process.exit(failures.length ? 1 : 0);
