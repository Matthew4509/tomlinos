// Paste in File Explorer selects the pasted copy (so F2 renames the copy, not the original), and Task Manager does not
// offer "End now" at once for a window that is closing from its own title bar. The unit half is in
// test/p3-1-files-reminders.test.ts.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-p3-1-paste-endtask.mjs [http://127.0.0.1:3118] [screenshot folder]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3118';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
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
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

async function openApp(label) {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
}
async function closeAll() {
  for (let i = 0; i < 60; i++) {
    const dialog = page.locator('.dialog');
    if (await dialog.count()) {
      await dialog.first().getByRole('button', { name: /without saving|Lose the changes|Close anyway|Discard|Cancel/ }).first().click({ timeout: 2000 }).catch(() => dialog.first().getByRole('button').last().click());
      continue;
    }
    if (!(await page.locator('.win').count())) return;
    await page.evaluate(() => document.querySelectorAll('.win .win-close').forEach(b => b.click()));
    await page.waitForTimeout(250);
  }
}

console.log('Paste selection and End task grace, against ' + BASE);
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

await step('Copy then Paste in the same folder selects the copy, and F2 renames the copy', async () => {
  await closeAll();
  await openApp('file explorer');
  const ex = page.locator('.win', { has: page.locator('.explorer') }).last();
  await ex.locator('.item', { hasText: 'Documents' }).first().dblclick();
  await page.waitForTimeout(300);
  // A new folder named Orig, made with the toolbar's New folder and named in its box.
  await ex.getByRole('button', { name: 'New folder' }).first().click();
  const box = ex.locator('input.rename');
  await box.waitFor({ timeout: 5000 });
  await box.fill('Orig');
  await box.press('Enter');
  const orig = ex.locator('.item', { hasText: /^Orig$/ }).first();
  await orig.waitFor({ timeout: 5000 });
  await orig.click();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await ex.locator('.item', { hasText: 'Orig (2)' }).first().waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  const chosen = await ex.locator('.item[aria-selected="true"] .item-name').allTextContents();
  ok(chosen.length === 1 && chosen[0] === 'Orig (2)', `after Paste the selection is ${JSON.stringify(chosen)}, not the copy "Orig (2)"`);
  await page.keyboard.press('F2');
  const edit = ex.locator('input.rename');
  await edit.waitFor({ timeout: 5000 });
  const value = await edit.inputValue();
  await edit.press('Escape');
  ok(value === 'Orig (2)', `F2 after Paste renames "${value}", not the pasted copy`);
});

await step('the Edit menu\'s Paste selects the copy too', async () => {
  const ex = page.locator('.win', { has: page.locator('.explorer') }).last();
  await ex.locator('.item', { hasText: /^Orig$/ }).first().click();
  await page.keyboard.press('Control+c');
  await ex.getByRole('button', { name: 'Paste' }).first().click();
  await ex.locator('.item', { hasText: 'Orig (3)' }).first().waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  const chosen = await ex.locator('.item[aria-selected="true"] .item-name').allTextContents();
  ok(chosen.length === 1 && chosen[0] === 'Orig (3)', `after the toolbar's Paste the selection is ${JSON.stringify(chosen)}`);
});

// Task Manager's grace time is checked in test/p3-1-files-reminders.test.ts: a window closing with unsaved work
// shows a question over the whole desktop, so Task Manager cannot be used until it is answered.


await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ':\n  ' + failures.join('\n  ') : ''}`);
process.exit(failures.length ? 1 : 0);
