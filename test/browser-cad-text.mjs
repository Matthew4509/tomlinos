// Drives CAD Draft's one Text window in a real Chrome: one Text button (no separate arc, box or warp buttons), the
// words on the left and a preview on the right that follows what is typed and chosen; text put on a point, on a line
// (left end, middle, right end), round a circle (outside or inside, upside down, bent) and in a dragged box; and
// Change text (double-click) opening the same window filled in.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-cad-text.mjs [http://127.0.0.1:3043] [screenshot folder]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3043';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'cad-text-passphrase-73';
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
const prompt = async () => W().locator('.cad-prompt').innerText();
/** Where a drawing point is on the screen (from the X and Y the status bar shows at two places, snaps off). */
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
/** What List says about the item at a drawing point. */
async function listAt(at, x, y) {
  await cmd('list');
  const p = at(x, y);
  await page.mouse.click(p.x, p.y);
  const text = await D().innerText();
  await D().getByRole('button').first().click();
  await page.keyboard.press('Escape');
  return text;
}
const openText = async () => {
  await W().locator('.cbar-tool[aria-label="Text"]').click();
  await D().locator('textarea').waitFor();
};
const picture = async () => D().locator('.cad-text-side canvas').evaluate(c => c.toDataURL());
/** How many pixels of the preview are inked (not white). */
const inked = async () => D().locator('.cad-text-side canvas').evaluate(c => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 200 || d[i + 1] < 200 || d[i + 2] < 200) n++;
  return n;
});

await page.goto(BASE);
await step('set up a fresh desktop and open CAD Draft with a line and a circle', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('CAD Text');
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
  await canvas().waitFor();
  await W().getByRole('button', { name: 'Maximise' }).click();
  await page.waitForTimeout(300);
  await cmd('line', '0,0', '400,0', '');
  await cmd('circle', '200,250', '100');
  await page.keyboard.press('Escape');
  await cmd('rect', '-100,-150', '500,450', '');
  await W().getByRole('button', { name: 'Zoom fit: the whole drawing' }).click();
});

await step('one Text button: no separate buttons for arc text, text boxes or warp', async () => {
  const names = await W().locator('.cbar-tool').evaluateAll(els => els.map(e => e.getAttribute('aria-label')));
  ok(names.includes('Text'), 'the Text button: ' + names.join(' | '));
  for (const gone of ['Text round an arc', 'Text box (words fill a box you drag)', 'Warp text...']) ok(!names.includes(gone), gone + ' is gone');
  ok(names.includes('Change text or a dimension'), 'Change text stays');
});

await step('the Text window: words on the left, a preview on the right that follows them', async () => {
  await openText();
  eq(await D().locator('.dialog-title').innerText(), 'Text', 'the window');
  const words = await D().locator('textarea').boundingBox();
  const view = await D().locator('.cad-text-side canvas').boundingBox();
  ok(view.x >= words.x + words.width - 2, `the preview is to the right of the words (${Math.round(view.x)} against ${Math.round(words.x + words.width)})`);
  const before = await picture();
  await D().locator('textarea').fill('HELLO');
  const typed = await picture();
  ok(typed !== before, 'the preview follows the typing');
  const flat = await inked();
  // Sits on a point: an angle is asked; no Wrap.
  ok(await D().getByLabel('Angle (degrees, anticlockwise)').isVisible(), 'the angle is asked for a point');
  ok(!(await D().getByLabel('Wrap').isVisible()), 'Wrap is only for a circle');
  eq(await D().getByLabel('Position from').locator('option').allInnerTexts(), ['Left end at the point', 'Middle at the point', 'Right end at the point'], 'position from');
  // A warp shows in the preview, and its strength can be slid.
  await D().getByLabel('Warp').selectOption('arch');
  const arched = await picture();
  ok(arched !== typed, 'the warp shows');
  await D().getByLabel('Strength').fill('100');
  ok((await picture()) !== arched, 'the strength shows');
  await D().getByLabel('Warp').selectOption('none');
  eq(await picture(), typed, 'no warp is the plain words again');
  // Upside down shows.
  await D().getByText('Upside down').click();
  ok((await picture()) !== typed, 'upside down shows');
  await D().getByText('Upside down').click();
  // Round a circle: Wrap appears, the angle goes, the positions are worded for a circle.
  await D().getByLabel('Sits on').selectOption('circle');
  ok(await D().getByLabel('Wrap').isVisible(), 'Wrap is asked for a circle');
  ok(!(await D().getByLabel('Angle (degrees, anticlockwise)').isVisible()), 'no angle on a circle');
  const round = await picture();
  ok(round !== typed, 'the circle shows');
  await D().getByLabel('Wrap').selectOption('in');
  ok((await picture()) !== round, 'inside shows');
  await shot('cad-text-window');
  // In a box: the box gives the height.
  await D().getByLabel('Sits on').selectOption('box');
  ok(!(await D().locator('input[aria-label^="Height of the capitals"]').isVisible()), 'a box gives its own height');
  ok(flat > 50, 'the words were drawn in the preview: ' + flat);
  await D().getByRole('button', { name: 'Cancel' }).click();
  eq(await W().locator('.cad-input').isVisible(), true, 'Cancel ends the tool');
});

let at;
await step('text on a point: OK, then a click puts it there', async () => {
  at = await mapper();
  await openText();
  await D().locator('textarea').fill('ON A POINT');
  await D().getByRole('button', { name: 'OK' }).click();
  ok((await prompt()).includes('Where the text goes'), 'it asks where: ' + (await prompt()));
  await cmd('0,-100');
  const said = await listAt(at, 5, -98);
  ok(said.includes('ON A POINT') && said.includes('lined up on its left end'), said);
});

await step('text on a line: the middle of the line, upside down under it', async () => {
  await openText();
  await D().locator('textarea').fill('ON A LINE');
  await D().getByLabel('Sits on').selectOption('line');
  eq(await D().getByLabel('Position from').locator('option').allInnerTexts(), ['Left end of the line', 'Middle of the line', 'Right end of the line'], 'position from');
  await D().getByLabel('Position from').selectOption('centre');
  await D().getByText('Upside down').click();
  await D().getByRole('button', { name: 'OK' }).click();
  ok((await prompt()).includes('Pick the line'), 'it asks for the line: ' + (await prompt()));
  const p = at(60, 0);
  await page.mouse.click(p.x, p.y);
  eq(await W().locator('.cad-input').isVisible(), true, 'the text is made at once');
  const said = await listAt(at, 200, -3);
  ok(said.includes('ON A LINE') && said.includes('At 200, 0') && said.includes('turned 180°') && said.includes('on its middle'), said);
});

await step('text round a circle: inside, bent, placed where the circle is clicked', async () => {
  await openText();
  await D().locator('textarea').fill('ROUND');
  await D().getByLabel('Sits on').selectOption('circle');
  await D().getByLabel('Wrap').selectOption('in');
  await D().getByLabel('Position from').selectOption('centre');
  await D().getByLabel('Warp').selectOption('wave');
  await D().getByRole('button', { name: 'OK' }).click();
  ok((await prompt()).includes('Pick the arc or circle'), 'it asks for the circle: ' + (await prompt()));
  let p = at(300, 250);
  await page.mouse.click(p.x, p.y);
  ok((await prompt()).includes('Click where on the circle'), 'a whole circle is clicked: ' + (await prompt()));
  await cmd('200,400');
  const said = await listAt(at, 200, 345);
  ok(said.includes('ROUND') && said.includes('round a circle of radius 100') && said.includes('inside it, reading clockwise') && said.includes('bent: Wave'), said);
  await shot('cad-text-drawn');
});

await step('Change text (double-click): the same window, filled in; outside and upside down from there', async () => {
  const p = at(200, 345);
  await page.mouse.dblclick(p.x, p.y);
  await D().locator('textarea').waitFor();
  eq(await D().locator('.dialog-title').innerText(), 'Change text', 'the window');
  eq(await D().locator('textarea').inputValue(), 'ROUND', 'the words');
  eq(await D().getByLabel('Sits on').inputValue(), 'circle', 'what it sits on');
  ok(await D().getByLabel('Sits on').isDisabled(), 'what it sits on stays');
  eq(await D().getByLabel('Wrap').inputValue(), 'in', 'inside');
  eq(await D().getByLabel('Warp').inputValue(), 'wave', 'its warp');
  ok((await inked()) > 50, 'the preview shows it');
  await D().locator('textarea').fill('AROUND');
  await D().getByLabel('Wrap').selectOption('out');
  await D().getByLabel('Warp').selectOption('none');
  await D().getByRole('button', { name: 'OK' }).click();
  const said = await listAt(at, 200, 355);
  ok(said.includes('AROUND') && said.includes('outside it, reading clockwise') && !said.includes('bent'), said);
});

await step('text in a box: drag the box, the words fill it and its handles show', async () => {
  await openText();
  await D().locator('textarea').fill('BOXED');
  await D().getByLabel('Sits on').selectOption('box');
  await D().getByLabel('Warp').selectOption('bulge');
  await D().getByRole('button', { name: 'OK' }).click();
  ok((await prompt()).includes('First corner of the box'), 'it asks for the box: ' + (await prompt()));
  await cmd('0,-140', '300,-110');
  ok((await W().locator('.cad-msg').innerText()).includes('1 chosen'), 'the new box is chosen');
  await page.keyboard.press('Escape');
  const said = await listAt(at, 150, -125);
  ok(said.includes('BOXED') && said.includes('in a box 300 x 30') && said.includes('bent: Bulge'), said);
});

await step('the old typed words still work: tb opens the Text window, warp asks for a text to change', async () => {
  await cmd('tb');
  await D().locator('textarea').waitFor();
  eq(await D().locator('.dialog-title').innerText(), 'Text', 'tb');
  await D().getByRole('button', { name: 'Cancel' }).click();
  await cmd('warp');
  ok((await prompt()).includes('Pick the text or dimension to change'), 'warp: ' + (await prompt()));
  await page.keyboard.press('Escape');
});

await step('no errors in the console', async () => {
  eq(problems.filter(p => !/status of 404/.test(p)), [], 'console');
});

console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
// On Windows, closing the browser can hang after a page reload: wait 5 seconds at most.
await Promise.race([browser.close().catch(() => {}), new Promise(done => setTimeout(done, 5000))]);
process.exit(failures.length ? 1 : 0);
