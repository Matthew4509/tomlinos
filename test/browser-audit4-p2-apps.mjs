// Audit round 4, P2 faults of CAD, Photo Editor, Light Notes / Light Code and the media apps, in a real Chrome. Needs the
// dev server on a FRESH, EMPTY data folder (the first step sets up the owner) and a fresh build.
//   node test/browser-audit4-p2-apps.mjs [http://127.0.0.1:3441] [screenshot folder]
// PHO4-P2-2: Cancel on a filter window leaves a see-through picture as it was. The audit's 358 changed bytes are the
//   screen canvas's first drawing against every later one (hiding and showing the layer alone changes them), not the layer.
// NOTES-NEW-1: Light Code and Photo Editor with unsaved work show one star on the taskbar, not two.
// MED4-P2-3: a work of the Reader's built-in library keeps its place in the person's own files (lib-<work>), not in
//   this browser's storage where the next account would see it.
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3441';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// A stand-in password made for this run only (the data folder is a fresh one).
const PASS = `pw-${randomBytes(12).toString('base64url')}`;
let passed = 0;
const failures = [];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 5000 });

const within = (fn, ms = 90000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
async function step(name, fn, ms) {
  try {
    await within(fn, ms);
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 900));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
// Null when it is not there (or is being written over just now: the caller asks again).
const readText = path => page.evaluate(async pa => {
  const { FileSystem } = await import('/app/fs/fs.js');
  const { ServerStore } = await import('/app/store/server-store.js');
  const fs = new FileSystem(new ServerStore('api/store.php'));
  try {
    return (await fs.exists(pa)) ? new TextDecoder().decode(await fs.readFile(pa)) : null;
  } catch {
    return null;
  }
}, path);
async function startApp(label) {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label.toLowerCase()}"]`).first().click();
}
async function closeAll() {
  for (let i = 0; i < 60; i++) {
    if (await page.locator('.dialog').count()) {
      const b = page.locator('.dialog').last().getByRole('button', { name: /Close without saving|Cancel|Do not save|OK|without saving|Later|Discard/ }).first();
      if (await b.count()) await b.click().catch(() => {});
      else await page.keyboard.press('Escape');
      await page.waitForTimeout(80);
      continue;
    }
    const wins = page.locator('.win');
    if (!(await wins.count())) return;
    await wins.last().locator('.win-close').first().click().catch(() => {});
    await page.waitForTimeout(120);
  }
}
const labels = () => page.locator('.task-label').allInnerTexts();

console.log('P2 faults of CAD, Photo Editor, Light Code and the media apps, against ' + BASE);
await page.goto(BASE);
await step('set up the owner', async () => {
  await page.locator('#gate-title, #root').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(2000);
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
}, 90000);

await step('PHO4-P2-2: a layer\'s see-through pixels read out and written back (a filter window\'s Cancel) come back byte for byte', async () => {
  const r = await page.evaluate(async () => {
    const { makeCanvas } = await import('/app/apps/photoedit/doc.js');
    // A see-through PNG made and decoded by this browser, drawn into a layer canvas as Photo Editor opens a picture.
    const [src, sx] = makeCanvas(64, 64);
    const img = sx.createImageData(64, 64);
    for (let i = 0; i < 4096; i++) img.data.set([(i * 37) & 255, (i * 91) & 255, (i * 53) & 255, (i % 64) + 1], i * 4);
    sx.putImageData(img, 0, 0);
    const bitmap = await createImageBitmap(await new Promise(res => src.toBlob(res, 'image/png')));
    const [, ctx] = makeCanvas(64, 64);
    ctx.drawImage(bitmap, 0, 0);
    const original = ctx.getImageData(0, 0, 64, 64);
    const before = original.data.slice();
    ctx.fillRect(0, 0, 64, 64);
    ctx.putImageData(original, 0, 0);
    const after = ctx.getImageData(0, 0, 64, 64).data;
    let n = 0;
    for (let i = 0; i < after.length; i++) if (after[i] !== before[i]) n++;
    return n;
  });
  ok(r === 0, `${r} bytes of the layer changed`);
});

// The audit compared the picture on screen with its first drawing. That first drawing differs from every later one by
// itself (hiding and showing the layer, with no filter at all, changes the same bytes), so Cancel is compared with the
// picture drawn again.
await step('PHO4-P2-2 (in the app): Cancel and Escape on a filter window leave a see-through picture as it was drawn before', async () => {
  await closeAll();
  // fading.png: colours fading from see-through to solid, written by this browser's own PNG encoder.
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const x = c.getContext('2d');
    const img = x.createImageData(64, 64);
    for (let y = 0; y < 64; y++) for (let i = 0; i < 64; i++) img.data.set([(i * 4) & 255, (y * 4) & 255, 120, Math.min(255, (i + y) * 2 + 1)], (y * 64 + i) * 4);
    x.putImageData(img, 0, 0);
    const bytes = new Uint8Array(await (await new Promise(res => c.toBlob(res, 'image/png'))).arrayBuffer());
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    await new FileSystem(new ServerStore('api/store.php')).writeFile('/Pictures/fading.png', bytes);
  });
  await startApp('Photo Editor');
  const W = () => page.locator('.win', { has: page.locator('.pe') }).last();
  await W().locator('.pe-doc').waitFor();
  await W().getByRole('button', { name: 'Open...' }).click();
  await page.locator('.dialog .pick-row', { hasText: 'fading.png' }).first().dblclick();
  await W().locator('.pe-status', { hasText: 'fading.png' }).waitFor({ timeout: 20000 });
  const grab = () => W().locator('.pe-doc').evaluate(c => [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data]);
  const differ = (a, b) => a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0);
  const first = await grab();
  // The picture drawn again with nothing changed: the layer hidden and shown.
  await W().locator('.pe-eye').first().click();
  await page.waitForTimeout(200);
  await W().locator('.pe-eye').first().click();
  await page.waitForTimeout(200);
  const base = await grab();
  console.log(`       (hiding and showing the layer alone changed ${differ(base, first)} bytes of the picture on screen)`);
  const bad = [];
  for (const item of ['Gaussian blur...', 'Add noise...', 'Pixelate...']) {
    for (const how of ['Cancel', 'Escape']) {
      await W().locator('.cbar-title[data-menu="Filters"]').click();
      await page.locator('.menu').getByText(item, { exact: true }).first().click();
      const slider = page.locator('.dialog input[type="range"]').first();
      await slider.waitFor();
      await slider.evaluate(el => {
        el.value = String(Math.round((Number(el.max) + Number(el.min)) / 2));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await page.waitForTimeout(400);
      if (how === 'Cancel') await page.locator('.dialog').getByRole('button', { name: 'Cancel' }).click();
      else await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      const n = differ(await grab(), base);
      if (n) bad.push(`${item} ${how}: ${n} bytes changed`);
    }
  }
  ok(!bad.length, bad.join('; '));
  await closeAll();
});

await step('NOTES-NEW-1: Light Code with unsaved text shows one star on the taskbar, not two', async () => {
  await closeAll();
  await startApp('Light Code');
  const content = page.locator('.win', { has: page.locator('.npp') }).last().locator('.cm-content');
  await content.waitFor({ timeout: 15000 });
  await content.focus();
  await page.keyboard.type('unsaved words');
  await page.waitForTimeout(400);
  const all = await labels();
  const mine = all.find(t => t.includes('Light Code'));
  ok(mine, `no taskbar button for Light Code: ${JSON.stringify(all)}`);
  ok((mine.match(/\*/g) ?? []).length === 1, `taskbar shows ${JSON.stringify(mine)}`);
  const title = await page.locator('.win', { has: page.locator('.npp') }).last().locator('.win-title-text').innerText();
  ok(!title.includes('*'), `the window title carries its own star: ${JSON.stringify(title)}`);
  await closeAll();
});

await step('NOTES-NEW-1: Photo Editor with an unsaved change shows one star on the taskbar, not two', async () => {
  await closeAll();
  await startApp('Photo Editor');
  const win = page.locator('.win', { hasText: 'Photo Editor' }).last();
  await win.waitFor({ timeout: 15000 });
  await page.waitForTimeout(800);
  const stage = win.locator('canvas').first();
  const box = await stage.boundingBox();
  ok(box, 'no canvas');
  // A brush stroke across the picture (B is the brush).
  await win.locator('.pe-stage').focus().catch(() => stage.click());
  await page.keyboard.press('b');
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const all = await labels();
  const mine = all.find(t => t.includes('Photo Editor'));
  ok(mine, `no taskbar button for Photo Editor: ${JSON.stringify(all)}`);
  ok((mine.match(/\*/g) ?? []).length === 1, `taskbar shows ${JSON.stringify(mine)}`);
  await closeAll();
});

await step('MED4-P2-3: a built-in library work keeps its place in the person\'s files, not in this browser', async () => {
  await closeAll();
  await startApp('Reader');
  const F = page.frameLocator('.reader-app-frame').last();
  await F.locator('.r-tile').first().waitFor({ timeout: 20000 });
  await F.locator('.r-tile', { hasText: 'Sherlock' }).click();
  const first = F.locator('.r-tile-book').first();
  await first.waitFor();
  const workTitle = (await first.locator('.r-tile-title').innerText()).trim();
  await first.click();
  await F.locator('.r-count', { hasText: /^Page 1 of \d+/ }).waitFor({ timeout: 20000 });
  await F.locator('.r-chapter:visible').nth(1).click();
  await F.locator('.r-count', { hasText: /^Page 1 of \d+/ }).waitFor({ timeout: 15000 });
  await F.locator('.r-flow').focus();
  await page.keyboard.press('ArrowRight');
  let places = null;
  for (let i = 0; i < 40 && !/"lib-/.test(places ?? ''); i++) {
    await page.waitForTimeout(250);
    places = await readText('/System/reader-places.json');
  }
  ok(/"lib-[a-z0-9-]+":\{"chapter":1/.test((places ?? '').replace(/\s/g, '')), `places file: ${places}`);
  const frame = page.frames().find(x => x.url().includes('/reader/index.html'));
  const kept = await frame.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('reader:') && k !== 'reader:size'));
  ok(kept.length === 0, `kept in this browser: ${JSON.stringify(kept)}`);
  // Back to the collection: the tile shows the place, read from the person's files.
  await closeAll();
  await startApp('Reader');
  await F.locator('.r-tile').first().waitFor({ timeout: 20000 });
  await F.locator('.r-tile', { hasText: 'Sherlock' }).click();
  const tile = F.locator('.r-tile-book', { hasText: workTitle }).first();
  await tile.locator('.r-tile-go.is-started').waitFor({ timeout: 10000 });
  ok(/Continue: 2 of/.test(await tile.locator('.r-tile-go').innerText()), await tile.locator('.r-tile-go').innerText());
  await closeAll();
}, 120000);

await step('no uncaught page errors', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  failed: ' + f);
await browser.close().catch(() => {});
process.exit(failures.length ? 1 : 0);
