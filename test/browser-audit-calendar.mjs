// Audit of the Calendar in a real Chrome: faults found by trying to break it. Needs the dev server on a FRESH, EMPTY
// data folder (the first step sets up the owner), and `npm run build` done. The browser runs in Los Angeles time, so a
// file from Sydney lands a day earlier here. Each step marked FAULT fails while that fault is open; a NOTE (a lesser
// fault) is reported but does not fail the run.
//   node test/browser-audit-calendar.mjs [http://127.0.0.1:3115] [screenshot folder]
import { chromium } from 'playwright-core';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3115';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
let passed = 0;
const failures = [];
const notes = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    await shot('fail-' + (failures.length + notes.length + 1)).catch(() => {});
    if (name.startsWith('NOTE')) {
      notes.push(name);
      console.log('  note ' + name + '\n       ' + String(error.message).slice(0, 400));
    } else {
      failures.push(name);
      console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 800));
    }
  }
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
// Today in the test is 26 November 2026 (so November 2026 is the month that opens), in Los Angeles.
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/Los_Angeles' });
const page = await context.newPage();
await page.clock.install({ time: new Date('2026-11-26T18:00:00Z') });
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const front = () => page.locator('.win').last();
const calWin = () => page.locator('.win', { has: page.locator('.calendar-app') }).last();
async function closeAll() {
  for (let i = 0; i < 40; i++) {
    const dialog = page.locator('.dialog');
    if (await dialog.count()) {
      await dialog.getByRole('button', { name: /Discard|without saving|Cancel|Keep it/ }).first().click().catch(() => dialog.getByRole('button').last().click());
      continue;
    }
    const wins = page.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click();
    await page.waitForTimeout(80);
  }
  throw new Error('windows would not close');
}
async function documents() {
  await page.keyboard.press('Control+Alt+e');
  const w = front();
  await w.locator('.item', { hasText: 'Documents' }).first().dblclick();
  return w;
}
async function openCalendar() {
  await closeAll();
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('calendar');
  await page.locator('.start-menu [data-label="calendar"]').first().click();
  await calWin().locator('.cal-cell').first().waitFor();
  return calWin();
}
const busy = async (w, day) => (await w.locator(`.cal-cell[data-day="${day}"]`).getAttribute('class')).includes('busy');

console.log('Calendar audit, against ' + BASE);
await page.goto(BASE);

await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

await step('upload a weekly invite written in Sydney (Mondays 09:00, BYDAY as Google writes it) into Documents', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cal-audit-'));
  const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:sync@example.com', 'DTSTART;TZID=Australia/Sydney:20261102T090000',
    'DTEND;TZID=Australia/Sydney:20261102T100000', 'RRULE:FREQ=WEEKLY;BYDAY=MO', 'SUMMARY:Sydney sync', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  writeFileSync(join(dir, 'invite.ics'), text);
  const w = await documents();
  const chooser = page.waitForEvent('filechooser');
  await w.getByRole('button', { name: 'Upload' }).click();
  (await chooser).setFiles([join(dir, 'invite.ics')]);
  await w.locator('.item', { hasText: 'invite' }).first().waitFor({ timeout: 15000 });
});

await step('FAULT CAL-P0-1: the Sydney Monday invite shows on Sundays here (1, 8, 15 Nov), not on Mondays after the first', async () => {
  const w = front();
  await w.locator('.item', { hasText: 'invite' }).first().dblclick();
  const cal = calWin();
  await cal.locator('.cal-cell[data-day="2026-11-01"]').waitFor();
  // The month is drawn before the opened file's events are read into it: wait until the invite shows on some day of
  // November (whichever: the days are checked below), not a fixed time. Read at once, the month was sometimes empty.
  await cal.locator('.cal-cell.busy[data-day^="2026-11-"]').first().waitFor({ timeout: 15000 });
  await shot('invite-month');
  const got = {};
  for (const day of ['2026-11-01', '2026-11-02', '2026-11-08', '2026-11-09', '2026-11-15']) got[day] = await busy(cal, day);
  eq(got, { '2026-11-01': true, '2026-11-02': false, '2026-11-08': true, '2026-11-09': false, '2026-11-15': true }, 'days with the event');
});

await step('NOTE CAL-P1: Escape in the event form cancels it (asks first when something was typed)', async () => {
  const w = await openCalendar();
  await w.getByRole('button', { name: 'New event' }).click();
  await w.getByLabel('What').fill('x');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  ok((await page.locator('.dialog').count()) > 0 || (await w.getByLabel('What').count()) === 0, 'Escape did nothing');
});

await step('NOTE CAL-P1: Page Down in the month moves to the next month', async () => {
  const w = await openCalendar();
  await w.locator('.cal-cell.chosen').focus();
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(200);
  eq(await w.locator('.cal-cell.chosen').getAttribute('data-day'), '2026-12-26', 'chosen day after Page Down');
});

await step('NOTE CAL-P1: the Calendar has a menu bar (File: Open, Import, Export, Print)', async () => {
  const w = await openCalendar();
  ok(await w.locator('.menubar, [role=menubar]').count(), 'no menu bar');
});

await step('NOTE CAL-P1: in a small window the day panel and the form fill the window (no empty band, the month stays in view)', async () => {
  await page.setViewportSize({ width: 420, height: 520 });
  const w = await openCalendar();
  await page.waitForTimeout(300);
  const gap = await w.evaluate(win => {
    const main = win.querySelector('.cal-main').getBoundingClientRect();
    const side = win.querySelector('.cal-side').getBoundingClientRect();
    return Math.round(main.bottom - side.bottom);
  });
  await shot('small');
  await w.getByRole('button', { name: 'New event' }).click();
  const gridHeight = await w.locator('.cal-month-grid').evaluate(g => g.getBoundingClientRect().height);
  await shot('small-form');
  await page.setViewportSize({ width: 1280, height: 800 });
  ok(gap < 8 && gridHeight > 100, `empty band under the panel: ${gap}px; month height with the form open: ${Math.round(gridHeight)}px`);
});

await step('W14-P2-7: an event on 31 January set to Every month says shorter months are skipped; on the 15th it says nothing', async () => {
  const w = await openCalendar();
  await w.getByRole('button', { name: 'New event' }).click();
  const hint = w.locator('.cal-skips');
  await w.getByLabel('Date').fill('2027-01-31');
  await w.getByLabel('Repeats').selectOption('monthly');
  await hint.waitFor({ state: 'visible', timeout: 3000 });
  eq((await hint.textContent()).trim(), 'Months with no 31st are skipped.', 'hint on the 31st');
  await w.getByLabel('Date').fill('2027-01-15');
  await hint.waitFor({ state: 'hidden', timeout: 3000 });
  await w.getByLabel('Date').fill('2027-01-31');
  await w.getByLabel('Repeats').selectOption('weekly');
  await hint.waitFor({ state: 'hidden', timeout: 3000 });
});

// ---- Gap 6: the week and day views, and Find events; gap 8: one showing of a repeat, and custom repeats ----
const dialog = () => page.locator('.dialog');
const sideTitles = w => w.locator('.cal-side .cal-event').allInnerTexts();
async function onDay(w, day) {
  for (let i = 0; i < 3 && !(await w.locator(`.cal-cell[data-day="${day}"]:not(.other)`).count()); i++) await w.getByRole('button', { name: 'Next month' }).click();
  await w.locator(`.cal-cell[data-day="${day}"]`).first().click();
  await w.locator('.cal-side h3').waitFor();
  return sideTitles(w);
}

await step('GAP6: the Week view shows the chosen week by the hour, today marked; Previous and Next move a week; Today comes back', async () => {
  const w = await openCalendar();
  await w.getByRole('button', { name: 'Week', exact: true }).click();
  await w.locator('.cal-time-grid').waitFor();
  ok(await w.locator('.cal-month-grid').isHidden(), 'the month is hidden');
  eq(await w.locator('.cal-time-dow').evaluateAll(els => els.map(e => e.dataset.day)), ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'], 'the days of the week');
  eq(await w.locator('.cal-time-dow.today').getAttribute('data-day'), '2026-11-26', 'today marked');
  eq(await w.locator('.cal-time-body .cal-slot[data-day="2026-11-26"]').count(), 24, 'an hour row for each hour');
  await w.getByRole('button', { name: 'Previous week' }).click();
  eq(await w.locator('.cal-time-dow').first().getAttribute('data-day'), '2026-11-16', 'a week back');
  await w.getByRole('button', { name: 'Next week' }).click();
  await w.getByRole('button', { name: 'Next week' }).click();
  eq(await w.locator('.cal-time-dow').first().getAttribute('data-day'), '2026-11-30', 'a week on');
  await w.getByRole('button', { name: 'Today', exact: true }).click();
  eq(await w.locator('.cal-time-dow').first().getAttribute('data-day'), '2026-11-23', 'back to this week');
  await shot('gap6-week');
});

await step('GAP6: a click on a time in the week makes an event then; it is drawn at that time, and a click on it opens it', async () => {
  const w = calWin();
  await w.locator('.cal-slot[data-day="2026-11-27"][data-time="14:00"]').click({ position: { x: 6, y: 4 } });
  eq(await w.getByLabel('Date', { exact: true }).inputValue(), '2026-11-27', 'the day clicked');
  eq(await w.getByLabel('Starts').inputValue(), '14:00', 'the time clicked');
  eq(await w.getByLabel('Ends', { exact: true }).inputValue(), '15:00', 'an hour long');
  await w.getByLabel('What').fill('Week block test');
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  const block = w.locator('.cal-tevent', { hasText: 'Week block test' });
  await block.waitFor({ timeout: 10000 });
  const top = await block.evaluate(el => parseFloat(el.style.top));
  ok(Math.abs(top - (14 / 24) * 100) < 0.5, `drawn at 14:00 (top ${top}%)`);
  await block.click();
  eq(await w.getByLabel('What').inputValue(), 'Week block test', 'the event opened');
  await w.getByRole('button', { name: 'Cancel' }).click();
});

await step('GAP6: the week by keyboard: the arrow keys move the hour and the day, Enter makes an event then', async () => {
  const w = calWin();
  const stop = w.locator('.cal-time-grid [tabindex="0"]');
  await stop.focus();
  const [day0, time0] = [await stop.getAttribute('data-day'), await stop.getAttribute('data-time')];
  await page.keyboard.press('ArrowDown');
  const hour = Number(time0.slice(0, 2)) + 1;
  eq(await w.locator('.cal-time-grid [tabindex="0"]').getAttribute('data-time'), `${String(hour).padStart(2, '0')}:00`, 'an hour on');
  await page.keyboard.press('ArrowRight');
  const day1 = await w.locator('.cal-time-grid [tabindex="0"]').getAttribute('data-day');
  ok(day1 > day0, `a day on (${day0} to ${day1})`);
  eq(await page.evaluate(() => document.activeElement?.classList.contains('cal-slot')), true, 'the keyboard stays in the week');
  await page.keyboard.press('Enter');
  eq(await w.getByLabel('Starts').inputValue(), `${String(hour).padStart(2, '0')}:00`, 'the event starts at the hour chosen');
  eq(await w.getByLabel('Date', { exact: true }).inputValue(), day1, 'on the day chosen');
  await w.getByRole('button', { name: 'Cancel' }).click();
});

await step('GAP6: the Day view shows one day; Previous and Next move a day; an all-day event goes at the top', async () => {
  const w = calWin();
  await w.getByRole('button', { name: 'Day', exact: true }).click();
  eq(await w.locator('.cal-time-dow').count(), 1, 'one day');
  const day = await w.locator('.cal-time-dow').getAttribute('data-day');
  await w.getByRole('button', { name: 'Next day' }).click();
  const next = await w.locator('.cal-time-dow').getAttribute('data-day');
  ok(next > day, `a day on (${day} to ${next})`);
  await w.getByRole('button', { name: 'Previous day' }).click();
  eq(await w.locator('.cal-time-dow').getAttribute('data-day'), day, 'a day back');
  await w.locator('.cal-allday').click();
  ok(await w.locator('.cal-side input[type=checkbox]').isChecked(), 'All day is ticked');
  await w.getByLabel('What').fill('All day thing');
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await w.locator('.cal-allday .cal-tchip', { hasText: 'All day thing' }).waitFor({ timeout: 10000 });
  await shot('gap6-day');
  await w.getByRole('button', { name: 'Month', exact: true }).click();
  await w.locator('.cal-month-grid').waitFor();
  eq(await w.getByRole('button', { name: 'Next month' }).count(), 1, 'Next month again in the month');
});

await step('GAP8: change only one showing of a weekly event, then delete only another: the rest stay as they were', async () => {
  const w = await openCalendar();
  await w.getByRole('button', { name: 'New event' }).click();
  await w.getByLabel('What').fill('Piano');
  await w.getByLabel('Date', { exact: true }).fill('2026-11-30');
  await w.locator('.cal-side input[type=checkbox]').uncheck();
  await w.getByLabel('Starts').fill('16:00');
  await w.getByLabel('Ends', { exact: true }).fill('17:00');
  await w.getByLabel('Repeats').selectOption('weekly');
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await w.locator('.cal-side .cal-event', { hasText: 'Piano' }).waitFor();
  await onDay(w, '2026-12-07');
  await w.locator('.cal-side .cal-event', { hasText: 'Piano' }).click();
  eq(await w.getByLabel('Date', { exact: true }).inputValue(), '2026-12-07', 'the showing opened');
  await w.getByLabel('What').fill('Piano (moved)');
  await w.getByLabel('Starts').fill('17:00');
  await w.getByLabel('Ends', { exact: true }).fill('18:00');
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  ok((await dialog().innerText()).includes('Which showings should change?'), 'asks which');
  await dialog().getByRole('button', { name: 'Only this one' }).click();
  await w.locator('.cal-side .cal-event', { hasText: 'Piano (moved)' }).waitFor({ timeout: 10000 });
  ok((await sideTitles(w)).some(t => t.includes('17:00')), 'at its new time');
  ok((await onDay(w, '2026-12-14')).some(t => t.includes('Piano') && !t.includes('moved') && t.includes('16:00')), 'the next one is as it was');
  // Delete only the one on 14 December.
  await w.locator('.cal-side .cal-event', { hasText: 'Piano' }).click();
  await w.getByRole('button', { name: 'Delete' }).click();
  ok((await dialog().innerText()).includes('Which showings should be deleted?'), 'asks which');
  await dialog().getByRole('button', { name: 'Only this one' }).click();
  await w.locator('.cal-side p.hint', { hasText: 'Nothing on this day.' }).waitFor({ timeout: 10000 });
  ok((await onDay(w, '2026-12-21')).some(t => t.includes('Piano')), 'the one after is still there');
  ok((await onDay(w, '2026-12-07')).some(t => t.includes('Piano (moved)')), 'the changed one is still there');
});

await step('GAP8: changing this and later ones: from that showing on, the earlier ones as they were', async () => {
  const w = calWin();
  await onDay(w, '2026-12-21');
  await w.locator('.cal-side .cal-event', { hasText: 'Piano' }).click();
  await w.getByLabel('Where').fill('Hall B');
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog().getByRole('button', { name: 'This and later ones' }).click();
  await w.locator('.cal-side .cal-event', { hasText: 'Hall B' }).waitFor({ timeout: 10000 });
  ok((await onDay(w, '2026-12-28')).some(t => t.includes('Hall B')), 'the next one has it');
  await w.getByRole('button', { name: 'Previous month' }).click();
  ok((await onDay(w, '2026-11-30')).some(t => t.includes('Piano') && !t.includes('Hall B')), 'an earlier one does not');
});

await step('GAP8: a custom repeat in the Calendar\'s own form: every 2 weeks on Tuesday and Thursday, 4 times', async () => {
  const w = await openCalendar();
  await w.getByRole('button', { name: 'New event' }).click();
  await w.getByLabel('What').fill('Swim');
  await w.getByLabel('Date', { exact: true }).fill('2026-12-01');
  await w.getByLabel('Repeats').selectOption('weekly');
  await w.getByLabel('Every how many').fill('2');
  eq(await w.getByRole('button', { name: 'Tuesday' }).getAttribute('aria-pressed'), 'true', 'its own weekday is pressed');
  await w.getByRole('button', { name: 'Thursday' }).click();
  await w.getByLabel('Repeat ends').selectOption('count');
  await w.getByLabel('How many times').fill('4');
  ok((await w.locator('.cal-ends').innerText()).includes('4 times'), `says how it repeats: ${await w.locator('.cal-ends').innerText()}`);
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await w.locator('.cal-side .cal-event', { hasText: 'Swim' }).waitFor({ timeout: 10000 });
  for (let i = 0; i < 2 && !(await w.locator('.cal-cell[data-day="2026-12-17"]:not(.other)').count()); i++) await w.getByRole('button', { name: 'Next month' }).click();
  const swim = async day => (await w.locator(`.cal-cell[data-day="${day}"] .cal-chip`, { hasText: 'Swim' }).count()) > 0;
  const got = {};
  for (const day of ['2026-12-01', '2026-12-03', '2026-12-08', '2026-12-10', '2026-12-15', '2026-12-17', '2026-12-29', '2026-12-31']) got[day] = await swim(day);
  eq(got, { '2026-12-01': true, '2026-12-03': true, '2026-12-08': false, '2026-12-10': false, '2026-12-15': true, '2026-12-17': true, '2026-12-29': false, '2026-12-31': false }, 'days with Swim');
});

await step('GAP6: Find events finds by name and place in any month, and a result opens the event; Ctrl+F goes to the box', async () => {
  const w = await openCalendar();
  await w.locator('.cal-cell.chosen').focus();
  await page.keyboard.press('Control+f');
  eq(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Find events', 'Ctrl+F goes to the box');
  await page.keyboard.type('hall b');
  await w.locator('.cal-side h3', { hasText: 'found' }).waitFor({ timeout: 5000 });
  const found = await w.locator('.cal-side .cal-found').allInnerTexts();
  ok(found.length >= 1 && found.every(t => t.includes('Piano') && t.includes('Hall B')), `found: ${JSON.stringify(found)}`);
  await w.locator('.cal-side .cal-found').first().click();
  eq(await w.getByLabel('Where').inputValue(), 'Hall B', 'the event opened');
  await w.getByRole('button', { name: 'Cancel' }).click();
  await w.getByLabel('Find events').fill('swim');
  await w.locator('.cal-side .cal-found', { hasText: 'Swim' }).waitFor({ timeout: 5000 });
  await w.getByLabel('Find events').fill('nothing like this');
  await w.locator('.cal-side h3', { hasText: 'Nothing found' }).waitFor({ timeout: 5000 });
  await w.getByLabel('Find events').fill('');
  await w.locator('.cal-side .btn', { hasText: 'Add an event on this day' }).waitFor({ timeout: 5000 });
});

await closeAll().catch(() => {});
await browser.close();
if (problems.length) console.log('page errors:\n  ' + problems.join('\n  '));
console.log(`\n${passed} passed, ${failures.length} failed, ${notes.length} notes`);
process.exit(failures.length ? 1 : 0);
