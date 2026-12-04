// Third audit (December 2026) of the shell in a real Chrome: signing out (also when the server cannot be reached), a
// page left open in a second tab, closing windows with unsaved work, dialogs and menus by keyboard, phone width and the
// smallest window, and two tabs changing settings. Each step that FAILS names a fault (a P0); `info` steps print a P1
// finding without failing. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner) and
// the build in out/.
//   node test/browser-audit3-shell.mjs [http://127.0.0.1:3510]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3510';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'quarry-violet-lantern-63';
let passed = 0;
const failures = [];
const notes = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 900));
  }
  await tidy();
}
/** A P1 finding: printed, never failing the run. */
async function info(name, fn) {
  try {
    await fn();
    console.log('  ok   ' + name);
  } catch (error) {
    notes.push(name);
    console.log('  info ' + name + '\n       ' + String(error.message).slice(0, 600));
  }
  await tidy();
}
async function tidy() {
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
  for (let i = 0; i < 6 && (await page.locator('.dialog').count()); i++) {
    await page.locator('.dialog').last().getByRole('button').last().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
    await page.waitForTimeout(100);
  }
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
const watch = p => {
  p.on('pageerror', e => problems.push('pageerror: ' + e.message));
  p.on('dialog', d => {
    problems.push('native dialog: ' + d.message());
    void d.dismiss().catch(() => {});
  });
};
watch(page);
const settle = ms => page.waitForTimeout(ms);
const D = (p = page) => p.locator('.dialog').last();
const pad = () => page.locator('.win', { has: page.locator('.editor') }).last();

async function openApp(label, p = page) {
  await p.locator('.start-btn').click();
  await p.locator('.start-filter').fill(label);
  await p.locator(`.start-menu [data-label="${label}"]`).first().click();
}
async function closeAll(p = page) {
  for (let i = 0; i < 40; i++) {
    if (await p.locator('.dialog').count()) {
      const discard = p.locator('.dialog').last().getByRole('button', { name: /without saving|Close/ }).first();
      if (await discard.count()) await discard.click();
      else await D(p).getByRole('button').last().click();
      continue;
    }
    const wins = p.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click();
    await p.waitForTimeout(80);
  }
}
/** Which is on screen after a load: the desktop, or a sign-in / set-up / lock screen. */
async function whatShows(p = page) {
  const desk = p.locator('#desktop .item').first();
  const gate = p.locator('.gate h1').first();
  await Promise.race([desk.waitFor({ timeout: 30000 }), gate.waitFor({ timeout: 30000 })]).catch(() => {});
  if (await gate.isVisible().catch(() => false)) return 'gate: ' + (await gate.innerText());
  if (await desk.isVisible().catch(() => false)) return 'desktop';
  return 'nothing';
}
async function signIn(p = page) {
  await p.locator('.gate h1', { hasText: 'Sign in' }).waitFor({ timeout: 15000 });
  await p.getByLabel('User name').fill('tester');
  await p.locator('.gate input[type=password]').first().fill(PASS);
  await p.locator('.gate-go').click();
  await p.locator('#desktop .item').first().waitFor({ timeout: 20000 });
}
/** What every menu of the front window's classic bar holds, as reachable now: titles on the bar plus the » menu's. */
async function reachableMenus(win) {
  const shown = await win.locator('.cbar-menus .cbar-title:visible:not(.cbar-more)').allInnerTexts();
  const more = win.locator('.cbar-menus .cbar-more');
  let spilled = [];
  if (await more.isVisible().catch(() => false)) {
    const box = await more.boundingBox();
    ok(box && box.x >= 0 && box.x + box.width <= page.viewportSize().width + 1, 'the » button is off screen: ' + JSON.stringify(box));
    await more.click();
    spilled = await page.locator('.menu-root .menu-item .menu-label').allInnerTexts();
    await page.keyboard.press('Escape');
  }
  for (const t of shown) {
    const box = await win.locator('.cbar-title', { hasText: t }).first().boundingBox();
    ok(box && box.x >= -1 && box.x + box.width <= page.viewportSize().width + 1, `menu "${t}" is off screen: ${JSON.stringify(box)}`);
  }
  return [...shown, ...spilled].map(s => s.trim());
}

console.log('Shell round-3 audit, against ' + BASE);
await page.goto(BASE);

await step('set up the owner, with the sign-in page as the front page', async () => {
  await page.locator('.gate h1').first().waitFor({ timeout: 30000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  const user = page.getByLabel('User name (for signing in)');
  if (await user.count()) await user.fill('tester');
  await page.locator('.gate input[type=password]').last().fill(PASS);
  const encrypt = page.locator('.gate-encrypt');
  if (await encrypt.count()) await encrypt.uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  const front = await page.evaluate(() => fetch('api/auth.php?op=site-front', {
    method: 'POST', credentials: 'same-origin', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ front: 'signin' }),
  }).then(r => r.status));
  eq(front, 200, 'front page');
});

// ---- Rule 5: signing out ends the session on the server ------------------------------------------------------------------

await step('SHL3-P0-5: Sign out while the server cannot be reached does not leave the session open for the next person at this browser', async () => {
  // The connection drops just as the person signs out (a train, a café's Wi-Fi): the sign-out request and the check after it fail.
  await page.route('**/api/auth.php?op=logout*', r => r.abort('internetdisconnected'));
  await page.route('**/api/auth.php?op=status*', r => r.abort('internetdisconnected'));
  await page.locator('.start-btn').click();
  await page.locator('.start-signout').click();
  await page.locator('.gate h1').first().waitFor({ timeout: 15000 });
  const said = await page.locator('.gate').first().innerText();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  // They walk away believing they are signed out. The connection comes back; the next person reloads the page.
  await page.reload();
  const shows = await whatShows();
  if (shows === 'desktop') {
    throw new Error(`after "Sign out" (the screen said: ${JSON.stringify(said.slice(0, 160))}), a reload opens the desktop with the files, no password asked: the server session was never ended`);
  }
  ok(/Sign in/.test(shows), 'shows: ' + shows);
});

await step('(back in for the next steps)', async () => {
  if ((await whatShows()) !== 'desktop') await signIn();
});

await info('SHL3-P1-7 (P1, rule 5): a Sign out the server refused (a 503) says so, instead of quietly showing the desktop again', async () => {
  await page.route('**/api/auth.php?op=logout*', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }));
  await page.locator('.start-btn').click();
  await page.locator('.start-signout').click();
  await settle(2500);
  const shows = await page.locator('.gate h1').first().isVisible().catch(() => false) ? 'the sign-in' : 'the desktop';
  const said = (await page.locator('.toast, .dialog, .notice').allInnerTexts().catch(() => [])).join(' | ');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  if (shows === 'the sign-in') await signIn();
  ok(/sign(ed)? out|could not|not reach/i.test(said), `after a refused sign-out the page shows ${shows}, and says: ${JSON.stringify(said)}`);
});

await step('holds (rule 5): signed out in a second tab, a page left open is refused and shows the sign-in', async () => {
  const two = await context.newPage();
  watch(two);
  await two.goto(BASE);
  await two.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await two.locator('.start-btn').click();
  await two.locator('.start-signout').click();
  await two.locator('.gate h1', { hasText: 'Sign in' }).waitFor({ timeout: 10000 });
  await two.close();
  // The first tab never saw the sign-out; it opens File Explorer, which reads the files.
  await page.keyboard.press('Control+Alt+e');
  await page.locator('.gate h1', { hasText: 'Sign in' }).waitFor({ timeout: 15000 });
  const store = await page.evaluate(() => fetch('api/store.php?key=%2F', { headers: { 'X-Desktop-Store': '1' } }).then(r => r.status));
  eq(store, 401, 'the server refuses the old page');
  await signIn();
  await closeAll();
});

// ---- Rule 6: closing with unsaved work ---------------------------------------------------------------------------------

await step('holds (rule 6): closing Light Notes with unsaved words asks, and End task in Task Manager asks the same, naming the window', async () => {
  await openApp('light notes');
  await pad().locator('textarea').waitFor();
  await pad().locator('textarea').fill('words that are not saved yet');
  await settle(300);
  await pad().locator('.win-close').first().click();
  await D().waitFor();
  ok(/not saved/.test(await D().innerText()), 'the question says the work is not saved');
  await page.keyboard.press('Escape');
  await settle(200);
  eq(await page.locator('.win', { has: page.locator('.editor') }).count(), 1, 'Escape keeps the window');
  const title = (await pad().locator('.win-title-text').innerText()).trim();
  await openApp('task manager');
  const tm = page.locator('.win', { has: page.locator('.tm-list') });
  await tm.locator('.tm-row', { hasText: title }).first().click();
  await tm.getByRole('button', { name: 'End task' }).click();
  await D().waitFor();
  const words = await D().innerText();
  ok(words.includes(title) && /lost|not saved/.test(words), 'End task says what will be lost: ' + words);
  await D().getByRole('button', { name: /Keep it open/ }).click();
  eq(await page.locator('.win', { has: page.locator('.editor') }).count(), 1, 'still open');
  await closeAll();
});

// ---- Rule 7: keyboard alone; Escape closes only the top thing; focus never lost behind a dialog ---------------------------

let afterTextClick = '';
await step('holds (rule 7): Tab and Shift+Tab inside an open dialog never leave it', async () => {
  await openApp('light notes');
  await pad().locator('textarea').fill('unsaved');
  await settle(300);
  await pad().locator('.win-close').first().click();
  await D().waitFor();
  const inside = () => page.evaluate(() => !!document.activeElement?.closest('.dialog'));
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Shift+Tab');
    ok(await inside(), `Shift+Tab #${i + 1} left the dialog for ${await page.evaluate(() => document.activeElement?.className)}`);
  }
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    ok(await inside(), `Tab #${i + 1} left the dialog`);
  }
  // Then a click on the dialog's own words (to read them, or by chance), and Shift+Tab.
  await D().locator('.dialog-text').click();
  await page.keyboard.press('Shift+Tab');
  afterTextClick = await page.evaluate(() => (document.activeElement?.closest('.dialog') ? 'dialog' : `${document.activeElement?.tagName}.${document.activeElement?.className}`));
});

await info('SHL3-P1-6 (P1, rule 7): after a click on a dialog\'s words, Shift+Tab moves focus behind the dialog', async () => {
  eq(afterTextClick, 'dialog', 'focus after a click on the words and Shift+Tab');
});

await step('holds (rule 7): Escape closes only the top dialog; focus goes back into the window', async () => {
  await closeAll();
  await openApp('light notes');
  await pad().locator('textarea').fill('unsaved again');
  await settle(300);
  await pad().locator('textarea').focus();
  await page.keyboard.press('Alt+q');
  await D().waitFor();
  await page.keyboard.press('Escape');
  await settle(200);
  eq(await page.locator('.dialog').count(), 0, 'the dialog is closed');
  eq(await page.locator('.win', { has: page.locator('.editor') }).count(), 1, 'the window is not');
  ok(await page.evaluate(() => !!document.activeElement?.closest('.win')), 'focus is back in the window');
  // A classic menu opened by keyboard: Escape closes the menu, not the window; a second Escape leaves the window open.
  await pad().locator('textarea').focus();
  await page.keyboard.press('Alt+f');
  await page.locator('.menu-root .menu-item').first().waitFor();
  await page.keyboard.press('Escape');
  await settle(150);
  eq(await page.locator('.menu-root .menu-item').count(), 0, 'menu closed');
  await page.keyboard.press('Escape');
  await settle(150);
  eq(await page.locator('.win', { has: page.locator('.editor') }).count(), 1, 'the window stays');
  eq(await page.locator('.dialog').count(), 0, 'no dialog from a stray Escape');
  await closeAll();
});

await step('holds (rule 7): the Start menu by keyboard: opened, searched, an app opened with Enter, closed with Escape', async () => {
  await page.locator('#desktop').click({ position: { x: 600, y: 400 } });
  await page.keyboard.press('Meta');
  let open = await page.locator('.start-menu').isVisible().catch(() => false);
  if (!open) {
    await page.locator('.start-btn').focus();
    await page.keyboard.press('Enter');
    open = await page.locator('.start-menu').isVisible().catch(() => false);
  }
  ok(open, 'Start opens from the keyboard');
  await page.keyboard.type('about');
  await page.keyboard.press('Enter');
  await page.locator('.win', { has: page.locator('.about') }).waitFor();
  await page.locator('.start-btn').focus();
  await page.keyboard.press('Enter');
  await page.locator('.start-menu').waitFor();
  await page.keyboard.press('Escape');
  await settle(150);
  ok(!(await page.locator('.start-menu').isVisible().catch(() => false)), 'Escape closes Start');
  eq(await page.locator('.win', { has: page.locator('.about') }).count(), 1, 'and only Start');
  await closeAll();
});

// ---- Rule 8: phone width and the smallest window keep every menu reachable ----------------------------------------------

const MENU_APPS = [['light notes', '.editor'], ['write', '.write'], ['spreadsheet', '.sheet'], ['light code', '.npp']];
for (const [w, h] of [[375, 740], [320, 300]]) {
  await step(`rule 8: at ${w} x ${h}, every menu of Light Notes, Write, Spreadsheet and Light Code is on screen or in its » menu`, async () => {
    const wide = {};
    for (const [label] of MENU_APPS) {
      await openApp(label);
      const win = page.locator('.win.active');
      await win.locator('.cbar').waitFor({ timeout: 20000 });
      wide[label] = await reachableMenus(win);
      await closeAll();
    }
    await page.setViewportSize({ width: w, height: h });
    await settle(300);
    const lost = [];
    for (const [label] of MENU_APPS) {
      await openApp(label);
      const win = page.locator('.win.active');
      await win.locator('.cbar').waitFor({ timeout: 20000 });
      await settle(300);
      const now = await reachableMenus(win);
      const missing = wide[label].filter(m => !now.includes(m));
      if (missing.length) lost.push(`${label}: ${missing.join(', ')}`);
      await closeAll();
    }
    eq(lost, [], 'menus out of reach');
  });
}

await step('rule 8: at 320 x 300, the Start menu\'s Sign out and Lock can be reached', async () => {
  await page.setViewportSize({ width: 320, height: 300 });
  await settle(300);
  await page.locator('.start-btn').click();
  const so = page.locator('.start-signout');
  await so.scrollIntoViewIfNeeded();
  const box = await so.boundingBox();
  ok(box && box.y >= 0 && box.y + box.height <= 301 && box.x >= 0 && box.x + box.width <= 321, 'Sign out is off screen: ' + JSON.stringify(box));
  await page.keyboard.press('Escape');
});

// ---- Rule 1: two tabs change different settings ------------------------------------------------------------------------

await step('holds (rule 1): a scheme chosen in one tab and a background colour chosen in another, open from before, both survive a reload', async () => {
  const two = await context.newPage();
  watch(two);
  await two.goto(BASE);
  await two.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await openApp('settings');
  await page.locator('.settings .theme-swatch', { hasText: 'Dark' }).click();
  await settle(1500);
  await openApp('settings', two);
  await two.locator('.settings .swatch[data-colour="#75507b"]').click();
  await two.waitForTimeout(1500);
  await page.reload();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  eq(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', 'the scheme');
  const saved = await page.evaluate(async () => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    return JSON.parse(await new FileSystem(new ServerStore('/api/store.php')).readText('/System/session.json'));
  });
  eq([saved.theme, saved.wallpaper], ['dark', { kind: 'colour', value: '#75507b' }], 'the saved scheme and background');
  await two.close();
  await closeAll();
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (notes.length) console.log('P1 findings (info): ' + notes.join('; '));
if (problems.length) console.log('page problems:\n  ' + problems.slice(0, 10).join('\n  '));
await browser.close();
process.exit(failures.length ? 1 : 0);
