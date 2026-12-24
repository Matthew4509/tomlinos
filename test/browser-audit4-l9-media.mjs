// L9 media faults in a real headless Chrome on a real build: Archive Extract keeps each file's date (MED4-P1-2), a
// playlist skips a damaged item and plays the next (MED4-P1-3), getting a long PDF ready to print can be cancelled
// (MED4-P1-7), and a filled-in PDF form field with no saved look is drawn (MED4-P1-8). MED4-P1-6 (Ctrl+P answered
// twice) needs the built-in Office Printer, which this release hides: test/audit4-l9-ctrl-p.test.ts proves it.
// Needs the dev server (server/dev-router.php) on a FRESH, EMPTY data folder, and out/ built:
//   node test/browser-audit4-l9-media.mjs http://127.0.0.1:<port> <data folder> <scratch folder>
// Every request not to the server is blocked and listed.
import { chromium } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';

const BASE = process.argv[2];
const DATA = process.argv[3];
const DIR = process.argv[4];
if (!BASE || !DATA || !DIR) {
  console.log('usage: node test/browser-audit4-l9-media.mjs <base address> <data folder> <scratch folder>');
  process.exit(2);
}
mkdirSync(DIR, { recursive: true });
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = randomUUID();
let passed = 0;
const failures = [];
const blocked = [];
const ok = (v, what) => { if (!v) throw new Error(what); };

// ---- files ----
/** A stored zip; every entry dated 2001-02-03 12:00 (DOS date 0x2a43, time 0x6000). */
function makeZip(files) {
  const locals = []; const central = []; let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(content);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6);
    head.writeUInt16LE(0x6000, 10); head.writeUInt16LE(0x2a43, 12);
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(raw.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(nameBuf.length, 26);
    locals.push(head, nameBuf, raw);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8);
    c.writeUInt16LE(0x6000, 12); c.writeUInt16LE(0x2a43, 14);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(raw.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + raw.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
function wav() {
  const n = 8000; const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), 44 + i * 2);
  return b;
}
/** A PDF from numbered objects (the viewer finds them without a cross-reference table). */
function pdf(objects) {
  const parts = ['%PDF-1.4\n'];
  for (const [id, body] of Object.entries(objects)) {
    if (typeof body === 'string') parts.push(`${id} 0 obj\n${body}\nendobj\n`);
    else parts.push(`${id} 0 obj\n<< /Length ${Buffer.byteLength(body[0])} >>\nstream\n${body[0]}\nendstream\nendobj\n`);
  }
  parts.push('trailer\n<< /Root 1 0 R >>\n%%EOF\n');
  return Buffer.from(parts.join(''), 'latin1');
}
// 40 busy A4 pages that share one content stream of 40,000 small squares: getting them ready to print takes a while.
const PAGES = 40;
const busy = Array.from({ length: 40000 }, (_, i) => `${(i * 7) % 580} ${(i * 13) % 830} 3 3 re f`).join('\n');
const longPdf = pdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: `<< /Type /Pages /Kids [${Array.from({ length: PAGES }, (_, i) => `${10 + i} 0 R`).join(' ')}] /Count ${PAGES} /MediaBox [0 0 595 842] >>`,
  4: [busy],
  ...Object.fromEntries(Array.from({ length: PAGES }, (_, i) => [10 + i, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'])),
});
// One page with nothing on it but a filled-in text field and a ticked box, neither with a saved look.
const formPdf = pdf({
  1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R 6 0 R] /NeedAppearances true >> >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 200] >>',
  3: '<< /Type /Page /Parent 2 0 R /Annots [5 0 R 6 0 R] >>',
  5: '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Filled in by hand) /DA (/Helv 14 Tf 0 g) /Rect [20 120 280 150] >>',
  6: '<< /Type /Annot /Subtype /Widget /FT /Btn /T (agree) /V /Yes /AS /Yes /Rect [20 40 50 70] >>',
});
const files = {
  'dated.zip': makeZip([['old.txt', 'from 2001']]),
  'broken.mp4': Buffer.from('this is not a video at all '.repeat(500)),
  'good.wav': wav(),
  'list.m3u': Buffer.from('broken.mp4\ngood.wav\n'),
  'long.pdf': longPdf,
  'form.pdf': formPdf,
};
for (const [n, b] of Object.entries(files)) writeFileSync(join(DIR, n), b);

// ---- browser ----
const context = await chromium.launchPersistentContext(join(DIR, 'chrome-profile-' + Date.now()), {
  executablePath: CHROME, headless: true, viewport: { width: 1400, height: 900 }, args: ['--autoplay-policy=no-user-gesture-required'],
});
await context.route('**/*', route => {
  const u = new URL(route.request().url());
  if (u.hostname === '127.0.0.1') return route.continue();
  blocked.push(route.request().url());
  return route.abort();
});
// The browser's own print box would stop a headless run: it is counted instead.
await context.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints++; }; });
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
const pw = () => page.locator('.win', { has: page.locator('.pdf-stage') }).first();
const exact = name => new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: exact(name) }) }).first();
async function typePath(text) {
  await ew().locator('.explorer-view').focus();
  await page.keyboard.press('Control+l');
  const box = ew().locator('input.address');
  await box.fill(text);
  await box.press('Enter');
  await page.waitForTimeout(500);
}
async function closeWins(cls) {
  for (let i = 0; i < 6 && (await page.locator('.win', { has: page.locator(cls) }).count()); i++) {
    await page.locator('.win', { has: page.locator(cls) }).first().getByRole('button', { name: 'Close' }).click().catch(() => {});
    await page.waitForTimeout(150);
  }
}
/** Every file under the data folder whose text holds `needle`. */
function grepData(needle, dir = DATA, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const s = statSync(p);
    if (s.isDirectory()) grepData(needle, p, out);
    else if (s.size < 5_000_000 && readFileSync(p, 'latin1').includes(needle)) out.push(p);
  }
  return out;
}

await page.goto(BASE);
await step('set up the owner (files not encrypted, so the stored dates can be read), upload the files into Documents', async () => {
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
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ew().getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles(Object.keys(files).map(n => join(DIR, n)));
  for (const n of Object.keys(files)) await item(n).waitFor({ timeout: 30000 });
  ok(grepData('dated.zip').length > 0, 'the upload did not reach the data folder given');
});

await step('MED4-P1-2: Extract keeps the date the zip stores for each file (old.txt is from 2001)', async () => {
  await item('dated.zip').dblclick();
  await aw().locator('.archive-list').waitFor({ timeout: 15000 });
  await aw().getByRole('button', { name: /Extract all/ }).click();
  const dialog = page.locator('.dialog', { has: page.locator('.dialog-title', { hasText: 'Extract to' }) });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Extract here' }).click();
  await page.waitForFunction(() => /Extracted|Stopped/.test(document.querySelector('.archive')?.closest('.win')?.querySelector('.statusbar')?.textContent ?? ''), null, { timeout: 30000 });
  await page.waitForTimeout(800);
  await closeWins('.archive');
  const years = grepData('old.txt').map(p => readFileSync(p, 'utf8'))
    .flatMap(t => [...t.matchAll(/"old\.txt"[^}]*?"modified"\s*:\s*(\d{12,})/g)].map(m => new Date(Number(m[1])).getFullYear()));
  console.log(`       stored years for old.txt: ${JSON.stringify(years)}`);
  ok(years.length && years.every(y => y === 2001), `old.txt was saved dated ${JSON.stringify(years)}, not 2001`);
});

await step('MED4-P1-3: a playlist whose first item is damaged says so and goes on to the next one (good.wav plays)', async () => {
  await typePath('/Documents');
  await item('list.m3u').dblclick();
  const w = page.locator('.win', { has: page.locator('.player') }).first();
  await w.locator('.statusbar', { hasText: /2 of 2/ }).waitFor({ timeout: 15000 });
  const toast = page.locator('.toast', { hasText: /Skipped “broken\.mp4” \(1 of 2\)/ });
  await toast.first().waitFor({ timeout: 5000 });
  console.log(`       told: ${(await toast.first().innerText()).replace(/\s+/g, ' ').slice(0, 200)}`);
  ok((await w.locator('audio').count()) === 1, 'good.wav is not on the page');
  await closeWins('.player');
});

await step('MED4-P1-7: getting a long PDF ready to print can be cancelled; nothing is printed, and it can be printed again', async () => {
  await typePath('/Documents');
  await item('long.pdf').dblclick();
  await pw().locator('.statusbar', { hasText: /Page 1 of 40/ }).waitFor({ timeout: 30000 });
  const cancel = pw().getByRole('button', { name: 'Cancel printing' });
  ok(!(await cancel.isVisible()), 'Cancel printing shows before anything is printing');
  await pw().locator('.pdf-stage').click();
  await page.keyboard.press('Control+p');
  // Too many pages for one print asks for a range first: take the one offered.
  const range = page.locator('.dialog', { hasText: 'Print some of the pages' });
  if (await range.waitFor({ timeout: 1500 }).then(() => true).catch(() => false)) await range.getByRole('button', { name: 'Print' }).click();
  await pw().locator('.statusbar', { hasText: /ready to print/ }).waitFor({ timeout: 10000 });
  await cancel.waitFor({ state: 'visible', timeout: 5000 });
  const at = await pw().locator('.statusbar').innerText();
  await cancel.click();
  await pw().locator('.statusbar', { hasText: 'Printing was cancelled' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => ({ prints: window.__prints, holder: !!document.querySelector('.sheet-print'), printing: document.body.classList.contains('printing-sheet') }));
  console.log(`       cancelled at "${at}"; afterwards ${JSON.stringify(after)}`);
  ok(after.prints === 0 && !after.holder && !after.printing, `print went on after Cancel: ${JSON.stringify(after)}`);
  ok(!(await cancel.isVisible()), 'Cancel printing still shows');
  ok((await page.locator('.win', { has: page.locator('.op') }).count()) === 0, 'Ctrl+P opened the Office Printer as well');
  // Again, stopped with Escape this time. The page has the keys back after the button went (no click needed).
  ok(await pw().locator('.pdf-stage').evaluate(el => el === document.activeElement), 'the page did not get the keys back after Cancel printing');
  await page.keyboard.press('Control+p');
  if (await range.waitFor({ timeout: 1500 }).then(() => true).catch(() => false)) await range.getByRole('button', { name: 'Print' }).click();
  await cancel.waitFor({ state: 'visible', timeout: 5000 });
  await pw().locator('.pdf-stage').press('Escape');
  await pw().locator('.statusbar', { hasText: 'Printing was cancelled' }).waitFor({ timeout: 5000 });
  ok((await page.evaluate(() => window.__prints)) === 0, 'Escape did not stop it');
  await closeWins('.pdf-stage');
});

await step('MED4-P1-8: a filled-in form field with no saved look is drawn (its words and the tick are on the page)', async () => {
  await closeWins('.pdf-stage');
  await typePath('/Documents');
  await item('form.pdf').dblclick();
  await pw().locator('.statusbar', { hasText: /Page 1 of 1/ }).waitFor({ timeout: 30000 });
  const ink = await pw().locator('canvas.pdf-canvas').evaluate(c => {
    const g = c.getContext('2d');
    const count = (fx0, fy0, fx1, fy1) => {
      const x = Math.round(c.width * fx0), y = Math.round(c.height * fy0);
      const d = g.getImageData(x, y, Math.max(1, Math.round(c.width * (fx1 - fx0))), Math.max(1, Math.round(c.height * (fy1 - fy0)))).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) dark++;
      return dark;
    };
    // The text field is at 20-280 x 120-150 of a 300 x 200 page, the box at 20-50 x 40-70 (PDF y goes up).
    return { field: count(20 / 300, 50 / 200, 280 / 300, 80 / 200), box: count(20 / 300, 130 / 200, 50 / 300, 160 / 200), status: '' };
  });
  ink.status = await pw().locator('.statusbar').innerText();
  console.log(`       dark pixels: ${JSON.stringify(ink)}`);
  ok(ink.field > 20, `the text field's words are not drawn: ${JSON.stringify(ink)}`);
  ok(ink.box > 5, `the tick is not drawn: ${JSON.stringify(ink)}`);
  await closeWins('.pdf-stage');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  FAIL: ' + f);
console.log('not reached (blocked): ' + JSON.stringify([...new Set(blocked)]));
await context.close();
process.exit(failures.length || blocked.length ? 1 : 0);
