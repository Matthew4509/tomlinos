// Deep audit round 3 of Files (File Explorer), the Recycle Bin, the Archive Opener and the file store in a real Chrome
// (December 2026). A step that FAILS names a P0 found by the audit and should pass once it is fixed; a P1 step prints an
// "info" line instead of failing. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner)
// and `npm run build` done. Every request to a host other than the dev server is refused.
//   node test/browser-audit3-files.mjs [http://127.0.0.1:3501] [screenshot folder]
import { chromium } from 'playwright-core';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zipStore } from '../src/core/zip.ts';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3501';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'copper-meadow-lantern-73';
const SAM_PASS = 'willow-harbour-sparrow-41';
const ORIGIN = new URL(BASE).origin;
let passed = 0;
const failures = [];
const infos = [];

let stepName = 'start';
async function step(name, fn) {
  stepName = name.slice(0, 40);
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 900));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  for (let i = 0; i < 4 && (await page.locator('.dialog').count()); i++) {
    await page.locator('.dialog').last().getByRole('button').last().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
    await page.waitForTimeout(100);
  }
}
/** A P1 check: prints "info" when the fault is still there, never fails the run. */
async function p1(name, fn) {
  stepName = name.slice(0, 40);
  try {
    const fault = await fn();
    if (fault) {
      infos.push(name);
      console.log('  info ' + name + '\n       ' + String(fault).slice(0, 600));
    } else console.log('  ok   ' + name);
    passed++;
  } catch (error) {
    infos.push(name);
    console.log('  info ' + name + ' (could not run: ' + String(error.message).slice(0, 300) + ')');
    passed++;
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  for (let i = 0; i < 4 && (await page.locator('.dialog').count()); i++) {
    await page.locator('.dialog').last().getByRole('button').last().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
    await page.waitForTimeout(100);
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
const outside = [];
await context.route('**/*', route => {
  const url = route.request().url();
  if (url.startsWith(ORIGIN) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
  outside.push(url);
  return route.abort();
});
const page = await context.newPage();
page.setDefaultTimeout(10000);
const problems = [];
page.on('console', m => m.type() === 'error' && problems.push('console: ' + m.text()));
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const settle = ms => page.waitForTimeout(ms);
const exact = name => new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const ew = () => page.locator('.win', { has: page.locator('.explorer') }).first();
const bw = () => page.locator('.win', { has: page.locator('.bin') }).first();
const aw = () => page.locator('.win', { has: page.locator('.archive') }).first();
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: exact(name) }) }).first();
const dialogText = async () => ((await page.locator('.dialog').count()) ? (await page.locator('.dialog').last().innerText()).replace(/\s+/g, ' ') : '');
async function closeDialogs() {
  for (let i = 0; i < 4 && (await page.locator('.dialog').count()); i++) {
    await page.locator('.dialog').last().getByRole('button').last().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
    await settle(150);
  }
}
async function typePath(text) {
  await ew().locator('.explorer-view').focus();
  await page.keyboard.press('Control+l');
  const box = ew().locator('input.address');
  await box.fill(text);
  await box.press('Enter');
  await settle(400);
}
async function front(win) {
  await win.locator('.titlebar, .win-title').first().click({ position: { x: 60, y: 8 } }).catch(() => {});
  await settle(150);
}
async function uploadFiles(paths) {
  await front(ew());
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), ew().getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles(paths);
}
async function openBin() {
  if (await bw().count()) return front(bw());
  await ew().locator('.menubar, [role=menubar]').getByText('Go', { exact: true }).click();
  await page.locator('.menu-item').filter({ hasText: 'Recycle Bin' }).first().click();
  await bw().locator('.bin-list').waitFor();
}
async function closeBin() {
  while (await bw().count()) {
    await bw().getByRole('button', { name: 'Close' }).first().click().catch(() => {});
    await settle(200);
  }
}
async function closeArchives() {
  while (await aw().count()) {
    await aw().getByRole('button', { name: 'Close' }).first().click().catch(() => {});
    await settle(200);
  }
}
/** Store reads answer 503 (the server busy) while `fn` runs. Writes go through. */
async function with503(fn) {
  const busy = route => (route.request().method() === 'GET'
    ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The server is busy. Try again in a minute.' }) })
    : route.continue());
  await page.route('**/api/store.php?key=*', busy);
  try {
    return await fn();
  } finally {
    await page.unroute('**/api/store.php?key=*', busy);
  }
}

const dir = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'b-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const file = (name, data) => {
  writeFileSync(join(dir, name), data);
  return join(dir, name);
};

console.log('Files, Recycle Bin, Archive and file store audit (round 3), against ' + BASE);
await page.goto(BASE);

await step('set up the owner and open File Explorer in Documents', async () => {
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
  await page.keyboard.press('Control+Alt+e');
  await item('Documents').waitFor({ timeout: 15000 });
  await item('Documents').dblclick();
  await ew().locator('.crumb', { hasText: 'Documents' }).waitFor();
  await uploadFiles([file('keep.txt', 'keep me'), file('second.txt', 'two')]);
  await item('second.txt').waitFor({ timeout: 10000 });
});

// ---- Rule 7: a read that failed is never shown as an empty place --------------------------------------------------

await p1('FIL3-P1-1: a 503 while Explorer reads a folder: the status bar does not say "0 items"', async () => {
  const said = await with503(async () => {
    await ew().locator('.explorer-view').focus();
    await page.keyboard.press('F5');
    await ew().locator('.fv-empty').waitFor({ timeout: 8000 });
    return { empty: await ew().locator('.fv-empty').innerText(), status: await ew().locator('.statusbar').innerText() };
  });
  await page.keyboard.press('F5');
  await item('keep.txt').waitFor({ timeout: 8000 });
  if (/This folder is empty/i.test(said.empty)) return `the folder is shown as empty: "${said.empty}"`;
  if (/^0 items$/i.test(said.status.trim())) return `the message says the read failed, but the status bar says "${said.status}"`;
  return null;
});

await p1('FIL3-P1-2: an upload that could not even read the folder does not end with "Everything else that was picked was saved"', async () => {
  const text = await with503(async () => {
    await uploadFiles([file('during-503.txt', 'x')]);
    await page.locator('.dialog').waitFor({ timeout: 10000 });
    return dialogText();
  });
  await closeDialogs();
  if (/Everything else that was picked was saved/i.test(text)) return `nothing was saved, yet the message ends "Everything else that was picked was saved": ${text.slice(0, 300)}`;
  return null;
});

await p1('FIL3-P1-3: a 503 while searching does not say "Nothing called ..." as if the folder had been looked through', async () => {
  const shown = await with503(async () => {
    await ew().locator('input.search').fill('keep');
    await ew().locator('input.search').press('Enter');
    await page.waitForFunction(() => /found|Nothing called/.test(document.querySelector('.explorer')?.closest('.win')?.textContent ?? ''), null, { timeout: 10000 });
    await settle(300);
    return ew().locator('.search-results').innerText();
  });
  await ew().locator('input.search').fill('');
  await ew().locator('input.search').press('Escape');
  if (/Nothing called/i.test(shown)) return `the search could not read Documents, and says: "${shown.trim().slice(0, 200)}"`;
  return null;
});

await p1('FIL3-P1-4: a 503 while the Recycle Bin is listed does not show "The Recycle Bin is empty."', async () => {
  await item('second.txt').click();
  await page.keyboard.press('Delete');
  await item('second.txt').waitFor({ state: 'detached', timeout: 8000 });
  await closeBin();
  // The bin window opened while reads fail.
  const view = await with503(async () => {
    await ew().locator('.menubar, [role=menubar]').getByText('Go', { exact: true }).click();
    await page.locator('.menu-item').filter({ hasText: 'Recycle Bin' }).first().click();
    await bw().locator('.bin-list').waitFor();
    await page.locator('.dialog').waitFor({ timeout: 8000 }).catch(() => {});
    const d = await dialogText();
    await closeDialogs();
    return { dialog: d, list: await bw().locator('.bin-list').innerText() };
  });
  await closeBin();
  if (/The Recycle Bin is empty/i.test(view.list)) return `after "${view.dialog.slice(0, 120)}", the window shows "The Recycle Bin is empty." while it holds second.txt`;
  return null;
});

// ---- Rule 10: keyboard alone; Escape closes only the top dialog --------------------------------------------------

await step('FIL3 keyboard: the Recycle Bin list restores by keyboard alone (Tab in, Down, Enter)', async () => {
  await openBin();
  await bw().locator('.bin-row').first().waitFor();
  await bw().locator('.bin-list').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await bw().locator('.fv-empty', { hasText: 'empty' }).waitFor({ timeout: 8000 });
  await closeBin();
  await item('second.txt').waitFor({ timeout: 8000 });
});

await step('FIL3 keyboard: Escape on Properties closes only that dialog, not File Explorer', async () => {
  await front(ew());
  await item('keep.txt').click();
  await page.keyboard.press('Alt+Enter');
  await page.locator('.dialog').waitFor();
  await page.keyboard.press('Escape');
  await settle(300);
  ok((await page.locator('.dialog').count()) === 0, 'the Properties dialog is still open');
  ok((await ew().count()) === 1, 'Escape closed File Explorer as well');
});

await p1('FIL3-P2-1: the Recycle Bin list has Home and End, as File Explorer and the Archive Opener do', async () => {
  await item('keep.txt').click();
  await page.keyboard.press('Delete');
  await item('second.txt').click();
  await page.keyboard.press('Delete');
  await settle(500);
  await openBin();
  await bw().locator('.bin-row').nth(1).waitFor();
  await bw().locator('.bin-list').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  const sel = await bw().locator('.bin-row[aria-selected="true"]').allInnerTexts();
  const rows = await bw().locator('.bin-row').allInnerTexts();
  // Put both back for the steps after.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Enter');
  await bw().locator('.fv-empty', { hasText: 'empty' }).waitFor({ timeout: 8000 });
  await closeBin();
  if (sel.length !== 1 || sel[0] !== rows[rows.length - 1]) return `End did not move to the last row (selected: ${JSON.stringify(sel.map(s => s.split('\n')[0]))})`;
  return null;
});

// ---- Filters and timing -------------------------------------------------------------------------------------------

await p1('FIL3-P1-13: while search results are shown, Edit > Select all then Delete does not bin the folder\'s hidden items', async () => {
  await typePath('/Documents');
  await uploadFiles([file('hidden-a.txt', 'a'), file('hidden-b.txt', 'b')]);
  await item('hidden-b.txt').waitFor({ timeout: 10000 });
  await ew().locator('input.search').fill('keep');
  await ew().locator('input.search').press('Enter');
  await ew().locator('.search-hit').first().waitFor({ timeout: 10000 });
  // Select all chooses the results shown (they are rows that can be chosen); what is binned must be among them.
  const shown = await ew().locator('.search-hit .hit-name').allInnerTexts();
  await ew().locator('[role=menubar], .menubar').first().getByText('Edit', { exact: true }).click();
  await page.locator('.menu-item').filter({ hasText: /^Select all/ }).first().click();
  const del = ew().getByRole('button', { name: /Delete/ }).first();
  const enabled = await del.isEnabled().catch(() => false);
  if (enabled) await del.click();
  await settle(1500);
  await ew().locator('input.search').fill('');
  await ew().locator('input.search').press('Escape');
  await settle(500);
  const left = await ew().locator('.item-name').allInnerTexts();
  const gone = ['hidden-a.txt', 'hidden-b.txt', 'keep.txt', 'second.txt'].filter(n => !left.includes(n));
  const unseen = gone.filter(n => !shown.includes(n));
  // Put back what went, for the steps after.
  if (gone.length) {
    await openBin();
    await bw().locator('.bin-list').focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Enter');
    await bw().locator('.fv-empty', { hasText: 'empty' }).waitFor({ timeout: 15000 }).catch(() => {});
    await closeDialogs();
    await closeBin();
    await typePath('/Documents');
    await ew().locator('.explorer-view').focus();
    await page.keyboard.press('F5');
    await item('keep.txt').waitFor({ timeout: 10000 }).catch(() => {});
  }
  return unseen.length ? `with only search results on show, Select all + Delete sent ${JSON.stringify(unseen)} (never shown) to the Recycle Bin` : null;
});

await p1('FIL3-P2-3: pressing Delete twice quickly on one file does not end with "could not be deleted"', async () => {
  await typePath('/Documents');
  await item('hidden-a.txt').click();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Delete');
  await settle(2000);
  const said = await dialogText();
  await closeDialogs();
  await openBin();
  await bw().locator('.bin-list').focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Enter');
  await settle(1200);
  await closeDialogs();
  await closeBin();
  return /could not be deleted/i.test(said) ? `the file went to the bin, then a dialog said: ${said.slice(0, 200)}` : null;
});

await p1('FIL3-P1-14: at phone width (375 px) File Explorer and the Recycle Bin have no sideways scrolling', async () => {
  await page.setViewportSize({ width: 375, height: 700 });
  await settle(600);
  await openBin();
  await settle(400);
  const r = await page.evaluate(() => ['.explorer', '.bin'].map(sel => {
    const el = document.querySelector(sel);
    if (!el) return { sel, over: 'missing' };
    const win = el.closest('.win');
    const edge = (win ?? el).getBoundingClientRect().right;
    const wide = [...el.querySelectorAll('*')].filter(c => c.getBoundingClientRect().right > Math.min(edge, innerWidth) + 1 && c.getBoundingClientRect().width > 0)
      .slice(0, 3).map(c => `${c.tagName.toLowerCase()}.${[...c.classList].join('.')}`);
    return { sel, page: document.documentElement.scrollWidth - innerWidth, wide };
  }));
  await closeBin();
  await page.setViewportSize({ width: 1280, height: 800 });
  await settle(400);
  const bad = r.filter(x => x.over === 'missing' || x.page > 0 || x.wide.length);
  return bad.length ? JSON.stringify(bad) : null;
});

// ---- Rule 8: archives ---------------------------------------------------------------------------------------------

/** A zip of `n` tiny files, all in one folder (the shape of a photo or log dump). */
function manyZip(n) {
  const entries = [];
  for (let i = 0; i < n; i++) entries.push({ name: `dump/f${String(i).padStart(5, '0')}.txt`, data: new TextEncoder().encode(String(i)), modified: Date.UTC(2024, 0, 1) });
  return zipStore(entries);
}

async function extractTimed(zipName, limitMs) {
  await typePath('/Documents');
  await item(zipName).dblclick();
  await aw().locator('.archive-list').waitFor();
  await aw().getByRole('button', { name: /Extract all/ }).click();
  const dialog = page.locator('.dialog', { has: page.locator('.dialog-title', { hasText: 'Extract to' }) });
  await dialog.waitFor();
  const t0 = Date.now();
  await dialog.getByRole('button', { name: 'Extract here' }).click();
  const done = await page.waitForFunction(() => /Extracted|Stopped/.test(document.querySelector('.archive')?.closest('.win')?.querySelector('.statusbar')?.textContent ?? ''), null, { timeout: limitMs }).then(() => true, () => false);
  const ms = Date.now() - t0;
  const status = await aw().locator('.statusbar').innerText();
  const stop = await aw().getByRole('button', { name: /Cancel|Stop/ }).count();
  return { done, ms, status, stop };
}

await step('FIL3-P0-2: a zip of 3,000 small files in one folder is extracted within two minutes (it is far under the 20,000-item limit)', async () => {
  await uploadFiles([file('dump3000.zip', manyZip(3000))]);
  await item('dump3000.zip').waitFor({ timeout: 20000 });
  const r = await extractTimed('dump3000.zip', 120000);
  // A Close stops it (the window's signal); the files already written stay.
  await closeArchives();
  await closeDialogs();
  ok(r.done, `after ${Math.round(r.ms / 1000)} s it was still going: "${r.status}". Every file rewrites the whole folder record, so the time grows with the square of the count; 20,000 files (allowed) would take hours. Stop/Cancel button in the window: ${r.stop ? 'yes' : 'none'}`);
});

await p1('FIL3-P1-5: a long extract has a Cancel or Stop button in the Archive window', async () => {
  await uploadFiles([file('dump800.zip', manyZip(800))]);
  await item('dump800.zip').waitFor({ timeout: 20000 });
  await typePath('/Documents');
  await item('dump800.zip').dblclick();
  await aw().locator('.archive-list').waitFor();
  await aw().getByRole('button', { name: /Extract all/ }).click();
  const dialog = page.locator('.dialog', { has: page.locator('.dialog-title', { hasText: 'Extract to' }) });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Extract here' }).click();
  await page.waitForFunction(() => /Extracting/.test(document.querySelector('.archive')?.closest('.win')?.querySelector('.statusbar')?.textContent ?? ''), null, { timeout: 15000 });
  const stop = await aw().getByRole('button', { name: /Cancel|Stop/ }).count();
  await closeArchives();
  return stop ? null : 'while it extracts, the only way to stop is to close the window; nothing then says how many files came out';
});

await step('FIL3 keyboard: Escape in the "Extract to" window closes only it, not the Archive Opener', async () => {
  await uploadFiles([file('small.zip', zipStore([{ name: 'a.txt', data: new TextEncoder().encode('a'), modified: Date.now() }]))]);
  await item('small.zip').waitFor({ timeout: 10000 });
  await item('small.zip').dblclick();
  await aw().locator('.archive-list').waitFor();
  await aw().getByRole('button', { name: /Extract all/ }).click();
  await page.locator('.dialog').waitFor();
  await page.keyboard.press('Escape');
  await settle(300);
  ok((await page.locator('.dialog').count()) === 0, 'the Extract to window is still open');
  ok((await aw().count()) === 1, 'Escape closed the Archive Opener too');
  await closeArchives();
});

// ---- Server: bad bodies, other people ------------------------------------------------------------------------------

await step('FIL3 server: broken commit bodies get a 400 that names no path, and the next save still works', async () => {
  const r = await page.evaluate(async () => {
    const send = async body => {
      const res = await fetch('/api/store.php?op=commit', { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/octet-stream' }, body });
      return res.status + ' ' + (await res.text()).slice(0, 300);
    };
    const u8 = a => new Uint8Array(a);
    const out = [];
    out.push(await send('null'));
    out.push(await send('[1,2,3]'));
    out.push(await send(u8([1, 0xff, 0xff])));
    out.push(await send(u8([9, 1, 0, 0x2f, 0])));
    out.push(await send(u8([1, 2, 0, 0x2e, 0x2e, 0, 0, 0, 0, 0])));
    out.push(await send(u8([1, 1, 0, 0x2f, 0, 0xff, 0xff, 0xff, 0xff])));
    const keyGet = async k => (await fetch('/api/store.php?key=' + encodeURIComponent(k), { headers: { 'X-Desktop-Store': '1' } })).status;
    out.push('GET ' + (await keyGet('../users.json')));
    out.push('GET ' + (await keyGet('/../../users.json')));
    out.push('GET ' + (await keyGet('C:\\Windows\\win.ini')));
    out.push('GET ' + (await keyGet('/')));
    return out;
  });
  const bad = r.filter(x => /^5\d\d/.test(x) || /[A-Z]:\\\\|\\\\\\\\|\/users\/|\.php|stack/i.test(x));
  ok(!bad.length, 'answers: ' + JSON.stringify(r));
  ok(r.slice(0, 6).every(x => x.startsWith('400')), 'not every broken body was a 400: ' + JSON.stringify(r));
  ok(r.slice(6, 9).every(x => x === 'GET 400'), 'a key that is a path was not refused: ' + JSON.stringify(r));
  ok(r[9] === 'GET 200', 'the top folder could not be read afterwards: ' + r[9]);
  await typePath('/Documents');
  await ew().locator('.explorer-view').focus();
  await page.keyboard.press('ContextMenu');
  await page.locator('.menu-item').filter({ hasText: /^New/ }).first().click();
  await page.locator('.menu-item').filter({ hasText: /^Folder$/ }).first().click();
  await ew().locator('input.rename').waitFor();
  await ew().locator('input.rename').press('Enter');
  await item('New folder').waitFor({ timeout: 8000 });
});

let pageB = null;
await step('FIL3 rule 11: a second person cannot read, list or delete the owner\'s records by their keys', async () => {
  const made = await page.evaluate(async ([pass, next]) => {
    const r = await fetch('/api/auth.php?op=user-create', { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'sam', next, password: pass, display: 'Sam' }) });
    return r.status + ' ' + (await r.text()).slice(0, 200);
  }, [PASS, SAM_PASS]);
  ok(made.startsWith('200'), 'user-create: ' + made);
  // The owner's own keys and the Documents folder's key (files are not encrypted in this run).
  const owner = await page.evaluate(async () => {
    const keys = (await (await fetch('/api/store.php?op=keys', { headers: { 'X-Desktop-Store': '1' } })).json()).keys;
    const root = JSON.parse(new TextDecoder().decode(await (await fetch('/api/store.php?key=%2F', { headers: { 'X-Desktop-Store': '1' } })).arrayBuffer()));
    return { keys, docs: root.entries.find(e => e.name === 'Documents').id };
  });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctxB.route('**/*', route => (route.request().url().startsWith(ORIGIN) ? route.continue() : route.abort()));
  pageB = await ctxB.newPage();
  pageB.on('pageerror', e => problems.push('B pageerror: ' + e.message));
  await pageB.goto(BASE);
  await pageB.getByText('Log in for more').click({ timeout: 20000 }).catch(() => {});
  await pageB.locator('.gate input[autocomplete=username]').fill('sam', { timeout: 20000 });
  await pageB.locator('.gate input[type=password]').fill(SAM_PASS);
  await pageB.locator('.gate-go').click();
  for (let i = 0; i < 8; i++) {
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
  const seen = await pageB.evaluate(async ({ keys, docs }) => {
    const get = async k => (await fetch('/api/store.php?key=' + encodeURIComponent(k), { headers: { 'X-Desktop-Store': '1' } })).status;
    const mine = (await (await fetch('/api/store.php?op=keys', { headers: { 'X-Desktop-Store': '1' } })).json()).keys;
    const statuses = [];
    for (const k of keys.filter(k => k !== '/').slice(0, 40)) statuses.push(await get(k));
    // A delete of the owner's Documents record, as sam: [op 2][len][key][expect "*"]
    const key = new TextEncoder().encode(docs);
    const body = new Uint8Array(1 + 2 + key.length + 1 + 1);
    body[0] = 2; body[1] = key.length; body[2] = 0; body.set(key, 3); body[3 + key.length] = 1; body[4 + key.length] = 0x2a;
    const del = (await fetch('/api/store.php?op=commit', { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/octet-stream' }, body })).status;
    return { statuses, shared: mine.filter(k => k !== '/' && keys.includes(k)), del };
  }, owner);
  ok(seen.statuses.every(s => s === 404), `sam read some of the owner's records: ${JSON.stringify(seen.statuses)}`);
  ok(!seen.shared.length, `sam's key list holds the owner's keys: ${seen.shared.slice(0, 3)}`);
  const still = await page.evaluate(async docs => (await fetch('/api/store.php?key=' + docs, { headers: { 'X-Desktop-Store': '1' } })).status, owner.docs);
  ok(still === 200, 'the owner\'s Documents record is gone after sam\'s delete: ' + still);
});

// ---- Another device deletes what this one shows --------------------------------------------------------------------

await p1('FIL3-P1-6: Download of a file another device deleted meanwhile says so (no empty zip "downloaded")', async () => {
  await typePath('/Documents');
  await item('keep.txt').click();
  // The other device: the owner signed in in a second browser deletes keep.txt for good, through the store.
  const ctxC = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pageC = await ctxC.newPage();
  await ctxC.route('**/*', route => (route.request().url().startsWith(ORIGIN) ? route.continue() : route.abort()));
  await pageC.goto(BASE);
  await pageC.getByText('Log in for more').click({ timeout: 20000 }).catch(() => {});
  await pageC.locator('.gate input[autocomplete=username]').fill('tester', { timeout: 20000 });
  await pageC.locator('.gate input[type=password]').fill(PASS);
  await pageC.locator('.gate-go').click();
  await pageC.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await pageC.keyboard.press('Control+Alt+e');
  const cw = pageC.locator('.win', { has: pageC.locator('.explorer') }).first();
  await cw.locator('.item', { hasText: 'Documents' }).first().dblclick();
  await cw.locator('.item', { hasText: 'keep.txt' }).first().click();
  await pageC.keyboard.press('Delete');
  await cw.locator('.item', { hasText: 'keep.txt' }).first().waitFor({ state: 'detached', timeout: 8000 });
  await ctxC.close();
  // Back on this device, keep.txt is still on show and selected.
  const dl = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await ew().getByRole('button', { name: 'Download' }).click();
  const got = await dl;
  await settle(500);
  const said = await dialogText();
  await closeDialogs();
  await page.keyboard.press('F5');
  if (got) return `a file called "${got.suggestedFilename()}" was downloaded, with nothing of keep.txt in it${said ? '; dialog: ' + said : ''}`;
  return null;
});

// ---- Store read answered "not found" by something in the way ----------------------------------------------------

await p1('FIL3-P1-7: a top-folder read answered 404 (a proxy, a broken host) does not loop on saves for ever', async () => {
  let commits = 0;
  const count = req => req.url().includes('op=commit') && commits++;
  page.on('request', count);
  await page.route('**/api/store.php?key=%2F', route => route.fulfill({ status: 404, contentType: 'text/html', body: '<html>Not Found</html>' }));
  await page.reload();
  await settle(6000);
  page.off('request', count);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.reload();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 }).catch(() => {});
  return commits > 10 ? `${commits} saves were sent in 6 s while the top folder read came back 404, and nothing was said` : null;
});

ok(true, '');
if (pageB) await pageB.context().close();
console.log(`\n${passed} passed, ${failures.length} failed` + (infos.length ? ` (${infos.length} P1 info)` : ''));
if (outside.length) console.log('refused outside requests:', [...new Set(outside)].slice(0, 10).join(' '));
if (problems.length) console.log('page problems:\n  ' + [...new Set(problems)].slice(0, 15).join('\n  '));
await browser.close();
process.exit(failures.length ? 1 : 0);
