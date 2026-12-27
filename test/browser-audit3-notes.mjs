// Round-3 audit of Light Code (app id "notepadpro") and Light Notes (app id "editor") in a real Chrome. Needs the dev
// server on a FRESH, EMPTY data folder (the first step sets up the owner) and a fresh build. A FAIL names a P0 still
// open; an "info" line is a P1 seen (it does not fail the run). The last step can freeze the page on purpose, so it
// runs after every other step and the summary is printed whatever it does.
//   node test/browser-audit3-notes.mjs [http://127.0.0.1:3504] [screenshot folder]
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3504';
const SHOTS = process.argv[3] ?? null;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'pebble-lantern-orchid-41';
let passed = 0;
const failures = [];
const infos = [];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('dialog', d => void d.dismiss().catch(() => {}));
const shot = async name => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 5000 });

/** A step that hangs fails after `ms` instead of stopping the run. */
const within = (fn, ms = 90000) => Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error(`no answer in ${ms / 1000} s (hung)`)), ms))]);
async function step(name, fn, ms) {
  try {
    await within(fn, ms);
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    await shot('fail-' + failures.length).catch(() => {});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).slice(0, 800));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
}
/** A P1 check: prints "info" when it does not hold, never fails the run. */
async function info(name, fn, ms) {
  try {
    await within(fn, ms);
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    infos.push(name);
    console.log('  info ' + name + '\n       ' + String(error.message).slice(0, 600));
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
}
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ok = (v, what) => {
  if (!v) throw new Error(what);
};
const until = async (fn, what, ms = 5000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await page.waitForTimeout(60);
  }
};

// ---- A second "device": its own file system on the same account ----
const dev = {
  write: (path, bytes) => page.evaluate(async ([p, b]) => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    await new FileSystem(new ServerStore('/api/store.php')).writeFile(p, new Uint8Array(b));
  }, [path, [...bytes]]),
  writeBig: (path, n, byte) => page.evaluate(async ([p, len, b]) => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    await new FileSystem(new ServerStore('/api/store.php')).writeFile(p, new Uint8Array(len).fill(b));
  }, [path, n, byte]),
  read: path => page.evaluate(async p => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    const fs = new FileSystem(new ServerStore('/api/store.php'));
    return (await fs.exists(p)) ? [...(await fs.readFile(p))] : null;
  }, path),
  size: path => page.evaluate(async p => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    const e = await new FileSystem(new ServerStore('/api/store.php')).stat(p);
    return e ? e.size : null;
  }, path),
};
const utf8 = s => [...Buffer.from(s, 'utf8')];
const text = bytes => (bytes === null ? null : Buffer.from(bytes).toString('utf8'));
const hex = bytes => (bytes === null ? 'null' : bytes.map(x => x.toString(16).padStart(2, '0')).join(' '));

// ---- The apps ----
const D = () => page.locator('.dialog').last();
const LC = () => page.locator('.win', { has: page.locator('.npp') }).last();
const lcStatus = () => LC().locator('.npp-status').innerText();
const LN = () => page.locator('.win', { has: page.locator('.editor') }).last();
const lnBox = () => LN().locator('textarea.editor-text');
const lnStatus = () => LN().locator('.editor-status').innerText();
/** The text of Light Code's editor, read from CodeMirror itself. */
const lcDoc = () => page.evaluate(async () => {
  const cm = await import('/vendor/codemirror.js');
  const els = document.querySelectorAll('.npp .cm-editor');
  return cm.EditorView.findFromDOM(els[els.length - 1]).state.doc.toString();
});
/** Puts `s` in place of Light Code's whole text, as one change (a paste). */
const lcSet = (s, { repeat = 1 } = {}) => page.evaluate(async ([t, r]) => {
  const cm = await import('/vendor/codemirror.js');
  const els = document.querySelectorAll('.npp .cm-editor');
  const v = cm.EditorView.findFromDOM(els[els.length - 1]);
  v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: t.repeat(r) } });
}, [s, repeat]);

async function startApp(label) {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill(label);
  await page.locator(`.start-menu [data-label="${label.toLowerCase()}"]`).first().click();
}
async function openLC() {
  await startApp('Light Code');
  await LC().locator('.cm-content').waitFor({ timeout: 15000 });
}
async function openLN() {
  await startApp('Light Notes');
  await lnBox().waitFor();
}
async function closeAll() {
  for (let i = 0; i < 60; i++) {
    if (await page.locator('.dialog').count()) {
      const b = D().getByRole('button', { name: /Close without saving|Cancel|Do not save|OK|Keep the|without saving/ }).first();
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
/** Opens a Documents file in a fresh Light Code window through Ctrl+O. */
async function openInLC(name, { fresh = true } = {}) {
  if (fresh) {
    await closeAll();
    await openLC();
  }
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+o');
  await D().getByText(name, { exact: true }).first().dblclick();
  await page.waitForTimeout(500);
}
async function openInLN(name) {
  await closeAll();
  await openLN();
  await lnBox().focus();
  await page.keyboard.press('Control+o');
  await D().getByText(name, { exact: true }).first().dblclick();
  await page.waitForTimeout(500);
}
const lcSave = async () => {
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(700);
};
const lcTabDirty = name => LC().locator('.npp-tab.dirty', { hasText: name }).count();

console.log('Light Code and Light Notes round-3 audit, against ' + BASE);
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

// ---- Rule 1: every byte survives open and save (Light Code) ----
await step('NOT3-P0-3: Light Code, Ctrl+S on a file with mixed line endings and no edit leaves its bytes as they were', async () => {
  const bytes = utf8('first\r\nsecond\nthird\r\nfourth\rfifth\r\n');
  await dev.write('/Documents/mixed.txt', bytes);
  await openInLC('mixed.txt');
  await lcSave();
  eq(hex(await dev.read('/Documents/mixed.txt')), hex(bytes), 'bytes on disk after a save with no edit');
});

await step('NOT3-P0-3b: Light Code, one letter typed on line 1 of a mixed-endings file leaves the other lines\' endings alone', async () => {
  const bytes = utf8('first\r\nsecond\nthird\r\n');
  await dev.write('/Documents/mixed2.txt', bytes);
  await openInLC('mixed2.txt');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('X');
  await lcSave();
  eq(hex(await dev.read('/Documents/mixed2.txt')), hex(utf8('Xfirst\r\nsecond\nthird\r\n')), 'bytes on disk');
});

await step('NOT3-P0-4: Light Code, a UTF-16 file with no mark (NUL bytes) is refused or warned about, never saved back damaged without asking', async () => {
  const bytes = [...Buffer.from('log line\r\nnext\r\n', 'utf16le')];
  await dev.write('/Documents/nomark16.txt', bytes);
  await openInLC('nomark16.txt');
  const warned = await page.locator('.dialog').count();
  if (warned) return; // refused or warned: fine
  await lcSave();
  const after = await dev.read('/Documents/nomark16.txt');
  eq(hex(after), hex(bytes), 'opened with no warning; bytes after Ctrl+S with no edit');
});

await step('NOT3 guard: Light Code keeps a UTF-8 BOM, CRLF, no final newline, a NUL and a 300,000-letter line on a one-letter edit', async () => {
  const bytes = [0xef, 0xbb, 0xbf, ...utf8('one\r\n'), 0x00, ...utf8('x'.repeat(300000) + '\r\nlast')];
  await dev.write('/Documents/bomcrlf.txt', bytes);
  await openInLC('bomcrlf.txt');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Z');
  await lcSave();
  const got = await dev.read('/Documents/bomcrlf.txt');
  eq(got.length, bytes.length + 1, 'length');
  eq(hex(got.slice(0, 12)), hex(bytes.slice(0, 12)), 'start');
  eq(hex(got.slice(-8)), hex([...bytes.slice(-7), 0x5a]), 'end');
});

// ---- Rule 2: "Saved" means on disk; a failed save says so ----
await step('NOT3 guard: Light Code, a save the server refuses (503) says so, keeps the tab marked unsaved, and a second Save works', async () => {
  await dev.write('/Documents/lc503.txt', utf8('r'));
  await openInLC('lc503.txt');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('1');
  let n = 0;
  await page.route('**/api/store.php?op=commit', route => (n++ === 0 ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Busy"}' }) : route.continue()));
  await lcSave();
  eq(await page.locator('.dialog').count(), 1, 'error boxes');
  ok(await lcTabDirty('lc503.txt'), 'tab not marked unsaved after the refused save');
  eq(text(await dev.read('/Documents/lc503.txt')), 'r', 'disk after the refused save');
  await D().getByRole('button').first().click();
  await lcSave();
  eq(text(await dev.read('/Documents/lc503.txt')), 'r1', 'disk after retry');
  eq(await lcTabDirty('lc503.txt'), 0, 'tab still marked after the good save');
});

await info('NOT3-P1-3: Light Code, a save answered by a 200 HTML page says so plainly (no JSON parse text) and stays unsaved', async () => {
  await dev.write('/Documents/lchtml.txt', utf8('h'));
  await openInLC('lchtml.txt');
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('1');
  await page.route('**/api/store.php?op=commit', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Sign in</title>' }));
  await lcSave();
  const msg = (await page.locator('.dialog').count()) ? await D().innerText() : '(no box)';
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const dirty = await lcTabDirty('lchtml.txt');
  await closeAll();
  ok(dirty > 0, 'tab marked saved after a 200 HTML answer');
  ok(!/JSON|Unexpected token|SyntaxError|<!doctype/i.test(msg) && msg !== '(no box)', 'message: ' + msg.replace(/\s+/g, ' ').slice(0, 300));
});

await info('NOT3-P1-4: Light Code, a file the server cannot read just now (503) is not called "not there any more"', async () => {
  await dev.write('/Documents/lcflaky.txt', utf8('still here'));
  await closeAll();
  await openLC();
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+o');
  const d = D();
  await d.getByText('lcflaky.txt', { exact: true }).first().click();
  await page.route(/api\/store\.php\?key=/, route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The server is busy. Try again in a moment."}' }));
  await d.getByRole('button', { name: 'Open', exact: true }).click();
  await page.waitForTimeout(800);
  const msg = (await page.locator('.dialog').count()) ? await D().innerText() : '(no box)';
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await closeAll();
  ok(!/not there any more|moved or deleted/.test(msg), 'message: ' + msg.replace(/\s+/g, ' ').slice(0, 200));
});

// ---- Rule 3 and 6: nothing lost, nothing overwritten silently ----
await step('NOT3 guard: Light Code, a file saved from another window meanwhile asks before Save replaces it', async () => {
  await dev.write('/Documents/lcshared.txt', utf8('v1'));
  await openInLC('lcshared.txt');
  await dev.write('/Documents/lcshared.txt', utf8('v2 from elsewhere'));
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('-mine');
  await lcSave();
  await D().getByText('Changed somewhere else').waitFor({ timeout: 4000 });
  await D().getByRole('button', { name: 'Do not save' }).click();
  eq(text(await dev.read('/Documents/lcshared.txt')), 'v2 from elsewhere', 'disk');
  ok(await lcTabDirty('lcshared.txt'), 'tab still marked unsaved');
});

await info('NOT3-P1-5: Light Code, Save as onto its own file after it was changed elsewhere still warns that a newer copy will be replaced', async () => {
  await dev.write('/Documents/lcsame.txt', utf8('v1'));
  await openInLC('lcsame.txt');
  await dev.write('/Documents/lcsame.txt', utf8('v2 newer'));
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('mine-');
  await page.keyboard.press('Control+Shift+S');
  await D().locator('input[aria-label="File name"]').waitFor();
  await D().locator('input[aria-label="File name"]').fill('lcsame.txt');
  await D().getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(400);
  if (await D().getByText(/Replace it\?|already/).count()) await D().getByRole('button', { name: /^Replace/ }).first().click();
  await page.waitForTimeout(600);
  const asked = await page.locator('.dialog', { hasText: 'Changed somewhere else' }).count();
  const disk = text(await dev.read('/Documents/lcsame.txt'));
  await closeAll();
  ok(asked > 0 || disk === 'v2 newer', `newer copy replaced without the "changed somewhere else" warning (disk now ${JSON.stringify(disk)})`);
});

// activate() puts back the tab's state as it was when the tab was last switched to, also when that tab is the one in
// front: every path that calls it on the front tab throws away what was typed since.
await step('NOT3-P0-5a: Light Code, closing a tab with changes asks; Cancel keeps the text typed', async () => {
  await closeAll();
  await openLC();
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('keep me');
  await page.keyboard.press('Alt+w');
  await D().getByText('has changes that are not saved').waitFor({ timeout: 3000 });
  await D().getByRole('button', { name: 'Cancel' }).click();
  eq(await lcDoc(), 'keep me', 'text after Cancel');
  await closeAll();
});

await step('NOT3-P0-5b: Light Code, closing a changed tab and choosing Save writes the text typed (not the text as opened)', async () => {
  await dev.write('/Documents/lcclose.txt', utf8('opened'));
  await openInLC('lcclose.txt');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' plus typed');
  await page.keyboard.press('Alt+w');
  await D().getByText('has changes that are not saved').waitFor({ timeout: 3000 });
  await D().getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(800);
  eq(text(await dev.read('/Documents/lcclose.txt')), 'opened plus typed', 'disk after Save in the close question');
  await closeAll();
});

await step('NOT3-P0-5c: Light Code, closing the window and choosing Save writes the text typed', async () => {
  await dev.write('/Documents/lcwin.txt', utf8('opened'));
  await openInLC('lcwin.txt');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' plus typed');
  await LC().locator('.win-close').first().click();
  await D().getByText('Save your changes?').waitFor({ timeout: 3000 });
  await D().getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(1000);
  eq(text(await dev.read('/Documents/lcwin.txt')), 'opened plus typed', 'disk after Save in the window close question');
  await closeAll();
});

await step('NOT3-P0-5d: Light Code, clicking the tab already in front keeps the text typed', async () => {
  await closeAll();
  await openLC();
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('typed then tab clicked');
  await LC().locator('.npp-tab').first().click();
  eq(await lcDoc(), 'typed then tab clicked', 'text after clicking its own tab');
  await closeAll();
});

await step('NOT3-P0-5e: Light Code, clicking a Find in files hit in the file in front keeps the text typed in it', async () => {
  await dev.write('/Documents/lcfind.txt', utf8('needle here\n'));
  await openInLC('lcfind.txt');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('typed');
  await page.keyboard.press('Control+Shift+F');
  await LC().locator('input[aria-label="Find in files"]').fill('needle');
  await LC().getByRole('button', { name: 'Find all' }).click();
  await LC().locator('.npp-found-hit').first().click();
  await page.waitForTimeout(300);
  eq(await lcDoc(), 'needle here\ntyped', 'text after clicking the hit');
  await closeAll();
});

// ---- Rule 4: one size limit for open and save ----
await info('NOT3-P1-7: Light Code refuses to save text it would then refuse to open (over 5 MB), before writing', async () => {
  await dev.write('/Documents/lcbig.txt', utf8('small'));
  await openInLC('lcbig.txt');
  await lcSet('0123456789abcdef\n', { repeat: 340000 }); // about 5.8 MB
  await lcSave();
  const size = await dev.size('/Documents/lcbig.txt');
  const box = (await page.locator('.dialog').count()) ? (await D().innerText()).replace(/\s+/g, ' ').slice(0, 160) : '(no box)';
  await closeAll();
  ok(size === 5, `saved ${size} bytes with no refusal (box: ${box}); Light Code then refuses to open it`);
});

await step('NOT3 guard: Light Code refuses a file over 5 MB before loading it, with a message, and stays usable', async () => {
  await dev.writeBig('/Documents/lchuge.txt', 5 * 1024 * 1024 + 1, 0x61);
  await openInLC('lchuge.txt');
  await D().getByText('Too big to open').waitFor({ timeout: 4000 });
  await D().getByRole('button').first().click();
  await LC().locator('.cm-content').focus();
  await page.keyboard.type('ok');
  ok((await lcDoc()).includes('ok'), 'editor not usable after the refusal');
  await closeAll();
});

// ---- Scale ----
await info('NOT3-P1-8: Light Code, a 4.9 MB file opens within 5 s and a key in it is handled within 50 ms', async () => {
  const line = 'const value = someFunction(argument, 42); // comment\n';
  const n = Math.floor((4.9 * 1024 * 1024) / line.length);
  await page.evaluate(async ([l, k]) => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    await new FileSystem(new ServerStore('/api/store.php')).writeFile('/Documents/big.js', new TextEncoder().encode(l.repeat(k)));
  }, [line, n]);
  const t0 = Date.now();
  await openInLC('big.js');
  await until(async () => (await lcStatus()).includes('JavaScript'), 'big.js open', 20000);
  const openMs = Date.now() - t0;
  await LC().locator('.cm-content').focus();
  // Time one key from keydown until the page is idle again.
  const keyMs = await page.evaluate(() => new Promise(resolve => {
    const t = performance.now();
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }));
    setTimeout(() => resolve(performance.now() - t), 0);
  }));
  await page.keyboard.type('x');
  const t1 = Date.now();
  await page.keyboard.press('ArrowRight');
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r())));
  const arrowMs = Date.now() - t1;
  await closeAll();
  console.log(`       NOT3-P1-8: open ${openMs} ms, keydown ${Math.round(keyMs)} ms, arrow ${arrowMs} ms`);
  ok(openMs < 5000 + 600 && keyMs < 50 && arrowMs < 120, `open ${openMs} ms, keydown ${Math.round(keyMs)} ms, arrow ${arrowMs} ms`);
}, 120000);

await info('NOT3-P1-9: Light Code, typing in a 2 MB Markdown file with the preview on: a key answers within 300 ms', async () => {
  const para = 'Some *text* with a [link](https://example.invalid) and `code`.\n\n';
  const n = Math.floor((2 * 1024 * 1024) / para.length);
  await page.evaluate(async ([l, k]) => {
    const { FileSystem } = await import('/app/fs/fs.js');
    const { ServerStore } = await import('/app/store/server-store.js');
    await new FileSystem(new ServerStore('/api/store.php')).writeFile('/Documents/big.md', new TextEncoder().encode(l.repeat(k)));
  }, [para, n]);
  await openInLC('big.md');
  await until(async () => (await lcStatus()).includes('Markdown'), 'big.md open', 30000);
  await LC().locator('.cm-content').focus();
  // The preview redraws 150 ms after each change: time the longest frame gap while two letters are typed apart.
  const worst = await page.evaluate(async () => {
    let last = performance.now();
    let worst = 0;
    let on = true;
    const tick = () => {
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      if (on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    for (const ch of 'ab') {
      document.execCommand('insertText', false, ch);
      await new Promise(r => setTimeout(r, 400));
    }
    on = false;
    return worst;
  });
  // The preview still follows the typing (it is drawn again only where the text changed): the two letters show, and
  // no paragraph is lost or drawn twice.
  const t0 = Date.now();
  await until(async () => (await LC().locator('.npp-preview > p', { hasText: 'ab' }).count()) === 1, 'the typing in the preview', 20000);
  await until(async () => (await LC().locator('.npp-preview > p').count()) === n, `all ${n} paragraphs in the preview`, 60000);
  console.log(`       NOT3-P1-9: the whole preview was drawn ${Date.now() - t0} ms after the last letter`);
  await closeAll();
  console.log(`       NOT3-P1-9: longest frame gap while typing ${Math.round(worst)} ms`);
  ok(worst < 300, `the page froze for ${Math.round(worst)} ms after a key (the whole preview is rebuilt)`);
}, 120000);

// ---- Rule 5 (sensible part): Replace all undoes in one step, a bad pattern says so ----
await step('NOT3 guard: Light Code, Replace all then one Ctrl+Z gives back the text; a bad pattern "(" gives no page error', async () => {
  await closeAll();
  await openLC();
  await lcSet('cat cat cat\ncat');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+h');
  const panel = LC().locator('.cm-search');
  await panel.waitFor();
  await panel.locator('input[name="search"]').fill('cat');
  await panel.locator('input[name="replace"]').fill('dog');
  await panel.locator('button[name="replaceAll"]').click();
  eq(await lcDoc(), 'dog dog dog\ndog', 'after Replace all');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+z');
  eq(await lcDoc(), 'cat cat cat\ncat', 'after one Ctrl+Z');
  await page.keyboard.press('Control+f');
  await panel.locator('input[name="re"]').check();
  await panel.locator('input[name="search"]').fill('(');
  await panel.locator('input[name="search"]').press('Enter');
  await page.waitForTimeout(300);
  eq(problems, [], 'page errors');
  await closeAll();
});

// ---- Rule 8: keyboard alone, Tab, phone width ----
await info('NOT3-P1-10: Light Code, Tab in the middle of a line types a tab there (it indented the whole line with spaces)', async () => {
  await closeAll();
  await openLC();
  await lcSet('ab');
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Tab');
  const got = await lcDoc();
  await closeAll();
  // The indent goes in at the caret (spaces to the next indent stop, or a tab where the indent is a tab), not in front of
  // the line (src/apps/notepadpro/tabkey.ts).
  ok(/^a( +|\t)b$/.test(got), `text after Tab between a and b: ${JSON.stringify(got)} (the line itself must not be indented)`);
});

await step('NOT3 guard: Light Code, Escape then Tab leaves the text (no keyboard trap)', async () => {
  await closeAll();
  await openLC();
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  const inside = await page.evaluate(() => !!document.activeElement?.closest('.cm-content'));
  await closeAll();
  ok(!inside, 'focus still in the text after Escape, Tab');
});

await step('NOT3 guard: Light Notes, Tab types a tab; Escape then Tab leaves the text', async () => {
  await closeAll();
  await openLN();
  await lnBox().focus();
  await page.keyboard.type('a');
  await page.keyboard.press('Tab');
  await page.keyboard.type('b');
  eq(await lnBox().inputValue(), 'a\tb', 'text');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  ok(!(await page.evaluate(() => document.activeElement?.classList.contains('editor-text'))), 'focus still in the text');
  await closeAll();
});

await info('NOT3-P1-11: Light Code at 375 px wide: no sideways scroll, the toolbar and status stay inside, the text has room', async () => {
  await closeAll();
  await page.setViewportSize({ width: 375, height: 700 });
  await openLC();
  await page.waitForTimeout(500);
  const m = await page.evaluate(() => {
    const w = document.querySelectorAll('.win')[document.querySelectorAll('.win').length - 1];
    const r = w.getBoundingClientRect();
    const ed = w.querySelector('.npp-editor').getBoundingClientRect();
    const tb = w.querySelector('.npp .toolbar, .npp [role="toolbar"]');
    return { docW: document.documentElement.scrollWidth, winRight: r.right, edH: ed.height, edW: ed.width, tbOver: tb ? tb.scrollWidth - tb.clientWidth : -1 };
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await closeAll();
  console.log('       NOT3-P1-11: ' + JSON.stringify(m));
  ok(m.docW <= 376 && m.winRight <= 376 && m.edH >= 120 && m.edW >= 200, JSON.stringify(m));
});

// ---- Rule 7: binary warned about (Light Notes) ----
await info('NOT3-P1-1: Light Notes says a file full of NUL bytes may not be text (UTF-16 with no mark opens as letters and NULs)', async () => {
  await dev.write('/Documents/nul16.txt', [...Buffer.from('hello\r\n', 'utf16le')]);
  await openInLN('nul16.txt');
  const s = await lnStatus();
  const warned = (await page.locator('.dialog, .toast').count()) > 0 || /not look like text|UTF-16/.test(s);
  await closeAll();
  ok(warned, 'opened with no word: status ' + s);
});

// ---- The ridiculous tier ----
await step('NOT3 guard (ridiculous): Light Code, ten Ctrl+S at key-repeat speed on slow saves, then close: no "changed elsewhere", disk has the last text', async () => {
  await dev.write('/Documents/lcrepeat.txt', utf8('base'));
  await openInLC('lcrepeat.txt');
  await page.route('**/api/store.php?op=commit', async route => {
    await new Promise(r => setTimeout(r, 300));
    await route.continue();
  });
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  for (let i = 0; i < 10; i++) {
    await page.keyboard.type(String(i));
    await page.keyboard.press('Control+s');
  }
  await page.waitForTimeout(5000);
  eq(await page.locator('.dialog', { hasText: 'Changed somewhere else' }).count(), 0, 'false "changed somewhere else" questions');
  eq(text(await dev.read('/Documents/lcrepeat.txt')), 'base0123456789', 'disk');
  eq(await lcTabDirty('lcrepeat.txt'), 0, 'tab still marked');
  await closeAll();
}, 60000);

await info('NOT3-P2-1 (ridiculous): Light Code with 300 tabs open still answers a key within 100 ms', async () => {
  await closeAll();
  await openLC();
  await LC().locator('.cm-content').focus();
  for (let i = 0; i < 300; i++) await page.keyboard.press('Alt+n');
  await LC().locator('.cm-content').focus();
  const t = Date.now();
  await page.keyboard.type('x');
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r())));
  const ms = Date.now() - t;
  const tabs = await LC().locator('.npp-tab').count();
  await page.evaluate(() => document.querySelectorAll('.npp-tab').length);
  await closeAll();
  ok(tabs === 301 && ms < 100, `${tabs} tabs, a key took ${ms} ms`);
}, 120000);

await step('NOT3 guard (ridiculous): Light Notes, Ctrl+Z pressed 2,000 times on a new note leaves a working window', async () => {
  await closeAll();
  await openLN();
  await lnBox().focus();
  await page.keyboard.type('abc');
  for (let i = 0; i < 2000; i++) await page.keyboard.press('Control+z');
  await page.keyboard.type('d');
  ok((await lnBox().inputValue()).endsWith('d'), 'text after many undos: ' + (await lnBox().inputValue()));
  await closeAll();
}, 120000);

await step('no uncaught page errors', async () => {
  eq(problems, [], 'page errors');
});

// ---- Rule 5, last: a pattern that backtracks for ever. This can freeze the page, so nothing runs after it. ----
await step('NOT3-P0-2: Light Code Find with the regexp box ticked and a pattern that backtracks for ever does not freeze the page', async () => {
  await closeAll();
  await openLC();
  await lcSet(`${'a'.repeat(34)}!`);
  await LC().locator('.cm-content').focus();
  await page.keyboard.press('Control+f');
  const panel = LC().locator('.cm-search');
  await panel.waitFor();
  await panel.locator('input[name="re"]').check();
  // Typed into the box (the panel searches as the query changes) with the page's own clock watching.
  await panel.locator('input[name="search"]').fill('(a+)+$');
  await panel.locator('input[name="search"]').press('Enter', { timeout: 8000 });
  const alive = await Promise.race([page.evaluate(() => 1), new Promise(r => setTimeout(() => r(0), 8000))]);
  ok(alive === 1, 'the page did not answer for 8 s after Find with that pattern (frozen)');
}, 20000);

console.log(`\n${passed} passed, ${failures.length} failed, ${infos.length} info`);
for (const f of failures) console.log('  failed: ' + f);
await browser.close().catch(() => {});
process.exit(failures.length ? 1 : 0);
