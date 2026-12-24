// PIM4-P0-2 in a real Chrome: a subscribed calendar whose feed comes back cut off part way keeps the events already
// shown, with the note that the last copy is kept; a whole but empty feed is still taken. The stand-in calendar site is
// on this computer, port 3894 (the server's DESKTOP_ICAL_ALLOW_HOSTS, as tools/run-browser-tests.sh sets it). Needs the
// dev server on a FRESH, EMPTY data folder, and a build.
//   node test/browser-audit4-calendar-feed.mjs [http://127.0.0.1:3720] [screenshot folder]
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3720';
const SHOTS = process.argv[3] ?? null;
const SITE = Number(process.env.CAL_SITE_PORT ?? 3894);
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'harbour-quill-lantern-64';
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
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 800));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const whole = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Team rota', 'BEGIN:VEVENT', 'UID:standup@team', 'DTSTART:20261130T090000', 'DTEND:20261130T093000',
  'SUMMARY:Team stand-up', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
const cut = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Team rota\r\nBEGIN:VEVENT\r\nUID:standup@team\r\nDTST';
const empty = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Team rota', 'END:VCALENDAR', ''].join('\r\n');
let team = whole;
const site = createServer((req, res) => {
  if (req.url === '/team.ics') return void res.writeHead(200, { 'Content-Type': 'text/calendar' }).end(team);
  res.writeHead(404).end();
});
await new Promise(r => site.listen(SITE, '127.0.0.1', r));

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1360, height: 860 }, timezoneId: 'America/New_York' });
const page = await context.newPage();
await page.clock.install({ time: new Date('2026-11-26T01:00:00Z') });
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const cal = () => page.locator('.win', { has: page.locator('.calendar-app') }).last();
const dialog = () => page.locator('.dialog').last();
const busy = async day => (await cal().locator(`.cal-cell[data-day="${day}"]`).getAttribute('class')).includes('busy');

console.log('Calendar: a cut-off feed keeps the last copy, against ' + BASE);
await page.goto(BASE);

await step('set up the owner and open the Calendar', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('calendar');
  await page.locator('.start-menu [data-label="calendar"]').first().click();
  await cal().locator('.cal-cell').first().waitFor();
});

await step('subscribe to the stand-in calendar', async () => {
  await cal().getByRole('button', { name: 'Add by link...' }).click();
  await dialog().getByLabel('Calendar link').fill(`http://127.0.0.1:${SITE}/team.ics`);
  await dialog().getByRole('button', { name: 'Add' }).click();
  await cal().locator('.cal-list-row', { hasText: 'Team rota' }).waitFor({ timeout: 15000 });
  ok(await busy('2026-11-30'), 'the stand-up shows on 30 Nov');
});

await step('PIM4-P0-2: a feed that comes back cut off part way keeps the events already shown, and says the last copy is kept', async () => {
  team = cut;
  await cal().getByRole('button', { name: 'Refresh subscribed calendars' }).click();
  await cal().locator('.cal-list .cal-problem').waitFor({ timeout: 15000 });
  const note = await cal().locator('.cal-list .cal-problem').innerText();
  ok(note.includes('The calendar at 127.0.0.1 could not be read whole just now, so the last copy is kept.'), note);
  ok(await busy('2026-11-30'), 'the last copy still shows');
  await shot('cut-kept');
});

await step('a whole calendar that is really empty is still taken, without a fault', async () => {
  team = empty;
  await cal().getByRole('button', { name: 'Refresh subscribed calendars' }).click();
  await page.waitForFunction(() => !document.querySelector('.calendar-app .cal-cell[data-day="2026-11-30"]')?.classList.contains('busy'), null, { timeout: 15000 });
  ok(!(await cal().locator('.cal-list .cal-problem').count()), 'no problem noted');
  team = whole;
  await cal().getByRole('button', { name: 'Refresh subscribed calendars' }).click();
  await page.waitForFunction(() => document.querySelector('.calendar-app .cal-cell[data-day="2026-11-30"]')?.classList.contains('busy'), null, { timeout: 15000 });
});

if (problems.length) {
  failures.push('page errors');
  console.log('  FAIL page errors\n       ' + problems.join('\n       '));
}
await browser.close();
site.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
