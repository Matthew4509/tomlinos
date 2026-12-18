// Photo Editor's Text tool in a real Chrome: a click on the picture opens the words box with the keyboard in it, so
// typed letters go into the words (not to the tool keys) and Escape closes the box. Needs the dev server on a FRESH,
// EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-p1-quick-photo.mjs [http://127.0.0.1:3507] [screenshot folder]
// or through the runner: SUITES="p1-quick-photo" TEST_PORT=3507 bash tools/run-browser-tests.sh <temp folder>
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3507';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'photo-text-focus-passphrase-77';
let passed = 0;
const failures = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
const problems = [];
page.on('console', m => m.type() === 'error' && problems.push('console: ' + m.text()));
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 1500));
  }
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const W = () => page.locator('.win', { has: page.locator('.pe') });
async function clickPic(x, y) {
  const box = await W().locator('.pe-over').boundingBox();
  const size = await page.evaluate(() => [document.querySelector('.pe-doc').width, document.querySelector('.pe-doc').height]);
  await page.mouse.click(box.x + ((x + 0.5) * box.width) / size[0], box.y + ((y + 0.5) * box.height) / size[1]);
}
const tool = name => W().locator('[data-toolbar="tools"]').getByRole('button', { name, exact: true }).click();
const words = () => page.locator('.dialog textarea[aria-label="Words"]');
const focusedIsWords = () => page.evaluate(() => document.activeElement?.matches('.dialog textarea[aria-label="Words"]') ?? false);

await page.goto(BASE);
await step('set up a fresh desktop', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Walk Tester');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

await step('open Photo Editor with a new 400 × 300 picture', async () => {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('photo editor');
  await page.locator('.start-menu [data-label="photo editor"]').first().click();
  await W().waitFor();
  await W().getByRole('button', { name: 'New...' }).click();
  await page.locator('.dialog input[aria-label="Width"]').fill('400');
  await page.locator('.dialog input[aria-label="Height"]').fill('300');
  await page.locator('.dialog').getByRole('button', { name: 'Create' }).click();
  ok((await W().locator('.pe-status').innerText()).includes('400 × 300'), 'size');
});

await step('a click with the Text tool leaves the keyboard in the words box; typed letters go into it', async () => {
  await tool('Text');
  await clickPic(30, 220);
  await words().waitFor();
  await page.waitForTimeout(150);
  ok(await focusedIsWords(), 'the keyboard is not in the words box: ' + (await page.evaluate(() => document.activeElement?.className)));
  // b, e and m are tool keys (Brush, Eraser, Move): in the box they are only letters.
  await page.keyboard.type('bem');
  eq(await words().inputValue(), 'bem', 'typed words');
  eq(await W().locator('.pe-stage').getAttribute('data-tool'), 'text', 'the tool is still Text');
});

await step('Escape closes the words box and adds no layer', async () => {
  await page.keyboard.press('Escape');
  await page.locator('.dialog').waitFor({ state: 'detached', timeout: 3000 });
  eq(await W().locator('.pe-layer-name').allInnerTexts(), ['Background'], 'layers');
});

await step('no errors in the page', async () => {
  eq(problems.filter(p => !/status of 404/.test(p)), [], 'problems');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
await Promise.race([browser.close(), new Promise(res => setTimeout(res, 5000))]);
process.exit(failures.length ? 1 : 0);
