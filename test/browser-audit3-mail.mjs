// Deep audit round 3 of Mail (MAI3) in a real Chrome, against the stand-in mail server (test/fake-mail.mjs) on this
// unit's ports. Needs `npm run build` and a PHP server on a FRESH, EMPTY data folder, started with
// DESKTOP_MAIL_ALLOW_HOSTS listing 127.0.0.1:3143 and 127.0.0.1:3587, and DESKTOP_MAIL_ALLOW_PLAIN=1 (the runner does it):
//   PATH="<folder holding php>:$PATH" SUITES="audit3-mail" TEST_PORT=3508 bash tools/run-browser-tests.sh <temp folder>
// Steps named P0 fail now and pass once the fault is fixed; P1 and P2 steps print an "info" line instead of failing.
// Every server failure here is a stub (page.route), so nothing is sent anywhere but the stand-in.
import { chromium } from 'playwright-core';
import { startFakeMail, USER as MAIL_USER, PASS as MAIL_PASS } from './fake-mail.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3508';
const IMAP = Number(process.env.MAIL_IMAP_PORT ?? 3143);
const SMTP = Number(process.env.MAIL_SMTP_PORT ?? 3587);
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'quarry-lantern-meadow-61';
let passed = 0;
const failures = [];
const infos = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 600) + (await leftovers()));
  }
}
/** A dialog left open by a failed step is named and closed, so the next step starts clean. */
async function leftovers() {
  let said = '\n       (windows: ' + (await page.locator('.win .win-title').allInnerTexts().catch(() => [])).join(' | ') + '; status lines: ' + (await page.locator('.win .statusbar').allInnerTexts().catch(() => [])).join(' | ') + ')';
  if (process.env.MAI3_SHOTS) await page.screenshot({ path: `${process.env.MAI3_SHOTS}/shot-${Date.now()}.png` }).catch(() => {});
  for (let i = 0; i < 4 && (await page.locator('.dialog').count()); i++) {
    said += '\n       (dialog left open: ' + (await page.locator('.dialog').last().innerText()).replace(/\s+/g, ' ').slice(0, 200) + ')';
    const d = page.locator('.dialog').last();
    const out = d.getByRole('button', { name: /without saving|Discard|Close anyway|^OK$|^Close$/ });
    if (await out.count()) await out.first().click().catch(() => {});
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  }
  await closeCompose().catch(() => {});
  return said;
}
/** A P1/P2 step: a fault found is printed as "info", not counted as a failure. */
async function lesser(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    passed++;
    infos.push(name);
    console.log('  info ' + name + '\n       ' + String(error.message).slice(0, 600) + (await leftovers()));
  }
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const msg = (head, body) => head.join('\r\n') + '\r\n\r\n' + body + '\r\n';
const fake = await startFakeMail({ imap: IMAP, smtp: SMTP });
const add = (box, raw, seen = false, flags = []) => {
  const b = fake.boxes[box];
  b.msgs.push({ uid: b.next++, raw, flags: new Set([...(seen ? ['\\Seen'] : []), ...flags]), date: new Date() });
};
fake.boxes.Drafts = { validity: 9, next: 1, msgs: [] };
// An HTML draft written in another mail program, with a picture inside its text.
add('Drafts', msg(['From: ' + MAIL_USER, 'To: zed@example.org', 'Subject: Draft with a picture', 'MIME-Version: 1.0', 'Content-Type: multipart/related; boundary="R1"'],
  ['--R1', 'Content-Type: text/html; charset=utf-8', '', '<p>Here is the <b>plan</b>:</p><img src="cid:plan1@x" alt="plan"><p>More words.</p>', '--R1', 'Content-Type: image/png', 'Content-ID: <plan1@x>', 'Content-Disposition: inline', 'Content-Transfer-Encoding: base64', '',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', '--R1--'].join('\r\n')), true, ['\\Draft']);
// A plain draft, for opening by a double-click (MAIL-NEW-1).
add('Drafts', msg(['From: ' + MAIL_USER, 'To: kit@example.org', 'Subject: Double-click draft', 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8'], 'Words of the draft.'), true, ['\\Draft']);
// HTML that tries every way to run, load from the web, or reach the desktop page.
add('INBOX', msg(['From: Promo <promo@shop.example>', 'To: ' + MAIL_USER, 'Subject: Hostile layout', 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8'], [
  '<html><head><base href="https://base.tracker.invalid/"><meta http-equiv="refresh" content="0;url=https://refresh.tracker.invalid/">',
  '<link rel="stylesheet" href="https://css.tracker.invalid/a.css"><style>@import url(https://import.tracker.invalid/b.css); p{background:url(https://bg.tracker.invalid/c.png)}</style></head>',
  '<body background="https://body.tracker.invalid/d.png" onload="window.__mai3=1">',
  '<p id="desktop" class="win" style="position:fixed;inset:0;background:url(https://style.tracker.invalid/e.png)">Hello</p>',
  '<img src="https://img.tracker.invalid/f.gif" alt="logo"><img srcset="https://srcset.tracker.invalid/g.gif 1x" src="x" onerror="window.__mai3=2">',
  '<picture><source srcset="https://source.tracker.invalid/h.gif"><img src="cid:none"></picture>',
  '<table background="https://table.tracker.invalid/i.png"><tr><td background="https://td.tracker.invalid/j.png">cell</td></tr></table>',
  '<video poster="https://poster.tracker.invalid/k.png" src="https://video.tracker.invalid/l.mp4"></video><audio src="https://audio.tracker.invalid/m.mp3"></audio>',
  '<svg><image href="https://svg.tracker.invalid/n.png"/><script>window.__mai3=3</script></svg>',
  '<math><mi xlink:href="javascript:window.__mai3=4">x</mi></math>',
  '<iframe srcdoc="&lt;script&gt;parent.__mai3=5&lt;/script&gt;"></iframe><object data="https://object.tracker.invalid/o"></object><embed src="https://embed.tracker.invalid/p">',
  '<form action="https://form.tracker.invalid/"><input type="image" src="https://input.tracker.invalid/q.png"><button formaction="https://button.tracker.invalid/">Go</button></form>',
  '<noscript><p title="</noscript><img src=x onerror=window.__mai3=6>"></p></noscript>',
  '<a href="javascript:window.__mai3=7">js link</a> <a href=" JaVaScRiPt:window.__mai3=8">js link 2</a> <a href="https://ok.invalid/page" ping="https://ping.tracker.invalid/">real link</a>',
  '<a href="data:text/html,<script>parent.__mai3=9</script>">data link</a>',
  '<div style="width:expression(alert(1))">old IE</div><font face="x" color="red">font</font>',
  '</body></html>'].join('\r\n')));
// A plain message to reply to by keyboard.
add('INBOX', msg(['From: Kay <kay@example.org>', 'To: ' + MAIL_USER, 'Subject: Keyboard question', 'Message-ID: <k1@example.org>', 'Content-Type: text/plain'], 'Can you answer by keyboard?'));
// An attachment whose name Windows cannot hold.
add('INBOX', msg(['From: Lou <lou@example.org>', 'To: ' + MAIL_USER, 'Subject: Odd attachment names', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="ON"'],
  ['--ON', 'Content-Type: text/plain', '', 'Two files.', '--ON', 'Content-Type: text/plain; name="Meeting 10:30.txt"', 'Content-Disposition: attachment; filename="Meeting 10:30.txt"', '', 'agenda', '--ON--'].join('\r\n')));
// A message just under the 25 MB the server reads at once.
{
  const big = Buffer.alloc(14 * 1024 * 1024, 5).toString('base64').replace(/.{76}/g, '$&\r\n');
  add('INBOX', msg(['From: Big <big@example.org>', 'To: ' + MAIL_USER, 'Subject: Nineteen MB', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="BG"'],
    ['--BG', 'Content-Type: text/plain', '', 'Scans attached.', '--BG', 'Content-Type: application/octet-stream; name="scans.bin"', 'Content-Disposition: attachment; filename="scans.bin"', 'Content-Transfer-Encoding: base64', '', big, '--BG--'].join('\r\n')));
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const problems = [];
page.on('console', m => m.type() === 'error' && problems.push('console: ' + m.text()));
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
// Every request the page tries to a .invalid host is noted and stopped (no DNS lookups leave this computer).
const outside = [];
await context.route(u => u.hostname.endsWith('.invalid'), route => {
  outside.push(route.request().url());
  return route.abort();
});
// Every answer from mail.php, to check the password never comes back.
const answers = [];
page.on('response', async r => {
  if (!r.url().includes('mail.php')) return;
  try {
    const len = Number(r.headers()['content-length'] ?? 0);
    if (len < 5e6) answers.push(await r.text());
  } catch {
    // A stubbed or aborted answer has no body.
  }
});
// One matcher per op, so page.unroute finds the same function page.route was given.
const matchers = new Map();
const isOp = op => matchers.get(op) ?? matchers.set(op, u => u.pathname.endsWith('/mail.php') && u.searchParams.get('op') === op).get(op);

const openApp = async label => {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
const mailWin = () => page.locator('.win', { has: page.locator('.mail') });
const composeWin = () => page.locator('.win', { has: page.locator('.compose') });
async function closeCompose() {
  for (let i = 0; i < 5 && (await composeWin().count()); i++) {
    if (!(await page.locator('.dialog').count())) await composeWin().last().locator('.win-close').first().click({ timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('.dialog') || !document.querySelector('.win .compose'), null, { timeout: 5000 }).catch(() => {});
    const d = page.locator('.dialog');
    if (await d.count()) await d.getByRole('button', { name: /without saving|Lose the changes|Close anyway|Discard|Don.t save/ }).first().click().catch(() => d.getByRole('button').last().click());
  }
}
async function newCompose(to, subject, text) {
  await mailWin().getByRole('button', { name: '✉ New' }).click();
  const c = composeWin().last();
  await c.locator('.compose-text').waitFor();
  await c.getByLabel('To').fill(to);
  await c.getByLabel('Subject').fill(subject);
  await c.locator('.compose-text').fill(text);
  return c;
}
const openRow = async subject => {
  const w = mailWin();
  await w.locator('.mail-row', { hasText: subject }).first().click();
  await w.locator('.mail-head h2', { hasText: subject }).waitFor({ timeout: 30000 });
};
const deliveredWith = s => fake.delivered.filter(d => d.raw.includes(`Subject: ${s}`));
const waitFor = async (fn, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await fn()) return true;
    await page.waitForTimeout(100);
  }
  return false;
};

console.log(`Mail audit 3 against ${BASE} (IMAP ${IMAP}, SMTP ${SMTP})`);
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

await step('set up the mailbox on the stand-in', async () => {
  await openApp('mail');
  const w = mailWin();
  await w.locator('.mail-setup').waitFor({ timeout: 20000 });
  await w.getByLabel('Email address', { exact: true }).fill(MAIL_USER);
  await w.getByLabel('Provider', { exact: true }).selectOption('other');
  await w.getByLabel('Password', { exact: true }).fill(MAIL_PASS);
  if (!(await w.locator('.mail-adv').evaluate(d => d.open))) await w.locator('.mail-adv summary').click();
  const servers = w.locator('.mail-servers');
  await servers.getByLabel('Server').nth(0).fill('127.0.0.1');
  await servers.getByLabel('Port').nth(0).fill(String(IMAP));
  await servers.getByLabel('Security').nth(0).selectOption('none');
  await servers.getByLabel('Server').nth(1).fill('127.0.0.1');
  await servers.getByLabel('Port').nth(1).fill(String(SMTP));
  await servers.getByLabel('Security').nth(1).selectOption('none');
  await w.getByRole('button', { name: 'Test and save' }).click();
  await w.locator('.mail-row').first().waitFor({ timeout: 30000 });
});

// ---- Rule 1: HTML mail ----
await step('MAI3 guard: hostile HTML mail runs nothing, loads nothing from the web, and puts no id, class or style into the page', async () => {
  await openRow('Hostile layout');
  const w = mailWin();
  await w.locator('.mail-text').waitFor();
  await page.waitForLoadState('networkidle').catch(() => {});
  eq(outside, [], 'requests to web addresses while showing the message');
  eq(await page.evaluate(() => window.__mai3 ?? null), null, 'script in the mail ran');
  const body = w.locator('.mail-text');
  eq(await body.locator('[id], [style], [class]:not(.mail-inline-pic), [background], [srcset], [ping], [onerror], [onload]').count(), 0, 'attributes copied into the page');
  const hrefs = await body.locator('a[href]').evaluateAll(as => as.map(a => a.getAttribute('href')));
  ok(hrefs.every(h => /^(https?:|mailto:)/i.test(h)), `only web and mail links kept: ${hrefs.join(' ')}`);
  ok(await page.locator('#desktop').count() === 1 && !(await page.locator('#desktop').evaluate(d => d.closest('.mail-text'))), 'the page keeps its own #desktop');
});

// ---- Rule 3: drafts ----
await step('MAI3-P0-3: a draft save answered with a 200 web page (a proxy or a PHP notice, not the server\'s answer) is not reported as "Saved in Drafts"', async () => {
  await page.route(isOp('draft'), route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Gateway says hello</body></html>' }));
  try {
    const c = await newCompose('ann@example.org', 'Draft that never saved', 'Words that exist only in this window.');
    await c.locator('.compose-text').press('Control+s');
    await c.locator('.statusbar', { hasText: /Saved|Not saved/ }).waitFor({ timeout: 15000 });
    const said = await c.locator('.statusbar').innerText();
    const inDrafts = fake.boxes.Drafts.msgs.some(m => m.raw.includes('Draft that never saved'));
    eq(inDrafts, false, 'the stub kept it out of Drafts');
    ok(!/^Saved/.test(said), `the window says "${said}" though nothing reached Drafts; closing it now loses the message without asking`);
  } finally {
    await page.unroute(isOp('draft'));
    await closeCompose();
  }
});

await step('MAI3-P0-4: words typed while a draft is being saved are not marked saved (closing the window asks, rather than losing them)', async () => {
  let release;
  const gate = new Promise(r => (release = r));
  await page.route(isOp('draft'), async route => {
    await gate;
    await route.continue();
  });
  let asked = false;
  try {
    const c = await newCompose('ann@example.org', 'Typed during save', 'First paragraph.');
    await c.locator('.compose-text').press('Control+s');
    await c.locator('.statusbar', { hasText: 'Saving in Drafts' }).waitFor({ timeout: 10000 });
    await c.locator('.compose-text').press('End');
    await c.locator('.compose-text').pressSequentially(' Second paragraph typed while saving.');
    release();
    await c.locator('.statusbar', { hasText: /Saved in Drafts|Not saved/ }).waitFor({ timeout: 20000 });
    await page.unroute(isOp('draft'));
    const saved = fake.boxes.Drafts.msgs.filter(m => m.raw.includes('Typed during save'));
    ok(saved.length && !saved.some(m => m.raw.includes('Second paragraph')), 'the saved copy holds only the first words (as expected)');
    await c.locator('.win-close').first().click();
    await page.waitForFunction(() => document.querySelector('.dialog') || ![...document.querySelectorAll('.win .compose')].length, null, { timeout: 5000 });
    asked = (await page.locator('.dialog').count()) > 0;
    ok(asked, 'the compose window closed without asking: the second paragraph is gone for good (Drafts holds only the first)');
  } finally {
    release();
    await page.unroute(isOp('draft')).catch(() => {});
    await closeCompose();
  }
});

await lesser('MAI3-P1-4: saving a draft while another mail program saves one never deletes the other program\'s draft (the newest number is taken as ours)', async () => {
  const drafts = fake.boxes.Drafts;
  let armed = true;
  drafts.msgs.push = function (...items) {
    const r = Array.prototype.push.apply(this, items);
    if (armed && items.some(x => x.raw.includes('Race subject'))) {
      armed = false;
      Array.prototype.push.call(this, { uid: drafts.next++, raw: msg(['From: ' + MAIL_USER, 'To: kim@example.org', 'Subject: Other program draft'], 'Written in another mail program.'), flags: new Set(['\\Draft', '\\Seen']), date: new Date() });
    }
    return r;
  };
  try {
    const c = await newCompose('ann@example.org', 'Race subject', 'First version.');
    await c.locator('.compose-text').press('Control+s');
    await c.locator('.statusbar', { hasText: /Saved in Drafts|Not saved/ }).waitFor({ timeout: 20000 });
    await c.locator('.compose-text').press('End');
    await c.locator('.compose-text').pressSequentially(' Second version.');
    await c.locator('.compose-text').press('Control+s');
    await waitFor(async () => fake.boxes.Drafts.msgs.some(m => m.raw.includes('Second version')), 15000);
    await waitFor(async () => !/Saving/.test(await c.locator('.statusbar').innerText()), 15000);
    const subjects = fake.boxes.Drafts.msgs.map(m => /Subject: (.*)/.exec(m.raw)?.[1]);
    ok(subjects.includes('Other program draft'), `the other program's draft was deleted; Drafts now holds: ${subjects.join(' | ')}`);
  } finally {
    await closeCompose();
  }
});

await lesser('MAI3-P1-5: carrying on with an HTML draft that holds a picture keeps the picture (the old copy is deleted when saved)', async () => {
  const w = mailWin();
  await w.locator('.mail-folder', { hasText: 'Drafts' }).click();
  await openRow('Draft with a picture');
  await w.getByRole('button', { name: /Continue writing/ }).click();
  const c = composeWin().last();
  await c.locator('.compose-text').waitFor();
  await c.locator('.compose-text').press('End');
  await c.locator('.compose-text').pressSequentially(' Added.');
  await c.locator('.compose-text').press('Control+s');
  await c.locator('.statusbar', { hasText: /Saved in Drafts|Not saved/ }).waitFor({ timeout: 20000 });
  await closeCompose();
  const copies = fake.boxes.Drafts.msgs.filter(m => m.raw.includes('Draft with a picture'));
  ok(copies.length >= 1, 'a copy is in Drafts');
  const last = copies[copies.length - 1].raw;
  ok(/image\/png/i.test(last), `the saved draft has no picture any more (${copies.length} cop${copies.length === 1 ? 'y' : 'ies'} left in Drafts; the formatting is gone too)`);
});

await step('MAIL-NEW-1: double-clicking a draft in Drafts opens it in a compose window to carry on writing it', async () => {
  const w = mailWin();
  await w.locator('.mail-folder', { hasText: 'Drafts' }).click();
  const row = w.locator('.mail-row', { hasText: 'Double-click draft' }).first();
  await row.waitFor({ timeout: 20000 });
  const before = await composeWin().count();
  await row.dblclick();
  try {
    await waitFor(async () => (await composeWin().count()) > before, 15000);
    const c = composeWin().last();
    await c.locator('.compose-text').waitFor({ timeout: 10000 });
    eq(await c.getByLabel('Subject').inputValue(), 'Double-click draft', 'the subject');
    ok((await c.locator('.compose-text').inputValue()).includes('Words of the draft.'), 'the draft\'s words');
    ok((await c.getByLabel('To').inputValue()).includes('kit@example.org'), 'the draft\'s address');
  } finally {
    await closeCompose();
  }
});

// ---- Rule 2: sent once ----
await step('MAI3-P0-2: a send whose answer is lost on the way back (the server did send it) is not offered as "Not sent", so pressing Send again does not send it twice', async () => {
  const w = mailWin();
  await w.locator('.mail-folder', { hasText: 'Inbox' }).click();
  let lose = true;
  await page.route(isOp('send'), async route => {
    if (!lose) return route.continue();
    lose = false;
    await route.fetch({ timeout: 60000 });
    await route.abort('connectionreset');
  });
  let said = '';
  try {
    const c = await newCompose('ann@example.org', 'Lost answer', 'Please only once.');
    await c.getByRole('button', { name: 'Send' }).click();
    ok(await waitFor(async () => deliveredWith('Lost answer').length === 1, 30000), 'the stand-in received it');
    await c.locator('.statusbar', { hasText: /Not sent|may have|Sent/ }).waitFor({ timeout: 20000 }).catch(() => {});
    said = (await composeWin().count()) ? await c.locator('.statusbar').innerText() : '(window closed)';
    if (await composeWin().count()) {
      await c.getByRole('button', { name: 'Send' }).click();
      await waitFor(async () => !(await composeWin().count()) || deliveredWith('Lost answer').length > 1, 20000);
    }
    eq(deliveredWith('Lost answer').length, 1, `times delivered (after the lost answer the window said "${said}" and Send was pressed again)`);
  } finally {
    await page.unroute(isOp('send'));
    await closeCompose();
  }
});

await step('MAI3 guard: Send clicked twice quickly sends once', async () => {
  const c = await newCompose('ann@example.org', 'Double click send', 'Once.');
  await c.getByRole('button', { name: 'Send' }).dblclick();
  await waitFor(async () => !(await composeWin().count()), 20000);
  await page.waitForTimeout(500);
  eq(deliveredWith('Double click send').length, 1, 'times delivered');
});

await step('MAI3 guard: closing a compose window with an unsent message asks first', async () => {
  const c = await newCompose('ann@example.org', 'Unsent', 'Do not lose me.');
  await c.locator('.win-close').first().click({ timeout: 5000 }).catch(() => {});
  await page.locator('.dialog', { hasText: 'Unsent' }).waitFor({ timeout: 5000 });
  await closeCompose();
});

// ---- Rule 9: header injection, through the real send route ----
await step('MAI3 guard: line breaks in subject, names, file names, types and reply ids add no header and no recipient', async () => {
  const before = fake.delivered.length;
  const r = await page.evaluate(async ([user, pass, imap, smtp]) => {
    const url = performance.getEntriesByType('resource').map(e => e.name).find(n => n.includes('mail.php')).replace(/\?.*$/, '');
    const post = body => fetch(`${url}?op=send`, { method: 'POST', credentials: 'same-origin', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async res => ({ status: res.status, text: await res.text() }));
    const account = { user, password: pass, imap: { host: '127.0.0.1', port: imap, security: 'none' }, smtp: { host: '127.0.0.1', port: smtp, security: 'none' } };
    const base = { account, from: user, fromName: 'Me\r\nX-Injected-1: yes', to: ['ann@example.org'], cc: [], bcc: [], names: { 'ann@example.org': 'Ann\r\nBcc: spy1@evil.invalid' },
      subject: 'Inject test\r\nBcc: spy2@evil.invalid\r\nX-Injected-2: yes', text: 'Body', inReplyTo: '<a@b.c>\r\nX-Injected-3: yes', references: '<a@b.c>\nBcc: spy3@evil.invalid',
      attachments: [{ name: 'f.txt"\r\nX-Injected-4: yes', type: 'text/plain\r\nX-Injected-5: yes', data: btoa('hi') }] };
    const ok1 = await post(base);
    const bad = await post({ ...base, subject: 'Inject rcpt', to: ['ann@example.org>\r\nRCPT TO:<spy4@evil.invalid'] });
    return { ok1, bad };
  }, [MAIL_USER, MAIL_PASS, IMAP, SMTP]);
  eq(r.ok1.status, 200, 'the message with odd fields is sent');
  ok(r.bad.status === 400, `an address with a line break is refused (got ${r.bad.status})`);
  const d = fake.delivered.slice(before);
  eq(d.length, 1, 'messages delivered');
  eq(d[0].to, ['ann@example.org'], 'envelope recipients');
  const head = d[0].raw.split('\r\n\r\n')[0];
  ok(!/^(X-Injected|Bcc|RCPT)/im.test(head.replace(/\r\n[ \t]/g, ' ')), `a header was injected:\n${head}`);
});

await step('MAI3 guard: bodies that are not a mail request get a 400 with no path or stack, and the next request still works', async () => {
  const r = await page.evaluate(async ([user, pass, imap, smtp]) => {
    const url = performance.getEntriesByType('resource').map(e => e.name).find(n => n.includes('mail.php')).replace(/\?.*$/, '');
    const account = { user, password: pass, imap: { host: '127.0.0.1', port: imap, security: 'none' }, smtp: { host: '127.0.0.1', port: smtp, security: 'none' } };
    const out = [];
    for (const [op, body] of [['list', 'null'], ['list', '[]'], ['list', '5'], ['list', '"x"'], ['send', '{"account":5}'], ['list', '{"account":{"imap":"x","smtp":[],"user":[],"password":{}}}'], ['send', '{nope'], ['flag', JSON.stringify({ account, folder: 'INBOX', uids: 'all' })], ['move', JSON.stringify({ account, folder: 'INBOX', uids: [1], to: 'Trash\r\nA9 LOGOUT' })]]) {
      const res = await fetch(`${url}?op=${op}`, { method: 'POST', credentials: 'same-origin', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body });
      out.push({ status: res.status, text: (await res.text()).slice(0, 300) });
    }
    return out;
  }, [MAIL_USER, MAIL_PASS, IMAP, SMTP]);
  for (const x of r) {
    ok(x.status >= 400 && x.status < 500, `status ${x.status}: ${x.text}`);
    ok(!/#0 |Stack trace|[A-Z]:\\|\/server\/|\.php/i.test(x.text), `leaks a path or stack: ${x.text}`);
  }
  const w = mailWin();
  await w.getByRole('button', { name: 'Check for new mail' }).click();
  await w.locator('.mail-row').first().waitFor();
});

// ---- Rule 8: a failed read is not an empty mailbox ----
await lesser('MAI3-P1-6: a folder whose listing answers 503 is not shown as "No messages here."', async () => {
  const w = mailWin();
  await page.route(isOp('list'), route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The server is busy. Try again in a moment.' }) }));
  try {
    await w.locator('.mail-folder', { hasText: 'Garden' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.win .statusbar')].some(s => s.textContent.includes('could not be read')), null, { timeout: 10000 });
    const listText = await w.locator('.mail-list').innerText();
    ok(!/No messages here/.test(listText), `the list says "${listText.trim()}" while the status line says "${await w.locator('.statusbar').innerText()}"`);
  } finally {
    await page.unroute(isOp('list'));
    await w.locator('.mail-folder', { hasText: 'Inbox' }).click();
    await w.locator('.mail-row').first().waitFor();
  }
});

await lesser('MAI3-P1-7: a folder list answered with an empty 200 (a proxy page) leaves Mail open with a message, not a closed window and a script error', async () => {
  await mailWin().locator('.win-close').first().click();
  await mailWin().waitFor({ state: 'detached' });
  const errorsBefore = problems.length;
  await page.route(isOp('folders'), route => route.fulfill({ status: 200, contentType: 'text/html', body: '' }));
  try {
    await openApp('mail');
    await page.waitForFunction(() => document.querySelector('.dialog') || /could not|folders/i.test(document.querySelector('.mail')?.closest('.win')?.textContent ?? ''), null, { timeout: 15000 });
    await page.locator('.dialog').waitFor({ timeout: 3000 }).catch(() => {});
    const open = await mailWin().count();
    const dialog = (await page.locator('.dialog').count()) ? await page.locator('.dialog').innerText() : '';
    ok(open && !dialog, `Mail window open: ${!!open}; dialog: ${dialog.replace(/\s+/g, ' ').slice(0, 200)}; new page errors: ${problems.slice(errorsBefore).join(' | ')}`);
  } finally {
    await page.unroute(isOp('folders'));
    if (await page.locator('.dialog').count()) await page.locator('.dialog').getByRole('button').first().click();
    // Mail stays open after the bad reply (with an empty folder list), so it is closed and opened again to read for real.
    if (await mailWin().count()) {
      await mailWin().locator('.win-close').first().click();
      await mailWin().waitFor({ state: 'detached' });
    }
    await openApp('mail');
    await mailWin().locator('.mail-row').first().waitFor({ timeout: 20000 });
  }
});

// ---- Rule 6: attachments ----
await step('MAI3 guard: a 19 MB message opens and offers its file', async () => {
  await openRow('Nineteen MB');
  await mailWin().locator('.mail-att', { hasText: 'scans.bin' }).waitFor({ timeout: 10000 });
});

await lesser('MAI3-P2-3: an attachment named with a colon ("Meeting 10:30.txt") is offered under a name that can be saved', async () => {
  await openRow('Odd attachment names');
  await mailWin().locator('.mail-att', { hasText: 'Meeting' }).click();
  const d = page.locator('.dialog', { has: page.locator('.pick-name-box') });
  await d.waitFor({ timeout: 10000 });
  try {
    await d.getByRole('button', { name: 'Save' }).click();
    await page.waitForFunction(() => !document.querySelector('.pick-name-box') || document.querySelector('.dialog-problem')?.textContent, null, { timeout: 8000 });
    const problem = (await d.count()) ? await d.locator('.dialog-problem').innerText() : '';
    ok(!problem, `Save refused the offered name: "${problem}" (the person has to retype it)`);
  } finally {
    if (await d.count()) await page.keyboard.press('Escape');
    await d.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  }
});

// ---- Rule 10: keyboard and phone width ----
await step('MAI3 guard: by keyboard alone a message is read, answered and sent', async () => {
  const w = mailWin();
  await w.locator('.mail-list').focus();
  const want = 'Keyboard question';
  for (let i = 0; i < 20; i++) {
    const h = (await w.locator('.mail-head h2').count()) ? await w.locator('.mail-head h2').innerText() : '';
    if (h === want) break;
    await page.keyboard.press(i === 0 ? 'Home' : 'ArrowDown');
    await page.waitForTimeout(300);
  }
  await w.locator('.mail-head h2', { hasText: want }).waitFor({ timeout: 10000 });
  await page.keyboard.press('Control+r');
  const c = composeWin().last();
  await c.locator('.compose-text').waitFor();
  ok(await c.locator('.compose-text').evaluate(t => t === document.activeElement), 'the text box has the focus');
  await page.keyboard.type('Yes, by keyboard.');
  await page.keyboard.press('Control+Enter');
  ok(await waitFor(async () => deliveredWith('Re: Keyboard question').length === 1, 20000), 'the reply was sent');
});

await step('MAI3 guard: at phone width (375 px) a new message can be written and its Send button is on screen', async () => {
  await page.setViewportSize({ width: 375, height: 740 });
  try {
    const c = await newCompose('ann@example.org', 'From a phone', 'Short.');
    const box = await c.getByRole('button', { name: 'Send' }).boundingBox();
    ok(box && box.x >= 0 && box.x + box.width <= 377 && box.y >= 0 && box.y + box.height <= 742, `Send at ${JSON.stringify(box)}`);
    const to = await c.getByLabel('To').boundingBox();
    ok(to && to.width >= 150, `the To box is ${to?.width} px wide`);
    const wide = await page.evaluate(() => document.scrollingElement.scrollWidth);
    ok(wide <= 377, `the page scrolls sideways (${wide} px)`);
    await c.getByRole('button', { name: 'Send' }).click();
    ok(await waitFor(async () => deliveredWith('From a phone').length === 1, 20000), 'sent');
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
    await closeCompose();
  }
});

// ---- Errors left alone while away ----
await lesser('MAI3-P1-8: a password the provider stopped taking asks once, not one more dialog every two minutes while Mail sits open', async () => {
  const p2 = await context.newPage();
  try {
    await p2.clock.install();
    await p2.goto(BASE);
    await p2.locator('#desktop .item').first().waitFor({ timeout: 30000 });
    if (!(await p2.locator('.win .mail .mail-row').count())) {
      await p2.locator('.start-btn').click();
      await p2.locator('.start-filter').fill('mail');
      await p2.locator('.start-menu [data-label="mail"]').first().click();
    }
    await p2.locator('.win .mail .mail-row').first().waitFor({ timeout: 30000 });
    await p2.route(isOp('folders'), route => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'The mail server refused the name or password. Check the user name and the password. (It said: Invalid credentials)' }) }));
    await p2.route(isOp('list'), route => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'The mail server refused the name or password. Check the user name and the password. (It said: Invalid credentials)' }) }));
    for (let i = 0; i < 3; i++) {
      await p2.clock.fastForward(121000);
      await p2.waitForTimeout(500);
    }
    const n = await p2.locator('.dialog', { hasText: 'Mailbox password' }).count();
    const all = await p2.locator('.dialog').count();
    ok(n <= 1, `${n} "Mailbox password" dialogs on screen after six minutes away (${all} dialogs in all)`);
  } finally {
    await p2.close();
  }
});

// ---- Rule 5: passwords ----
await lesser('MAI3-P1-9: after "Forget the saved password", the settings form does not show the password ticked to be remembered, so a later save does not write it back', async () => {
  const w = mailWin();
  await w.getByRole('button', { name: 'Settings' }).click();
  await page.locator('.menu').getByText('Forget the saved password').click();
  await page.locator('.toast', { hasText: 'no longer saved' }).waitFor({ timeout: 10000 }).catch(() => {});
  await w.getByRole('button', { name: 'Settings' }).click();
  await page.locator('.menu').getByText('Mailbox settings...').click();
  await w.locator('.mail-setup').waitFor();
  const remember = await w.locator('.mail-setup .check-row input').isChecked();
  const filled = (await w.getByLabel('Password', { exact: true }).inputValue()) !== '';
  await w.getByRole('button', { name: 'Back to mail' }).click();
  await w.locator('.mail-row').first().waitFor({ timeout: 20000 });
  ok(!remember, `"Remember the password in my files" is still ticked (password field filled: ${filled}); pressing Test and save writes the forgotten password back`);
});

await step('MAI3 guard: the mailbox password never comes back in an answer from the mail server route', async () => {
  ok(answers.length > 5, `answers seen: ${answers.length}`);
  const leak = answers.find(a => a.includes(MAIL_PASS) || a.includes(Buffer.from(`\0${MAIL_USER}\0${MAIL_PASS}`).toString('base64')));
  ok(!leak, `an answer carried the password: ${String(leak).slice(0, 200)}`);
});

await step('no errors in the page console', async () => {
  // The base address in the hostile mail is refused by the page's own policy (as it should be), and the script error
  // from the empty folder answer is MAI3-P1-7, reported there.
  const real = problems.filter(p => !/base-uri 'none'|reading 'find'\)|Failed to load resource|net::ERR_FAILED|status of 5\d\d|status of 4\d\d|ERR_CONNECTION_RESET/.test(p));
  eq(real, [], 'console errors');
});

await browser.close();
await fake.close();
console.log(`\n${passed} passed, ${failures.length} failed${infos.length ? ` (${infos.length} info)` : ''}`);
if (failures.length) console.log('Failed: ' + failures.join('; '));
process.exit(failures.length ? 1 : 0);
