// In a real Chrome: CAD's Undo of a mm/inch change puts the view back (the same point on screen reads the same
// position again), the Spreadsheet asks before Import CSV writes over filled cells and names the letters its PDF would
// show as "?", and the Calendar opened on a day from My Projects shows that day. The logic halves are in
// test/p2b-2-cad.test.ts, test/p2b-2-sheet.test.ts and test/p2b-2-calendar.test.ts.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-p2b-2-office.mjs [http://127.0.0.1:3118] [screenshot folder]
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
  await closeAll().catch(() => {});
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const D = () => page.locator('.dialog').last();

async function closeAll() {
  for (let i = 0; i < 40; i++) {
    if (await page.locator('.dialog').count()) {
      const b = D().getByRole('button', { name: /Close without saving|without saving|Do not save|Discard|Cancel|Later|Not now|OK/ }).first();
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
  throw new Error('windows would not close');
}
async function openApp(filter, label) {
  if (!(await page.locator('.start-filter').isVisible().catch(() => false))) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(filter);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
}
async function menu(win, top, item) {
  await win.locator(`.cbar-title[data-menu="${top}"]`).click();
  await page.locator('.menu-item', { hasText: item }).first().click();
}

console.log('Office checks, against ' + BASE);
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

await step('CAD: Undo of mm to inches puts the view back with the units', async () => {
  await openApp('cad draft', 'cad draft');
  const W = page.locator('.win', { has: page.locator('.cad') }).last();
  const canvas = W.locator('.cad-canvas');
  await canvas.waitFor();
  await page.waitForTimeout(500);
  const later = page.locator('.dialog', { hasText: 'Drawings not saved' });
  if (await later.count()) await later.getByRole('button', { name: 'Later' }).click();
  const box = await canvas.boundingBox();
  /** The X the status shows with the pointer at one place on the canvas. */
  const xAt = async () => {
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2);
    await page.waitForTimeout(100);
    return Number((await W.locator('.cad-xy').first().innerText()).replace(/^X\s*/, ''));
  };
  const before = await xAt();
  await W.locator('.cad-status .cad-cell-btn', { hasText: /mm|in/ }).first().click();
  await D().getByLabel('Inches').check();
  await D().getByRole('button', { name: 'OK' }).click();
  const inches = await xAt();
  ok(Math.abs(inches * 25.4 - before) < 1, `after the change the same place reads ${inches} in, not ${before} mm`);
  await page.keyboard.press('Control+z');
  const back = await xAt();
  ok(Math.abs(back - before) < 0.5, `after Undo the same place reads ${back}, not ${before} mm (the view stayed scaled)`);
  await page.keyboard.press('Control+y');
  const again = await xAt();
  ok(Math.abs(again - inches) < 0.05, `after Redo the same place reads ${again}, not ${inches} in`);
});

const sheetWin = () => page.locator('.win:has(.sheet)').last();
async function openSheet() {
  if (!(await page.locator('.start-filter').isVisible().catch(() => false))) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('spreadsheet');
  await page.locator('.start-item', { hasText: 'Spreadsheet' }).first().click();
  await sheetWin().locator('.grid-scroll').waitFor();
  await page.waitForTimeout(300);
  const offer = page.locator('.dialog', { hasText: 'not saved' });
  if (await offer.count()) await offer.getByRole('button', { name: /Later|Not now/ }).first().click().catch(() => {});
}
async function typeAt(addr, text) {
  await sheetWin().locator('.name-box').fill(addr);
  await sheetWin().locator('.name-box').press('Enter');
  // Typed through the formula bar, so the words cannot land in the address box.
  const bar = sheetWin().locator('.formula-bar input, .formula-bar textarea').last();
  await bar.fill(text);
  await bar.press('Enter');
}

await step('Spreadsheet: Import CSV over filled cells asks first, and Cancel keeps them', async () => {
  await openSheet();
  await typeAt('A1', 'keep me');
  await sheetWin().locator('.name-box').fill('A1');
  await sheetWin().locator('.name-box').press('Enter');
  const chooser = page.waitForEvent('filechooser');
  await menu(sheetWin(), 'File', 'Import CSV');
  await (await chooser).setFiles({ name: 'in.csv', mimeType: 'text/csv', buffer: Buffer.from('new,value\n1,2\n') });
  await D().filter({ hasText: 'Replace the cells already filled?' }).waitFor({ timeout: 5000 });
  await D().getByRole('button', { name: 'Cancel' }).click();
  await sheetWin().locator('.name-box').fill('A1');
  await sheetWin().locator('.name-box').press('Enter');
  const live = await sheetWin().locator('[role=status][aria-live]').last().textContent();
  ok(/keep me/.test(live ?? ''), 'A1 was written over: ' + live);
});

await step('Spreadsheet: Download as PDF names the letters it would show as "?"', async () => {
  await openSheet();
  await typeAt('A1', 'Привет');
  await menu(sheetWin(), 'File', 'Download as PDF');
  await D().filter({ hasText: 'Some letters will show as "?"' }).waitFor({ timeout: 5000 });
  ok((await D().innerText()).includes('П'), 'the letters are not named');
  await D().getByRole('button', { name: 'Cancel' }).click();
});

await step('My Projects: Open Calendar after booking opens on the booked day', async () => {
  await openApp('my projects', 'my projects');
  const P = page.locator('.win', { has: page.locator('.projects-app') });
  await P.locator('.proj-heading').waitFor();
  // Bookings go on the default day: set it to tomorrow, so the calendar opening on today would be wrong.
  await P.getByRole('button', { name: 'Settings', exact: true }).click();
  await P.getByLabel('Default day').selectOption('tomorrow');
  await P.getByRole('button', { name: 'Save' }).click();
  await page.locator('.toast', { hasText: 'My Projects settings saved.' }).waitFor();
  if (await P.locator('.proj-heading', { hasText: 'Settings' }).count()) await P.getByRole('button', { name: 'Settings', exact: true }).click();
  await P.getByRole('button', { name: 'Add project' }).click();
  await D().getByLabel('Name').fill('Day project');
  await D().getByRole('button', { name: 'Add' }).click();
  const row = P.locator('.proj-row', { has: page.locator('.proj-name', { hasText: 'Day project' }) });
  await row.getByRole('button', { name: /Add to calendar/ }).first().click();
  // The button may book at once, or open a short form first.
  const form = D().getByRole('button', { name: /^(Book|Add|Save)/ });
  if (await form.count().catch(() => 0)) await form.first().click();
  await page.locator('.toast').getByRole('button', { name: 'Open Calendar' }).click();
  const C = page.locator('.win', { has: page.locator('.cal-cell') }).last();
  await C.locator('.cal-cell').first().waitFor();
  const chosen = await C.locator('.cal-cell[tabindex="0"]').first().getAttribute('aria-label');
  const t = new Date(Date.now() + 86400000);
  const month = t.toLocaleDateString('en-GB', { month: 'long' });
  ok(new RegExp(`\\b${t.getDate()}\\b`).test(chosen ?? '') && (chosen ?? '').includes(month), `the calendar opened on ${chosen}, not tomorrow`);
});

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ':\n  ' + failures.join('\n  ') : ''}`);
process.exit(failures.length ? 1 : 0);
