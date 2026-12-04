// Round-3 audit of Photo Editor and Pictures (browser): faults found by trying to break them. A step named PHO3-P0-n
// fails now and passes once fixed; P1 and P2 steps print an "info" line instead of failing; the other steps guard what
// already holds. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and out/ built.
//   node test/browser-audit3-photo.mjs [http://127.0.0.1:3506] [screenshot folder]
// or through the runner: SUITES="audit3-photo" TEST_PORT=3506 bash tools/run-browser-tests.sh <temp folder>
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3506';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'photo-audit3-passphrase-77';
let passed = 0;
const failures = [];
const infos = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
const page = await context.newPage();
const problems = [];
page.on('console', m => m.type() === 'error' && problems.push('console: ' + m.text()));
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('crash', () => problems.push('the page crashed'));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 1500));
  }
  await closeDialogs();
}
const info = text => {
  infos.push(text);
  console.log('  info ' + text);
};
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

// ---- pictures made in code ----
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = buf => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
/** An RGBA PNG from (x, y) => [r, g, b, a]. */
function png(w, hh, fn) {
  const raw = Buffer.alloc(hh * (1 + w * 4));
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) raw.set(fn(x, y), y * (1 + w * 4) + 1 + x * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(hh, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** Reads an 8-bit RGB or RGBA PNG (no interlace) into { w, h, data }. */
function readPng(buf) {
  let at = 8, w = 0, hh = 0, type = 0;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at), t = buf.toString('latin1', at + 4, at + 8), d = buf.subarray(at + 8, at + 8 + len);
    if (t === 'IHDR') [w, hh, type] = [d.readUInt32BE(0), d.readUInt32BE(4), d[9]];
    if (t === 'IDAT') idat.push(d);
    if (t === 'IEND') break;
    at += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = w * bpp, raw = inflateSync(Buffer.concat(idat)), data = Buffer.alloc(w * hh * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < hh; y++) {
    const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[i] = (line[i] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
    }
    for (let x = 0; x < w; x++) data.set([line[x * bpp], line[x * bpp + 1], line[x * bpp + 2], bpp === 4 ? line[x * bpp + 3] : 255], (y * w + x) * 4);
    prev = line;
  }
  return { w, h: hh, data };
}
/** A GIF whose logical screen is sw x sh holding one frame of fw x fh, all colour 0. */
function gifBigFrame(sw, sh, fw, fh) {
  const head = Buffer.alloc(13);
  head.write('GIF89a', 0, 'latin1');
  head.writeUInt16LE(sw, 6);
  head.writeUInt16LE(sh, 8);
  head[10] = 0x80;
  const desc = Buffer.alloc(10);
  desc[0] = 0x2c;
  desc.writeUInt16LE(fw, 5);
  desc.writeUInt16LE(fh, 7);
  // LZW (minimum code size 2) for fw * fh zeros: runs of growing length, a clear code before the table fills.
  const bytes = [];
  let acc = 0, bits = 0, size = 3, next = 6, run = 1, left = fw * fh;
  const emit = code => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) {
      bytes.push(acc & 255);
      acc >>>= 8;
      bits -= 8;
    }
  };
  emit(4);
  while (left > 0) {
    if (next >= 4000 || run > left) {
      emit(4);
      size = 3;
      next = 6;
      run = 1;
    }
    emit(run === 1 ? 0 : 5 + run - 1);
    left -= run;
    next++;
    if (next === 1 << size && size < 12) size++;
    run++;
  }
  emit(5);
  if (bits > 0) bytes.push(acc & 255);
  const data = Buffer.from(bytes), blocks = [];
  for (let i = 0; i < data.length; i += 255) blocks.push(Buffer.from([Math.min(255, data.length - i)]), data.subarray(i, i + 255));
  return Buffer.concat([head, Buffer.from([0, 0, 0, 255, 255, 255]), desc, Buffer.from([2]), ...blocks, Buffer.from([0, 0x3b])]);
}
/** Puts an EXIF block (orientation, and a GPS latitude) after a JPEG's start marker. */
function withExif(jpeg, orientation) {
  const tiff = Buffer.alloc(8 + 30 + 2 + 24 + 4 + 24);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  let o = 8;
  tiff.writeUInt16LE(2, o);
  o += 2;
  tiff.writeUInt16LE(0x0112, o);
  tiff.writeUInt16LE(3, o + 2);
  tiff.writeUInt32LE(1, o + 4);
  tiff.writeUInt16LE(orientation, o + 8);
  o += 12;
  tiff.writeUInt16LE(0x8825, o);
  tiff.writeUInt16LE(4, o + 2);
  tiff.writeUInt32LE(1, o + 4);
  tiff.writeUInt32LE(38, o + 8);
  o += 12;
  tiff.writeUInt32LE(0, o);
  o = 38;
  tiff.writeUInt16LE(2, o);
  o += 2;
  tiff.writeUInt16LE(1, o);
  tiff.writeUInt16LE(2, o + 2);
  tiff.writeUInt32LE(2, o + 4);
  tiff.write('N\0', o + 8, 'latin1');
  o += 12;
  tiff.writeUInt16LE(2, o);
  tiff.writeUInt16LE(5, o + 2);
  tiff.writeUInt32LE(3, o + 4);
  tiff.writeUInt32LE(68, o + 8);
  o += 12;
  tiff.writeUInt32LE(0, o);
  o = 68;
  for (const v of [51, 30, 0]) {
    tiff.writeUInt32LE(v, o);
    tiff.writeUInt32LE(1, o + 4);
    o += 8;
  }
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body, jpeg.subarray(2)]);
}
const svgForeign = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><foreignObject width="80" height="40"><div xmlns="http://www.w3.org/1999/xhtml" style="background:#c00;width:80px;height:40px">Hi</div></foreignObject></svg>');

// ---- desktop helpers ----
const W = () => page.locator('.win', { has: page.locator('.pe') }).last();
const V = () => page.locator('.win', { has: page.locator('.photos') }).last();
const status = () => W().locator('.pe-status').innerText();
const dialogText = async (timeout = 3000) => {
  const d = page.locator('.dialog').last();
  return (await d.waitFor({ timeout }).then(() => true, () => false)) ? d.innerText() : '';
};
async function closeDialogs() {
  for (let i = 0; i < 6 && (await page.locator('.dialog').count()); i++) {
    const d = page.locator('.dialog').last();
    const cancel = d.getByRole('button', { name: /^(Cancel|OK|Keep editing|Do not save|Later)$/ }).first();
    if (await cancel.count()) await cancel.click({ timeout: 2000 }).catch(() => {});
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
}
async function upload(files) {
  const dir = mkdtempSync(join(tmpdir(), 'pho3-'));
  try {
    for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
    await page.keyboard.press('Control+Alt+e');
    const x = page.locator('.win.active');
    await x.locator('.item', { hasText: 'Pictures' }).first().dblclick();
    const chooser = page.waitForEvent('filechooser');
    await x.getByRole('button', { name: 'Upload' }).click();
    (await chooser).setFiles(Object.keys(files).map(n => join(dir, n)));
    for (const n of Object.keys(files)) await x.locator('.item', { hasText: n.replace(/\.[^.]+$/, '') }).first().waitFor({ timeout: 30000 });
    await x.getByRole('button', { name: 'Close', exact: true }).first().click();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** The bytes of /Pictures/<name>, through File Explorer's Download. */
async function download(name) {
  await page.keyboard.press('Control+Alt+e');
  const x = page.locator('.win', { has: page.locator('.explorer') }).last();
  await x.locator('.item', { hasText: 'Pictures' }).first().dblclick();
  const item = x.locator('.item', { hasText: name }).first();
  await item.waitFor({ timeout: 15000 });
  await item.click();
  const dl = page.waitForEvent('download', { timeout: 15000 });
  await x.getByRole('button', { name: 'Download', exact: true }).first().click();
  const bytes = readFileSync(await (await dl).path());
  await x.getByRole('button', { name: 'Close', exact: true }).first().click();
  return bytes;
}
async function openPe() {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('photo editor');
  await page.locator('.start-menu [data-label="photo editor"]').first().click();
  await W().locator('.pe-doc').waitFor();
}
async function closeAllPe() {
  for (let i = 0; i < 6 && (await page.locator('.win', { has: page.locator('.pe') }).count()); i++) {
    await W().getByRole('button', { name: 'Close', exact: true }).first().click();
    const lose = page.locator('.dialog').getByRole('button', { name: 'Close without saving' });
    if (await lose.waitFor({ timeout: 1500 }).then(() => true, () => false)) await lose.click();
    await page.waitForTimeout(200);
  }
}
async function freshPe() {
  await closeAllPe();
  await openPe();
}
async function openInPe(name, waitName = true) {
  await W().getByRole('button', { name: 'Open...' }).click();
  const lose = page.locator('.dialog', { hasText: 'Not saved' });
  if (await lose.waitFor({ timeout: 800 }).then(() => true, () => false)) await lose.getByRole('button', { name: 'Lose the changes' }).click();
  await page.locator('.dialog .pick-row', { hasText: name }).first().dblclick();
  if (waitName) await W().locator('.pe-status', { hasText: name }).waitFor({ timeout: 15000 });
}
async function newPicture(w, hh) {
  await W().getByRole('button', { name: 'New...' }).click();
  const lose = page.locator('.dialog', { hasText: 'Not saved' });
  if (await lose.waitFor({ timeout: 1500 }).then(() => true, () => false)) await lose.getByRole('button', { name: 'Lose the changes' }).click();
  await page.locator('.dialog input[aria-label="Width"]').fill(String(w));
  await page.locator('.dialog input[aria-label="Height"]').fill(String(hh));
  await page.locator('.dialog').getByRole('button', { name: 'Create' }).click();
  await W().locator('.pe-status', { hasText: `${w} × ${hh}` }).waitFor();
}
async function at(x, y) {
  const box = await W().locator('.pe-over').boundingBox();
  const size = await W().locator('.pe-doc').evaluate(c => [c.width, c.height]);
  return { x: box.x + ((x + 0.5) * box.width) / size[0], y: box.y + ((y + 0.5) * box.height) / size[1] };
}
async function drag(a, b) {
  const p = await at(...a), q = await at(...b);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(q.x, q.y, { steps: 6 });
  await page.mouse.up();
}
const menu = async (m, item) => {
  await W().locator(`.cbar-title[data-menu="${m}"]`).click();
  await page.locator('.menu').getByText(item, { exact: true }).first().click();
};
async function saveAsName(name) {
  await W().locator('.pe-stage').focus();
  await page.keyboard.press('Control+Shift+s');
  await page.locator('.dialog input[aria-label="File name"]').fill(name);
  await page.locator('.dialog').getByRole('button', { name: 'Save' }).click();
}
const setColour = hex => W().locator('input[aria-label="Colour"]').evaluate((el, hex) => {
  el.value = hex;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}, hex);
const grab = () => W().locator('.pe-doc').evaluate(c => [c.width, c.height, [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data]]);
/** Differences between two grabs: none, or how many bytes and by how much. */
const differ = (a, b) => {
  if (a[0] !== b[0] || a[1] !== b[1]) return `size ${a[0]} × ${a[1]} against ${b[0]} × ${b[1]}`;
  let n = 0, most = 0;
  for (let i = 0; i < a[2].length; i++) if (a[2][i] !== b[2][i]) {
    n++;
    most = Math.max(most, Math.abs(a[2][i] - b[2][i]));
  }
  return n ? `${n} bytes differ, by up to ${most}` : '';
};
/** Saves to the server go through store.php?op=commit; this holds (or breaks) the ones carrying a picture. */
let commitMode = null;
async function stubCommits() {
  await page.route('**/api/store.php?op=commit*', async route => {
    const big = (route.request().postDataBuffer()?.length ?? 0) > 2000;
    const mode = big ? commitMode : null;
    if (mode === 'slow') {
      await new Promise(res => setTimeout(res, 5000));
      return route.continue().catch(() => {});
    }
    if (mode === '503') return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The server is busy."}' });
    if (mode === 'html') return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Sign in to the network</body></html>' });
    if (mode === 'empty') return route.fulfill({ status: 200, contentType: 'application/json', body: '' });
    if (mode === 'abort') return route.abort('failed');
    return route.continue();
  });
}

await page.goto(BASE);
await step('set up a fresh desktop and put the test pictures in /Pictures', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Audit Tester');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  const jpg = Buffer.from(await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 40;
    c.height = 20;
    const g = c.getContext('2d');
    g.fillStyle = '#ff0000';
    g.fillRect(0, 0, 20, 20);
    g.fillStyle = '#0000ff';
    g.fillRect(20, 0, 20, 20);
    return [...new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer())];
  }));
  await upload({
    'other.png': png(50, 40, () => [0, 200, 0, 255]),
    'pattern.png': png(120, 80, (x, y) => [x * 2, y * 3, (x * y) & 255, 255]),
    'fading.png': png(64, 64, (x, y) => [(x * 4) & 255, (y * 4) & 255, 120, (x + y) * 2]),
    'phone.jpg': withExif(jpg, 6),
    'diagram.svg': svgForeign,
    'tallgif.gif': gifBigFrame(1, 1, 9000, 9000),
  });
  await openPe();
  await stubCommits();
});

// PHO3-P0-1: write() (photoedit.ts:777-784) gives the window the saved file's name and id once the save lands, whatever
// the window holds by then. File > New (or Open) pressed while a save is on its way (a big photo takes seconds to
// encode, or a slow connection) leaves the NEW picture named after the file just saved; its next Ctrl+S writes the new
// picture over that file without a question.
await step('PHO3-P0-1a File > New during a slow save: the new picture stays Untitled, and its Save cannot write over the file just saved', async () => {
  await freshPe();
  await newPicture(800, 600);
  await drag([100, 100], [300, 100]);
  await saveAsName('first.png');
  await W().locator('.pe-status', { hasText: 'first.png' }).waitFor();
  await page.waitForTimeout(300);
  await drag([100, 200], [300, 200]);
  commitMode = 'slow';
  await W().locator('.pe-stage').focus();
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(300);
  await newPicture(200, 100);
  // The save lands.
  await page.waitForTimeout(6500);
  commitMode = null;
  const s = await status();
  await drag([10, 10], [150, 10]);
  await W().locator('.pe-stage').focus();
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(1500);
  await closeDialogs();
  const disk = readPng(await download('first.png'));
  eq({ name: s.split(' · ')[0].trim(), onDisk: `${disk.w} × ${disk.h}` }, { name: 'Untitled.png', onDisk: '800 × 600' }, 'the new picture after the save landed, and first.png on disk after its Ctrl+S');
});

await step('PHO3-P0-1b File > Open of another file during a slow save: it keeps its own name', async () => {
  await freshPe();
  await newPicture(400, 300);
  await drag([50, 50], [300, 50]);
  await saveAsName('second.png');
  await W().locator('.pe-status', { hasText: 'second.png' }).waitFor();
  await page.waitForTimeout(300);
  await drag([50, 150], [300, 150]);
  commitMode = 'slow';
  await W().locator('.pe-stage').focus();
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(300);
  await openInPe('other.png');
  await page.waitForTimeout(6500);
  commitMode = null;
  const s = await status();
  ok(s.startsWith('other.png'), `the opened other.png is now called "${s.split(' · ')[0].trim()}", so its Save would go into that file`);
});

// PHO3-P0-2: openPath() (photoedit.ts:550-600) has no check that the window still wants the picture once it has been
// read and decoded. A slow open (a big photo, a slow connection), then File > New and some drawing: when the open lands
// it replaces the new drawing with no question and calls the window saved. Decoding is slowed here by a stub.
await step('PHO3-P0-2 drawing on a new picture while an open is still loading is not thrown away when the open lands', async () => {
  await freshPe();
  await page.evaluate(() => {
    const real = window.createImageBitmap;
    window.__realBitmap = real;
    window.createImageBitmap = async (...a) => {
      const r = await real(...a);
      if (r.width === 120 && r.height === 80) await new Promise(res => setTimeout(res, 5000));
      return r;
    };
  });
  try {
    await W().getByRole('button', { name: 'Open...' }).click();
    await page.locator('.dialog .pick-row', { hasText: 'pattern.png' }).first().dblclick();
    await page.waitForTimeout(400);
    await newPicture(100, 100);
    await drag([10, 10], [80, 80]);
    await page.waitForTimeout(6500);
    const s = await status();
    const asked = await dialogText(500);
    ok(s.startsWith('Untitled.png') || /not saved|lose/i.test(asked), `after the open landed: "${s}", nothing asked; the drawing on the new picture is gone`);
  } finally {
    await page.evaluate(() => (window.createImageBitmap = window.__realBitmap));
  }
});

// PHO3-P0-3: an SVG drawn into a canvas through an <img> (photoedit.ts:490-496) marks the canvas as unreadable in Chrome
// when it holds a foreignObject (HTML inside, as diagram programs export text). The picture opens and shows, but every
// brush stroke throws an uncaught security error, nothing can be changed, and Save says "Something went wrong ... Reload
// the page". It should open as an editable picture, or be refused at Open with a reason.
await step('PHO3-P0-3 an SVG with HTML inside (foreignObject) either opens editable and saves, or is refused in words at Open', async () => {
  await freshPe();
  const before = problems.length;
  await openInPe('diagram.svg', false);
  const said = await dialogText(2000);
  if (said) {
    ok(!/Something went wrong/.test(said), 'refused with a raw error: ' + said);
    return;
  }
  await W().locator('.pe-stage').focus();
  await page.keyboard.press('b');
  await drag([5, 5], [60, 30]);
  await page.waitForTimeout(300);
  const errors = problems.slice(before).filter(p => /tainted|SecurityError/.test(p));
  await closeDialogs();
  await saveAsName('diagram-out.png');
  const saveSaid = await dialogText(4000);
  await closeDialogs();
  problems.splice(before);
  eq({ errors: errors.length, saveSaid: /Something went wrong|Could not save/.test(saveSaid) ? saveSaid.split('\n')[0] : '' }, { errors: 0, saveSaid: '' }, 'painting and saving the SVG');
});

// PHO3-P1-1: imagesize.ts reads a GIF's size from its logical screen; a 1 x 1 screen with a 9,000 x 9,000 frame passes
// the 50-million-pixel check, and Pictures shows all 81 million pixels (a 20,000 x 20,000 frame showed too [ran]).
await step('PHO3-P1-1 info: a GIF with a 1 x 1 screen and a 9,000 x 9,000 frame is refused by Pictures', async () => {
  await closeAllPe();
  await page.keyboard.press('Control+Alt+e');
  const x = page.locator('.win', { has: page.locator('.explorer') }).last();
  await x.locator('.item', { hasText: 'Pictures' }).first().dblclick();
  await x.locator('.item', { hasText: 'tallgif' }).first().dblclick();
  await V().locator('.statusbar:not(:has-text("Loading"))').waitFor({ timeout: 30000 });
  const s = await V().locator('.statusbar').innerText();
  if (!/million|says it is/.test(s)) info(`PHO3-P1-1 Pictures showed the GIF: "${s}"`);
  await V().getByRole('button', { name: 'Close', exact: true }).first().click();
  await x.getByRole('button', { name: 'Close', exact: true }).first().click();
});

// ---- What already holds (guards) ----
await step('a save the server refuses (503, a sign-in page, an empty answer, no network) says so and stays unsaved', async () => {
  await freshPe();
  await openInPe('pattern.png');
  for (const [i, mode] of ['503', 'html', 'empty', 'abort'].entries()) {
    await drag([10, 10 + 15 * i], [100, 15 + 15 * i]);
    commitMode = mode;
    await W().locator('.pe-stage').focus();
    await page.keyboard.press('Control+s');
    const said = await dialogText(8000);
    commitMode = null;
    await closeDialogs();
    ok(/Could not save/.test(said), `${mode}: said "${said}"`);
    ok((await status()).includes('not saved'), `${mode}: status "${await status()}"`);
  }
  problems.splice(0, problems.length, ...problems.filter(p => !/503|ERR_FAILED/.test(p)));
});

await step('a phone photo turned by EXIF (orientation 6) opens upright, and the saved copy carries no EXIF or GPS', async () => {
  await freshPe();
  await openInPe('phone.jpg');
  ok((await status()).includes('20 × 40'), 'status: ' + (await status()));
  await saveAsName('phone-copy.jpg');
  await W().locator('.pe-status', { hasText: 'phone-copy.jpg' }).waitFor({ timeout: 10000 });
  const out = await download('phone-copy.jpg');
  ok(!out.includes(Buffer.from('Exif\0\0', 'latin1')), 'the copy still holds an EXIF block');
});

await step('Undo and Redo of each step give back exactly the layers it started from (canvas size, flips, brush, mask, rotate, resize, crop, merge)', async () => {
  await freshPe();
  await openInPe('pattern.png');
  const bad = [];
  async function check(label, fn) {
    const before = await grab();
    await fn();
    await page.waitForTimeout(250);
    const after = await grab();
    await W().locator('.pe-stage').focus();
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(250);
    const undone = await grab();
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(250);
    const redone = await grab();
    // The screen redraws a part or the whole; a mask's edge may differ by 1 between the two, never more.
    for (const [what, a, b] of [['undo', before, undone], ['redo', after, redone]]) {
      const d = differ(a, b);
      if (d && !/by up to 1$/.test(d)) bad.push(`${label} ${what}: ${d}`);
    }
  }
  await check('canvas size', async () => {
    await menu('Image', 'Canvas size...');
    await page.locator('.dialog input[aria-label="New width"]').fill('160');
    await page.locator('.dialog input[aria-label="New height"]').fill('120');
    await page.locator('.dialog').getByRole('button', { name: 'Change' }).click();
  });
  await check('flip layer', () => menu('Layer', 'Flip layer left to right'));
  await check('new layer', () => menu('Layer', 'New layer'));
  await check('brush', async () => {
    await W().locator('.pe-stage').focus();
    await page.keyboard.press('b');
    await drag([10, 10], [100, 60]);
  });
  await check('add mask', () => menu('Layer', 'Add mask (white: all shows)'));
  await check('black on the mask', async () => {
    await setColour('#000000');
    await drag([20, 50], [100, 20]);
  });
  await check('rotate', () => menu('Image', 'Rotate right'));
  await check('resize', async () => {
    await menu('Image', 'Resize picture...');
    await page.locator('.dialog input[aria-label="Width"]').fill('61');
    await page.locator('.dialog').getByRole('button', { name: 'Resize' }).click();
  });
  await check('select', async () => {
    await W().locator('.pe-stage').focus();
    await page.keyboard.press('m');
    await drag([5, 5], [40, 30]);
  });
  await check('crop', () => menu('Image', 'Crop to selection'));
  await check('apply mask', () => menu('Layer', 'Apply the mask'));
  await check('merge down', () => menu('Layer', 'Merge down'));
  eq(bad, [], 'steps that did not come back');
});

await step('a picture with layers, a mask and a text layer saved as .ora comes back the same when opened again', async () => {
  await freshPe();
  await openInPe('pattern.png');
  await menu('Layer', 'New layer');
  await W().locator('.pe-stage').focus();
  await page.keyboard.press('b');
  await W().locator('input[aria-label="Hardness"]').fill('0');
  await drag([10, 10], [100, 60]);
  await menu('Layer', 'Add mask (white: all shows)');
  await setColour('#000000');
  await drag([20, 50], [100, 20]);
  await W().locator('.pe-stage').focus();
  await page.keyboard.press('t');
  const p = await at(20, 30);
  await page.mouse.click(p.x, p.y);
  const d = page.locator('.dialog').last();
  await d.waitFor();
  await d.locator('textarea, input[type="text"]').first().fill('Héllo 😀');
  await d.getByRole('button', { name: 'Add' }).click();
  await page.waitForTimeout(300);
  const before = await grab();
  const names = await W().locator('.pe-layer-name').allInnerTexts();
  await saveAsName('round.ora');
  await W().locator('.pe-status', { hasText: 'round.ora' }).waitFor({ timeout: 15000 });
  await freshPe();
  await openInPe('round.ora');
  eq(await W().locator('.pe-layer-name').allInnerTexts(), names, 'layer names');
  eq(differ(before, await grab()), '', 'the picture opened again');
});

await step('keyboard only: Alt+F, Open..., the arrows and Enter open a picture; tool letters pick tools', async () => {
  await freshPe();
  await W().locator('.pe-stage').focus();
  await page.keyboard.press('Alt+f');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('.dialog .pick-list').waitFor();
  await page.waitForTimeout(300);
  for (let i = 0; i < 20; i++) {
    const on = await page.evaluate(() => document.querySelector('.dialog .pick-row[aria-selected="true"]')?.textContent ?? '');
    if (on.startsWith('other.png')) break;
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Enter');
  await W().locator('.pe-status', { hasText: 'other.png' }).waitFor({ timeout: 10000 });
  await W().locator('.pe-stage').focus();
  const tools = [];
  for (const k of ['m', 'e', 'b', 'g', 't', 'v']) {
    await page.keyboard.press(k);
    tools.push(await W().locator('.pe-stage').getAttribute('data-tool'));
  }
  eq(tools, ['rselect', 'eraser', 'brush', 'fill', 'text', 'move'], 'tools picked by letter');
});

await step('at phone width (375) nothing of Photo Editor is outside the screen', async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(800);
  const out = await page.evaluate(() => {
    const win = [...document.querySelectorAll('.win')].filter(w => w.querySelector('.pe')).pop();
    return [...win.querySelectorAll('.cbar-title, .cbar-tool, .pe-doc, .pe-status, button')]
      .filter(el => { const b = el.getBoundingClientRect(); return b.width && (b.right > innerWidth + 1 || b.left < -1); })
      .map(el => (el.getAttribute('aria-label') || el.textContent || el.className).slice(0, 20));
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  eq(out, [], 'controls outside the screen');
});

// PHO3-P2-3 (info): a canvas keeps colours pre-multiplied by their see-through amount, so a nearly see-through pixel's
// colour is rounded on the way in and out: a PNG opened and saved again keeps its alpha exactly but not every colour.
await step('PHO3-P2-3 info: a PNG with see-through pixels saved again keeps every alpha; colours of nearly see-through pixels drift', async () => {
  await freshPe();
  await openInPe('fading.png');
  await saveAsName('fading-copy.png');
  await W().locator('.pe-status', { hasText: 'fading-copy.png' }).waitFor({ timeout: 10000 });
  const a = readPng(png(64, 64, (x, y) => [(x * 4) & 255, (y * 4) & 255, 120, (x + y) * 2]));
  const b = readPng(await download('fading-copy.png'));
  let alphaOff = 0, colourOff = 0, most = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i + 3] !== b.data[i + 3]) alphaOff++;
    if (a.data[i + 3] === 0) continue;
    const d = Math.max(...[0, 1, 2].map(k => Math.abs(a.data[i + k] - b.data[i + k])));
    if (d) {
      colourOff++;
      most = Math.max(most, d);
    }
  }
  eq(alphaOff, 0, 'pixels whose see-through amount changed');
  if (colourOff) info(`PHO3-P2-3 ${colourOff} of ${64 * 64} pixels changed colour (by up to ${most}) on a save with no edits made`);
});

// PHO3-P0-4 (first found as PE-1 in the round-2 draft that never landed, still open): meme.ts keeps each bars layer's
// heights in pixels from when the bars were made (barsInfo, meme.ts:161-176). After Image > Resize picture (or rotate,
// crop, canvas size) the bars are smaller, but taking them away (Bars: None) cuts the OLD heights off (meme.ts:381-405):
// part of the photo itself is cut off the top and bottom. Undo brings it back; nothing says it happened.
await step('PHO3-P0-4 Meme bars taken away after Resize picture leave the picture whole (not cut by the old bar heights)', async () => {
  await freshPe();
  await openInPe('pattern.png');
  await menu('Image', 'Meme...');
  await W().locator('select[aria-label="Bars"]').selectOption('both');
  await page.waitForTimeout(200);
  const withBars = await W().locator('.pe-doc').evaluate(c => [c.width, c.height]);
  ok(withBars[1] > 80, 'the bars did not add to the picture: ' + withBars);
  await W().getByRole('button', { name: 'Done' }).click();
  await menu('Image', 'Resize picture...');
  await page.locator('.dialog input[aria-label="Width"]').fill('60');
  await page.locator('.dialog input[aria-label="Width"]').dispatchEvent('input');
  await page.locator('.dialog').getByRole('button', { name: 'Resize' }).click();
  await menu('Image', 'Meme...');
  await W().locator('select[aria-label="Bars"]').selectOption('none');
  await page.waitForTimeout(300);
  await W().getByRole('button', { name: 'Done' }).click();
  eq(await W().locator('.pe-doc').evaluate(c => [c.width, c.height]), [60, 40], 'the picture after the bars were taken away');
});

await step('no errors in the page', async () => {
  eq(problems.filter(p => !/status of 404|status of 503|ERR_FAILED/.test(p)), [], 'problems');
});

console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
await Promise.race([browser.close(), new Promise(res => setTimeout(res, 5000))]);
process.exit(failures.length ? 1 : 0);
