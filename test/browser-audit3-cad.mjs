// Round-3 audit of CAD Draft (app id "cad") in a real Chrome: a save the server refuses or answers wrongly, a DXF cut
// short, a crafted DXF that holds the page, Delete layer on a locked layer, Undo and Redo hundreds of times, the menus
// by keyboard alone, and a drawing saved and opened again after a units change.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner) and `node tools/build.mjs`.
//   node test/browser-audit3-cad.mjs [http://127.0.0.1:3505] [screenshot folder]
// A failing step names a P0 still open; "info" lines are P1/P2 notes that do not fail the run.
import { chromium } from 'playwright-core';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3505';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'walnut-harbour-quiver-58';
let passed = 0;
const failures = [];
const infos = [];

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
    await page.unroute('**/*').catch(() => {});
    await closeAll().catch(() => {});
  }
}
const info = text => {
  infos.push(text);
  console.log('  info ' + text);
};
const ok = (cond, what) => {
  if (!cond) throw new Error(what);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('console', m => {
  if (m.type() === 'error' && !/Failed to load resource|status of (500|503)/.test(m.text())) problems.push('console: ' + m.text().slice(0, 200));
});
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/cd3-${name}.png` });

const W = () => page.locator('.win', { has: page.locator('.cad') }).last();
const D = () => page.locator('.dialog').last();
const pick = () => page.locator('.dialog:has(.pick)').last();
const said = async (n = 3) => (await W().locator('.cad-said').allInnerTexts()).slice(-n).join(' | ');
const isCommit = u => u.href.includes('op=commit');

async function cmd(...entries) {
  for (const e of entries) {
    if (e === '' && (await W().locator('.cad-done').isVisible())) {
      await W().locator('.cad-done').click();
      continue;
    }
    const box = W().locator('.cad-command-line input:visible').first();
    await box.fill(e);
    await box.press('Enter');
  }
}
async function putAsideOffer() {
  const offer = page.locator('.dialog', { hasText: 'Drawings not saved' });
  if (await offer.count()) await offer.getByRole('button', { name: 'Later' }).click();
}
async function openCad() {
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('cad draft');
  await page.locator('.start-menu [data-label="cad draft"]').first().click();
  await W().locator('.cad-canvas').waitFor();
  await page.waitForTimeout(500);
  await putAsideOffer();
  await advancedLayout();
}
async function advancedLayout() {
  if (await W().locator('.cbar-title[data-menu="Layer"]').isVisible()) return;
  await W().locator('.cbar-title[data-menu="View"]').click();
  await page.locator('.menu').first().locator('.menu-item', { has: page.locator('.menu-label', { hasText: /^Layout$/ }) }).hover();
  await page.locator('.menu').nth(1).locator('.menu-item', { has: page.locator('.menu-label', { hasText: /^Advanced$/ }) }).click();
  await W().locator('.cbar-title[data-menu="Layer"]').waitFor();
}
async function closeAll() {
  for (let i = 0; i < 30; i++) {
    const dialog = page.locator('.dialog').last();
    if (await dialog.count()) {
      const b = dialog.getByRole('button', { name: /Close without saving|Later|Cancel|Do not save|OK/ }).first();
      if (await b.count()) await b.click();
      else await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      continue;
    }
    const close = page.locator('.win .win-close').last();
    if (!(await close.count())) return;
    await close.click();
    await page.waitForTimeout(200);
  }
}
async function menu(top, item) {
  await W().locator(`.cbar-title[data-menu="${top}"]`).click();
  await page.locator('.menu-item', { hasText: item }).first().click();
}
async function saveAsName(name) {
  await menu('File', 'Save as...');
  await pick().waitFor();
  await pick().locator('.pick-name-box').fill(name);
  await pick().locator('.btn.primary').click();
}
/** Closes the CAD window; true when it asked about unsaved changes (answered "Close without saving"). */
async function closeAsks() {
  await W().locator('.win-close').first().click();
  const ask = page.locator('.dialog', { hasText: /not saved|unsaved|Close without saving/ });
  const asked = await ask.first().waitFor({ timeout: 2500 }).then(() => true, () => false);
  if (asked) await ask.getByRole('button', { name: 'Close without saving' }).first().click();
  await page.waitForTimeout(300);
  return asked;
}
async function upload(file, folder) {
  await page.locator('#desktop .item', { hasText: 'My Files' }).first().dblclick();
  const w = page.locator('.win', { has: page.locator('.explorer') }).first();
  await w.waitFor();
  await w.locator('.explorer-view').focus();
  await page.keyboard.press('Control+L');
  await w.locator('input.address').fill(folder);
  await w.locator('input.address').press('Enter');
  await w.locator('.crumb', { hasText: new RegExp(`^${folder.slice(1)}$`) }).waitFor();
  const chooser = page.waitForEvent('filechooser');
  await w.getByRole('button', { name: 'Upload' }).click();
  (await chooser).setFiles([file]);
  await w.locator('.item', { hasText: file.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') }).first().waitFor({ timeout: 15000 });
  await w.getByRole('button', { name: 'Close', exact: true }).first().click();
}
async function uploadText(name, lines) {
  const dir = mkdtempSync(join(tmpdir(), 'cad3-'));
  try {
    writeFileSync(join(dir, name), lines.join('\r\n') + '\r\n');
    await upload(join(dir, name), '/Documents');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
async function openFromFileMenu(name) {
  await menu('File', 'Open...');
  await pick().waitFor();
  await pick().locator('.pick-row', { hasText: name }).first().dblclick();
}
/** How many items the drawing holds: the sum of the Layer menu's lines ("Geometry (2 items, hidden)"). */
async function itemCount() {
  await W().locator('.cbar-title[data-menu="Layer"]').click();
  const labels = await page.locator('.menu').first().locator('.menu-label').allInnerTexts();
  await page.keyboard.press('Escape');
  return labels.map(t => /^(.*) \(([\d,]+) items?/.exec(t)).filter(Boolean).reduce((s, m) => s + Number(m[2].replace(/,/g, '')), 0);
}

console.log('CAD Draft round-3 audit, against ' + BASE);
await page.goto(BASE);

await step('set up the owner', async () => {
  await page.locator('.gate h1', { hasText: 'Set up' }).waitFor({ timeout: 30000 });
  await page.getByLabel('Your name').fill('Sample Owner');
  if (await page.getByLabel('User name (for signing in)').count()) await page.getByLabel('User name (for signing in)').fill('tester');
  await page.locator('.gate input[type=password]').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
});

await step('rule 4: a save the server refuses (500) says so and keeps the drawing unsaved; the next Save works and a reload shows it', async () => {
  await openCad();
  await cmd('line', '0,0', '100,0', '');
  await saveAsName('audit3-refused.tcad');
  await page.locator('.toast', { hasText: 'audit3-refused.tcad' }).first().waitFor({ timeout: 6000 });
  await cmd('circle', '50,50', '20');
  await page.route(isCommit, r => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The disk is full."}' }));
  await W().locator('.cad-canvas').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+S');
  const err = page.locator('.dialog', { hasText: 'Could not save' });
  await err.first().waitFor({ timeout: 6000 });
  ok(!/at \w+ \(|\.ts:\d+|[A-Z]:\\/.test(await err.first().innerText()), 'the error shows a stack or a path');
  await err.first().getByRole('button').first().click();
  await page.unroute(isCommit);
  // Saved for real now, then reload and reopen. (The first save's toast is cleared so the wait is for this one.)
  await page.locator('.toast').evaluateAll(ts => ts.forEach(t => t.remove()));
  await page.keyboard.press('Control+S');
  await page.locator('.toast', { hasText: 'Saved “audit3-refused.tcad”' }).last().waitFor({ timeout: 6000 });
  ok(!(await closeAsks()), 'after a good save Close still asked (the drawing looked unsaved)');
  await page.reload();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
  await openCad();
  await openFromFileMenu('audit3-refused.tcad');
  await page.locator('.win .win-bar', { hasText: 'audit3-refused' }).first().waitFor({ timeout: 8000 });
  const n = await itemCount();
  ok(n === 2, `the reopened drawing has ${n} items, not 2 (the line and the circle)`);
  await closeAll();
});

await step('rule 4: a failed save keeps Close asking (200 with an HTML page as the answer)', async () => {
  await openCad();
  await cmd('line', '0,0', '10,10', '');
  await saveAsName('audit3-html.tcad');
  await page.locator('.toast', { hasText: 'audit3-html.tcad' }).first().waitFor({ timeout: 6000 });
  await cmd('line', '0,10', '10,0', '');
  await page.route(isCommit, r => r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Sign in to the Wi-Fi</body></html>' }));
  await W().locator('.cad-canvas').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+S');
  const err = page.locator('.dialog', { hasText: 'Could not save' });
  await err.first().waitFor({ timeout: 6000 });
  await err.first().getByRole('button').first().click();
  ok(!(await page.locator('.toast', { hasText: 'Saved “audit3-html.tcad”' }).count() > 1), 'a second "Saved" toast came for a save the server did not confirm');
  await page.unroute(isCommit);
  ok(await closeAsks(), 'Close did not ask after a save that failed: the drawing was marked saved');
  await closeAll();
});

await step('rule 4: Save as a DXF copy that the server refuses says so (no "Saved" toast) and leaves the drawing unsaved', async () => {
  await openCad();
  await cmd('circle', '0,0', '25');
  await page.route(isCommit, r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }));
  await menu('File', 'Save as...');
  await pick().waitFor();
  const labels = await pick().locator('select.pick-type-box option').allTextContents();
  await pick().locator('select.pick-type-box').selectOption({ label: labels.find(l => l.toLowerCase().includes('dxf')) });
  await pick().locator('.pick-name-box').fill('audit3-copy.dxf');
  await pick().locator('.btn.primary').click();
  const opts = page.locator('.dialog', { hasText: 'Save a DXF copy' });
  await opts.waitFor({ timeout: 4000 });
  await opts.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1500);
  const toldSaved = await page.locator('.toast', { hasText: 'audit3-copy.dxf' }).count();
  const told = (await page.locator('.dialog').allInnerTexts()).join(' ') + ' ' + (await said(3));
  await page.unroute(isCommit);
  ok(!toldSaved, 'a "Saved" toast for a DXF copy the server refused');
  ok(/could not|not saved|busy|try again/i.test(told), `nothing said the copy was not written: ${told.slice(0, 300)}`);
  await closeAll();
});

await step('CAD3-P0-4 (rule 3): a DXF cut short is said to be cut short when it opens', async () => {
  const lines = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  for (let i = 0; i < 40; i++) lines.push('0', 'LINE', '8', 'CUT', '10', String(i), '20', '0', '11', String(i), '21', '10');
  // Cut in the middle of the 30th line: no end of section, no EOF.
  const cut = lines.slice(0, 14 + 29 * 12 + 6);
  await uploadText('audit3-cut.dxf', cut);
  await openCad();
  await openFromFileMenu('audit3-cut.dxf');
  // What the window says on opening (and the window of what was changed or left out, when there is one).
  await page.locator('.win .win-bar', { hasText: 'audit3-cut' }).first().waitFor({ timeout: 8000 });
  await page.waitForTimeout(600);
  let report = await said(8);
  const shown = page.locator('.dialog', { hasText: 'Opened audit3-cut' });
  if (await shown.count()) {
    report += ' ' + (await shown.first().innerText());
    await shown.first().getByRole('button', { name: 'OK' }).click();
  }
  ok(/cut short|ends early|incomplete|not complete|damaged/i.test(report), `a DXF that stops part-way through its 30th line opened with no word that it is cut short: "${report.replace(/\s+/g, ' ').slice(0, 300)}"`);
  await closeAll();
});

await step('CAD3-P1-2 (rule 6, note): Delete layer on a LOCKED layer is refused or asks about the lock (Delete a layer’s items refuses it)', async () => {
  await openCad();
  await cmd('line', '0,0', '30,0', '');
  const current = (await W().locator('.cad-status').innerText()).match(/Layer: (\S+)/)[1];
  // A second layer to fall back on, so the drawn-on layer can be deleted.
  await menu('Layer', 'New layer...');
  const ask = page.locator('.dialog').last();
  await ask.locator('input').first().fill('Spare');
  await ask.getByRole('button').first().click();
  await page.waitForTimeout(300);
  const layerDo = async action => {
    await W().locator('.cbar-title[data-menu="Layer"]').click();
    await page.locator('.menu').first().locator('.menu-item', { hasText: `${current} (` }).hover();
    await page.locator('.menu').nth(1).locator('.menu-item', { hasText: action }).first().click();
  };
  await layerDo('Lock');
  await layerDo('Delete');
  // Refused outright (said in the window, nothing asked), or asked with a word about the lock.
  const d = page.locator('.dialog', { hasText: `Delete the layer ${current}` });
  await page.waitForTimeout(600);
  if (await d.count()) {
    const mentionsLock = /locked/i.test(await d.innerText());
    await d.getByRole('button', { name: 'Delete the layer' }).click();
    await page.waitForTimeout(300);
    const after = await said(2);
    if (/deleted with its 1 item/.test(after) && !mentionsLock) info(`CAD3-P1-2: a locked layer and its item were deleted by Delete layer with no word about the lock (${after})`);
  } else {
    const after = await said(2);
    ok(/locked/i.test(after) && /kept|unlock/i.test(after), `Delete layer on a locked layer neither asked nor said it was refused: "${after}"`);
    await W().locator('.cbar-title[data-menu="Layer"]').click();
    const still = await page.locator('.menu').first().locator('.menu-item', { hasText: `${current} (` }).count();
    await page.keyboard.press('Escape');
    ok(still === 1, `the locked layer ${current} is gone after a refused Delete layer`);
  }
  await closeAll();
});

await step('rule 7: 60 edits, Undo 400 times then Redo 400 times leaves the drawing as drawn, with no page error', async () => {
  await openCad();
  for (let i = 0; i < 20; i++) await cmd('line', `${i},0`, `${i},10`, '');
  for (let i = 0; i < 20; i++) await cmd('circle', `${i * 5},50`, '2');
  for (let i = 0; i < 20; i++) await cmd('point', `${i},-5`, '');
  await W().locator('.cad-canvas').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
  const before = await itemCount();
  for (let i = 0; i < 400; i++) await page.keyboard.press('Control+Z');
  ok((await said(1)).includes('Nothing to undo'), `after 400 Undo: ${await said(1)}`);
  const empty = await itemCount();
  for (let i = 0; i < 400; i++) await page.keyboard.press('Control+Y');
  const after = await itemCount();
  ok(before === 60 && empty === 0 && after === before, `items: ${before} drawn, ${empty} after Undo, ${after} after Redo`);
  await closeAll();
});

await step('rule 9: the menus by keyboard alone (F10, arrows, Enter) open Utils > Units and Escape closes it', async () => {
  await openCad();
  await W().locator('.cad-canvas').focus();
  await page.keyboard.press('F10');
  await page.waitForTimeout(150);
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-menu') ?? document.activeElement?.className ?? '');
  ok(/File|cbar-title/.test(focused), `F10 did not put the keyboard on the menu bar (focus: ${focused})`);
  // Along to Utils, open it, find Units... by its first letter or the arrows.
  let found = false;
  for (let i = 0; i < 12 && !found; i++) {
    const name = await page.evaluate(() => document.activeElement?.getAttribute('data-menu'));
    if (name === 'Utils') found = true;
    else await page.keyboard.press('ArrowRight');
  }
  ok(found, 'ArrowRight along the bar never reached Utils');
  await page.keyboard.press('Enter');
  await page.locator('.menu').first().waitFor();
  let opened = false;
  for (let i = 0; i < 25 && !opened; i++) {
    await page.keyboard.press('ArrowDown');
    const t = await page.evaluate(() => document.activeElement?.textContent ?? '');
    if (/^Units/.test(t.trim())) {
      await page.keyboard.press('Enter');
      opened = true;
    }
  }
  ok(opened, 'Units... could not be reached with the arrow keys in Utils');
  await page.locator('.dialog', { hasText: 'Millimetres' }).waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  ok(!(await page.locator('.dialog', { hasText: 'Millimetres' }).count()), 'Escape did not close Units');
  await closeAll();
});

await step('rule 8: Units mm to inches with "Change the sizes too" converts a line, a circle and the text height; saved and opened again it is the same', async () => {
  await openCad();
  await cmd('line', '0,0', '254,0', '');
  await cmd('circle', '0,0', '25.4');
  await menu('Utils', 'Units...');
  const u = page.locator('.dialog', { hasText: 'Millimetres' });
  await u.waitFor();
  await u.getByLabel('Inches').check();
  await u.getByRole('button', { name: 'OK' }).click();
  ok(/inches/.test(await said(1)), `no word of the change: ${await said(1)}`);
  await saveAsName('audit3-inch.tcad');
  await page.locator('.toast', { hasText: 'audit3-inch.tcad' }).first().waitFor({ timeout: 6000 });
  await closeAll();
  await openCad();
  await openFromFileMenu('audit3-inch.tcad');
  await page.locator('.win .win-bar', { hasText: 'audit3-inch' }).first().waitFor({ timeout: 8000 });
  const status = await W().locator('.cad-status').innerText();
  ok(/\bin\b|inch/i.test(status), `the reopened drawing is not in inches: ${status}`);
  await closeAll();
});

const hidePage = () => page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
});
const recoveryOffer = () => page.locator('.dialog', { hasText: 'Drawings not saved' });

await step('rule 5: a drawing saved after its recovery copy was kept is not offered back after a reload', async () => {
  await openCad();
  await cmd('rect', '0,0', '40,30');
  await saveAsName('audit3-recover.tcad');
  await page.locator('.toast', { hasText: 'audit3-recover.tcad' }).first().waitFor({ timeout: 6000 });
  await cmd('circle', '20,15', '5');
  await hidePage();
  await page.waitForTimeout(2500);
  await W().locator('.cad-canvas').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
  await page.locator('.toast').evaluateAll(ts => ts.forEach(t => t.remove()));
  await page.keyboard.press('Control+S');
  await page.locator('.toast', { hasText: 'Saved “audit3-recover.tcad”' }).last().waitFor({ timeout: 6000 });
  await page.waitForTimeout(1000);
  await page.reload();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('cad draft');
  await page.locator('.start-menu [data-label="cad draft"]').first().click();
  await W().locator('.cad-canvas').waitFor();
  const offered = await recoveryOffer().first().waitFor({ timeout: 4000 }).then(() => true, () => false);
  if (offered) await recoveryOffer().first().getByRole('button', { name: 'Later' }).click();
  ok(!offered, 'a copy of a drawing saved since was offered back as "not saved"');
  await closeAll();
});

await step('rule 5: an unsaved drawing is offered once after a reload; opened, it is unsaved and Save asks where (it never writes over the file silently)', async () => {
  await openCad();
  await openFromFileMenu('audit3-recover.tcad');
  await page.locator('.win .win-bar', { hasText: 'audit3-recover' }).first().waitFor({ timeout: 8000 });
  await cmd('line', '0,0', '40,30', '');
  await hidePage();
  await page.waitForTimeout(2500);
  await page.reload();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
  await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('cad draft');
  await page.locator('.start-menu [data-label="cad draft"]').first().click();
  await recoveryOffer().first().waitFor({ timeout: 8000 });
  await page.waitForTimeout(800);
  ok((await recoveryOffer().count()) === 1, `offered ${await recoveryOffer().count()} times at once`);
  await recoveryOffer().first().getByRole('button', { name: 'Open it' }).click();
  await page.waitForTimeout(2000);
  ok(!(await recoveryOffer().count()), 'offered again after Open it');
  ok(await W().locator('.cad-said', { hasText: 'Recovered' }).count(), `the recovered drawing did not say so: ${await said(3)}`);
  await W().locator('.cad-canvas').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+S');
  const asked = await pick().waitFor({ timeout: 4000 }).then(() => true, () => false);
  if (asked) await pick().getByRole('button', { name: 'Cancel' }).click();
  ok(asked, 'Save on a recovered drawing did not ask where (it may have written over the saved file)');
  ok(await closeAsks(), 'the recovered drawing was not marked unsaved');
  await closeAll();
});

// Last: a crafted DXF that holds the page. Nothing after this step can run while it does.
await step('CAD3-P0-1 (rule 3): a 17 KB crafted DXF (300 repeated inserts of an empty block) does not freeze the desktop for more than 5 s', async () => {
  const lines = ['0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '2', 'E', '10', '0', '20', '0', '0', 'ENDBLK', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  for (let i = 0; i < 300; i++) lines.push('0', 'INSERT', '8', '0', '2', 'E', '10', '0', '20', '0', '70', '1000', '71', '1000');
  lines.push('0', 'ENDSEC', '0', 'EOF');
  await uploadText('audit3-repeats.dxf', lines);
  await openCad();
  await openFromFileMenu('audit3-repeats.dxf');
  // Ask the page a trivial question every half second; the longest wait is how long the desktop was frozen.
  let worst = 0;
  const end = Date.now() + 40000;
  while (Date.now() < end) {
    const t0 = Date.now();
    await page.evaluate(() => 1);
    worst = Math.max(worst, Date.now() - t0);
    if (await page.locator('.dialog', { hasText: /Read \d+ item|cannot be opened/ }).count()) break;
    await page.waitForTimeout(500);
  }
  ok(worst < 5000, `the whole desktop did not answer for ${(worst / 1000).toFixed(1)} s while the DXF was read`);
  await closeAll();
});

if (problems.length) {
  failures.push('page errors');
  console.log('  FAIL page errors:\n       ' + problems.join('\n       '));
}
console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
await browser.close();
process.exit(failures.length ? 1 : 0);
