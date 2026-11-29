// Drives CAD Draft's Basic and Advanced layouts in a real Chrome: a new window is Basic (no Layer menu, no layer
// items in Edit, no layer in the status bar, in List, in Information or in the output and print windows); View >
// Layout > Advanced shows them all and is kept for the next window; and a drawing that has layers of its own opens
// in Advanced by itself and says so, without changing the kept choice.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-cad-layout.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'cad-layout-passphrase-84';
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
    for (let i = 0; i < 3 && (await page.locator('.dialog').count()); i++) await page.keyboard.press('Escape').catch(() => {});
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
const D = () => page.locator('.dialog').last();
const titles = async () => W().locator('.cbar-title:not(.cbar-more):visible').allInnerTexts();
const shown = async () => (await W().locator('.cad-said:visible').allInnerTexts()).join(' ');
const statusText = async () => W().locator('.cad-status').innerText();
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
/** The labels of a menu from the bar, and of one of its submenus when named; the menus are closed again. */
async function menuLabels(top, sub) {
  await W().locator(`.cbar-title[data-menu="${top}"]`).click();
  await page.locator('.menu').first().waitFor();
  if (sub) await page.locator('.menu').first().locator('.menu-item', { has: page.locator('.menu-label', { hasText: new RegExp(`^${sub}$`) }) }).hover();
  const labels = await page.locator('.menu').nth(sub ? 1 : 0).locator('.menu-label').allInnerTexts();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  return labels;
}
async function layout(name) {
  await W().locator('.cbar-title[data-menu="View"]').click();
  await page.locator('.menu').first().locator('.menu-item', { has: page.locator('.menu-label', { hasText: /^Layout$/ }) }).hover();
  await page.locator('.menu').nth(1).locator('.menu-item', { has: page.locator('.menu-label', { hasText: new RegExp(`^${name}$`) }) }).click();
}
async function openCad() {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('cad draft');
  await page.locator('.start-menu [data-label="cad draft"]').first().click();
  await W().locator('.cad-canvas').waitFor();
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
const LAYER_EDITS = ['Move to a layer...', 'Delete a layer’s items...', 'Delete empty layers'];

await page.goto(BASE);
await step('set up a fresh desktop; CAD Draft opens in the Basic layout: no Layer menu, no layer in the status bar', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('CAD Layout');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await openCad();
  eq(await titles(), ['File', 'Edit', 'View', 'Geometry', 'CAD', 'Utils', 'Help'], 'menus');
  ok(!(await statusText()).includes('Layer'), 'no layer in the status bar: ' + (await statusText()));
});

await step('Basic: the Edit menu has no layer items, and List, Information, Output and Print do not speak of layers', async () => {
  const edit = await menuLabels('Edit');
  for (const l of LAYER_EDITS) ok(!edit.includes(l), `Edit has no “${l}”: ${edit.join(' | ')}`);
  const select = await menuLabels('Edit', 'Select');
  ok(!select.includes('By layer...') && !select.includes('By colour...'), 'Select has no By layer or By colour: ' + select.join(' | '));
  ok(select.includes('Invert the choice'), 'the rest of Select stays: ' + select.join(' | '));
  await cmd('line', '0,0', '100,0', '');
  const box = await W().locator('.cad-canvas').boundingBox();
  await W().locator('.cbar-title[data-menu="Utils"]').click();
  await page.locator('.menu').getByText('Information...', { exact: true }).click();
  const info = await D().innerText();
  ok(info.includes('Items: 1') && !/Layers?:/.test(info), 'Information: ' + info);
  await D().getByRole('button').first().click();
  // Output: no "Items on hidden layers".
  await W().getByRole('button', { name: 'Output a DXF for the CAM program (File > Output > CAD > DXF)' }).click();
  await D().waitFor();
  ok(!(await D().getByText('Items on hidden layers').isVisible()), 'the DXF window does not ask about hidden layers');
  await D().getByRole('button', { name: 'Cancel' }).click();
  // Print: "In colour", not "Each layer in its own colour".
  await page.keyboard.press('Control+p');
  await D().waitFor();
  const print = await D().innerText();
  ok(print.includes('In colour') && !print.includes('layer'), 'Print: ' + print.slice(0, 600));
  await D().getByRole('button', { name: 'Cancel' }).click();
  ok(box.width > 0, 'the drawing area is there');
});

await step('View > Layout > Advanced shows the Layer menu, the layer items and the status bar layer, and says so', async () => {
  eq(await menuLabels('View', 'Layout'), ['Basic', 'Advanced'], 'the two layouts');
  await layout('Advanced');
  eq(await titles(), ['File', 'Edit', 'View', 'Layer', 'Geometry', 'CAD', 'Utils', 'Help'], 'menus');
  ok((await statusText()).includes('Layer: Geometry'), 'the status bar names the layer: ' + (await statusText()));
  ok((await shown()).includes('Advanced layout'), 'it says so: ' + (await shown()));
  const edit = await menuLabels('Edit');
  for (const l of LAYER_EDITS) ok(edit.includes(l), `Edit has “${l}”`);
  ok((await menuLabels('Edit', 'Select')).includes('By layer...'), 'Select has By layer');
  await W().locator('.cbar-title[data-menu="Utils"]').click();
  await page.locator('.menu').getByText('Information...', { exact: true }).click();
  ok((await D().innerText()).includes('Layers: 4'), 'Information counts the layers');
  await D().getByRole('button').first().click();
});

await step('the choice is kept: the next window opens Advanced; Basic hides the layers again', async () => {
  await page.waitForTimeout(700);
  await closeAll();
  await openCad();
  ok((await titles()).includes('Layer'), 'still Advanced in a new window: ' + (await titles()).join(' '));
  await layout('Basic');
  ok(!(await titles()).includes('Layer'), 'Basic again: ' + (await titles()).join(' '));
  ok(!(await statusText()).includes('Layer'), 'no layer in the status bar');
  ok((await shown()).includes('Basic layout'), 'it says so: ' + (await shown()));
  await page.waitForTimeout(700);
});

await step('a drawing with layers of its own opens in Advanced by itself and says so; the kept choice stays Basic', async () => {
  // Made in Advanced: a layer added, then saved.
  await layout('Advanced');
  await W().locator('.cbar-title[data-menu="Layer"]').click();
  await page.locator('.menu').getByText('New layer...', { exact: true }).click();
  await D().locator('input').fill('Holes');
  await D().getByRole('button', { name: 'Make it' }).click();
  await cmd('circle', '50,50', '10');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+S');
  await D().locator('input[aria-label="File name"]').fill('layered.tcad');
  await D().getByRole('button', { name: 'Save' }).click();
  await W().locator('.win-bar', { hasText: 'layered.tcad' }).waitFor();
  await layout('Basic');
  await page.waitForTimeout(700);
  await closeAll();
  // A new window is Basic.
  await openCad();
  ok(!(await titles()).includes('Layer'), 'a new window is Basic: ' + (await titles()).join(' '));
  // Opening the layered drawing: Advanced, and told.
  await W().locator('.cbar-title[data-menu="File"]').click();
  await page.locator('.menu').getByText('Open...', { exact: true }).click();
  await D().locator('.pick-row', { hasText: 'layered.tcad' }).first().dblclick();
  await page.locator('.win .win-bar', { hasText: 'layered.tcad' }).waitFor();
  await page.waitForTimeout(400);
  ok((await titles()).includes('Layer'), 'the layered drawing shows the Layer menu: ' + (await titles()).join(' '));
  ok((await shown()).includes('This drawing has layers, switching to advanced layout'), 'it says why: ' + (await shown()));
  ok((await statusText()).includes('Layer: Holes'), 'its own layer is the current one: ' + (await statusText()));
  // The kept choice is still Basic.
  await closeAll();
  await openCad();
  ok(!(await titles()).includes('Layer'), 'the next new window is Basic again: ' + (await titles()).join(' '));
});

await step('no errors in the console', async () => {
  eq(problems.filter(p => !/status of 404/.test(p)), [], 'console');
});

console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
// On Windows, closing the browser can hang after a page reload: wait 5 seconds at most.
await Promise.race([browser.close().catch(() => {}), new Promise(done => setTimeout(done, 5000))]);
process.exit(failures.length ? 1 : 0);
