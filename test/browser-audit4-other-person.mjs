// A tab of the desktop left open as one person, after the browser's session became someone else's (another tab signed
// out and in as them): the tab stops at once, says so, saves nothing into the other person's files, and carries on with
// its unsaved text when its own person signs in again. Three ways in: the tab coming back into view, a save from it
// (the server refuses), and a sign-in in another tab (told at once over the BroadcastChannel).
// Needs the dev server on a fresh, empty data folder (the first step sets up the owner; a second run signs the same
// two people in again), and `npm run build` done.
//   node test/browser-audit4-other-person.mjs [http://127.0.0.1:3703]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3703';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE)) throw new Error('this test only talks to 127.0.0.1');
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
const SECOND_PASS = 'meadow-copper-river-31';
const WORDS = /signed in as someone else in another tab/;
let passed = 0;
const failures = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 1200));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const H = { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' };

/** A cookie client of its own (not the browser's), to look at the second person's store from outside. */
async function outside(name, password) {
  const login = await fetch(`${BASE}/api/auth.php?op=login`, { method: 'POST', headers: H, body: JSON.stringify({ name, password }) });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  ok(login.ok && cookie, `${name} signs in from outside: ${login.status}`);
  return async () => {
    const res = await fetch(`${BASE}/api/store.php?op=keys`, { headers: { ...H, Cookie: cookie } });
    ok(res.ok, 'keys ' + res.status);
    return JSON.stringify(((await res.json()).keys ?? []).sort());
  };
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('dialog', d => void d.dismiss().catch(() => {}));
// Every save the owner's tab got through, with the time it was answered.
const saves = [];
page.on('response', r => r.url().includes('/api/store.php?op=commit') && r.status() === 200 && saves.push(Date.now()));
// Every request the server refused because the tab was opened for someone else.
const refused = [];
page.on('response', r => r.headers()['x-desktop-refused'] === 'other-person' && refused.push(Date.now()));
// The owner's tab's requests still going (the online ping aside), so a step can wait until the tab has gone quiet.
let going = 0;
let lastDone = Date.now();
const counted = r => r.url().includes('/api/') && !r.url().includes('/api/books.php?path=ping');
page.on('request', r => counted(r) && going++);
for (const ended of ['requestfinished', 'requestfailed']) page.on(ended, r => counted(r) && (going--, (lastDone = Date.now())));
/** Waits until the owner's tab has had no request going for a second (a sign-in reads the person's files again). */
async function quiet() {
  const until = Date.now() + 15000;
  while (going > 0 || Date.now() - lastDone < 1000) {
    ok(Date.now() < until, `the owner's tab never went quiet (${going} requests still going)`);
    await page.waitForTimeout(100);
  }
}

/** The browser's session becomes `name`'s, as another tab's Sign out then Sign in does (no page of theirs loaded). */
async function sessionBecomes(name, password) {
  await context.request.post(`${BASE}/api/auth.php?op=logout`, { headers: H, data: {} });
  const r = await context.request.post(`${BASE}/api/auth.php?op=login`, { headers: H, data: { name, password } });
  ok(r.ok(), `${name} signs in in the other tab: ${r.status()}`);
}
const gateNote = () => page.locator('.gate .gate-note');
async function closedSaying() {
  await gateNote().waitFor({ timeout: 8000 }).catch(() => undefined);
  const said = (await gateNote().allInnerTexts()).join(' ');
  ok(WORDS.test(said), 'the tab did not stop and say why; it shows: ' + (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300));
}
/** The owner signs in again in the stopped tab; the same person carries on where they were. */
async function ownerBack() {
  await page.locator('.gate').getByLabel(/^User ?name/i).fill('owner');
  await page.locator('.gate input[type=password]').first().fill(PASS);
  await page.locator('.gate-go').click();
  await page.locator('.gate').waitFor({ state: 'detached', timeout: 15000 });
  // The next step changes the session under this tab: a read of the owner's files still going then would be answered
  // "signed out" and stop the tab for that, not for what the step is checking.
  await quiet();
}

console.log('Other person in another tab, against ' + BASE);
// Set up on a fresh data folder; on one this test set up before, the same two people sign in again.
const setup = await context.request.post(`${BASE}/api/auth.php?op=setup`, { headers: H, data: { name: 'owner', display: 'Owner', password: PASS } });
if (!setup.ok()) await sessionBecomes('owner', PASS);
const made = await context.request.post(`${BASE}/api/auth.php?op=user-create`, { headers: H, data: { name: 'second', display: 'Second', next: SECOND_PASS, password: PASS } });
ok(made.ok() || !setup.ok(), 'second person ' + made.status());
await page.goto(BASE);
await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
const secondKeys = await outside('second', SECOND_PASS);

// The owner's unsaved text in Light Notes.
await page.locator('.start-btn').click();
await page.locator('.start-filter').fill('Light Notes');
await page.locator('.start-menu [data-label]', { hasText: 'Light Notes' }).first().click();
const pad = page.locator('.win', { has: page.locator('textarea') }).last();
await pad.locator('textarea').waitFor({ timeout: 10000 });
await pad.locator('textarea').click();
await page.keyboard.type('owner unsaved secret');

await step('OTHER-PERSON shell: the tab coming back into view after someone else signed in stops at once and says why', async () => {
  const before = await secondKeys();
  await sessionBecomes('second', SECOND_PASS);
  const from = Date.now();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await closedSaying();
  await page.waitForTimeout(800);
  ok(!saves.some(t => t >= from), 'the stopped tab still saved');
  ok((await secondKeys()) === before, 'the second person\'s files changed');
});

await step('OTHER-PERSON notes: the owner signing in again in that tab carries on with the unsaved text', async () => {
  await ownerBack();
  await pad.locator('textarea').waitFor({ timeout: 10000 });
  ok((await pad.locator('textarea').inputValue()).includes('owner unsaved secret'), 'the unsaved text was lost');
});

await step('OTHER-PERSON notes: Ctrl+S in a tab whose session became someone else\'s saves nothing into their files and stops the tab', async () => {
  const before = await secondKeys();
  await sessionBecomes('second', SECOND_PASS);
  const from = Date.now();
  await pad.locator('textarea').click();
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(800);
  // An untitled note asks for a name first: the save itself is what the server refuses.
  const name = page.locator('.dialog input[type=text], .dialog input:not([type])').last();
  if (!(await page.locator('.gate').count()) && (await name.count())) {
    await name.fill('owner-note.txt');
    await page.keyboard.press('Enter');
  }
  await closedSaying();
  await page.waitForTimeout(800);
  ok(!saves.some(t => t >= from), 'a save went through as the second person');
  ok(refused.some(t => t >= from), 'the server was never asked, or did not refuse the tab');
  ok((await secondKeys()) === before, 'the owner\'s note was saved into the second person\'s files');
  await ownerBack();
  ok((await pad.locator('textarea').inputValue()).includes('owner unsaved secret'), 'the unsaved text was lost');
});

await step('OTHER-PERSON channel: a sign-in in another tab reaches this one at once, before it sends anything', async () => {
  await context.request.post(`${BASE}/api/auth.php?op=logout`, { headers: H, data: {} });
  const r = await context.request.post(`${BASE}/api/auth.php?op=login`, { headers: H, data: { name: 'second', password: SECOND_PASS } });
  ok(r.ok(), 'second signs in ' + r.status());
  const two = await context.newPage();
  two.on('dialog', d => void d.dismiss().catch(() => {}));
  await two.goto(BASE);
  await two.locator('#desktop .item').first().waitFor({ timeout: 30000 });
  // No visibility change and no request from the owner's tab: only the other tab's word can have stopped it.
  await closedSaying();
  await two.close();
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  FAILED: ' + f);
if (problems.length) console.log('page problems: ' + JSON.stringify(problems.slice(0, 10)));
await browser.close();
process.exit(failures.length ? 1 : 0);
