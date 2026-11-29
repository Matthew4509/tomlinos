// Drives CAD Draft's workpiece in a real Chrome: CAD > Workpiece > New sets one from 0,0 and keeps it as a preset; zoom fit shows all of it; it
// cannot be panned out of sight; items reaching outside it are counted in the status bar; it is kept in the drawing
// and changes with the units; a new window starts on the last one set; and it can be taken off again.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-cad-workpiece.mjs [http://127.0.0.1:3043] [screenshot folder]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'cad-workpiece-passphrase-95';
let passed = 0;
const failures = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-GB' });
const page = await context.newPage();
page.setDefaultTimeout(10000);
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
const D = () => page.locator('.dialog').last();
const canvas = () => W().locator('.cad-canvas');
const outside = () => W().locator('.cad-outside');
const shown = async () => (await W().locator('.cad-said:visible').allInnerTexts()).join(' ');
async function cmd(...entries) {
  for (const e of entries) {
    if (e === '' && (await W().locator('.cad-done').isVisible())) {
      await W().locator('.cad-done').click();
      continue;
    }
    const box = W().locator('.cad-command-line input:visible').first();
    await box.fill(e);
    await box.press('Enter');
  }
}
const xy = async () => {
  const [x, y] = await W().locator('.cad-xy').allInnerTexts();
  return [Number(x.slice(2)), Number(y.slice(2))];
};
/** The drawing point at the middle of the drawing area (read from the status bar, snaps off). */
async function middle() {
  const b = await canvas().boundingBox();
  await page.keyboard.press('F3');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  const p = await xy();
  await page.keyboard.press('F3');
  return p;
}
async function menu(top, item) {
  await W().locator(`.cbar-title[data-menu="${top}"]`).click();
  await page.locator('.menu').first().getByText(item, { exact: true }).click();
}
async function openCad() {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('cad draft');
  await page.locator('.start-menu [data-label="cad draft"]').first().click();
  await canvas().waitFor();
  await W().getByRole('button', { name: 'Maximise' }).click();
  await page.waitForTimeout(300);
}
async function closeAll() {
  for (let i = 0; i < 6; i++) {
    const wins = page.locator('.win', { has: page.locator('.cad') });
    if (!(await wins.count())) return;
    await wins.last().getByRole('button', { name: 'Close', exact: true }).first().click();
    const discard = page.locator('.dialog').getByRole('button', { name: 'Close without saving' });
    if (await discard.waitFor({ timeout: 1500 }).then(() => true, () => false)) await discard.click();
    await page.waitForTimeout(200);
  }
}

/** CAD > Workpiece, and the labels of its submenu (closed again). */
async function workpieceMenu() {
  await W().locator('.cbar-title[data-menu="CAD"]').click();
  await page.locator('.menu').first().locator('.menu-item', { has: page.locator('.menu-label', { hasText: /^Workpiece$/ }) }).hover();
  return page.locator('.menu').nth(1);
}
async function workpieceLabels() {
  const labels = await (await workpieceMenu()).locator('.menu-label').allInnerTexts();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  return labels;
}
const row = (sub, name) => sub.locator('.menu-item', { has: page.locator('.menu-label', { hasText: new RegExp(`^${name}$`) }) });
async function workpieceDo(name) {
  await row(await workpieceMenu(), name).click();
}
async function editPreset(name) {
  await row(await workpieceMenu(), name).locator('.menu-edit').click();
  await D().locator('.dialog-title', { hasText: 'Change the workpiece preset' }).waitFor();
}
const sizes = async () => [await D().locator('input[aria-label^="Width"]').inputValue(), await D().locator('input[aria-label^="Height"]').inputValue()];

await page.goto(BASE);
await step('set up a fresh desktop; CAD > Workpiece has New and No workpiece, and no presets yet', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('CAD Workpiece');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await openCad();
  eq(await workpieceLabels(), ['New...', 'No workpiece'], 'the Workpiece menu');
  ok(!(await outside().isVisible()), 'no count');
});

await step('New: a 1000 x 500 workpiece named Preset 1000 x 500; zoom fit shows all of it, centred', async () => {
  await workpieceDo('New...');
  await D().locator('.dialog-title', { hasText: 'New workpiece' }).waitFor();
  await D().locator('input[aria-label^="Width"]').fill('1000');
  await D().locator('input[aria-label^="Height"]').fill('500');
  eq(await D().getByLabel('Name (optional)').getAttribute('placeholder'), 'Preset 1000 x 500', 'the name it gets when none is typed');
  await D().getByRole('button', { name: 'OK' }).click();
  await W().locator('.cad-said:visible', { hasText: 'Workpiece 1000 x 500 mm, from 0,0 (Preset 1000 x 500).' }).waitFor();
  const [x, y] = await middle();
  ok(Math.abs(x - 500) < 60 && Math.abs(y - 250) < 60, `the middle of the window is the middle of the workpiece: ${x}, ${y}`);
  eq(await workpieceLabels(), ['New...', 'Preset 1000 x 500', 'No workpiece'], 'the preset is in the menu');
});

await step('the preset row: its size at the right, ticked, and a pencil at the far right', async () => {
  const sub = await workpieceMenu();
  const r = row(sub, 'Preset 1000 x 500');
  eq(await r.locator('.menu-hint').innerText(), '1000 x 500 mm', 'its size');
  eq(await r.getAttribute('aria-checked'), 'true', 'ticked: the drawing is on it');
  const pen = r.locator('.menu-edit');
  eq(await pen.getAttribute('aria-label'), 'Change Preset 1000 x 500', 'the pencil');
  const rb = await r.boundingBox();
  const pb = await pen.boundingBox();
  ok(pb.x + pb.width >= rb.x + rb.width - 12, 'the pencil is at the right-hand end');
  await shot('cad-workpiece-menu');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

await step('items reaching outside are counted; inside ones are not', async () => {
  await cmd('rect', '0,0', '400,200', '');
  ok(!(await outside().isVisible()), 'a rectangle on it is inside');
  await cmd('line', '900,100', '1100,100', '');
  await cmd('circle', '20,20', '30');
  await page.keyboard.press('Escape');
  await outside().waitFor();
  eq(await outside().innerText(), '2 outside the workpiece', 'the count');
  await shot('cad-workpiece');
  await canvas().focus();
  await page.keyboard.press('Control+z');
  eq(await outside().innerText(), '1 outside the workpiece', 'after Undo');
});

await step('the workpiece cannot be panned out of sight', async () => {
  const b = await canvas().boundingBox();
  await menu('View', 'Pan');
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(b.x + 100, b.y + 100);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 50, b.y + b.height - 50, { steps: 6 });
    await page.mouse.up();
  }
  await page.keyboard.press('Escape');
  const [x, y] = await middle();
  ok(x >= -1 && x <= 1001 && y >= -1 && y <= 501, `the middle of the window stays on the workpiece: ${x}, ${y}`);
  await W().getByRole('button', { name: 'Zoom fit: the whole drawing' }).click();
});

await step('saved with the drawing, and opened again with it', async () => {
  await page.keyboard.press('Control+Shift+S');
  await D().locator('input[aria-label="File name"]').fill('panel.tcad');
  await D().getByRole('button', { name: 'Save' }).click();
  await W().locator('.win-bar', { hasText: 'panel.tcad' }).waitFor();
  await page.waitForTimeout(600);
  await closeAll();
  await openCad();
  await menu('File', 'Open...');
  await D().locator('.pick-row', { hasText: 'panel.tcad' }).first().dblclick();
  await page.locator('.win .win-bar', { hasText: 'panel.tcad' }).waitFor();
  await page.waitForTimeout(400);
  eq(await outside().innerText(), '1 outside the workpiece', 'the count after opening');
});

await step('changing the units changes the workpiece with the drawing; the preset shows in inches', async () => {
  await W().locator('.cad-status').getByRole('button', { name: 'mm', exact: true }).click();
  await D().getByLabel('Inches').check();
  await D().getByRole('button', { name: 'OK' }).click();
  eq(await outside().innerText(), '1 outside the workpiece', 'the same item is outside');
  const r = row(await workpieceMenu(), 'Preset 1000 x 500');
  eq(await r.locator('.menu-hint').innerText(), '39.3701 x 19.685 in', 'the preset in inches');
  eq(await r.getAttribute('aria-checked'), 'true', 'still ticked');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

await step('a new window starts on the last workpiece used', async () => {
  await closeAll();
  await openCad();
  const r = row(await workpieceMenu(), 'Preset 1000 x 500');
  eq(await r.getAttribute('aria-checked'), 'true', 'on the preset');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

await step('a second preset by Fit round the drawing, named; choosing a preset puts the drawing on it', async () => {
  await cmd('line', '0,0', '1500.2,750', '');
  eq(await outside().innerText(), '1 outside the workpiece', 'the long line is outside');
  await workpieceDo('New...');
  await D().getByRole('button', { name: 'Fit round the drawing' }).click();
  eq(await sizes(), ['1501', '750'], 'fitted');
  await D().getByLabel('Name (optional)').fill('Big table');
  await D().getByRole('button', { name: 'OK' }).click();
  ok(!(await outside().isVisible()), 'nothing outside the fitted workpiece');
  eq(await workpieceLabels(), ['New...', 'Preset 1000 x 500', 'Big table', 'No workpiece'], 'in order, the new one last');
  await workpieceDo('Preset 1000 x 500');
  await W().locator('.cad-said:visible', { hasText: '(Preset 1000 x 500)' }).waitFor();
  eq(await outside().innerText(), '1 outside the workpiece', 'back on the small one');
});

await step('the pencil opens the same window filled in; a change follows into the drawing on it', async () => {
  await editPreset('Preset 1000 x 500');
  eq(await D().getByLabel('Name (optional)').inputValue(), 'Preset 1000 x 500', 'its name');
  eq(await sizes(), ['1000', '500'], 'its size');
  await D().getByLabel('Name (optional)').fill('Table A');
  await D().locator('input[aria-label^="Width"]').fill('1600');
  await D().locator('input[aria-label^="Height"]').fill('800');
  await D().getByRole('button', { name: 'OK' }).click();
  await W().locator('.cad-said:visible', { hasText: 'Workpiece 1600 x 800 mm, from 0,0 (Table A).' }).waitFor();
  ok(!(await outside().isVisible()), 'everything fits the bigger table');
  eq(await workpieceLabels(), ['New...', 'Table A', 'Big table', 'No workpiece'], 'renamed in its place');
});

await step('F2 on a preset row opens it to change; Delete this preset takes it off the menu', async () => {
  const sub = await workpieceMenu();
  await row(sub, 'Big table').hover();
  await page.keyboard.press('F2');
  await D().locator('.dialog-title', { hasText: 'Change the workpiece preset' }).waitFor();
  eq(await D().getByLabel('Name (optional)').inputValue(), 'Big table', 'F2 opened the row under the pointer');
  await D().getByText('Delete this preset').click();
  await D().getByRole('button', { name: 'OK' }).click();
  eq(await workpieceLabels(), ['New...', 'Table A', 'No workpiece'], 'deleted');
});

await step('No workpiece takes it off the drawing', async () => {
  await workpieceDo('No workpiece');
  await W().locator('.cad-said:visible', { hasText: 'No workpiece.' }).waitFor();
  ok(!(await outside().isVisible()), 'no count without a workpiece');
  eq(await row(await workpieceMenu(), 'No workpiece').getAttribute('aria-checked'), 'true', 'ticked');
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
