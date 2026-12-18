// The Alt+` window switcher and the lock screen, in a real Chrome: a lock that comes on while the switcher is open closes
// it, so no window titles show over the lock; and the switcher's layer is under the lock's. The unit half is in
// test/p2b-1-switcher.test.ts.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-p2b-1-switcher.mjs [http://127.0.0.1:3118] [screenshot folder]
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

console.log('Window switcher and the lock, against ' + BASE);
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

await step('the switcher sits under the lock layer', async () => {
  const [sw, lock] = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 'switcher';
    document.body.append(probe);
    const a = Number(getComputedStyle(probe).zIndex);
    probe.remove();
    return [a, Number(getComputedStyle(document.getElementById('layer-lock')).zIndex)];
  });
  ok(sw < lock, `switcher ${sw} is not under the lock ${lock}`);
});

await step('a lock that comes on while the switcher is open closes it', async () => {
  await openApp('light notes');
  await openApp('calculator');
  await page.keyboard.down('Alt');
  await page.keyboard.press('Backquote');
  await page.locator('.switcher').waitFor({ timeout: 5000 });
  // Alt+L locks the screen; Alt is still held, so the switcher would otherwise stay open.
  await page.keyboard.press('KeyL');
  await page.locator('#layer-lock:not([hidden])').waitFor({ timeout: 10000 });
  ok((await page.locator('.switcher').count()) === 0, 'the switcher is still open over the lock');
  await page.keyboard.up('Alt');
});

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ':\n  ' + failures.join('\n  ') : ''}`);
process.exit(failures.length ? 1 : 0);
