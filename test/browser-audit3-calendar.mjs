// Round-3 audit of the Calendar and Contacts in a real Chrome: faults found by trying to break them. Needs the dev server
// on a FRESH, EMPTY data folder (the first step sets up the owner), a fresh build, and DESKTOP_ICAL_ALLOW_HOSTS set to
// 127.0.0.1:3894 (the runner does). This script starts its own stand-in calendar site on 3894 and a second listener on
// 3895 that must never be reached. A FAIL names a P0 still open; an "info" line is a P1 seen (it does not fail the run).
//   node test/browser-audit3-calendar.mjs [http://127.0.0.1:3507] [screenshot folder]
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3507';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'copper-meadow-lantern-41';
const SITE = 3894;
const OTHER = 3895;
let passed = 0;
const failures = [];
const infos = [];

// ---- The stand-in calendar site, and a listener that must never be asked anything ----
const team = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Team rota', 'BEGIN:VEVENT', 'UID:standup@team', 'DTSTART:20261130T090000', 'SUMMARY:Team stand-up', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
const hostile = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:<img src=x onerror="window.__calHit=1">', 'BEGIN:VEVENT', 'UID:x@team', 'DTSTART:20261130T100000',
  'SUMMARY:<img src=x onerror="window.__calHit=2">', 'DESCRIPTION:<script>window.__calHit=3</script>', 'LOCATION:<b onmouseover="window.__calHit=4">here</b>', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
const terms = (() => {
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Terms'];
  for (let i = 0; i < 400; i++) out.push('BEGIN:VEVENT', `UID:term${i}@club`, 'DTSTART;VALUE=DATE:20260105', 'DTEND;VALUE=DATE:20260410', 'RRULE:FREQ=YEARLY', `SUMMARY:Term ${i}`, 'END:VEVENT');
  return [...out, 'END:VCALENDAR', ''].join('\r\n');
})();
const hung = [];
const site = createServer((req, res) => {
  if (req.url === '/team.ics') return void res.writeHead(200, { 'Content-Type': 'text/calendar' }).end(team);
  if (req.url === '/hostile.ics') return void res.writeHead(200, { 'Content-Type': 'text/calendar' }).end(hostile);
  if (req.url === '/terms.ics') return void res.writeHead(200, { 'Content-Type': 'text/calendar' }).end(terms);
  if (req.url === '/away.ics') return void res.writeHead(302, { Location: `http://127.0.0.1:${OTHER}/secret.ics` }).end();
  if (req.url === '/away-name.ics') return void res.writeHead(302, { Location: `http://localhost:${SITE}/team.ics` }).end();
  if (req.url === '/page.ics') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><html><body>Sign in</body></html>');
  if (req.url === '/huge.ics') {
    res.writeHead(200, { 'Content-Type': 'text/calendar' });
    res.write('BEGIN:VCALENDAR\r\n');
    const chunk = 'X-PAD:' + 'x'.repeat(1000) + '\r\n';
    let sent = 0;
    const more = () => {
      while (sent < 6 * 1024 * 1024) {
        sent += chunk.length;
        if (!res.write(chunk)) return void res.once('drain', more);
      }
      res.end('END:VCALENDAR\r\n');
    };
    return void more();
  }
  if (req.url === '/slow.ics') {
    // Answers the headers, then one line every few seconds, and never ends.
    res.writeHead(200, { 'Content-Type': 'text/calendar' });
    res.write('BEGIN:VCALENDAR\r\n');
    const t = setInterval(() => res.write('X-WAIT:1\r\n'), 3000);
    hung.push(t);
    res.on('close', () => clearInterval(t));
    return;
  }
  res.writeHead(404).end();
});
let otherHits = 0;
const other = createServer((req, res) => {
  otherHits++;
  res.writeHead(200, { 'Content-Type': 'text/calendar' }).end(team);
});
await new Promise(r => site.listen(SITE, '127.0.0.1', r));
await new Promise(r => other.listen(OTHER, '127.0.0.1', r));

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1360, height: 860 }, timezoneId: 'Australia/Sydney' });
const page = await context.newPage();
// The test runs on 26 November 2026 in Sydney; the first step after set-up passes midnight on purpose.
await page.clock.install({ time: new Date('2026-11-26T23:00:00+11:00') });
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('dialog', d => void d.dismiss().catch(() => {}));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

const within = (fn, ms = 120000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
async function step(name, fn) {
  try {
    await within(fn);
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 800));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
}
async function info(name, fn) {
  try {
    await within(fn);
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    infos.push(name);
    console.log('  info ' + name + '\n       ' + String(error.message).slice(0, 600));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
async function until(check, what, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(typeof what === 'function' ? await what() : what);
}

// A second "device": its own file system on the same account, for files written or changed elsewhere.
const dev = {
  write: (path, text, p = page) => p.evaluate(async ([path, text]) => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    const fs = new FileSystem(new ServerStore('/api/store.php'));
    const folder = path.slice(0, path.lastIndexOf('/'));
    if (folder === '/System') await fs.ensureFolder(folder, { hidden: true });
    await fs.writeFile(path, new TextEncoder().encode(text), folder === '/System' ? { hidden: true } : {});
  }, [path, text]),
  read: (path, p = page) => p.evaluate(async path => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    const fs = new FileSystem(new ServerStore('/api/store.php'));
    // A read that meets a save half way (the file's record replaced between the look-up and the read) tries again.
    for (let i = 0; ; i++) {
      try {
        return (await fs.exists(path)) ? new TextDecoder().decode(await fs.readFile(path)) : null;
      } catch (error) {
        if (i >= 4) throw error;
        await new Promise(r => setTimeout(r, 200));
      }
    }
  }, path),
};

const cal = (p = page) => p.locator('.win', { has: p.locator('.calendar-app') }).last();
const contacts = () => page.locator('.win', { has: page.locator('.contacts-app') }).last();
const dialog = (p = page) => p.locator('.dialog').last();
async function closeAll(p = page) {
  for (let i = 0; i < 40; i++) {
    if (await p.locator('.dialog').count()) {
      const b = dialog(p).getByRole('button', { name: /^(Discard|Cancel|Keep it|Keep|OK)$/ }).first();
      if (await b.count()) await b.click().catch(() => {});
      else await p.keyboard.press('Escape');
      await p.waitForTimeout(80);
      continue;
    }
    const wins = p.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click().catch(() => {});
    await p.waitForTimeout(120);
  }
}
async function openApp(label, p = page) {
  await closeAll(p);
  await p.locator('.start-btn').click();
  await p.locator('.start-filter').fill(label);
  await p.locator(`.start-menu [data-label="${label}"]`).first().click();
}
async function openCalendar(p = page) {
  await openApp('calendar', p);
  await cal(p).locator('.cal-cell').first().waitFor({ timeout: 20000 });
  return cal(p);
}
const chosenDay = (p = page) => cal(p).locator('.cal-cell.chosen').getAttribute('data-day');

const SETTINGS = '/System/calendar.json';
const goodSettings = JSON.stringify({
  own: { colour: 'blue', shown: true },
  subscriptions: [{ id: 'keepme1', name: 'Club calendar', url: 'https://club.invalid/club.ics', colour: 'teal', shown: true, every: 168, fetched: Date.parse('2026-11-26T00:00:00Z'), problem: '' }],
  holidays: { region: 'AU-NSW', publicOn: true, schoolOn: false, publicColour: 'red', schoolColour: 'green', publicShown: true, schoolShown: true },
}, null, 1);

console.log('Calendar and Contacts round-3 audit, against ' + BASE);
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

// ---- Midnight while the Calendar is open ----
await step('CAL3-P0-4: after midnight passes with the Calendar open, Today goes to the new day and New event is made on it', async () => {
  // Set just before midnight without running a long idle stretch (which would lock the screen).
  await page.clock.setSystemTime(new Date('2026-11-26T23:59:00+11:00'));
  const w = await openCalendar();
  eq(await chosenDay(), '2026-11-26', 'the day chosen at open');
  await page.clock.setSystemTime(new Date('2026-11-27T00:01:00+11:00'));
  await page.clock.runFor(1000);
  eq(await page.evaluate(() => new Date().getDate()), 27, 'the page clock is past midnight');
  await w.getByRole('button', { name: 'Today', exact: true }).click();
  await page.waitForTimeout(200);
  const day = await chosenDay();
  const marked = await w.locator('.cal-cell.today').getAttribute('data-day');
  eq({ chosen: day, marked }, { chosen: '2026-11-27', marked: '2026-11-27' }, 'Today after midnight');
});

// ---- The settings file: damaged, or unreadable for a moment ----
await step('CAL3-P0-5: a damaged calendar settings file is not replaced by the defaults on the next tick (subscriptions and holidays kept)', async () => {
  await closeAll();
  // Cut short (a save stopped half way, a sync program, another device).
  await dev.write(SETTINGS, goodSettings.slice(0, Math.floor(goodSettings.length * 0.7)));
  const w = await openCalendar();
  await w.locator('.cal-list-row[data-calendar="own"] input[type="checkbox"]').click();
  await page.waitForTimeout(1500);
  const after = await dev.read(SETTINGS);
  ok(after.includes('keepme1') && after.includes('AU-NSW'), `the settings file after one tick: ${after.slice(0, 300)}`);
});

await step('CAL3-P0-6: a settings read the server refuses for a moment (503) is not taken as "no settings" and saved over', async () => {
  await closeAll();
  await dev.write(SETTINGS, goodSettings);
  const w = await openCalendar();
  await w.locator('.cal-list-row[data-calendar="keepme1"]').waitFor();
  await page.route(/api\/store\.php\?key=/, route => (route.request().method() === 'GET'
    ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The server is busy. Try again in a moment."}' })
    : route.continue()));
  await w.locator('.cal-list-row[data-calendar="own"] input[type="checkbox"]').click();
  await page.waitForTimeout(1500);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  while (await page.locator('.dialog').count()) await dialog().getByRole('button').first().click();
  const after = await dev.read(SETTINGS);
  ok(after.includes('keepme1') && after.includes('AU-NSW'), `the settings file after one tick during a 503: ${after.slice(0, 300)}`);
});

// ---- Two tabs on one event ----
await step('CAL3-P0-7: two tabs editing one event: the later save keeps the earlier one\'s change (title from one, notes from the other)', async () => {
  await closeAll();
  await dev.write(SETTINGS, goodSettings);
  await dev.write('/Documents/Calendar.ics', ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:shared@here', 'DTSTART:20261203T100000', 'DTEND:20261203T110000', 'SUMMARY:Planning', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
  const page2 = await context.newPage();
  page2.on('pageerror', e => problems.push('tab 2 pageerror: ' + e.message));
  try {
    await page2.goto(BASE);
    await page2.locator('#desktop .item').first().waitFor({ timeout: 30000 });
    const open = async p => {
      const w = await openCalendar(p);
      await w.locator('.cal-cell[data-day="2026-12-03"]').click();
      await w.locator('.cal-side .cal-event', { hasText: 'Planning' }).click();
      await w.locator('[aria-label="What"]').waitFor();
      return w;
    };
    const a = await open(page);
    const b = await open(page2);
    await a.locator('[aria-label="What"]').fill('Planning, room changed');
    await a.getByRole('button', { name: 'Save', exact: true }).click();
    await until(async () => (await dev.read('/Documents/Calendar.ics')).includes('room changed'), 'tab 1 save reached the file');
    await b.locator('[aria-label="Notes"]').fill('Bring the budget');
    await b.getByRole('button', { name: 'Save', exact: true }).click();
    await until(async () => (await dev.read('/Documents/Calendar.ics')).includes('budget'), 'tab 2 save reached the file');
    const text = await dev.read('/Documents/Calendar.ics');
    const summary = /SUMMARY:(.*)/.exec(text)?.[1];
    const told = await page2.locator('.dialog').allInnerTexts();
    ok(summary?.includes('room changed') || told.some(t => /changed|another window|elsewhere/i.test(t)),
      `the file's title is now "${summary}": tab 1's change was thrown away with no word (dialogs in tab 2: ${JSON.stringify(told)})`);
  } finally {
    await page2.close();
  }
});

// ---- Subscriptions: hostile and extreme answers from the calendar site ----
async function addLink(url) {
  const w = cal();
  await w.getByRole('button', { name: 'Add by link...' }).click();
  await dialog().getByLabel('Calendar link').fill(url);
  await dialog().getByRole('button', { name: 'Add' }).click();
}
async function refusal(ms = 40000) {
  const d = page.locator('.dialog', { hasText: 'Could not add that calendar' });
  await d.waitFor({ timeout: ms });
  const text = await d.innerText();
  await d.getByRole('button', { name: 'OK' }).click();
  await page.locator('.dialog', { hasText: 'Add a calendar by its link' }).waitFor();
  await dialog().getByRole('button', { name: 'Cancel' }).click();
  return text;
}

await step('subscription: a redirect to another port on this computer is refused, and that listener is never asked', async () => {
  await closeAll();
  await dev.write(SETTINGS, JSON.stringify({ own: { colour: 'blue', shown: true }, subscriptions: [] }));
  await openCalendar();
  await addLink(`http://127.0.0.1:${SITE}/away.ics`);
  const text = await refusal();
  ok(/port|network|secure/i.test(text), text);
  eq(otherHits, 0, 'requests that reached the other listener');
});

await step('subscription: a redirect to another name for this computer (localhost) is refused', async () => {
  await addLink(`http://127.0.0.1:${SITE}/away-name.ics`);
  const text = await refusal();
  ok(/port|network|secure/i.test(text), text);
});

await step('subscription: a web page instead of a calendar is refused in words', async () => {
  await addLink(`http://127.0.0.1:${SITE}/page.ics`);
  ok(/web page/i.test(await refusal()), 'says it is a web page');
});

await step('subscription: an answer over 4 MB is refused in words', async () => {
  await addLink(`http://127.0.0.1:${SITE}/huge.ics`);
  ok(/larger than/i.test(await refusal()), 'says it is too large');
});

await step('subscription: a site that never finishes answering is given up on with a message, and the page stays usable meanwhile', async () => {
  const t0 = Date.now();
  await addLink(`http://127.0.0.1:${SITE}/slow.ics`);
  await page.waitForTimeout(1000);
  const t1 = Date.now();
  await page.evaluate(() => 1 + 1);
  ok(Date.now() - t1 < 1000, 'the page answered a script while waiting');
  const text = await refusal(45000);
  ok(/too long|could not be reached/i.test(text), text);
  ok(Date.now() - t0 < 45000, `took ${Date.now() - t0} ms`);
});

await step('subscription: text in a subscribed calendar (its name, title, notes, place) never runs as script', async () => {
  await addLink(`http://127.0.0.1:${SITE}/hostile.ics`);
  const w = cal();
  await w.locator('.cal-list-row:not([data-calendar="own"])').first().waitFor({ timeout: 20000 });
  await w.locator('.cal-cell[data-day="2026-11-30"]').click();
  await w.locator('.cal-side .cal-event').first().click();
  await w.locator('.cal-side').hover();
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => window.__calHit ?? null), null, 'script ran');
  ok((await w.locator('.cal-side h3').innerText()).includes('<img'), 'the title is shown as letters');
});

// ---- Deleting one showing of a repeat ----
await info('CAL3-P1-7: deleting one showing of a weekly event asks "this one or all"', async () => {
  await closeAll();
  await dev.write(SETTINGS, JSON.stringify({ own: { colour: 'blue', shown: true }, subscriptions: [] }));
  await dev.write('/Documents/Calendar.ics', ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:weekly@here', 'DTSTART:20261125T100000', 'RRULE:FREQ=WEEKLY', 'SUMMARY:Choir', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
  const w = await openCalendar();
  await w.locator('.cal-cell[data-day="2026-12-02"]').click();
  await w.locator('.cal-side .cal-event', { hasText: 'Choir' }).click();
  await w.getByRole('button', { name: 'Delete', exact: true }).click();
  const text = await dialog().innerText();
  await dialog().getByRole('button', { name: 'Keep it' }).click();
  ok(/this one|only this|this showing|this event only/i.test(text), `the question offers only all: "${text.replace(/\s+/g, ' ')}"`);
});

// ---- Keyboard and phone width ----
await info('CAL3-P1-8: keyboard alone: Tab to an event, open it, Delete; Enter in the question does not delete', async () => {
  const w = cal();
  await w.locator('.cal-cell.chosen').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.classList.contains('cal-event'))) break;
  }
  ok(await page.evaluate(() => document.activeElement?.classList.contains('cal-event')), 'Tab never reached the day\'s event');
  await page.keyboard.press('Enter');
  await w.locator('[aria-label="What"]').waitFor();
  const del = w.getByRole('button', { name: 'Delete', exact: true });
  await del.focus();
  await page.keyboard.press('Enter');
  await dialog().waitFor();
  const focused = await page.evaluate(() => document.activeElement?.textContent ?? '');
  await dialog().getByRole('button', { name: 'Keep it' }).click();
  ok(!/^Delete$/.test(focused.trim()), `the danger button has the focus in the question: "${focused}"`);
});

await info('CAL3-P1-9: at phone width (375) the Calendar has no sideways scroll and the day list is reachable', async () => {
  await closeAll();
  await page.setViewportSize({ width: 375, height: 740 });
  try {
    const w = await openCalendar();
    const over = await w.evaluate(el => {
      const root = el.querySelector('.calendar-app');
      return { scroll: root.scrollWidth, client: root.clientWidth, right: el.getBoundingClientRect().right };
    });
    ok(over.scroll <= over.client + 2 && over.right <= 377, `widths ${JSON.stringify(over)}`);
  } finally {
    await page.setViewportSize({ width: 1360, height: 860 });
  }
});

// ---- Contacts ----
await step('Contacts: text from an imported .vcf (name, notes, groups, photo link) never runs as script', async () => {
  await closeAll();
  await dev.write('/Documents/Contacts.vcf', ['BEGIN:VCARD', 'VERSION:3.0', 'UID:h1', 'FN:<img src=x onerror="window.__vcfHit=1">', 'NOTE:<script>window.__vcfHit=2</script>',
    'CATEGORIES:<b onmouseover="window.__vcfHit=3">grp</b>', 'PHOTO;VALUE=URI:javascript:window.__vcfHit=4', 'X-TOMLINOS-DESCRIPTION:<svg onload="window.__vcfHit=5">', 'END:VCARD', ''].join('\r\n'));
  await openApp('contacts');
  await contacts().locator('.person-row').first().click();
  await contacts().locator('.person').hover();
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => window.__vcfHit ?? null), null, 'script ran');
  ok((await contacts().locator('.person h2').innerText()).includes('<img'), 'the name is shown as letters');
});

await info('CAL3-P1-10: Contacts has File > Import and Export of .vcf files (as the Calendar has for .ics)', async () => {
  await contacts().locator('.cbar-title[data-menu="File"]').click();
  const items = await page.locator('.menu .menu-item').allInnerTexts();
  await page.keyboard.press('Escape');
  ok(items.some(t => /Import/i.test(t)) && items.some(t => /Export/i.test(t)), `File menu: ${items.join(' | ').replace(/\s+/g, ' ')}`);
});

// Last before the summary: it can freeze the page for minutes.
await step('CAL3-P0-8: a subscribed club calendar of 400 term-long yearly events does not freeze the page (a click on a day answers in under 3 s)', async () => {
  await closeAll();
  await dev.write(SETTINGS, JSON.stringify({ own: { colour: 'blue', shown: true }, subscriptions: [] }));
  await openCalendar();
  await addLink(`http://127.0.0.1:${SITE}/terms.ics`);
  const w = cal();
  await w.locator('.cal-list-row', { hasText: 'Terms' }).waitFor({ timeout: 110000 });
  const t0 = Date.now();
  await w.locator('.cal-cell[data-day="2026-12-02"]').click();
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(null))));
  const ms = Date.now() - t0;
  ok(ms < 3000, `one click on a day took ${ms} ms (the page is frozen meanwhile)`);
});

await step('no uncaught page errors', async () => {
  eq(problems, [], 'page errors');
});

for (const t of hung) clearInterval(t);
site.closeAllConnections?.();
site.close();
other.close();
console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
for (const f of failures) console.log('  failed: ' + f);
await browser.close();
process.exit(failures.length ? 1 : 0);
