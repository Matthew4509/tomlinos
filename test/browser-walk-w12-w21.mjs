// Faults from the app walk (W12 to W21, 25 Dec 2026) that only show in a real Chrome: each step is named by its fault ID
// and failed before its fix. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and
// `npm run build` done.
//   node test/browser-walk-w12-w21.mjs [http://127.0.0.1:3138] [screenshot folder]
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3138';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
let passed = 0;
const failures = [];

/** ONLY=<words>: run just the steps whose names hold them (and the set-up). */
const ONLY = process.env.ONLY ?? '';
async function step(name, fn) {
  if (ONLY && !name.includes(ONLY) && !name.startsWith('set up')) return;
  try {
    await fn();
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
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const D = () => page.locator('.dialog');

async function closeAll() {
  for (let i = 0; i < 60; i++) {
    const dialog = D();
    if (await dialog.count()) {
      await dialog.first().getByRole('button', { name: /without saving|Do not save|Discard|Cancel|Close anyway|OK/ }).first().click({ timeout: 2000 }).catch(() => dialog.first().getByRole('button').last().click());
      continue;
    }
    if (!(await page.locator('.win').count())) return;
    await page.evaluate(() => document.querySelectorAll('.win .win-close').forEach(b => b.click()));
    await page.waitForTimeout(200);
  }
}
const openApp = async label => {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
const tmWin = () => page.locator('.win', { has: page.locator('.tm') });
const tmRows = () => tmWin().locator('.tm-row');
async function openTm() {
  await openApp('task manager');
  await tmWin().locator('.tm-tabs').waitFor();
  if (await tmWin().locator('.tm-pane').first().isHidden()) await tmWin().getByRole('tab', { name: 'Apps' }).click();
  await tmWin().locator('.tm-list').waitFor();
}
const termWin = () => page.locator('.win', { has: page.locator('.term-in') }).first();
async function term(line) {
  const input = termWin().locator('.term-in');
  // While a command runs the line keeps the keyboard and an Enter waits: each line is typed once the last has finished.
  await page.waitForFunction(i => i.getAttribute('aria-busy') !== 'true', await input.elementHandle(), { timeout: 60000 });
  await input.fill(line);
  await input.press('Enter');
  await page.waitForTimeout(200);
}

console.log('Walk W12 to W21 fixes, against ' + BASE);
await page.goto(BASE);

await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

// ---- Task Manager (W21) ----

await step('W21-P1-1: Stop under "Measure my files" ends it within a second while a folder read never answers', async () => {
  await openApp('terminal');
  await termWin().locator('.term-in').waitFor();
  await term('mkdir hangdir');
  for (let i = 0; i < 4; i++) await term(`mkdir hangdir/d${i}`);
  await openTm();
  await tmWin().getByRole('tab', { name: 'Performance' }).click();
  let lists = 0;
  const held = [];
  await page.route(/store\.php\?key=/, async route => {
    if (++lists === 3) return void held.push(route); // never answered while the step looks
    return route.continue();
  });
  await tmWin().getByRole('button', { name: 'Measure my files' }).click();
  const stop = tmWin().getByRole('button', { name: 'Stop', exact: true });
  await page.waitForFunction(() => true);
  for (let i = 0; i < 40 && !held.length; i++) await page.waitForTimeout(100);
  ok(held.length === 1, `a folder read is held (reads: ${lists})`);
  ok(await stop.isVisible(), 'Stop is shown while measuring');
  await stop.click();
  await page.waitForTimeout(1000);
  const out = await tmWin().locator('.tm-files strong').innerText();
  const greyed = await tmWin().getByRole('button', { name: 'Measure my files' }).isDisabled();
  for (const r of held) await r.continue().catch(() => {});
  ok(/^stopped, so far/.test(out) && !greyed, `1 s after Stop it says "${out}", and Measure is ${greyed ? 'still greyed out' : 'ready'}`);
});

await step('W21-P1-2: after End task by keyboard, the focus stays in the Task Manager (on the list)', async () => {
  await openApp('calculator');
  await openApp('settings');
  await openTm();
  await tmWin().locator('.tm-list').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  eq(await page.evaluate(() => document.activeElement?.textContent), 'End task', 'Tab from the list reaches End task');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  eq(await tmRows().count(), 1, 'rows left');
  const where = await page.evaluate(() => {
    const a = document.activeElement;
    return a === document.body ? 'the page body' : a?.className ?? '';
  });
  ok(/tm-list/.test(where), `the focus went to ${where}`);
});

await step('W21-P1-3: the window list tells a screen reader which row is chosen (aria-activedescendant)', async () => {
  await openApp('calculator');
  await openApp('settings');
  await openTm();
  const list = tmWin().locator('.tm-list');
  await list.focus();
  eq(await list.getAttribute('aria-activedescendant'), null, 'nothing chosen yet');
  await page.keyboard.press('ArrowDown');
  const id = await list.getAttribute('aria-activedescendant');
  ok(id, 'aria-activedescendant is set after ArrowDown');
  const row = tmWin().locator(`[id="${id}"]`);
  eq(await row.getAttribute('aria-selected'), 'true', 'it names the chosen row');
  await page.keyboard.press('ArrowDown');
  const second = await list.getAttribute('aria-activedescendant');
  ok(second && second !== id, 'it follows the choice');
  eq(await page.evaluate(() => document.activeElement?.classList.contains('tm-list')), true, 'the focus stays on the list');
});

await step('W21-P2-3: while End task waits on a window\'s question, its row says "Closing..."', async () => {
  await openApp('light notes');
  await page.locator('.win', { has: page.locator('.editor') }).last().locator('textarea.editor-text').fill('typed words');
  await openTm();
  const row = tmRows().filter({ hasText: 'Light Notes' });
  await row.click();
  eq(await row.locator('.tm-state').innerText(), 'Not saved', 'before End task');
  await tmWin().getByRole('button', { name: 'End task' }).click();
  await D().first().waitFor();
  await page.waitForTimeout(200);
  eq(await row.locator('.tm-state').innerText(), 'Closing...', 'while the question is open');
  await D().first().getByRole('button', { name: 'Keep it open' }).click();
  await page.waitForTimeout(300);
  eq(await row.locator('.tm-state').innerText(), 'Not saved', 'kept open');
});

// ---- Contacts (W15) ----

await step('W15-P1-2: a .vcf that holds no cards says nothing could be read from it, not "No contacts yet"', async () => {
  await openApp('terminal');
  await termWin().locator('.term-in').waitFor();
  await term('echo these are notes, not cards > Notes.vcf');
  await term('open Notes.vcf');
  const w = page.locator('.win', { has: page.locator('.contacts-app') });
  await w.waitFor();
  const empty = w.locator('.people .hint.pad');
  await empty.waitFor();
  const words = await empty.innerText();
  ok(/No contacts could be read from “Notes\.vcf”/.test(words), `the list says "${words}"`);
});

// ---- My account (W20) ----

await step('W20-P1-2: the PIN tile says the Reader screensaver asks for the password, not the PIN', async () => {
  await openApp('my account');
  const w = page.locator('.win', { has: page.locator('.account') });
  await w.getByRole('button', { name: 'Set a PIN...' }).click();
  await w.locator('.acct-form input[autocomplete=current-password]').fill(PASS);
  await w.locator('.acct-form input[maxlength="4"]').fill('4821');
  await w.getByRole('button', { name: 'Save PIN' }).click();
  const pinTile = w.locator('.acct-tile', { has: page.locator('h2', { hasText: 'Screen PIN' }) });
  await pinTile.locator('.acct-state', { hasText: /^Set\.$/ }).waitFor();
  const words = await pinTile.innerText();
  ok(/Reader screensaver.*user name and password/.test(words), 'the tile does not say the Reader asks for the password: ' + words.replace(/\s+/g, ' '));
});

await step('W20-P2-2: Escape in an open My account form closes it, and the focus goes back to the button that opened it (Cancel too)', async () => {
  await openApp('my account');
  const w = page.locator('.win', { has: page.locator('.account') });
  const change = w.getByRole('button', { name: 'Change PIN...' });
  await change.click();
  const form = w.locator('.acct-form');
  await form.locator('input[autocomplete=current-password]').fill('typed');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  eq(await form.count(), 0, 'forms open after Escape');
  eq(await change.evaluate(b => document.activeElement === b), true, 'the focus is back on Change PIN...');
  await change.click();
  await form.getByRole('button', { name: 'Cancel' }).click();
  eq(await form.count(), 0, 'forms open after Cancel');
  eq(await change.evaluate(b => document.activeElement === b), true, 'after Cancel the focus is back on Change PIN...');
});

await step('W20-P0-1: a PIN change or a new recovery key answered {"ok":true} or with nothing is not taken as done', async () => {
  await openApp('my account');
  const w = page.locator('.win', { has: page.locator('.account') });
  const toasts = () => page.locator('.toast').allInnerTexts();
  // The PIN saved by an earlier step may still be said: that toast goes first.
  await page.locator('.toast', { hasText: 'PIN saved.' }).waitFor({ state: 'detached', timeout: 20000 }).catch(() => {});
  for (const body of ['{"ok":true}', '']) {
    await page.route('**/api/auth.php?op=pin*', r => r.fulfill({ status: 200, contentType: 'application/json', body }));
    await w.getByRole('button', { name: 'Change PIN...' }).click();
    await w.locator('.acct-form input[autocomplete=current-password]').fill(PASS);
    await w.locator('.acct-form input[maxlength="4"]').fill('1111');
    await w.getByRole('button', { name: 'Save PIN' }).click();
    await w.locator('.acct-form .dialog-problem', { hasText: "The server's answer could not be read" }).waitFor();
    ok(!(await toasts()).some(t => /PIN saved/.test(t)), 'it said "PIN saved." for ' + JSON.stringify(body));
    await w.locator('.acct-form').getByRole('button', { name: 'Cancel' }).click();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.route('**/api/auth.php?op=recovery-key*', r => r.fulfill({ status: 200, contentType: 'application/json', body }));
    await w.getByRole('button', { name: /recovery key\.\.\.$/ }).click();
    await w.locator('.acct-form input[autocomplete=current-password]').fill(PASS);
    await w.getByRole('button', { name: 'Make recovery key' }).click();
    await w.locator('.acct-form .dialog-problem', { hasText: "The server's answer could not be read" }).waitFor();
    eq(await w.locator('.acct-secret').count(), 0, 'recovery keys shown for ' + JSON.stringify(body));
    await w.locator('.acct-form').getByRole('button', { name: 'Cancel' }).click();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

await step('W20-P1-1: a new recovery key stays on screen through a redraw and a page switch, and closing the window asks first', async () => {
  await openApp('my account');
  const w = page.locator('.win', { has: page.locator('.account') });
  await w.getByRole('button', { name: /recovery key\.\.\.$/ }).click();
  await w.locator('.acct-form input[autocomplete=current-password]').fill(PASS);
  await w.getByRole('button', { name: 'Make recovery key' }).click();
  const secret = w.locator('.acct-secret');
  await secret.waitFor();
  const key = await secret.innerText();
  try {
    // A PIN change in another tile draws the page again.
    await w.getByRole('button', { name: 'Change PIN...' }).click();
    await w.locator('.acct-form input[autocomplete=current-password]').fill(PASS);
    await w.locator('.acct-form input[maxlength="4"]').fill('4821');
    await w.getByRole('button', { name: 'Save PIN' }).click();
    await page.locator('.toast', { hasText: 'PIN saved.' }).waitFor();
    await page.waitForTimeout(300);
    eq(await secret.count(), 1, 'recovery keys on screen after the PIN tile redrew the page');
    eq(await secret.innerText(), key, 'the key shown');
    await w.getByRole('button', { name: 'Devices and history' }).click();
    await w.getByRole('button', { name: 'Sign-in options' }).click();
    eq(await secret.innerText(), key, 'the key shown after a page switch');
    // Closing the window while it shows asks first; Keep it open keeps it.
    await w.locator('.win-close').click();
    const ask = D().filter({ hasText: 'Close without keeping your recovery key?' });
    await ask.waitFor();
    await ask.getByRole('button', { name: 'Keep it open' }).click();
    await page.waitForTimeout(300);
    eq(await secret.innerText(), key, 'the key after Keep it open');
  } finally {
    await w.getByRole('button', { name: 'I have kept it somewhere safe' }).click().catch(() => {});
  }
  eq(await secret.count(), 0, 'keys on screen after "I have kept it"');
  await w.locator('.win-close').click();
  await page.waitForTimeout(400);
  eq(await D().count(), 0, 'dialogs after closing with no key shown');
  eq(await w.count(), 0, 'My account windows');
});

// ---- Calendar (W14) ----

await step('W14-P2-5: Escape on a read-only event (a public holiday) goes back to the day', async () => {
  await openApp('calendar');
  const cal = page.locator('.win', { has: page.locator('.calendar-app') }).last();
  await cal.locator('.cal-cell').first().waitFor();
  await cal.getByRole('button', { name: 'Public and school holidays' }).click();
  const dialog = page.locator('.dialog').last();
  await dialog.getByLabel('Country').selectOption('AU');
  await dialog.getByLabel('State or region').selectOption('AU-NSW');
  await dialog.locator('label', { hasText: 'Public holidays' }).locator('input').check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await cal.locator('.cal-list-row[data-calendar="public"]').waitFor();
  // Christmas Day of this year, in whichever month is shown.
  for (let i = 0; i < 12 && !(await cal.locator(`.cal-cell[data-day="${new Date().getFullYear()}-12-25"]`).count()); i++) await cal.getByRole('button', { name: 'Next month' }).click();
  await cal.locator(`.cal-cell[data-day="${new Date().getFullYear()}-12-25"]`).click();
  await cal.locator('.cal-side .cal-event', { hasText: 'Christmas Day' }).first().click();
  await cal.locator('.cal-side .cal-readonly').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  eq(await cal.locator('.cal-side .cal-readonly').count(), 0, 'read-only views left open after Escape');
  ok(await cal.locator('.cal-side .cal-event', { hasText: 'Christmas Day' }).count(), 'the day is shown again');
});

// ---- Panel (W17). Last: it puts a fake clock on the page. ----

const item = (w, name) => {
  const stem = name.replace(/\.\w+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return w.locator('.item', { has: page.locator('.item-name', { hasText: new RegExp(`^${stem}(\\.\\w+)?$`) }) });
};
/** Puts these files in Documents through Files' Upload, as a person would. */
async function upload(files) {
  const dir = tempDir('tomlinos-walk-w12-w21-');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  await page.keyboard.press('Control+Alt+e');
  const w = page.locator('.win.active');
  await w.locator('.item', { hasText: 'Documents' }).first().dblclick();
  await page.waitForTimeout(400);
  // Any file of the same name goes first (to the Recycle Bin), so the upload is never asked about.
  for (const name of Object.keys(files)) {
    if (!(await item(w, name).count())) continue;
    await item(w, name).first().click();
    await page.keyboard.press('Delete');
    await page.waitForTimeout(300);
    if (await D().count()) await D().getByRole('button', { name: /Delete|Yes|Move|OK|Recycle/ }).first().click();
    await item(w, name).first().waitFor({ state: 'detached' });
  }
  const chooser = page.waitForEvent('filechooser');
  await w.getByRole('button', { name: 'Upload' }).click();
  (await chooser).setFiles(Object.keys(files).map(n => join(dir, n)));
  await page.waitForTimeout(600);
  if (await D().count()) await D().getByRole('button', { name: /Replace|Overwrite|Yes/ }).first().click().catch(() => undefined);
  for (const n of Object.keys(files)) await item(w, n).first().waitFor({ timeout: 15000 });
  await w.locator('.win-close').first().click();
}
const ics = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//walk//EN', ...events.flatMap(e => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');

await step('W17-P1-5, W17-P2-3: the "starting soon" strip keeps the keyboard on its button through the minute tick, Dismiss leaves it in the Panel, and only the event line is an alert', async () => {
  const two = n => String(n).padStart(2, '0');
  const at = new Date(Date.now() + 10 * 60_000);
  const end = new Date(at.getTime() + 30 * 60_000);
  const stamp = d => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}T${two(d.getHours())}${two(d.getMinutes())}00`;
  await upload({ 'Calendar.ics': ics(['UID:soon@walk', 'SUMMARY:Dentist soon', `DTSTART:${stamp(at)}`, `DTEND:${stamp(end)}`]) });
  await openApp('panel');
  const panel = page.locator('.win', { has: page.locator('.panel-app') });
  const strip = panel.locator('.panel-critical');
  await strip.filter({ hasText: 'Dentist soon' }).waitFor({ timeout: 15000 });
  eq(await strip.getAttribute('role'), null, 'the strip as a whole is not an alert (it would be read out every minute)');
  eq(await strip.locator('.panel-critical-main').getAttribute('role'), 'alert', 'the event line is');
  const open = strip.getByRole('button', { name: 'Open' });
  await open.focus();
  const tag = await strip.locator('.panel-critical-tag').innerText();
  // The next minute tick redraws the strip.
  await page.waitForFunction(was => document.querySelector('.panel-critical-tag')?.textContent !== was, tag, { timeout: 70_000 });
  eq(await open.evaluate(b => document.activeElement === b), true, 'the keyboard is still on Open after the minute tick');
  await strip.getByRole('button', { name: 'Dismiss' }).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  ok(await strip.isHidden(), 'dismissed');
  const where = await page.evaluate(() => (document.activeElement === document.body ? 'the page body' : document.activeElement?.closest('.panel-app') ? 'the Panel' : 'elsewhere'));
  eq(where, 'the Panel', 'where the keyboard went after Dismiss');
});

await step('W17-P1-1: the Focus tile follows the minute tick: past midnight "Tomorrow 09:00" becomes "Today 09:00", and an entry that is over is no longer Next', async () => {
  await upload({
    'Calendar.ics': ics(
      ['UID:t9@walk', 'SUMMARY:Project call', 'DTSTART:20261226T090000', 'DTEND:20261226T093000', 'X-TOMLINOS-PROJECT:p1'],
      ['UID:late@walk', 'SUMMARY:Late check', 'DTSTART:20261225T235000', 'DTEND:20261225T235500', 'X-TOMLINOS-PROJECT:p2'],
    ),
    'Projects.json': JSON.stringify([
      { uid: 'p1', name: 'Starred one', site: '', notes: '', focus: true, finished: false, created: 1 },
      { uid: 'p2', name: 'Starred two', site: '', notes: '', focus: true, finished: false, created: 2 },
    ]),
  });
  await page.clock.install({ time: new Date(2026, 11, 25, 23, 46) });
  await page.reload();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await openApp('panel');
  const panel = page.locator('.win', { has: page.locator('.panel-app') });
  const one = panel.locator('.panel-focus .panel-row', { hasText: 'Starred one' });
  const two = panel.locator('.panel-focus .panel-row', { hasText: 'Starred two' });
  await one.waitFor({ timeout: 15000 });
  ok(/Next: Tomorrow 09:00/.test(await one.innerText()), 'before midnight: ' + (await one.innerText()));
  ok(/Next: Today 23:50/.test(await two.innerText()), 'before midnight: ' + (await two.innerText()));
  // Time passes in steps of 4 minutes with a mouse move between, so the screen saver never starts.
  for (let i = 0; i < 4; i++) {
    await page.clock.runFor(i < 3 ? 240_000 : 150_000);
    await page.mouse.move(400 + i, 300);
  }
  await page.waitForTimeout(500);
  const after = (await one.innerText()).replace(/\s+/g, ' ');
  ok(/Next: Today 09:00/.test(after), 'after midnight the Focus tile still reads: ' + after);
  const over = (await two.innerText()).replace(/\s+/g, ' ');
  ok(!/23:50/.test(over), 'the entry that is over is still Next: ' + over);
});

await closeAll();
await browser.close();
if (problems.length) console.log('page errors:\n  ' + problems.join('\n  '));
console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
process.exit(failures.length ? 1 : 0);
