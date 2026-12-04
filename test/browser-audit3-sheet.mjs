// Round-3 audit of the Spreadsheet (app id "sheet") in a real Chrome: sort keeps rows whole, a refused save says so and
// keeps the work, the menu bar works from the keyboard, a copy between two Spreadsheet windows keeps each value.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner) and a fresh build in out/.
//   node test/browser-audit3-sheet.mjs [http://127.0.0.1:3503] [screenshot folder]
// A failing step names a P0 still open; "info" lines are P1/P2 notes that do not fail the run.
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3503';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'copper-meadow-lantern-73';
let passed = 0;
const failures = [];
const infos = [];

/** A step that hangs fails after 90 s instead of stopping the run. */
const within = (fn, ms = 90000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
async function step(name, fn) {
  try {
    await within(fn);
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  await closeAll().catch(() => {});
}
/** A P1 check: prints "info" when it does not hold, never fails the run. */
async function note(name, fn) {
  try {
    await within(fn);
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    infos.push(name);
    console.log('  info ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  await closeAll().catch(() => {});
}
const ok = (cond, what) => {
  if (!cond) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE }).catch(() => {});
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('console', m => {
  if (m.type() === 'error' && !/Failed to load resource|status of 5\d\d/.test(m.text())) problems.push('console error: ' + m.text().slice(0, 300));
});
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/she3-${name}.png` });

const win = () => page.locator('.win:has(.sheet)').last();
const nameBox = (w = win()) => w.locator('.name-box');
const goTo = async (addr, w = win()) => {
  await nameBox(w).fill(addr);
  await nameBox(w).press('Enter');
};
/** What the grid's live line says about a cell ("A1: ..."), without the address. */
const cell = async (addr, w = win()) => {
  await goTo(addr, w);
  const live = w.locator('[role=status][aria-live]').last();
  await page.waitForFunction(([el, a]) => el?.textContent?.startsWith(a + ':'), [await live.elementHandle(), addr]);
  return (await live.textContent()).slice(addr.length + 2).trim();
};
const typeAt = async (addr, text, w = win()) => {
  await goTo(addr, w);
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
};
const pick = () => page.locator('.dialog:has(.pick)').last();

async function closeAll() {
  for (let i = 0; i < 30; i++) {
    const dialog = page.locator('.dialog').last();
    if (await dialog.count()) {
      const b = dialog.getByRole('button', { name: /Close without saving|Cancel|Do not save|OK|Not now|Later/ }).first();
      if (await b.count()) await b.click().catch(() => {});
      else await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      continue;
    }
    const close = page.locator('.win .win-close').last();
    if (!(await close.count())) return;
    await close.click().catch(() => {});
    await page.waitForTimeout(200);
  }
}
async function openSheet() {
  if (!(await page.locator('.start-filter').isVisible().catch(() => false))) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('spreadsheet');
  await page.locator('.start-item', { hasText: 'Spreadsheet' }).first().click();
  await win().locator('.grid-scroll').waitFor();
  await page.waitForTimeout(300);
  const offer = page.locator('.dialog', { hasText: 'not saved' });
  if (await offer.count()) await offer.getByRole('button').last().click();
}
async function menu(top, item) {
  await win().locator(`.cbar-title[data-menu="${top}"]`).click();
  await page.locator('.menu-item', { hasText: item }).first().click();
}
async function saveAsName(name) {
  await menu('File', 'Save as...');
  await pick().waitFor();
  await pick().locator('.pick-name-box').fill(name);
  await pick().locator('.btn.primary').click();
  await page.locator('.dialog:has(.pick)').waitFor({ state: 'detached', timeout: 8000 });
}
// The file on the server, read as a second device would (its own file system on the same account).
const readFile = path => page.evaluate(async p => {
  const { FileSystem } = await import('/app/fs/fs.js');
  const { ServerStore } = await import('/app/store/server-store.js');
  const fs = new FileSystem(new ServerStore('/api/store.php'));
  return (await fs.exists(p)) ? new TextDecoder().decode(await fs.readFile(p)) : null;
}, path);
const dirty = async () => (await page.locator('.task-label').allInnerTexts()).some(t => t.trim().endsWith('*'));

console.log('Spreadsheet round-3 audit, against ' + BASE);
await page.goto(BASE);

await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up' }).waitFor({ timeout: 30000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  if (await page.getByLabel('User name (for signing in)').count()) await page.getByLabel('User name (for signing in)').fill('tester');
  await page.locator('.gate input[type=password]').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
});

/** Name / Amount: Cid 3, Ann 1, Bob 2 under a header row. */
async function nameAmountBlock() {
  await openSheet();
  for (const [a, t] of [['A1', 'Name'], ['B1', 'Amount'], ['A2', 'Cid'], ['B2', '3'], ['A3', 'Ann'], ['B3', '1'], ['A4', 'Bob'], ['B4', '2']]) await typeAt(a, t);
}
/** Excel asks "Expand the selection?" when only part of a block is selected: answered with Enter (the default, expand). */
const expandAsked = async () => {
  const ask = page.locator('.dialog', { hasText: 'Expand the selection' }).last();
  await ask.waitFor({ timeout: 5000 }).catch(() => {
    throw new Error('no "Expand the selection?" question when only part of the block was selected');
  });
  await page.keyboard.press('Enter');
  await ask.waitFor({ state: 'detached', timeout: 5000 });
};
const pairs = async () => {
  const out = [];
  for (const r of [2, 3, 4]) out.push(`${await cell('A' + r)}=${await cell('B' + r)}`);
  return out.map(s => s.replace(/\s+/g, ' '));
};

await step('SHE3-P0-1: Data > Sort A to Z with only the names selected (A2:A4) keeps each name with its amount', async () => {
  // Excel asks "Expand the selection?" and sorts whole rows. Here only column A is sorted: Ann gets Cid's 3.
  await nameAmountBlock();
  await goTo('A2:A4');
  await menu('Data', 'Sort A to Z');
  await expandAsked();
  await page.waitForTimeout(300);
  const got = await pairs();
  ok(got.every((p, i) => p.includes(['Ann', 'Bob', 'Cid'][i]) && p.includes(String(i + 1))), `rows after the sort: ${JSON.stringify(got)} (Ann=1, Bob=2, Cid=3 expected)`);
});

await step('SHE3-P0-1b: Data > Sort Z to A with the whole column A selected (A1:A5000) keeps rows whole', async () => {
  await nameAmountBlock();
  await goTo('A1:A5000');
  await menu('Data', 'Sort Z to A');
  await expandAsked();
  await page.waitForTimeout(300);
  const got = await pairs();
  const names = got.map(p => p.split('=')[0]);
  ok(got.every(p => /Cid.*3|Ann.*1|Bob.*2/.test(p)), `rows after the sort: ${JSON.stringify(got)} (names ${JSON.stringify(names)}): a name lost its amount`);
});

await step('rule 9: a save the server refuses (500, then an HTML page with 200) says so, and the window stays unsaved', async () => {
  await openSheet();
  await typeAt('A1', 'first');
  await saveAsName('she3-refused.sheet');
  await page.locator('.toast', { hasText: 'Saved' }).first().waitFor({ timeout: 8000 });
  await page.waitForFunction(() => ![...document.querySelectorAll('.task-label')].some(e => e.textContent.trim().endsWith('*')), null, { timeout: 5000 }).catch(() => {});
  ok(!(await dirty()), `the window is still marked unsaved after Save as: ${JSON.stringify(await page.locator('.task-label').allInnerTexts())}`);
  await typeAt('A2', 'second');
  for (const [status, body, type] of [[500, '{"error":"disk full"}', 'application/json'], [200, '<!doctype html><title>Maintenance</title>', 'text/html']]) {
    await page.route('**/api/store.php?op=commit', r => r.fulfill({ status, contentType: type, body }));
    await win().locator('.grid-scroll').click({ position: { x: 300, y: 200 } });
    await page.keyboard.press('Control+S');
    const msg = page.locator('.dialog', { hasText: /not|could not|Could not/i }).last();
    await msg.waitFor({ timeout: 8000 }).catch(() => {
      throw new Error(`no message when the save got ${status}`);
    });
    const text = await msg.innerText();
    ok(!/at \w+ \(|\.ts:\d|\.js:\d|[A-Z]:\\/.test(text), `the message shows a stack or a path: ${text.slice(0, 200)}`);
    await msg.getByRole('button').first().click();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    ok(await dirty(), `after a refused save (${status}) the window no longer says it is unsaved`);
    const disk = await readFile('/Documents/she3-refused.sheet');
    ok(disk && disk.includes('first') && !disk.includes('second'), `the file on disk after a refused save: ${String(disk).slice(0, 120)}`);
  }
  await win().locator('.grid-scroll').click({ position: { x: 300, y: 200 } });
  await page.keyboard.press('Control+S');
  await page.waitForFunction(() => ![...document.querySelectorAll('.task-label')].some(e => e.textContent.trim().endsWith('*')), null, { timeout: 8000 }).catch(() => {});
  ok(!(await dirty()), 'still marked unsaved after the save that worked');
  ok((await readFile('/Documents/she3-refused.sheet')).includes('second'), 'the retry did not write the new cell');
});

await step('rule 10: F10 puts the keyboard on the menu bar, Escape gives it back to the sheet, Shift+arrows select a range', async () => {
  await nameAmountBlock();
  await goTo('A3');
  await win().locator('.grid-scroll').click({ position: { x: 40, y: 60 } });
  await goTo('A3');
  await page.keyboard.press('F10');
  const onBar = await page.evaluate(() => !!document.activeElement?.closest('.cbar, [role=menubar]'));
  ok(onBar, `F10 left the focus on ${await page.evaluate(() => document.activeElement?.className)}`);
  await page.keyboard.press('Escape');
  const back = await page.evaluate(() => !!document.activeElement?.closest('.sheet') && !document.activeElement?.closest('.cbar, [role=menubar]'));
  ok(back, 'Escape on the menu bar did not give the keyboard back to the sheet');
  // Shift+arrows select a range from the keyboard.
  await goTo('A2');
  await win().locator('.grid-scroll').focus().catch(() => {});
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowRight');
  const box = await nameBox().inputValue();
  ok(/A2:B3/i.test(box) || box === 'A2', `Shift+arrows: the name box says ${box}`);
  if (box === 'A2') info('rule 10: Shift+arrows after typing in the name box did not move the selection (focus stayed in the name box)');
});

await step('SHE3-P0-5 (browser): Ctrl+C in one Spreadsheet window and Ctrl+V in another keeps the text code 007 (it pastes as the number 7)', async () => {
  await openSheet();
  await typeAt('A1', "'007");
  await goTo('A1');
  await page.keyboard.press('Control+C');
  const first = win();
  await openSheet();
  const second = win();
  ok((await page.locator('.win:has(.sheet)').count()) >= 2, 'a second Spreadsheet window did not open');
  await goTo('B2', second);
  await second.locator('.grid-scroll').click({ position: { x: 200, y: 80 } });
  await goTo('B2', second);
  await page.keyboard.press('Control+V');
  await page.waitForTimeout(400);
  const got = await cell('B2', second);
  void first;
  ok(got.includes('007'), `pasted in the other window: "${got}"`);
});

if (problems.length) {
  failures.push('page errors');
  console.log('  FAIL page errors:\n       ' + problems.join('\n       '));
}
console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
await browser.close();
process.exit(failures.length ? 1 : 0);

function info(text) {
  infos.push(text);
  console.log('  info ' + text);
}
