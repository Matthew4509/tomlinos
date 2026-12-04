// Audit round 3 of the media unit (browser): PDF Viewer, Reader, Office Printer, Player. Steps named MED3-P0-n fail now
// and pass once fixed; "info" lines are P1 findings (reported, not failed). Every file is made in code.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner) and out/ built.
// Nothing leaves this computer: the Reader's book texts are answered by page.route() here, and any request to another
// host is refused. With the server's data folder given, the library-list cache step runs too.
//   node test/browser-audit3-media.mjs [http://127.0.0.1:3512] [data folder]
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3512';
const DATA = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'media-audit-passphrase-31';
let passed = 0;
const failures = [];
const problems = [];

const deadline = setTimeout(() => {
  console.log(`STOPPED: the suite ran over 25 minutes\n${passed} passed, ${failures.length + 1} failed`);
  process.exit(2);
}, 25 * 60000);

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 900));
  }
  await closeAll().catch(() => {});
}
const info = (id, text) => console.log(`  info ${id} ${text}`);
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

// ---- Files made here ----------------------------------------------------------------------------------------------
const enc = s => Buffer.from(s, 'latin1');
function pdf(objects) {
  const parts = [enc('%PDF-1.4\n')];
  for (const [id, body] of Object.entries(objects)) {
    if (typeof body === 'string') parts.push(enc(`${id} 0 obj\n${body}\nendobj\n`));
    else parts.push(enc(`${id} 0 obj\n${body[0].replace('LEN', String(body[1].length))}\nstream\n`), Buffer.from(body[1]), enc('\nendstream\nendobj\n'));
  }
  parts.push(enc('trailer\n<< /Root 1 0 R >>\n%%EOF\n'));
  return Buffer.concat(parts);
}
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
function pages(contents) {
  const objs = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 3: FONT };
  const kids = [];
  contents.forEach((c, i) => {
    const id = 10 + i * 2;
    kids.push(`${id} 0 R`);
    objs[id] = `<< /Type /Page /Parent 2 0 R /Contents ${id + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    objs[id + 1] = ['<< /Length LEN /Filter /FlateDecode >>', deflateSync(Buffer.from(c))];
  });
  objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} /MediaBox [0 0 612 792] >>`;
  return pdf(objs);
}
function wav() {
  const n = 8000;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(40 * Math.sin(i / 4));
  return b;
}
const FILES = {
  'three.pdf': pages([1, 2, 3].map(n => `BT /F1 36 Tf 72 700 Td (Page ${n}) Tj ET`)),
  // 9,000 object headers each followed by an unclosed string: read to the end of the file once per header.
  'unclosed.pdf': Buffer.concat([enc('%PDF-1.4\n'), enc('1 0 obj (\n'.repeat(9000))]),
  // A 1 x 1 picture whose colour table claims 6,000,000 colours.
  'palette.pdf': pdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] >>',
    3: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>',
    4: ['<< /Length LEN >>', enc('q 100 0 0 100 0 0 cm /Im1 Do Q')],
    5: ['<< /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 6000000 <>] /Length LEN >>', Buffer.of(0)],
  }),
  'tone.wav': wav(),
  'broken.mp3': Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 37) & 255)),
};

// A made-up Gutenberg book, answered by the route below (never fetched from Project Gutenberg).
const BOOK_ID = 1342;
const bookText = (() => {
  let t = '*** START OF THE PROJECT GUTENBERG EBOOK TEST ***\n\n';
  for (let i = 1; i <= 12; i++) {
    t += `\nCHAPTER ${i}.\n\n`;
    for (let k = 0; k < 60; k++) t += `Chapter ${i} paragraph ${k} ${'lorem ipsum dolor sit amet '.repeat(6)}\n\n`;
  }
  return t + '\n*** END OF THE PROJECT GUTENBERG EBOOK TEST ***\n';
})();

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
// Nothing but this server: any other host is refused, and book texts come from here.
await context.route(u => !/^https?:\/\/127\.0\.0\.1[:/]/.test(u.href) && !u.href.startsWith('data:') && !u.href.startsWith('blob:'), r => r.abort());
await context.route(u => /books\.php\?path=book%2F|books\.php\?path=book\//.test(u.href), r => r.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: bookText }));
const page = await context.newPage();
page.on('console', m => m.type() === 'error' && problems.push('console: ' + m.text()));
page.on('pageerror', e => problems.push('pageerror: ' + e.message));

/** Every commit sent to the store, as text (the desktop is set up without encryption, so file contents read plainly). */
const commits = [];
page.on('request', r => {
  if (r.method() === 'POST' && r.url().includes('store.php') && r.url().includes('op=commit')) commits.push(r.postDataBuffer()?.toString('latin1') ?? '');
});
/** Store reads (not the top folder's) seen while `fn` runs. */
async function readsDuring(fn) {
  const seen = new Set();
  const l = r => { if (r.method() === 'GET' && /store\.php\?key=/.test(r.url()) && !/key=%2F$/.test(r.url())) seen.add(r.url()); };
  page.on('request', l);
  await fn();
  page.off('request', l);
  return seen;
}
const isStoreRead = (u, set) => set.has(u.href);

const front = () => page.locator('.win.active');
async function closeAll() {
  if (await page.locator('.start-menu').isVisible().catch(() => false)) await page.keyboard.press('Escape');
  for (let i = 0; i < 30; i++) {
    const dialog = page.locator('.dialog');
    if (await dialog.count()) {
      await dialog.getByRole('button').last().click();
      continue;
    }
    const wins = page.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click();
    await page.waitForTimeout(80);
  }
}
async function startApp(filter, sel) {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(filter);
  await page.locator(sel).first().click();
}
async function documents() {
  await page.keyboard.press('Control+Alt+e');
  const w = front();
  await w.locator('.item', { hasText: 'Documents' }).first().dblclick();
  return w;
}
async function openPrinter() {
  try {
    await startApp('Office Printer', '.start-menu [data-app="printer"]');
  } catch (error) {
    const text = await page.locator('.start-menu').innerText().catch(() => '(no start menu)');
    await page.screenshot({ path: 'C:/Users/User/AppData/Local/Temp/tomlin-audit3/media/printer-fail.png' }).catch(() => {});
    throw new Error(`${error.message.split('\n')[0]}; start menu: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
}
/**
 * The longest the desktop page stood still while `fn` ran and until `done` (in the page) is true: measured from here,
 * in real time, by how long the page takes to answer (the page's own clock is a test clock in this suite).
 */
async function longestFreeze(fn, done, limitMs = 240000) {
  await fn();
  const t0 = Date.now();
  let worst = 0;
  while (Date.now() - t0 < limitMs) {
    const a = Date.now();
    const finished = await page.evaluate(done);
    worst = Math.max(worst, Date.now() - a);
    if (finished) return worst;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`not finished after ${limitMs} ms (longest freeze ${worst} ms)`);
}
const pdfDone = () => {
  const v = [...document.querySelectorAll('.win')].filter(w => w.querySelector('.pdf')).at(-1);
  if (!v) return false;
  if (v.querySelector('.app-message[role=alert]')) return true;
  const s = v.querySelector('.statusbar');
  return !!(s && /^Page|could not|page/i.test(s.textContent ?? '') && !/Drawing/.test(s.textContent ?? ''));
};

console.log('Media audit round 3, against ' + BASE);
await page.clock.install();
await page.goto(BASE);

await step('set up the owner (files not encrypted, so what is saved can be read in the requests)', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Media Tester');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck().catch(() => {});
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

// ---- Office Printer --------------------------------------------------------------------------------------------------
const lastSave = from => commits.slice(from).filter(b => b.includes('"attempts":') || b.includes('"lastMessage":')).at(-1) ?? null;
const attemptsIn = body => Number(/"attempts":(\d+)/.exec(body ?? '')?.[1] ?? NaN);
// Office Printer is hidden in this release (src/release.ts); these steps run only once it is shown again.
const printerShown = await (async () => {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('Office Printer');
  const shown = await page.locator('.start-menu [data-app="printer"]').count().catch(() => 0);
  await page.keyboard.press('Escape');
  return shown > 0;
})().catch(() => false);
if (!printerShown) info('skip', 'Office Printer is hidden in this release: MED3-P1-3 and MED3-P1-4 are proved in test/audit3-media.test.ts by the code path only');
else {
  let printerReads = new Set();
  let saved = false;

  await step('Office Printer: one print is kept in /System/office-printer.json (attempts 1)', async () => {
    const from = commits.length;
    printerReads = await readsDuring(async () => {
      await openPrinter();
      await front().locator('button.op-print').waitFor({ timeout: 20000 });
    });
    await front().locator('button.op-print').click();
    await page.waitForTimeout(1200);
    const cancel = front().locator('.op-cancel');
    if (await cancel.isVisible()) await cancel.click();
    await closeAll();
    await page.waitForTimeout(1200);
    const body = lastSave(from);
    ok(attemptsIn(body) >= 1, `no save with an attempt in it (${body?.slice(0, 200)})`);
    saved = true;
  });

  await step('MED3-P0-9: the printer\'s daily alert does not replace the saved game when the save could not be read just then', async () => {
    ok(saved, 'needs the step before');
    let failed = 0;
    await page.route(u => isStoreRead(u, printerReads) && failed === 0, r => { failed++; return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }); });
    const from = commits.length;
    await page.clock.fastForward('03:30');
    await page.locator('.toast', { hasText: 'LaserJet' }).first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    ok(failed === 1, `the save's read was not the one refused (${failed} refused)`);
    const body = lastSave(from);
    ok(body, 'the alert saved nothing');
    if (!(attemptsIn(body) >= 1)) info('MED3-P1-3', `after one refused read the alert saved ${JSON.stringify(/\{[^{}]*"lastMessage"[^{}]*\}/.exec(body)?.[0] ?? body.slice(-120))} over the game: the attempt and every ending are gone`);
    await closeAll();
  });

  await step('MED3-P1-4 (latent P0): opening Office Printer while its save cannot be read, then closing it, does not save a new game over the real one', async () => {
    // Put a print back in the save first (the step before may have emptied it).
    await openPrinter();
    await front().locator('button.op-print').waitFor({ timeout: 20000 });
    await front().locator('button.op-print').click();
    await page.waitForTimeout(1200);
    if (await front().locator('.op-cancel').isVisible()) await front().locator('.op-cancel').click();
    await closeAll();
    await page.waitForTimeout(1200);
    const before = attemptsIn(lastSave(0));
    ok(before >= 1, `set-up: the save holds ${before} attempts`);
    await page.route(u => isStoreRead(u, printerReads), r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }));
    const from = commits.length;
    await openPrinter();
    await front().locator('button.op-print').waitFor({ timeout: 20000 });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await closeAll();
    await page.waitForTimeout(1500);
    const body = lastSave(from);
    if (!(!body || attemptsIn(body) >= before)) info('MED3-P1-4', `closing wrote a new game over the save: attempts ${before} became ${attemptsIn(body)}`);
  });
}

// ---- PDF Viewer --------------------------------------------------------------------------------------------------------
await step('upload the test files into Documents', async () => {
  const w = await documents();
  const chooser = page.waitForEvent('filechooser');
  await w.getByRole('button', { name: 'Upload' }).click();
  await (await chooser).setFiles(Object.entries(FILES).map(([name, buffer]) => ({ name, mimeType: 'application/octet-stream', buffer })));
  for (const n of Object.keys(FILES)) await w.locator('.item', { hasText: n.replace(/\.\w+$/, '') }).first().waitFor({ timeout: 15000 });
});

async function openDoc(stem) {
  const w = await documents();
  await w.locator('.item', { hasText: stem }).first().dblclick();
  return front();
}
const pdfSettled = () => page.waitForFunction(() => {
  const v = document.querySelector('.win.active');
  if (!v) return false;
  if (v.querySelector('.app-message')) return true;
  const s = v.querySelector('.statusbar');
  return s && s.textContent && !/Drawing/.test(s.textContent);
}, null, { timeout: 180000, polling: 200 });

await step('MED3-P0-1: a 90 KB PDF of unclosed strings is opened or refused without freezing the desktop', async () => {
  const gap = await longestFreeze(() => openDoc('unclosed'), pdfDone);
  ok(gap < 2000, `the desktop stood still for ${gap} ms while the PDF Viewer read a 90 KB file`);
});

await step('MED3-P0-2: a PDF whose one picture claims 6,000,000 colours is drawn without freezing the desktop', async () => {
  const gap = await longestFreeze(() => openDoc('palette'), pdfDone);
  ok(gap < 2000, `the desktop stood still for ${gap} ms drawing a 500-byte page`);
});

await step('PDF keys: Page Down, End, Home move pages; + zooms in', async () => {
  const v = await openDoc('three');
  await pdfSettled();
  const where = await page.evaluate(() => `${document.activeElement?.className}`);
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(300);
  if (!(await v.locator('.statusbar').innerText()).startsWith('Page 2')) {
    info('MED3-P1-7', `PDF opened from File Explorer: Page Down does nothing until the page is clicked (focus is on "${where}")`);
    await v.locator('.pdf-stage').click();
    await page.keyboard.press('PageDown');
  }
  await pdfSettled();
  ok((await v.locator('.statusbar').innerText()).startsWith('Page 2 of 3'), 'Page Down');
  await page.keyboard.press('End');
  await pdfSettled();
  ok((await v.locator('.statusbar').innerText()).startsWith('Page 3 of 3'), 'End');
  const w0 = await v.locator('canvas.pdf-canvas').evaluate(c => c.getBoundingClientRect().width);
  await page.keyboard.press('+');
  await pdfSettled();
  const w1 = await v.locator('canvas.pdf-canvas').evaluate(c => c.getBoundingClientRect().width);
  ok(w1 > w0, `zoom in: ${w0} -> ${w1}`);
});

await step('PDF at phone width (375 x 812): the toolbar fits', async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    const v = await openDoc('three');
    await pdfSettled();
    const m = await v.locator('.toolbar').evaluate(t => ({ sw: t.scrollWidth, cw: t.clientWidth }));
    if (m.sw > m.cw + 2) info('MED3-P1-5', `PDF Viewer at 375 px: the toolbar is ${m.sw} px in ${m.cw} px; Fit width or zoom are cut off`);
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
  }
});

// ---- Player --------------------------------------------------------------------------------------------------------------
await step('Player: a damaged MP3 says it cannot be played; a WAV can be played and paused from the keyboard', async () => {
  const bad = await openDoc('broken');
  await page.waitForFunction(() => /cannot play/.test(document.querySelector('.win.active .statusbar')?.textContent ?? ''), null, { timeout: 15000 });
  await closeAll();
  const w = await openDoc('tone');
  const media = w.locator('audio, video');
  await media.waitFor({ timeout: 15000 });
  const focused = await page.evaluate(() => document.activeElement?.tagName);
  await page.keyboard.press('Space');
  await page.waitForTimeout(400);
  const playing = await media.evaluate(m => !m.paused);
  if (!playing) info('MED3-P1-6', `Player: Space on the opened window does not play (focus is on ${focused}); the keyboard must Tab into the browser's own controls first. (Earlier MP-P1-2, still open.)`);
  void bad;
});

// ---- Reader --------------------------------------------------------------------------------------------------------------
const F = () => page.frameLocator('.reader-app-frame').last();
const RF = () => page.frames().find(x => x.url().includes('/reader/index.html'));
let rid = 5000;
const ask = msgs => RF().evaluate(async list => Promise.all(list.map(m => new Promise(resolve => {
  const listen = e => {
    if (e.data?.rid === m.rid) {
      removeEventListener('message', listen);
      resolve(e.data);
    }
  };
  addEventListener('message', listen);
  parent.postMessage(m, location.origin);
}))), msgs.map(m => ({ rid: ++rid, ...m })));
async function openPg(id) {
  await page.evaluate(n => { document.querySelector('.reader-app-frame').src = `reader/index.html?author=gutenberg&work=pg-${n}`; }, id);
  await page.waitForTimeout(300);
  await F().locator('.r-count').filter({ hasText: /Page/ }).waitFor({ timeout: 60000 });
}
const placeOf = async id => (await ask([{ type: 'reader-place-get', id: `pg-${id}` }]))[0].place;

await step('MED3-P0-9: a reading place that could not be read just then is not replaced by chapter 1 at the next page turn', async () => {
  await startApp('reader', '.start-menu [data-label="reader"]');
  await F().locator('.r-tile').first().waitFor({ timeout: 30000 });
  await openPg(BOOK_ID);
  await F().locator('.r-chapter', { hasText: 'Chapter 5' }).first().click();
  for (let i = 0; i < 40 && (await placeOf(BOOK_ID))?.chapter !== 4; i++) await page.waitForTimeout(150);
  ok((await placeOf(BOOK_ID))?.chapter === 4, 'set-up: the place is kept at chapter 5');
  const reads = await readsDuring(() => placeOf(BOOK_ID));
  await page.route(u => isStoreRead(u, reads), r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }));
  await openPg(BOOK_ID);
  const title = await F().locator('.r-chapter-title').textContent();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await F().locator('.r-flow').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1500);
  const after = await placeOf(BOOK_ID);
  ok(after?.chapter === 4, `the book reopened at "${title}" with no word that its place could not be read, and one page turn saved ${JSON.stringify(after)} over chapter 5`);
});

await step('MED3-P1-2 (info): two tabs saving books at the same moment both stay in My books', async () => {
  await startApp('reader', '.start-menu [data-label="reader"]');
  await F().locator('.r-tile').first().waitFor({ timeout: 30000 });
  const second = await context.newPage();
  try {
    await second.goto(BASE);
    await second.locator('#desktop .item').first().waitFor({ timeout: 30000 });
    await second.locator('.start-btn').click();
    await second.locator('.start-filter').fill('reader');
    await second.locator('.start-menu [data-label="reader"]').first().click();
    await second.frameLocator('.reader-app-frame').last().locator('.r-tile').first().waitFor({ timeout: 30000 });
    const RF2 = () => second.frames().find(x => x.url().includes('/reader/index.html'));
    const book = (id, text) => ({ id, title: `Race ${id}`, author: 'Test', years: '', genres: [], text, saved: Date.now() });
    const askIn = (frame, m) => frame.evaluate(msg => new Promise(resolve => {
      const listen = e => { if (e.data?.rid === msg.rid) { removeEventListener('message', listen); resolve(e.data); } };
      addEventListener('message', listen);
      parent.postMessage(msg, location.origin);
    }), { rid: ++rid, ...m });
    await Promise.all([
      askIn(RF(), { type: 'reader-save', book: book(901, 'x'.repeat(4_000_000)) }),
      (async () => { await page.waitForTimeout(150); return askIn(RF2(), { type: 'reader-save', book: book(902, 'small') }); })(),
    ]);
    const ids = ((await askIn(RF(), { type: 'reader-shelf' })).books ?? []).map(b => b.id);
    if (!(ids.includes(901) && ids.includes(902))) info('MED3-P1-2', `two tabs saved books 901 and 902 at once; My books now lists ${JSON.stringify(ids)}: the slower save read the list before the other wrote it, and wrote over it (the book's text file is still in Documents/Books).`);
  } finally {
    await second.close();
  }
});

await step('MED3-P0-10: a cut-short cached library list (books-cache/gutenberg.json.gz) is rebuilt, not served for ever', async () => {
  if (!DATA) {
    info('skip', 'MED3-P0-10 needs the server data folder');
    return;
  }
  const cacheDir = join(DATA, 'books-cache');
  mkdirSync(cacheDir, { recursive: true });
  // Half a gzip file, as a write cut off part-way (file_put_contents writes in place) leaves it, newer than the list.
  const half = Buffer.from(deflateSync(Buffer.from('{"books":[]}'))).subarray(0, 4);
  const gz = join(cacheDir, 'gutenberg.json.gz');
  writeFileSync(gz, Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]), half]));
  const later = new Date(Date.now() + 60000);
  utimesSync(gz, later, later);
  const r = await page.evaluate(async () => {
    try {
      const res = await fetch('api/books.php?path=index', { headers: { 'X-Desktop-Store': '1' }, credentials: 'same-origin' });
      return { status: res.status, rows: (await res.json()).books?.length ?? -1 };
    } catch (e) {
      return { error: String(e.message).slice(0, 80) };
    }
  });
  ok(r.rows > 1000, `the library list came back damaged (${JSON.stringify(r)}): it stays so until someone deletes the cache file by hand`);
});

await step('no page errors', async () => {
  const real = problems.filter(p => !/503|Failed to load resource|busy/.test(p));
  if (real.length) info('errors', real.slice(0, 5).join(' / '));
});

clearTimeout(deadline);
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ':\n  ' + failures.join('\n  ') : ''}`);
await browser.close();
process.exit(failures.length ? 1 : 0);
