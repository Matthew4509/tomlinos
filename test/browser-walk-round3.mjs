// Faults from the app walk (26 Dec 2026, Store, Application manager, Archive Opener, Player and Reader), third round
// of fixes, that only show in a real Chrome: each step is named by its fault ID and failed before its fix. Needs the dev
// server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-walk-round3.mjs [http://127.0.0.1:3720] [screenshot folder]
// ONLY=<words> runs just the steps whose names hold them (and the set-up). Every request not to the server is refused.
import { chromium } from 'playwright-core';
import { crc32, deflateRawSync } from 'node:zlib';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3720';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'meadow-lantern-quarry-73';
let passed = 0;
const failures = [];
const blocked = [];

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

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const guard = () => context.route('**/*', route => {
  const u = route.request().url();
  if (u.startsWith(BASE + '/') || u.startsWith('blob:') || u.startsWith('data:')) return route.continue();
  blocked.push(u);
  return route.abort();
});
await guard();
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
/** Writes a file straight into the person's store, as a test set-up (not through an app): text, or bytes as a list. */
const fsWrite = (path, data) =>
  page.evaluate(
    async ([p, d]) => {
      const { FileSystem } = await import('/app/fs/fs.js');
      const { ServerStore } = await import('/app/store/server-store.js');
      const fs = new FileSystem(new ServerStore('api/store.php'));
      const parts = p.split('/').filter(Boolean);
      for (let i = 1; i < parts.length; i++) await fs.ensureFolder('/' + parts.slice(0, i).join('/'));
      if (typeof d === 'string') await fs.writeText(p, d);
      else await fs.writeFile(p, new Uint8Array(d));
    },
    [path, data],
  );
const exact = name => new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const ew = () => page.locator('.win', { has: page.locator('.explorer') }).last();
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: exact(name) }) }).first();
/** Opens /<folder>/<name> by double-clicking it in File Explorer (which is closed after, unless `keep`). */
async function openInExplorer(folder, name, { keep = false } = {}) {
  await page.keyboard.press('Control+Alt+e');
  await item(folder).waitFor({ timeout: 15000 });
  await item(folder).dblclick();
  await item(name).waitFor({ timeout: 15000 });
  await item(name).dblclick();
  await page.waitForTimeout(300);
  if (!keep) await ew().locator('.win-close').click().catch(() => {});
}
/** The longest time the page stood still, in ms, since the watch was (re)started. */
const watchStalls = () => page.evaluate(() => {
  window.__gap = 0;
  let last = performance.now();
  clearInterval(window.__watch);
  window.__watch = setInterval(() => {
    const now = performance.now();
    window.__gap = Math.max(window.__gap, now - last - 50);
    last = now;
  }, 50);
});
const longestStall = () => page.evaluate(() => Math.round(window.__gap));

console.log('Walk fixes, round 3, against ' + BASE);
await page.goto(BASE);

let clip = null;
await step('set up the owner, and record a short WebM video in this browser', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  // A 2-second 64 x 48 WebM (VP8) recorded by the browser.
  clip = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 48;
    const g = c.getContext('2d');
    const r = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm' });
    const parts = [];
    r.ondataavailable = e => parts.push(e.data);
    r.start(100);
    for (let i = 0; i < 30; i++) {
      g.fillStyle = `hsl(${i * 12},80%,50%)`;
      g.fillRect(0, 0, 64, 48);
      await new Promise(z => setTimeout(z, 60));
    }
    r.stop();
    await Promise.race([new Promise(z => (r.onstop = z)), new Promise(z => setTimeout(z, 3000))]);
    return [...new Uint8Array(await new Blob(parts, { type: 'video/webm' }).arrayBuffer())];
  });
  ok(clip.length > 1000, 'no video was recorded');
});

// ---- Player (W25) ----

const playerWin = () => page.locator('.win', { has: page.locator('.player') }).last();

await step('W25-P0-1: a video whose subtitles show 3,000 lines at once plays without the desktop standing still, and the status bar says the subtitles were left off', async () => {
  const t = s => new Date(s * 1000).toISOString().slice(11, 23);
  const lines = ['WEBVTT', ''];
  for (let i = 0; i < 3000; i++) lines.push(`${t(0)} --> ${t(2)}`, 'line ' + i, '');
  await fsWrite('/Videos/crowd.webm', clip);
  await fsWrite('/Videos/crowd.vtt', lines.join('\n'));
  await openInExplorer('Videos', 'crowd.webm');
  await playerWin().locator('video').waitFor({ timeout: 20000 });
  await watchStalls();
  await playerWin().locator('video').evaluate(v => v.play());
  await page.waitForTimeout(2500);
  const stall = await longestStall();
  const status = await playerWin().locator('.statusbar').innerText();
  ok(stall < 1500, `the page stood still for ${stall} ms`);
  ok(/crowd\.vtt not shown: 3,000 lines show at the same moment/.test(status), 'status: ' + status);
});

/** A WAV of `seconds` of a quiet tone, 8 kHz mono. */
function wav(seconds) {
  const rate = 8000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin((i * 2 * Math.PI * 440) / rate)), 44 + i * 2);
  return b;
}
const inPlayer = () => page.evaluate(() => !!document.activeElement?.closest('.win .player'));

await step('W25-P1-1: a playlist with lines the Player cannot follow says how many and why; one of only Windows paths says so', async () => {
  await fsWrite('/Music/tone.wav', [...wav(2)]);
  await fsWrite('/Music/mixed.m3u', ['#EXTM3U', 'tone.wav', 'C:\\Music\\far.mp3', 'http://example.invalid/a.mp3', 'notes.txt', ''].join('\r\n'));
  await fsWrite('/Music/wmp.m3u', 'C:\\Music\\a.mp3\r\nD:\\b.mp3\r\n');
  await openInExplorer('Music', 'mixed.m3u');
  await page.locator('.toast', { hasText: '3 lines of mixed.m3u were left out: 1 is a Windows path' }).first().waitFor({ timeout: 15000 });
  await closeAll();
  await openInExplorer('Music', 'wmp.m3u');
  const said = await playerWin().locator('.app-message').innerText({ timeout: 15000 });
  ok(/^Nothing in wmp\.m3u can be played\. 2 lines of wmp\.m3u were left out: 2 are Windows paths/.test(said), 'it says: ' + said);
});

await step('W25-P2-8: a playlist where nothing can be played says so, not only the last item\'s words', async () => {
  await fsWrite('/Music/allbad.m3u', 'gone-one.wav\ngone-two.wav\n');
  await openInExplorer('Music', 'allbad.m3u');
  await playerWin().locator('.app-message', { hasText: 'Nothing in allbad.m3u could be played: none of the 2 files it names could be opened.' }).waitFor({ timeout: 15000 });
});

/** The store address of a file's bytes, found by opening it once in the Player: the GET whose body is `size` bytes or near. */
async function recordUrl(folder, name, size) {
  let found = null;
  const seen = r => {
    const len = Number(r.headers()['content-length'] ?? 0);
    if (/api\/store/.test(r.url()) && r.request().method() === 'GET' && len >= size && len < size + 4096) found = r.url();
  };
  page.on('response', seen);
  await openInExplorer(folder, name);
  await playerWin().locator('audio').waitFor({ timeout: 15000 });
  page.off('response', seen);
  await closeAll();
  ok(found, 'the file\'s store address was not seen');
  return found;
}

await step('W25-P1-4: right after the Player opens a file, Ctrl+O opens its Open window', async () => {
  // As File Explorer opens it: the Player comes up in front, Explorer stays open behind it.
  await openInExplorer('Music', 'tone.wav', { keep: true });
  await playerWin().locator('audio').waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  ok(await inPlayer(), 'the keyboard is not in the Player');
  await page.keyboard.press('Control+o');
  await D().filter({ hasText: 'Open music or video' }).first().waitFor({ timeout: 5000 });
});

let toneUrl = null;
await step('W25-P1-5, W25-P2-1: Escape stops a load as Cancel does, and after Cancel the keyboard stays in the Player', async () => {
  await fsWrite('/Music/long.wav', [...wav(40)]);
  toneUrl = await recordUrl('Music', 'long.wav', 640000);
  await page.route(toneUrl, async route => {
    await new Promise(z => setTimeout(z, 4000));
    await route.continue().catch(() => {});
  });
  await openInExplorer('Music', 'long.wav', { keep: true });
  await playerWin().locator('.player-loading').waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape');
  await playerWin().locator('.app-message', { hasText: 'long.wav was not opened: loading it was cancelled.' }).waitFor({ timeout: 3000 });
  await closeAll();
  await openInExplorer('Music', 'long.wav');
  const cancel = playerWin().getByRole('button', { name: 'Cancel' });
  await cancel.waitFor({ timeout: 10000 });
  await cancel.focus();
  await page.keyboard.press('Enter');
  await playerWin().locator('.app-message', { hasText: 'was not opened' }).waitFor({ timeout: 3000 });
  ok(await inPlayer(), 'after Cancel the keyboard left the Player: ' + (await page.evaluate(() => document.activeElement?.tagName)));
});

await step('W25-P2-7: when a read fails, the window behind the report says so, not "Loading"', async () => {
  ok(toneUrl, 'no store address from the step before');
  await page.route(toneUrl, route => route.fulfill({ status: 503, body: 'busy' }));
  await openInExplorer('Music', 'long.wav');
  await D().first().waitFor({ timeout: 15000 });
  const behind = await playerWin().locator('.viewer-body').innerText();
  ok(!/Loading/.test(behind) && !(await playerWin().locator('progress').count()), 'behind the report: ' + behind);
});

await step('W25-P1-6: at its smallest the Player keeps its play control within reach', async () => {
  await openInExplorer('Music', 'tone.wav');
  const win = playerWin();
  await win.locator('audio').waitFor({ timeout: 15000 });
  const corner = await win.locator('.win-edge.edge-se').boundingBox();
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, 10, { steps: 8 });
  await page.mouse.up();
  const box = await win.boundingBox();
  ok(box.width >= 320 && box.height >= 300, `the window shrank to ${Math.round(box.width)} x ${Math.round(box.height)}`);
  const reach = await win.evaluate(w => {
    const stage = w.querySelector('.player-stage');
    stage.scrollTop = stage.scrollHeight;
    const a = w.querySelector('audio').getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    return a.top >= s.top - 1 && a.bottom <= s.bottom + 1;
  });
  ok(reach, 'the play control is cut off');
});

// ---- Reader (W26) ----

/** A zip of [name, text or bytes] files, each deflated. */
function makeZip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const data = deflateRawSync(raw);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0x6000, 10); head.writeUInt16LE(0x5a21, 12);
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(nameBuf.length, 26);
    locals.push(head, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0x6000, 12); c.writeUInt16LE(0x5a21, 14);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
/** An EPUB book: its pages (name to body markup) in the order `spine` gives (by number), or as listed. */
function epub(title, pages, spine) {
  const names = Object.keys(pages);
  const container = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></metadata><manifest>${names.map((n, i) => `<item id="c${i}" href="${n}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${(spine ?? names.map((_, i) => i)).map(i => `<itemref idref="c${i}"/>`).join('')}</spine></package>`;
  const xhtml = body => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;
  return makeZip([['mimetype', 'application/epub+zip'], ['META-INF/container.xml', container], ['OEBPS/content.opf', opf], ...names.map(n => [`OEBPS/${n}`, xhtml(pages[n])])]);
}
const readerWin = () => page.locator('.win', { has: page.locator('.reader-app-frame') }).last();
const RF = () => page.frameLocator('.reader-app-frame').last();
const readerWhere = async () => [await RF().locator('.r-chapter-title').textContent(), await RF().locator('.r-count').textContent()];

await step('W26-P0-1: minimising and restoring the Reader keeps the page: the count stays a number and Next turns one page', async () => {
  await openApp('reader');
  await RF().locator('.r-tile', { hasText: 'Sherlock' }).first().click({ timeout: 20000 });
  await RF().locator('.r-tile-book', { hasText: 'The Sign of the Four' }).first().click();
  await RF().locator('.r-count', { hasText: /Page/ }).waitFor({ timeout: 20000 });
  await RF().locator('.r-side-book .r-chapter').nth(2).click();
  await page.waitForTimeout(500);
  await RF().locator('.r-page-btn.is-next').click();
  await page.waitForTimeout(500);
  const before = await readerWhere();
  ok(/^Page 2 of \d+/.test(before[1]), 'not on page 2 before: ' + before[1]);
  await readerWin().getByRole('button', { name: 'Minimise' }).click();
  await page.waitForTimeout(600);
  await page.locator('.task.minimised').first().click();
  await page.waitForTimeout(1000);
  const after = await readerWhere();
  eq(after, before, 'where the Reader is after restoring');
  await RF().locator('.r-page-btn.is-next').click();
  await page.waitForTimeout(500);
  const next = await readerWhere();
  eq(next[0], before[0], 'the chapter after Next');
  ok(/^Page 3 of /.test(next[1]), 'after Next: ' + next[1]);
});

await step('W26-P1-2: a damaged places file is kept aside once, and said once, when a collection asks for every place at once', async () => {
  await fsWrite('/System/reader-places.json', '{"lib-the-sign-of-the-four":{"chapter":2,"ratio":0.1},"lib-a-study-in-scarlet":{"chapter":1,"ra');
  await openApp('reader');
  await RF().locator('.r-tile', { hasText: 'Sherlock' }).first().click({ timeout: 20000 });
  await RF().locator('.r-tile-book').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(3000);
  const told = await page.locator('.toast', { hasText: 'The list of reading places was damaged' }).count();
  const kept = await page.evaluate(async () => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    const fs = new FileSystem(new ServerStore('api/store.php'));
    return (await fs.list('/System', true)).filter(e => e.name.startsWith('reader-places.damaged')).length;
  });
  eq([told, kept], [1, 1], 'messages and copies kept aside');
});

await step('W26-P0-2: a 2 KB EPUB whose page nests 60,000 tags deep is refused in plain words, without the desktop standing still', async () => {
  await fsWrite('/Documents/Deep Nest.epub', [...epub('Deep Nest', { 'd.xhtml': '<div>'.repeat(60000) + 'Deep words' + '</div>'.repeat(60000) + '<p>After the nest.</p>' })]);
  await watchStalls();
  await openInExplorer('Documents', 'Deep Nest.epub');
  const said = RF().getByText(/tags inside tags more than 1,000 deep/).first();
  await said.waitFor({ timeout: 30000 });
  const stall = await longestStall();
  ok(stall < 1500, `the page stood still for ${stall} ms`);
});

await step('W26-P0-3: an EPUB naming one big empty page 300 times opens at once, and its words show', async () => {
  const empty = '<i></i>'.repeat(1_000_000);
  await fsWrite('/Documents/Empty Pages.epub', [...epub('Empty Pages', { 'e.xhtml': empty, 'w.xhtml': '<p>The only words.</p>' }, [...Array(300).fill(0), 1])]);
  await watchStalls();
  const t0 = Date.now();
  await openInExplorer('Documents', 'Empty Pages.epub');
  await RF().getByText('The only words.').first().waitFor({ timeout: 30000 });
  const took = Date.now() - t0;
  const stall = await longestStall();
  ok(took < 15000, `it took ${took} ms to open`);
  ok(stall < 4000, `the page stood still for ${stall} ms`);
});

await step('W26-P0-3: closing the Reader while a book of many big pages is read stops the reading', async () => {
  const big = n => `<i>${n}</i>`.repeat(1_000_000);
  await fsWrite('/Documents/Many Big Pages.epub', [...epub('Many Big Pages', Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i}.xhtml`, big(i)])))]);
  await openInExplorer('Documents', 'Many Big Pages.epub');
  await readerWin().waitFor();
  await page.waitForTimeout(1500);
  await readerWin().locator('.win-close').click();
  await page.waitForTimeout(500);
  await watchStalls();
  await page.waitForTimeout(6000);
  const stall = await longestStall();
  ok(stall < 500, `6 s after the Reader closed the page still stood still for ${stall} ms`);
});

// ---- Write (the W26-P0-2 sibling) ----

await step('W26-P0-2 sibling: pasting HTML nested 60,000 deep into Write pastes its words without the desktop standing still', async () => {
  await openApp('write');
  const editor = page.locator('.win', { has: page.locator('.ProseMirror') }).last().locator('.ProseMirror');
  await editor.waitFor({ timeout: 20000 });
  await editor.click();
  await watchStalls();
  await editor.evaluate(el => {
    const data = new DataTransfer();
    data.setData('text/html', '<div>'.repeat(60000) + 'Deep pasted words' + '</div>'.repeat(60000));
    data.setData('text/plain', 'Deep pasted words');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await editor.getByText('Deep pasted words').waitFor({ timeout: 30000 });
  const stall = await longestStall();
  ok(stall < 1500, `the page stood still for ${stall} ms`);
});

// ---- (new steps go above this line) ----

await closeAll();
await browser.close();
if (problems.length) console.log('page errors:\n  ' + problems.join('\n  '));
if (blocked.length) console.log('refused requests: ' + [...new Set(blocked)].join(', '));
console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
process.exit(failures.length || blocked.length ? 1 : 0);
