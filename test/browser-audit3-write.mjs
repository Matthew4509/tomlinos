// Round-3 audit of Write (unit WRI3) in a real Chrome: a save the server refuses or does not confirm keeps the window
// unsaved and says so; a slow save and a close; files from WordPad and LibreOffice show what those programs show;
// crafted Word files with absurd sizes never stop the page; the smallest window still types and saves; script in
// pasted or opened content never runs; undo after table edits never corrupts. A P0 step fails now and passes once
// fixed; a P1 step prints an "info" line.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and the build done.
//   node test/browser-audit3-write.mjs [http://127.0.0.1:3502]
import { chromium } from 'playwright-core';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipDeflate } from '../src/core/zip.ts';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3502';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'audit-three-write-passphrase-41';
let passed = 0;
const failures = [];
const infos = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true, locale: 'en-GB' });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const problems = [];
page.on('console', m => m.type() === 'error' && problems.push('console: ' + m.text()));
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('dialog', d => d.accept().catch(() => {}));
const dir = mkdtempSync(join(tmpdir(), 'tomlinos-audit3-write-'));
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
    await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    await Promise.race([(async () => {
      for (let i = 0; i < 3 && (await page.locator('.dialog').count().catch(() => 0)); i++) await page.keyboard.press('Escape').catch(() => {});
    })(), new Promise(r => setTimeout(r, 8000))]);
  }
}
const info = (id, text) => {
  infos.push(id);
  console.log(`  info ${id}: ${text}`);
};
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const enc = new TextEncoder();
const openApp = async label => {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label}"]`).first().click();
};
const W = () => page.locator('.win', { has: page.locator('.write') }).last();
const D = () => page.locator('.dialog').last();
const doc = () => W().locator('.wp-doc');
const toast = text => page.locator('.toast', { hasText: text }).last().waitFor({ timeout: 15000 });
const clearToasts = () => page.locator('.toast').evaluateAll(ts => ts.forEach(t => t.remove())).catch(() => {});
const appears = (loc, ms = 3000) => loc.waitFor({ timeout: ms }).then(() => true, () => false);
async function reset() {
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  await page.reload();
  await page.locator('.start-btn').waitFor({ timeout: 20000 });
}
async function startWrite() {
  await openApp('write');
  const offer = page.locator('.dialog', { hasText: 'not saved' });
  await doc().waitFor({ timeout: 20000 });
  if (await appears(offer, 1500)) {
    await offer.getByRole('button', { name: /^Delete/ }).click();
    await offer.waitFor({ state: 'detached' }).catch(() => {});
  }
}
const newDoc = async () => {
  await reset();
  await startWrite();
  await W().locator('.wp-furniture').waitFor({ state: 'attached' });
  await doc().click();
};
async function saveAs(name) {
  await doc().focus();
  await page.keyboard.press('Control+Shift+S');
  await D().locator('input[aria-label="File name"]').fill(name);
  await D().getByRole('button', { name: 'Save' }).click();
}
async function fileMenu(item) {
  const classic = W().locator('.cbar-title[data-menu="File"]');
  if (await classic.count()) await classic.click();
  else await W().getByRole('button', { name: 'File' }).click();
  await page.locator('.menu').getByText(item, { exact: true }).click();
}
/** The taskbar's label for the Write window: "name *" while it has unsaved changes. */
const taskLabel = () => page.locator('.task-label').evaluateAll(els => els.map(e => e.textContent));
const unsavedMark = async () => (await taskLabel()).some(t => t.trim().endsWith('*'));
/** A file from this computer, through Write's own File > Open a Word file from your computer (copied into Documents). */
async function bring(path) {
  await startWrite();
  const chooser = page.waitForEvent('filechooser');
  await fileMenu('Open a Word file from your computer...');
  (await chooser).setFiles(path);
}
const docxOf = body => zipDeflate([
  { name: '[Content_Types].xml', data: enc.encode('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'), modified: 0 },
  { name: '_rels/.rels', data: enc.encode('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'), modified: 0 },
  { name: 'word/document.xml', data: enc.encode(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`), modified: 0 },
]);
const ODT_NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const odtOf = (body, auto = '') => zipDeflate([
  { name: 'mimetype', data: enc.encode('application/vnd.oasis.opendocument.text'), modified: 0 },
  { name: 'content.xml', data: enc.encode(`<?xml version="1.0"?><office:document-content ${ODT_NS}><office:automatic-styles>${auto}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`), modified: 0 },
]);
const opened = name => page.waitForFunction(n => [...document.querySelectorAll('.win')].some(w => w.textContent.includes(n) && w.querySelector('.wp-doc')), name, { timeout: 20000 });
/** Answers (with Escape) the "could not show some parts" box a file may bring. */
const quiet = async () => {
  for (let i = 0; i < 3 && (await appears(page.locator('.dialog'), 800)); i++) await page.keyboard.press('Escape');
};
/** Reopens a file of Documents in a fresh page (no window left on it, so what shows is what is on disk) and gives its text. */
async function reopenText(name) {
  await reset();
  await startWrite();
  await fileMenu('Open...');
  await D().locator('.pick-row', { hasText: name }).first().dblclick();
  await opened(name);
  await quiet();
  return W().locator('.wp-doc').innerText();
}

await page.goto(BASE);
await step('set up a fresh desktop', async () => {
  await page.locator('.gate h1', { hasText: 'Set up this desktop' }).waitFor({ timeout: 20000 });
  await page.getByLabel('Your name').fill('Audit Tester');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
});

await step('WRI3 rule 6a: a save the server refuses (500) says so and keeps the window marked unsaved; Save again works', async () => {
  await newDoc();
  await page.keyboard.type('first words');
  await saveAs('refused-save');
  await toast('Saved “refused-save.docx”');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' second words');
  await page.waitForFunction(() => [...document.querySelectorAll('.task-label')].some(t => t.textContent.trim().endsWith('*')));
  await page.route('**/*op=commit*', r => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Disk full (stand-in).' }) }));
  await page.keyboard.press('Control+S');
  await D().getByText('Could not save').waitFor();
  ok(/Disk full/.test(await D().innerText()), 'the server\'s reason is shown');
  await page.keyboard.press('Escape');
  ok(await unsavedMark(), 'still marked unsaved after the refused save: ' + JSON.stringify(await taskLabel()));
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await clearToasts();
  await doc().focus();
  await page.keyboard.press('Control+S');
  await toast('Saved “refused-save.docx”');
  ok(!(await unsavedMark()), 'saved after the retry');
  const text = await reopenText('refused-save.docx');
  ok(text.includes('first words second words'), 'the retry wrote it all: ' + text);
});

await step('WRI3 rule 6b: a save answered 200 with an HTML page (a proxy sign-in page) is not taken as saved', async () => {
  await newDoc();
  await page.keyboard.type('proxy words');
  await saveAs('proxy-save');
  await toast('Saved “proxy-save.docx”');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' more');
  await page.route('**/*op=commit*', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Sign in to the Wi-Fi</body></html>' }));
  await page.keyboard.press('Control+S');
  await D().getByText('Could not save').waitFor();
  await page.keyboard.press('Escape');
  ok(await unsavedMark(), 'still marked unsaved');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

await step('WRI3 rule 6c: the connection drops during a save: it says so, stays unsaved, and the file on disk is the old one whole', async () => {
  await newDoc();
  await page.keyboard.type('old version');
  await saveAs('dropped-save');
  await toast('Saved “dropped-save.docx”');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' new version');
  await page.route('**/*op=commit*', r => r.abort('connectionreset'));
  await page.keyboard.press('Control+S');
  await D().getByText('Could not save').waitFor();
  await page.keyboard.press('Escape');
  ok(await unsavedMark(), 'still marked unsaved');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const text = await reopenText('dropped-save.docx');
  eq(text.trim(), 'old version', 'the file on disk');
});

await step('WRI3 rule 5/6d: closing while a slow save is on its way asks or waits; the save lands whole', async () => {
  await newDoc();
  await page.keyboard.type('slow one');
  await saveAs('slow-save');
  await toast('Saved “slow-save.docx”');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' plus slow words');
  let release;
  const held = new Promise(r => (release = r));
  await page.route('**/*op=commit*', async r => {
    await held;
    await r.continue();
  });
  await page.keyboard.press('Control+S');
  await page.waitForTimeout(300);
  await W().getByRole('button', { name: 'Close', exact: true }).first().click();
  const asked = await appears(D().getByRole('button', { name: 'Close without saving' }), 2000);
  if (asked) {
    // Save in the close box: queued behind the first.
    const save = D().getByRole('button', { name: /^Save/ });
    if (await save.count()) await save.first().click();
    else await D().getByRole('button', { name: 'Close without saving' }).click();
  }
  release();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.waitForFunction(() => ![...document.querySelectorAll('.win')].some(w => w.textContent.includes('slow-save.docx') && w.querySelector('.wp-doc')), null, { timeout: 15000 }).catch(() => {});
  if (await page.locator('.dialog', { hasText: 'Changed somewhere else' }).count()) throw new Error('its own first save was called "changed somewhere else"');
  await startWrite();
  const text = await reopenText('slow-save.docx');
  ok(text.includes('slow one plus slow words'), 'the slow save landed: ' + text);
});

await step('WRI3-P0-1: a WordPad file with Russian and Greek (a font with its own character set) shows those letters, not accented Latin', async () => {
  const rtf = "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fnil\\fcharset0 Calibri;}{\\f1\\fnil\\fcharset204 Calibri;}{\\f2\\fnil\\fcharset161 Calibri;}}\\f1\\'cf\\'f0\\'e8\\'e2\\'e5\\'f2\\f0  and \\f2\\'e1\\'e2\\'e3\\par}";
  writeFileSync(join(dir, 'wordpad-ru.rtf'), rtf);
  await reset();
  await bring(join(dir, 'wordpad-ru.rtf'));
  await opened('wordpad-ru');
  await quiet();
  const text = await doc().innerText();
  ok(text.includes('Привет') && text.includes('αβγ'), 'WordPad shows Привет and αβγ; Write shows: ' + text.trim());
});

await step('WRI3-P0-2: a LibreOffice list that carries on after a paragraph (and one that starts at 5) shows the numbers LibreOffice shows', async () => {
  const LS = '<text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/></text:list-style><text:list-style style:name="L5"><text:list-level-style-number text:level="1" style:num-format="1" text:start-value="5" style:num-suffix="."/></text:list-style>';
  const body = '<text:list xml:id="list1" text:style-name="L1"><text:list-item><text:p>one</text:p></text:list-item><text:list-item><text:p>two</text:p></text:list-item></text:list><text:p>between</text:p><text:list text:continue-list="list1" text:style-name="L1"><text:list-item><text:p>three</text:p></text:list-item></text:list><text:list text:style-name="L5"><text:list-item><text:p>five</text:p></text:list-item></text:list>';
  writeFileSync(join(dir, 'lists.odt'), await odtOf(body, LS));
  await reset();
  await bring(join(dir, 'lists.odt'));
  await opened('lists');
  await quiet();
  const starts = await W().locator('.wp-doc ol').evaluateAll(ols => ols.map(o => Number(o.getAttribute('start') ?? 1)));
  eq(starts, [1, 3, 5], 'the first number of each list');
});

await step('WRI3-P0-3: a table inside a list item of a LibreOffice file is shown (or said), not silently left out', async () => {
  const LS = '<text:list-style style:name="L1"><text:list-level-style-bullet text:level="1" text:bullet-char="•"/></text:list-style>';
  const body = '<text:list text:style-name="L1"><text:list-item><text:p>item</text:p><table:table><table:table-column/><table:table-row><table:table-cell><text:p>CELL-IN-LIST</text:p></table:table-cell></table:table-row></table:table></text:list-item></text:list>';
  writeFileSync(join(dir, 'tableinlist.odt'), await odtOf(body, LS));
  await reset();
  await bring(join(dir, 'tableinlist.odt'));
  await opened('tableinlist');
  const said = await appears(page.locator('.dialog'), 1500) ? await D().innerText() : '';
  await quiet();
  const text = await doc().innerText();
  ok(text.includes('CELL-IN-LIST') || /table/i.test(said), 'the table\'s words are gone and nothing says so; shown: ' + text.trim());
});

await step('WRI3 rule 4: a Word file with a 50-million-point letter and a paragraph spaced 800 km down opens or is refused, and the page answers', async () => {
  writeFileSync(join(dir, 'absurd.docx'), await docxOf('<w:p><w:r><w:t>normal start</w:t></w:r></w:p><w:p><w:pPr><w:spacing w:before="999999999"/></w:pPr><w:r><w:rPr><w:sz w:val="99999999"/></w:rPr><w:t>big</w:t></w:r></w:p><w:p><w:pPr><w:ind w:left="999999999" w:firstLine="999999999"/></w:pPr><w:r><w:t>far right</w:t></w:r></w:p>'));
  await reset();
  const started = Date.now();
  await bring(join(dir, 'absurd.docx'));
  const settled = await Promise.race([
    page.waitForFunction(() => [...document.querySelectorAll('.win')].some(w => w.textContent.includes('absurd') && (w.querySelector('.wp-doc') || w.querySelector('.app-message'))), null, { timeout: 30000 }).then(() => true, () => false),
    new Promise(r => setTimeout(() => r('hung'), 40000)),
  ]);
  const alive = await Promise.race([page.evaluate(() => 1).then(() => true, () => false), new Promise(r => setTimeout(() => r(false), 8000))]);
  ok(settled === true && alive, `after ${Math.round((Date.now() - started) / 1000)} s: ${settled} / page answers ${alive}`);
  await quiet();
  // Typing still shows quickly, and the page count is sane.
  await doc().click({ position: { x: 20, y: 20 } }).catch(() => {});
  const t0 = Date.now();
  await page.keyboard.type('x');
  const ms = Date.now() - t0;
  const status = await W().locator('.wp-status').innerText().catch(() => '');
  const pages = Number(/(\d[\d,]*)\s*pages?/i.exec(status)?.[1]?.replace(/,/g, '') ?? /of (\d[\d,]*)/.exec(status)?.[1]?.replace(/,/g, '') ?? 0);
  if (pages > 200) info('WRI3-P1-4', `a two-line Word file with absurd spacing lays out as ${pages} pages (status: ${status.replace(/\s+/g, ' ')})`);
  ok(ms < 3000, `a key took ${ms} ms`);
});

await step('WRI3 rule 10: the smallest window (320 x 300): the page takes typing and Ctrl+S reaches Save as', async () => {
  await page.setViewportSize({ width: 320, height: 300 });
  await newDoc();
  await page.keyboard.type('tiny window words');
  const box = await doc().boundingBox();
  ok(box && box.width > 40 && box.height > 20, 'the page is on screen: ' + JSON.stringify(box));
  await page.keyboard.press('Control+Shift+S');
  const name = D().locator('input[aria-label="File name"]');
  await name.waitFor();
  const nb = await name.boundingBox();
  const sb = await D().getByRole('button', { name: 'Save' }).boundingBox();
  ok(nb && nb.y >= 0 && nb.y + nb.height <= 301, `the name box ${JSON.stringify(nb)} is inside the 320 x 300 window`);
  if (!(sb && sb.y + sb.height <= 301 && sb.x + sb.width <= 321)) {
    const scrolls = await D().evaluate(d => { let e = d; while (e) { if (e.scrollHeight > e.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return true; e = e.parentElement; } return false; });
    info('WRI3-P1-2', `at 320 x 300 the Save as window's Save button is below the window's edge (${JSON.stringify(sb)}); the box ${scrolls ? 'scrolls to it' : 'does not scroll'}; Enter in the name box is the way`);
  }
  await name.fill('tiny');
  await name.press('Enter');
  await toast('Saved “tiny.docx”');
  await page.setViewportSize({ width: 1400, height: 900 });
});

await step('WRI3 rule 9: pasted HTML with handlers, a script link and an SVG never runs; Ctrl+click on the link opens nothing', async () => {
  await newDoc();
  await page.evaluate(() => { window.__w3 = 0; });
  const html = '<p>A <a href="javascript:window.__w3=1">link</a> <img src="x" onerror="window.__w3=2"> <svg onload="window.__w3=3"><circle r="2"/></svg> <iframe srcdoc="<script>parent.__w3=4</script>"></iframe> <math><mtext><style><img src=x onerror="window.__w3=5"></style></mtext></math> <form><button formaction="javascript:window.__w3=6">b</button></form></p>';
  await doc().evaluate((el, html) => {
    const dt = new DataTransfer();
    dt.setData('text/html', html);
    dt.setData('text/plain', 'plain');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, html);
  await page.waitForTimeout(500);
  const popups = [];
  context.on('page', p => popups.push(p.url()));
  const link = W().locator('.wp-doc a');
  if (await link.count()) await link.first().click({ modifiers: ['Control'] });
  await page.waitForTimeout(500);
  eq(await page.evaluate(() => window.__w3), 0, 'nothing ran');
  eq(popups.filter(u => /^javascript:/i.test(u)), [], 'no script tab');
  eq(await W().locator('.wp-doc iframe, .wp-doc svg, .wp-doc form, .wp-doc button').count(), 0, 'no frames, drawings or forms put in the page');
});

await step('WRI3-P1-1: after Save as, typing carries on where the cursor was (not at the start of the document)', async () => {
  await newDoc();
  await page.keyboard.type('first words');
  await saveAs('cursor-after-save');
  await toast('Saved “cursor-after-save.docx”');
  await page.keyboard.type(' next');
  const text = (await doc().innerText()).trim();
  if (text !== 'first words next') info('WRI3-P1-1', `after Save as the cursor went elsewhere: typing gave "${text}"`);
});

await step('WRI3 rule 8: a table typed in (Tab adding a row); Undo until the table is gone leaves no damage, Redo all the way gives the same table', async () => {
  await newDoc();
  await page.keyboard.type('Before the table');
  await page.keyboard.press('Enter');
  // Insert > Table through the menus of whichever look is shown.
  const classicMenu = W().locator('.cbar-title[data-menu="Insert"]');
  if (await classicMenu.count()) await classicMenu.click();
  else await W().locator('.ribbon-tab', { hasText: /^Insert$/ }).click();
  const item = page.locator('.menu-item, .ribbon .rb', { hasText: /^Table/ }).first();
  await item.click();
  if (await appears(D(), 1500)) await D().getByRole('button', { name: /Insert|OK/ }).first().click();
  await W().locator('.wp-doc table').waitFor();
  for (const w of ['a1', 'b1', 'c1', 'a2', 'b2', 'c2']) {
    await page.keyboard.type(w);
    await page.keyboard.press('Tab');
  }
  await page.keyboard.type('tail');
  const full = (await doc().innerText()).replace(/\s+/g, ' ');
  let undos = 0;
  for (; undos < 200 && (await W().locator('.wp-doc table').count()); undos++) await page.keyboard.press('Control+Z');
  const back = (await doc().innerText()).replace(/\s+/g, ' ').trim();
  ok(back === 'Before the table' || back === '', `after ${undos} undos the table is gone and the page holds what it did before (or less): ${back}`);
  for (let i = 0; i < undos + 5; i++) await page.keyboard.press('Control+Y');
  const again = (await doc().innerText()).replace(/\s+/g, ' ');
  eq(again, full, 'redo gives the same words');
  ok(/a1.*b1.*c1.*a2.*b2.*c2.*tail/s.test(again), 'redo gives the table back: ' + again);
});

await step('WRI3 rule 2: every character survives Save as .txt and .md, and reopening (emoji, right-to-left, combining marks, tabs)', async () => {
  const line = 'Emoji 😀👨‍👩‍👧 RTL שלום مرحبا e\u0301 tab\there';
  for (const ext of ['txt', 'md', 'docx']) {
    await newDoc();
    await page.keyboard.insertText(line);
    await saveAs(`chars-${ext}.${ext}`);
    if (await appears(D().getByRole('button', { name: /Save the words only|Save as Markdown/ }), 1500)) await D().getByRole('button', { name: /Save the words only|Save as Markdown/ }).click();
    await toast(`Saved “chars-${ext}.${ext}”`);
    const text = await reopenText(`chars-${ext}.${ext}`);
    eq(text.trim().normalize('NFD'), line.normalize('NFD'), `.${ext} round trip`);
  }
});

// Last, as it can leave the page stopped.
await step('WRI3-P0-4: a 400 KB text file of 200,000 empty lines opens (or is refused) and the page answers again within 60 s', async () => {
  writeFileSync(join(dir, 'empty-lines.txt'), '\r\n'.repeat(200000));
  await reset();
  const started = Date.now();
  await bring(join(dir, 'empty-lines.txt'));
  const shown = await page.waitForFunction(() => [...document.querySelectorAll('.win')].some(w => w.textContent.includes('empty-lines') && (w.querySelector('.wp-doc') || w.querySelector('.app-message'))) || !!document.querySelector('.dialog'), null, { timeout: 60000 }).then(() => true, () => false);
  let answers = false;
  while (!answers && Date.now() - started < 60000) {
    const s = Date.now();
    answers = await Promise.race([page.evaluate(() => 1).then(() => Date.now() - s < 500, () => false), new Promise(r => setTimeout(() => r(false), 3000))]);
  }
  ok(shown && answers, `after ${Math.round((Date.now() - started) / 1000)} s the file ${shown ? 'showed' : 'had not shown'} and the page ${answers ? 'answers' : 'does not answer'}`);
});

console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
if (failures.length) console.log('FAILED: ' + failures.join(' | '));
const seen = problems.filter(p => !/Failed to load resource/.test(p));
if (seen.length) console.log('page problems:\n  ' + seen.slice(0, 20).join('\n  '));
rmSync(dir, { recursive: true, force: true });
await Promise.race([browser.close().catch(() => {}), new Promise(r => setTimeout(r, 5000))]);
process.exit(failures.length ? 1 : 0);
