// The Tomlin window on a server with the link switched off (config.php 'tomlin_link' not set; tools/run-browser-tests.sh
// starts this suite's server without DESKTOP_TOMLIN_LINK). The window says so once, in plain words, with a Try again
// button; it does not keep asking the server by itself, and it writes no keys file. (A keys file already there is left
// alone: test/tomlin-switch.test.ts checks that on HomeLink itself.)
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-tomlin-off.mjs [http://127.0.0.1:3158] <the server's data folder>
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3158';
const DATA = process.argv[3];
if (!DATA || !existsSync(DATA)) throw new Error('Pass the server\'s data folder as the second argument.');
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'meadow-copper-lantern-71';
const TITLE = 'Tomlin - connect to local LLM network';
let passed = 0;
const failures = [];
const problems = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} (wanted ${JSON.stringify(b)})`);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push('console: ' + m.text().split('\n')[0]));
/** Every call to the Tomlin door, by op. */
const calls = [];
page.on('request', r => {
  const u = new URL(r.url());
  if (u.pathname.endsWith('/api/tomlin.php')) calls.push(u.searchParams.get('op'));
});
const storeKeys = () => page.evaluate(() => fetch('api/store.php?op=keys', { credentials: 'same-origin', headers: { 'X-Desktop-Store': '1' } }).then(r => r.json()));
let keysBefore = null;
const win = () => page.locator('.win', { has: page.locator('.tomlin') }).last();

console.log(`${TITLE}, switched off at the server, against ${BASE}`);
await page.goto(BASE + '/?preview=1');

await step('set up the owner, files encrypted', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').check();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  // Let the first start's own saves settle, then take the list the window must not add to.
  await page.waitForTimeout(3000);
  keysBefore = await storeKeys();
});

await step('opening the window: one plain message that names the switch, and a Try again button', async () => {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('tomlin');
  await page.locator('.start-menu [data-app="tomlin"]', { hasText: TITLE }).first().click();
  const w = win();
  await w.locator('.tomlin-body', { hasText: 'switched off' }).waitFor({ timeout: 15000 });
  const text = await w.locator('.tomlin-body').innerText();
  ok(/tomlin_link/.test(text), `the message names the setting: ${text}`);
  ok(!/\b(5\d\d|503|error|undefined)\b/i.test(text), `the message is plain words: ${text}`);
  await w.locator('button', { hasText: 'Try again' }).waitFor();
});

await step('left open for 12 seconds, it asks the server no more', async () => {
  const before = calls.length;
  ok(before >= 1, 'the window asked the door once on opening');
  await page.waitForTimeout(12000);
  eq(calls.slice(before), [], 'calls to the door while the window sat there');
});

await step('Try again asks once more and says the same', async () => {
  const before = calls.length;
  await win().locator('button', { hasText: 'Try again' }).click();
  await win().locator('.tomlin-body', { hasText: 'switched off' }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(3000);
  eq(calls.slice(before), ['links'], 'calls to the door after Try again');
});

await step('no keys file was written: the records on the server are the ones there before the window opened', async () => {
  // Encrypted, the names are sealed too, so the list of records is what tells: opening the window added none.
  eq(await storeKeys(), keysBefore, 'the records on the server');
});

await step('no errors in the page along the way', async () => eq(problems, [], 'page problems'));

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
