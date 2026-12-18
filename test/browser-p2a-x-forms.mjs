// Forms while their save is held on its way, in a real Chrome: Contacts, the Calendar's event form and My Projects' edit
// form take no typing until the save is done (it used to be wiped by the redraw after the save), and the Panel's pad
// does not replace typing done while a pad was being read. The store's writes (or reads, for the pad) are held by
// routing them through a gate this script opens. The logic halves are in test/p2a-x-forms.test.ts.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-p2a-x-forms.mjs [http://127.0.0.1:3118] [screenshot folder]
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
  await gate.open();
  await closeAll().catch(() => {});
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const D = () => page.locator('.dialog');

/** Holds the store's requests of one method (POST: saves; GET: reads) until open() is called. */
const gate = (() => {
  let method = '';
  let waiting = [];
  return {
    hold(m) {
      method = m;
    },
    get held() {
      return waiting.length;
    },
    async open() {
      method = '';
      const go = waiting;
      waiting = [];
      for (const g of go) g();
      await page.waitForTimeout(200);
    },
    async route(route) {
      const r = route.request();
      if (method && r.method() === method && r.headers()['x-desktop-store']) await new Promise(go => waiting.push(go));
      await route.continue().catch(() => undefined);
    },
  };
})();
await page.route('**/*', route => gate.route(route));
async function heldSoon() {
  for (let i = 0; i < 100 && !gate.held; i++) await page.waitForTimeout(50);
  ok(gate.held > 0, 'no save was held');
}

async function closeAll() {
  for (let i = 0; i < 40; i++) {
    if (await D().count()) {
      await D().getByRole('button', { name: /without saving|Do not save|Discard|Leave them|Cancel|Close anyway|OK/ }).first().click().catch(() => D().getByRole('button').last().click());
      continue;
    }
    const wins = page.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click();
    await page.waitForTimeout(80);
  }
  throw new Error('windows would not close');
}
async function openApp(label) {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
}
/** Types into a box (it must be the focused one) and returns what the box holds after. */
async function typeInto(box, words) {
  await box.focus();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
  return box.inputValue();
}

console.log('Forms held mid-save, against ' + BASE);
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

await step('Contacts: typing in the form while Save is on its way is not taken, so nothing is wiped by the redraw', async () => {
  await openApp('contacts');
  const w = page.locator('.win', { has: page.locator('.contacts-app') }).last();
  await w.getByRole('button', { name: 'New contact' }).first().click();
  await w.getByLabel('Name', { exact: true }).fill('Held Person');
  gate.hold('POST');
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await heldSoon();
  const notes = w.getByLabel('Notes', { exact: true });
  ok(await notes.evaluate(e => e.readOnly), 'Notes takes typing while the save is held');
  const got = await typeInto(notes, 'typed during the save');
  ok(!got.includes('typed during'), 'the typing went in, and the redraw after the save wipes it');
  await gate.open();
  await w.locator('.person h2', { hasText: 'Held Person' }).waitFor({ timeout: 10000 });
});

await step('Calendar: typing in the event form while Save is on its way is not taken', async () => {
  await openApp('calendar');
  const w = page.locator('.win', { has: page.locator('.cal-cell') }).last();
  await w.locator('.cal-cell').first().waitFor();
  await w.getByRole('button', { name: 'New event' }).click();
  await w.getByLabel('What').fill('Held event');
  gate.hold('POST');
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await heldSoon();
  const notes = w.getByLabel('Notes', { exact: true });
  ok(await notes.evaluate(e => e.readOnly), 'Notes takes typing while the save is held');
  ok(await w.getByLabel('Repeats').isDisabled(), 'Repeats can be changed while the save is held');
  await gate.open();
});

await step('My Projects: typing in the edit form while Save is on its way is not taken', async () => {
  await openApp('my projects');
  const P = page.locator('.win', { has: page.locator('.projects-app') });
  await P.locator('.proj-heading').waitFor();
  await P.getByRole('button', { name: 'Add project' }).click();
  await D().getByLabel('Name').fill('Held project');
  await D().getByRole('button', { name: 'Add' }).click();
  const row = P.locator('.proj-row', { has: page.locator('.proj-name', { hasText: 'Held project' }) });
  await row.locator('.proj-name').click();
  await P.getByRole('button', { name: 'Edit' }).click();
  await P.getByLabel('Notes').fill('first notes');
  gate.hold('POST');
  await P.getByRole('button', { name: 'Save', exact: true }).click();
  await heldSoon();
  const notes = P.getByLabel('Notes');
  ok(await notes.evaluate(e => e.readOnly), 'Notes takes typing while the save is held');
  await gate.open();
  await P.locator('.proj-title', { hasText: 'Held project' }).waitFor({ timeout: 10000 });
});

await step('Panel: typing into the pad while another pad is being read is not replaced without asking', async () => {
  await openApp('panel');
  const panel = page.locator('.win', { has: page.locator('.panel-app') });
  const pad = panel.locator('.scratch-pad');
  await pad.locator('.pad-name').waitFor({ timeout: 15000 });
  await pad.locator('.pad-name').fill('Pad one');
  await pad.locator('.pad-text').fill('one');
  await pad.locator('.pad-text').press('Control+s');
  await pad.locator('.pad-state', { hasText: /^saved$/ }).waitFor({ timeout: 15000 });
  await panel.getByRole('button', { name: 'New', exact: true }).click();
  await pad.locator('.pad-name').fill('Pad two');
  await pad.locator('.pad-text').fill('two');
  await pad.locator('.pad-text').press('Control+s');
  await pad.locator('.pad-state', { hasText: /^saved$/ }).waitFor({ timeout: 15000 });
  // Open Pad one with its read held, and type into the pad meanwhile.
  gate.hold('GET');
  await pad.locator('.pad-item', { hasText: 'Pad one' }).first().click();
  await heldSoon();
  await typeInto(pad.locator('.pad-text'), ' and words typed while it loads');
  await gate.open();
  if (await D().count()) {
    // Asked first: keep writing keeps the typing.
    await D().getByRole('button', { name: 'Keep writing' }).click();
  }
  const text = await pad.locator('.pad-text').inputValue();
  ok(text.includes('words typed while it loads'), 'the typing was replaced by the pad read: ' + JSON.stringify(text));
});

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ':\n  ' + failures.join('\n  ') : ''}`);
process.exit(failures.length ? 1 : 0);
