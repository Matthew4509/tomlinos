// Photo Editor in the real app: Save as with Replace onto a file that another tab saves while the "Layers are not kept"
// question is open asks before writing over it ("Do not save" keeps the other tab's save); a JPEG named .jfif is in
// Pictures and in Photo Editor's Open list. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up
// the owner).   node test/browser-audit4-photo-saveas.mjs http://127.0.0.1:<port>
// Every request not to the server is blocked and listed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3715';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'photo-saveas-passphrase-52';
let passed = 0;
const failures = [], blocked = [];
const PROFILE = mkdtempSync(join(process.env.PROFILE_ROOT ?? tmpdir(), 'pho4s-profile-'));
const context = await chromium.launchPersistentContext(PROFILE, { executablePath: CHROME, headless: true, viewport: { width: 1400, height: 900 }, acceptDownloads: true });
await context.route('**/*', route => {
  const u = route.request().url();
  if (/^(https?|wss?):\/\/127\.0\.0\.1(:\d+)?\//.test(u) || u.startsWith('blob:') || u.startsWith('data:')) return route.continue();
  blocked.push(u);
  return route.abort('blockedbyclient');
});
const problems = [];
let page = context.pages()[0] ?? await context.newPage();
const watch = p => {
  p.on('console', m => m.type() === 'error' && problems.push('console: ' + m.text()));
  p.on('pageerror', e => problems.push('pageerror: ' + e.message));
  p.on('crash', () => problems.push('the page crashed'));
  p.on('response', r => r.status() >= 400 && problems.push(`${r.status()}: ${r.request().method()} ${r.url()}`));
  p.on('dialog', d => { problems.push('native dialog: ' + d.type()); d.dismiss().catch(() => {}); });
};
watch(page);
const SHOTS = null, ONLY = null;
const shot = async () => {};
async function step(name, fn) {
  if (ONLY && !ONLY.test(name) && !name.startsWith('set up')) return;
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 1200));
  }
  await closeDialogs();
}
const ok = (v, what) => { if (!v) throw new Error(what); };

// ---- pictures made in code ----
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function pngRaw(w, hh, raw, colourType = 6) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(hh, 4); ihdr[8] = 8; ihdr[9] = colourType;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function png(w, hh, fn) {
  const raw = Buffer.alloc(hh * (1 + w * 4));
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) raw.set(fn(x, y), y * (1 + w * 4) + 1 + x * 4);
  return pngRaw(w, hh, raw);
}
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
// ---- desktop helpers ----
const W = (p = page) => p.locator('.win', { has: p.locator('.pe') }).last();
const V = (p = page) => p.locator('.win', { has: p.locator('.photos') }).last();
const status = (p = page) => W(p).locator('.pe-status').innerText();
const dialogText = async (timeout = 3000, p = page) => {
  const d = p.locator('.dialog').last();
  return (await d.waitFor({ timeout }).then(() => true, () => false)) ? d.innerText() : '';
};
async function closeDialogs(p = page) {
  for (let i = 0; i < 6 && (await p.locator('.dialog').count().catch(() => 0)); i++) {
    const d = p.locator('.dialog').last();
    const cancel = d.getByRole('button', { name: /^(Cancel|OK|Keep editing|Do not save|Later)$/ }).first();
    if (await cancel.count()) await cancel.click({ timeout: 2000 }).catch(() => {});
    else await p.keyboard.press('Escape');
    await p.waitForTimeout(150);
  }
}
async function upload(files, p = page) {
  const dir = mkdtempSync(join(tmpdir(), 'pho4-'));
  try {
    for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
    await p.keyboard.press('Control+Alt+e');
    const x = p.locator('.win.active');
    await x.locator('.item', { hasText: 'Pictures' }).first().dblclick();
    const chooser = p.waitForEvent('filechooser');
    await x.getByRole('button', { name: 'Upload' }).click();
    (await chooser).setFiles(Object.keys(files).map(n => join(dir, n)));
    for (const n of Object.keys(files)) await x.locator('.item', { hasText: n.replace(/\.[^.]+$/, '') }).first().waitFor({ timeout: 30000 });
    await x.getByRole('button', { name: 'Close', exact: true }).first().click();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
async function listPictures(p = page) {
  await p.keyboard.press('Control+Alt+e');
  const x = p.locator('.win', { has: p.locator('.explorer') }).last();
  await x.locator('.item', { hasText: 'Pictures' }).first().dblclick();
  await p.waitForTimeout(800);
  const names = await x.locator('.item').allInnerTexts();
  await x.getByRole('button', { name: 'Close', exact: true }).first().click();
  return names.map(s => s.trim());
}
async function download(name, p = page) {
  await p.keyboard.press('Control+Alt+e');
  const x = p.locator('.win', { has: p.locator('.explorer') }).last();
  await x.locator('.item', { hasText: 'Pictures' }).first().dblclick();
  const item = x.locator('.item', { hasText: name }).first();
  await item.waitFor({ timeout: 15000 });
  await item.click();
  const dl = p.waitForEvent('download', { timeout: 15000 });
  await x.getByRole('button', { name: 'Download', exact: true }).first().click();
  const bytes = readFileSync(await (await dl).path());
  await x.getByRole('button', { name: 'Close', exact: true }).first().click();
  return bytes;
}
async function openPe(p = page) {
  await p.locator('.start-btn').click();
  await p.locator('.start-filter').fill('photo editor');
  await p.locator('.start-menu [data-label="photo editor"]').first().click();
  await W(p).locator('.pe-doc').waitFor();
}
async function closeAllPe(p = page) {
  for (let i = 0; i < 6 && (await p.locator('.win', { has: p.locator('.pe') }).count()); i++) {
    await W(p).getByRole('button', { name: 'Close', exact: true }).first().click();
    const lose = p.locator('.dialog').getByRole('button', { name: 'Close without saving' });
    if (await lose.waitFor({ timeout: 1500 }).then(() => true, () => false)) await lose.click();
    await p.waitForTimeout(200);
  }
}
async function freshPe(p = page) { await closeAllPe(p); await openPe(p); }
async function openInPe(name, p = page, waitName = true) {
  await W(p).getByRole('button', { name: 'Open...' }).click();
  const lose = p.locator('.dialog', { hasText: 'Not saved' });
  if (await lose.waitFor({ timeout: 800 }).then(() => true, () => false)) await lose.getByRole('button', { name: 'Lose the changes' }).click();
  await p.locator('.dialog .pick-row', { hasText: name }).first().dblclick();
  if (waitName) await W(p).locator('.pe-status', { hasText: name }).waitFor({ timeout: 20000 });
}
async function at(x, y, p = page) {
  const box = await W(p).locator('.pe-over').boundingBox();
  const size = await W(p).locator('.pe-doc').evaluate(c => [c.width, c.height]);
  return { x: box.x + ((x + 0.5) * box.width) / size[0], y: box.y + ((y + 0.5) * box.height) / size[1] };
}
async function drag(a, b, p = page) {
  const s = await at(...a, p), q = await at(...b, p);
  await p.mouse.move(s.x, s.y); await p.mouse.down();
  await p.mouse.move(q.x, q.y, { steps: 6 }); await p.mouse.up();
}
const menu = async (m, item, p = page) => {
  await W(p).locator(`.cbar-title[data-menu="${m}"]`).click();
  await p.locator('.menu').getByText(item, { exact: true }).first().click();
};
async function saveAsName(name, p = page) {
  await W(p).locator('.pe-stage').focus();
  await p.keyboard.press('Control+Shift+s');
  await p.locator('.dialog input[aria-label="File name"]').fill(name);
  await p.locator('.dialog').getByRole('button', { name: 'Save' }).click();
}
const setColour = (hex, p = page) => W(p).locator('input[aria-label="Colour"]').evaluate((el, hex) => { el.value = hex; el.dispatchEvent(new Event('input', { bubbles: true })); }, hex);
const grab = (p = page) => W(p).locator('.pe-doc').evaluate(c => [c.width, c.height, [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data]]);
const differ = (a, b) => {
  if (a[0] !== b[0] || a[1] !== b[1]) return `size ${a[0]} x ${a[1]} against ${b[0]} x ${b[1]}`;
  let n = 0, most = 0;
  for (let i = 0; i < a[2].length; i++) if (a[2][i] !== b[2][i]) { n++; most = Math.max(most, Math.abs(a[2][i] - b[2][i])); }
  return n ? `${n} bytes differ, by up to ${most}` : '';
};
let page2 = null;
async function secondTab() {
  if (page2) return page2;
  page2 = await context.newPage();
  watch(page2);
  await page2.goto(BASE);
  await page2.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  return page2;
}

await page.goto(BASE);
await step('set up a fresh desktop and put the test pictures in /Pictures', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Save As Test');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
  const jpg = Buffer.from(await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 30; c.height = 20;
    const g = c.getContext('2d'); g.fillStyle = '#ff8800'; g.fillRect(0, 0, 30, 20);
    return [...new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer())];
  }));
  await upload({
    'other.png': png(50, 40, () => [0, 200, 0, 255]),
    'race.png': png(40, 40, () => [255, 255, 255, 255]),
    'camera.jfif': jpg,
  });
});

await step('PHO4-P1-1 a JPEG named .jfif is listed in Pictures and opens in Photo Editor', async () => {
  const names = await listPictures();
  ok(names.some(n => n.includes('camera')), `camera.jfif is not listed: ${names.join(', ')}`);
  await freshPe();
  await openInPe('camera.jfif');
  const size = await W().locator('.pe-doc').evaluate(c => [c.width, c.height]);
  ok(size[0] === 30 && size[1] === 20, `camera.jfif opened at ${size}`);
});

await step('PHO4-P0-2 Save as Replace onto a file another tab saves while the "Layers are not kept" question is open asks first; "Do not save" keeps the other tab\'s save', async () => {
  await closeDialogs();
  const p2 = await secondTab();
  await closeAllPe(p2);
  await openPe(p2);
  await openInPe('race.png', p2);
  await freshPe();
  await openInPe('other.png');
  await menu('Layer', 'New layer');
  await saveAsName('race.png');
  // The picker asks Replace? first.
  const rep = page.locator('.dialog').getByRole('button', { name: /^(Replace|Yes)$/ }).first();
  await rep.waitFor({ timeout: 4000 });
  await rep.click();
  await page.locator('.dialog', { hasText: 'Layers are not kept' }).waitFor({ timeout: 4000 });
  // Meanwhile the other tab paints race.png red and saves it.
  await setColour('#ff0000', p2);
  await W(p2).locator('.pe-stage').focus(); await p2.keyboard.press('g');
  const c = await at(20, 20, p2); await p2.mouse.click(c.x, c.y);
  await W(p2).locator('.pe-stage').focus(); await p2.keyboard.press('Control+s');
  await p2.waitForTimeout(1500);
  await closeDialogs(p2);
  // Now this tab says "Save flat": it must ask, and "Do not save" writes nothing.
  await page.locator('.dialog').getByRole('button', { name: 'Save flat' }).click();
  const asked = page.locator('.dialog', { hasText: 'Changed somewhere else' });
  const said = (await asked.waitFor({ timeout: 4000 }).then(() => true, () => false)) ? await asked.innerText() : await dialogText(1000);
  if (await asked.count()) await asked.getByRole('button', { name: 'Do not save' }).click();
  await page.waitForTimeout(800);
  await closeDialogs();
  const px = readPng(await download('race.png'));
  const centre = [...px.data.subarray((20 * px.w + 20) * 4, (20 * px.w + 20) * 4 + 4)];
  console.log(`       race.png is ${px.w} x ${px.h}, centre ${centre}; this tab said "${said.slice(0, 120).replace(/\s+/g, ' ')}"`);
  ok(/changed after you opened it/i.test(said), `the other tab's red save was written over without a question (race.png is now ${px.w} x ${px.h}, centre ${centre})`);
  ok(px.w === 40 && px.h === 40 && centre[0] === 255 && centre[1] === 0 && centre[2] === 0, `"Do not save" did not keep the other tab's red save: ${px.w} x ${px.h}, centre ${centre}`);
});

await step('PHO4-P0-2 with nothing saved since the Replace question, Save as Replace writes without a second question', async () => {
  await closeDialogs();
  await freshPe();
  await openInPe('other.png');
  await saveAsName('race.png');
  const rep = page.locator('.dialog').getByRole('button', { name: /^(Replace|Yes)$/ }).first();
  await rep.waitFor({ timeout: 4000 });
  await rep.click();
  await W().locator('.pe-status', { hasText: 'race.png' }).waitFor({ timeout: 8000 });
  ok(!(await page.locator('.dialog', { hasText: 'Changed somewhere else' }).count()), 'asked although nothing changed');
  const px = readPng(await download('race.png'));
  ok(px.w === 50 && px.h === 40, `race.png is ${px.w} x ${px.h}, not the 50 x 40 picture saved`);
});

await step('no outside requests, no page errors', async () => {
  ok(!blocked.length, 'outside requests: ' + JSON.stringify(blocked.slice(0, 10)));
  // A record not there yet (the fresh desktop's root folder) is told by a 404 from the store, and Chrome logs it.
  const real = problems.filter(t => !/^404: GET http:\/\/127\.0\.0\.1:\d+\/api\/store\.php\?/.test(t) && !/^console: Failed to load resource: the server responded with a status of 404/.test(t));
  ok(!real.length, 'problems: ' + JSON.stringify(real.slice(0, 20)).slice(0, 1500));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) console.log('Failed: ' + failures.join('; '));
await context.close();
try { rmSync(PROFILE, { recursive: true, force: true }); } catch { /* Chrome may still hold its cache */ }
process.exit(failures.length ? 1 : 0);
