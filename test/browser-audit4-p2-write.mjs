// Write in a real headless Chrome: Save (Ctrl+S) on a document with no changes since its last save sends nothing to
// the server, and the next change is saved as before.
// Needs the dev server on a FRESH, EMPTY data folder:  node test/browser-audit4-p2-write.mjs http://127.0.0.1:<port>
import { chromium } from 'playwright-core';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3603';
const SHOTS = process.argv[3] ?? null;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// A stand-in owner password, made for this run only.
const PASS = 'pw-' + randomBytes(12).toString('hex');
let passed = 0;
const failures = [];
const infos = [];
const blocked = [];
const within = (fn, ms = 60000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
const ok = (c, what) => { if (!c) throw new Error(what); };
const ONLY = process.env.WRITE_P2_ONLY ? new RegExp(process.env.WRITE_P2_ONLY) : null;
async function run(kind, name, fn) {
  if (ONLY && !ONLY.test(name) && !/owner|redirect/.test(name)) return;
  try { await within(fn); passed++; console.log('  ok   ' + name); }
  catch (e) {
    (kind === 'step' ? failures : infos).push(name);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/write-p2-${kind}-${failures.length + infos.length}.png` }).catch(() => {});
    console.log(`  ${kind === 'step' ? 'FAIL' : 'info'} ${name}\n       ${String(e.message).split('\n')[0].slice(0, 500)}`);
  }
  await closeAll().catch(() => {});
}
const step = (n, f) => run('step', n, f);
const note = (n, f) => run('note', n, f);

const PROFILE = (process.env.WRITE_P2_PROFILE ?? join(process.env.TEMP ?? '.', 'tomlinos-p2-docs/write-p2-profile')) + '-' + Date.now();
const context = await chromium.launchPersistentContext(PROFILE, { executablePath: CHROME, headless: true, viewport: { width: 1280, height: 800 } });
const browser = { close: () => context.close() };
await context.route('**/*', r => {
  const u = new URL(r.request().url());
  if (u.hostname === '127.0.0.1') return r.continue();
  blocked.push(u.origin);
  return r.abort();
});
let page = context.pages()[0] ?? (await context.newPage());
const problems = [];
const watch = p => {
  p.on('pageerror', e => problems.push('pageerror: ' + e.message));
  // A reload with unsaved work raises the page's "leave site?" (beforeunload): leave, as a person reloading would.
  p.on('dialog', d => { if (d.type() === 'beforeunload') return d.accept(); problems.push('native dialog: ' + d.type() + ' ' + d.message()); d.dismiss(); });
};
watch(page);

const W = () => page.locator('.win', { has: page.locator('.write') }).last();
const D = () => page.locator('.dialog').last();
const docEl = () => W().locator('.wp-doc');
const wait = ms => page.waitForTimeout(ms);
async function closeAll() {
  for (let i = 0; i < 30; i++) {
    const d = page.locator('.dialog').last();
    if (await d.count()) {
      const b = d.getByRole('button', { name: /Close without saving|Don.t save|Do not save|Cancel|OK|Not now|Later/ }).first();
      if (await b.count()) await b.click().catch(() => {}); else await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      continue;
    }
    const close = page.locator('.win .win-close').last();
    if (!(await close.count())) return;
    await close.click().catch(() => {});
    await page.waitForTimeout(200);
  }
}
async function newDoc() {
  if (!(await page.locator('.start-filter').isVisible().catch(() => false))) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('write');
  await page.locator('.start-menu [data-label="write"]').first().click();
  await docEl().waitFor();
  await page.waitForFunction(() => ![...document.querySelectorAll('.write .wp-doc')].some(d => d.getAttribute('aria-busy') === 'true'));
  await docEl().click();
}
async function saveAs(name) {
  await docEl().focus();
  await page.keyboard.press('Control+Shift+S');
  await D().locator('input[aria-label="File name"]').fill(name);
  await D().getByRole('button', { name: 'Save' }).click();
}
const toastSeen = async (re, ms = 8000) => page.waitForFunction(s => [...document.querySelectorAll('.toast')].some(t => new RegExp(s).test(t.textContent)), re.source, { timeout: ms }).then(() => true, () => false);
const dialogText = async () => (await page.locator('.dialog').count()) ? (await D().innerText().catch(() => '')).replace(/\s+/g, ' ') : '';

console.log('Write Save with no changes, against ' + BASE);
await page.goto(BASE);
await step('set up the owner (fresh data folder)', async () => {
  await page.waitForTimeout(2000);
  if (await page.getByText('Log in for more').count()) await page.getByText('Log in for more').first().click();
  await page.locator('.gate input[type=password]').first().waitFor({ timeout: 30000 });
  if (!(await page.locator('.gate h1', { hasText: 'Set up' }).count())) {
    // Owner made by an earlier run on this data folder: sign in instead.
    await page.locator('.gate input:not([type=password]):not([type=checkbox])').first().fill('tester');
    await page.locator('.gate input[type=password]').first().fill(PASS);
    await page.locator('.gate-go').click();
    await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
    return;
  }
  await page.getByLabel('Your name').fill('Sample Owner');
  if (await page.getByLabel('User name (for signing in)').count()) await page.getByLabel('User name (for signing in)').fill('tester');
  await page.locator('.gate input[type=password]').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
});



await step('WRI4-P2-3 (browser): Ctrl+S on an unchanged document sends no save; a change after it is saved', async () => {
  await newDoc();
  await page.keyboard.type('unchanged save probe');
  await saveAs(`same-${Date.now() % 100000}.docx`);
  ok(await toastSeen(/Saved/), 'the first save was not reported saved');
  await wait(1000);
  let commits = 0;
  const count = r => { if (/store\.php\?op=commit/.test(r.url())) commits++; };
  page.on('request', count);
  try {
    await docEl().click();
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Control+s');
      await wait(150);
    }
    await wait(1500);
    ok(commits === 0, `ten Ctrl+S on an unchanged document sent ${commits} saves`);
    ok(!(await page.locator('.dialog').count()), `a box came up: ${await dialogText()}`);
    ok(await toastSeen(/No changes to save/), 'nothing said that there was nothing to save');
    await page.keyboard.press('End');
    await page.keyboard.type(' more');
    await page.keyboard.press('Control+s');
    await wait(2000);
    ok(commits >= 1, 'the change after it was not saved');
    ok(await toastSeen(/Saved/), 'the change was not reported saved');
  } finally {
    page.off('request', count);
  }
});

console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
if (failures.length) console.log('FAILED: ' + failures.join(' | '));
if (infos.length) console.log('INFO: ' + infos.join(' | '));
console.log('page problems: ' + JSON.stringify([...new Set(problems)].slice(0, 10)));
console.log('not reached (blocked, not 127.0.0.1): ' + JSON.stringify([...new Set(blocked)]));
await browser.close();
process.exit(failures.length ? 1 : 0);
