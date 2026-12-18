// Third audit (December 2026) of the server as a browser meets it: the page's own security headers at work (no
// framing by another page, no HTML put in as text), another site open in the same browser cannot read or change
// anything, a locked screen survives a reload and is refused by the file store, a signed-out cookie is dead on the
// server, and with encryption on (the default) no folder or file name is readable in the server's data folder.
// Needs the dev server on a FRESH, EMPTY data folder and `npm run build` done.
//   node test/browser-audit3-server.mjs [http://127.0.0.1:3513] [the server's data folder, for the on-disk check]
import { chromium } from 'playwright-core';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3513';
const DATA = process.argv[3] ?? '';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'lantern-quarry-meadow-58';
const OTHER = BASE.replace('127.0.0.1', 'localhost');
let passed = 0;
const failures = [];
const problems = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 800));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} (wanted ${JSON.stringify(b)})`);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push('console: ' + m.text().split('\n')[0]));

/** A call from the desktop's own page, as the desktop makes it. */
const api = (p, path, body) => p.evaluate(async ([path, body]) => {
  const r = await fetch('api/' + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}, [path, body]);

console.log('The server as a browser meets it, against ' + BASE);
await page.goto(BASE);

await step('set up the owner (files encrypted, the default)', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  ok(await page.locator('.gate-encrypt').isChecked(), 'encryption is ticked by default');
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  eq((await api(page, 'auth.php?op=site-front', { front: 'signin' })).status, 200, 'the sign-in page is the front');
});

await step('the page refuses HTML put in as text (Trusted Types), and its policy came with the page', async () => {
  const res = await page.request.get(BASE + '/');
  ok(/require-trusted-types-for 'script'/.test(res.headers()['content-security-policy'] ?? ''), 'the policy header');
  const before = problems.length;
  const refused = await page.evaluate(() => {
    try {
      const d = document.createElement('div');
      d.innerHTML = '<img src="x">';
      return false;
    } catch {
      return true;
    }
  });
  ok(refused, 'innerHTML with a plain string was allowed');
  // Chrome logs the refusal this step asked for: that is not a page error.
  await page.waitForTimeout(200);
  for (let i = problems.length - 1; i >= before; i--) if (/requires 'TrustedHTML' assignment/.test(problems[i])) problems.splice(i, 1);
});

await step('another page cannot show the desktop in a frame', async () => {
  const other = await context.newPage();
  const refusals = [];
  other.on('console', m => refusals.push(m.text()));
  await other.setContent(`<iframe id="f" src="${BASE}/" width="600" height="400"></iframe>`);
  const frame = await (await other.locator('#f').elementHandle()).contentFrame();
  // Blocked frames show the browser's own error page: wait until it is there, or the desktop's gate shows (a fail).
  const end = Date.now() + 10000;
  let shown = null;
  while (Date.now() < end && shown === null) {
    shown = await frame.evaluate(() => (document.querySelector('.gate, #desktop') ? 'desktop' : document.readyState === 'complete' && location.href.startsWith('chrome-error') ? 'blocked' : null)).catch(() => null);
    if (shown === null) await other.waitForTimeout(100);
  }
  await other.close();
  ok(shown !== 'desktop', 'the desktop opened inside another page\'s frame');
});

await step('another site open in the same browser can neither read the files nor lock or sign out the desktop', async () => {
  const other = await context.newPage();
  await other.goto(OTHER + '/robots.txt');
  const tries = await other.evaluate(async base => {
    const out = {};
    for (const [name, url, init] of [
      ['read keys', base + '/api/store.php?op=keys', { credentials: 'include', headers: { 'X-Desktop-Store': '1' } }],
      ['status', base + '/api/auth.php?op=status', { credentials: 'include', headers: { 'X-Desktop-Store': '1' } }],
    ]) {
      try {
        const r = await fetch(url, init);
        out[name] = 'read ' + r.status + ' ' + (await r.text()).slice(0, 60);
      } catch {
        out[name] = 'refused';
      }
    }
    // A "simple" request a form could send: no desktop header, so it must change nothing.
    for (const op of ['lock', 'logout']) {
      await fetch(base + '/api/auth.php?op=' + op, { method: 'POST', mode: 'no-cors', credentials: 'include', body: '{}' }).catch(() => undefined);
    }
    return out;
  }, BASE);
  await other.close();
  eq(tries, { 'read keys': 'refused', status: 'refused' }, 'what the other site got');
  const st = await api(page, 'auth.php?op=status');
  eq([st.json.signedIn, st.json.locked], [true, false], 'still signed in and unlocked');
});

await step('with encryption on, no folder name and none of the page\'s words are readable in the server\'s data folder', async () => {
  if (!DATA || !existsSync(DATA)) {
    console.log('       info: no data folder given, so the disk was not read');
    return;
  }
  const users = join(DATA, 'users');
  const found = [];
  const walk = dir => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/Documents|Desktop|Pictures/.test(readFileSync(p).toString('latin1'))) found.push(p.slice(DATA.length));
    }
  };
  if (existsSync(users)) walk(users);
  eq(found, [], 'files with readable folder names');
  ok(existsSync(users) && readdirSync(users).length === 1, 'the owner\'s files are on the server');
});

await step('a locked screen survives a reload, the file store refuses it, and its status carries no wrapped key', async () => {
  eq((await api(page, 'auth.php?op=lock', {})).status, 200, 'locked');
  await page.reload();
  await page.locator('.gate h1', { hasText: 'Locked' }).waitFor({ timeout: 20000 });
  eq((await api(page, 'store.php?op=keys')).status, 423, 'the file store while locked');
  const st = await api(page, 'auth.php?op=status');
  eq([st.json.locked, st.json.vaultKeys?.wrapPw, st.json.vaultKeys?.salt], [true, undefined, undefined], 'what a locked page is told');
  await page.locator('.gate input[type="password"]').first().fill(PASS);
  await page.locator('.gate input[type="password"]').first().press('Enter');
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
  eq((await api(page, 'store.php?op=keys')).status, 200, 'open again');
});

await step('after Sign out, the old cookie is dead on the server, not only forgotten by the page', async () => {
  const before = (await context.cookies(BASE)).find(c => /tomlinos/.test(c.name));
  ok(before, 'a sign-in cookie');
  ok(before.httpOnly && before.sameSite === 'Strict', 'the cookie is HttpOnly and SameSite=Strict');
  eq((await api(page, 'auth.php?op=logout', {})).status, 200, 'signed out');
  const replay = await browser.newContext();
  await replay.addCookies([{ ...before }]);
  const p2 = await replay.newPage();
  await p2.goto(BASE + '/robots.txt');
  const st = await api(p2, 'auth.php?op=status');
  const keys = await api(p2, 'store.php?op=keys');
  await replay.close();
  eq([st.json.signedIn, keys.status], [false, 401], 'the old cookie after Sign out');
});

await step('no page errors', async () => {
  eq(problems, [], 'page errors');
});

await Promise.race([browser.close(), new Promise(r => setTimeout(r, 10000))]);
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  - ' + f);
}
process.exit(failures.length ? 1 : 0);
