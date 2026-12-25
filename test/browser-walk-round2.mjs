// Faults from the app walk (25 Dec 2026), second round of fixes, that only show in a real Chrome: each step is named by
// its fault ID and failed before its fix. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the
// owner), and `npm run build` done.
//   node test/browser-walk-round2.mjs [http://127.0.0.1:3138] [screenshot folder]
// ONLY=<words> runs just the steps whose names hold them (and the set-up).
import { chromium } from 'playwright-core';
import { startFakeMail, USER as MAIL_USER, PASS as MAIL_PASS } from './fake-mail.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3138';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
let passed = 0;
const failures = [];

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

const fake = await startFakeMail({ imap: 3143, smtp: 3587 });
fake.boxes.Drafts = { validity: 9, next: 1, msgs: [] };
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
/** Writes a file straight into the person's store, as a test set-up (not through an app). */
const fsWrite = (path, text) =>
  page.evaluate(
    async ([p, t]) => {
      const { FileSystem } = await import('/app/fs/fs.js');
      const { ServerStore } = await import('/app/store/server-store.js');
      const fs = new FileSystem(new ServerStore('api/store.php'));
      await fs.ensureFolder(p.slice(0, p.lastIndexOf('/')) || '/');
      await fs.writeText(p, t);
    },
    [path, text],
  );
const fsRead = path =>
  page.evaluate(async p => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    const fs = new FileSystem(new ServerStore('api/store.php'));
    return (await fs.exists(p)) ? fs.readText(p) : null;
  }, path);

console.log('Walk fixes, round 2, against ' + BASE);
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

// ---- Light Code (W12) ----

const lcWin = () => page.locator('.win', { has: page.locator('.npp') }).last();
const lcSelected = () =>
  lcWin()
    .locator('.cm-editor')
    .evaluate(async el => {
      const v = (await import('/vendor/codemirror.js')).EditorView.findFromDOM(el);
      const s = v.state.selection.main;
      return v.state.sliceDoc(s.from, s.to);
    });

await step('W12-P2-2: a Find in files hit clicked in a tab with changes not saved selects the match, not the old offsets', async () => {
  await fsWrite('/Documents/w12/edit.txt', 'xx needle yy\n');
  await openApp('light code');
  await lcWin().locator('.cm-content').waitFor({ timeout: 20000 });
  await lcWin().locator('.cm-content').click();
  await page.keyboard.press('Control+o');
  await D().last().waitFor();
  await page.waitForTimeout(400);
  if (!(await D().last().getByText('edit.txt', { exact: true }).count())) await D().last().getByText('w12', { exact: true }).first().dblclick();
  await D().last().getByText('edit.txt', { exact: true }).first().dblclick();
  await lcWin().locator('.npp-tab-name', { hasText: 'edit.txt' }).waitFor({ timeout: 15000 });
  await lcWin().locator('.cm-content').click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('NEW LINE\n');
  await page.keyboard.press('Control+Shift+F');
  await lcWin().locator('input[aria-label="Find in files"]').fill('needle');
  await lcWin().getByRole('button', { name: 'Find all' }).click();
  await page.waitForFunction(() => !/Searching/.test(document.querySelector('.npp-found-note')?.textContent ?? ''), null, { timeout: 30000 });
  await lcWin().locator('.npp-found-file', { hasText: 'edit.txt' }).locator('.npp-found-hit').first().click();
  await page.waitForTimeout(500);
  eq(await lcSelected(), 'needle', 'the text chosen in the edited tab');
});


// ---- Mail (W13), against the stand-in mail server (test/fake-mail.mjs) on its fixed ports ----

const mailWin = () => page.locator('.win', { has: page.locator('.mail') });
const composeWin = () => page.locator('.win', { has: page.locator('.compose') }).last();
const deliveredWith = s => fake.delivered.filter(d => d.raw.includes(`Subject: ${s}`));

async function mailReady() {
  await openApp('mail');
  const w = mailWin();
  await Promise.race([w.locator('.mail-setup').waitFor({ timeout: 20000 }), w.locator('.mail-row').first().waitFor({ timeout: 20000 })]);
  if (await w.locator('.mail-setup').isVisible()) {
    await w.getByLabel('Email address', { exact: true }).fill(MAIL_USER);
    await w.getByLabel('Provider', { exact: true }).selectOption('other');
    await w.getByLabel('Password', { exact: true }).fill(MAIL_PASS);
    if (!(await w.locator('.mail-adv').evaluate(d => d.open))) await w.locator('.mail-adv summary').click();
    const servers = w.locator('.mail-servers');
    await servers.getByLabel('Server').nth(0).fill('127.0.0.1');
    await servers.getByLabel('Port').nth(0).fill('3143');
    await servers.getByLabel('Security').nth(0).selectOption('none');
    await servers.getByLabel('Server').nth(1).fill('127.0.0.1');
    await servers.getByLabel('Port').nth(1).fill('3587');
    await servers.getByLabel('Security').nth(1).selectOption('none');
    await w.getByRole('button', { name: 'Test and save' }).click();
  }
  await w.locator('.mail-row').first().waitFor({ timeout: 20000 });
  await w.getByRole('button', { name: '✉ New' }).click();
  await composeWin().locator('.compose-text').waitFor();
  return composeWin();
}

await step('W13-P2-5: the subject box takes no more than the 500 letters a draft keeps', async () => {
  const c = await mailReady();
  await c.getByLabel('Subject').fill('');
  await c.getByLabel('Subject').pressSequentially('s'.repeat(520), { delay: 0 });
  eq((await c.getByLabel('Subject').inputValue()).length, 500, 'letters in the subject box');
});

await step('W13-P2-6: Send pressed while a draft is being saved sends once the save is done, instead of doing nothing', async () => {
  const c = await mailReady();
  await c.getByLabel('To').fill('after@example.org');
  await c.getByLabel('Subject').fill('Sent after the draft');
  await c.locator('.compose-text').fill('Hello.');
  await page.route(/mail\.php\?op=draft/, async route => {
    await new Promise(r => setTimeout(r, 2000));
    await route.continue();
  });
  await c.getByRole('button', { name: /Save draft/ }).click();
  await c.locator('.statusbar', { hasText: 'Saving in Drafts' }).waitFor();
  await c.getByRole('button', { name: 'Send', exact: true }).click();
  for (let i = 0; i < 60 && !deliveredWith('Sent after the draft').length; i++) await page.waitForTimeout(250);
  eq(deliveredWith('Sent after the draft').length, 1, 'messages delivered');
});


// ---- Calendar (W14) ----

await step('W14-P1-1: opening a Calendar.ics cut short part way through its last event says it looks cut off', async () => {
  const cut = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//walk//EN\r\nBEGIN:VEVENT\r\nUID:a@walk\r\nDTSTART;VALUE=DATE:20270510\r\nSUMMARY:First\r\nEND:VEVENT\r\n'
    + 'BEGIN:VEVENT\r\nUID:b@walk\r\nDTSTART;VALUE=DATE:20270511\r\nSUMMARY:Second\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGG';
  await fsWrite('/Documents/Calendar.ics', cut);
  await openApp('calendar');
  const cal = page.locator('.win', { has: page.locator('.calendar-app') }).last();
  await cal.locator('.cal-cell').first().waitFor();
  await D().last().waitFor({ timeout: 5000 }).catch(() => {});
  const words = (await D().count()) ? await D().last().innerText() : '(no box)';
  ok(/looks cut off/.test(words), 'what was said on opening: ' + words.replace(/\s+/g, ' '));
  await D().last().getByRole('button', { name: 'OK' }).click();
  await fsWrite('/Documents/Calendar.ics', 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//walk//EN\r\nEND:VCALENDAR\r\n');
});


// ---- Contacts (W15) ----

const vcard = (...cards) => cards.map(c => ['BEGIN:VCARD', 'VERSION:3.0', ...c, 'END:VCARD'].join('\r\n')).join('\r\n') + '\r\n';
const contactsWin = () => page.locator('.win', { has: page.locator('.contacts-app') }).last();
async function openContacts(text) {
  await fsWrite('/Documents/Contacts.vcf', text);
  await openApp('contacts');
  await contactsWin().locator('.person-row').first().waitFor({ timeout: 15000 });
  return contactsWin();
}

await step('W15-P1-1: choosing another person while a save is slow asks nothing, and that person is shown after the save', async () => {
  const w = await openContacts(vcard(['UID:a@walk', 'FN:Ann Able', 'N:Able;Ann;;;'], ['UID:b@walk', 'FN:Bob Brown', 'N:Brown;Bob;;;']));
  await w.locator('.person-row', { hasText: 'Ann Able' }).click();
  await page.keyboard.press('F2');
  await w.getByLabel('Job title').fill('Gardener');
  await page.route(/store\.php/, async route => {
    if (route.request().method() === 'POST') await new Promise(r => setTimeout(r, 2500));
    await route.continue();
  });
  await w.locator('.person').getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(300);
  await w.locator('.person-row', { hasText: 'Bob Brown' }).click();
  await page.waitForTimeout(400);
  const asked = (await D().count()) ? (await D().last().innerText()).replace(/\s+/g, ' ') : '';
  if (asked) await D().last().getByRole('button', { name: 'Discard' }).click();
  eq(asked, '', 'what was asked while the save was on its way');
  await page.waitForTimeout(3500);
  eq(await w.locator('.person h2').innerText(), 'Bob Brown', 'the card shown after the save');
  ok(/Gardener/.test(await fsRead('/Documents/Contacts.vcf')), 'the change was saved');
});

await step('W15-P2-4: a birthday given without a year can be removed in the form', async () => {
  const w = await openContacts(vcard(['UID:c@walk', 'FN:Cass Cole', 'N:Cole;Cass;;;', 'BDAY:--0415']));
  await w.locator('.person-row', { hasText: 'Cass Cole' }).click();
  ok(/April/.test(await w.locator('.person-facts').innerText()), 'the birthday shows before');
  await page.keyboard.press('F2');
  await w.getByLabel(/Remove the birthday/).check();
  await w.locator('.person').getByRole('button', { name: 'Save' }).click();
  await w.locator('.person h2', { hasText: 'Cass Cole' }).waitFor();
  ok(!/BDAY/.test(await fsRead('/Documents/Contacts.vcf')), 'the file still holds a birthday');
  ok(!/April/.test(await w.locator('.person').innerText()), 'the card still shows a birthday');
});

await step('W15-P2-5: the filter strip is one Tab stop, and the arrow keys move along it', async () => {
  const w = await openContacts(vcard(['UID:d@walk', 'FN:Dee Dale', 'N:Dale;Dee;;;', 'CATEGORIES:Work']));
  const buttons = w.locator('.contacts-filters button');
  const stops = await buttons.evaluateAll(bs => bs.filter(b => b.tabIndex >= 0).map(b => b.textContent));
  eq(stops.length, 1, 'Tab stops in the strip (' + stops.join(', ') + ')');
  await buttons.first().focus();
  await page.keyboard.press('ArrowRight');
  const at = await page.evaluate(() => document.activeElement?.textContent ?? '');
  ok(/Favourites/.test(at), 'ArrowRight moved to: ' + at);
  await page.keyboard.press('End');
  ok(await buttons.last().evaluate(b => document.activeElement === b), 'End goes to the last');
  await page.keyboard.press('Home');
  ok(await buttons.first().evaluate(b => document.activeElement === b), 'Home goes to the first');
});


// ---- My Projects (W16) ----

const projWin = () => page.locator('.win', { has: page.locator('.projects-app') }).last();
const projRow = name => projWin().locator('.proj-row', { has: page.locator('.proj-name', { hasText: name }) });

await step('W16-P1-2: a booking whose answer was lost is checked against the calendar: the row shows it, and nothing says to save again', async () => {
  await openApp('my projects');
  await projWin().locator('.proj-heading, .proj-page').first().waitFor({ timeout: 15000 });
  await projWin().getByRole('button', { name: 'Add project' }).first().click();
  await D().last().getByLabel('Name').fill('Lost reply row');
  await D().last().getByRole('button', { name: 'Add' }).click();
  await projRow('Lost reply row').first().waitFor();
  await projRow('Lost reply row').getByRole('button', { name: 'Add new feature' }).click();
  await D().last().getByLabel('What').waitFor();
  // The server takes the save, but its answer never comes back.
  await page.route(/store\.php/, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch().catch(() => {});
    return route.abort('connectionreset');
  });
  await D().last().getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(2500);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const said = (await D().count()) ? (await D().last().innerText()).replace(/\s+/g, ' ') : '';
  if (said) await D().last().getByRole('button', { name: 'OK' }).click().catch(() => {});
  const calendar = (await fsRead('/Documents/Calendar.ics')) ?? '';
  eq(calendar.split('BEGIN:VEVENT').length - 1 >= 1 && /Lost reply row/.test(calendar), true, 'the calendar holds the booking');
  ok(!/save again/i.test(said), 'a box says to save again: ' + said);
  const next = await projRow('Lost reply row').locator('.proj-next').innerText();
  ok(!/Nothing booked/.test(next), 'the row says: ' + next);
});


// ---- Panel (W17) ----

const panelWin = () => page.locator('.win', { has: page.locator('.panel-app') }).last();
const panelTile = name => panelWin().locator('.panel-tile', { has: page.locator('h3', { hasText: name }) });
const two = n => String(n).padStart(2, '0');
const todayIcs = () => { const d = new Date(); return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`; };
const allDayIcs = (uid, title) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//walk//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;VALUE=DATE:${todayIcs()}\r\nSUMMARY:${title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const fsWriteBytes = (path, bytes) =>
  page.evaluate(
    async ([p, b]) => {
      const { FileSystem } = await import('/app/fs/fs.js');
      const { ServerStore } = await import('/app/store/server-store.js');
      const fs = new FileSystem(new ServerStore('api/store.php'));
      await fs.ensureFolder(p.slice(0, p.lastIndexOf('/')));
      await fs.writeFile(p, new Uint8Array(b));
    },
    [path, bytes],
  );
/** What another tab saying "these folders changed" does: the desktop reads them again. */
const otherTabChanged = paths => page.evaluate(ps => new BroadcastChannel('tomlinos-changes').postMessage(ps), paths);

await step('W17-P1-3: the Today tile shows what Calendar shows: a Calendar.ics saved in UTF-16, and a subscribed calendar', async () => {
  const text = allDayIcs('u16@walk', 'Sixteen bit day');
  await fsWriteBytes('/Documents/Calendar.ics', [0xff, 0xfe, ...[...text].flatMap(c => [c.charCodeAt(0), 0])]);
  await fsWrite('/System/calendar-subscriptions/w17club.ics', allDayIcs('club@walk', 'Club night'));
  await fsWrite('/System/calendar.json', JSON.stringify({ own: { colour: 'blue', shown: true }, subscriptions: [{ id: 'w17club', name: 'Club', url: 'https://example.org/club.ics', colour: 'green', shown: true, every: 168, fetched: Date.now(), problem: '' }], holidays: { region: '', publicOn: false, schoolOn: false, publicColour: 'red', schoolColour: 'green', publicShown: true, schoolShown: true } }));
  await openApp('panel');
  const today = panelTile('Today');
  await today.locator('.panel-day').first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(800);
  const words = (await today.innerText()).replace(/\s+/g, ' ');
  ok(/Sixteen bit day/.test(words), 'the UTF-16 calendar is not on the tile: ' + words);
  ok(/Club night/.test(words), 'the subscribed calendar is not on the tile: ' + words);
});

await step('W17-P1-4: a calendar read that fails is said on the Today tile, not shown as an empty day', async () => {
  await fsWrite('/Documents/Calendar.ics', allDayIcs('real@walk', 'Real meeting'));
  await openApp('panel');
  const today = panelTile('Today');
  await today.locator('.panel-row', { hasText: 'Real meeting' }).waitFor({ timeout: 15000 });
  await page.route(/api\/store\.php\?key=/, r => (r.request().method() === 'GET' && !/key=%2F&/.test(r.request().url()) ? r.fulfill({ status: 503, body: 'busy' }) : r.continue()));
  await otherTabChanged(['/Documents']);
  await page.waitForTimeout(2000);
  const words = (await today.innerText()).replace(/\s+/g, ' ');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  ok(!/Nothing on the calendar today/.test(words), 'a refused read is shown as an empty day: ' + words);
  ok(/could not be read/.test(words), 'the tile does not say the calendar could not be read: ' + words);
});

await step('W17-P1-5 (c): the keyboard on a Recent files row stays in the tile when the tile is drawn again', async () => {
  await fsWrite('/Documents/first.txt', 'one');
  await openApp('panel');
  const recent = panelTile('Recent files');
  await recent.locator('button.panel-row-btn').first().waitFor({ timeout: 15000 });
  await recent.locator('button.panel-row-btn').first().focus();
  await fsWrite('/Documents/second.txt', 'two');
  await otherTabChanged(['/Documents']);
  await recent.locator('button.panel-row-btn', { hasText: 'second.txt' }).waitFor({ timeout: 10000 });
  const where = await page.evaluate(() => (document.activeElement === document.body ? 'the page body' : document.activeElement?.closest('.panel-tile')?.querySelector('h3')?.textContent ?? document.activeElement?.className));
  eq(where, 'Recent files', 'where the keyboard is after the redraw');
});


// ---- Chat (W18), two accounts ----

const BEA_PASS = 'meadow-copper-violet-31';
const chatWin = (p = page) => p.locator('.win', { has: p.locator('.chat-app') }).last();
let pageB = null;
async function openAppOn(p, label) {
  if (!(await p.locator('.start-filter').isVisible())) await p.locator('.start-btn').click();
  await p.locator('.start-filter').fill(label);
  await p.locator(`.start-menu [data-label="${label}"]`).first().click();
}

await step('W18 set-up: a second account (bea) signed in in a second browser', async () => {
  const made = await page.evaluate(async ([pass, next]) => {
    const r = await fetch('/api/auth.php?op=user-create', { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'bea', next, password: pass, display: 'Bea' }) });
    return r.status + ' ' + (await r.text()).slice(0, 200);
  }, [PASS, BEA_PASS]);
  ok(made.startsWith('200'), 'user-create: ' + made);
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  pageB = await ctxB.newPage();
  pageB.on('pageerror', e => problems.push('B pageerror: ' + e.message));
  await pageB.goto(BASE);
  await pageB.getByText('Log in for more').click({ timeout: 20000 }).catch(() => {});
  await pageB.locator('.gate input[autocomplete=username]').fill('bea', { timeout: 20000 });
  await pageB.locator('.gate input[type=password]').fill(BEA_PASS);
  await pageB.locator('.gate-go').click();
  for (let i = 0; i < 6; i++) {
    if (await pageB.locator('#desktop .item').first().isVisible().catch(() => false)) break;
    const h1 = await pageB.locator('.gate h1').innerText().catch(() => '');
    if (await pageB.getByText('Before your desktop opens').isVisible().catch(() => false)) {
      await pageB.getByLabel('Encrypt my files').uncheck().catch(() => {});
      await pageB.getByRole('button', { name: 'Continue' }).click();
    } else if (/recovery key/i.test(h1)) {
      await pageB.locator('.gate .check-row input').check();
      await pageB.getByRole('button', { name: 'Continue' }).click();
    }
    await pageB.waitForTimeout(1500);
  }
  await pageB.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

await step('W18-P1-3: a message that arrives while Chat is minimised on that conversation stays unread and is told, until Chat is seen', async () => {
  ok(pageB, 'set-up: bea is signed in');
  await openApp('chat');
  await openAppOn(pageB, 'chat');
  const a = chatWin(page);
  const b = chatWin(pageB);
  await page.waitForTimeout(9000); // both hand out keys
  await a.getByRole('tab', { name: /Direct/ }).click();
  await a.locator('.chat-person', { hasText: 'Bea' }).click();
  const box = a.getByLabel('Message', { exact: true });
  for (let i = 0; i < 20 && (await box.isDisabled()); i++) await page.waitForTimeout(500);
  await box.fill('first hello');
  await box.press('Enter');
  await b.getByRole('tab', { name: /Direct/ }).click();
  await b.locator('.chat-person', { hasText: 'Sample Owner' }).click();
  await b.locator('.chat-msg .chat-text', { hasText: 'first hello' }).waitFor({ timeout: 15000 });
  const dmUnread = () => pageB.evaluate(async () => {
    const st = await (await fetch('/api/chat.php?op=state', { headers: { 'X-Desktop-Store': '1' } })).json();
    return Object.entries(st.convs).filter(([c]) => c.startsWith('dm-')).map(([, v]) => v.unread);
  });
  // Seen on screen: read (once the count has caught up), before Chat is minimised.
  for (let i = 0; i < 30 && JSON.stringify(await dmUnread()) !== '[0]'; i++) await pageB.waitForTimeout(500);
  eq(await dmUnread(), [0], 'set-up: the first message is read while on screen');
  await b.getByRole('button', { name: 'Minimise' }).first().click();
  await box.fill('while you were away');
  await box.press('Enter');
  await a.locator('.chat-msg.mine .chat-text', { hasText: 'while you were away' }).waitFor({ timeout: 10000 });
  const told = await pageB.locator('.toast', { hasText: 'New message' }).first().waitFor({ timeout: 12000 }).then(() => true, () => false);
  await pageB.waitForTimeout(3000);
  const unread = await pageB.evaluate(async () => {
    const r = await fetch('/api/chat.php?op=state', { headers: { 'X-Desktop-Store': '1' } });
    const s = await r.json();
    return Object.entries(s.convs).filter(([c]) => c.startsWith('dm-')).map(([, v]) => v.unread);
  });
  eq(unread, [1], 'unread at bea\'s after 9 s minimised');
  ok(told, 'no "New message" notice showed at bea\'s');
  // Chat brought back: now it is seen.
  await pageB.locator('.task', { hasText: 'Chat' }).first().click();
  await pageB.waitForTimeout(4000);
  const after = await pageB.evaluate(async () => {
    const s = await (await fetch('/api/chat.php?op=state', { headers: { 'X-Desktop-Store': '1' } })).json();
    return Object.entries(s.convs).filter(([c]) => c.startsWith('dm-')).map(([, v]) => v.unread);
  });
  eq(after, [0], 'unread once Chat is back on screen');
});


// ---- Settings (W19), two tabs of one sign-in ----

await step('W19-P1-3: a background and Recycle Bin days chosen in one tab show in a second tab without a reload', async () => {
  const pageTwo = await context.newPage();
  try {
    await pageTwo.goto(BASE);
    await pageTwo.locator('#desktop .item').first().waitFor({ timeout: 20000 });
    await openAppOn(pageTwo, 'settings');
    const two = pageTwo.locator('.win', { has: pageTwo.locator('.settings') }).last();
    await two.getByLabel('Days to keep deleted items').waitFor();
    await openApp('settings');
    const one = page.locator('.win', { has: page.locator('.settings') }).last();
    await one.locator('.swatch[data-colour="#2f7f86"]').click();
    await one.getByLabel('Clear old items').selectOption('days');
    await one.getByLabel('Days to keep deleted items').fill('45');
    await one.getByLabel('Days to keep deleted items').press('Enter');
    await one.getByLabel('Days to keep deleted items').blur();
    await page.waitForTimeout(3000);
    const colour = await pageTwo.evaluate(() => getComputedStyle(document.getElementById('wallpaper')).backgroundColor);
    eq(colour, 'rgb(47, 127, 134)', 'the second tab\'s background (teal)');
    eq(await two.getByLabel('Days to keep deleted items').inputValue(), '45', 'the second tab\'s Settings says');
  } finally {
    await pageTwo.close();
  }
});


// ---- My account (W20), two tabs of one sign-in. Last: it turns two-step sign-in on for the owner. ----

/** The authenticator's code for a base32 secret now (RFC 6238, 30 s, 6 digits). */
async function totpNow(secret) {
  const { createHmac } = await import('node:crypto');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret.replace(/[\s=]/g, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

await step('W20-P1-3: a My account window drawn before two-step was turned on in another tab asks for the code, instead of saying the code is wrong', async () => {
  await openApp('my account');
  const one = page.locator('.win', { has: page.locator('.account') }).last();
  await one.getByRole('button', { name: 'Set a PIN...' }).waitFor();
  const pageTwo = await context.newPage();
  let recovery = '';
  try {
    await pageTwo.goto(BASE);
    await pageTwo.locator('#desktop .item').first().waitFor({ timeout: 20000 });
    await openAppOn(pageTwo, 'my account');
    const two = pageTwo.locator('.win', { has: pageTwo.locator('.account') }).last();
    const tile = two.locator('.acct-tile', { has: pageTwo.locator('h2', { hasText: 'Two-step' }) });
    await tile.getByRole('button', { name: 'Turn on...' }).click();
    await tile.locator('.acct-form input[autocomplete=current-password]').fill(PASS);
    await tile.getByRole('button', { name: 'Next' }).click();
    const secret = await tile.locator('.acct-secret').innerText();
    await tile.locator('.acct-form input[maxlength="6"]').fill(await totpNow(secret));
    await tile.getByRole('button', { name: 'Turn on', exact: true }).click();
    await tile.locator('.acct-codes li').first().waitFor();
    recovery = (await tile.locator('.acct-codes li').first().innerText()).trim();
  } finally {
    await pageTwo.close();
  }
  // Tab one, drawn before: set a PIN.
  await one.getByRole('button', { name: 'Set a PIN...' }).click();
  const form = one.locator('.acct-form');
  await form.locator('input[autocomplete=current-password]').fill(PASS);
  await form.locator('input[maxlength="4"]').fill('4821');
  await form.getByRole('button', { name: 'Save PIN' }).click();
  await page.waitForTimeout(1500);
  const said = (await form.locator('.dialog-problem, .acct-problem, [role=alert]').allInnerTexts()).join(' ');
  ok(!/not right/.test(said), 'it says the code is wrong: ' + said);
  ok(await form.locator('.acct-code-row').isVisible(), 'no code box shows');
  await form.locator('.acct-code-row input').fill(recovery);
  await form.getByRole('button', { name: 'Save PIN' }).click();
  const pinTile = one.locator('.acct-tile', { has: page.locator('h2', { hasText: 'Screen PIN' }) });
  await pinTile.locator('.acct-state', { hasText: /^Set\.$/ }).waitFor({ timeout: 10000 });
});

// ---- (new steps go above this line) ----

await closeAll();
await browser.close();
if (problems.length) console.log('page errors:\n  ' + problems.join('\n  '));
console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
process.exit(failures.length ? 1 : 0);
