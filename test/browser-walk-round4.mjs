// Faults from the app walk (26 Dec 2026), fourth round of fixes, that only show in a real Chrome: each step is named by
// its fault ID and failed before its fix. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the
// owner), and `npm run build` done.
//   node test/browser-walk-round4.mjs [http://127.0.0.1:3740]
// ONLY=<words> runs just the steps whose names hold them (and the set-up). Every request not to the server is blocked.
import { chromium } from 'playwright-core';
import { crc32 } from 'node:zlib';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3740';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
let passed = 0;
const failures = [];
const blocked = [];
const ONLY = process.env.ONLY ?? '';

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
await context.route('**/*', route => (route.request().url().startsWith(BASE + '/') ? route.continue() : (blocked.push(route.request().url()), route.abort())));
const page = await context.newPage();
page.setDefaultTimeout(15000);
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

async function closeDialogs() {
  const said = [];
  for (let i = 0; i < 5 && (await page.locator('.dialog').count()); i++) {
    said.push((await page.locator('.dialog').last().innerText()).replace(/\s+/g, ' '));
    await page.locator('.dialog').last().getByRole('button').last().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
    await page.waitForTimeout(150);
  }
  return said;
}
async function step(name, fn) {
  if (ONLY && !name.includes(ONLY) && !name.startsWith('set up')) return;
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  await closeDialogs().catch(() => {});
  await page.evaluate(() => document.querySelectorAll('.win .win-close').forEach(b => b.click())).catch(() => {});
  await page.waitForTimeout(300);
  await closeDialogs().catch(() => {});
}

/** A stored (not packed) zip of [name, text] pairs. */
function makeZip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const n = Buffer.from(name);
    const raw = Buffer.from(text);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(raw.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    locals.push(h, n, raw);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(raw.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + raw.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Writes bytes straight into the person's store, as a test set-up (not through an app). */
const fsWriteBytes = (path, bytes) =>
  page.evaluate(
    async ([p, b]) => {
      const { FileSystem } = await import('/app/fs/fs.js');
      const { ServerStore } = await import('/app/store/server-store.js');
      const fs = new FileSystem(new ServerStore('api/store.php'));
      await fs.ensureFolder(p.slice(0, p.lastIndexOf('/')) || '/');
      await fs.writeFile(p, new Uint8Array(b));
    },
    [path, [...bytes]],
  );
const fsList = path =>
  page.evaluate(async p => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    const fs = new FileSystem(new ServerStore('api/store.php'));
    return (await fs.exists(p)) ? (await fs.list(p)).map(e => e.name).sort() : null;
  }, path);

const ew = () => page.locator('.win', { has: page.locator('.explorer') }).first();
const aw = () => page.locator('.win', { has: page.locator('.archive') }).first();
const exact = name => new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: exact(name) }) }).first();

async function openZip(folder, name) {
  if (!(await ew().count())) await page.keyboard.press('Control+Alt+e');
  await ew().locator('.explorer-view').waitFor();
  await ew().locator('.explorer-view').focus();
  await page.keyboard.press('Control+l');
  await ew().locator('input.address').fill(folder);
  await ew().locator('input.address').press('Enter');
  await item(name).dblclick();
  await aw().locator('.archive-list').waitFor();
  await page.waitForTimeout(300);
}
async function extract(button) {
  await aw().getByRole('button', { name: button }).click();
  const dialog = page.locator('.dialog', { has: page.locator('.dialog-title', { hasText: 'Extract to' }) });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Extract here' }).click();
  await page.waitForFunction(() => /Extracted|Stopped/.test(document.querySelector('.archive')?.closest('.win')?.querySelector('.statusbar')?.textContent ?? '') || document.querySelectorAll('.dialog').length, null, { timeout: 60000 });
  await page.waitForTimeout(600);
  const said = await closeDialogs();
  return { status: await aw().locator('.statusbar').innerText(), said };
}

console.log('Walk fixes, round 4, against ' + BASE);
await page.goto(BASE);

await step('set up the owner and put the test archives in Documents', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await fsWriteBytes('/Documents/w24/twins.zip', makeZip([['a.txt', 'lower'], ['A.txt', 'UPPER'], ['other.txt', 'o']]));
  await fsWriteBytes('/Documents/w24/same.zip', makeZip([['a.txt', 'first copy'], ['a.txt', 'second copy!!']]));
  await fsWriteBytes('/Documents/w24/fails.zip', makeZip([['one.txt', '1'], ['two.txt', '2']]));
  await fsWriteBytes('/Documents/w24/rows.zip', makeZip(Array.from({ length: 40 }, (_, i) => [`row${String(i).padStart(2, '0')}.txt`, String(i)])));
  await fsWriteBytes('/Documents/w24/keys.zip', makeZip([['k1.txt', '1'], ['k2.txt', '2']]));
});

await step('W24-P1-1: ticking one of two files whose names differ only in case extracts that one only', async () => {
  await openZip('/Documents/w24', 'twins.zip');
  await aw().locator('.archive-row', { has: page.locator('.archive-name', { hasText: exact('a.txt') }) }).locator('input').check();
  // Only that row shows ticked.
  const ticked = await aw().locator('.archive-row input:checked').count();
  ok(ticked === 1, `${ticked} rows show ticked`);
  const r = await extract(/Extract selected/);
  ok(/Extracted 1 file\b/.test(r.status), 'status: ' + r.status + ' ' + r.said.join(' / '));
  const got = await fsList('/Documents/w24/twins');
  ok(JSON.stringify(got) === JSON.stringify(['a.txt']), 'the folder holds ' + JSON.stringify(got));
});

await step('W24-P1-5: two entries of one name each get a row of their own, with their own size', async () => {
  await openZip('/Documents/w24', 'same.zip');
  const sizes = await aw().locator('.archive-size').allInnerTexts();
  ok(sizes.length === 2, `the list shows ${sizes.length} row(s): ${sizes.join(', ')}`);
  ok(sizes.join(' ').includes('10 bytes') && sizes.join(' ').includes('13 bytes'), 'sizes: ' + sizes.join(', '));
});

await step('W24-P1-7: an extract that fails part way says where the folder made for it is', async () => {
  await openZip('/Documents/w24', 'fails.zip');
  // The folder is made (the first save); the save of its files is refused by the server.
  let commits = 0;
  await page.route('**/api/store.php?op=commit*', route => (++commits >= 2 ? route.fulfill({ status: 503, body: 'down for a moment' }) : route.continue()));
  const r = await extract(/Extract all/);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const all = r.status + ' ' + r.said.join(' / ');
  ok(/“fails”/.test(r.status), 'the status line does not name the folder: ' + r.status);
  ok(r.said.some(s => s.includes('“fails”')), 'the box does not name the folder: ' + all);
});

await step('W24-P2-9: one Tab from a list of 40 rows leaves the list; the rows\' tick boxes are not each a Tab stop', async () => {
  await openZip('/Documents/w24', 'rows.zip');
  await aw().locator('.archive-row').first().focus();
  await page.keyboard.press('Tab');
  const inList = await page.evaluate(() => !!document.activeElement?.closest('.archive-list'));
  ok(!inList, 'after one Tab the keyboard is still in the list, on a tick box');
  // Space on a row still ticks it.
  await aw().locator('.archive-row').nth(2).focus();
  await page.keyboard.press(' ');
  ok((await aw().locator('.archive-row input:checked').count()) === 1, 'Space on a row did not tick it');
});

await step('W24-P2-10: after an Extract by keyboard, the keyboard is back on the list, not dropped to the page', async () => {
  await openZip('/Documents/w24', 'keys.zip');
  await aw().getByRole('button', { name: /Extract all/ }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('.dialog', { has: page.locator('.dialog-title', { hasText: 'Extract to' }) });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Extract here' }).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /Extracted/.test(document.querySelector('.archive')?.closest('.win')?.querySelector('.statusbar')?.textContent ?? ''), null, { timeout: 30000 });
  await page.waitForTimeout(400);
  const where = await page.evaluate(() => {
    const a = document.activeElement;
    return a === document.body ? 'the page itself' : a?.closest('.archive-list') ? 'the list' : (a?.className || a?.tagName || 'nothing');
  });
  ok(where === 'the list', 'the keyboard is on ' + where);
  // So the arrow keys move along the rows at once.
  await page.keyboard.press('ArrowDown');
  const on = await page.evaluate(() => document.activeElement?.querySelector('.archive-name')?.textContent);
  ok(on === 'k2.txt', 'ArrowDown went to ' + on);
});

if (problems.length) console.log('  page errors: ' + problems.join(' | '));
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
console.log('blocked (not reached): ' + ([...new Set(blocked)].join(', ') || 'none'));
await browser.close();
process.exit(failures.length || blocked.length ? 1 : 0);
