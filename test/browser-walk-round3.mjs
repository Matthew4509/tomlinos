// Faults from the app walk (26 Dec 2026, Store, Application manager, Archive Opener, Player and Reader), third round
// of fixes, that only show in a real Chrome: each step is named by its fault ID and failed before its fix. Needs the dev
// server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-walk-round3.mjs [http://127.0.0.1:3720] [screenshot folder]
// ONLY=<words> runs just the steps whose names hold them (and the set-up). Every request not to the server is refused.
import { chromium } from 'playwright-core';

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
/** Opens /<folder>/<name> by double-clicking it in File Explorer (which is closed after); returns nothing. */
async function openInExplorer(folder, name) {
  await page.keyboard.press('Control+Alt+e');
  await item(folder).waitFor({ timeout: 15000 });
  await item(folder).dblclick();
  await item(name).waitFor({ timeout: 15000 });
  await item(name).dblclick();
  await page.waitForTimeout(300);
  await ew().locator('.win-close').click().catch(() => {});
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

// ---- (new steps go above this line) ----

await closeAll();
await browser.close();
if (problems.length) console.log('page errors:\n  ' + problems.join('\n  '));
if (blocked.length) console.log('refused requests: ' + [...new Set(blocked)].join(', '));
console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  - ' + f);
process.exit(failures.length || blocked.length ? 1 : 0);
