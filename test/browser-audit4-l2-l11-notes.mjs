// L2 and L11 of the round-4 audit, for Light Notes (app id "editor"), Light Code (notepadpro) and Pictures, in a real
// Chrome. Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner) and a fresh build.
//   node test/browser-audit4-l2-l11-notes.mjs [http://127.0.0.1:3431] [screenshot folder]
// NOT4-P1-1 (L2): Light Notes and Light Code keep recovery copies: a page that stops (closed with no question, as a
//   crash or a flat battery leaves it) leaves the unsaved text, offered back by the next window; a good save or a
//   close on purpose (Close without saving) drops it; the copy is in the signed-in person's own files only.
// NOT4-P1-4: Light Code, Tab in the middle of a line puts the indent at the caret.
// PHO4-P1-2: Pictures reads E, F, 0 and the arrows only when pressed on their own (Alt+F is the File menu).
// NOT4-P1-2: a file of 2.4 million empty lines: Light Notes says at once that it is more lines than it opens and offers
//   Light Code, which opens it in reasonable time and keeps up with keys; Light Notes still opens 100,000 lines.
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3431';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// Stand-in passwords made for this run only (the data folder is a fresh one).
const PASS = `pw-${randomBytes(12).toString('base64url')}`;
const SECOND_PASS = `pw-${randomBytes(12).toString('base64url')}`;
const H = { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' };
let passed = 0;
const failures = [];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
let page = await context.newPage();
const problems = [];
const watch = p => p.on('pageerror', e => problems.push('pageerror: ' + e.message));
watch(page);
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 5000 });

const within = (fn, ms = 90000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
// ONLY=<pattern> runs only the steps whose names match (the owner's set-up always runs).
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
async function step(name, fn, ms) {
  if (ONLY && !ONLY.test(name) && name !== 'set up the owner') return;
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

const writeFile = (path, text) => page.evaluate(async ([pa, t]) => {
  const { FileSystem } = await import('/app/fs/fs.js');
  const { ServerStore } = await import('/app/store/server-store.js');
  await new FileSystem(new ServerStore('api/store.php')).writeFile(pa, new TextEncoder().encode(t));
}, [path, text]);
const readFile = path => page.evaluate(async pa => {
  const { FileSystem } = await import('/app/fs/fs.js');
  const { ServerStore } = await import('/app/store/server-store.js');
  const fs = new FileSystem(new ServerStore('api/store.php'));
  return (await fs.exists(pa)) ? new TextDecoder().decode(await fs.readFile(pa)) : null;
}, path);

const D = () => page.locator('.dialog').last();
const LC = () => page.locator('.win', { has: page.locator('.npp') }).last();
const LN = () => page.locator('.win', { has: page.locator('.editor') }).last();
const lnBox = () => LN().locator('textarea.editor-text');
const lnValue = () => lnBox().evaluate(a => a.value);
async function startApp(label) {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label.toLowerCase()}"]`).first().click();
}
async function closeAll() {
  for (let i = 0; i < 60; i++) {
    if (await page.locator('.dialog').count()) {
      const b = page.locator('.dialog').last().getByRole('button', { name: /Close without saving|Cancel|Do not save|OK|without saving|Later/ }).first();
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
async function openInLN(name) {
  await closeAll();
  await startApp('Light Notes');
  await lnBox().waitFor();
  await lnBox().focus();
  await page.keyboard.press('Control+o');
  await D().getByText(name, { exact: true }).first().dblclick();
  await page.waitForFunction(n => {
    const w = [...document.querySelectorAll('.win')].filter(x => x.querySelector('.editor-text')).pop();
    const a = w?.querySelector('textarea.editor-text');
    return a && !a.readOnly && w.textContent.includes(n);
  }, name, { timeout: 15000 });
}
async function openInLC(name) {
  await closeAll();
  await startApp('Light Code');
  await LC().locator('.cm-content').waitFor({ timeout: 15000 });
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+o');
  await D().getByText(name, { exact: true }).first().dblclick();
  await LC().locator('.npp-tab-name', { hasText: name }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
}
const lcDoc = () => page.evaluate(async () => {
  const cm = await import('/vendor/codemirror.js');
  const els = document.querySelectorAll('.npp .cm-editor');
  return cm.EditorView.findFromDOM(els[els.length - 1]).state.doc.toString();
});
/** Clicks Replace all inside the page and times the click's own work (the handler is synchronous). */
const timedReplaceAll = () => page.evaluate(() => {
  const w = [...document.querySelectorAll('.win')].filter(x => x.querySelector('.editor-text')).pop();
  const b = [...w.querySelectorAll('button')].find(x => x.textContent === 'Replace all');
  const t = performance.now();
  b.click();
  return Math.round(performance.now() - t);
});
const lnStatus = () => LN().locator('.editor-status').textContent().catch(() => '');
/** Waits out the status bar's pause (a long text's status follows 150 ms after a change). */
const settled = () => page.waitForTimeout(400);

console.log('Light Notes / Light Code / Pictures, L2 and L11, against ' + BASE);
await page.goto(BASE);
await step('set up the owner', async () => {
  await page.locator('#gate-title, #root').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(2000);
  if (!(await page.locator('#gate-title', { hasText: 'Set up this desktop' }).count())) {
    // A second run on the same data folder: sign in as the owner made by the first.
    const r = await page.evaluate(async pw => (await fetch('api/auth.php?op=login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desktop-Store': '1' }, body: JSON.stringify({ name: 'sampleowner', password: pw }) })).status, PASS);
    ok(r === 200, 'sign in: ' + r);
    await page.reload();
    await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
    return;
  }
  await page.getByLabel('Your name').fill('Sample Owner');
  await page.locator('.gate input.gate-input').last().fill(PASS);
  if (await page.locator('.gate-encrypt').count()) await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate .check-row input').check({ timeout: 30000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 20000 });
}, 90000);


const NOTES_COPIES = '/System/editor-recovery';
const CODE_COPIES = '/System/notepadpro-recovery';
/** The recovery copies (not their notes) in a hidden folder, as the person signed in sees their files. */
const copies = folder => page.evaluate(async f => {
  const { FileSystem } = await import('/app/fs/fs.js');
  const { ServerStore } = await import('/app/store/server-store.js');
  const fs = new FileSystem(new ServerStore('api/store.php'));
  try {
    return (await fs.list(f, true)).filter(e => e.kind === 'file' && !e.name.endsWith('.note.json')).map(e => e.name);
  } catch {
    return [];
  }
}, folder);
// A copy is kept as its work first and its note (the name it had) a moment later: a page stopped between the two
// leaves a copy offered as "Untitled", as it should. A step that stops the page to see the copy offered by its name
// waits for both.
const keptWhole = folder => page.evaluate(async f => {
  const { FileSystem } = await import('/app/fs/fs.js');
  const { ServerStore } = await import('/app/store/server-store.js');
  const fs = new FileSystem(new ServerStore('api/store.php'));
  try {
    const names = (await fs.list(f, true)).filter(e => e.kind === 'file').map(e => e.name);
    return names.filter(n => !n.endsWith('.note.json') && names.includes(n.replace(/\.[^.]*$/, '') + '.note.json'));
  } catch {
    return [];
  }
}, folder);
/** The page going to the background, as when the lid closes: every window with unsaved work keeps a copy at once. */
const toBackground = () => page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  delete document.visibilityState;
});
async function waitFor(what, test, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v) return v;
    if (Date.now() > end) throw new Error(what);
    await page.waitForTimeout(150);
  }
}
/** The page stops with no question and nothing run on the way out (a crash, a closed tab), then the desktop is opened again. */
async function crashAndReopen() {
  await page.close({ runBeforeUnload: false });
  page = await context.newPage();
  watch(page);
  await page.goto(BASE);
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
}
const offer = () => page.locator('.dialog', { has: page.locator('.recover-offer') });

await step('NOT4-P1-1: Light Notes keeps a recovery copy of unsaved text, and a stopped page\'s copy is offered by the next Light Notes window', async () => {
  await closeAll();
  await startApp('Light Notes');
  await lnBox().waitFor();
  await lnBox().focus();
  await page.keyboard.type('unsaved words in Light Notes\nsecond line');
  await toBackground();
  await waitFor('no recovery copy was kept in ' + NOTES_COPIES, async () => (await keptWhole(NOTES_COPIES)).length === 1);
  await crashAndReopen();
  await startApp('Light Notes');
  await offer().waitFor({ timeout: 10000 });
  await shot('l2-notes-offer');
  const said = await offer().textContent();
  console.log('       offered: ' + JSON.stringify(said.slice(0, 160)));
  ok(/Notes not saved/.test(said) && /Light Notes stopped before this note was saved/.test(said), 'the offer does not say what it is');
  await offer().getByRole('button', { name: 'Open it' }).click();
  await waitFor('the recovered text did not open', async () => (await LN().count()) && (await lnValue().catch(() => '')) === 'unsaved words in Light Notes\nsecond line');
  ok((await LN().count()) === 1, 'the empty window the offer came from is still open beside the recovered one');
  await settled();
  ok((await lnStatus()).includes('not saved'), 'the recovered text is not marked unsaved: ' + (await lnStatus()));
}, 90000);

await step('NOT4-P1-1: Light Notes, a good save of the recovered text drops its copy', async () => {
  await lnBox().focus();
  await page.keyboard.press('Control+s');
  await D().locator('input[aria-label="File name"]').waitFor();
  await D().locator('input[aria-label="File name"]').fill('recovered-note.txt');
  await page.keyboard.press('Enter');
  await waitFor('the save did not write the recovered text', async () => (await readFile('/Documents/recovered-note.txt')) === 'unsaved words in Light Notes\nsecond line');
  await waitFor('the copy is still there after the save', async () => (await copies(NOTES_COPIES)).length === 0);
}, 60000);

await step('NOT4-P1-1: Light Notes, closing with Close without saving drops the copy (the person discarded it)', async () => {
  await lnBox().focus();
  await page.keyboard.type(' more');
  await toBackground();
  await waitFor('no copy kept for the change', async () => (await copies(NOTES_COPIES)).length === 1);
  await LN().locator('.win-close').first().click();
  await D().getByRole('button', { name: /Close without saving/ }).click();
  await waitFor('the copy is still there after Close without saving', async () => (await copies(NOTES_COPIES)).length === 0);
  ok((await readFile('/Documents/recovered-note.txt')) === 'unsaved words in Light Notes\nsecond line', 'the saved file changed');
}, 60000);

await step('NOT4-P1-1: Light Code keeps a copy of an unsaved tab; the next Light Code window offers it, and it opens as that tab, unsaved', async () => {
  await writeFile('/Documents/code-one.js', 'const a = 1;\n');
  await openInLC('code-one.js');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('const b = 2;');
  await toBackground();
  await waitFor('no recovery copy was kept in ' + CODE_COPIES, async () => (await keptWhole(CODE_COPIES)).length === 1);
  await crashAndReopen();
  await startApp('Light Code');
  await offer().waitFor({ timeout: 15000 });
  const said = await offer().textContent();
  console.log('       offered: ' + JSON.stringify(said.slice(0, 160)));
  ok(/Files not saved/.test(said) && /code-one\.js/.test(said), 'the offer does not name the file');
  await offer().getByRole('button', { name: 'Open it' }).click();
  await LC().locator('.npp-tab-name', { hasText: 'code-one.js' }).waitFor({ timeout: 15000 });
  await waitFor('the recovered tab does not hold the unsaved text', async () => (await lcDoc()) === 'const a = 1;\nconst b = 2;');
  ok((await LC().count()) === 1, 'the empty Light Code window the offer came from is still open');
  ok(await LC().locator('.npp-tab.active.dirty').count(), 'the recovered tab is not marked unsaved');
  ok((await readFile('/Documents/code-one.js')) === 'const a = 1;\n', 'the file it came from was changed');
}, 90000);

await step('NOT4-P1-1: Light Code, closing the recovered tab with Close without saving drops its copy', async () => {
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Alt+w');
  await D().getByRole('button', { name: 'Close without saving' }).click();
  await waitFor('the copy is still there after Close without saving', async () => (await copies(CODE_COPIES)).length === 0);
}, 60000);

await step('NOT4-P1-1: Light Code, a good save drops the tab\'s copy; two unsaved tabs keep one copy each', async () => {
  await writeFile('/Documents/code-two.txt', 'two\n');
  await openInLC('code-one.js');
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('// typed ');
  await page.keyboard.press('Control+o');
  await D().getByText('code-two.txt', { exact: true }).first().dblclick();
  await LC().locator('.npp-tab-name', { hasText: 'code-two.txt' }).waitFor({ timeout: 15000 });
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('more ');
  await toBackground();
  await waitFor('not one copy per unsaved tab', async () => (await copies(CODE_COPIES)).length === 2);
  await page.keyboard.press('Control+s');
  await waitFor('the save did not happen', async () => (await readFile('/Documents/code-two.txt')) === 'more two\n');
  await waitFor('the saved tab\'s copy is still there (or the other tab\'s went too)', async () => (await copies(CODE_COPIES)).length === 1);
  await closeAll();
  await waitFor('closing the window on purpose left a copy behind', async () => (await copies(CODE_COPIES)).length === 0);
}, 90000);

await step('NOT4-P1-1: a copy left by one person is in their own files: the second person\'s Light Notes offers nothing, the owner\'s does', async () => {
  await closeAll();
  await startApp('Light Notes');
  await lnBox().waitFor();
  await lnBox().focus();
  await page.keyboard.type('owner only text');
  await toBackground();
  await waitFor('no copy kept', async () => (await keptWhole(NOTES_COPIES)).length === 1);
  // A second person, made by the owner (the stand-in password is made for this run).
  const made = await context.request.post(`${BASE}/api/auth.php?op=user-create`, { headers: H, data: { name: 'secondperson', display: 'Second Person', next: SECOND_PASS, password: PASS } });
  ok(made.ok(), 'second person not made: ' + made.status() + ' ' + (await made.text()).slice(0, 200));
  await page.close({ runBeforeUnload: false });
  // The second person in a browser of their own.
  const other = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await other.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const login = await other.request.post(`${BASE}/api/auth.php?op=login`, { headers: H, data: { name: 'secondperson', password: SECOND_PASS } });
  ok(login.ok(), 'the second person cannot sign in: ' + login.status());
  const theirs = await other.request.get(`${BASE}/api/store.php?op=keys`, { headers: H });
  ok(theirs.ok(), 'their files cannot be listed: ' + theirs.status());
  const keys = JSON.stringify(await theirs.json());
  ok(!keys.includes('editor-recovery'), 'the second person\'s files hold a Light Notes recovery folder');
  const p2 = await other.newPage();
  p2.on('pageerror', e => problems.push('pageerror (second person): ' + e.message));
  await p2.goto(BASE);
  await p2.locator('#desktop .item').first().waitFor({ timeout: 30000 });
  if (!(await p2.locator('.start-filter').isVisible())) await p2.locator('.start-btn').click();
  await p2.locator('.start-filter').fill('Light Notes');
  await p2.locator('.start-menu [data-label="light notes"]').first().click();
  await p2.locator('textarea.editor-text').waitFor();
  await p2.waitForTimeout(2500);
  ok(!(await p2.locator('.recover-offer').count()), 'the second person was offered the owner\'s unsaved text');
  await other.close();
  // The owner's own next window still offers it.
  page = await context.newPage();
  watch(page);
  await page.goto(BASE);
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
  await startApp('Light Notes');
  await offer().waitFor({ timeout: 10000 });
  await offer().getByRole('button', { name: 'Delete it' }).click();
  await waitFor('Delete it left the copy', async () => (await copies(NOTES_COPIES)).length === 0).catch(async e => {
    throw new Error(e.message + '; copies: ' + JSON.stringify(await copies(NOTES_COPIES)) + '; dialogs: ' + JSON.stringify(await page.locator('.dialog').allInnerTexts()) + '; toasts: ' + JSON.stringify(await page.locator('.toast').allInnerTexts()));
  });
}, 120000);

await step('NOT4-P1-4: Light Code, Tab in the middle of a line puts the indent at the caret; over two lines it indents both', async () => {
  await writeFile('/Documents/tabs.js', 'let a = 1;// one\nlet b = 2;\n');
  await openInLC('tabs.js');
  const content = LC().locator('.cm-content');
  await content.focus();
  await page.keyboard.press('Control+Home');
  for (let i = 0; i < 'let a = 1;'.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Tab');
  ok((await lcDoc()) === 'let a = 1;  // one\nlet b = 2;\n', 'Tab mid-line: ' + JSON.stringify(await lcDoc()));
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Tab');
  ok((await lcDoc()) === '  let a = 1;  // one\n  let b = 2;\n', 'Tab over two lines: ' + JSON.stringify(await lcDoc()));
  await page.keyboard.press('Shift+Tab');
  ok((await lcDoc()) === 'let a = 1;  // one\nlet b = 2;\n', 'Shift+Tab: ' + JSON.stringify(await lcDoc()));
  // Escape, then Tab, still leaves the text (the keyboard way out). With text chosen, the editor's first Escape only
  // lets go of it (CodeMirror's own), so the choice is let go of first.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  ok(!(await page.evaluate(() => !!document.activeElement?.closest('.cm-content'))), 'Escape then Tab did not leave the text');
  ok((await lcDoc()) === 'let a = 1;  // one\nlet b = 2;\n', 'Escape then Tab changed the text');
}, 60000);

const emptyLines = '\n'.repeat(2_400_000);

await step('NOT4-P1-2: Light Notes says at once, in words, that 2.4 million lines are more than it opens, and its button opens the file in Light Code', async () => {
  await writeFile('/Documents/empty-lines.txt', emptyLines);
  await closeAll();
  await startApp('Light Notes');
  await lnBox().waitFor();
  await lnBox().focus();
  await page.keyboard.press('Control+o');
  const t0 = Date.now();
  await D().getByText('empty-lines.txt', { exact: true }).first().dblclick();
  await LN().locator('.app-message', { hasText: '2,400,001 lines' }).waitFor({ timeout: 10000 });
  const saidMs = Date.now() - t0;
  await shot('l11-too-many-lines');
  const said = await LN().locator('.app-message').textContent();
  console.log(`       said in ${saidMs} ms: ${JSON.stringify(said)}`);
  ok(/Light Code/.test(said) && /safe where it is/.test(said), 'the note does not say the file is safe and Light Code opens it');
  ok(await lnBox().isDisabled(), 'the text box can still be typed in');
  ok(saidMs < 5000, `the note took ${saidMs} ms`);
  const t1 = Date.now();
  await LN().getByRole('button', { name: 'Open in Light Code' }).click();
  await LC().locator('.npp-tab-name', { hasText: 'empty-lines.txt' }).waitFor({ timeout: 15000 });
  const codeMs = Date.now() - t1;
  ok(!(await LN().count()), 'the Light Notes window that could not open it is still there');
  await LC().locator('.cm-content').focus();
  const t2 = Date.now();
  await page.keyboard.type('k');
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(1))));
  const keyMs = Date.now() - t2;
  console.log(`       Light Code opened it in ${codeMs} ms, one key ${keyMs} ms`);
  ok((await lcDoc()).length === emptyLines.length + 1, 'the key did not go in');
  ok(codeMs < 10000 && keyMs < 1000, `Light Code open ${codeMs} ms, key ${keyMs} ms`);
}, 180000);

await step('NOT4-P1-2: Light Notes still opens a file of 100,000 lines, and a key answers within 1.5 s', async () => {
  const text = 'line of text\n'.repeat(100_000);
  await writeFile('/Documents/many-lines.txt', text);
  const t0 = Date.now();
  await openInLN('many-lines.txt');
  const openMs = Date.now() - t0;
  await lnBox().focus();
  const t1 = Date.now();
  await page.keyboard.type('k');
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(1))));
  const keyMs = Date.now() - t1;
  console.log(`       open ${openMs} ms, one key ${keyMs} ms`);
  ok((await lnValue()).length === text.length + 1, 'the key did not go in');
  // The browser's own text box takes about half a second a key at this size (Light Notes adds little to it).
  ok(openMs < 10000 && keyMs < 1500, `open ${openMs} ms, key ${keyMs} ms`);
}, 180000);

await step('NOT4-P1-2: Light Code keeps up in a file of 2.4 million lines: the arrows and typing each answer within 300 ms', async () => {
  await openInLC('empty-lines.txt');
  await LC().locator('.cm-content').focus();
  const times = [];
  for (const k of ['ArrowDown', 'ArrowDown', 'x', 'y', 'Backspace', 'ArrowUp']) {
    const t = Date.now();
    await page.keyboard.press(k);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(1))));
    times.push(Date.now() - t);
  }
  console.log(`       keys: ${times.join(', ')} ms`);
  ok(Math.max(...times) < 300, `slowest key ${Math.max(...times)} ms`);
  // The size in the status bar catches up once typing pauses.
  await page.waitForTimeout(500);
  ok(/2,400,001 lines|2400001 lines/.test(await LC().locator('.npp-status').textContent()), 'the status bar does not show the line count');
}, 180000);

await step('PHO4-P1-2: Pictures, Alt+F opens the File menu and leaves Fit alone, Ctrl+E opens no Photo Editor, a plain F still switches the size', async () => {
  await closeAll();
  // A small picture made here (a canvas), put in /Pictures.
  await page.evaluate(async () => {
    const c = new OffscreenCanvas(40, 30);
    const g = c.getContext('2d');
    g.fillStyle = 'teal';
    g.fillRect(0, 0, 40, 30);
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    await new FileSystem(new ServerStore('api/store.php')).writeFile('/Pictures/keys-test.png', bytes);
  });
  await page.keyboard.press('Control+Alt+e');
  const x = page.locator('.win', { has: page.locator('.explorer') }).last();
  const item = x.locator('.item', { hasText: 'keys-test' }).first();
  if (!(await item.waitFor({ timeout: 1500 }).then(() => true, () => false))) await x.locator('.item', { hasText: 'Pictures' }).first().dblclick();
  await item.dblclick();
  const V = page.locator('.win', { has: page.locator('.photos') }).last();
  await V.locator('.statusbar', { hasText: 'pixels' }).waitFor({ timeout: 15000 });
  await x.getByRole('button', { name: 'Close', exact: true }).first().click();
  await V.locator('.photo-view').focus();
  const fitted = () => V.locator('.photo-img').evaluate(i => i.classList.contains('fit'));
  ok(await fitted(), 'the picture does not start fitted');
  await page.keyboard.press('Alt+f');
  await page.waitForTimeout(300);
  ok(await fitted(), 'Alt+F switched the picture to full size');
  ok(await page.locator('.menu [role="menuitem"]').count(), 'Alt+F did not open the File menu');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await V.locator('.photo-view').focus();
  for (const k of ['Control+e', 'Control+Shift+e', 'Alt+e']) {
    await page.keyboard.press(k);
    await page.waitForTimeout(400);
    ok(!(await page.locator('.win', { has: page.locator('.pe') }).count()), `${k} opened Photo Editor`);
    if (await page.locator('.menu [role="menuitem"]').count()) await page.keyboard.press('Escape');
    await V.locator('.photo-view').focus();
  }
  for (const k of ['Control+Alt+f', 'Control+0']) {
    await page.keyboard.press(k);
    await page.waitForTimeout(200);
    ok(await fitted(), `${k} switched the size`);
    if (await page.locator('.menu [role="menuitem"]').count()) await page.keyboard.press('Escape');
    await V.locator('.photo-view').focus();
  }
  await page.keyboard.press('f');
  ok(!(await fitted()), 'a plain F no longer switches to full size');
  await page.keyboard.press('0');
  ok(await fitted(), 'a plain 0 no longer switches back');
}, 60000);

await step('no uncaught page errors', async () => {
  ok(problems.length === 0, problems.join('\n'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log('  failed: ' + f);
await browser.close().catch(() => {});
process.exit(failures.length ? 1 : 0);
