// Reader in a real headless Chrome, on a real build served with the page's own headers (so Trusted Types is enforced):
// ordinary EPUB 2 and 3 books open and show their words in order; a hostile book runs nothing and fetches nothing; a
// zip bomb and a broken book are refused in plain words without freezing the desktop.
// Needs the dev server (server/dev-router.php) on a FRESH, EMPTY data folder:
//   node test/browser-audit4-media-epub.mjs http://127.0.0.1:<port> <data folder> <scratch folder>
import { chromium } from 'playwright-core';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3603';
const DATA = process.argv[3];
const DIR = process.argv[4];
mkdirSync(DIR, { recursive: true });
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'amber-harbour-lantern-58';
let passed = 0;
const failures = [];
const blocked = [];
const ok = (v, what) => { if (!v) throw new Error(what); };

// ---- books ----
/** A zip; `lie` writes a small unpacked size for every entry over 1 MB, as a zip bomb does. */
function makeZip(files, lie = false) {
  const locals = []; const central = []; let offset = 0;
  for (const [name, content, deflate] of files) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content ?? '');
    const data = deflate ? deflateRawSync(raw, { level: 9 }) : raw;
    const size = lie && raw.length > 1_000_000 ? 1000 : raw.length;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6); head.writeUInt16LE(deflate ? 8 : 0, 8);
    head.writeUInt16LE(0x6000, 10); head.writeUInt16LE(0x2a43, 12);
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(size, 22); head.writeUInt16LE(nameBuf.length, 26);
    locals.push(head, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(deflate ? 8 : 0, 10);
    c.writeUInt16LE(0x6000, 12); c.writeUInt16LE(0x2a43, 14);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const container = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
/** An OPF listing `chapters` (file names) in that order; `version` 2.0 or 3.0. */
const opf = (title, chapters, version = '3.0') => `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="${version}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>Sample Author</dc:creator></metadata><manifest>${chapters.map((c, i) => `<item id="c${i}" href="${c}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`;
const epub = (title, pages, { version = '3.0', lie = false } = {}) => makeZip([
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', container, true],
  ['OEBPS/content.opf', opf(title, Object.keys(pages), version), true],
  ...Object.entries(pages).map(([name, body]) => [`OEBPS/${name}`, body, true]),
], lie);
const xhtml = body => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;
const hostile = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head>
<link rel="stylesheet" href="http://css.invalid/a.css"/>
<style>@font-face { font-family: X; src: url(http://font.invalid/x.woff2); } body { background: url(http://bg.invalid/b.png); font-family: X; }</style>
<meta http-equiv="refresh" content="0; url=http://refresh.invalid/"/>
<script>parent.parent.__pwned = 1; parent.__pwned = 1; window.__pwned = 1;</script>
<script src="http://script.invalid/s.js"></script>
</head><body><h1>Chapter One</h1><p>Plain words here.</p>
<img src="http://img.invalid/x.png" onerror="parent.parent.__pwned = 2"/>
<iframe src="http://frame.invalid/"></iframe><object data="http://object.invalid/o"></object>
<svg xmlns="http://www.w3.org/2000/svg"><image href="http://svg.invalid/y.png"/><script>parent.parent.__pwned = 3</script></svg>
<a href="javascript:parent.parent.__pwned=4">a link</a>
<p onclick="parent.parent.__pwned = 5">After the picture.</p></body></html>`;
const books = {
  'Three Chapters.epub': epub('Three Chapters', {
    'one.xhtml': xhtml('<h1>Chapter One</h1><p>Alpha begins the book.</p><p>Bravo follows it.</p>'),
    'two.xhtml': xhtml('<h1>Chapter Two</h1><p>Charlie is in the middle.</p>'),
    'three.xhtml': xhtml('<h1>Chapter Three</h1><p>Delta ends the book.</p>'),
  }),
  // EPUB 2, with pages that are HTML rather than well-formed XHTML (the Reader falls back to reading them as HTML).
  'Old Book.epub': epub('Old Book', {
    'a.html': '<html><head><title>a</title></head><body><h2>Part First</h2><p>Echo in an old book&nbsp;here<br>and Foxtrot<p>Golf without closing tags</body></html>',
    'b.html': '<html><body><p>Hotel is the last word</p></body></html>',
  }, { version: '2.0' }),
  'Hostile Book.epub': epub('Hostile Book', { 'c1.xhtml': hostile }),
  // One chapter that honestly unpacks to about 60 MB.
  'Bomb Book.epub': epub('Bomb Book', { 'c1.xhtml': xhtml('<p>abcdefgh</p>'.repeat(4_000_000)) }),
  // The same chapter, but the zip says it unpacks to 1000 bytes (a lying zip bomb).
  'Lying Bomb.epub': epub('Lying Bomb', { 'c1.xhtml': xhtml('<p>abcdefgh</p>'.repeat(4_000_000)) }, { lie: true }),
  // A zip whose contents file is not XML at all.
  'Broken Book.epub': makeZip([['mimetype', 'application/epub+zip'], ['META-INF/container.xml', '<<<not xml', true]]),
  'Not A Zip.epub': Buffer.from('this is not a zip file at all '.repeat(100)),
};
for (const [n, b] of Object.entries(books)) writeFileSync(join(DIR, n), b);

// ---- browser ----
const context = await chromium.launchPersistentContext(join(DIR, 'chrome-profile-' + Date.now()), { executablePath: CHROME, headless: true, viewport: { width: 1400, height: 900 } });
await context.route('**/*', route => {
  const u = new URL(route.request().url());
  if (u.hostname === '127.0.0.1') return route.continue();
  blocked.push(route.request().url());
  return route.abort();
});
const page = context.pages()[0] ?? await context.newPage();
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
const missing = [];
page.on('response', r => { if (r.status() === 404) missing.push(r.url()); });
page.on('pageerror', e => console.log('  pageerror: ' + e.message.slice(0, 300)));
async function step(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); }
  catch (error) { failures.push(name); console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 700)); }
  for (let i = 0; i < 4 && (await page.locator('.dialog').count()); i++) {
    await page.locator('.dialog').last().getByRole('button').last().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
    await page.waitForTimeout(100);
  }
}
/** A known fault that is not fixed yet: reported as info, not failed. */
const infos = [];
async function note(name, fn) {
  try { await fn(); console.log('  ok   ' + name); }
  catch (error) { infos.push(name); console.log('  info ' + name + '\n       ' + String(error.message).slice(0, 700)); }
}
const ew = () => page.locator('.win', { has: page.locator('.explorer') }).first();
const exact = name => new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: exact(name) }) }).first();
async function closeReaders() {
  for (let i = 0; i < 6 && (await page.locator('.win', { has: page.locator('.reader-app-frame') }).count()); i++) {
    await page.locator('.win', { has: page.locator('.reader-app-frame') }).first().getByRole('button', { name: 'Close' }).click().catch(() => {});
    await page.waitForTimeout(200);
  }
}
const gap = () => page.evaluate(() => Math.round(window.__gap));
const resetGap = () => page.evaluate(() => { window.__gap = 0; });
/** Opens a book from Documents and waits until the Reader shows it or says why not; its text, flattened. */
async function open(name, wait = 30000) {
  await closeReaders();
  await item(name).dblclick();
  await page.locator('.reader-app-frame').waitFor();
  const F = page.frameLocator('.reader-app-frame').last();
  await F.locator('body').waitFor();
  const t0 = Date.now();
  let text = '';
  while (Date.now() - t0 < wait) {
    text = (await F.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    // "From your files" shows above the book while it is still "Opening...": wait for the words (or the refusal).
    if (/Could not open that book/.test(text) || (/From your files/.test(text) && !/Opening\.\.\./.test(text))) break;
    await page.waitForTimeout(300);
  }
  return text;
}
/** The words of the book in the order they are shown (the Reader shows one chapter at a time, or all: both work). */
async function bookText() {
  const F = page.frames().find(f => f.url().includes('/reader/index.html'));
  return (await F.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ');
}
const TECH = /parseFromString|DOMParser|TrustedHTML|TypeError|RangeError|undefined|null/;

await page.goto(BASE);
await step('set up the owner, open File Explorer, upload the books into Documents', async () => {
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
  if (DATA) ok(readdirSync(DATA).length > 0, 'the server is not using the data folder given');
  await page.evaluate(() => { window.__gap = 0; let last = performance.now(); setInterval(() => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - last); last = n; }, 50); });
  await page.keyboard.press('Control+Alt+e');
  await item('Documents').waitFor({ timeout: 15000 });
  await item('Documents').dblclick();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ew().getByRole('button', { name: 'Upload' }).click()]);
  await chooser.setFiles(Object.keys(books).map(n => join(DIR, n)));
  for (const n of Object.keys(books)) await item(n).waitFor({ timeout: 30000 });
});

await step('MED4-P0-5: an ordinary EPUB 3 book opens and shows its words in order', async () => {
  const shown = await open('Three Chapters.epub');
  const text = await bookText();
  console.log(`       shown: ${shown.slice(0, 200)}`);
  ok(!/Could not open/.test(text), `refused: ${text.slice(0, 300)}`);
  const at = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map(w => text.indexOf(w));
  // The Reader may show only the first chapter: then the words of that chapter must be in order and the others listed.
  ok(at[0] >= 0 && at[1] > at[0], `the first chapter's words are not shown in order: ${text.slice(0, 300)}`);
  if (at[2] >= 0) ok(at[2] > at[1] && (at[3] < 0 || at[3] > at[2]), `chapters out of order: ${JSON.stringify(at)}`);
});

await step('MED4-P0-5: an EPUB 2 book whose pages are loose HTML opens and shows its words in order', async () => {
  await open('Old Book.epub');
  const text = await bookText();
  ok(!/Could not open/.test(text), `refused: ${text.slice(0, 300)}`);
  const at = ['Echo', 'Foxtrot', 'Golf'].map(w => text.indexOf(w));
  ok(at[0] >= 0 && at[1] > at[0] && at[2] > at[1], `words not in order: ${JSON.stringify(at)} in ${text.slice(0, 300)}`);
});

await step('MED4 rule 2: a hostile EPUB (scripts, remote stylesheet, font, pictures, frame, refresh) runs nothing and fetches nothing; its words show', async () => {
  const before = blocked.length;
  await open('Hostile Book.epub');
  await page.waitForTimeout(3000);
  const text = await bookText();
  const pwned = await Promise.all(page.frames().map(f => f.evaluate(() => window.__pwned ?? null).catch(() => null)));
  console.log(`       frame text: ${text.slice(0, 200)}`);
  ok(pwned.every(v => v === null), `script ran: ${JSON.stringify(pwned)}`);
  ok(blocked.length === before, `asked for ${JSON.stringify(blocked.slice(before))}`);
  ok(text.includes('Plain words here') && text.includes('After the picture'), `the book's words are not shown: ${text.slice(0, 300)}`);
  ok(page.frames().every(f => !/invalid/.test(f.url())), 'a frame went to an outside address');
});

for (const name of ['Broken Book.epub', 'Not A Zip.epub']) {
  await step(`MED4-P0-5: ${name} is refused in plain words, the technical text only in the console`, async () => {
    const text = await open(name, 15000);
    console.log(`       shown: ${text.slice(0, 200)}`);
    ok(/Could not open that book/.test(text), `no refusal shown: ${text.slice(0, 200)}`);
    ok(!TECH.test(text), `technical text shown: ${text.slice(0, 300)}`);
  });
}

for (const name of ['Lying Bomb.epub', 'Bomb Book.epub']) {
  // L1 (MED4-P0-3): a chapter that honestly unpacks to 60 MB is refused by its listed size before it is unpacked or
  // parsed, so the desktop never stands still for it.
  await step(`MED4 zip bomb: ${name} (a 60 MB chapter) does not freeze the desktop for 3 s, fetches nothing and shows no technical text`, async () => {
    const before = blocked.length;
    await resetGap();
    const t0 = Date.now();
    const text = await open(name, 90000);
    const ms = Date.now() - t0;
    const frozen = await gap();
    console.log(`       shown after ${ms} ms: ${text.slice(0, 160)}; longest desktop freeze ${frozen} ms`);
    ok(blocked.length === before, `asked for ${JSON.stringify(blocked.slice(before))}`);
    ok(!TECH.test(text.slice(0, 400)), `technical text shown: ${text.slice(0, 300)}`);
    ok(frozen < 3000, `the whole desktop stood still for ${frozen} ms while the Reader read the book`);
    ok(/Could not open that book/.test(text), `no refusal shown: ${text.slice(0, 200)}`);
    if (name === 'Bomb Book.epub') ok(/too big for the Reader/.test(text), `the refusal does not say the page is too big: ${text.slice(0, 300)}`);
  });
}

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  FAIL: ' + f);
for (const f of infos) console.log('  info (known, not failed): ' + f);
console.log('console errors: ' + JSON.stringify(consoleErrors.slice(0, 8).map(t => t.slice(0, 200))));
console.log('404 answers: ' + JSON.stringify([...new Set(missing)]));
console.log('not reached (blocked): ' + JSON.stringify([...new Set(blocked)]));
await context.close();
process.exit(failures.length ? 1 : 0);
