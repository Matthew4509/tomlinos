// Gap 7 in CAD Draft, in a real Chrome: Stretch with a dragged box; Edit > Properties (a line's length, a colour of
// its own, undone); Cut, Copy and Paste within a drawing and into a second CAD Draft window (its layer and colour
// kept); a solid fill and a hatch inside areas (an island left empty); the hatches written to a DXF 2000 and opened
// again; the menus and help true to it; and no errors in the console.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-gap7-cad.mjs [http://127.0.0.1:3043]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'cad-gap7-passphrase-77';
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
const said = async (n = 3) => (await W().locator('.cad-said').allInnerTexts()).slice(-n).join(' | ');
const xy = async () => {
  const [x, y] = await W().locator('.cad-xy').allInnerTexts();
  return [Number(x.slice(2)), Number(y.slice(2))];
};
async function openCad() {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('cad draft');
  await page.locator('.start-menu [data-label="cad draft"]').first().click();
  await canvas().waitFor();
  await W().getByRole('button', { name: 'Maximise' }).click();
  await page.waitForTimeout(300);
}
async function menu(top, ...path) {
  await W().getByRole('menuitem', { name: top, exact: true }).click();
  for (const [i, label] of path.entries()) {
    const it = page.locator('.menu').nth(i).locator('.menu-item', { has: page.locator('.menu-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
    if (i < path.length - 1) await it.hover();
    else await it.click();
  }
}
/** Where a drawing point is on the screen (worked out from the X and Y shown at two places, with the snaps off). */
async function mapper() {
  const box = await canvas().boundingBox();
  await cmd('line');
  await page.keyboard.press('F3');
  const a = { x: box.x + 200, y: box.y + 150 };
  const b = { x: box.x + 600, y: box.y + 450 };
  await page.mouse.move(a.x, a.y);
  const wa = await xy();
  await page.mouse.move(b.x, b.y);
  const wb = await xy();
  await page.keyboard.press('F3');
  await page.keyboard.press('Escape');
  const kx = (b.x - a.x) / (wb[0] - wa[0]);
  const ky = (b.y - a.y) / (wb[1] - wa[1]);
  return (x, y) => ({ x: a.x + (x - wa[0]) * kx, y: a.y + (y - wa[1]) * ky });
}
/** List an item: the words Utils > List gives for the item at that drawing point. */
async function list(at, x, y) {
  await cmd('list');
  const p = at(x, y);
  await page.mouse.click(p.x, p.y);
  const t = await D().innerText();
  await D().getByRole('button').first().click();
  await page.keyboard.press('Escape');
  return t;
}
async function items() {
  await W().getByRole('button', { name: 'Information about the drawing' }).click();
  const t = await D().innerText();
  await D().getByRole('button').first().click();
  return t;
}

await page.goto(BASE);
await step('set up a fresh desktop and open CAD Draft', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('CAD Gap Seven');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await openCad();
});

let at;
await step('the menus: Edit has Cut, Copy, Paste, Paste in the same place, Properties and Stretch; the Copy tool is named apart; Geometry has Hatch', async () => {
  await W().getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const labels = await page.locator('.menu').first().locator('.menu-label').allInnerTexts();
  for (const l of ['Cut', 'Copy', 'Paste', 'Paste in the same place', 'Properties...', 'Copy to a new place', 'Stretch']) ok(labels.includes(l), `Edit lists ${l}: ${labels.join(', ')}`);
  await page.keyboard.press('Escape');
  await W().getByRole('menuitem', { name: 'Geometry', exact: true }).click();
  ok((await page.locator('.menu').first().locator('.menu-label').allInnerTexts()).includes('Hatch or solid fill'), 'Geometry lists the hatch');
  await page.keyboard.press('Escape');
  for (const name of ['Cut the chosen items', 'Paste: click where it goes', 'Stretch', 'Hatch or solid fill']) ok(await W().getByRole('button', { name, exact: true }).count(), `a toolbar button: ${name}`);
});

await step('Stretch: a box dragged across the right-hand end of a rectangle, a base point and @30,0 pull it out to 130 wide', async () => {
  await cmd('rect', '0,0', '100,50', '');
  await cmd('line', '0,100', '50,100', '');
  await W().getByRole('button', { name: 'Zoom fit: the whole drawing' }).click();
  at = await mapper();
  await cmd('stretch');
  ok((await said(1)).includes('Stretch'), 'the tool started: ' + (await said(1)));
  // Dragged from right to left, but a Stretch box is always a crossing box.
  const a = at(115, 70);
  const b = at(85, -10);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  ok((await said(2)).includes('1 item with ends inside the box'), 'only the rectangle: ' + (await said(2)));
  await cmd('100,0', '@30,0');
  ok((await said(2)).includes('Stretched 1 item'), 'said: ' + (await said(2)));
  const t = await list(at, 130, 25);
  ok(t.includes('Length 360'), 'now 130 x 50 (360 round): ' + t);
  ok((await list(at, 25, 100)).includes('Length 50'), 'the line outside the box stayed');
});

await step('Properties: a line\'s length typed in and a colour of its own given; Undo takes the change back', async () => {
  const p = at(25, 100);
  await page.mouse.click(p.x, p.y);
  await menu('Edit', 'Properties...');
  await D().locator('input[aria-label^="Length"]').waitFor();
  eq(await D().locator('input[aria-label^="Length"]').inputValue(), '50', 'its length now');
  await D().locator('input[aria-label^="Length"]').fill('80');
  await D().locator('select[aria-label="Colour"]').selectOption({ label: 'Red' });
  await D().getByRole('button', { name: 'OK' }).click();
  ok((await said(1)).includes('Line changed'), 'said: ' + (await said(1)));
  const t = await list(at, 60, 100);
  ok(t.includes('Length 80') && /colour: Red/i.test(t), 'longer, and red: ' + t);
  await page.keyboard.press('Control+z');
  ok((await list(at, 25, 100)).includes('Length 50'), 'Undo: as it was');
  await page.keyboard.press('Control+y');
});

await step('Copy and Paste in one drawing: Ctrl+C, Ctrl+V asks where (@0,-20 from where it was); Paste in the same place; Cut and Undo', async () => {
  await page.keyboard.press('Escape');
  const p = at(60, 100);
  await page.mouse.click(p.x, p.y);
  await canvas().focus();
  await page.keyboard.press('Control+c');
  ok((await said(1)).includes('1 item copied'), 'said: ' + (await said(1)));
  await page.keyboard.press('Control+v');
  ok((await said(1)).includes('Paste'), 'the paste asks where: ' + (await said(1)));
  await cmd('@0,-20');
  ok((await said(1)).includes('Pasted 1 item'), 'said: ' + (await said(1)));
  const t = await list(at, 60, 80);
  ok(t.includes('Length 80') && /colour: Red/i.test(t), 'a copy 20 below, still 80 long and red: ' + t);
  await canvas().focus();
  await page.keyboard.press('Control+Shift+v');
  ok((await items()).includes('Items: 4'), 'Paste in the same place: one more');
  await page.keyboard.press('Control+x');
  ok((await said(1)).includes('1 item cut'), 'cut: ' + (await said(1)));
  ok((await items()).includes('Items: 3'), 'cut takes it out');
  await page.keyboard.press('Control+z');
  ok((await items()).includes('Items: 4'), 'Undo puts it back');
});

await step('Paste into a second CAD Draft window: the item keeps its layer (made there) and its colour', async () => {
  // A layer of its own, from the Advanced layout.
  await menu('View', 'Layout', 'Advanced');
  await W().getByRole('menuitem', { name: 'Layer', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  const p = at(130, 25);
  await page.mouse.click(p.x, p.y);
  await W().getByRole('menuitem', { name: 'Layer', exact: true }).click();
  await page.locator('.menu').first().getByText('New layer...', { exact: true }).click();
  await D().locator('input').first().fill('Cut outs');
  await D().getByRole('button', { name: 'Make it' }).click();
  await menu('Edit', 'Move to a layer...');
  await D().locator('select[aria-label="Layer"]').selectOption('Cut outs');
  await D().getByRole('button', { name: 'Move them' }).click();
  await page.mouse.click(p.x, p.y);
  await canvas().focus();
  await page.keyboard.press('Control+c');
  await openCad();
  ok((await page.locator('.win', { has: page.locator('.cad') }).count()) === 2, 'two CAD Draft windows');
  await canvas().focus();
  await page.keyboard.press('Control+v');
  await cmd('0,0');
  ok((await said(1)).includes('Pasted 1 item') && (await said(1)).includes('Cut outs'), 'with its layer: ' + (await said(1)));
  await W().getByRole('menuitem', { name: 'Layer', exact: true }).click();
  const layers = await page.locator('.menu').first().locator('.menu-label').allInnerTexts();
  await page.keyboard.press('Escape');
  ok(layers.some(l => /^Cut outs \(1 item/.test(l)), 'the layer was made with the item on it: ' + layers.join(', '));
  ok((await items()).includes('Items: 1'), 'one item here');
});

await step('Hatch: a solid fill inside a rectangle, then lines inside one with a circle in it (the circle left empty)', async () => {
  await canvas().focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await cmd('rect', '0,0', '100,60', '');
  await cmd('rect', '200,0', '300,60', '');
  await cmd('circle', '250,30', '10');
  await page.keyboard.press('Escape');
  await W().getByRole('button', { name: 'Zoom fit: the whole drawing' }).click();
  at = await mapper();
  await menu('Geometry', 'Hatch or solid fill');
  await D().locator('select[aria-label="Pattern"]').selectOption('solid');
  ok(!(await D().locator('input[aria-label^="Angle"]').isVisible()), 'a solid fill asks no angle');
  await D().getByRole('button', { name: 'OK' }).click();
  let p = at(20, 40);
  await page.mouse.click(p.x, p.y);
  ok((await said(1)).includes('Filled with solid fill'), 'said: ' + (await said(1)));
  await W().locator('.cad-done').click();
  await W().getByRole('button', { name: 'Hatch or solid fill', exact: true }).click();
  await D().locator('select[aria-label="Pattern"]').selectOption('lines');
  await D().locator('input[aria-label^="Angle"]').fill('45');
  await D().locator('input[aria-label^="Scale"]').fill('2');
  await D().getByRole('button', { name: 'OK' }).click();
  p = at(210, 50);
  await page.mouse.click(p.x, p.y);
  ok((await said(1)).includes('1 island inside left empty'), 'the circle is an island: ' + (await said(1)));
  p = at(150, 30);
  await page.mouse.click(p.x, p.y);
  ok((await said(1)).includes('no closed boundary'), 'between the two: ' + (await said(1)));
  await W().locator('.cad-done').click();
  ok((await items()).includes('2 hatches'), 'two hatches: ' + (await items()));
  // A click inside the fill picks the hatch; its properties are its pattern, angle and scale.
  p = at(220, 15);
  await page.mouse.click(p.x, p.y);
  await menu('Edit', 'Properties...');
  eq(await D().locator('select[aria-label="Pattern"]').inputValue(), 'lines', 'its pattern');
  eq(await D().locator('input[aria-label^="Scale"]').inputValue(), '2', 'its scale');
  await D().locator('select[aria-label="Pattern"]').selectOption('cross');
  await D().getByRole('button', { name: 'OK' }).click();
  ok((await said(1)).includes('Hatch changed'), 'said: ' + (await said(1)));
});

await step('the hatches go into a DXF 2000 and come back as hatches', async () => {
  await menu('File', 'Output', 'CAD', 'DXF or SVG...');
  await D().locator('select[aria-label="Write as"]').selectOption('2000');
  await D().getByRole('button', { name: 'Choose where...' }).click();
  await D().locator('input[aria-label="File name"]').fill('gap7-hatches.dxf');
  await D().getByRole('button', { name: 'Save' }).click();
  await page.locator('.toast', { hasText: 'gap7-hatches.dxf' }).first().waitFor();
  ok((await said(6)).includes('Hatches are written as hatches'), 'the notes: ' + (await said(6)));
  await menu('File', 'Open...');
  await D().locator('.pick-row', { hasText: 'gap7-hatches.dxf' }).first().dblclick();
  await page.locator('.win .win-bar', { hasText: 'gap7-hatches.dxf' }).waitFor();
  ok((await said(8)).includes('2 hatches'), 'read back: ' + (await said(8)));
});

await step('Help says what the new tools do', async () => {
  await menu('Help', 'What CAD Draft does');
  const t = await D().innerText();
  for (const w of ['Stretch: drag a box', 'Cut, Copy and Paste', 'Properties (Edit > Properties', 'Hatch (Geometry > Hatch or solid fill)']) ok(t.includes(w), `help: ${w}`);
  await D().getByRole('button').first().click();
});

await step('no errors in the console', async () => {
  eq(problems.filter(p => !/status of 404/.test(p)), [], 'console');
});

console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
await Promise.race([browser.close().catch(() => {}), new Promise(done => setTimeout(done, 5000))]);
process.exit(failures.length ? 1 : 0);
