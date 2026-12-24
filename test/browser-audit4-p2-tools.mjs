// Small tools, round 4 minor faults (browser): Terminal and My Projects have a classic menu bar whose items work and
// that the keyboard can reach (TLS4-P2-4); the Calculator marks a rounded number with ≈ and keeps every typed digit
// (TLS4-P2-1). Needs the dev server on a FRESH, EMPTY data folder, and out/ built.
//   node test/browser-audit4-p2-tools.mjs [http://127.0.0.1:3431]
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3431';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = randomBytes(15).toString('base64url');
let passed = 0;
const failures = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 1500));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const eq = (a, b, what) => ok(a === b, `${what}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);

async function openApp(label) {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
}
const menuItem = name => page.locator('.menu-root [role^="menuitem"]', { hasText: name }).first();

console.log('Small tools P2, against ' + BASE);
await page.goto(BASE);

await step('set up a fresh desktop', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Tester');
  const user = page.getByLabel('User name (for signing in)');
  if (await user.count()) await user.fill('tester');
  await page.locator('.gate input[type=password]').last().fill(PASS);
  const encrypt = page.locator('.gate-encrypt');
  if (await encrypt.count()) await encrypt.uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

// ---- TLS4-P2-4: Terminal -----------------------------------------------------------------------------------------
const term = page.locator('.terminal');
await step('TLS4-P2-4: Terminal has a classic menu bar (File, Edit, Help)', async () => {
  await openApp('terminal');
  await term.locator('.term-in').waitFor({ timeout: 15000 });
  const bar = term.locator('[role="menubar"]');
  ok(await bar.count(), 'Terminal has no menu bar');
  const titles = (await bar.innerText()).replace(/\s+/g, ' ');
  for (const t of ['File', 'Edit', 'Help']) ok(titles.includes(t), `no ${t} menu: "${titles}"`);
});

await step('TLS4-P2-4: Help > Terminal commands runs help, and the keyboard goes back to the command line', async () => {
  await term.locator('[role="menubar"] [role="menuitem"]', { hasText: 'Help' }).click();
  await menuItem('Terminal commands').click();
  await page.waitForFunction(() => /ls/.test(document.querySelector('.terminal .term-out')?.textContent ?? ''), null, { timeout: 5000 });
  const focused = await page.evaluate(() => document.activeElement?.classList.contains('term-in'));
  ok(focused, 'the command line does not have the keyboard after the menu');
});

await step('TLS4-P2-4: Edit > Clear screen empties the screen; F10 opens the menu bar and Escape closes it', async () => {
  await term.locator('.term-in').fill('echo marker-one');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (document.querySelector('.terminal .term-out')?.textContent ?? '').includes('marker-one'), null, { timeout: 5000 });
  await term.locator('[role="menubar"] [role="menuitem"]', { hasText: 'Edit' }).click();
  await menuItem('Clear screen').click();
  eq(await term.locator('.term-out').innerText(), '', 'the screen after Clear screen');
  await term.locator('.term-in').focus();
  await page.keyboard.press('F10');
  const inBar = await page.evaluate(() => !!document.activeElement?.closest('[role="menubar"]'));
  ok(inBar, 'F10 did not take the keyboard to the menu bar');
  await page.keyboard.press('Escape');
  const back = await page.evaluate(() => document.activeElement?.classList.contains('term-in'));
  ok(back, 'Escape did not give the keyboard back to the command line');
  // Typing still goes into the command line, Alt+letter aside.
  await page.keyboard.type('pwd');
  eq(await term.locator('.term-in').inputValue(), 'pwd', 'typed after the menu');
});

await step('TLS4-P2-4: File > Close closes the Terminal', async () => {
  await term.locator('[role="menubar"] [role="menuitem"]', { hasText: 'File' }).click();
  await menuItem('Close').click();
  await term.waitFor({ state: 'detached', timeout: 5000 });
});

// ---- TLS4-P2-4: My Projects --------------------------------------------------------------------------------------
const proj = page.locator('.projects-app');
await step('TLS4-P2-4: My Projects has a classic menu bar (File, View, Help) over its toolbar', async () => {
  await openApp('my projects');
  await proj.locator('.cbar-tools').waitFor({ timeout: 15000 });
  const bar = proj.locator('[role="menubar"]');
  ok(await bar.count(), 'My Projects has no menu bar');
  const titles = (await bar.innerText()).replace(/\s+/g, ' ');
  for (const t of ['File', 'View', 'Help']) ok(titles.includes(t), `no ${t} menu: "${titles}"`);
});

await step('TLS4-P2-4: View > Settings and View > Projects switch the view; File > Add project opens the Add box', async () => {
  await proj.locator('[role="menubar"] [role="menuitem"]', { hasText: 'View' }).click();
  await menuItem('Settings').click();
  await page.getByRole('button', { name: 'Save settings' }).waitFor({ timeout: 5000 });
  await proj.locator('[role="menubar"] [role="menuitem"]', { hasText: 'View' }).click();
  ok(await page.locator('.menu-root [role="menuitemcheckbox"][aria-checked="true"]', { hasText: 'Settings' }).count(), 'Settings is not ticked while shown');
  await menuItem('Projects').click();
  await page.getByRole('button', { name: 'Save settings' }).waitFor({ state: 'detached', timeout: 5000 });
  await proj.locator('[role="menubar"] [role="menuitem"]', { hasText: 'File' }).click();
  await menuItem('Add project').click();
  const dialog = page.locator('#layer-modal .dialog', { hasText: 'Add project' });
  await dialog.waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 5000 });
});

// ---- TLS4-P2-1: Calculator ---------------------------------------------------------------------------------------
const calc = page.locator('.calc-app');
const display = calc.locator('.calc-display');
await step('TLS4-P2-1: a typed fraction keeps every digit after =, with no ≈; a third is marked ≈ with its full value in the tip, and fits', async () => {
  await openApp('calculator');
  await display.waitFor({ timeout: 15000 });
  await calc.locator('.calc-pad').focus();
  await page.keyboard.type('0.12345678901234+0=');
  eq(await display.innerText(), '0.12345678901234', 'display');
  eq(await display.evaluate(el => el.classList.contains('rounded')), false, 'marked rounded');
  await page.keyboard.press('Escape');
  await page.keyboard.type('1/3=');
  eq(await display.innerText(), '0.333333333333', 'display of a third');
  const mark = await display.evaluate(el => getComputedStyle(el, '::before').content);
  ok(mark.includes('\u2248'), `no ≈ before a rounded number: ${mark}`);
  ok((await display.getAttribute('title') ?? '').includes('0.3333333333333333'), 'the tip does not give the full number');
  ok(await display.evaluate(el => el.scrollWidth <= el.clientWidth), 'the rounded number does not fit');
  await page.keyboard.press('Escape');
  await page.keyboard.type('12345678.1234567/7=');
  ok(await display.evaluate(el => el.scrollWidth <= el.clientWidth), `a long rounded number does not fit: ${await display.innerText()}`);
});

await browser.close();
if (problems.length) {
  console.log('  page errors:\n   ' + problems.join('\n   '));
  failures.push('page errors');
}
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
