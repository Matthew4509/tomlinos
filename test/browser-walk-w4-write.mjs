// Walk W4 (December 2026) of Write in a real Chrome: after Save as went through with its Save button, the next words
// typed went to the very start of the document, not where the caret was (W4-P1-1). Fails before its fix.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and out/ built.
//   node test/browser-walk-w4-write.mjs [http://127.0.0.1:3106] [screenshot folder]
import { ok, suite } from './lib/suite.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3106';
const PASS = 'walk-w4-write-passphrase-73';
const { step, launch, finish } = suite({ shots: process.argv[3] ?? null });
const { browser, page } = await launch({ viewport: { width: 1400, height: 900 }, locale: 'en-GB' });
page.setDefaultTimeout(10000);

const openApp = async label => {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
const W = () => page.locator('.win', { has: page.locator('.write') }).last();
const D = () => page.locator('.dialog').last();
const doc = () => W().locator('.wp-doc');
const docText = () => doc().evaluate(d => d.innerText.replace(/\n+/g, '/'));
const toastSeen = re => page.waitForFunction(s => [...document.querySelectorAll('.toast')].some(t => new RegExp(s).test(t.textContent)), re.source, { timeout: 8000 }).then(() => true, () => false);
async function closeAllWrite() {
  for (let i = 0; i < 10; i++) {
    const wins = page.locator('.win', { has: page.locator('.write') });
    if (!(await wins.count())) return;
    if (await page.locator('.dialog').count()) await page.keyboard.press('Escape');
    await wins.last().getByRole('button', { name: 'Close', exact: true }).first().click();
    const discard = page.locator('.dialog').getByRole('button', { name: 'Close without saving' });
    if (await discard.waitFor({ timeout: 1500 }).then(() => true, () => false)) await discard.click();
    await page.waitForTimeout(250);
  }
}
const newDoc = async () => {
  await closeAllWrite();
  await openApp('write');
  await doc().waitFor();
  await page.waitForFunction(() => ![...document.querySelectorAll('.write .wp-doc')].some(d => d.getAttribute('aria-busy') === 'true'));
  await doc().click();
};

await page.goto(BASE);
await step('set up a fresh desktop', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Walk Tester');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

const cases = [
  ['one typed line', async () => page.keyboard.type('AAA first words')],
  ['three typed lines, the caret in the middle one', async () => {
    for (const [i, line] of ['one', 'two', 'three'].entries()) {
      if (i) await page.keyboard.press('Enter');
      await page.keyboard.type(line);
    }
    await page.keyboard.press('ArrowUp');
  }],
];
for (const [i, [name, make]] of cases.entries()) {
  await step(`W4-P1-1: after Save as with its Save button (${name}), the next words typed go where the caret was`, async () => {
    await newDoc();
    await make();
    const before = await docText();
    // At once, as the walk found: Ctrl+Shift+S, the name filled in, Save clicked with the mouse.
    await page.keyboard.press('Control+Shift+S');
    await D().locator('input[aria-label="File name"]').fill(`walk-caret-${i}.docx`);
    await D().getByRole('button', { name: 'Save' }).click();
    ok(await toastSeen(/Saved/), 'the document was not saved');
    await page.waitForTimeout(800);
    await page.keyboard.type('ZZZ');
    const after = await docText();
    ok(!after.startsWith('ZZZ'), `the words went to the start: "${after}"`);
    const expected = i === 0 ? `${before}ZZZ` : 'one/twoZZZ/three';
    ok(after === expected, `"${after}" (wanted "${expected}")`);
  });
}

await finish(browser);
