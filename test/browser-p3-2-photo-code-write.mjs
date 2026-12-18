// Small faults in Photo Editor and Write, in a real Chrome:
// - Escape while dragging a text layer puts it back where the drag started.
// - The words box stops at 10,000 letters and says so.
// - Resize: clearing the width box does not snap both boxes back to the picture's size; Resize stays off until it holds a size.
// - Write: a font size it cannot use is explained in a message, and the box shows the real size again.
// The no-browser half is test/p3-2-photo-code-write.test.ts. Needs the dev server on a FRESH, EMPTY data folder (the
// first step sets up the owner), and `npm run build` done.
//   node test/browser-p3-2-photo-code-write.mjs [http://127.0.0.1:3507] [screenshot folder]
// or through the runner: SUITES="p3-2-photo-code-write" TEST_PORT=3507 bash tools/run-browser-tests.sh <temp folder>
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3507';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'photo-write-small-passphrase-32';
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
    for (let i = 0; i < 3 && (await page.locator('.dialog').count()); i++) await page.keyboard.press('Escape').catch(() => {});
  }
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const openApp = async label => {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
const P = () => page.locator('.win', { has: page.locator('.pe') });
const WR = () => page.locator('.win', { has: page.locator('.write') }).last();
const D = () => page.locator('.dialog').last();
const menu = async (menuName, item) => {
  await P().locator(`.cbar-title[data-menu="${menuName}"]`).click();
  await page.locator('.menu').getByText(item, { exact: true }).first().click();
};
/** A point of the picture (in picture pixels) on the screen. */
async function at(x, y) {
  const box = await P().locator('.pe-over').boundingBox();
  const size = await page.evaluate(() => [document.querySelector('.pe-doc').width, document.querySelector('.pe-doc').height]);
  return [box.x + ((x + 0.5) * box.width) / size[0], box.y + ((y + 0.5) * box.height) / size[1]];
}
const tool = name => P().locator('[data-toolbar="tools"]').getByRole('button', { name, exact: true }).click();
const picture = () => page.evaluate(() => document.querySelector('.pe-doc').toDataURL());
const words = () => page.locator('.dialog textarea[aria-label="Words"]');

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
  await openApp('photo editor');
  await P().waitFor();
  await P().getByRole('button', { name: 'New...' }).click();
  await page.locator('.dialog input[aria-label="Width"]').fill('400');
  await page.locator('.dialog input[aria-label="Height"]').fill('300');
  await page.locator('.dialog').getByRole('button', { name: 'Create' }).click();
  ok((await P().locator('.pe-status').innerText()).includes('400 × 300'), 'size');
});

await step('the words box stops at 10,000 letters and says so', async () => {
  await tool('Text');
  const [x, y] = await at(40, 60);
  await page.mouse.click(x, y);
  await words().waitFor();
  eq(await words().getAttribute('maxlength'), '10000', 'the box has a limit');
  await words().fill('a'.repeat(10000));
  await page.locator('.dialog', { hasText: 'Text holds up to 10,000 letters.' }).waitFor({ timeout: 3000 });
  await words().fill('Hello');
  eq(await page.locator('.dialog', { hasText: 'Text holds up to 10,000 letters.' }).count(), 0, 'the hint goes once there is room');
  await page.locator('.dialog').getByRole('button', { name: 'Add' }).click();
  await page.locator('.dialog').waitFor({ state: 'detached', timeout: 3000 });
  ok((await P().locator('.pe-layer-name').allInnerTexts()).length === 2, 'a text layer was added');
});

await step('Escape while dragging a text layer puts it back where it was, and adds no step', async () => {
  await tool('Move, stretch and turn');
  const before = await picture();
  const [x0, y0] = await at(60, 70);
  const [x1, y1] = await at(200, 200);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 5 });
  ok((await picture()) !== before, 'the drag moves the words');
  await page.keyboard.press('Escape');
  eq((await picture()) === before, true, 'Escape puts the words back');
  await page.mouse.up();
  eq((await picture()) === before, true, 'letting go after Escape leaves them where they were');
  // Undo takes back the text layer itself, not a move.
  await page.keyboard.press('Control+z');
  eq((await P().locator('.pe-layer-name').allInnerTexts()).length, 1, 'Undo took back the text layer (no move step was added)');
  await page.keyboard.press('Control+y');
});

await step('Resize: clearing the width box leaves the height alone, and Resize stays off until it holds a size', async () => {
  await menu('Image', 'Resize picture...');
  const w = D().locator('input[aria-label="Width"]');
  const hh = D().locator('input[aria-label="Height"]');
  await w.waitFor();
  await w.fill('200');
  eq(await hh.inputValue(), '150', 'keeps the shape');
  await w.fill('');
  eq(await w.inputValue(), '', 'the cleared box stays empty while typing');
  eq(await hh.inputValue(), '150', 'the height is not snapped back to 300');
  ok(await D().getByRole('button', { name: 'Resize' }).isDisabled(), 'Resize is off with an empty width');
  await w.fill('0');
  eq(await w.inputValue(), '0', 'a 0 stays as typed');
  eq(await hh.inputValue(), '150', 'and the height is left alone');
  ok(await D().getByRole('button', { name: 'Resize' }).isDisabled(), 'Resize is off with a width of 0');
  await w.fill('100');
  eq(await hh.inputValue(), '75', 'a real width sets the height again');
  await D().getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.dialog').waitFor({ state: 'detached', timeout: 3000 });
});

await step('Write: a font size it cannot use is explained, then the box shows the real size', async () => {
  await openApp('write');
  await WR().locator('.wp-doc').waitFor();
  await WR().locator('.wp-doc').click();
  const box = WR().locator('.rb-size');
  const real = await box.inputValue();
  await box.fill('999');
  await box.press('Enter');
  await page.locator('.dialog', { hasText: 'That is not a font size' }).waitFor({ timeout: 3000 });
  ok((await D().innerText()).includes('1 to 400 points'), 'the message gives the range');
  eq(await page.locator('.dialog').count(), 1, 'one message, not two');
  await D().getByRole('button').first().click();
  await page.locator('.dialog').waitFor({ state: 'detached', timeout: 3000 });
  eq(await box.inputValue(), real, 'the box shows the real size again');
  await box.fill('14');
  await box.press('Enter');
  eq(await page.locator('.dialog').count(), 0, 'a good size gives no message');
});

await step('no errors in the page', async () => {
  eq(problems.filter(p => !/status of 404/.test(p)), [], 'problems');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
await Promise.race([browser.close(), new Promise(res => setTimeout(res, 5000))]);
process.exit(failures.length ? 1 : 0);
