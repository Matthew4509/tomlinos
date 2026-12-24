// RISC-V Studio, L12 (browser): a program that reads input (services 5, 8, 12) waits, with a box under Output that
// says in words what it wants; a wrong answer is refused in words and can be typed again; the answer goes on; text
// printed a byte at a time shows its letters. Needs the dev server on a FRESH, EMPTY data folder, and out/ built.
//   node test/browser-audit4-l12-riscv.mjs [http://127.0.0.1:3421]
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3421';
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

const st = page.locator('.studio');
const area = st.locator('.code-input');
const badge = () => st.locator('.studio-badge').innerText();
const output = () => st.locator('.studio-panel').innerText();
const ask = st.locator('.studio-ask');
async function setCode(text) {
  await area.click();
  await area.evaluate((el, t) => {
    el.focus();
    el.select();
    document.execCommand('insertText', false, t);
  }, text);
}
async function until(fn, what, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return;
    await page.waitForTimeout(100);
  }
  throw new Error(what);
}

console.log('RISC-V Studio L12, against ' + BASE);
await page.goto(BASE);

await step('set up a fresh desktop and open RISC-V Studio', async () => {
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
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('risc-v studio');
  await page.locator('.start-menu [data-label="risc-v studio"]').first().click();
  await st.locator('.hl-line').first().waitFor({ timeout: 15000 });
});

await step('service 5: the program waits with a box that asks for a whole number; a wrong answer is refused in words; the right one goes on', async () => {
  await setCode('.text\nmain: li a7, 5\n ecall\n addi a0, a0, 1\n li a7, 1\n ecall\n li a7, 10\n ecall\n');
  await page.keyboard.press('F5');
  await ask.waitFor({ state: 'visible', timeout: 5000 });
  ok(/whole number/i.test(await ask.innerText()), 'the box says what it wants: ' + (await ask.innerText()));
  ok((await badge()) === 'INPUT', 'the badge says INPUT, not ' + (await badge()));
  await until(async () => (await page.evaluate(() => document.activeElement?.className ?? '')).includes('studio-ask-input'), 'the box has the focus');
  const size = await ask.locator('label').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  ok(size >= 12, `label is ${size}px`);
  await page.keyboard.type('forty');
  await page.keyboard.press('Enter');
  await until(async () => /Type a whole number/.test(await ask.innerText()), 'refused in words');
  ok(await ask.isVisible(), 'still asking');
  await ask.locator('input').fill('41');
  await page.keyboard.press('Enter');
  await until(async () => (await badge()) === 'ENDED', 'the program ends');
  ok(await ask.isHidden(), 'the box is gone');
  const out = await output();
  ok(/^41\n42\n/.test(out), 'echoed then printed: ' + JSON.stringify(out.slice(0, 80)));
});

await step('service 8 then service 4: a line of text goes into memory and is printed back with its letters', async () => {
  await setCode('.text\nmain: la a0, buf\n li a1, 32\n li a7, 8\n ecall\n la a0, buf\n li a7, 4\n ecall\n li a7, 10\n ecall\n.data\nbuf: .space 32\n');
  await page.keyboard.press('F5');
  await ask.waitFor({ state: 'visible', timeout: 5000 });
  ok(/line of text/i.test(await ask.innerText()), await ask.innerText());
  await ask.locator('input').fill('Größe 日');
  await page.keyboard.press('Enter');
  await until(async () => (await badge()) === 'ENDED', 'the program ends');
  ok((await output()).startsWith('Größe 日\nGröße 日\n'), JSON.stringify((await output()).slice(0, 80)));
});

await step('F6 while asking pauses and hides the box; F5 asks again', async () => {
  await setCode('.text\nmain: li a7, 12\n ecall\n li a7, 11\n ecall\n li a7, 10\n ecall\n');
  await page.keyboard.press('F5');
  await ask.waitFor({ state: 'visible', timeout: 5000 });
  ok(/one character/i.test(await ask.innerText()), await ask.innerText());
  await page.keyboard.press('F6');
  await until(async () => (await badge()) === 'PAUSED', 'paused');
  ok(await ask.isHidden(), 'no box while paused');
  await page.keyboard.press('F5');
  await ask.waitFor({ state: 'visible', timeout: 5000 });
  await ask.locator('input').fill('é');
  await page.keyboard.press('Enter');
  // é is two bytes: 11 prints the first, the program ends, and the half letter shows as one mark.
  await until(async () => (await badge()) === 'ENDED', 'the program ends');
});

await step('TLS4-P1-3: UTF-8 written one byte at a time with Linux write shows the letters', async () => {
  await setCode('.text\n_start: la s0, s\n li s1, 8\nnext: li a0, 1\n mv a1, s0\n li a2, 1\n li a7, 64\n ecall\n addi s0, s0, 1\n addi s1, s1, -1\n bnez s1, next\n li a7, 93\n li a0, 0\n ecall\n.data\ns: .string "é日✓"\n');
  await page.keyboard.press('F5');
  await until(async () => (await badge()) === 'ENDED', 'the program ends');
  const out = await output();
  ok(out.startsWith('é日✓\n'), JSON.stringify(out.slice(0, 40)));
  ok(!out.includes('\uFFFD'), 'no replacement marks');
});

console.log(problems.length ? 'page errors: ' + problems.join(' | ') : 'no page errors');
console.log(`${passed} passed, ${failures.length} failed`);
await browser.close();
process.exit(failures.length ? 1 : 0);
