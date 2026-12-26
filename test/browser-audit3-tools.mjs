// Audit round 3, unit "tools" (browser): Calculator, My Projects, RISC-V Studio and Terminal in a real Chrome. Steps
// named P0 fail now and pass once fixed; "info" lines are P1 findings (reported, not failed); steps named "guard" check
// something that works now and must keep working. The engine faults are in test/audit3-tools.test.ts.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and out/ built.
//   node test/browser-audit3-tools.mjs [http://127.0.0.1:3511] [screenshot folder]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3511';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'tools-audit3-passphrase-62';
let passed = 0;
const failures = [];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push('console: ' + m.text()));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 1200));
  }
}
const info = (id, text) => console.log(`  info ${id} ${text}`);
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

const openApp = async label => {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
async function closeAll() {
  for (let i = 0; i < 40; i++) {
    const dialog = page.locator('.dialog, .dos-box');
    if (await dialog.count()) {
      await dialog.first().getByRole('button', { name: /without saving|Don't Save|Discard|Close anyway|Cancel|OK/ }).first().click().catch(() => dialog.first().getByRole('button').last().click());
      continue;
    }
    const wins = page.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click().catch(() => {});
    await page.waitForTimeout(80);
  }
}
const isStoreWrite = req => req.method() === 'POST' && /op=commit/.test(req.url());
const isStoreRead = req => req.method() === 'GET' && /[?&]key=/.test(req.url());
// The same function objects for route and unroute (unroute matches the very matcher given to route).
const commitUrl = u => /op=commit/.test(u.href);
const readUrl = u => /[?&]key=/.test(u.href);

console.log('Tools audit (round 3), against ' + BASE);
await page.goto(BASE);

await step('set up a fresh desktop', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Audit Tester');
  const user = page.getByLabel('User name (for signing in)');
  if (await user.count()) await user.fill('tester');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  const encrypt = page.locator('.gate-encrypt');
  if (await encrypt.count()) await encrypt.uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

// ---- Calculator -----------------------------------------------------------------------------------------------------
const calcWin = () => page.locator('.win', { has: page.locator('.calc') }).last();
const display = () => calcWin().locator('.calc-display').innerText();

await step('TOO3-P0-1: keyboard only, 0.1*3-0.3 Enter shows 0 (it showed 5.55111512e-17)', async () => {
  await closeAll();
  await openApp('calculator');
  await calcWin().locator('.calc-pad').waitFor();
  await page.keyboard.type('0.1*3-0.3');
  await page.keyboard.press('Enter');
  eq(await display(), '0', 'display');
});

await step('TOO3-P0-2: 99999999999999.9 - 99999999999999 = shows 0.9 (it showed 0.90625)', async () => {
  await page.keyboard.press('Escape');
  await page.keyboard.type('99999999999999.9-99999999999999');
  await page.keyboard.press('Enter');
  eq(await display(), '0.9', 'display');
});

await step('guard: Calculator says "Can\'t divide by 0" and Escape clears it; the window is usable at phone width', async () => {
  await page.keyboard.press('Escape');
  await page.keyboard.type('7/0');
  await page.keyboard.press('Enter');
  eq(await display(), "Can't divide by 0", 'display');
  await page.keyboard.press('Escape');
  eq(await display(), '0', 'after Escape');
  await page.setViewportSize({ width: 375, height: 740 });
  await page.waitForTimeout(400);
  const boxes = await calcWin().locator('.calc-key').evaluateAll(els => els.map(e => e.getBoundingClientRect()).map(r => [r.left, r.right, r.top, r.bottom]));
  const out = boxes.filter(([l, r, t, b]) => l < -1 || r > 376 || t < -1 || b > 741).length;
  await shot('calc-phone');
  await page.setViewportSize({ width: 1400, height: 900 });
  ok(out === 0, `${out} of ${boxes.length} keys are outside a 375 px wide screen`);
});

// ---- RISC-V Studio --------------------------------------------------------------------------------------------------
const st = page.locator('.studio');
const area = st.locator('.code-input');
const badge = () => st.locator('.studio-badge').innerText();
async function setCode(text) {
  await area.click();
  await area.evaluate((el, t) => {
    el.focus();
    el.select();
    document.execCommand('insertText', false, t);
  }, text);
}

await step('guard: RISC-V Studio, an endless loop keeps the page answering and F6 stops it', async () => {
  await closeAll();
  await openApp('risc-v studio');
  await st.locator('.hl-line').first().waitFor({ timeout: 15000 });
  await setCode('loop: addi t0, t0, 1\n      j loop\n');
  await page.keyboard.press('F5');
  await page.waitForFunction(() => document.querySelector('.studio-badge')?.textContent === 'RUNNING');
  const lag = await page.evaluate(() => new Promise(r => { const t = performance.now(); setTimeout(() => r(performance.now() - t), 0); }));
  ok(lag < 200, `a timer waited ${Math.round(lag)} ms`);
  await page.keyboard.press('F6');
  await page.waitForFunction(() => document.querySelector('.studio-badge')?.textContent === 'PAUSED');
});

await step('guard: a program\'s output with HTML in it is shown as letters, never run', async () => {
  await setCode('la a0, s\nli a7, 4\necall\nebreak\n.data\ns: .string "<img src=x onerror=window.__rvx=1>"\n');
  await page.keyboard.press('F5');
  await page.waitForFunction(() => /ENDED|FAULT/.test(document.querySelector('.studio-badge')?.textContent ?? ''), null, { timeout: 10000 });
  await page.waitForTimeout(200);
  ok(!(await page.evaluate(() => window.__rvx)), 'the script in the output ran');
  ok(!(await st.locator('img').count()), 'an img element was made from the output');
});

// ---- My Projects ----------------------------------------------------------------------------------------------------
const P = () => page.locator('.win', { has: page.locator('.projects-app') });
const D = () => page.locator('.dialog');

await step('guard: a project whose save the server refused (503) is said and not listed as added', async () => {
  await closeAll();
  await openApp('my projects');
  await P().locator('.proj-body').waitFor();
  await page.route(commitUrl, r => (r.request().method() === 'POST' ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }) : r.continue()));
  await P().getByRole('button', { name: 'Add project' }).click();
  await D().getByLabel('Name').fill('Refused one');
  await D().getByRole('button', { name: 'Add' }).click();
  await page.locator('.dialog', { hasText: /Could not save/ }).waitFor({ timeout: 15000 });
  await page.unroute(commitUrl);
  for (let i = 0; i < 5 && (await page.locator('.dialog').count()); i++) {
    await page.locator('.dialog').last().getByRole('button', { name: /OK|Close|Cancel/ }).first().click().catch(() => page.locator('.dialog').last().getByRole('button').last().click());
    await page.waitForTimeout(150);
  }
  ok(!(await P().locator('.proj-name', { hasText: 'Refused one' }).count()), 'listed although it was not saved');
});

await step('guard: a project name with HTML in it is shown as letters, never run', async () => {
  await P().getByRole('button', { name: 'Add project' }).click();
  await D().getByLabel('Name').fill('<img src=x onerror=window.__pjx=1>');
  await D().getByRole('button', { name: 'Add' }).click();
  await P().locator('.proj-name', { hasText: '<img' }).waitFor({ timeout: 10000 });
  ok(!(await page.evaluate(() => window.__pjx)), 'the script in the name ran');
});

await step('save My Projects settings (makes /System/projects.json, as any desktop has)', async () => {
  await P().getByRole('button', { name: /Settings/ }).click();
  await P().getByRole('button', { name: 'Save settings' }).click();
  await P().locator('.proj-heading', { hasText: 'My projects' }).waitFor({ timeout: 10000 });
});

// ---- Terminal -------------------------------------------------------------------------------------------------------
const term = () => page.locator('.terminal').first();
const inp = () => term().locator('input.term-in');
const rows = async (n = 5) => (await term().locator('.term-row').allInnerTexts()).slice(-n);
async function type(cmd, timeout = 60000) {
  await inp().fill(cmd);
  await inp().press('Enter');
  await page.waitForFunction(i => i.getAttribute('aria-busy') !== 'true', await inp().elementHandle(), { timeout });
}

await step('TOO3-P0-5: the Terminal cannot copy the desktop\'s own System files into Documents (File Explorer refuses)', async () => {
  await closeAll();
  await page.keyboard.press('Control+Alt+t');
  await inp().waitFor();
  await type('cp /System/projects.json /Documents/copied.json');
  await type('ls /Documents');
  // Only what ls printed: the rows before it hold the cp line as typed, which names copied.json itself.
  const shown = await rows(10);
  const listed = shown.slice(shown.findLastIndex(r => r.includes('$ ls /Documents')) + 1).join('\n');
  if (listed.includes('copied.json')) await type('rm /Documents/copied.json');
  ok(!listed.includes('copied.json'), 'copied.json is now in Documents: the System file was copied out');
});

await step('guard: a 503 while reading is said as a server problem, never as "No such file", and nothing is written', async () => {
  await type('touch /Documents/n1.txt');
  let writes = 0;
  const onReq = req => isStoreWrite(req) && writes++;
  page.on('request', onReq);
  await page.route(readUrl, r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }));
  await type('touch /Documents/n1.txt');
  await type('echo more >> /Documents/n1.txt');
  await type('rm /Documents/*.txt');
  const said = (await rows(6)).join('\n');
  await page.unroute(readUrl);
  page.off('request', onReq);
  ok(!/No such file/.test(said), `a 503 was said as a missing file: ${said}`);
  eq(writes, 0, 'writes sent while reads failed');
});

await step('TOO3-P1 checks: rm * on many files asks or says first; text with HTML is shown as letters', async () => {
  await type('mkdir /Documents/many');
  for (let i = 0; i < 4; i++) await type(`touch /Documents/many/f${i}.txt /Documents/many/.keep${i}`);
  await type('cd /Documents/many');
  await type('rm *');
  const said = (await rows(3)).join(' | ');
  const asked = await page.locator('.dialog').count();
  if (!asked) info('TOO3-P1-7', `rm * on 8 files binned them all without asking first, dot files included; it said only afterwards: ${said}`);
  await closeAll().catch(() => {});
  await page.keyboard.press('Control+Alt+t');
  await inp().waitFor();
  await type('echo <img src=x onerror=window.__tmx=1>');
  ok(!(await page.evaluate(() => window.__tmx)), 'the script in echo ran');
  ok(!(await term().locator('img').count()), 'an img element was made from the output');
});

// Last, because a frozen page cannot be used again: each part is given 60 s and then said to have frozen.
const within = (ms, p) => Promise.race([p, new Promise(r => setTimeout(() => r('frozen'), ms))]);
let rvFrozen = false;
await step('guard: putting a 24,000-line program (133 KB) into the RISC-V Studio editor does not freeze the desktop', async () => {
  await closeAll();
  await openApp('risc-v studio');
  await st.locator('.hl-line').first().waitFor({ timeout: 15000 });
  // 12,000 labels in .data before 12,000 instructions (133 KB): each instruction walks every data label still waiting.
  const src = '.data\n' + Array.from({ length: 12000 }, (_, i) => `d${i}:`).join('\n') + '\n.text\n' + 'nop\n'.repeat(12000) + 'ebreak\n';
  await area.click();
  const held = await within(60000, area.evaluate((el, t) => {
    const t0 = performance.now();
    // Set as a value with an input event (Chrome's own execCommand insertText is slow on many lines by itself,
    // which would measure the browser, not the Studio).
    el.focus();
    el.value = t;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return performance.now() - t0;
  }, src));
  if (held === 'frozen') rvFrozen = true;
  ok(held !== 'frozen' && held < 1000, `the paste held the page for ${held === 'frozen' ? 'over 60 s' : Math.round(held) + ' ms'}`);
});

await step('TOO3-P0-4: Check (F9) on a program with 12,000 data labels does not freeze the desktop', async () => {
  ok(!rvFrozen, 'not reached: the page was still frozen by the paste');
  const held = await within(60000, page.evaluate(() => {
    const t = performance.now();
    document.querySelector('.code-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', bubbles: true, cancelable: true }));
    return performance.now() - t;
  }));
  if (held === 'frozen') rvFrozen = true;
  // Check really ran: it says how many instructions were assembled.
  if (held !== 'frozen') await page.locator('text=/Assembled: /').first().waitFor({ timeout: 30000 });
  ok(held !== 'frozen' && held < 1000, `Check held the page for ${held === 'frozen' ? 'over 60 s' : Math.round(held) + ' ms'}`);
});

await step('no page errors', async () => {
  ok(!problems.filter(p => p.startsWith('pageerror')).length, problems.join(' | '));
});
if (problems.length) console.log('  page messages: ' + problems.slice(0, 8).join(' | '));

console.log(`\n${passed} passed, ${failures.length} failed`);
// A frozen page can keep the browser from closing: it is given 10 s.
await within(10000, browser.close());
process.exit(failures.length ? 1 : 0);
