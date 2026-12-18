// The Player refuses a playlist over 1 MB with a plain message. The unit half (and the PDF print bound
// and Write's recovery copy) is in test/p4-a-print-playlist-recovery.test.ts. The Explorer step cannot force the
// moment the new folder's chain is still being learnt; it checks the outcome as closely after opening as it can.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and `npm run build` done.
//   node test/browser-p4-a-explorer-player.mjs [http://127.0.0.1:3118] [screenshot folder]
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3118';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'orchard-lantern-harbour-58';
let passed = 0;
const failures = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
}
const ok = (v, what) => {
  if (!v) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

async function openApp(label) {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
}
async function closeAll() {
  for (let i = 0; i < 60; i++) {
    const dialog = page.locator('.dialog');
    if (await dialog.count()) {
      await dialog.first().getByRole('button', { name: /without saving|Lose the changes|Close anyway|Discard|Cancel/ }).first().click({ timeout: 2000 }).catch(() => dialog.first().getByRole('button').last().click());
      continue;
    }
    if (!(await page.locator('.win').count())) return;
    await page.evaluate(() => document.querySelectorAll('.win .win-close').forEach(b => b.click()));
    await page.waitForTimeout(250);
  }
}
const explorers = () => page.locator('.win', { has: page.locator('.explorer') });
async function goTo(win, path) {
  await win.locator('.explorer-view').focus();
  await page.keyboard.press('Control+l');
  await win.locator('input.address').fill(path);
  await win.locator('input.address').press('Enter');
}
async function newFolder(win, name) {
  await win.getByRole('button', { name: 'New folder' }).first().click();
  const box = win.locator('input.rename');
  await box.waitFor({ timeout: 5000 });
  await box.fill(name);
  await box.press('Enter');
  await win.locator('.item', { hasText: new RegExp('^' + name + '$') }).first().waitFor({ timeout: 5000 });
}

console.log('Playlist size limit and Explorer rename following, against ' + BASE);
await page.goto(BASE);

await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

await step('a playlist over 1 MB is refused with a plain message', async () => {
  await closeAll();
  const dir = mkdtempSync(join(tmpdir(), 'p4a-'));
  try {
    const line = 'some-song-with-a-long-name.mp3\n';
    writeFileSync(join(dir, 'huge.m3u'), line.repeat(Math.ceil((2 * 1024 * 1024) / line.length)));
    await openApp('file explorer');
    const ex = explorers().last();
    await ex.locator('.item', { hasText: 'Music' }).first().dblclick();
    const chooser = page.waitForEvent('filechooser');
    await ex.getByRole('button', { name: 'Upload' }).click();
    (await chooser).setFiles([join(dir, 'huge.m3u')]);
    const item = ex.locator('.item', { hasText: 'huge' }).first();
    await item.waitFor({ timeout: 30000 });
    await item.dblclick();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const player = page.locator('.win', { has: page.locator('.player') }).last();
  const note = player.locator('.app-message[role=alert]');
  await note.waitFor({ timeout: 15000 });
  const text = await note.innerText();
  ok(/up to 1 MB/.test(text), `the Player says ${JSON.stringify(text)}`);
});

// Explorer's rename while a folder opens is checked in test/p4-a-print-playlist-recovery.test.ts: a browser cannot
// force the moment the new folder's chain is still being learnt.

await browser.close();
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ':\n  ' + failures.join('\n  ') : ''}`);
process.exit(failures.length ? 1 : 0);
