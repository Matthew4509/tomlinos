// Held faults from the app walk (26 Dec 2026) in Explorer, Photo Editor and the Player that only show in a real Chrome:
// each step is named by its fault ID and failed before its fix. Needs the dev server on a FRESH, EMPTY data folder (the
// first step sets up the owner), and `npm run build` done.
//   node test/browser-walk-held-files.mjs [http://127.0.0.1:3740]
// ONLY=<words> runs just the steps whose names hold them (and the set-up). Every request not to the server is blocked.
import { chromium } from 'playwright-core';
import { crc32, deflateSync } from 'node:zlib';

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
    const d = page.locator('.dialog').last();
    const soft = d.getByRole('button', { name: /^(Cancel|OK|Keep editing|Close without saving|Lose the changes)$/ }).first();
    if (await soft.count()) await soft.click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
    else await d.getByRole('button').last().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'));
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
  for (let i = 0; i < 4; i++) {
    await closeDialogs().catch(() => {});
    await page.evaluate(() => document.querySelectorAll('.win .win-close').forEach(b => b.click())).catch(() => {});
    await page.waitForTimeout(300);
  }
}

/** A 200 x 200 PNG: a colour band in each quarter, so a cut half shows. */
function makePng() {
  const w = 200, h = 200;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    for (let x = 0; x < w; x++) {
      const at = y * (1 + w * 4) + 1 + x * 4;
      raw[at] = (x * 13 + y * 7) & 255; raw[at + 1] = (y * 3) & 255; raw[at + 2] = (x * y) & 255; raw[at + 3] = 255;
    }
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    Buffer.from(data).copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
/** A mono 16-bit WAV of `seconds` of a soft tone at 8 kHz; 0 seconds is the 44-byte header alone. */
function makeWav(seconds) {
  const rate = 8000, n = Math.round(rate * seconds);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'latin1');
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1'); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((i * 2 * Math.PI * 440) / rate) * 3000), 44 + i * 2);
  return b;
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
    return (await fs.exists(p)) ? (await fs.list(p, true)).map(e => e.name).sort() : null;
  }, path);

const ew = () => page.locator('.win', { has: page.locator('.explorer') }).first();
const pe = () => page.locator('.win', { has: page.locator('.pe') }).last();
const pw = () => page.locator('.win', { has: page.locator('.player') }).last();
const exact = name => new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const item = name => ew().locator('.item', { has: page.locator('.item-name', { hasText: exact(name) }) }).first();

async function explorerAt(folder) {
  if (!(await ew().count())) await page.keyboard.press('Control+Alt+e');
  await ew().locator('.explorer-view').waitFor();
  await ew().locator('.explorer-view').focus();
  await page.keyboard.press('Control+l');
  await ew().locator('input.address').fill(folder);
  await ew().locator('input.address').press('Enter');
  await page.waitForTimeout(500);
}
async function openPe() {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('photo editor');
  await page.locator('.start-menu [data-label="photo editor"]').first().click();
  await pe().locator('.pe-doc').waitFor();
}
async function openInPe(name) {
  await pe().getByRole('button', { name: 'Open...' }).click();
  await page.locator('.dialog .pick-row', { hasText: name }).first().dblclick();
  await pe().locator('.pe-status', { hasText: name }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(400);
}
async function scribble() {
  const box = await pe().locator('.pe-over').boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 6 });
  await page.mouse.up();
  await pe().locator('.pe-status', { hasText: 'not saved' }).waitFor({ timeout: 5000 });
}
async function saveAsName(name) {
  await pe().locator('.pe-stage').focus();
  await page.keyboard.press('Control+Shift+s');
  await page.locator('.dialog input[aria-label="File name"]').fill(name);
  await page.locator('.dialog').getByRole('button', { name: 'Save' }).click();
  await pe().locator('.pe-status', { hasText: name }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);
}

console.log('Walk fixes, held faults in files, pictures and the Player, against ' + BASE);
await page.goto(BASE);

const png = makePng();
await step('set up the owner and put the test files in place', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  await fsWriteBytes('/Pictures/whole.png', png);
  await fsWriteBytes('/Pictures/cut-short.png', png.subarray(0, png.length >> 1));
  await fsWriteBytes('/Music/silent.wav', makeWav(0));
  await fsWriteBytes('/Videos/wav-named.mp4', makeWav(2));
  await fsWriteBytes('/Documents/held/twice.txt', Buffer.from('delete me once'));
});

await step('W2-P2-1: two Delete presses 50 ms apart put the file in the Recycle Bin once, with no error box', async () => {
  await explorerAt('/Documents/held');
  await item('twice.txt').click();
  await page.keyboard.press('Delete');
  await page.waitForTimeout(50);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(2000);
  const said = await closeDialogs();
  ok(!said.length, 'a box showed: ' + said.join(' / '));
  ok(JSON.stringify(await fsList('/Documents/held')) === '[]', 'the folder still holds ' + JSON.stringify(await fsList('/Documents/held')));
});

await step('W7-P2-2: a PNG cut short opens with a note, and Save over it asks first', async () => {
  await openPe();
  await openInPe('cut-short.png');
  const note = page.locator('.dialog', { hasText: 'Part of this picture is missing' });
  await note.waitFor({ timeout: 5000 });
  ok(/cut short/.test(await note.innerText()), 'the note: ' + (await note.innerText()));
  await note.getByRole('button').last().click();
  await scribble();
  await pe().locator('.pe-stage').focus();
  await page.keyboard.press('Control+s');
  const ask = page.locator('.dialog', { hasText: 'Save over' });
  await ask.waitFor({ timeout: 5000 });
  ok(/cut short/.test(await ask.innerText()), 'the question: ' + (await ask.innerText()));
  await ask.getByRole('button', { name: 'Cancel' }).click();
});

await step('W7-P2-2: a whole PNG opens with no note', async () => {
  await openPe();
  await openInPe('whole.png');
  await page.waitForTimeout(800);
  const said = await closeDialogs();
  ok(!said.length, 'a box showed: ' + said.join(' / '));
});

await step('W7-P2-5: a save as .webp says its quality in the status bar; a save as .png does not', async () => {
  await openPe();
  await openInPe('whole.png');
  await scribble();
  await saveAsName('w7-lossy.webp');
  const lossy = await pe().locator('.pe-status').innerText();
  ok(/Saved at quality 92\. Use PNG to keep every pixel\./.test(lossy), 'after .webp the status says: ' + lossy);
  await scribble();
  const changed = await pe().locator('.pe-status').innerText();
  ok(!/quality/.test(changed), 'after a change the status still says: ' + changed);
  await saveAsName('w7-whole.png');
  const plain = await pe().locator('.pe-status').innerText();
  ok(!/quality/.test(plain), 'after .png the status says: ' + plain);
});

await step('H3 W25-P2-6: a WAV with no sound in it says so', async () => {
  await explorerAt('/Music');
  await item('silent.wav').dblclick();
  const said = await pw().locator('.statusbar', { hasText: 'This file has no sound in it.' }).waitFor({ timeout: 10000 }).then(() => '', async () =>
    `the status says ${JSON.stringify(await pw().locator('.statusbar').innerText().catch(() => '(none)'))}; the player has ` +
    JSON.stringify(await pw().locator('audio').evaluate(a => ({ ready: a.readyState, network: a.networkState, duration: a.duration, error: a.error?.code ?? null })).catch(() => '(no audio)')));
  ok(!said, said);
});

await step('H3 W25-P2-6: a sound-only file named .mp4 is shown as music, with no black box, and says it has no picture', async () => {
  await explorerAt('/Videos');
  await item('wav-named.mp4').dblclick();
  await pw().locator('.statusbar', { hasText: 'No picture in this file.' }).waitFor({ timeout: 10000 });
  ok(await pw().locator('.player-stage .player-sound-only').count(), 'the video box was not shown as music');
  const h = await pw().locator('.player-sound-only').evaluate(v => v.getBoundingClientRect().height);
  ok(h <= 60, `the player is ${h} px high`);
});

if (problems.length) console.log('  page errors: ' + problems.join(' | '));
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
console.log('blocked (not reached): ' + ([...new Set(blocked)].join(', ') || 'none'));
await browser.close();
process.exit(failures.length || blocked.length ? 1 : 0);
