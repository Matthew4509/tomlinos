// Round-4 audit of Write (WRI4-P0-2) in a real Chrome: pasting one very long paragraph (no line breaks) never stops
// the page. Each size is pasted into a new document as plain text and as HTML, and must be done, with five keys typed
// after it, within a few seconds; the words must all be there.
// Needs the dev server on a FRESH, EMPTY data folder (the first step sets up the owner), and the build done.
//   node test/browser-audit4-write-paste.mjs [http://127.0.0.1:3716]   (PROFILE=1 writes a CPU profile of the largest)
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:3716';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PASS = 'audit-four-write-paste-passphrase-16';
const SIZES = (process.env.SIZES ?? '5000,20000,50000').split(',').map(Number);
const LIMIT_MS = 8000;
let passed = 0;
const failures = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-GB' });
await context.route('**/*', r => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
const page = await context.newPage();
page.setDefaultTimeout(15000);
const problems = [];
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
  }
}
const cap = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r('TIMEOUT'), ms))]);
const openWrite = async () => {
  if (!(await page.locator('.start-filter').isVisible())) await page.locator('.start-btn').click();
  await page.locator('.start-filter').fill('write');
  await page.locator('.start-menu [data-label="write"]').first().click();
  const doc = page.locator('.write .wp-doc').last();
  await doc.waitFor();
  await page.waitForFunction(() => ![...document.querySelectorAll('.write .wp-doc')].some(d => d.getAttribute('aria-busy') === 'true'));
  await doc.click();
};
const closeWrite = async () => {
  // Each document in its own window: the last one is closed without saving.
  await page.locator('.win', { has: page.locator('.write') }).last().locator('.win-close, [aria-label="Close"]').first().click().catch(() => {});
  const dont = page.getByRole('button', { name: /Do not save|Don’t save|Close without saving/ });
  if (await dont.count().catch(() => 0)) await dont.first().click().catch(() => {});
};

/** Pastes `n` words with no line break; resolves after the next frame. Returns ms, or 'TIMEOUT'. */
async function paste(n, plain) {
  const t0 = Date.now();
  const r = await cap(page.evaluate(([n, plain]) => {
    const big = Array.from({ length: n }, (_, i) => 'word' + (i % 10)).join(' ');
    const el = [...document.querySelectorAll('.write .wp-doc')].pop();
    const dt = new DataTransfer();
    if (!plain) dt.setData('text/html', `<p>${big}</p>`);
    dt.setData('text/plain', big);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    return new Promise(r => requestAnimationFrame(() => setTimeout(() => r('ok'), 0)));
  }, [n, plain]), 60000);
  return r === 'TIMEOUT' ? r : Date.now() - t0;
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

for (const n of SIZES) {
  for (const plain of [true, false]) {
    await step(`WRI4-P0-2: pasting one paragraph of ${n.toLocaleString('en-GB')} words (${(n * 6).toLocaleString('en-GB')} letters) as ${plain ? 'plain text' : 'HTML'} keeps the page answering`, async () => {
      await openWrite();
      try {
        await pasteAndCheck(n, plain);
      } finally {
        await closeWrite();
      }
    });
  }
}

async function pasteAndCheck(n, plain) {
  {
    {
      const profile = process.env.PROFILE && n === SIZES[SIZES.length - 1] && plain;
      const cdp = profile ? await context.newCDPSession(page) : null;
      if (cdp) {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
        await cdp.send('Profiler.start');
      }
      const ms = await paste(n, plain);
      if (cdp) {
        const { profile: prof } = await cdp.send('Profiler.stop');
        writeFileSync(process.env.PROFILE, JSON.stringify(prof));
      }
      if (ms === 'TIMEOUT') throw new Error('the paste did not finish within 60 s');
      // The page breaks fall between whole lines: each space before a new page has a line's end above it and a line's
      // start (at the left edge) below it, and the paragraph runs to as many pages as its length needs.
      await page.waitForTimeout(300);
      const breaks = await page.evaluate(() => {
        const doc = [...document.querySelectorAll('.write .wp-doc')].pop();
        const para = doc.querySelector('p');
        const left = para.getBoundingClientRect().left;
        const spacers = [...para.querySelectorAll('.wp-spacer')];
        const range = document.createRange();
        const charRect = (node, off) => {
          range.setStart(node, off);
          range.setEnd(node, off + 1);
          return range.getBoundingClientRect();
        };
        const wrong = [];
        for (const s of spacers) {
          const r = s.getBoundingClientRect();
          let before = s.previousSibling;
          while (before && before.nodeType !== 3) before = before.lastChild ?? before.previousSibling;
          let after = s.nextSibling;
          while (after && after.nodeType !== 3) after = after.firstChild ?? after.nextSibling;
          if (!before || !after) continue;
          const b = charRect(before, before.data.length - 1);
          const a = charRect(after, 0);
          if (b.bottom > r.top + 1 || a.top < r.bottom - 1 || Math.abs(a.left - left) > 2) wrong.push({ before: b.bottom, top: r.top, bottom: r.bottom, after: a.top, x: a.left - left });
        }
        return { spacers: spacers.length, wrong: wrong.slice(0, 3) };
      });
      console.log(`       page breaks in the paragraph ${breaks.spacers}, misplaced ${breaks.wrong.length}`);
      if (breaks.wrong.length) throw new Error(`a page break is not between whole lines: ${JSON.stringify(breaks.wrong)}`);
      if (n >= 5000 && breaks.spacers < Math.floor(n / 800)) throw new Error(`only ${breaks.spacers} page breaks for ${n} words`);
      const t1 = Date.now();
      const keys = await cap((async () => {
        await page.keyboard.type('abcde');
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(0))));
      })(), 30000);
      const keyMs = keys === 'TIMEOUT' ? keys : Date.now() - t1;
      const words = await page.evaluate(() => ([...document.querySelectorAll('.write .wp-doc')].pop().textContent.match(/word\d/g) ?? []).length);
      console.log(`       paste ${ms} ms, five keys ${keyMs}${keyMs === 'TIMEOUT' ? '' : ' ms'}, words in the page ${words}`);
      if (ms > LIMIT_MS) throw new Error(`the paste took ${ms} ms (more than ${LIMIT_MS} ms)`);
      if (keyMs === 'TIMEOUT' || keyMs > LIMIT_MS) throw new Error(`five keys after it took ${keyMs} ms`);
      if (words !== n) throw new Error(`${words} of the ${n} words are in the page`);
    }
  }
}

if (problems.length) console.log('  page problems: ' + problems.slice(0, 5).join(' | '));
console.log(`${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
await cap(browser.close(), 10000);
process.exit(failures.length ? 1 : 0);
