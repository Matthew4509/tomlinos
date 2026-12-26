// Archive Opener in the real app: a crafted .gz full of gzip-header bytes opens at once, and a slow .gz can be stopped
// while it is being read, with the window staying usable. Needs the dev server on a FRESH data folder.
//   node test/browser-audit4-archive.mjs http://127.0.0.1:<port> <files folder>
// Every request not to the server is blocked and listed.
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BASE = process.argv[2];
const DIR = process.argv[3];
mkdirSync(DIR, { recursive: true });
let passed = 0;
const failures = [];
const blocked = [];
const ok = (v, what) => { if (!v) throw new Error(what); };

const magic = (() => { const b = new Uint8Array(8000 * 3); for (let i = 0; i < 8000; i++) b.set([0x1f, 0x8b, 0x08], i * 3); return gzipSync(b, { level: 0 }); })();
// Two members, the first unpacking to 300 MB: read member by member, this takes seconds.
const slow = Buffer.concat([gzipSync(Buffer.alloc(300 * 1024 * 1024), { level: 9 }), gzipSync(Buffer.from('end'))]);
/** A ustar header and data for one file (W24-P2-7's cut .tar). */
function tarEntry(name, data) {
  const head = Buffer.alloc(512);
  head.write(name, 0); head.write('0000644\0', 100); head.write('0000000\0', 108); head.write('0000000\0', 116);
  head.write(data.length.toString(8).padStart(11, '0') + '\0', 124); head.write((1_600_000_000).toString(8).padStart(11, '0') + '\0', 136);
  head.write('        ', 148); head[156] = 48; head.write('ustar\0', 257); head.write('00', 263);
  let sum = 0;
  for (const b of head) sum += b;
  head.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([head, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
// W24-P2-6: a .gz with other bytes after its end; W24-P2-7: a .tar cut short in its last file.
const junk = Buffer.concat([gzipSync(Buffer.from('hello world')), Buffer.from('junkjunk!')]);
const cut = Buffer.concat([tarEntry('a.txt', Buffer.from('alpha')), tarEntry('big.bin', Buffer.alloc(4000, 7)).subarray(0, 512 + 1500)]);
const files = { 'magic.gz': magic, 'slow.gz': slow, 'junk.txt.gz': junk, 'cut.tar': cut };
for (const [n, b] of Object.entries(files)) writeFileSync(join(DIR, n), b);

const context = await chromium.launchPersistentContext(join(DIR, 'chrome-profile-' + Date.now()), { executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, viewport: { width: 1400, height: 900 } });
await context.route('**/*', route => {
  const u = route.request().url();
  if (u.startsWith(BASE + '/')) return route.continue();
  blocked.push(u);
  return route.abort();
});
const page = context.pages()[0] ?? await context.newPage();
page.on('pageerror', e => console.log('  pageerror: ' + e.message.slice(0, 300)));

async function step(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); }
  catch (error) { failures.push(name); console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 700)); }
  for (let i = 0; i < 4 && (await page.locator('.dialog').count()); i++) {
    await page.locator('.dialog').last().getByRole('button').last().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
    await page.waitForTimeout(100);
  }
}
const ew = () => page.locator('.win', { has: page.locator('.explorer') }).first();
const aw = () => page.locator('.win', { has: page.locator('.archive') }).first();
const exact = name => new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: exact(name) }) }).first();
const archiveText = () => page.evaluate(() => document.querySelector('.archive')?.textContent ?? '');
async function closeArchives() {
  for (let i = 0; i < 6 && (await page.locator('.win', { has: page.locator('.archive') }).count()); i++) {
    await aw().getByRole('button', { name: 'Close' }).click().catch(() => {});
    await page.waitForTimeout(150);
  }
}

await page.goto(BASE);
await step('set up the owner, open File Explorer, upload the two .gz files into Documents', async () => {
  await page.locator('.gate h1').first().waitFor({ timeout: 30000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  const user = page.getByLabel('User name (for signing in)');
  if (await user.count()) await user.fill('tester');
  await page.locator('.gate input[type=password]').last().fill('archive-audit-harbour-27');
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
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ew().getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles(Object.keys(files).map(n => join(DIR, n)));
  for (const n of Object.keys(files)) await item(n).waitFor({ timeout: 30000 });
});

await step('MED4-P0-2: a 23 KB crafted .gz full of gzip-header bytes opens in under 5 s', async () => {
  const t0 = Date.now();
  await item('magic.gz').dblclick();
  await aw().locator('.archive-list').waitFor({ timeout: 5000 });
  console.log(`       listed after ${Date.now() - t0} ms: ${(await aw().locator('.statusbar').innerText()).trim()}`);
  await closeArchives();
});

await step('W24-P2-6, W24-P2-7: a .gz with junk after it and a .tar cut short open, list what is whole and say what is not', async () => {
  await item('junk.txt.gz').dblclick();
  await aw().locator('.archive-list').waitFor({ timeout: 5000 });
  const gzNote = (await aw().locator('.archive-note').innerText()).trim();
  ok(/9 extra bytes after its end, which were left out/.test(gzNote), `the .gz says: ${gzNote}`);
  ok((await aw().locator('.archive-row').count()) === 1, 'the file inside the .gz is not listed');
  await closeArchives();
  await item('cut.tar').dblclick();
  await aw().locator('.archive-list').waitFor({ timeout: 5000 });
  const tarNote = (await aw().locator('.archive-note').innerText()).trim();
  ok(/“big\.bin” is not whole/.test(tarNote), `the .tar says: ${tarNote}`);
  const rows = await aw().locator('.archive-row').allInnerTexts();
  ok(rows.length === 2 && rows.some(t => /a\.txt/.test(t)) && rows.some(t => /big\.bin[\s\S]*Cut short/.test(t)), `rows: ${JSON.stringify(rows)}`);
  await closeArchives();
});

let fullMs = 0;
await step('MED4-P0-2: a slow .gz, read without stopping, does finish (and takes long enough to stop)', async () => {
  const t0 = Date.now();
  await item('slow.gz').dblclick();
  await aw().getByRole('button', { name: 'Stop' }).waitFor({ timeout: 5000 });
  await aw().locator('.archive-list').waitFor({ timeout: 60000 });
  fullMs = Date.now() - t0;
  console.log(`       read whole in ${fullMs} ms: ${(await aw().locator('.statusbar').innerText()).trim()}`);
  await closeArchives();
  ok(fullMs > 1000, `it read in ${fullMs} ms, too fast to prove Stop`);
});

await step('MED4-P0-2: Stop while reading really stops it, and the window stays usable', async () => {
  const t0 = Date.now();
  await item('slow.gz').dblclick();
  const stop = aw().getByRole('button', { name: 'Stop' });
  await stop.waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  ok(/Reading\.\.\./.test(await archiveText()), 'it was not reading any more when Stop was to be clicked');
  await stop.click();
  const tStop = Date.now();
  await page.waitForFunction(() => /Stopped reading/.test(document.querySelector('.archive')?.textContent ?? ''), null, { timeout: 2000 });
  console.log(`       stopped ${Date.now() - tStop} ms after the click (${tStop - t0} ms in)`);
  // Wait past the time a whole read takes: nothing replaces the message (the unpacking did stop).
  await page.waitForTimeout(Math.max(2000, fullMs + 1000 - (Date.now() - t0)));
  const after = await archiveText();
  ok(/Stopped reading/.test(after) && !(await aw().locator('.archive-list').count()), `after stopping the window shows: ${after.slice(0, 120)}`);
  // The window still works: its File menu opens, and Open shows the file picker.
  await aw().getByRole('menuitem', { name: 'File' }).or(aw().getByRole('button', { name: 'File' })).first().click();
  const open = page.getByRole('menuitem', { name: /^Open/ }).first();
  await open.waitFor({ timeout: 3000 });
  await open.click();
  await page.locator('.dialog').first().waitFor({ timeout: 5000 });
  console.log(`       File > Open shows: ${(await page.locator('.dialog .dialog-title').first().innerText()).trim()}`);
  await page.keyboard.press('Escape');
  await closeArchives();
});

console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
if (blocked.length) console.log('blocked requests: ' + [...new Set(blocked)].join(', '));
await context.close();
process.exit(failures.length || blocked.length ? 1 : 0);
