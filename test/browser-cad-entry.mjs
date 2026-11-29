// Drives CAD Draft's command line in a real Chrome: only the newest message shows (no list of everything done), a
// refusal still shows; and the X and Y boxes show 0 until a number is typed, Enter locks the first number in and goes
// to the second box, Enter again places the point, Backspace in the empty second box goes back to the first.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-cad-entry.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'cad-entry-passphrase-61';
let passed = 0;
const failures = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-GB' });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const problems = [];
page.on('console', m => m.type() === 'error' && problems.push('console: ' + m.text()));
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 1500));
    await page.keyboard.press('Escape').catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
  }
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const W = () => page.locator('.win', { has: page.locator('.cad') }).last();
const X = () => W().locator('.cad-coord').nth(0);
const Y = () => W().locator('.cad-coord').nth(1);
const focusIs = async () => page.evaluate(() => {
  const a = document.activeElement;
  const boxes = [...document.querySelectorAll('.cad-coord')];
  return a === boxes[0] ? 'first' : a === boxes[1] ? 'second' : a?.className ?? '';
});
const locked = async box => box.evaluate(el => el.classList.contains('cad-locked'));
const shown = async () => W().locator('.cad-said:visible').allInnerTexts();
async function command(word) {
  const box = W().locator('.cad-input');
  await box.fill(word);
  await box.press('Enter');
}

await page.goto(BASE);
await step('set up a fresh desktop and open CAD Draft', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('CAD Entry');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('cad draft');
  await page.locator('.start-menu [data-label="cad draft"]').first().click();
  await W().locator('.cad-canvas').waitFor();
  await W().getByRole('button', { name: 'Maximise' }).click();
  await page.waitForTimeout(300);
});

await step('only the newest message shows, however much has been done', async () => {
  for (let i = 0; i < 3; i++) {
    await command('rect');
    await page.keyboard.press('Escape');
  }
  const lines = await shown();
  eq(lines.length, 1, 'messages on the screen (' + lines.join(' | ') + ')');
  ok(lines[0].includes('Rectangle'), 'it is the newest one: ' + lines[0]);
  const h = await W().locator('.cad-history').evaluate(el => el.getBoundingClientRect().height);
  ok(h <= 22, 'the message area is one line high, not a list: ' + h);
  eq(await W().locator('.cad-history').evaluate(el => el.scrollHeight > el.clientHeight + 1), false, 'nothing to scroll');
});

await step('a refusal still shows, on that one line', async () => {
  await command('zzz');
  const lines = await shown();
  eq(lines.length, 1, 'messages on the screen');
  ok(lines[0].startsWith('Cannot:') && lines[0].includes('zzz'), 'the refusal: ' + lines[0]);
  ok(await W().locator('.cad-said:visible').evaluate(el => el.classList.contains('cad-problem')), 'marked as a problem');
});

await step('the boxes show 0 and the keyboard is in the first one', async () => {
  await command('rect');
  await X().waitFor();
  eq(await X().getAttribute('placeholder'), '0', 'the first box shows');
  eq(await Y().getAttribute('placeholder'), '0', 'the second box shows');
  eq(await X().inputValue(), '', 'nothing is typed yet');
  eq(await focusIs(), 'first', 'the keyboard is in');
  eq(await locked(X()), false, 'the first box is not locked yet');
});

await step('typing a number replaces the 0; Enter locks it in and goes to the second box', async () => {
  await page.keyboard.type('600');
  eq(await X().inputValue(), '600', 'the first box');
  await page.keyboard.press('Enter');
  eq(await focusIs(), 'second', 'the keyboard is in');
  eq(await X().inputValue(), '600', 'the first box keeps its number');
  eq(await locked(X()), true, 'the first box is locked');
  eq(await Y().inputValue(), '', 'the second box is back to showing 0');
});

await step('Backspace in the empty second box goes back to the first, and typing replaces its number', async () => {
  await page.keyboard.press('Backspace');
  eq(await focusIs(), 'first', 'the keyboard is in');
  eq(await locked(X()), false, 'the first box is open again');
  await page.keyboard.type('250');
  eq(await X().inputValue(), '250', 'the new number replaced the old one');
  await page.keyboard.press('Enter');
  eq(await focusIs(), 'second', 'the keyboard is in');
});

await step('Enter in the second box places the point and both boxes go back to 0', async () => {
  await page.keyboard.type('100');
  await page.keyboard.press('Enter');
  eq(await X().inputValue(), '', 'the first box');
  eq(await Y().inputValue(), '', 'the second box');
  eq(await locked(X()), false, 'the first box is open');
  eq(await focusIs(), 'first', 'the keyboard is in');
  ok((await W().locator('.cad-prompt').innerText()).toLowerCase().includes('corner'), 'it asks for the other corner: ' + (await W().locator('.cad-prompt').innerText()));
});

await step('Enter on a box still showing 0 locks in 0', async () => {
  await page.keyboard.press('Enter');
  eq(await X().inputValue(), '0', 'the first box shows the 0 it locked');
  eq(await locked(X()), true, 'the first box is locked');
  eq(await focusIs(), 'second', 'the keyboard is in');
  await page.keyboard.press('Enter');
  // The rectangle from 250,100 to 0,0 is drawn; the tool goes on to the next rectangle until Escape.
  await W().locator('.cad-said:visible', { hasText: 'Rectangle' }).waitFor();
  eq(await X().inputValue(), '', 'the first box is back to showing 0');
  eq(await locked(X()), false, 'the first box is open');
  await page.keyboard.press('Escape');
  eq(await W().locator('.cad-input').isVisible(), true, 'the command line is back');
  await page.keyboard.press('Control+a');
  ok((await W().locator('.cad-msg').innerText()).includes('1 chosen'), 'one rectangle was drawn: ' + (await W().locator('.cad-msg').innerText()));
});

await step('a click in the drawing clears a number that was locked in', async () => {
  await command('rect');
  await page.keyboard.type('40');
  await page.keyboard.press('Enter');
  eq(await locked(X()), true, 'locked before the click');
  const box = await W().locator('.cad-canvas').boundingBox();
  await page.mouse.click(box.x + 300, box.y + 300);
  eq(await X().inputValue(), '', 'the first box');
  eq(await locked(X()), false, 'the first box is open');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

await step('no errors in the console', async () => {
  eq(problems.filter(p => !/status of 404/.test(p)), [], 'console');
});

console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
// On Windows, closing the browser can hang after a page reload: wait 5 seconds at most.
await Promise.race([browser.close().catch(() => {}), new Promise(done => setTimeout(done, 5000))]);
process.exit(failures.length ? 1 : 0);
